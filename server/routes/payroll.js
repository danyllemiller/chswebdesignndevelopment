const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { resolveCourseId, getCurrentSchoolYear, isStaffSession, requireSelfOrStaff, requireStaff, timeToMinutes } = require('../helpers');
const { runAutoClockout } = require('../jobs/autoClockout');
const { ensureRateColumn, currentRateSql } = require('../lib/payRate');
const overtimeLib = require('../lib/overtime');
const { getLocalDateStr } = require('../tardyLogic');

// WD1/WD2/AS are the paid "job simulation" courses this employee-portal
// payroll UI models; CS clocks in/out too (server/routes/timeclock.js), but
// only for participation points, not pay -- js/student/student-payroll.js's
// CS-detection used to check `section_id.startsWith('CS')`, which can never
// match a real section_id (real values are period codes like A3/A5/B4/B6/B8
// for CS, A1/B2 for WD1/WD2, "AS-B2" for Monique's practicum -- none start
// with the literal string "CS"), so every student, CS included, saw the
// full payroll UI. Resolving through class_sections (same as gradebook
// weighting) instead of pattern-matching the section_id string, and
// checking every section a student is enrolled in (not just their primary),
// is what correctly keeps payroll visible for a CS-primary student who's
// also enrolled in WD.
const PAID_COURSE_IDS = new Set(['05254G1S', '05254G2S', '05254EF-201']); // WD1, WD2, AS

router.get('/payroll/roster', async (req, res) => {
    const { username } = req.query;
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.username && username && sessionUser.username === username;
    if (!isSelf && !isStaffSession(req)) return res.status(401).json({ error: 'Not authorized.' });
    try {
        const student = await withConnection(async (connection) => {
            await ensureRateColumn(connection); // a raise's own rate (server/lib/payRate.js)
            const [rows] = await connection.execute(
                `SELECT s.*, r.title, ${currentRateSql('s', 'r')} AS hourly_rate
                 FROM students s
                 LEFT JOIN pay_roles r ON s.role_id = r.id
                 WHERE s.username = ?`,
                [username]
            );
            if (rows.length === 0) return null;
            const student = rows[0];

            const [extraRows] = await connection.execute(
                'SELECT section_id FROM student_additional_sections WHERE student_id = ?',
                [student.student_id]
            );
            const allSectionIds = [student.section_id, ...extraRows.map(r => r.section_id)].filter(Boolean);
            let hasPaidRole = false;
            for (const sectionId of allSectionIds) {
                const courseId = await resolveCourseId(connection, sectionId);
                if (PAID_COURSE_IDS.has(courseId)) { hasPaidRole = true; break; }
            }
            student.has_paid_role = hasPaidRole;
            return student;
        });
        res.json(student || {});
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch payroll roster' }); }
});

// h:mm AM/PM for display -- built from timeToMinutes (see helpers.js) so
// this shares the exact same TIME-column handling as the actual payroll run
// (server/routes/paystubs.js), rather than the string-concat parsing this
// endpoint used to leave to the client (`new Date(date + 'T' + clock_in)`),
// which silently produced Invalid Date/NaN once mysql2 started handing back
// TIME columns as Date objects instead of "HH:MM:SS" strings.
function formatTimeOfDay(t) {
    const mins = timeToMinutes(t);
    if (mins === null) return null;
    const h = Math.floor(mins / 60);
    const displayMin = Math.round(mins % 60);
    const ampm = h >= 12 ? 'PM' : 'AM';
    let displayHour = h % 12;
    if (displayHour === 0) displayHour = 12;
    return `${displayHour}:${String(displayMin).padStart(2, '0')} ${ampm}`;
}

function fmtDate(d) {
    if (!d) return null;
    if (d instanceof Date) return d.toISOString().split('T')[0];
    return String(d).split('T')[0];
}

router.get('/payroll/timesheets', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    try {
        // paid: whether payroll pays this shift (its class is Web Design 1, Web Design 2 or AS). A
        // dual-enrolled student's CS shifts aren't paid, and the student's page used to count them
        // into the estimated paycheck, so the real one came out lower than the estimate.
        // bonus: on-time bonuses this shift earns (0-2), by the same rule the
        // real paycheck uses (paystubs.js makeBonusCounter), so My Paycheck's
        // estimate matches what payroll pays (teacher 2026-12-04).
        const { rows, paidSections, bonusFor, paidMinutesFor, planFor, homeWeeks, otEligible } = await withConnection(async (connection) => {
            const [rows] = await connection.execute('SELECT * FROM timesheets WHERE student_id = ?', [student_id]);
            // Overtime days: Web Design classwork outside school hours (server/lib/overtime.js)
            // Home hours by workweek (Mon-Sun): class + home hours fill 40 at the regular rate, past 40 is overtime
            const homeWeeks = (await overtimeLib.weeksThrough(connection, [student_id], overtimeLib.OT_START, getLocalDateStr())).get(String(student_id)) || [];
            const paidSections = new Set();
            for (const sec of new Set(rows.map(r => r.section_id || ''))) {
                if (PAID_COURSE_IDS.has(await resolveCourseId(connection, sec))) paidSections.add(sec);
            }
            // Paid minutes and on-time bonuses by the rules the real paycheck uses (server/lib/workWeek.js:
            // from 1/5/2027 a class counts as 8-hour workdays, the 40-hour week).
            const rules = await require('../lib/workWeek').makeShiftRules(connection, rows);
            return { rows, paidSections, bonusFor: rules.bonus, paidMinutesFor: rules.paidMinutes, planFor: rules.plan, homeWeeks,
                otEligible: await overtimeLib.isWdStudent(connection, String(student_id)) };
        });

        const timesheets = rows.map(row => {
            const inMin = timeToMinutes(row.clock_in);
            const outMin = timeToMinutes(row.clock_out);
            return {
                ...row,
                // row.date arrives from mysql2 as a real Date object, which
                // JSON.stringifies to a full ISO datetime -- the student
                // payroll page used to re-parse that by appending "T12:00:00"
                // onto it (the same anti-pattern already fixed for
                // duration_minutes below), producing Invalid Date on every
                // row. Normalized to a plain YYYY-MM-DD here so nothing
                // downstream needs to re-derive it.
                date: fmtDate(row.date),
                clock_in_display: formatTimeOfDay(row.clock_in),
                clock_out_display: formatTimeOfDay(row.clock_out),
                duration_minutes: (inMin !== null && outMin !== null) ? Math.round(outMin - inMin) : null,
                // what payroll pays for it: real minutes before the 40-hour week, workday minutes from 1/5/2027
                paid_minutes: (inMin !== null && outMin !== null) ? Number(paidMinutesFor(row).toFixed(2)) : null,
                workdays: (planFor(row) && fmtDate(row.date) >= require('../lib/workWeek').WORK_WEEK_START) ? planFor(row).days : null,
                paid: paidSections.has(row.section_id || ''),
                bonus: bonusFor(row)
            };
        });
        // overtime: [{ date, home_minutes, ot_minutes }] -- ot_minutes are paid at 1.5x the hourly rate
        // home_weeks: [{ start, end, pay_period, class_hours, regular_hours, ot_hours, home_minutes, unpaid_minutes,
        //   in_progress, days: [{ day, home_minutes, unpaid_minutes, regular_hours, ot_hours }] }]
        const today = getLocalDateStr();
        const home_weeks = homeWeeks.filter(w => w.home_minutes > 0 || w.unpaid_minutes > 0 || w.end >= today)
            .map(w => ({ ...w, in_progress: w.end >= today }));
        // holidays: paid school holidays so far (8 hours each, server/lib/overtime.js), Web Design students only
        const holidays = otEligible ? overtimeLib.holidaysBetween(overtimeLib.OT_START, today) : [];
        res.json({ timesheets, home_weeks, holidays, overtime_eligible: otEligible, overtime_start: overtimeLib.OT_START,
            holiday_work_multiplier: overtimeLib.HOLIDAY_WORK_MULTIPLIER,
            week_hours: overtimeLib.WEEK_HOURS, ot_multiplier: overtimeLib.OT_MULTIPLIER, minutes_per_ot_hour: overtimeLib.REAL_MINUTES_PER_OT_HOUR });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch timesheets' }); }
});

router.get('/admin/payroll/roster', async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await ensureRateColumn(connection); // a raise's own rate (server/lib/payRate.js)
            // Current-year, not-archived only -- matches the scoping payroll
            // runs use (server/routes/paystubs.js computePayrollForPeriod), so
            // the course checklist this feeds on Run Payroll doesn't offer
            // courses/sections that don't actually apply to anyone current.
            // Advanced Studies students carry "AS-B2" (the real B2 period,
            // tracked separately from WD2 for grading), which isn't a real
            // bell_schedule period_label either -- stripping a leading "AS-"
            // before the check recovers it without losing the legacy-label
            // filter this exists for. Same fix as computePayrollForPeriod.
            const [rows] = await connection.execute(`
                SELECT s.student_id, s.first_name, s.last_name, s.section_id, s.username,
                       COALESCE(pr.title, 'Web Developer') AS pay_role_title,
                       COALESCE(${currentRateSql('s', 'pr')}, 35.00) AS hourly_rate
                FROM students s
                LEFT JOIN pay_roles pr ON s.role_id = pr.id
                WHERE (s.role IS NULL OR LOWER(s.role) NOT IN ('admin', 'teacher'))
                  AND (s.section_id IS NULL OR s.section_id != 'Teacher')
                  AND (s.archived IS NULL OR s.archived = 0)
                  AND s.school_year = ?
                  AND (s.section_id IN (SELECT DISTINCT period_label FROM bell_schedule)
                       OR REPLACE(s.section_id, 'AS-', '') IN (SELECT DISTINCT period_label FROM bell_schedule))
                ORDER BY s.last_name ASC, s.first_name ASC
            `, [getCurrentSchoolYear()]);
            // Same section_id -> course_id resolution payroll runs use (raw
            // students.course_id is NULL for a lot of legacy enrollments), so
            // the course checklist on the Run Payroll page groups students the
            // same way a run actually will.
            const courseIdBySection = new Map();
            for (const r of rows) {
                const key = r.section_id || '';
                if (!courseIdBySection.has(key)) courseIdBySection.set(key, await resolveCourseId(connection, key));
                r.course_id = courseIdBySection.get(key);
            }
            const courseIds = [...new Set(rows.map(r => r.course_id).filter(Boolean))];
            let courseNames = {};
            if (courseIds.length > 0) {
                const [courseRows] = await connection.execute(
                    `SELECT course_id, course_name FROM courses WHERE course_id IN (${courseIds.map(() => '?').join(',')})`,
                    courseIds
                );
                courseNames = Object.fromEntries(courseRows.map(c => [c.course_id, c.course_name]));
            }
            rows.forEach(r => { r.course_name = courseNames[r.course_id] || r.course_id || 'Unassigned'; });
            return rows;
        });
        res.json({ roster: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch payroll roster' }); }
});

// Each shift's paid minutes and on-time bonuses by the paycheck's own rules (server/lib/workWeek.js: from
// 1/5/2027 a class counts as 8-hour workdays), so the Payroll page's estimates match the real run.
async function withPayRules(connection, rows) {
    const rules = await require('../lib/workWeek').makeShiftRules(connection, rows);
    return rows.map(r => ({ ...r, paid_minutes: (r.clock_in && r.clock_out) ? Number(rules.paidMinutes(r).toFixed(2)) : null, bonus: rules.bonus(r) }));
}

router.get('/admin/payroll/timesheets-daily', async (req, res) => {
    const { date } = req.query;
    if (!date) return res.status(400).json({ error: 'date is required' });
    try {
        const rows = await withConnection(async (connection) => {
            const [rows] = await connection.execute('SELECT * FROM timesheets WHERE date = ? ORDER BY student_id, id', [date]);
            return withPayRules(connection, rows);
        });
        res.json({ timesheets: rows.map(r => ({ ...r, date: fmtDate(r.date) })) });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch daily timesheets' }); }
});

router.get('/admin/payroll/timesheets-period', async (req, res) => {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: 'from and to are required' });
    try {
        const rows = await withConnection(async (connection) => {
            const [rows] = await connection.execute('SELECT * FROM timesheets WHERE date >= ? AND date <= ? ORDER BY student_id, date ASC, id ASC', [from, to]);
            // overtime: seconds of Web Design classwork outside school hours, per student (server/lib/overtime.js)
            // home: each student's home hours and overtime for the workweeks this pay period pays (their
            // Sunday is in it), by server/lib/overtime.js
            await overtimeLib.ensureTable(connection);
            const [who] = await connection.execute('SELECT DISTINCT student_id FROM student_overtime_time WHERE day BETWEEN ? AND ?',
                [overtimeLib.addDays(String(from), -6), to]);
            const weeks = await overtimeLib.weeksPaidIn(connection, who.map(r => r.student_id), from, to);
            const home = {};
            for (const [sid, ws] of weeks) {
                const t = ws.reduce((a, w) => ({ regular_hours: a.regular_hours + w.regular_hours, ot_hours: a.ot_hours + w.ot_hours,
                    holiday_work_hours: a.holiday_work_hours + w.holiday_work_hours,
                    home_minutes: a.home_minutes + w.home_minutes, unpaid_minutes: a.unpaid_minutes + w.unpaid_minutes }),
                    { regular_hours: 0, ot_hours: 0, holiday_work_hours: 0, home_minutes: 0, unpaid_minutes: 0 });
                if (t.home_minutes > 0 || t.unpaid_minutes > 0) home[sid] = t;
            }
            return { rows: await withPayRules(connection, rows), home };
        });
        // holidays: paid school holidays in this period (8 hours each for every Web Design student)
        res.json({ timesheets: rows.rows.map(r => ({ ...r, date: fmtDate(r.date) })), home: rows.home,
            holidays: overtimeLib.holidaysBetween(from, to), holiday_work_multiplier: overtimeLib.HOLIDAY_WORK_MULTIPLIER,
            minutes_per_ot_hour: overtimeLib.REAL_MINUTES_PER_OT_HOUR, ot_multiplier: overtimeLib.OT_MULTIPLIER });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch period timesheets' }); }
});

// POST /admin/payroll/auto-clockout?date=YYYY-MM-DD -- manually force the
// same sweep server/jobs/autoClockout.js runs automatically every day at
// 2:30 PM, for whichever date the teacher is currently reviewing (defaults
// to today). Staff-only since it writes real clock_out times.
router.post('/admin/payroll/auto-clockout', requireStaff, async (req, res) => {
    const date = req.body?.date || req.query?.date;
    try {
        const result = await runAutoClockout(date);
        res.json({ success: true, ...result });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, error: 'Failed to run auto clock-out' });
    }
});

router.post('/admin/update-student-role', async (req, res) => {
    const { student_id, role_id } = req.body;
    try {
        await withConnection((connection) => connection.execute(
            'UPDATE students SET role_id = ? WHERE student_id = ?',
            [role_id, student_id]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to update student role' }); }
});

module.exports = router;
module.exports.PAID_COURSE_IDS = PAID_COURSE_IDS;
