// server/lib/jobStatus.js
// No-call/no-show rule for the Web Design agency jobs (teacher 2026-12-02).
//
// An absence is a no-call/no-show unless the teacher marks it "Called in
// (excused)" on the Attendance Report: the parent called the school and it
// was excused in IC (the site can't read IC). A promoted student (anyone above
// Intern) with 3 no-call/no-shows in a row, or 5 in a quarter, is FLAGGED for
// the teacher (js/job-alert.js). Nothing happens until she confirms, because a
// parent's excuse can reach IC days late. Confirming drops the student to
// Intern ("fired") and messages them why. A fired student gets the old title
// back automatically on the payroll run after one clean pay period: a whole
// period (1st-15th or 16th-end) that starts on or after the firing, with class
// days in it and no unexcused absences (checkRehires, called from runPayroll).
//
// What counts:
//   - only Web Design / AS class days (the paid classes; CS has no jobs);
//   - only days the class actually took attendance. The absent sweep marks the
//     whole roster absent on a day nobody was scanned (a sub, an assembly), so
//     a day where nobody in that class was present or tardy is skipped;
//   - only the current quarter, and only days after the student's last firing,
//     rehire or "keep their job" decision (job_actions.cutoff_date).
const { resolveCourseId } = require('../helpers');
const { QUARTER_BOUNDARIES, getLocalDateStr } = require('../tardyLogic');
const { PAID_COURSE_IDS } = require('../routes/payroll');
const { realPeriod, ensureAttendanceTables } = require('./attendanceStore');
const { currentPay, setPay } = require('./payRate');

const STREAK = 3;
const PER_QUARTER = 5;

let tablesReady = false;
async function ensureJobTables(connection) {
    if (tablesReady) return;
    await ensureAttendanceTables(connection); // attendance.excused_at
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS job_actions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            student_id VARCHAR(50) NOT NULL,
            action VARCHAR(10) NOT NULL,
            from_role_id INT NULL,
            to_role_id INT NULL,
            dates TEXT NULL,
            cutoff_date DATE NOT NULL,
            acted_by VARCHAR(100) NULL,
            acted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            KEY idx_student (student_id, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci`);
    // from_rate: what a fired student earned, so a performance-review raise
    // comes back with the title on rehire (server/lib/payRate.js).
    const [rateCol] = await connection.execute(`SHOW COLUMNS FROM job_actions LIKE 'from_rate'`);
    if (rateCol.length === 0) await connection.execute(`ALTER TABLE job_actions ADD COLUMN from_rate DECIMAL(8,2) NULL DEFAULT NULL`);
    tablesReady = true;
}

// The quarter a date falls in, or the last one that started before it (so
// over winter break the Q2 list still shows until Q3 starts).
function quarterFor(dateStr) {
    let q = null;
    for (const b of QUARTER_BOUNDARIES) if (b.start <= dateStr) q = b;
    return q;
}

const pad = n => String(n).padStart(2, '0');
function dayAfter(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(y, m - 1, d + 1, 12);
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}
// "Tue 12/1"
function shortDay(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(y, m - 1, d, 12);
    return `${t.toLocaleDateString('en-US', { weekday: 'short' })} ${m}/${d}`;
}
const listDays = days => days.map(shortDay).join(', ');

// One student's class days (paid classes, attendance taken), oldest first:
// [{ d, section_id, status, excused }].
async function classDays(connection, studentIds, from, to) {
    if (!studentIds.length) return new Map();
    const [rows] = await connection.execute(
        `SELECT a.student_id, a.section_id, DATE_FORMAT(a.date, '%Y-%m-%d') AS d, a.status, a.excused_at IS NOT NULL AS excused
         FROM attendance a
         WHERE a.student_id IN (${studentIds.map(() => '?').join(',')}) AND a.date BETWEEN ? AND ?
           AND EXISTS (SELECT 1 FROM attendance t WHERE t.section_id = a.section_id AND t.date = a.date AND t.status IN ('present', 'tardy'))
         ORDER BY a.date, a.section_id`,
        [...studentIds.map(String), from, to]);
    const paid = new Map();
    for (const sec of new Set(rows.map(r => r.section_id))) paid.set(sec, PAID_COURSE_IDS.has(await resolveCourseId(connection, sec)));
    const by = new Map();
    rows.filter(r => paid.get(r.section_id)).forEach(r => {
        const id = String(r.student_id);
        if (!by.has(id)) by.set(id, []);
        by.get(id).push({ d: r.d, section_id: r.section_id, status: r.status, excused: !!Number(r.excused) });
    });
    return by;
}

const isNcns = r => r.status === 'absent' && !r.excused;

// The rule itself, on one student's class days after their cutoff.
function evaluate(days) {
    let run = [], streak = [];
    for (const r of days) {
        if (isNcns(r)) { run.push(r); if (run.length > streak.length) streak = run.slice(); }
        else run = [];
    }
    const ncns = days.filter(isNcns);
    return { ncns, streak, flagged: streak.length >= STREAK || ncns.length >= PER_QUARTER };
}

async function cutoffs(connection, studentIds) {
    if (!studentIds.length) return new Map();
    const [rows] = await connection.execute(
        `SELECT student_id, DATE_FORMAT(MAX(cutoff_date), '%Y-%m-%d') AS c FROM job_actions
         WHERE student_id IN (${studentIds.map(() => '?').join(',')}) GROUP BY student_id`, studentIds.map(String));
    return new Map(rows.map(r => [String(r.student_id), r.c]));
}

// Promoted students who hit the rule, for the teacher's alert. With
// studentId, just that student (or null).
async function findFlags(connection, studentId = null) {
    await ensureJobTables(connection);
    const today = getLocalDateStr();
    const q = quarterFor(today);
    if (!q) return [];
    const [students] = await connection.execute(
        `SELECT s.student_id, s.first_name, s.last_name, s.section_id, s.role_id, r.title AS role_title
         FROM students s JOIN pay_roles r ON r.id = s.role_id
         WHERE (s.archived IS NULL OR s.archived = 0) AND s.section_id <> 'Teacher' AND r.title <> 'Intern'
           ${studentId ? 'AND s.student_id = ?' : ''}`, studentId ? [String(studentId)] : []);
    const ids = students.map(s => String(s.student_id));
    const days = await classDays(connection, ids, q.start, today < q.end ? today : q.end);
    const cut = await cutoffs(connection, ids);
    const flags = [];
    for (const s of students) {
        const id = String(s.student_id);
        const since = cut.get(id) || '';
        const mine = (days.get(id) || []).filter(r => r.d > since);
        const e = evaluate(mine);
        if (!e.flagged) continue;
        flags.push({
            student_id: id, first_name: s.first_name, last_name: s.last_name, section_id: s.section_id,
            role_title: s.role_title,
            reason: e.streak.length >= STREAK ? `${e.streak.length} in a row` : `${e.ncns.length} this quarter`,
            streak: e.streak.map(r => r.d),
            days: e.ncns.map(r => ({ date: r.d, section_id: r.section_id })),
        });
    }
    return flags;
}

async function roleById(connection, id) {
    const [[r]] = await connection.execute('SELECT id, title, hourly_rate FROM pay_roles WHERE id = ?', [id]);
    return r || null;
}

async function setRole(connection, studentId, roleId, effectiveDate, rate = null) {
    await setPay(connection, studentId, roleId, effectiveDate, rate);
}

async function tellStudent(connection, studentId, body) {
    await connection.execute(`INSERT INTO messages (student_id, sender, body) VALUES (?, 'teacher', ?)`, [String(studentId), body]);
}

// The teacher confirmed: drop to Intern starting today and tell the student.
async function fire(connection, studentId, actedBy) {
    const [flag] = await findFlags(connection, studentId);
    if (!flag) return { ok: false, error: 'This student isn\'t flagged anymore. An absence may have been excused.' };
    const [[st]] = await connection.execute('SELECT role_id FROM students WHERE student_id = ?', [String(studentId)]);
    const [[intern]] = await connection.execute(`SELECT id, hourly_rate FROM pay_roles WHERE title = 'Intern'`);
    const from = await roleById(connection, st.role_id);
    const pay = await currentPay(connection, studentId);
    const today = getLocalDateStr();
    const dates = flag.days.map(x => x.date);
    await setRole(connection, studentId, intern.id, today);
    await connection.execute(
        `INSERT INTO job_actions (student_id, action, from_role_id, to_role_id, dates, cutoff_date, acted_by, from_rate) VALUES (?, 'fired', ?, ?, ?, ?, ?, ?)`,
        [String(studentId), from.id, intern.id, JSON.stringify(dates), today, actedBy || null, pay && pay.raised ? pay.rate.toFixed(2) : null]);
    const which = flag.streak.length >= STREAK ? flag.streak : dates;
    await tellStudent(connection, studentId,
        `You've been let go from your ${from.title} job for no-call/no-shows (${which.length}${flag.streak.length >= STREAK ? ' in a row' : ' this quarter'}): ${listDays(which)}.\n\n`
        + `An absence is a no-call/no-show unless a parent or guardian calls the school to excuse it. `
        + `Starting today you're an Intern again ($${Number(intern.hourly_rate).toFixed(2)}/hr).\n\n`
        + `To get your job back: work one full pay period (the 1st-15th or the 16th-end of the month) with no unexcused absences. `
        + `You'll be a ${from.title} again automatically on the next payday after that.`);
    return { ok: true, from: from.title };
}

// The teacher decided not to fire: these absences stop counting.
async function keep(connection, studentId, actedBy) {
    const [flag] = await findFlags(connection, studentId);
    if (!flag) return { ok: true };
    const dates = flag.days.map(x => x.date);
    const [[st]] = await connection.execute('SELECT role_id FROM students WHERE student_id = ?', [String(studentId)]);
    await connection.execute(
        `INSERT INTO job_actions (student_id, action, from_role_id, to_role_id, dates, cutoff_date, acted_by) VALUES (?, 'kept', ?, ?, ?, ?, ?)`,
        [String(studentId), st.role_id, st.role_id, JSON.stringify(dates), dates[dates.length - 1], actedBy || null]);
    return { ok: true };
}

// Called after every payroll run (server/routes/paystubs.js runPayroll). Each
// student still fired whose title the teacher hasn't changed by hand gets the
// old one back if this period was a whole, clean pay period since the firing.
async function checkRehires(connection, { period_start, period_end }) {
    await ensureJobTables(connection);
    const [open] = await connection.execute(
        `SELECT a.student_id, a.from_role_id, a.to_role_id, a.from_rate, DATE_FORMAT(a.acted_at, '%Y-%m-%d') AS fired_on
         FROM job_actions a
         WHERE a.action = 'fired' AND a.id = (SELECT MAX(b.id) FROM job_actions b WHERE b.student_id = a.student_id)`);
    const rehired = [];
    for (const f of open) {
        if (period_start < f.fired_on) continue;
        const [[st]] = await connection.execute(
            'SELECT role_id, archived FROM students WHERE student_id = ?', [String(f.student_id)]);
        if (!st || Number(st.archived) === 1 || st.role_id !== f.to_role_id) continue;
        const days = (await classDays(connection, [String(f.student_id)], period_start, period_end)).get(String(f.student_id)) || [];
        if (!days.some(r => r.status === 'present' || r.status === 'tardy') || days.some(isNcns)) continue;
        const role = await roleById(connection, f.from_role_id);
        if (!role) continue;
        const effective = dayAfter(period_end);
        const rate = f.from_rate !== null && f.from_rate !== undefined ? Number(f.from_rate) : null;
        await setRole(connection, f.student_id, role.id, effective, rate);
        await connection.execute(
            `INSERT INTO job_actions (student_id, action, from_role_id, to_role_id, dates, cutoff_date, acted_by) VALUES (?, 'rehired', ?, ?, NULL, ?, 'auto-payroll')`,
            [String(f.student_id), f.to_role_id, role.id, period_end]);
        await tellStudent(connection, f.student_id,
            `Welcome back! You worked a full pay period (${shortDay(period_start)} to ${shortDay(period_end)}) with no unexcused absences, `
            + `so you're a ${role.title} again ($${Number(rate ?? role.hourly_rate).toFixed(2)}/hr) starting ${shortDay(effective)}.`);
        rehired.push(String(f.student_id));
    }
    return rehired;
}

// A student's TC-<course>-<date> clock-in for one class day: the course comes
// from the enrolled section that meets in that period (an AS-B2 student's B2
// day is an AS clock-in, not WD2).
async function studentSections(connection, studentId) {
    const [[s]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ?', [String(studentId)]);
    const [extra] = await connection.execute('SELECT section_id FROM student_additional_sections WHERE student_id = ?', [String(studentId)]);
    return [s && s.section_id, ...extra.map(r => r.section_id)].filter(Boolean);
}
function clockinIdFor(sections, sectionId, date) {
    const { periodToCourseKeyServer } = require('../routes/timeclock');
    const match = sections.find(x => realPeriod(x) === sectionId) || sectionId;
    const key = periodToCourseKeyServer(match);
    return key ? `TC-${key}-${date}` : null;
}
async function clockinExamId(connection, studentId, sectionId, date) {
    return clockinIdFor(await studentSections(connection, studentId), sectionId, date);
}

// "Called in (excused)" on the Attendance Report: the absence stops counting
// as a no-call/no-show, and that day's clock-in is excused (EX) unless the
// student has a real score for it. Un-excusing removes only an EX.
async function setExcused(connection, { student_id, section_id, date, excused }) {
    const [[row]] = await connection.execute(
        'SELECT status FROM attendance WHERE student_id = ? AND section_id = ? AND date = ?', [String(student_id), section_id, date]);
    if (!row || row.status !== 'absent') return { ok: false, error: 'Only an absence can be excused.' };
    await connection.execute(
        `UPDATE attendance SET excused_at = ${excused ? 'NOW()' : 'NULL'} WHERE student_id = ? AND section_id = ? AND date = ?`,
        [String(student_id), section_id, date]);
    const examId = await clockinExamId(connection, student_id, section_id, date);
    if (examId) {
        const [[exam]] = await connection.execute('SELECT total_points FROM exams WHERE exam_id = ?', [examId]);
        if (exam) {
            const [[resp]] = await connection.execute('SELECT score FROM responses WHERE student_id = ? AND exam_id = ?', [String(student_id), examId]);
            const blank = !resp || resp.score === null || String(resp.score).trim() === '' || String(resp.score).trim() === '0';
            if (excused && blank) {
                await connection.execute(
                    `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic)
                     VALUES (?, ?, 'EX', ?, NOW(), 0)
                     ON DUPLICATE KEY UPDATE score = 'EX', timestamp = NOW(), entered_in_ic = 0`,
                    [String(student_id), examId, exam.total_points || 3]);
            } else if (!excused && resp && resp.score === 'EX') {
                await connection.execute(`DELETE FROM responses WHERE student_id = ? AND exam_id = ? AND score = 'EX'`, [String(student_id), examId]);
            }
        }
    }
    return { ok: true, examId };
}

// For My Grades: which missed clock-ins were absences, and which of those are excused.
async function absentClockins(connection, studentId) {
    const [rows] = await connection.execute(
        `SELECT section_id, DATE_FORMAT(date, '%Y-%m-%d') AS d, excused_at IS NOT NULL AS excused
         FROM attendance WHERE student_id = ? AND status = 'absent'`, [String(studentId)]);
    const out = {};
    if (!rows.length) return out;
    const sections = await studentSections(connection, studentId);
    for (const r of rows) {
        const id = clockinIdFor(sections, r.section_id, r.d);
        if (id) out[id] = !!Number(r.excused);
    }
    return out;
}

module.exports = { ensureJobTables, findFlags, fire, keep, checkRehires, setExcused, absentClockins, evaluate, quarterFor, dayAfter,
    classDays, isNcns, shortDay };
