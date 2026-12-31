const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { checkRehires } = require('../lib/jobStatus');
const { ensureRateColumn } = require('../lib/payRate');
const { resolveCourseId, getCurrentSchoolYear, requireSelfOrStaff, timeToMinutes } = require('../helpers');
const workWeek = require('../lib/workWeek');
const overtime = require('../lib/overtime');
const { computeStudentGrade } = require('../gradeCalc');
const accommodations = require('../lib/accommodations');
const lateEnrollment = require('../lib/lateEnrollment');
const semester = require('../lib/semester');

// On-time bonus a punch: $5, $10 from the 1/1/2027 paycheck on (workWeek.onTimeBonusFor)
// Backfill baseline for students.role_history -- safely before any shift
// this school year, so date-based rate lookups always have a row to fall
// back on even for a student who's never had an explicit role change.
const HISTORY_BACKFILL_DATE = '2026-07-01';

// mysql2 returns DATE columns as JS Date objects (local-timezone fields set
// to match the stored date exactly) -- reading fields directly avoids the
// UTC-conversion day-shift .toISOString() would introduce. Same helper as
// server/routes/gradebook.js.
function formatDbDate(d) {
    if (!d) return '';
    if (typeof d === 'string') return d.split('T')[0].split(' ')[0];
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// Pay date is always the calendar day right after the period ends -- a
// period ending the 15th pays the 16th, one ending on the last day of the
// month pays the 1st of the next. Computed once per run (same for every
// student in it) and frozen on payroll_runs so it doesn't drift if
// viewed/printed later.
function getLocalDateStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeNextPayDate(fromDateStr) {
    const [y, m, d] = fromDateStr.split('-').map(Number);
    const next = new Date(y, m - 1, d + 1); // JS Date normalizes day-of-month overflow (e.g. Aug 31 + 1 -> Sep 1)
    return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
}

// students.course_id is NULL for a lot of legacy-enrolled students (confirmed
// live -- WD1-B4/WD1-B6/WD2-A3/CS-B8 etc. all rely on section_id resolution
// instead), so filtering/grouping payroll by the raw column would silently
// drop them. Resolve through the same class_sections/legacy-prefix lookup
// gradebook.js already uses for grades, once per distinct section_id.
async function resolveEffectiveCourseIds(connection, students) {
    const bySection = new Map();
    for (const s of students) {
        const key = s.section_id || '';
        if (!bySection.has(key)) bySection.set(key, await resolveCourseId(connection, key));
    }
    return students.map(s => ({ ...s, effective_course_id: bySection.get(s.section_id || '') }));
}

// A student's PRIMARY section (students.section_id) is only one of possibly
// several classes they're actually in -- student_additional_sections covers
// e.g. an Intervention student who's also genuinely enrolled in a real CS/WD
// period. Payroll used to only ever look at the primary section, so a
// student whose main/primary class is Comp Sci but who's also in Web Design
// as an additional section was silently skipped from every Web Design
// payroll run. Returns student_id -> Set of every course_id they belong to
// (primary + all additional), so membership tests can check the whole set.
async function resolveAllCourseIdsByStudent(connection, students) {
    const byStudent = new Map();
    for (const s of students) {
        byStudent.set(s.student_id, new Set([s.effective_course_id].filter(Boolean)));
    }
    if (students.length === 0) return byStudent;
    const ids = students.map(s => s.student_id);
    const [additional] = await connection.execute(
        `SELECT student_id, section_id FROM student_additional_sections WHERE student_id IN (${ids.map(() => '?').join(',')})`,
        ids
    );
    const bySection = new Map();
    for (const row of additional) {
        const key = row.section_id || '';
        if (!bySection.has(key)) bySection.set(key, await resolveCourseId(connection, key));
        const courseId = bySection.get(key);
        if (!courseId) continue;
        if (!byStudent.has(row.student_id)) byStudent.set(row.student_id, new Set());
        byStudent.get(row.student_id).add(courseId);
    }
    return byStudent;
}

async function ensurePaystubTables() {
    try {
        await withConnection(async (connection) => {
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS payroll_runs (
                id           INT AUTO_INCREMENT PRIMARY KEY,
                period_start DATE NOT NULL,
                period_end   DATE NOT NULL,
                pay_date     DATE NULL,
                run_by       VARCHAR(100),
                notes        TEXT,
                is_finalized TINYINT(1) DEFAULT 1,
                run_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_period (period_start, period_end)
            )
        `);
        // printed_at: NULL means "paystubs not printed yet". The automatic
        // midnight payroll (server/jobs/autoPayroll.js) leaves it NULL so the
        // teacher gets a "ready to print" banner; manual runs and every run
        // that existed before this column are treated as already handled.
        const [printedCol] = await connection.execute(`SHOW COLUMNS FROM payroll_runs LIKE 'printed_at'`);
        if (printedCol.length === 0) {
            await connection.execute(`ALTER TABLE payroll_runs ADD COLUMN printed_at TIMESTAMP NULL DEFAULT NULL`);
            await connection.execute(`UPDATE payroll_runs SET printed_at = run_at WHERE printed_at IS NULL`);
        }
        const [payDateCols] = await connection.execute(`SHOW COLUMNS FROM payroll_runs LIKE 'pay_date'`);
        if (payDateCols.length === 0) {
            await connection.execute(`ALTER TABLE payroll_runs ADD COLUMN pay_date DATE NULL`);
        }
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS student_paystubs (
                id               INT AUTO_INCREMENT PRIMARY KEY,
                payroll_run_id   INT NOT NULL,
                student_id       VARCHAR(50) NOT NULL,
                role_title       VARCHAR(100),
                hourly_rate      DECIMAL(8,2) DEFAULT 0,
                regular_hours    DECIMAL(10,4) DEFAULT 0,
                bonus_count      INT DEFAULT 0,
                bonus_rate       DECIMAL(8,2) DEFAULT 5.00,
                gross_pay        DECIMAL(10,2) DEFAULT 0,
                fed_tax          DECIMAL(10,2) DEFAULT 0,
                ss_tax           DECIMAL(10,2) DEFAULT 0,
                med_tax          DECIMAL(10,2) DEFAULT 0,
                total_deductions DECIMAL(10,2) DEFAULT 0,
                net_pay          DECIMAL(10,2) DEFAULT 0,
                ytd_gross        DECIMAL(10,2) DEFAULT 0,
                generated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_stub (payroll_run_id, student_id),
                FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id)
            )
        `);
        // Marks which run (if any) has already paid a given shift, so the
        // same hours can never be counted into two different payroll runs.
        // Re-running the SAME run releases its own claims first (see the
        // /admin/payroll/run handler), so this only blocks a DIFFERENT run
        // from re-claiming hours, not a legitimate re-run of one period.
        const [cols] = await connection.execute(`SHOW COLUMNS FROM timesheets LIKE 'paid_run_id'`);
        if (cols.length === 0) {
            await connection.execute(`ALTER TABLE timesheets ADD COLUMN paid_run_id INT NULL`);
        }

        // students.role_id is only ever "the role right now" -- no memory of
        // when it changed. That's not good enough for payroll: a rate change
        // mid-pay-period needs the OLD rate applied to shifts before the
        // change and the NEW rate after, within the same run. This table is
        // the source of truth for "which role was this student under on a
        // given date"; students.role_id stays as a plain current-state
        // convenience pointer for the many places that already read it.
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS student_role_history (
                id             INT AUTO_INCREMENT PRIMARY KEY,
                student_id     VARCHAR(50) NOT NULL,
                role_id        INT NOT NULL,
                effective_date DATE NOT NULL,
                created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_student_date (student_id, effective_date)
            )
        `);
        const [[{ cnt }]] = await connection.execute('SELECT COUNT(*) AS cnt FROM student_role_history');
        if (cnt === 0) {
            // One-time backfill: give every student with a role_id today a
            // starting history row, so nobody's rate lookup comes up empty.
            await connection.execute(
                `INSERT INTO student_role_history (student_id, role_id, effective_date)
                 SELECT student_id, role_id, ? FROM students WHERE role_id IS NOT NULL`,
                [HISTORY_BACKFILL_DATE]
            );
        }

        const [ptCols] = await connection.execute(`SHOW COLUMNS FROM student_paystubs LIKE 'earnings_lines'`);
        if (ptCols.length === 0) {
            await connection.execute(`ALTER TABLE student_paystubs ADD COLUMN earnings_lines TEXT NULL`);
        }
        const [tardyCols] = await connection.execute(`SHOW COLUMNS FROM student_paystubs LIKE 'tardy_count'`);
        if (tardyCols.length === 0) {
            await connection.execute(`ALTER TABLE student_paystubs ADD COLUMN tardy_count INT DEFAULT 0`);
        }

        // One-time pay that isn't hours or the on-time bonus -- first used for
        // the 12/15 "Christmas Bonus" (teacher 12/4: the on-time bonus was
        // never paid Aug-Nov, pay it back under that name). Each row is paid
        // exactly once, on the first paycheck whose period ends on/after
        // pay_on, as its own earnings line (label + amount). note is
        // teacher-only and never sent to students.
        await connection.execute(`
            CREATE TABLE IF NOT EXISTS pay_extras (
                id          INT AUTO_INCREMENT PRIMARY KEY,
                student_id  VARCHAR(50) NOT NULL,
                label       VARCHAR(100) NOT NULL,
                amount      DECIMAL(10,2) NOT NULL,
                pay_on      DATE NOT NULL,
                note        TEXT NULL,
                paid_run_id INT NULL,
                created_by  VARCHAR(100) NULL,
                created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_student (student_id),
                INDEX idx_run (paid_run_id)
            )
        `);
        // extra_pay / extra_net: how much of gross / net came from pay_extras,
        // so the Budget Game can leave a one-time bonus out of "average
        // paycheck" (rent, loan limits) while still depositing all of it.
        // overtime_*: home classwork outside school hours (server/lib/overtime.js, from 1/5/2027);
        // overtime_net is left out of the Budget Game's "average paycheck" the same way.
        for (const [col, def] of [['extra_lines', 'TEXT NULL'], ['extra_pay', 'DECIMAL(10,2) NOT NULL DEFAULT 0'], ['extra_net', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
                                  ['overtime_hours', 'DECIMAL(10,4) NOT NULL DEFAULT 0'], ['overtime_pay', 'DECIMAL(10,2) NOT NULL DEFAULT 0'], ['overtime_net', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
                                  // home_*: home hours at the regular rate (the 40-hour week's make-up hours)
                                  ['home_hours', 'DECIMAL(10,4) NOT NULL DEFAULT 0'], ['home_pay', 'DECIMAL(10,2) NOT NULL DEFAULT 0'], ['home_net', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
                                  // holiday_*: 8 hours' holiday pay a school holiday; holiday_work_*: classwork at home on one (2x)
                                  ['holiday_hours', 'DECIMAL(10,4) NOT NULL DEFAULT 0'], ['holiday_pay', 'DECIMAL(10,2) NOT NULL DEFAULT 0'], ['holiday_net', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
                                  ['holiday_work_hours', 'DECIMAL(10,4) NOT NULL DEFAULT 0'], ['holiday_work_pay', 'DECIMAL(10,2) NOT NULL DEFAULT 0'], ['holiday_work_net', 'DECIMAL(10,2) NOT NULL DEFAULT 0']]) {
            const [have] = await connection.execute(`SHOW COLUMNS FROM student_paystubs LIKE '${col}'`);
            if (have.length === 0) await connection.execute(`ALTER TABLE student_paystubs ADD COLUMN ${col} ${def}`);
        }
        });
    } catch (e) {
        console.error('[paystubs] Migration error:', e.message);
    }
}

// Sorted (oldest-first) per-student role history, joined to pay_roles for
// the title/rate that was actually in effect at each point.
async function getRoleHistoryByStudent(connection, studentIds) {
    if (studentIds.length === 0) return {};
    // hourly_rate: the student's own rate when a performance-review raise set
    // one (server/lib/payRate.js), else the title's. Same-date rows keep the
    // order they were written in, so the newest one wins that day.
    await ensureRateColumn(connection);
    const [rows] = await connection.execute(`
        SELECT h.student_id, h.effective_date, r.id AS role_id, r.title,
               COALESCE(h.hourly_rate, r.hourly_rate) AS hourly_rate
        FROM student_role_history h
        JOIN pay_roles r ON h.role_id = r.id
        WHERE h.student_id IN (${studentIds.map(() => '?').join(',')})
        ORDER BY h.student_id, h.effective_date ASC, h.id ASC
    `, studentIds);
    const byStudent = {};
    rows.forEach(r => {
        if (!byStudent[r.student_id]) byStudent[r.student_id] = [];
        byStudent[r.student_id].push({ ...r, effective_date: formatDbDate(r.effective_date) });
    });
    return byStudent;
}

// Which role was in effect on a given shift date -- the latest history row
// whose effective_date is on or before that date. If a shift somehow
// predates every history row (shouldn't happen once backfilled), falls
// back to the earliest known row rather than silently dropping the shift.
function resolveRoleForDate(historyRows, dateStr) {
    if (!historyRows || historyRows.length === 0) return null;
    let match = null;
    for (const h of historyRows) {
        if (h.effective_date <= dateStr) match = h;
        else break;
    }
    return match || historyRows[0];
}

// On-time bonus: $5 for clocking in on time and $5 for staying until the end
// of class. It used to be counted from timesheets.in_answer/out_answer ===
// 'On Time', but those columns hold the clock-in question's ANSWER now, so
// every run since August paid $0 in bonuses (teacher 2026-12-04: fix it).
// Judged from the real clock times against the bell schedule instead, the
// same rule the admin Payroll page shows (js/admin/payroll.js
// calcClockInStatus/calcClockOutStatus):
//   in:  any time up to 5 minutes after the bell (early counts)
//   out: 5 minutes before the bell or later -- but not an AUTO clock-out,
//        which is the system filling in for a student who never clocked out.
// A day with no bell time resolved (summer, a period not on the schedule)
// gets the benefit of the doubt, as the admin page does.
// On-time bonuses for each shift: the same rule the real paycheck and My Paycheck's estimate use. The
// rules live in server/lib/workWeek.js (two on-time punches per class before the 40-hour week, four in
// an 85-minute class from 1/5/2027 on: in, out at halfway, back in, out).
async function makeBonusCounter(connection, shifts) {
    return (await workWeek.makeShiftRules(connection, shifts)).bonus;
}

// Shared by the preview (dry run) and run (persists) endpoints so preview
// numbers are always exactly what a run will actually charge. Only sums
// timesheet rows no other payroll run has already claimed (paid_run_id IS
// NULL) -- callers that are about to persist a run are responsible for
// releasing that run's own prior claims first so re-running one period
// stays idempotent instead of finding zero unpaid hours the second time.
//
// Rate is resolved PER SHIFT from student_role_history, not once per
// student -- a mid-period role change (e.g. promoted from Intern to Web
// Developer partway through a pay period) correctly pays the old rate for
// shifts before the change and the new rate after, in the same run.
async function computePayrollForPeriod(connection, { period_start, period_end, course_ids, ownRunId }) {
    // Same current-year + not-archived scoping as the tardy tracker
    // (server/routes/tardy.js) -- this query had neither, so a payroll run
    // pulled in every student ever enrolled, prior years and archived
    // students included, not just the currently-rostered ones.
    // Also scoped to real, current bell-schedule periods (A1, A3, A5, B2,
    // B4, B6, B8, INTV, ...) -- some students still carry stale legacy
    // section_id labels ("WD1-A1", "WD1-B4", "T1", etc.) left over from a
    // previous section-naming scheme. Those aren't real current periods,
    // but they were still passing the archived/school_year check above,
    // so a payroll run was sweeping in every one of them as extra
    // students who don't actually belong on this pay period.
    // Advanced Studies students carry "AS-B2" (they sit in the real B2
    // period, same room/time as WD2, tracked separately for grading) --
    // that compound label isn't a real bell_schedule period_label either,
    // so it was being caught by this same filter and silently excluding
    // every AS student from every payroll run ever since. Stripping a
    // leading "AS-" before the bell_schedule check recovers the real
    // period underneath without loosening the filter for the actual
    // legacy junk labels it exists to exclude.
    const [allStudents] = await connection.execute(`
        SELECT s.student_id, s.first_name, s.last_name, s.section_id, s.course_id,
               COALESCE(r.title, 'Web Developer')                   AS role_title,
               COALESCE(CAST(r.hourly_rate AS DECIMAL(8,2)), 35.00) AS hourly_rate
        FROM students s
        LEFT JOIN pay_roles r ON s.role_id = r.id
        WHERE (s.role IS NULL OR LOWER(s.role) NOT IN ('admin','teacher'))
          AND (s.section_id IS NULL OR s.section_id != 'Teacher')
          AND (s.archived IS NULL OR s.archived = 0)
          AND s.school_year = ?
          AND (s.section_id IN (SELECT DISTINCT period_label FROM bell_schedule)
               OR REPLACE(s.section_id, 'AS-', '') IN (SELECT DISTINCT period_label FROM bell_schedule))`, [getCurrentSchoolYear()]);
    const resolved = await resolveEffectiveCourseIds(connection, allStudents);
    const hasFilter = Array.isArray(course_ids) && course_ids.length > 0;
    let students = resolved;
    if (hasFilter) {
        // Membership checks the student's FULL set of courses (primary +
        // any additional sections), not just their primary -- see
        // resolveAllCourseIdsByStudent's comment for why this matters.
        const courseSetByStudent = await resolveAllCourseIdsByStudent(connection, resolved);
        students = resolved.filter(s => {
            const studentCourses = courseSetByStudent.get(s.student_id) || new Set([s.effective_course_id]);
            return course_ids.some(cid => studentCourses.has(cid));
        });
    }

    // A shift already claimed by THIS SAME period's own prior run still
    // counts as "available" -- actually clicking Run releases those claims
    // before recomputing (see /admin/payroll/run below), so a preview that
    // didn't also account for them would show an already-run period as
    // missing students/hours it will really have once run for real.
    const [timesheets] = await connection.execute(
        ownRunId
            ? 'SELECT * FROM timesheets WHERE date >= ? AND date <= ? AND (paid_run_id IS NULL OR paid_run_id = ?)'
            : 'SELECT * FROM timesheets WHERE date >= ? AND date <= ? AND paid_run_id IS NULL',
        ownRunId ? [period_start, period_end, ownRunId] : [period_start, period_end]
    );
    // When scoped to specific course(s), only count a shift if the shift's
    // OWN section resolves to one of those courses -- otherwise a
    // dual-enrolled student's hours from their OTHER class would get paid
    // out (and claimed via paid_run_id) under the wrong course's run.
    let relevantTimesheets = timesheets;
    if (hasFilter) {
        const shiftCourseBySection = new Map();
        relevantTimesheets = [];
        for (const t of timesheets) {
            const key = t.section_id || '';
            if (!shiftCourseBySection.has(key)) shiftCourseBySection.set(key, await resolveCourseId(connection, key));
            if (course_ids.includes(shiftCourseBySection.get(key))) relevantTimesheets.push(t);
        }
    }
    const tsMap = {};
    relevantTimesheets.forEach(t => {
        if (!tsMap[t.student_id]) tsMap[t.student_id] = [];
        tsMap[t.student_id].push(t);
    });

    const historyByStudent = await getRoleHistoryByStudent(connection, students.map(s => s.student_id));
    // Paid minutes and on-time bonuses per shift (server/lib/workWeek.js: from 1/5/2027 a class counts as
    // 8-hour workdays, the 40-hour week).
    const shiftRules = await workWeek.makeShiftRules(connection, relevantTimesheets);
    const bonusFor = shiftRules.bonus;

    const studentIds = students.map(s => s.student_id);
    let tardyMap = {};
    if (studentIds.length > 0) {
        const [tardyRows] = await connection.execute(
            `SELECT student_id, COUNT(*) AS tardy_count FROM tardy_passes
             WHERE student_id IN (${studentIds.map(() => '?').join(',')})
               AND DATE(created_at) BETWEEN ? AND ?
             GROUP BY student_id`,
            [...studentIds, period_start, period_end]
        );
        tardyRows.forEach(r => { tardyMap[r.student_id] = r.tardy_count; });
    }

    // One-time pay (pay_extras) that belongs on this paycheck: due by the end
    // of the period and not paid by another run. runPayroll releases its own
    // run's claims first, the same way it does for timesheets.
    const extrasMap = {};
    if (studentIds.length > 0) {
        const [extraRows] = await connection.execute(
            `SELECT id, student_id, label, amount FROM pay_extras
             WHERE pay_on <= ? AND (paid_run_id IS NULL${ownRunId ? ' OR paid_run_id = ?' : ''})
               AND student_id IN (${studentIds.map(() => '?').join(',')})
             ORDER BY id`,
            [period_end, ...(ownRunId ? [ownRunId] : []), ...studentIds]
        );
        extraRows.forEach(r => { (extrasMap[r.student_id] = extrasMap[r.student_id] || []).push(r); });
    }

    // Prior-period YTD gross (same calendar year, before this period)
    const [ytdPrior] = await connection.execute(`
        SELECT sp.student_id, COALESCE(SUM(sp.gross_pay), 0) AS prior_gross
        FROM student_paystubs sp
        JOIN payroll_runs pr ON sp.payroll_run_id = pr.id
        WHERE YEAR(pr.period_end) = YEAR(?) AND pr.period_end < ?
        GROUP BY sp.student_id
    `, [period_end, period_end]);
    const ytdMap = {};
    ytdPrior.forEach(r => { ytdMap[r.student_id] = Number(r.prior_gross); });

    // Home hours + overtime: Web Design classwork done outside school hours (server/lib/overtime.js).
    // Paid by workweek (Mon-Sun) on the paycheck that holds the week's Sunday: class + home hours fill
    // 40 at the regular rate, home hours past 40 are overtime. Pay periods don't overlap, so a week is
    // paid exactly once.
    const homeWeeks = await overtime.weeksPaidIn(connection, studentIds, period_start, period_end);
    // Holiday pay: 8 hours for each school holiday in this period, every Web Design student (not one who joined
    // the class after the holiday). Paid by the holiday's date, like class shifts.
    const holidays = overtime.holidaysBetween(period_start, period_end);
    const wdIds = new Set();
    const lateJoins = holidays.length ? await lateEnrollment.lateMap(connection) : new Map();
    if (holidays.length) for (const sid of studentIds) if (await overtime.isWdStudent(connection, String(sid))) wdIds.add(String(sid));

    return students.map(s => {
        const shifts = tsMap[s.student_id] || [];
        const history = historyByStudent[s.student_id] || [];
        const fallbackRate = Number(s.hourly_rate) || 35;
        const timesheetIds = [];
        let bonusCount = 0;

        // One bucket per distinct role that actually applied to a shift in
        // this period -- usually just one, but a mid-period rate change
        // produces two (or more) lines, each at its own correct rate.
        // Keyed by title AND rate: a raise mid-period is a second line at the
        // new rate even though the title didn't change.
        const buckets = new Map(); // "role_id|rate" -> { role_title, rate, mins }
        for (const t of shifts) {
            timesheetIds.push(t.id);
            const role = resolveRoleForDate(history, t.date instanceof Date ? formatDbDate(t.date) : String(t.date).split('T')[0])
                || { role_id: 'fallback', title: s.role_title, hourly_rate: fallbackRate };
            const bucketKey = `${role.role_id}|${Number(role.hourly_rate).toFixed(2)}`;
            if (!buckets.has(bucketKey)) buckets.set(bucketKey, { role_title: role.title, rate: Number(role.hourly_rate), mins: 0 });

            const mins = shiftRules.paidMinutes(t);
            if (mins > 0) buckets.get(bucketKey).mins += mins;
            bonusCount += bonusFor(t);
        }

        const earningsLines = [...buckets.values()]
            .filter(b => b.mins > 0)
            .map(b => ({ role_title: b.role_title, rate: b.rate, hours: Number((b.mins / 60).toFixed(4)) }));

        const regularHours = earningsLines.reduce((sum, l) => sum + l.hours, 0);
        const regularPay = earningsLines.reduce((sum, l) => sum + l.hours * l.rate, 0);

        // Home hours (regular rate, up to 40 a week) and overtime (1.5x, past 40): each day at the rate
        // the student had that day, one line per kind and rate
        const homeBuckets = new Map();   // "kind|rate" -> { kind, base, hours, names }; kind: home, ot, holiday, hwork
        const addHours = (kind, base, hours, name) => {
            const key = `${kind}|${base.toFixed(2)}`;
            if (!homeBuckets.has(key)) homeBuckets.set(key, { kind, base, hours: 0, names: [] });
            const b = homeBuckets.get(key);
            b.hours += hours;
            if (name && !b.names.includes(name)) b.names.push(name);
        };
        if (wdIds.has(String(s.student_id))) {
            const joined = (lateJoins.get(String(s.student_id)) || {})[s.effective_course_id];
            for (const h of holidays) {
                if (joined && joined > h.date) continue;
                const role = resolveRoleForDate(history, h.date) || { title: s.role_title, hourly_rate: fallbackRate };
                addHours('holiday', Number(role.hourly_rate), h.hours, h.name);
            }
        }
        for (const w of homeWeeks.get(String(s.student_id)) || []) {
            for (const d of w.days) {
                const role = resolveRoleForDate(history, d.day) || { title: s.role_title, hourly_rate: fallbackRate };
                const base = Number(role.hourly_rate);
                if (d.holiday_work_hours > 0) addHours('hwork', base, d.holiday_work_hours, d.holiday);
                for (const [kind, hours] of [['home', d.regular_hours], ['ot', d.ot_hours]]) {
                    if (hours > 0) addHours(kind, base, hours);
                }
            }
        }
        const KINDS = {
            holiday: { title: 'Holiday Pay', flag: 'holiday', mult: 1, order: 0 },
            home: { title: 'Home Hours', flag: 'home', mult: 1, order: 1 },
            ot: { title: 'Overtime', flag: 'overtime', mult: overtime.OT_MULTIPLIER, order: 2 },
            hwork: { title: 'Holiday Work', flag: 'holiday_work', mult: overtime.HOLIDAY_WORK_MULTIPLIER, order: 3 }
        };
        const homeLines = [...homeBuckets.values()].map(b => ({
            role_title: KINDS[b.kind].title, [KINDS[b.kind].flag]: true, base_rate: b.base,
            rate: Number((b.base * KINDS[b.kind].mult).toFixed(2)), hours: Number(b.hours.toFixed(4)),
            ...(b.kind === 'holiday' ? { names: b.names.join(', ') } : { home_minutes: Math.round(b.hours * overtime.REAL_MINUTES_PER_OT_HOUR) }),
            ...(b.kind === 'hwork' ? { names: b.names.join(', ') } : {}), _order: KINDS[b.kind].order }))
            .filter(l => l.hours > 0)
            .sort((a, b) => a._order - b._order)
            .map(({ _order, ...l }) => l);
        earningsLines.push(...homeLines);
        const otLines = homeLines.filter(l => l.overtime), makeupLines = homeLines.filter(l => l.home);
        const holidayLines = homeLines.filter(l => l.holiday), hworkLines = homeLines.filter(l => l.holiday_work);
        const sumHours = ls => ls.reduce((sum, l) => sum + l.hours, 0);
        const sumPay = ls => Number(ls.reduce((sum, l) => sum + l.hours * l.rate, 0).toFixed(2));
        const holidayHours = sumHours(holidayLines), holidayPay = sumPay(holidayLines);
        const holidayWorkHours = sumHours(hworkLines), holidayWorkPay = sumPay(hworkLines);
        const overtimeHours = otLines.reduce((sum, l) => sum + l.hours, 0);
        const overtimePay = Number(otLines.reduce((sum, l) => sum + l.hours * l.rate, 0).toFixed(2));
        const homeHours = makeupLines.reduce((sum, l) => sum + l.hours, 0);
        const homePay = Number(makeupLines.reduce((sum, l) => sum + l.hours * l.rate, 0).toFixed(2));

        const extras = extrasMap[s.student_id] || [];
        const extraPay = Number(extras.reduce((sum, e) => sum + Number(e.amount), 0).toFixed(2));
        const bonusRate = workWeek.onTimeBonusFor(period_start);
        const gross = Number((regularPay + homePay + overtimePay + holidayPay + holidayWorkPay + bonusCount * bonusRate + extraPay).toFixed(2));
        const fedTax = Number((gross * 0.10).toFixed(2));
        const ssTax = Number((gross * 0.062).toFixed(2));
        const medTax = Number((gross * 0.0145).toFixed(2));
        const totalDed = Number((fedTax + ssTax + medTax).toFixed(2));
        const net = Number((gross - totalDed).toFixed(2));
        // Taxes are flat percentages, so the extras' share of net is their share of gross.
        const extraNet = gross > 0 ? Number((extraPay * net / gross).toFixed(2)) : 0;
        const overtimeNet = gross > 0 ? Number((overtimePay * net / gross).toFixed(2)) : 0;
        const homeNet = gross > 0 ? Number((homePay * net / gross).toFixed(2)) : 0;
        const holidayNet = gross > 0 ? Number((holidayPay * net / gross).toFixed(2)) : 0;
        const holidayWorkNet = gross > 0 ? Number((holidayWorkPay * net / gross).toFixed(2)) : 0;
        const ytdGross = Number(((ytdMap[s.student_id] || 0) + gross).toFixed(2));
        // Header/summary role shown on the stub -- the role effective at
        // period end (most recent), since that's "who they are now" even
        // if earlier shifts in the same period paid at an older rate.
        const currentRole = resolveRoleForDate(history, period_end) || { title: s.role_title, hourly_rate: fallbackRate };

        return {
            student_id: s.student_id, first_name: s.first_name, last_name: s.last_name,
            section_id: s.section_id, course_id: s.effective_course_id,
            role_title: currentRole.title, hourly_rate: Number(currentRole.hourly_rate),
            shifts: shifts.length, regular_hours: regularHours, bonus_count: bonusCount,
            bonus_rate: bonusRate, gross_pay: gross, fed_tax: fedTax, ss_tax: ssTax,
            med_tax: medTax, total_deductions: totalDed, net_pay: net, ytd_gross: ytdGross,
            timesheet_ids: timesheetIds, earnings_lines: earningsLines,
            tardy_count: tardyMap[s.student_id] || 0,
            extra_lines: extras.map(e => ({ label: e.label, amount: Number(e.amount) })),
            extra_ids: extras.map(e => e.id), extra_pay: extraPay, extra_net: extraNet,
            overtime_hours: overtimeHours, overtime_pay: overtimePay, overtime_net: overtimeNet,
            home_hours: homeHours, home_pay: homePay, home_net: homeNet,
            holiday_hours: holidayHours, holiday_pay: holidayPay, holiday_net: holidayNet,
            holiday_work_hours: holidayWorkHours, holiday_work_pay: holidayWorkPay, holiday_work_net: holidayWorkNet,
            home_minutes: homeLines.reduce((sum, l) => sum + l.home_minutes, 0)
        };
    });
}

ensurePaystubTables();

// 5 Star points are only ever earned from Web Design pay, never Computer
// Science or anything else -- but a dual-enrolled student's paystub
// (student_paystubs) is one COMBINED figure for the whole pay period, not
// split by course, so a student who's primarily CS but also clocks real
// shifts in a WD1/WD2 period (confirmed live: Triston Hopper, Malachi De
// Dios Cayetano, Xavier Reyes Mascarua all have real A1 shifts mixed into
// the same pay period as their B4/B6/A3 CS shifts) would otherwise get
// points on their CS pay too. Re-derives the WD-only share directly from
// this student's own timesheets for the period -- the fraction of their
// total CLOCKED MINUTES that fall under a WD1/WD2 section (AS- stripped,
// matching every other dual-enrollment check in this codebase) -- and
// applies that same fraction to their real net pay, so the exact effective
// tax/bonus rate already baked into net_pay carries over untouched. A
// student who only ever worked WD1/WD2 hours gets this fraction = 1 (no
// behavior change); a CS-only student gets 0.
//
// The fraction is taken over the shifts THIS paycheck actually paid
// (timesheets.paid_run_id), not every shift clocked in the period. Since
// the 10/16 run, paychecks pay Web Design hours only, so counting the
// unpaid B4/A3/INTV shifts shrank the points a second time (teacher 12/4:
// Triston's 3 checks showed 21 points instead of 46). Old runs with no
// paid_run_id claims fall back to every shift in the period.
const WD_SECTION_IDS = new Set(['A1', 'B2']);

async function computeWdStarPoints(connection, studentId, periodStart, periodEnd, netPay, runId, overtimeNet = 0) {
    if (!netPay || Number(netPay) <= 0) return 0;
    // Home hours + overtime (home classwork, server/lib/overtime.js) are always Web Design pay, even with no
    // class shifts; callers pass overtime_net + home_net
    const otNet = Math.max(0, Math.min(Number(overtimeNet) || 0, Number(netPay)));
    let shifts = [];
    if (runId) {
        [shifts] = await connection.execute(
            `SELECT date, clock_in, clock_out, section_id, auto_clocked_out FROM timesheets WHERE student_id = ? AND paid_run_id = ?`,
            [studentId, runId]
        );
    }
    if (shifts.length === 0) {
        [shifts] = await connection.execute(
            `SELECT date, clock_in, clock_out, section_id, auto_clocked_out FROM timesheets WHERE student_id = ? AND date >= ? AND date <= ?`,
            [studentId, periodStart, periodEnd]
        );
    }
    let wdMinutes = 0, totalMinutes = 0;
    const rules = await workWeek.makeShiftRules(connection, shifts);   // paid minutes, as on the paycheck
    shifts.forEach(t => {
        const mins = rules.paidMinutes(t);
        if (mins <= 0) return;
        totalMinutes += mins;
        if (WD_SECTION_IDS.has(String(t.section_id || '').replace(/^AS-/, ''))) wdMinutes += mins;
    });
    if ((totalMinutes === 0 || wdMinutes === 0) && otNet === 0) return 0;
    const wdNet = (Number(netPay) - otNet) * (totalMinutes > 0 ? wdMinutes / totalMinutes : 0) + otNet;
    // 40-hour week (from 1/5/2027): paychecks are about 30 times bigger, so a point is $100 of take-home, not $10
    const from = periodStart instanceof Date ? periodStart.toISOString().slice(0, 10) : String(periodStart || '').slice(0, 10);
    return Math.floor(wdNet / (from >= '2027-01-01' ? 100 : 10));
}

// GET /paystubs/my?student_id=X — all finalized paystubs for a student
router.get('/paystubs/my', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    try {
        const rows = await withConnection(async (connection) => {
            const [rows] = await connection.execute(`
                SELECT sp.*, DATE_FORMAT(pr.period_start, '%Y-%m-%d') AS period_start,
                       DATE_FORMAT(pr.period_end, '%Y-%m-%d') AS period_end,
                       DATE_FORMAT(pr.pay_date, '%Y-%m-%d') AS pay_date,
                       pr.is_finalized, pr.run_by, pr.run_at
                FROM student_paystubs sp
                JOIN payroll_runs pr ON sp.payroll_run_id = pr.id
                WHERE sp.student_id = ?
                ORDER BY pr.period_end DESC
            `, [student_id]);
            for (const row of rows) {
                row.wd_star_points = await computeWdStarPoints(connection, student_id, row.period_start, row.period_end, row.net_pay, row.payroll_run_id, Number(row.overtime_net || 0) + Number(row.home_net || 0) + Number(row.holiday_net || 0) + Number(row.holiday_work_net || 0));
            }
            return rows;
        });
        res.json({ paystubs: rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch paystubs' });
    }
});

// GET /paystubs/ytd?student_id=X&year=2026 — year-end tax summary
router.get('/paystubs/ytd', requireSelfOrStaff(), async (req, res) => {
    const { student_id, year } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    const targetYear = Number(year) || new Date().getFullYear();
    try {
        const rows = await withConnection((connection) => connection.execute(`
            SELECT
                COALESCE(SUM(sp.gross_pay), 0)        AS total_gross,
                COALESCE(SUM(sp.fed_tax), 0)          AS total_fed_tax,
                COALESCE(SUM(sp.ss_tax), 0)           AS total_ss_tax,
                COALESCE(SUM(sp.med_tax), 0)          AS total_med_tax,
                COALESCE(SUM(sp.total_deductions), 0) AS total_deductions,
                COALESCE(SUM(sp.net_pay), 0)          AS total_net_pay,
                COALESCE(SUM(sp.regular_hours), 0)    AS total_hours,
                COALESCE(SUM(sp.bonus_count), 0)      AS total_bonuses,
                MAX(sp.role_title)                    AS role_title,
                MAX(sp.hourly_rate)                   AS hourly_rate,
                COUNT(*)                              AS period_count
            FROM student_paystubs sp
            JOIN payroll_runs pr ON sp.payroll_run_id = pr.id
            WHERE sp.student_id = ? AND YEAR(pr.period_end) = ?
        `, [student_id, targetYear]).then(([rows]) => rows));
        res.json({ ytd: rows[0] || null, year: targetYear });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch YTD data' });
    }
});

// Pre-Test/Pre-Scale items are diagnostic and prone to the CS mastery
// exemption (js/student/dashboard.js) -- replicating that 80%-unit-exam
// conditional here would couple this report tightly to grading internals
// for little benefit, so they're simply excluded from "missing" by name
// instead (matches the exam_id conventions in js/quizLogic.js/prof-scales.js:
// "Unit{N}-Pre", "Ch{N} Pre-Assessment...", "...{N} Pre-Scale").
function isExemptFromMissingList(examId, title) {
    const t = `${examId || ''} ${title || ''}`;
    return /-pre$/i.test(examId || '') || /pre-scale/i.test(t) || /pre-assessment/i.test(t);
}

// GET /admin/payroll/missing-assignments?student_ids=1,2,3 — for each given
// student, every assignment whose (possibly per-section-overridden) due
// date has passed with no submission on record. Built for the pay-stub
// print view but scoped by explicit ids so it works for any small batch.
router.get('/admin/payroll/missing-assignments', async (req, res) => {
    const studentIds = String(req.query.student_ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (studentIds.length === 0) return res.json({ missing: {} });
    try {
        const missing = await withConnection(async (connection) => {
            const [students] = await connection.execute(
                `SELECT student_id, section_id FROM students WHERE student_id IN (${studentIds.map(() => '?').join(',')})`,
                studentIds
            );
            const resolved = await resolveEffectiveCourseIds(connection, students);

            const courseIds = [...new Set(resolved.map(s => s.effective_course_id).filter(Boolean))];
            let exams = [];
            if (courseIds.length > 0) {
                const [examRows] = await connection.execute(
                    `SELECT exam_id, TRIM(title) AS title, course_id, due_date, period_due_dates
                     FROM exams WHERE course_id IN (${courseIds.map(() => '?').join(',')})`,
                    courseIds
                );
                exams = examRows;
            }

            const [responses] = await connection.execute(
                `SELECT student_id, exam_id, score FROM responses WHERE student_id IN (${studentIds.map(() => '?').join(',')})`,
                studentIds
            );
            const responded = new Set(responses.map(r => `${r.student_id}::${r.exam_id}`));

            const today = new Date(); today.setHours(0, 0, 0, 0);
            const ext = await accommodations.settingsMap(connection);   // extra school days from accommodation plans
            const late = await lateEnrollment.lateMap(connection);     // late enrollees: nothing before they joined is missing
            const sem = semester.live();                               // only this semester's work (server/lib/semester.js)
            const missing = {};
            for (const s of resolved) {
                missing[s.student_id] = [];
                for (const e of exams) {
                    if (e.course_id !== s.effective_course_id) continue;
                    if (isExemptFromMissingList(e.exam_id, e.title)) continue;
                    if (responded.has(`${s.student_id}::${e.exam_id}`)) continue;

                    let periodDueDates = {};
                    try { periodDueDates = e.period_due_dates ? JSON.parse(e.period_due_dates) : {}; } catch { /* malformed override, fall back to base due_date */ }
                    const dueDateRaw = periodDueDates[s.section_id] || e.due_date;
                    if (!dueDateRaw) continue;
                    if (!semester.counts(sem, formatDbDate(dueDateRaw))) continue;
                    const dueDate = lateEnrollment.dueAfterJoin(accommodations.dueFor(formatDbDate(dueDateRaw), e.exam_id, (ext.get(String(s.student_id)) || {}).extraDays),
                        (late.get(String(s.student_id)) || {})[e.course_id]);
                    if (!dueDate || new Date(dueDate + 'T00:00:00') >= today) continue;

                    missing[s.student_id].push({ exam_id: e.exam_id, title: e.title, due_date: dueDate });
                }
            }
            return missing;
        });
        res.json({ missing });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to compute missing assignments' });
    }
});

// GET /admin/payroll/grade-summary?student_ids=1,2,3 — current overall
// grade % + letter for each given student, computed the exact same way
// their own dashboard computes it (see server/gradeCalc.js). Built for the
// parent-newsletter feature, batched by explicit ids like the
// missing-assignments endpoint above.
router.get('/admin/payroll/grade-summary', async (req, res) => {
    const studentIds = String(req.query.student_ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (studentIds.length === 0) return res.json({ grades: {} });
    try {
        const grades = await withConnection(async (connection) => {
            const [students] = await connection.execute(
                `SELECT student_id, section_id FROM students WHERE student_id IN (${studentIds.map(() => '?').join(',')})`,
                studentIds
            );
            const grades = {};
            for (const s of students) {
                grades[s.student_id] = await computeStudentGrade(connection, s.student_id, s.section_id);
            }
            return grades;
        });
        res.json({ grades });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to compute grade summaries' });
    }
});

// GET /admin/payroll/runs — all payroll runs for admin dashboard
router.get('/admin/payroll/runs', async (req, res) => {
    try {
        const runs = await withConnection((connection) => connection.execute(`
            SELECT pr.id, DATE_FORMAT(pr.period_start, '%Y-%m-%d') AS period_start,
                   DATE_FORMAT(pr.period_end, '%Y-%m-%d') AS period_end,
                   DATE_FORMAT(pr.pay_date, '%Y-%m-%d') AS pay_date,
                   pr.run_by, pr.notes, pr.is_finalized, pr.run_at,
                   COUNT(sp.id) AS stub_count,
                   COALESCE(SUM(sp.gross_pay), 0) AS total_gross,
                   COALESCE(SUM(sp.net_pay), 0)   AS total_net
            FROM payroll_runs pr
            LEFT JOIN student_paystubs sp ON pr.id = sp.payroll_run_id
                 -- the Demo Web Design 1/2 logins for visitors (teacher 12/3) each have a sample paycheck in a real run; not counted here
                 AND sp.student_id NOT IN (SELECT student_id FROM students WHERE section_id LIKE 'DEMO-%')
            GROUP BY pr.id
            ORDER BY pr.period_end DESC
        `).then(([runs]) => runs));
        res.json({ runs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch payroll runs' });
    }
});

// GET /admin/payroll/run-detail/:id — all paystubs in a specific run
router.get('/admin/payroll/run-detail/:id', async (req, res) => {
    const runId = Number(req.params.id);
    try {
        // Was missing the payroll_runs join entirely -- period_start/end/
        // pay_date/run_by never actually came back, so every printed stub's
        // "Pay Period" and "Pay Date" silently rendered blank.
        const rows = await withConnection(async (connection) => {
            const [rows] = await connection.execute(`
                SELECT sp.*, s.first_name, s.last_name, s.section_id,
                       DATE_FORMAT(pr.period_start, '%Y-%m-%d') AS period_start,
                       DATE_FORMAT(pr.period_end, '%Y-%m-%d') AS period_end,
                       DATE_FORMAT(pr.pay_date, '%Y-%m-%d') AS pay_date,
                       pr.run_by, pr.run_at
                FROM student_paystubs sp
                JOIN students s ON sp.student_id = s.student_id
                JOIN payroll_runs pr ON sp.payroll_run_id = pr.id
                WHERE sp.payroll_run_id = ? AND COALESCE(s.section_id, '') NOT LIKE 'DEMO-%' -- the Demo Web Design 1/2 logins for visitors (teacher 12/3)
                ORDER BY s.section_id, s.last_name, s.first_name
            `, [runId]);
            for (const row of rows) {
                row.wd_star_points = await computeWdStarPoints(connection, row.student_id, row.period_start, row.period_end, row.net_pay, row.payroll_run_id, Number(row.overtime_net || 0) + Number(row.home_net || 0) + Number(row.holiday_net || 0) + Number(row.holiday_work_net || 0));
            }
            return rows;
        });
        res.json({ stubs: rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch run detail' });
    }
});

// GET /admin/payroll/preview — dry run: same math as /admin/payroll/run,
// nothing written. Lets the teacher sanity-check hours/gross before issuing.
router.get('/admin/payroll/preview', async (req, res) => {
    const { period_start, period_end } = req.query;
    const course_ids = req.query.course_ids ? String(req.query.course_ids).split(',').filter(Boolean) : [];
    if (!period_start || !period_end) return res.status(400).json({ error: 'period_start and period_end required' });
    try {
        const rows = await withConnection(async (connection) => {
            const [[existingRun]] = await connection.execute(
                'SELECT id FROM payroll_runs WHERE period_start = ? AND period_end = ?',
                [period_start, period_end]
            );
            return computePayrollForPeriod(connection, {
                period_start, period_end, course_ids, ownRunId: existingRun ? existingRun.id : null
            });
        });
        res.json({ rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to compute preview' });
    }
});

// POST /admin/payroll/run — run payroll for a pay period
// Shared by the manual "Run Payroll" button (admin/run-payroll.html) and the
// automatic midnight job (server/jobs/autoPayroll.js).
async function runPayroll({ period_start, period_end, run_by, notes, course_ids }) {
    return withConnection(async (connection) => {
        // pay_date is tied to the PERIOD, not to whenever the run happens
        // to be clicked -- the nearest 1st or 15th on/after period_end, so
        // a period ending 8/29 always pays 9/1 no matter when it's run or
        // re-run, and reprinting an old stub later never shows a
        // different date than it did originally.
        const payDate = computeNextPayDate(period_end);
        await connection.execute(
            `INSERT INTO payroll_runs (period_start, period_end, pay_date, run_by, notes, is_finalized)
             VALUES (?, ?, ?, ?, ?, 1)
             ON DUPLICATE KEY UPDATE pay_date = VALUES(pay_date), run_by = VALUES(run_by), notes = VALUES(notes),
               is_finalized = 1, run_at = CURRENT_TIMESTAMP`,
            [period_start, period_end, payDate, (run_by || 'teacher').substring(0, 100), notes || null]
        );
        const [[runRow]] = await connection.execute(
            'SELECT id FROM payroll_runs WHERE period_start = ? AND period_end = ?',
            [period_start, period_end]
        );
        const runId = runRow.id;

        // Release this run's own prior claims (if re-running the same
        // period) so computePayrollForPeriod sees those hours as unpaid
        // again instead of finding nothing the second time.
        await connection.execute('UPDATE timesheets SET paid_run_id = NULL WHERE paid_run_id = ?', [runId]);
        await connection.execute('UPDATE pay_extras SET paid_run_id = NULL WHERE paid_run_id = ?', [runId]);

        const rows = await computePayrollForPeriod(connection, {
            period_start, period_end,
            course_ids: Array.isArray(course_ids) ? course_ids : []
        });

        // Re-running a period only ever inserted/updated rows for students
        // in the current result -- a student who no longer belongs (wrong
        // course scoping, now-excluded legacy section, etc.) kept their
        // stale stub from a prior run instead of being removed. Purge
        // anyone not in this run's fresh computation before inserting it.
        const keepIds = rows.map(s => s.student_id);
        if (keepIds.length > 0) {
            await connection.execute(
                `DELETE FROM student_paystubs WHERE payroll_run_id = ? AND student_id NOT IN (${keepIds.map(() => '?').join(',')})`,
                [runId, ...keepIds]
            );
        } else {
            await connection.execute('DELETE FROM student_paystubs WHERE payroll_run_id = ?', [runId]);
        }

        let generated = 0;
        for (const s of rows) {
            await connection.execute(`
                INSERT INTO student_paystubs
                  (payroll_run_id, student_id, role_title, hourly_rate, regular_hours,
                   bonus_count, bonus_rate, gross_pay, fed_tax, ss_tax, med_tax,
                   total_deductions, net_pay, ytd_gross, earnings_lines, tardy_count,
                   extra_lines, extra_pay, extra_net, overtime_hours, overtime_pay, overtime_net,
                   home_hours, home_pay, home_net, holiday_hours, holiday_pay, holiday_net,
                   holiday_work_hours, holiday_work_pay, holiday_work_net)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                  role_title = VALUES(role_title), hourly_rate = VALUES(hourly_rate),
                  regular_hours = VALUES(regular_hours), bonus_count = VALUES(bonus_count),
                  gross_pay = VALUES(gross_pay), fed_tax = VALUES(fed_tax),
                  ss_tax = VALUES(ss_tax), med_tax = VALUES(med_tax),
                  total_deductions = VALUES(total_deductions), net_pay = VALUES(net_pay),
                  ytd_gross = VALUES(ytd_gross), earnings_lines = VALUES(earnings_lines),
                  tardy_count = VALUES(tardy_count), extra_lines = VALUES(extra_lines),
                  extra_pay = VALUES(extra_pay), extra_net = VALUES(extra_net),
                  overtime_hours = VALUES(overtime_hours), overtime_pay = VALUES(overtime_pay),
                  overtime_net = VALUES(overtime_net), home_hours = VALUES(home_hours), home_pay = VALUES(home_pay),
                  home_net = VALUES(home_net), holiday_hours = VALUES(holiday_hours), holiday_pay = VALUES(holiday_pay),
                  holiday_net = VALUES(holiday_net), holiday_work_hours = VALUES(holiday_work_hours),
                  holiday_work_pay = VALUES(holiday_work_pay), holiday_work_net = VALUES(holiday_work_net),
                  generated_at = CURRENT_TIMESTAMP
            `, [runId, s.student_id, s.role_title, s.hourly_rate, s.regular_hours.toFixed(4),
                s.bonus_count, s.bonus_rate, s.gross_pay, s.fed_tax, s.ss_tax, s.med_tax,
                s.total_deductions, s.net_pay, s.ytd_gross, JSON.stringify(s.earnings_lines), s.tardy_count,
                s.extra_lines.length ? JSON.stringify(s.extra_lines) : null, s.extra_pay, s.extra_net,
                s.overtime_hours.toFixed(4), s.overtime_pay, s.overtime_net,
                s.home_hours.toFixed(4), s.home_pay, s.home_net, s.holiday_hours.toFixed(4), s.holiday_pay, s.holiday_net,
                s.holiday_work_hours.toFixed(4), s.holiday_work_pay, s.holiday_work_net]);

            if (s.timesheet_ids.length > 0) {
                await connection.execute(
                    `UPDATE timesheets SET paid_run_id = ? WHERE id IN (${s.timesheet_ids.map(() => '?').join(',')})`,
                    [runId, ...s.timesheet_ids]
                );
            }
            if (s.extra_ids.length > 0) {
                await connection.execute(
                    `UPDATE pay_extras SET paid_run_id = ? WHERE id IN (${s.extra_ids.map(() => '?').join(',')})`,
                    [runId, ...s.extra_ids]
                );
            }
            generated++;
        }

        // A student fired for no-call/no-shows gets the old title back after
        // one clean pay period (server/lib/jobStatus.js). Never blocks payroll.
        let rehired = [];
        try { rehired = await checkRehires(connection, { period_start, period_end }); }
        catch (e) { console.error('[payroll] rehire check failed', e); }

        return { runId, generated, rehired };
    });
}

router.post('/admin/payroll/run', async (req, res) => {
    const { period_start, period_end, run_by, notes, course_ids } = req.body;
    if (!period_start || !period_end) return res.status(400).json({ error: 'period_start and period_end required' });
    // A period that hasn't started has no shifts to pay -- running it early
    // creates $0 paystubs that the budget game then treats as a real payday.
    if (String(period_start) > getLocalDateStr()) {
        return res.status(400).json({ error: `That pay period (${period_start} to ${period_end}) hasn't started yet, so there's nothing to pay. Run it after it ends.` });
    }

    try {
        const { runId, generated } = await runPayroll({ period_start, period_end, run_by, notes, course_ids });
        await withConnection(c => c.execute('UPDATE payroll_runs SET printed_at = COALESCE(printed_at, CURRENT_TIMESTAMP) WHERE id = ?', [runId]));
        res.json({ success: true, payroll_run_id: runId, paystubs_generated: generated });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to run payroll' });
    }
});

// Automatic runs whose paystubs haven't been printed yet (drives the
// "Paystubs ready to print" banner, js/payroll-print-alert.js).
router.get('/admin/payroll/print-pending', async (req, res) => {
    try {
        const rows = await withConnection(c => c.execute(
            `SELECT pr.id, DATE_FORMAT(pr.period_start, '%Y-%m-%d') AS period_start,
                    DATE_FORMAT(pr.period_end, '%Y-%m-%d') AS period_end, pr.run_at,
                    (SELECT COUNT(*) FROM student_paystubs sp WHERE sp.payroll_run_id = pr.id) AS paystubs
             FROM payroll_runs pr WHERE pr.printed_at IS NULL ORDER BY pr.period_end`
        ).then(([r]) => r));
        res.json({ runs: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load print queue' }); }
});

router.post('/admin/payroll/mark-printed', async (req, res) => {
    const runId = Number(req.body && req.body.run_id);
    if (!runId) return res.status(400).json({ error: 'run_id required' });
    try {
        await withConnection(c => c.execute('UPDATE payroll_runs SET printed_at = CURRENT_TIMESTAMP WHERE id = ?', [runId]));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to mark printed' }); }
});

module.exports = router;
module.exports.runPayroll = runPayroll;
module.exports.computePayrollForPeriod = computePayrollForPeriod;
module.exports.makeBonusCounter = makeBonusCounter;
