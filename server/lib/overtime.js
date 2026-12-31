// server/lib/overtime.js
// Overtime for classwork done at home (teacher 12/31/2026). Web Design students (A1, B2, AS-B2 and the
// DEMO- logins) earn overtime for active time on the class site OUTSIDE SCHOOL HOURS: before the first
// bell, after the last bell, weekends and days off (special-dates.csv + the bell schedule).
//   - Only active time counts. js/activity-time.js counts a second only while the page is in front, the
//     window has focus, and the student scrolled, typed, clicked or touched something in the last
//     2 minutes; server/routes/activityTime.js caps a send at the real time since the last one.
//   - 6 real minutes = 1 overtime hour, the same scale as class time (an 85-minute block pays two
//     8-hour workdays), paid at 1.5x the hourly rate the student had that day. No weekly limit
//     (teacher's choice).
//   - What counts: any classwork page (CLASSWORK below): chapters, guided notes, the Notes/Guided Notebook
//     page, study guides, review games, quizzes, practice tests and tests, pre-assessments, WPR Sprint,
//     WPR Full Practice, NOCTI practice, the WD journal, Files (turn-ins) and the performance self-review.
//     Never the Budget Game, Paycheck, Zelle, grades, agenda, messages or Computer Science pages.
//     Work done in VS Code, Figma or on paper isn't seen by the site, so it can't count.
//   - Starts Tue 1/5/2027, with the 40-hour week (server/lib/workWeek.js).
// Paid on the paycheck as its own "Overtime" line (server/routes/paystubs.js). The Budget Game leaves
// it out of "average paycheck" (rent, loan limits), like one-time bonuses.
const { getLocalDateStr } = require('../tardyLogic');

const OT_START = '2027-01-05';
const REAL_MINUTES_PER_OT_HOUR = 6;
const OT_MULTIPLIER = 1.5;
const hoursFor = seconds => (Number(seconds) || 0) / 60 / REAL_MINUTES_PER_OT_HOUR;

const CLASSWORK = [
    /^\/(year1|year2|notes|quizzes|reviewGames|studyGuides|pre-assessments|proficiencyScales|techTalkA-ZGuide|toLongDidntRead|infographics|interactives)\//,
    /^\/exams\/(?!cs-)/,
    /^\/student\/(notes|study-guide|wpr-full-practice|wrs-sprint|nocti-practice|wd-journal|files|performance-review)\.html$/
];
const isClasswork = path => CLASSWORK.some(re => re.test(String(path || '')));

const WD_PERIODS = new Set(['A1', 'B2']);
const periodOf = s => String(s || '').replace(/^(AS|DEMO)-/i, '').trim().toUpperCase();

let tableReady = false;
// Same collation rule as student_activity_time (server/routes/activityTime.js): the students table's.
async function ensureTable(connection) {
    if (tableReady) return;
    const [[col]] = await connection.execute(`SELECT CHARACTER_SET_NAME AS cs, COLLATION_NAME AS co FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'student_id'`);
    const ok = v => /^[a-z0-9_]+$/i.test(v || ''), cs = ok(col?.cs) ? col.cs : 'utf8mb4', co = ok(col?.co) ? col.co : null;
    await connection.execute(`CREATE TABLE IF NOT EXISTS student_overtime_time (
        student_id VARCHAR(20) NOT NULL, day DATE NOT NULL, path VARCHAR(190) NOT NULL, category VARCHAR(12) NOT NULL,
        seconds INT NOT NULL DEFAULT 0, title VARCHAR(190) NULL, first_at DATETIME NOT NULL, last_at DATETIME NOT NULL,
        PRIMARY KEY (student_id, day, path, category), KEY by_day (day)
    )${co ? ` DEFAULT CHARSET=${cs} COLLATE=${co}` : ''}`);
    tableReady = true;
}

// Is this student in a Web Design class (primary or extra section)? Cached 10 minutes.
const wdCache = new Map();
async function isWdStudent(connection, sid) {
    const hit = wdCache.get(sid);
    if (hit && Date.now() - hit.at < 600000) return hit.wd;
    const [rows] = await connection.execute(
        `SELECT section_id FROM students WHERE student_id = ? AND COALESCE(archived, 0) = 0
         UNION SELECT section_id FROM student_additional_sections WHERE student_id = ?`, [sid, sid]);
    const wd = rows.some(r => WD_PERIODS.has(periodOf(r.section_id)));
    wdCache.set(sid, { wd, at: Date.now() });
    return wd;
}

// First bell to last bell of a schedule (minutes after midnight). Cached 10 minutes.
const spanCache = new Map();
async function schoolSpan(connection, scheduleKey) {
    const hit = spanCache.get(scheduleKey);
    if (hit && Date.now() - hit.at < 600000) return hit.span;
    const [[r]] = await connection.execute(
        `SELECT TIME_TO_SEC(MIN(start_time)) / 60 AS s, TIME_TO_SEC(MAX(end_time)) / 60 AS e FROM bell_schedule WHERE schedule_type = ?`, [scheduleKey]);
    const span = r && r.s !== null && r.e !== null ? { start: Number(r.s), end: Number(r.e) } : { start: 7 * 60 + 35, end: 14 * 60 + 7 };
    spanCache.set(scheduleKey, { span, at: Date.now() });
    return span;
}

async function isOutsideSchoolHours(connection, now = new Date()) {
    const tc = require('../routes/timeclock');
    const key = tc.getBellScheduleKeyForDate(await tc.getDayTypes(connection), getLocalDateStr(now));
    if (!key) return true;   // weekend, holiday, day off
    const { start, end } = await schoolSpan(connection, key);
    const m = now.getHours() * 60 + now.getMinutes();
    return m < start || m >= end;
}

// Called with what activityTime.js just saved: [{ path, cat, secs, title }]. Returns the seconds counted.
async function record(connection, sid, entries, now = new Date()) {
    const day = getLocalDateStr(now);
    if (day < OT_START) return 0;
    const work = entries.filter(e => e.secs > 0 && isClasswork(e.path));
    if (!work.length) return 0;
    if (!(await isWdStudent(connection, sid))) return 0;
    if (!(await isOutsideSchoolHours(connection, now))) return 0;
    await ensureTable(connection);
    let total = 0;
    for (const e of work) {
        await connection.execute(
            `INSERT INTO student_overtime_time (student_id, day, path, category, seconds, title, first_at, last_at)
             VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE seconds = LEAST(seconds + VALUES(seconds), 43200), title = COALESCE(VALUES(title), title), last_at = NOW()`,
            [sid, day, e.path, e.cat, e.secs, e.title || null]);
        total += e.secs;
    }
    return total;
}

// Seconds of home classwork per student per day, from..to (never before OT_START):
// Map student_id -> [{ day: 'YYYY-MM-DD', seconds }]
async function byDay(connection, studentIds, from, to) {
    const out = new Map();
    const ids = (studentIds || []).map(String).filter(Boolean);
    const start = String(from) > OT_START ? String(from) : OT_START;
    if (!ids.length || String(to) < start) return out;
    await ensureTable(connection);
    const [rows] = await connection.execute(
        `SELECT student_id, DATE_FORMAT(day, '%Y-%m-%d') AS day, SUM(seconds) AS seconds FROM student_overtime_time
         WHERE day BETWEEN ? AND ? AND student_id IN (${ids.map(() => '?').join(',')})
         GROUP BY student_id, day ORDER BY day`, [start, String(to), ...ids]);
    for (const r of rows) {
        const id = String(r.student_id);
        if (!out.has(id)) out.set(id, []);
        out.get(id).push({ day: r.day, seconds: Number(r.seconds) });
    }
    return out;
}

// Every student's total seconds from..to: { student_id: seconds }
async function totals(connection, from, to) {
    const start = String(from) > OT_START ? String(from) : OT_START;
    if (String(to) < start) return {};
    await ensureTable(connection);
    const [rows] = await connection.execute(
        'SELECT student_id, SUM(seconds) AS seconds FROM student_overtime_time WHERE day BETWEEN ? AND ? GROUP BY student_id', [start, String(to)]);
    return Object.fromEntries(rows.map(r => [String(r.student_id), Number(r.seconds)]));
}

module.exports = { OT_START, totals, REAL_MINUTES_PER_OT_HOUR, OT_MULTIPLIER, hoursFor, isClasswork, isWdStudent,
    isOutsideSchoolHours, record, byDay, ensureTable };
