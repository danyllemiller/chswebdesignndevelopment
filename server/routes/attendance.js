// server/routes/attendance.js
// Scan-based attendance: a USB barcode scanner (keyboard-emulation, same as
// a cafeteria/library station) reads a student ID card and types the
// student_id + Enter into the kiosk page (admin/attendance-scan.html). This
// file turns that scan into present/tardy/absent without the teacher typing
// anything -- the one thing a student still has to do by hand is the tardy
// self-report form (student/tardy-form.html) BEFORE a late scan will count,
// which is what feeds the existing tardy_passes consequence ladder instead
// of a second, disconnected "attendance tardy" that the ladder never sees.
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireStaff, requireLogin, timeToMinutes, getCurrentSchoolYear } = require('../helpers');
const { getDayTypes, getBellScheduleKeyForDate, getLocalDateStr, computeEffectiveCount } = require('../tardyLogic');
const { GRACE_MINUTES, ensureAttendanceTables, realPeriod, getEnrolledStudents } = require('../lib/attendanceStore');

// Same effective-count computation server/routes/tardy.js uses for the
// consequence ladder -- this is what decides whether the tardy form's
// 2nd-tardy-and-after reflection section is required for this student
// right now, so "2nd tardy" always means the same thing here as it does
// on the Tardy Tracker.
async function getEffectiveTardyCount(connection, studentId) {
    const currentYear = getCurrentSchoolYear();
    const [rows] = await connection.execute(
        `SELECT t.period, t.created_at, s.section_id
         FROM tardy_passes t
         LEFT JOIN students s ON s.student_id = t.student_id
         WHERE t.student_id = ? AND (s.archived IS NULL OR s.archived = 0) AND s.school_year = ?`,
        [studentId, currentYear]
    );
    if (rows.length === 0) return 0;
    const period = rows[0].period || rows[0].section_id || '';
    const tardyDates = rows.map(r => getLocalDateStr(new Date(r.created_at)));
    const { effectiveCount } = await computeEffectiveCount(connection, period, tardyDates);
    return effectiveCount;
}

// Which of THIS student's own enrolled periods (primary + additional
// sections) is actually in session right now, per today's real bell
// schedule -- used so submitting the tardy form alone can mark them tardy
// immediately, without also needing a scan. Returns null if nothing
// resolves (outside any period's time window, or a day type with no
// school), in which case the caller falls back to the old scan-required
// behavior rather than guessing.
async function resolveCurrentPeriodForStudent(connection, studentId) {
    const [[student]] = await connection.execute(
        'SELECT section_id FROM students WHERE student_id = ? LIMIT 1', [studentId]
    );
    if (!student) return null;
    const [extra] = await connection.execute('SELECT section_id FROM student_additional_sections WHERE student_id = ?', [studentId]);
    const enrolledPeriods = new Set([realPeriod(student.section_id), ...extra.map(r => realPeriod(r.section_id))]);

    const today = getLocalDateStr();
    const dayTypes = await getDayTypes(connection);
    const scheduleKey = getBellScheduleKeyForDate(dayTypes, today);
    if (!scheduleKey) return null;

    const [periods] = await connection.execute(
        'SELECT period_label, start_time, end_time FROM bell_schedule WHERE schedule_type = ?',
        [scheduleKey]
    );
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const current = periods.find(p =>
        enrolledPeriods.has(p.period_label) && nowMin >= timeToMinutes(p.start_time) && nowMin <= timeToMinutes(p.end_time)
    );
    return current ? current.period_label : null;
}

// GET /admin/attendance/current-period -- auto-detects which real
// bell-schedule period is in session right now, for the kiosk's header
// (still overridable client-side, e.g. taking attendance for a period that
// just ended because the line was long).
router.get('/admin/attendance/current-period', requireStaff, async (req, res) => {
    try {
        const result = await withConnection(async (connection) => {
            const todayStr = getLocalDateStr();
            const dayTypes = await getDayTypes(connection);
            const scheduleKey = getBellScheduleKeyForDate(dayTypes, todayStr);
            if (!scheduleKey) return { date: todayStr, current: null, periods: [] };
            const [periods] = await connection.execute(
                `SELECT period_label, start_time, end_time FROM bell_schedule WHERE schedule_type = ? ORDER BY sort_order`,
                [scheduleKey]
            );
            const now = new Date();
            const nowMin = now.getHours() * 60 + now.getMinutes();
            const current = periods.find(p => nowMin >= timeToMinutes(p.start_time) - 10 && nowMin <= timeToMinutes(p.end_time));
            return {
                date: todayStr, scheduleKey,
                current: current ? current.period_label : null,
                periods: periods.map(p => ({ label: p.period_label, start_time: p.start_time, end_time: p.end_time }))
            };
        });
        res.json(result);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to resolve current period.' }); }
});

// GET /admin/attendance/periods -- every real period label that ever
// appears in the bell schedule (not just today's), for a date/period picker
// that needs to work for a day other than today.
router.get('/admin/attendance/periods', requireStaff, async (req, res) => {
    try {
        const periods = await withConnection(async (connection) => {
            const [rows] = await connection.execute(`SELECT DISTINCT period_label FROM bell_schedule ORDER BY period_label`);
            return rows.map(r => r.period_label);
        });
        res.json({ periods });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load periods.' }); }
});

// POST /admin/attendance/scan -- { student_id, section_id }
router.post('/admin/attendance/scan', requireStaff, async (req, res) => {
    const { student_id, section_id } = req.body || {};
    if (!student_id || !section_id) return res.status(400).json({ error: 'student_id and section_id are required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);

            const [[student]] = await connection.execute(
                'SELECT student_id, first_name, last_name, section_id FROM students WHERE student_id = ? LIMIT 1',
                [student_id]
            );
            if (!student) return { status: 404, body: { error: 'Unknown ID -- no student found.' } };

            const [extra] = await connection.execute('SELECT section_id FROM student_additional_sections WHERE student_id = ?', [student_id]);
            const enrolledPeriods = new Set([realPeriod(student.section_id), ...extra.map(r => realPeriod(r.section_id))]);
            if (!enrolledPeriods.has(section_id)) {
                return { status: 400, body: { error: `${student.first_name} ${student.last_name} isn't enrolled in ${section_id}.`, student } };
            }

            const today = getLocalDateStr();
            const [[existing]] = await connection.execute(
                'SELECT * FROM attendance WHERE student_id = ? AND section_id = ? AND date = ?',
                [student_id, section_id, today]
            );
            if (existing) {
                return { status: 200, body: { already: true, status: existing.status, student, scanned_at: existing.scanned_at } };
            }

            const dayTypes = await getDayTypes(connection);
            const scheduleKey = getBellScheduleKeyForDate(dayTypes, today);
            const [[periodRow]] = scheduleKey
                ? await connection.execute('SELECT start_time FROM bell_schedule WHERE schedule_type = ? AND period_label = ? LIMIT 1', [scheduleKey, section_id])
                : [[null]];

            const now = new Date();
            const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
            const startMin = periodRow ? timeToMinutes(periodRow.start_time) : null;
            const withinGrace = startMin === null ? true : nowMin <= startMin + GRACE_MINUTES;

            if (withinGrace) {
                await connection.execute(
                    'INSERT INTO attendance (student_id, section_id, date, status, scanned_at) VALUES (?, ?, ?, ?, NOW())',
                    [student_id, section_id, today, 'present']
                );
                return { status: 200, body: { success: true, status: 'present', student } };
            }

            const [[pending]] = await connection.execute(
                'SELECT * FROM tardy_form_pending WHERE student_id = ? AND date = ? AND consumed_at IS NULL',
                [student_id, today]
            );
            if (!pending) {
                return { status: 409, body: { error: `${student.first_name}, you're late -- please fill out the tardy form first, then scan again.`, needsForm: true, student } };
            }

            await connection.execute('UPDATE tardy_form_pending SET consumed_at = NOW() WHERE id = ?', [pending.id]);
            const [passResult] = await connection.execute(
                'INSERT INTO tardy_passes (student_id, period, reason) VALUES (?, ?, ?)',
                [student_id, student.section_id, pending.reason || '']
            );
            await connection.execute(
                'INSERT INTO attendance (student_id, section_id, date, status, scanned_at, tardy_pass_id) VALUES (?, ?, ?, ?, NOW(), ?)',
                [student_id, section_id, today, 'tardy', passResult.insertId]
            );
            return { status: 200, body: { success: true, status: 'tardy', student, reason: pending.reason } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[attendance] scan error:', err);
        res.status(500).json({ error: 'Scan failed.' });
    }
});

// POST /admin/attendance/mark-tardy -- { student_id, section_id, reason }.
// Staff-only shortcut for a paper tardy slip (or any case with no online
// tardy-form submission) -- skips the tardy_form_pending lookup entirely,
// since a staff member entering it directly from the kiosk IS the
// accountability check the online form normally provides. Writes the same
// attendance + tardy_passes rows a real "form then scan" tardy would.
router.post('/admin/attendance/mark-tardy', requireStaff, async (req, res) => {
    const { student_id, section_id, reason } = req.body || {};
    if (!student_id || !section_id) return res.status(400).json({ error: 'student_id and section_id are required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);

            const [[student]] = await connection.execute(
                'SELECT student_id, first_name, last_name, section_id FROM students WHERE student_id = ? LIMIT 1',
                [student_id]
            );
            if (!student) return { status: 404, body: { error: 'Unknown ID -- no student found.' } };

            const [extra] = await connection.execute('SELECT section_id FROM student_additional_sections WHERE student_id = ?', [student_id]);
            const enrolledPeriods = new Set([realPeriod(student.section_id), ...extra.map(r => realPeriod(r.section_id))]);
            if (!enrolledPeriods.has(section_id)) {
                return { status: 400, body: { error: `${student.first_name} ${student.last_name} isn't enrolled in ${section_id}.`, student } };
            }

            const today = getLocalDateStr();
            const [[existing]] = await connection.execute(
                'SELECT * FROM attendance WHERE student_id = ? AND section_id = ? AND date = ?',
                [student_id, section_id, today]
            );
            if (existing) {
                return { status: 200, body: { already: true, status: existing.status, student, scanned_at: existing.scanned_at } };
            }

            const [passResult] = await connection.execute(
                'INSERT INTO tardy_passes (student_id, period, reason) VALUES (?, ?, ?)',
                [student_id, student.section_id, String(reason || '').trim().slice(0, 255)]
            );
            await connection.execute(
                'INSERT INTO attendance (student_id, section_id, date, status, scanned_at, tardy_pass_id) VALUES (?, ?, ?, ?, NOW(), ?)',
                [student_id, section_id, today, 'tardy', passResult.insertId]
            );
            return { status: 200, body: { success: true, status: 'tardy', student, reason: reason || '' } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[attendance] mark-tardy error:', err);
        res.status(500).json({ error: 'Failed to mark tardy.' });
    }
});

// POST /admin/attendance/correct -- { student_id, section_id, date, status,
// reason? }. Fixes a wrong status after the fact (e.g. a scan line that
// ran past the 3-minute grace window through no fault of the students
// still in it -- rather than loosening the grace window itself, which
// would make every future scan less accurate). Works whether or not an
// attendance row already exists yet. Entering/leaving "tardy" creates or
// deletes the matching tardy_passes entry so the consequence ladder
// reflects the correction too, and ic_synced resets to 0 since whatever
// was (or wasn't) entered in Infinite Campus for the old status is now
// stale either way.
router.post('/admin/attendance/correct', requireStaff, async (req, res) => {
    const { student_id, section_id, date, status, reason } = req.body || {};
    if (!student_id || !section_id || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !['present', 'tardy', 'absent'].includes(status)) {
        return res.status(400).json({ error: 'student_id, section_id, a valid date, and a valid status are required' });
    }
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);

            const [[student]] = await connection.execute('SELECT first_name, last_name, section_id FROM students WHERE student_id = ?', [student_id]);
            if (!student) return { status: 404, body: { error: 'Unknown student.' } };

            const [[existing]] = await connection.execute(
                'SELECT * FROM attendance WHERE student_id = ? AND section_id = ? AND date = ?',
                [student_id, section_id, date]
            );
            if (existing && existing.status === status) {
                return { status: 200, body: { success: true, unchanged: true } };
            }

            let tardyPassId = existing ? existing.tardy_pass_id : null;

            if (existing && existing.status === 'tardy' && status !== 'tardy' && tardyPassId) {
                await connection.execute('DELETE FROM tardy_passes WHERE id = ?', [tardyPassId]);
                tardyPassId = null;
            }
            if (status === 'tardy' && (!existing || existing.status !== 'tardy')) {
                const [passResult] = await connection.execute(
                    'INSERT INTO tardy_passes (student_id, period, reason) VALUES (?, ?, ?)',
                    [student_id, student.section_id, String(reason || 'Corrected by staff').trim().slice(0, 255)]
                );
                tardyPassId = passResult.insertId;
            }

            await connection.execute(
                `INSERT INTO attendance (student_id, section_id, date, status, tardy_pass_id, ic_synced)
                 VALUES (?, ?, ?, ?, ?, 0)
                 ON DUPLICATE KEY UPDATE status = VALUES(status), tardy_pass_id = VALUES(tardy_pass_id), ic_synced = 0,
                   excused_at = IF(VALUES(status) = 'absent', excused_at, NULL)`,
                [student_id, section_id, date, status, tardyPassId]
            );

            return { status: 200, body: { success: true, status } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[attendance] correct error:', err);
        res.status(500).json({ error: 'Failed to correct attendance.' });
    }
});

// POST /admin/attendance/clear -- { student_id, section_id, date? } takes ONE student's mark for one day back to
// "Not marked" (teacher 2026-11-12: undo an accidental Present). Only a deliberate click on the Attendance Report or
// the Scan Station's name list calls this; a second scan of the same ID still just says "Already marked" (the scan
// route never clears). A tardy pass the mark created is removed with it, the same as /correct does.
router.post('/admin/attendance/clear', requireStaff, async (req, res) => {
    const { student_id, section_id } = req.body || {};
    const date = req.body && req.body.date ? String(req.body.date) : getLocalDateStr();
    if (!student_id || !section_id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'student_id, section_id, and a valid date are required' });
    }
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);
            const [[existing]] = await connection.execute(
                'SELECT id, status, tardy_pass_id FROM attendance WHERE student_id = ? AND section_id = ? AND date = ?',
                [student_id, section_id, date]
            );
            if (!existing) return { status: 200, body: { success: true, unchanged: true } };
            if (existing.tardy_pass_id) await connection.execute('DELETE FROM tardy_passes WHERE id = ?', [existing.tardy_pass_id]);
            await connection.execute('DELETE FROM attendance WHERE id = ?', [existing.id]);
            return { status: 200, body: { success: true, cleared: existing.status } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[attendance] clear error:', err);
        res.status(500).json({ error: 'Failed to clear attendance.' });
    }
});

// How late a tardy was (teacher 2026-11-30): more than 15 minutes late is an
// EXTENDED tardy, which is entered differently in Infinite Campus. Late kids
// aren't scanned -- they fill out the late pass -- so the time is when the late
// pass was submitted (tardy_form_pending.submitted_at), or the tardy scan if
// there's no pass, minus that period's start on that date's bell schedule
// (delay days included).
const EXTENDED_TARDY_MINUTES = 15;
async function addLateInfo(connection, rows) {
    if (!rows.length) return rows;
    const dayTypes = await getDayTypes(connection);
    const [bell] = await connection.execute('SELECT schedule_type, period_label, start_time FROM bell_schedule');
    return rows.map(r => {
        const at = r.form_at || r.scanned_at;
        if (r.status !== 'tardy' || !at) return { ...r, late_at: at || null, minutes_late: null, extended: false };
        const dateStr = r.date instanceof Date ? getLocalDateStr(r.date) : String(r.date).slice(0, 10);
        const key = getBellScheduleKeyForDate(dayTypes, dateStr);
        const slot = key && bell.find(b => b.schedule_type === key && b.period_label === realPeriod(r.period || r.section_id));
        if (!slot) return { ...r, late_at: at, minutes_late: null, extended: false };
        const start = new Date(`${dateStr}T${String(slot.start_time).slice(0, 8)}`);
        const minutes = Math.floor((new Date(at) - start) / 60000);
        // a hand-marked tardy can carry a blank (zero) time: don't report a nonsense number for it
        if (!Number.isFinite(minutes) || Math.abs(minutes) > 12 * 60) return { ...r, late_at: null, minutes_late: null, extended: false };
        return { ...r, late_at: at, minutes_late: minutes, extended: minutes > EXTENDED_TARDY_MINUTES };
    });
}

// GET /admin/attendance/ic-pending -- every tardy/absent row not yet
// flagged as re-entered in Infinite Campus. Nothing here talks to IC
// itself (no API access to it exists) -- this just tracks what still
// needs the teacher to go do that by hand.
router.get('/admin/attendance/ic-pending', requireStaff, async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);
            // had_pass comes along so the review page can flag "excused pass ->
            // mark PRESENT in IC" distinctly from an ordinary tardy -- those are
            // opposite IC actions, not a detail to bury in a separate form view.
            const [rows] = await connection.execute(
                `SELECT a.id, a.student_id, a.section_id, a.date, a.status, a.scanned_at, s.first_name, s.last_name, tfp.had_pass,
                        tfp.submitted_at AS form_at
                 FROM attendance a
                 JOIN students s ON s.student_id = a.student_id
                 LEFT JOIN tardy_form_pending tfp ON tfp.student_id = a.student_id AND tfp.date = a.date
                 WHERE a.status IN ('tardy', 'absent') AND (a.ic_synced IS NULL OR a.ic_synced = 0)
                 ORDER BY a.section_id ASC, s.last_name ASC`
            );
            return addLateInfo(connection, rows);
        });
        res.json({ count: rows.length, rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load IC-pending attendance.' }); }
});

// POST /admin/attendance/ic-sync -- { ids: [...] } or { all: true }
router.post('/admin/attendance/ic-sync', requireStaff, async (req, res) => {
    const { ids, all } = req.body || {};
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);
            if (all) {
                await connection.execute(`UPDATE attendance SET ic_synced = 1 WHERE status IN ('tardy', 'absent') AND (ic_synced IS NULL OR ic_synced = 0)`);
            } else if (Array.isArray(ids) && ids.length > 0) {
                await connection.execute(
                    `UPDATE attendance SET ic_synced = 1 WHERE id IN (${ids.map(() => '?').join(',')})`,
                    ids
                );
            } else {
                return { status: 400, body: { error: 'ids or all is required' } };
            }
            return { status: 200, body: { success: true } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to update IC-sync status.' }); }
});

// GET /student/tardy-form/status -- tells the form whether this student
// needs to fill out the 2nd-tardy-and-after reflection section right now.
router.get('/student/tardy-form/status', requireLogin, async (req, res) => {
    const studentId = req.session.user?.student_id;
    if (!studentId) return res.status(400).json({ error: 'No student account on this session.' });
    try {
        const effectiveCount = await withConnection((connection) => getEffectiveTardyCount(connection, studentId));
        res.json({ effective_count: effectiveCount, needs_reflection: effectiveCount >= 1 });
    } catch (err) {
        console.error('[attendance] tardy form status error:', err);
        res.status(500).json({ error: 'Failed to check tardy status.' });
    }
});

// POST /student/tardy-form/submit -- { reason, had_pass, notes,
// reflection_1..4 }. student_id always comes from the session, never the
// request body, so a student can only ever file this for themselves.
router.post('/student/tardy-form/submit', requireLogin, async (req, res) => {
    const studentId = req.session.user?.student_id;
    if (!studentId) return res.status(400).json({ error: 'No student account on this session.' });

    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    const hadPass = req.body?.had_pass === 'yes' ? 'yes' : req.body?.had_pass === 'no' ? 'no' : '';
    const notes = String(req.body?.notes || '').trim().slice(0, 1000);
    const reflection1 = String(req.body?.reflection_1 || '').trim().slice(0, 1000);
    const reflection2 = String(req.body?.reflection_2 || '').trim().slice(0, 1000);
    const reflection3 = String(req.body?.reflection_3 || '').trim().slice(0, 1000);
    const reflection4 = String(req.body?.reflection_4 || '').trim().slice(0, 1000);

    if (!reason || !hadPass) {
        return res.status(400).json({ error: 'Reason for being late and whether you had a signed pass are both required.' });
    }

    try {
        const outcome = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);

            // Recompute server-side rather than trusting the client's own
            // "was reflection shown" state -- a student could otherwise submit
            // with those fields simply left blank.
            const effectiveCount = await getEffectiveTardyCount(connection, studentId);
            if (effectiveCount >= 1 && (!reflection1 || !reflection2 || !reflection3 || !reflection4)) {
                return { status: 400, body: { error: 'This is your 2nd or later tardy this quarter -- please complete all 4 reflection questions too.' } };
            }

            const today = getLocalDateStr();
            const [pendingResult] = await connection.execute(
                `INSERT INTO tardy_form_pending (student_id, date, reason, had_pass, notes, reflection_1, reflection_2, reflection_3, reflection_4)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE reason = VALUES(reason), had_pass = VALUES(had_pass), notes = VALUES(notes),
                   reflection_1 = VALUES(reflection_1), reflection_2 = VALUES(reflection_2),
                   reflection_3 = VALUES(reflection_3), reflection_4 = VALUES(reflection_4),
                   submitted_at = NOW(), consumed_at = NULL`,
                [studentId, today, reason, hadPass, notes, reflection1, reflection2, reflection3, reflection4]
            );

            // The form itself is the proof they're on their way in -- mark them
            // tardy right now for whichever of their own periods is actually in
            // session, same as a real tardy scan would, instead of making staff
            // also scan them at the door. Only does this when a period resolves
            // confidently, and when nothing's recorded yet OR what's recorded is
            // "absent" -- an absent mark (whether from the end-of-day sweep or a
            // staff correction) just means "we don't have a scan for them," and
            // a late form submission is exactly the proof that overturns that,
            // same as it would if staff caught the mistake by hand. Present or
            // already-tardy rows are left alone -- this never downgrades those.
            let autoMarked = false, autoPeriod = null;
            const resolvedPeriod = await resolveCurrentPeriodForStudent(connection, studentId);
            if (resolvedPeriod) {
                const [[existingAttendance]] = await connection.execute(
                    'SELECT status FROM attendance WHERE student_id = ? AND section_id = ? AND date = ?',
                    [studentId, resolvedPeriod, today]
                );
                if (!existingAttendance || existingAttendance.status === 'absent') {
                    const [[studentRow]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ?', [studentId]);
                    const [passResult] = await connection.execute(
                        'INSERT INTO tardy_passes (student_id, period, reason) VALUES (?, ?, ?)',
                        [studentId, studentRow?.section_id || resolvedPeriod, reason]
                    );
                    await connection.execute(
                        `INSERT INTO attendance (student_id, section_id, date, status, scanned_at, tardy_pass_id, ic_synced)
                         VALUES (?, ?, ?, 'tardy', NOW(), ?, 0)
                         ON DUPLICATE KEY UPDATE status = 'tardy', scanned_at = NOW(), tardy_pass_id = VALUES(tardy_pass_id), ic_synced = 0`,
                        [studentId, resolvedPeriod, today, passResult.insertId]
                    );
                    await connection.execute('UPDATE tardy_form_pending SET consumed_at = NOW() WHERE id = ?', [pendingResult.insertId]);
                    autoMarked = true;
                    autoPeriod = resolvedPeriod;
                }
            }

            return { status: 200, body: { success: true, auto_marked: autoMarked, period: autoPeriod } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[attendance] tardy form error:', err);
        res.status(500).json({ error: 'Failed to submit tardy form.' });
    }
});

// GET /admin/attendance/summary?section_id=X&date=Y -- the full roster for
// that real period with each student's attendance status, so taking
// attendance by scanning still leaves something to actually look at.
router.get('/admin/attendance/summary', requireStaff, async (req, res) => {
    const { section_id } = req.query;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : getLocalDateStr();
    if (!section_id) return res.status(400).json({ error: 'section_id is required' });
    try {
        const rows = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);
            const roster = await getEnrolledStudents(connection, section_id);
            const [attendanceRows] = await connection.execute(
                'SELECT * FROM attendance WHERE section_id = ? AND date = ?',
                [section_id, date]
            );
            // The full tardy-form submission (reason, pass, notes, reflection)
            // for the same date -- not just whether one existed -- so a tardy
            // row on the report can show what the student actually wrote
            // instead of staff having to go look it up separately.
            const [formRows] = await connection.execute(
                'SELECT * FROM tardy_form_pending WHERE date = ?',
                [date]
            );
            const byStudent = {};
            attendanceRows.forEach(r => { byStudent[r.student_id] = r; });
            const formByStudent = {};
            formRows.forEach(r => { formByStudent[r.student_id] = r; });
            const out = roster
                .map(s => {
                    const form = formByStudent[s.student_id];
                    return {
                        student_id: s.student_id, first_name: s.first_name, last_name: s.last_name, section_id: s.section_id,
                        date, form_at: form ? form.submitted_at : null,
                        status: byStudent[s.student_id]?.status || null,
                        excused: !!byStudent[s.student_id]?.excused_at,
                        scanned_at: byStudent[s.student_id]?.scanned_at || null,
                        tardy_form: form ? {
                            reason: form.reason, had_pass: form.had_pass, notes: form.notes, submitted_at: form.submitted_at,
                            reflection_1: form.reflection_1, reflection_2: form.reflection_2,
                            reflection_3: form.reflection_3, reflection_4: form.reflection_4
                        } : null
                    };
                })
                .sort((a, b) => a.last_name.localeCompare(b.last_name));
            return addLateInfo(connection, out.map(r => ({ ...r, period: section_id })));
        });
        res.json({ date, section_id, rows });
    } catch (err) {
        console.error('[attendance] summary error:', err);
        res.status(500).json({ error: 'Failed to load attendance summary.' });
    }
});

// GET /admin/attendance/history?section_id=B4|ALL&from=YYYY-MM-DD&to=YYYY-MM-DD
// Every recorded day for a period (teacher 2026-11-20: "see all the
// attendance for each period"), for admin/attendance-history.html. A class
// day is any date that period has attendance rows for (the absent sweep
// fills in everyone who never scanned, so a day that met is complete).
// Students are today's roster plus anyone who has a row there in the range
// but has since left the class (enrolled: false). ALL returns every period
// with rows in the range, in bell-schedule order.
router.get('/admin/attendance/history', requireStaff, async (req, res) => {
    const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const sectionId = String(req.query.section_id || '');
    if (!sectionId) return res.status(400).json({ error: 'section_id is required' });
    const to = isDate(req.query.to) ? req.query.to : getLocalDateStr();
    try {
        const result = await withConnection(async (connection) => {
            await ensureAttendanceTables(connection);
            let from = isDate(req.query.from) ? req.query.from : null;
            if (!from) {
                const [[first]] = await connection.execute(
                    sectionId === 'ALL' ? "SELECT DATE_FORMAT(MIN(date), '%Y-%m-%d') AS d FROM attendance WHERE section_id <> 'T1'" : "SELECT DATE_FORMAT(MIN(date), '%Y-%m-%d') AS d FROM attendance WHERE section_id = ?",
                    sectionId === 'ALL' ? [] : [sectionId]);
                from = (first && first.d) || to;
            }
            let sections = [sectionId];
            if (sectionId === 'ALL') {
                const [bell] = await connection.execute('SELECT DISTINCT period_label FROM bell_schedule ORDER BY period_label');
                const [had] = await connection.execute(
                    'SELECT DISTINCT section_id FROM attendance WHERE date BETWEEN ? AND ?', [from, to]);
                const withRows = new Set(had.map(r => r.section_id));
                sections = bell.map(r => r.period_label).filter(p => withRows.has(p));
            }
            const periods = [];
            for (const section of sections) {
                const roster = await getEnrolledStudents(connection, section);
                const [rows] = await connection.execute(
                    `SELECT a.student_id, DATE_FORMAT(a.date, '%Y-%m-%d') AS d, a.status, a.excused_at IS NOT NULL AS excused, s.first_name, s.last_name
                     FROM attendance a LEFT JOIN students s ON s.student_id = a.student_id
                     WHERE a.section_id = ? AND a.date BETWEEN ? AND ?`,
                    [section, from, to]);
                const dates = [...new Set(rows.map(r => r.d))].sort();
                const students = new Map();
                roster.forEach(r => students.set(String(r.student_id), {
                    student_id: String(r.student_id), first_name: r.first_name || '', last_name: r.last_name || '', enrolled: true, marks: {}, excused: [] }));
                rows.forEach(r => {
                    const id = String(r.student_id);
                    if (!students.has(id)) students.set(id, { student_id: id, first_name: r.first_name || '', last_name: r.last_name || `#${id}`, enrolled: false, marks: {}, excused: [] });
                    students.get(id).marks[r.d] = r.status;
                    if (r.status === 'absent' && Number(r.excused)) students.get(id).excused.push(r.d);
                });
                const list = [...students.values()].map(st => {
                    const vals = Object.values(st.marks);
                    const present = vals.filter(v => v === 'present').length;
                    const tardy = vals.filter(v => v === 'tardy').length;
                    const absent = vals.filter(v => v === 'absent').length;
                    return { ...st, present, tardy, absent };
                }).sort((a, b) => (b.enrolled - a.enrolled) || a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name));
                periods.push({ section_id: section, dates, students: list });
            }
            return { from, to, periods };
        });
        res.json(result);
    } catch (err) {
        console.error('[attendance] history error:', err);
        res.status(500).json({ error: 'Failed to load attendance history.' });
    }
});

module.exports = router;
