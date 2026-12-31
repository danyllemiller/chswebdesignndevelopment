// server/lib/overtime.js
// Home hours and overtime for classwork done at home (teacher 12/31/2026). Web Design students (A1, B2,
// AS-B2 and the DEMO- logins) get paid hours for active time on the class site OUTSIDE SCHOOL HOURS:
// before the first bell, after the last bell, weekends and days off (special-dates.csv + bell schedule).
//   - Only active time counts. js/activity-time.js counts a second only while the page is in front, the
//     window has focus, and the student scrolled, typed, clicked or touched something in the last
//     2 minutes; server/routes/activityTime.js caps a send at the real time since the last one.
//   - 6 real minutes = 1 hour, the same scale as class time (an 85-minute block pays two 8-hour
//     workdays). No weekly limit (teacher's choice).
//   - The 40-hour week (teacher, later 12/31): a workweek is Monday-Sunday. Class hours + home hours fill
//     up to 40 at the regular rate, so a student who missed a day makes those hours up at home; only home
//     hours past 40 in the week are OVERTIME at 1.5x. Home hours are filled in day order, each day at the
//     rate the student had that day. Class hours are never overtime.
//   - A week is paid on the paycheck whose pay period holds its Sunday, because its total isn't known
//     until the week ends (a week that ends after payday is on the next paycheck).
//   - What counts: any classwork page (CLASSWORK below): chapters, guided notes, the Notes/Guided Notebook
//     page, study guides, review games, quizzes, practice tests and tests, pre-assessments, WPR Sprint,
//     WPR Full Practice, NOCTI practice, the WD journal, Files (turn-ins) and the performance self-review.
//     Never the Budget Game, Paycheck, Zelle, grades, agenda, messages or Computer Science pages.
//     Work done in VS Code, Figma or on paper isn't seen by the site, so it can't count.
//   - The teacher can mark any page/day "Don't pay" on the Activity Time page (unpaid = 1) until that
//     week's paycheck has run.
//   - Holidays (teacher, later 12/31): a school holiday on a weekday (MLK Day, Presidents' Day, Memorial Day, Labor
//     Day, Nevada Day, Veterans Day: HOLIDAY_RE on the special-dates.csv label) pays every Web Design student
//     8 hours of HOLIDAY PAY at their rate, paid on the paycheck for that date, and those 8 hours count toward the
//     week's 40. Classwork at home ON the holiday is HOLIDAY WORK at 2x, on top of the holiday pay; it doesn't use
//     up the 40. Breaks, staff days and other days off aren't holidays (students weren't supposed to be in class).
//   - Starts Tue 1/5/2027, with the 40-hour week (server/lib/workWeek.js).
// Paid on the paycheck as "Home Hours" (regular rate), "Overtime", "Holiday Pay" and "Holiday Work" lines
// (server/routes/paystubs.js).
// The Budget Game leaves overtime out of "average paycheck" (rent, loan limits), like one-time bonuses.
const fs = require('fs');
const pathMod = require('path');
const { getLocalDateStr } = require('../tardyLogic');

const OT_START = '2027-01-05';
const HOLIDAY_HOURS = 8;
const HOLIDAY_WORK_MULTIPLIER = 2;
const HOLIDAY_RE = /(Martin Luther King|President|Memorial Day|Labor Day|Nevada Day|Veteran|Juneteenth|Independence Day)/i;
const REAL_MINUTES_PER_OT_HOUR = 6;   // real minutes at home per paid hour
const OT_MULTIPLIER = 1.5;
const WEEK_HOURS = 40;
const hoursFor = seconds => (Number(seconds) || 0) / 60 / REAL_MINUTES_PER_OT_HOUR;

const CLASSWORK = [
    /^\/(year1|year2|notes|quizzes|reviewGames|studyGuides|pre-assessments|proficiencyScales|techTalkA-ZGuide|toLongDidntRead|infographics|interactives)\//,
    /^\/exams\/(?!cs-)/,
    /^\/student\/(notes|study-guide|wpr-full-practice|wrs-sprint|nocti-practice|wd-journal|files|performance-review)\.html$/
];
const isClasswork = path => CLASSWORK.some(re => re.test(String(path || '')));

const WD_PERIODS = new Set(['A1', 'B2']);
const periodOf = s => String(s || '').replace(/^(AS|DEMO)-/i, '').trim().toUpperCase();

// Dates as YYYY-MM-DD strings, counted in UTC so time zones never shift a day
const parseYmd = s => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fmtYmd = t => { const d = new Date(t); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
const addDays = (s, n) => fmtYmd(parseYmd(s) + n * 86400000);
const mondayOf = s => { const dow = new Date(parseYmd(s)).getUTCDay(); return addDays(s, dow === 0 ? -6 : 1 - dow); };
const toYmd = v => v instanceof Date ? getLocalDateStr(v) : String(v || '').slice(0, 10);
// Semi-monthly pay period (1st-15th, 16th-end) holding a date
function payPeriodOf(s) {
    const [y, m, d] = String(s).split('-').map(Number);
    const pad = n => String(n).padStart(2, '0');
    if (d <= 15) return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-15` };
    return { start: `${y}-${pad(m)}-16`, end: `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}` };
}
// The workweeks (Monday-Sunday) whose Sunday is in from..to, never ones that end before OT_START
function weeksEndingIn(from, to) {
    const out = [];
    let sun = addDays(mondayOf(from), 6);
    for (; sun <= to; sun = addDays(sun, 7)) if (sun >= from && sun >= OT_START) out.push({ start: addDays(sun, -6), end: sun });
    return out;
}

// Paid holidays from special-dates.csv: Map date -> name (weekday, OFF, a holiday's name in the label, from OT_START)
let holidayCache = null, holidayAt = 0;
function allHolidays() {
    if (holidayCache && Date.now() - holidayAt < 60000) return holidayCache;
    const out = new Map();
    try {
        const text = fs.readFileSync(pathMod.join(__dirname, '../../special-dates.csv'), 'utf8');
        for (const line of text.split(/\r?\n/)) {
            const m = line.match(/^(\d{4}-\d{2}-\d{2}),([^,]*),(.*)$/);
            if (!m) continue;
            const [, date, type, label] = m, dow = new Date(parseYmd(date)).getUTCDay();
            if (type.trim() !== 'OFF' || dow === 0 || dow === 6 || date < OT_START || !HOLIDAY_RE.test(label)) continue;
            out.set(date, label.replace(/No School/gi, '').replace(/^[\s/]+|[\s/]+$/g, '').trim() || 'Holiday');
        }
    } catch (e) { /* no calendar: no holidays */ }
    holidayCache = out; holidayAt = Date.now();
    return out;
}
// [{ date, name, hours }] from..to
const holidaysBetween = (from, to) => [...allHolidays()].filter(([d]) => d >= String(from).slice(0, 10) && d <= String(to).slice(0, 10))
    .map(([date, name]) => ({ date, name, hours: HOLIDAY_HOURS }));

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
        unpaid TINYINT(1) NOT NULL DEFAULT 0, unpaid_by VARCHAR(100) NULL, unpaid_at DATETIME NULL,
        PRIMARY KEY (student_id, day, path, category), KEY by_day (day)
    )${co ? ` DEFAULT CHARSET=${cs} COLLATE=${co}` : ''}`);
    // "Don't pay" (teacher 12/31): added after the table first went live
    const [have] = await connection.execute(`SHOW COLUMNS FROM student_overtime_time LIKE 'unpaid'`);
    if (have.length === 0) {
        await connection.execute(`ALTER TABLE student_overtime_time ADD COLUMN unpaid TINYINT(1) NOT NULL DEFAULT 0,
            ADD COLUMN unpaid_by VARCHAR(100) NULL, ADD COLUMN unpaid_at DATETIME NULL`);
    }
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

const idList = ids => [...new Set((ids || []).map(String).filter(Boolean))];

// Paid class minutes per student per day (Web Design shifts only, by the paycheck's own rules,
// server/lib/workWeek.js), whether or not a paycheck already paid them: Map sid -> Map day -> minutes
async function classMinutesByDay(connection, studentIds, from, to) {
    const out = new Map(), ids = idList(studentIds);
    if (!ids.length) return out;
    const workWeek = require('./workWeek');
    const [rows] = await connection.execute(
        `SELECT * FROM timesheets WHERE date BETWEEN ? AND ? AND clock_in IS NOT NULL AND clock_out IS NOT NULL
           AND student_id IN (${ids.map(() => '?').join(',')})`, [from, to, ...ids]);
    const wd = rows.filter(r => workWeek.inWorkWeek(r.section_id));
    const rules = await workWeek.makeShiftRules(connection, wd);
    for (const r of wd) {
        const id = String(r.student_id), day = toYmd(r.date), mins = rules.paidMinutes(r);
        if (!(mins > 0)) continue;
        if (!out.has(id)) out.set(id, new Map());
        out.get(id).set(day, (out.get(id).get(day) || 0) + mins);
    }
    return out;
}

// Home seconds per student per day: Map sid -> [{ day, seconds (paid), unpaid_seconds }], oldest first
async function homeByDay(connection, studentIds, from, to) {
    const out = new Map(), ids = idList(studentIds);
    const start = String(from) > OT_START ? String(from) : OT_START;
    if (!ids.length || String(to) < start) return out;
    await ensureTable(connection);
    const [rows] = await connection.execute(
        `SELECT student_id, DATE_FORMAT(day, '%Y-%m-%d') AS day,
                SUM(CASE WHEN unpaid = 0 THEN seconds ELSE 0 END) AS paid, SUM(CASE WHEN unpaid = 1 THEN seconds ELSE 0 END) AS unpaid
         FROM student_overtime_time WHERE day BETWEEN ? AND ? AND student_id IN (${ids.map(() => '?').join(',')})
         GROUP BY student_id, day ORDER BY day`, [start, String(to), ...ids]);
    for (const r of rows) {
        const id = String(r.student_id);
        if (!out.has(id)) out.set(id, []);
        out.get(id).push({ day: r.day, seconds: Number(r.paid), unpaid_seconds: Number(r.unpaid) });
    }
    return out;
}

// One student's workweek: class hours and holiday pay first, then home hours in day order fill up to 40 at the
// regular rate; the rest is overtime. Home hours on a holiday are holiday work (2x) and don't use up the 40.
function classifyWeek(week, classByDay, homeDays) {
    let classMinutes = 0;
    for (const [day, m] of classByDay || []) if (day >= week.start && day <= week.end) classMinutes += m;
    const classHours = classMinutes / 60;
    const hol = allHolidays();
    const holidays = holidaysBetween(week.start, week.end);
    const holidayHours = holidays.length * HOLIDAY_HOURS;
    let room = Math.max(0, WEEK_HOURS - classHours - holidayHours);
    const days = (homeDays || []).filter(d => d.day >= week.start && d.day <= week.end).map(d => {
        const h = hoursFor(d.seconds), base = { day: d.day, home_minutes: Math.round(d.seconds / 60), unpaid_minutes: Math.round(d.unpaid_seconds / 60) };
        if (hol.has(d.day)) return { ...base, holiday: hol.get(d.day), regular_hours: 0, ot_hours: 0, holiday_work_hours: Number(h.toFixed(4)) };
        const regular = Math.min(h, room);
        room -= regular;
        return { ...base, regular_hours: Number(regular.toFixed(4)), ot_hours: Number((h - regular).toFixed(4)), holiday_work_hours: 0 };
    });
    const sum = k => Number(days.reduce((a, d) => a + d[k], 0).toFixed(4));
    return { start: week.start, end: week.end, pay_period: payPeriodOf(week.end),
        class_hours: Number(classHours.toFixed(4)), holiday_hours: holidayHours, holidays,
        regular_hours: sum('regular_hours'), ot_hours: sum('ot_hours'), holiday_work_hours: sum('holiday_work_hours'),
        home_minutes: days.reduce((a, d) => a + d.home_minutes, 0), unpaid_minutes: days.reduce((a, d) => a + d.unpaid_minutes, 0), days };
}

// Every student's weeks: Map sid -> [classifyWeek(...)] for the given weeks
async function weeksFor(connection, studentIds, weeks) {
    const out = new Map(), ids = idList(studentIds);
    if (!ids.length || !weeks.length) return out;
    const from = weeks[0].start, to = weeks[weeks.length - 1].end;
    const [cls, home] = [await classMinutesByDay(connection, ids, from, to), await homeByDay(connection, ids, from, to)];
    for (const id of ids) out.set(id, weeks.map(w => classifyWeek(w, cls.get(id), home.get(id))));
    return out;
}
// The weeks paid on the paycheck for this pay period (their Sunday is in it)
const weeksPaidIn = (connection, studentIds, periodStart, periodEnd) =>
    weeksFor(connection, studentIds, weeksEndingIn(String(periodStart).slice(0, 10), String(periodEnd).slice(0, 10)));
// Every week from the start through the week holding `today` (for the student and teacher pages)
const weeksThrough = (connection, studentIds, from, today) => {
    const first = mondayOf(String(from) > OT_START ? String(from) : OT_START), last = addDays(mondayOf(today), 6);
    const weeks = [];
    for (let s = first; s <= last; s = addDays(s, 7)) weeks.push({ start: s, end: addDays(s, 6) });
    return weeksFor(connection, studentIds, weeks);
};

// Has the paycheck for the week holding this day already run? -> { pay_date } or null
async function weekPaid(connection, day) {
    const sun = addDays(mondayOf(day), 6), pp = payPeriodOf(sun);
    const [[r]] = await connection.execute(
        `SELECT DATE_FORMAT(pay_date, '%Y-%m-%d') AS pay_date FROM payroll_runs WHERE period_start = ? AND period_end = ?`, [pp.start, pp.end]);
    return r ? { pay_date: r.pay_date, period: pp } : null;
}

// Every student's home seconds from..to (paid and not): { student_id: { seconds, unpaid_seconds } }
async function totals(connection, from, to) {
    const start = String(from) > OT_START ? String(from) : OT_START;
    if (String(to) < start) return {};
    await ensureTable(connection);
    const [rows] = await connection.execute(
        `SELECT student_id, SUM(CASE WHEN unpaid = 0 THEN seconds ELSE 0 END) AS paid, SUM(CASE WHEN unpaid = 1 THEN seconds ELSE 0 END) AS unpaid
         FROM student_overtime_time WHERE day BETWEEN ? AND ? GROUP BY student_id`, [start, String(to)]);
    return Object.fromEntries(rows.map(r => [String(r.student_id), { seconds: Number(r.paid), unpaid_seconds: Number(r.unpaid) }]));
}

module.exports = { OT_START, REAL_MINUTES_PER_OT_HOUR, OT_MULTIPLIER, WEEK_HOURS, HOLIDAY_HOURS, HOLIDAY_WORK_MULTIPLIER,
    holidaysBetween, hoursFor, isClasswork, isWdStudent,
    isOutsideSchoolHours, record, ensureTable, weeksPaidIn, weeksThrough, weekPaid, totals, payPeriodOf, mondayOf, addDays };
