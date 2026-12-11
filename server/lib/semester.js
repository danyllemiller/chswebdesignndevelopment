// server/lib/semester.js
// Each semester's grades start fresh (teacher 2026-12-11): from the first day of a semester, the gradebook,
// My Grades, payroll's missing list and every other grade on the site count only that semester's work.
// The semester before is kept as a frozen record in the Semester Archive (server/lib/semesterArchive.js).
//
// Semester start days come from special-dates.csv (server/lib/lateEnrollment.js's semesterStarts(): the first
// on "First Day of School", the second on the first school day after "End S1"), so next year's calendar moves
// them with no code change.
//
// An item belongs to the current semester when:
//   - it has a due date (the student's period's own date, else the base date): that date is on or after the
//     semester's first day;
//   - it has no due date: the student didn't turn it in during an earlier semester on the calendar (an undated
//     item nobody has turned in stays listed; it's never missing, so it never counts against anyone). Work from
//     before the calendar's first semester (summer) still counts, as it always has.
// Work turned in early for a later semester (a due date after it starts) still counts when its semester comes.
const { semesterStarts } = require('./lateEnrollment');

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day10 = v => {
    if (!v) return '';
    if (v instanceof Date) return ymd(v);
    return String(v).replace('T', ' ').slice(0, 10);
};

function describe(start) {
    const y = Number(start.slice(0, 4)), m = Number(start.slice(5, 7));
    const fall = m >= 7;
    return { id: `${y}-${fall ? 'fall' : 'spring'}`, label: `${fall ? 'Fall' : 'Spring'} ${y}` };
}

// The semester a day falls in: { id, label, start, end } (end = the next semester's first day, or null).
// `today` is a Date or 'YYYY-MM-DD'; SEMESTER_TODAY in the environment overrides it (testing only).
function semesterFor(today) {
    const day = day10(process.env.SEMESTER_TODAY || today || new Date());
    const starts = semesterStarts();
    const start = starts.filter(s => s <= day).pop() || null;
    if (!start) return { id: null, label: null, start: null, end: null };
    const end = starts.find(s => s > start) || null;
    const prev = starts.filter(s => s < start).pop() || null;
    return { ...describe(start), start, end, prev };
}
const current = () => semesterFor(new Date());
// What the live site counts: everything from the current semester's first day on, with no end, so work
// turned in early for next semester still counts (it always has).
const live = () => { const c = current(); return { start: c.start, end: null, prev: c.prev }; };

// One period's due date for an exam row: its period_due_dates entry for this section (AS-B2 uses B2's), else due_date
function dueFor(exam, sectionId) {
    let pd = exam.period_due_dates || {};
    if (typeof pd === 'string') { try { pd = JSON.parse(pd || '{}') || {}; } catch (e) { pd = {}; } }
    const sec = String(sectionId || '');
    return day10(pd[sec] || pd[sec.replace(/^AS-/, '')] || exam.due_date);
}
// Every due date an exam has (base + every period's), for lists shared by all periods
function allDues(exam) {
    let pd = exam.period_due_dates || {};
    if (typeof pd === 'string') { try { pd = JSON.parse(pd || '{}') || {}; } catch (e) { pd = {}; } }
    return [day10(exam.due_date), ...Object.values(pd || {}).map(day10)].filter(Boolean);
}

// Whether one student's item counts in semester `sem` ({ start, end }). `due` is that student's due date
// ('' if none); `score`/`timestamp` are their response (if any). end: work due on/after it belongs to the next
// semester (used when rebuilding a past semester; the live site passes no end).
function counts(sem, due, score, timestamp) {
    if (!sem || !sem.start) return true;
    if (due) return due >= sem.start && (!sem.end || due < sem.end);
    const turnedIn = score !== null && score !== undefined && score !== '';
    if (!turnedIn) return true;
    const at = day10(timestamp);
    if (!at) return true;
    if (sem.end && at >= sem.end) return false;
    return at >= sem.start || !sem.prev;
}

// Undated items that were last semester's: every score on them is from before this semester began (an earlier
// semester on the calendar). Lists leave these out; one turned in again this semester comes back.
async function lastSemestersUndated(c, examIds, sem) {
    const ids = [...new Set(examIds)];
    if (!sem || !sem.start || !sem.prev || !ids.length) return new Set();
    const [rows] = await c.query(
        `SELECT exam_id, MAX(timestamp) AS last_at FROM responses WHERE exam_id IN (?) GROUP BY exam_id`, [ids]);
    return new Set(rows.filter(r => r.last_at && day10(r.last_at) < sem.start).map(r => r.exam_id));
}

module.exports = { lastSemestersUndated, semesterFor, current, live, dueFor, allDues, counts, day10 };
