// server/routes/perfReviews.js
// End-of-semester Performance Reviews for Web Design (teacher 2026-12-04). Every
// A1 (WD1) and B2 (WD2 + Advanced Studies) student gets a 1:1 review with Ms.
// Miller. Moved from finals week to January (teacher 2026-12-14: "as many days as
// it takes", ONLY the last 30 minutes of class before the clock-out), on the
// days their period meets:
//   A1  Tue 1/5, Thu 1/7, Tue 1/12, Thu 1/14 (5 min each, 6 a day); Tue 1/19 make-ups
//   B2  Wed 1/6, Fri 1/8 (10 min each, 3 a day); Fri 1/15 make-ups
// C (all-period) days are skipped: A1 and B2 are only 46 minutes then.
// It runs like a real agency review: the employee fills out a self-review first
// (student/performance-review.html), then the manager talks it through and rates
// 6 areas 0-4, each tied to Nevada Workplace Readiness (WPR) indicators
// (admin/performance-reviews.html). The rating is the grade: average / 4 x 25 pts,
// Career Readiness category, the same math as the Mock Interview.
//
// The OVERALL rating (0-4; the average of the 6, rounded, unless Ms. Miller
// picks another) sets pay, like a real review (teacher 2026-12-04):
//   3 or 4  a 15% raise on their current rate, same title
//   2       pay stays the same
//   0 or 1  back to Intern (an Intern stays an Intern)
// It starts the day after the review is saved (server/lib/payRate.js). Saving
// a review again undoes the pay change it made first, so a re-save never
// stacks two raises.
//
// Ms. Miller's talking points (talkingPoints): everything the site can measure
// this semester, grouped under the 6 areas.
// /admin/ routes are staff-only (server/api.js).
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireSelfOrStaff, isStaffSession, resolveCourseId } = require('../helpers');
const { getDayTypes, getBellScheduleKeyForDate, getLocalDateStr } = require('../tardyLogic');
const { currentPay, setPay, ensureRateColumn } = require('../lib/payRate');
const { computeStudentGrade } = require('../gradeCalc');
const accommodations = require('../lib/accommodations');
const lateEnrollment = require('../lib/lateEnrollment');
const semester = require('../lib/semester');
const semesterArchive = require('../lib/semesterArchive');

const REVIEW_DAYS = [
    { date: '2027-01-05', section: 'A1', fill: true },
    { date: '2027-01-06', section: 'B2', fill: true },
    { date: '2027-01-07', section: 'A1', fill: true },
    { date: '2027-01-08', section: 'B2', fill: true },
    { date: '2027-01-12', section: 'A1', fill: true },
    { date: '2027-01-14', section: 'A1', fill: true },
    { date: '2027-01-15', section: 'B2', fill: false }, // make-ups only
    { date: '2027-01-19', section: 'A1', fill: false }, // make-ups only
];
const SLOT_MIN = { A1: 5, B2: 10 };       // 22 students in A1 vs 5 in B2
const REVIEW_WINDOW_MIN = 30;             // only the last 30 minutes of class (teacher 12/14)
const END_BUFFER_MIN = 5;                 // clear for clock-out
const REVIEW_SECTIONS = ['A1', 'B2', 'AS-B2'];
const classOf = sec => (sec === 'AS-B2' ? 'B2' : sec);

const TOTAL_POINTS = 25;
const EXAM_TITLE = 'Performance Review (Semester 1)';
const EXAMS = {
    A1: { exam_id: 'wd1_perf_review', course_id: '05254G1S', due: '2027-01-19' },     // last (make-up) review day
    B2: { exam_id: 'wd2_perf_review', course_id: '05254G2S', due: '2027-01-15' },
    'AS-B2': { exam_id: 'as_perf_review', course_id: '05254EF-201', due: '2027-01-15' },
};

// The 6 rated areas, each tied to the WPR indicators it covers. Students rate
// themselves on the same 6 before the meeting.
const CRITERIA = [
    { key: 'work_ethic', label: 'Work Ethic & Reliability', wpr: '1.1.1, 1.2.8',
      looks: 'Shows up and clocks in on time, uses work time, meets deadlines, keeps up when absent.' },
    { key: 'quality', label: 'Quality of Work & Tools', wpr: '1.3.1, 1.3.2, 1.2.3',
      looks: 'Finishes milestones that meet the brief, organized files and folders, solves problems with the tools (VS Code, Git, Figma).' },
    { key: 'teamwork', label: 'Teamwork & Client Focus', wpr: '1.1.3, 1.1.5, 1.2.10',
      looks: 'Does their team job, gives useful peer reviews, respects everyone, builds for the client and the user.' },
    { key: 'communication', label: 'Communication', wpr: '1.2.1, 1.2.2, 1.3.4',
      looks: 'Listens to directions, asks clear questions, writes clear notes and messages, picks the right channel.' },
    { key: 'integrity', label: 'Integrity & Professionalism', wpr: '1.1.2, 1.1.4, 1.1.6, 1.3.3',
      looks: 'Original work, credited sources, honest timesheets, calm in a conflict, safe online.' },
    { key: 'growth', label: 'Growth & Resourcefulness', wpr: '1.1.7, 1.2.6',
      looks: 'Tries before asking, uses feedback, learns new things, sets real goals.' },
];
const SCALE = { 0: 'Not shown', 1: 'Not yet', 2: 'Getting there', 3: 'Meets expectations', 4: 'Exceeds expectations' };
const RAISE_PCT = 15;
const PAY_RULE = 'Overall 3 or 4: a 15% raise. Overall 2: your pay stays the same. Overall 0 or 1: back to Intern.';
// The semester being reviewed. The reviews moved into January (teacher 12/14), after spring starts on 1/5, so
// the talking points stay on the FALL semester's record (its first day up to the first day of spring) instead of
// following semester.current(), which would show only a few days of spring work. Next time the reviews run,
// point this at that semester ('2027-spring', ...).
const REVIEWED_SEMESTER = '2026-fall';
const reviewed = () => { try { return semesterArchive.window(REVIEWED_SEMESTER); } catch (e) { return { start: '2026-08-18', end: '2027-01-05' }; } };
const semesterStart = () => reviewed().start || '2026-08-18';
const semesterEnd = () => reviewed().end || '9999-12-31';   // exclusive: the next semester's first day
const dayBefore = d => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() - 1); return getLocalDateStr(x); };
// The last day the record counts: today, or the reviewed semester's last day once it has ended
const recordThrough = today => (today < semesterEnd() ? today : dayBefore(semesterEnd()));

// Written self-review questions. {title}/{rate} are filled with the student's job.
const SELF_QUESTIONS = [
    { key: 'win', text: 'Your biggest win this semester: what did you build or finish that you are proudest of? If a client opened it, what would they notice first?' },
    { key: 'miss', text: 'A deadline or project that did not go the way you wanted. What happened, and what will you do differently next time?' },
    { key: 'feedback', text: 'One piece of feedback you got (a peer review, a client, or Ms. Miller) and what you changed because of it.' },
    { key: 'lead', b2Only: true, text: 'Second-year developers lead. When did you help a teammate, a Year 1 developer, or a client this semester?' },
    { key: 'title', text: 'Your job title is {title} at {rate}/hr. Make your case: should you be promoted, stay where you are, or what would it take to move up?' },
    { key: 'goal', text: 'Next semester: one skill you will learn and one work habit you will fix. How will we both know you did it?' },
    { key: 'support', text: 'What do you need from your manager (Ms. Miller) to reach that goal?' },
];

// Ms. Miller's talking points, editable on the admin page like the Mock Interview script.
const DEFAULT_QUESTIONS = [
    "Let's start with your self-review. Which rating was hardest to give yourself, and why?",
    "Show me the work you're proudest of this semester. If a client opened it, what would they notice first? (1.3.1)",
    "Here's your record: attendance, on-time clock-ins, missing work. If you were the manager, what would it tell you about this employee? (1.1.1, 1.2.8)",
    "Tell me about a deadline you missed or almost missed. What got in the way, and what's your plan for next time? (1.2.8, 1.2.3)",
    "When you get stuck on a bug or a design problem, what do you try before you ask for help? (1.1.7)",
    "Tell me about a time you helped a teammate, or a teammate helped you. What did the team need from you? (1.1.3)",
    "What's one piece of feedback (a peer review, a client, or me) that changed your work? (1.2.6, 1.1.6)",
    "Clients trust our agency with their brand: original work, credited images, honest timesheets, safe passwords. Where are you strong, and where do you need to tighten up? (1.1.2, 1.3.3)",
    "Your title is ___ at $___ an hour. Make the case: raise, stay, or what would it take to move up? (1.2.7, 1.2.9)",
    "What's one skill and one habit you'll work on next semester, and what should I see by the end of January? (1.2.6)",
    "What do you need from me as your manager? (1.2.1)",
];

const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const toTime = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;

let ready = false;
async function ensureTables(c) {
    if (ready) return;
    await c.execute(`CREATE TABLE IF NOT EXISTS perf_review_slots (
        id INT AUTO_INCREMENT PRIMARY KEY,
        review_date DATE NOT NULL,
        section_id VARCHAR(20) NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        student_id VARCHAR(50) NULL,
        UNIQUE KEY uniq_slot (review_date, section_id, start_time),
        UNIQUE KEY uniq_student (student_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci`);
    await c.execute(`CREATE TABLE IF NOT EXISTS perf_review_self (
        student_id VARCHAR(50) PRIMARY KEY,
        ratings_json TEXT NULL,
        answers_json TEXT NULL,
        submitted_at DATETIME NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci`);
    await c.execute(`CREATE TABLE IF NOT EXISTS perf_review_scores (
        student_id VARCHAR(50) PRIMARY KEY,
        slot_id INT NULL,
        ratings_json TEXT NOT NULL,
        score DECIMAL(6,2) NOT NULL,
        goal TEXT NULL,
        notes TEXT NULL,
        scored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci`);
    // overall: the 0-4 rating that set pay. pay_action: what the save did to
    // their pay (JSON), so saving again can undo it first.
    for (const [col, def] of [['overall', 'TINYINT NULL'], ['pay_action', 'TEXT NULL']]) {
        const [has] = await c.execute(`SHOW COLUMNS FROM perf_review_scores LIKE '${col}'`);
        if (!has.length) await c.execute(`ALTER TABLE perf_review_scores ADD COLUMN ${col} ${def}`);
    }
    await ensureRateColumn(c);
    await c.execute(`CREATE TABLE IF NOT EXISTS perf_review_questions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        question_text TEXT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci`);
    const [[{ n }]] = await c.execute('SELECT COUNT(*) AS n FROM perf_review_questions');
    if (Number(n) === 0) {
        for (let i = 0; i < DEFAULT_QUESTIONS.length; i++) {
            await c.execute('INSERT INTO perf_review_questions (question_text, sort_order) VALUES (?, ?)', [DEFAULT_QUESTIONS[i], i]);
        }
    }
    // One gradebook column per course. category 'career' = Career Readiness.
    for (const e of Object.values(EXAMS)) {
        await c.execute(
            `INSERT IGNORE INTO exams (exam_id, title, total_points, course_id, category, due_date) VALUES (?, ?, ?, ?, 'career', ?)`,
            [e.exam_id, EXAM_TITLE, TOTAL_POINTS, e.course_id, e.due]);
    }
    ready = true;
}

async function windowFor(c, dayTypes, date, section) {
    const key = getBellScheduleKeyForDate(dayTypes, date);
    if (!key) return null;
    const [[p]] = await c.execute(
        'SELECT start_time, end_time FROM bell_schedule WHERE schedule_type = ? AND period_label = ? LIMIT 1', [key, section]);
    if (!p) return null;
    const end = toMin(p.end_time) - END_BUFFER_MIN;
    return { start: end - REVIEW_WINDOW_MIN, end };
}

async function currentStudents(c) {
    const [rows] = await c.execute(
        `SELECT student_id, first_name, last_name, section_id FROM students
         WHERE section_id IN (${REVIEW_SECTIONS.map(() => '?').join(',')}) AND (archived IS NULL OR archived = 0)
         ORDER BY last_name, first_name`, REVIEW_SECTIONS);
    return rows;
}

// Makes the slots for every review day, then gives each current student without
// one the next open slot on their class's days, alphabetically by last name.
// Safe to run again: it never moves anyone who already has a time.
async function buildSchedule(c) {
    await ensureTables(c);
    const dayTypes = await getDayTypes(c);
    let made = 0;
    for (const day of REVIEW_DAYS) {
        const w = await windowFor(c, dayTypes, day.date, day.section);
        if (!w) continue;
        const len = SLOT_MIN[day.section];
        for (let t = w.start; t + len <= w.end; t += len) {
            const [r] = await c.execute(
                'INSERT IGNORE INTO perf_review_slots (review_date, section_id, start_time, end_time) VALUES (?, ?, ?, ?)',
                [day.date, day.section, toTime(t), toTime(t + len)]);
            made += r.affectedRows;
        }
    }
    const [hasSlot] = await c.execute('SELECT student_id FROM perf_review_slots WHERE student_id IS NOT NULL');
    const scheduled = new Set(hasSlot.map(r => String(r.student_id)));
    let assigned = 0;
    const unplaced = [];
    for (const s of await currentStudents(c)) {
        if (scheduled.has(String(s.student_id))) continue;
        const cls = classOf(s.section_id);
        const fillDates = REVIEW_DAYS.filter(d => d.section === cls && d.fill).map(d => d.date);
        const [[open]] = await c.execute(
            `SELECT id FROM perf_review_slots WHERE section_id = ? AND student_id IS NULL
               AND review_date IN (${fillDates.map(() => '?').join(',')})
             ORDER BY review_date, start_time LIMIT 1`, [cls, ...fillDates]);
        if (!open) { unplaced.push(`${s.first_name} ${s.last_name}`); continue; }
        await c.execute('UPDATE perf_review_slots SET student_id = ? WHERE id = ? AND student_id IS NULL', [String(s.student_id), open.id]);
        assigned++;
    }
    return { made, assigned, unplaced };
}

// The numbers a manager would pull before a review.
async function employeeRecord(c, studentId) {
    const id = String(studentId);
    const now = await currentPay(c, id);
    const job = now ? { title: now.title, hourly_rate: now.rate } : null;
    const [excCol] = await c.execute(`SHOW COLUMNS FROM attendance LIKE 'excused_at'`);
    const [[att]] = await c.execute(
        `SELECT SUM(status = 'present') AS present, SUM(status = 'tardy') AS tardy,
                SUM(status = 'absent'${excCol.length ? ' AND excused_at IS NULL' : ''}) AS absent,
                ${excCol.length ? "SUM(status = 'absent' AND excused_at IS NOT NULL)" : '0'} AS called_in
         FROM attendance WHERE student_id = ? AND REPLACE(section_id, 'AS-', '') IN ('A1', 'B2') AND date >= ? AND date < ?`, [id, semesterStart(), semesterEnd()]);
    // On-time is saved with each clock-in grade (responses.on_time, server/routes/timeclock.js);
    // timesheets.in_answer holds the answer to the clock-in question.
    const [[tc]] = await c.execute(
        `SELECT COUNT(*) AS shifts, SUM(on_time = 1) AS on_time FROM responses
         WHERE student_id = ? AND (exam_id LIKE 'TC-WD1-%' OR exam_id LIKE 'TC-WD2-%' OR exam_id LIKE 'TC-AS-%') AND on_time IS NOT NULL
           AND RIGHT(exam_id, 10) >= ? AND RIGHT(exam_id, 10) < ?`, [id, semesterStart(), semesterEnd()]);
    const [[since]] = await c.execute(`SELECT DATE_FORMAT(MIN(date), '%c/%e') AS d FROM attendance WHERE REPLACE(section_id, 'AS-', '') IN ('A1', 'B2')`);
    const [[pay]] = await c.execute(
        `SELECT COUNT(*) AS checks, COALESCE(SUM(sp.regular_hours), 0) AS hours, COALESCE(SUM(sp.gross_pay), 0) AS gross
         FROM student_paystubs sp JOIN payroll_runs pr ON pr.id = sp.payroll_run_id
         WHERE sp.student_id = ? AND pr.period_start >= ? AND pr.period_start < ?`, [id, semesterStart(), semesterEnd()]);
    const n = v => Number(v || 0);
    return {
        title: job?.title || 'Web Developer', rate: n(job?.hourly_rate),
        attendance_since: since?.d || '', present: n(att.present), tardy: n(att.tardy), absent: n(att.absent), called_in: n(att.called_in),
        shifts: n(tc.shifts), on_time: n(tc.on_time),
        checks: n(pay.checks), hours: Math.round(n(pay.hours) * 10) / 10, gross: Math.round(n(pay.gross) * 100) / 100,
    };
}

// ---------- Talking points ----------
// Everything the site can measure this semester, grouped under the 6 rated
// areas so Ms. Miller has facts to point to. tone: good / watch / concern /
// info (just a number to talk about). Attendance counts only days the class
// took attendance (scanning started 10/2), the same days the no-call/no-show
// rule counts (server/lib/jobStatus.js).
const money = n => `$${Number(n || 0).toFixed(2)}`;
const round2 = x => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
const pctOf = (a, b) => (b ? Math.round((a / b) * 100) : null);
const ymd = d => (d instanceof Date ? getLocalDateStr(d) : String(d || '').slice(0, 10));
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
const fact = (tone, text, detail = '') => ({ tone, text, detail });
const countTone = (n, watchAt, concernAt) => (n >= concernAt ? 'concern' : n >= watchAt ? 'watch' : 'good');
const pctTone = (p, good, watch) => (p === null ? 'info' : p >= good ? 'good' : p >= watch ? 'watch' : 'concern');
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const md = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

// Pre-tests and pre-scales are diagnostic, never late or missing (the same rule
// as the pay-stub missing list, server/routes/paystubs.js).
const isDiagnostic = (examId, title) => /-pre$/i.test(examId || '') || /pre-scale|pre-assessment/i.test(`${examId} ${title}`);

// Assignments due so far this semester in the student's course, with the same
// due dates My Grades uses (per-period dates, accommodation extra days, late
// enrollment). Turned in = their first quiz attempt or upload (exam_attempts)
// or project self-review; a grade's own timestamp changes on every regrade, so
// it's never used to judge late. Graded by hand with nothing turned in = done,
// not judged.
async function workRecord(c, id, sectionId, today, examsTable = 'exams') {
    const courseId = await resolveCourseId(c, sectionId);
    const out = { due: 0, onTime: 0, late: [], missing: [], byHand: 0, excused: 0, tests: [], projects: [] };
    if (!courseId) return out;
    const [exams] = await c.execute(
        `SELECT exam_id, TRIM(title) AS title, category, due_date, period_due_dates, total_points FROM ${examsTable}
         WHERE course_id = ? AND exam_id NOT LIKE 'TC-%' AND exam_id NOT LIKE '%perf_review'`, [courseId]);
    const [resp] = await c.execute('SELECT exam_id, score, total_points FROM responses WHERE student_id = ?', [id]);
    const [att] = await c.execute('SELECT exam_id, MIN(timestamp) AS first FROM exam_attempts WHERE student_id = ? GROUP BY exam_id', [id]);
    const [selfEv] = await c.execute(
        `SELECT exam_id, MIN(created_at) AS first FROM project_evaluations
         WHERE evaluator_student_id = ? AND evaluator_type = 'self' GROUP BY exam_id`, [id]);
    const respBy = new Map(resp.map(r => [r.exam_id, r]));
    const firstBy = new Map();
    for (const r of [...att, ...selfEv]) {
        const d = ymd(r.first);
        if (d && (!firstBy.has(r.exam_id) || d < firstBy.get(r.exam_id))) firstBy.set(r.exam_id, d);
    }
    const extraDays = (await accommodations.settingsFor(c, id)).extraDays;
    const joined = ((await lateEnrollment.lateMap(c)).get(id) || {})[courseId];
    for (const e of exams) {
        const r = respBy.get(e.exam_id);
        const score = r && r.score !== null && r.score !== '' && !Number.isNaN(Number(r.score)) ? Number(r.score) : null;
        const max = Number((r && r.total_points) || e.total_points) || 0;
        if (score !== null && max > 0 && e.category === 'project_quiz') (/-Exam$/i.test(e.exam_id) ? out.tests : out.projects).push(score / max);
        if (isDiagnostic(e.exam_id, e.title) || e.category === 'final') continue;
        let pdd = {};
        try { pdd = e.period_due_dates ? (typeof e.period_due_dates === 'string' ? JSON.parse(e.period_due_dates) : e.period_due_dates) : {}; } catch { pdd = {}; }
        const base = pdd[sectionId] || pdd[String(sectionId).replace(/^AS-/, '')] || ymd(e.due_date);
        if (!base) continue;
        const due = lateEnrollment.dueAfterJoin(accommodations.dueFor(base, e.exam_id, extraDays), joined);
        if (!due || due < semesterStart() || due >= today || due >= semesterEnd()) continue;
        if (r && String(r.score).toUpperCase() === 'EX') { out.excused++; continue; }
        out.due++;
        const first = firstBy.get(e.exam_id);
        if (first && first > due) out.late.push({ title: e.title, due, on: first, days: daysBetween(due, first) });
        else if (first) out.onTime++;
        else if (score !== null && score > 0) out.byHand++;
        else out.missing.push({ title: e.title, due });
    }
    out.late.sort((a, b) => a.due.localeCompare(b.due));
    out.missing.sort((a, b) => a.due.localeCompare(b.due));
    return out;
}

async function talkingPoints(c, studentId, sectionId) {
    const id = String(studentId);
    const today = getLocalDateStr();
    const { classDays, isNcns, shortDay, ensureJobTables } = require('../lib/jobStatus');
    await ensureJobTables(c); // attendance.excused_at
    const list = ds => ds.map(shortDay).join(', ');
    const one = async (sql, params) => (await c.execute(sql, params))[0][0] || {};

    // Attendance and the time clock
    const days = (await classDays(c, [id], semesterStart(), recordThrough(today))).get(id) || [];
    const ncns = days.filter(isNcns);
    const calledIn = days.filter(r => r.status === 'absent' && r.excused);
    const tardy = days.filter(r => r.status === 'tardy');
    const inClass = days.filter(r => r.status === 'present' || r.status === 'tardy');
    let run = 0, longest = 0;
    for (const r of days) { if (isNcns(r)) longest = Math.max(longest, ++run); else run = 0; }
    const passes = await one(
        `SELECT COUNT(*) AS n FROM tardy_passes WHERE student_id = ? AND created_at >= ? AND created_at < ? AND REPLACE(period, 'AS-', '') IN ('A1', 'B2')`, [id, semesterStart(), semesterEnd()]);
    const [tc] = await c.execute(
        `SELECT RIGHT(exam_id, 10) AS d, score, on_time FROM responses
         WHERE student_id = ? AND (exam_id LIKE 'TC-WD1-%' OR exam_id LIKE 'TC-WD2-%' OR exam_id LIKE 'TC-AS-%')
           AND RIGHT(exam_id, 10) >= ? AND RIGHT(exam_id, 10) < ?`, [id, semesterStart(), semesterEnd()]);
    const clocked = tc.filter(r => Number(r.score) > 0).sort((a, b) => a.d.localeCompare(b.d));
    const clockDates = new Set(tc.filter(r => r.score !== null && r.score !== '').map(r => r.d));
    const judged = clocked.filter(r => r.on_time !== null);
    const onTimeIns = judged.filter(r => Number(r.on_time) === 1).length;
    const lateIns = judged.filter(r => Number(r.on_time) === 0).map(r => r.d);
    // Clock-in points: 1 for clocking in + 1 on time + 1 for the WPR question (server/routes/timeclock.js).
    const rightAnswers = clocked.filter(r => Number(r.score) - 1 - (Number(r.on_time) === 1 ? 1 : 0) >= 1).length;
    const missedClockIns = inClass.filter(r => !clockDates.has(r.d)).map(r => r.d);
    const [autoOut] = await c.execute(
        `SELECT DATE_FORMAT(date, '%Y-%m-%d') AS d FROM timesheets WHERE student_id = ? AND auto_clocked_out = 1
           AND REPLACE(section_id, 'AS-', '') IN ('A1', 'B2') AND date >= ? AND date < ? ORDER BY date`, [id, semesterStart(), semesterEnd()]);

    // Work
    // The reviewed semester's own copy of the gradebook (frozen when it ended), because spring reuses and
    // re-dates some rows; the grade is computed the same way the Semester Archive does it.
    const frozen = semesterArchive.frozenTable(REVIEWED_SEMESTER);
    const [[hasFrozen]] = await c.execute(
        'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?', [frozen]);
    const examsTable = hasFrozen.n ? frozen : 'exams';
    const work = await workRecord(c, id, sectionId, today, examsTable);
    let grade = null;
    try {
        const r = reviewed();
        const ended = today >= semesterEnd();
        grade = await computeStudentGrade(c, id, sectionId, {
            sem: { start: r.start, end: r.end, prev: r.prev }, examsTable,
            today: ended ? new Date(`${semesterEnd()}T00:00:00`) : new Date(),
        });
    } catch (e) { grade = null; }
    const avgPct = arr => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) : null);

    // Teamwork, communication, growth
    const peerGiven = await one(`SELECT COUNT(*) AS n FROM project_evaluations WHERE evaluator_student_id = ? AND evaluator_type = 'peer'`, [id]);
    const peerGot = await one(
        `SELECT COUNT(*) AS n, AVG(score / max_score) AS avg FROM project_evaluations WHERE student_id = ? AND evaluator_type = 'peer' AND max_score > 0`, [id]);
    const selfGot = await one(
        `SELECT COUNT(*) AS n, AVG(score / max_score) AS avg FROM project_evaluations
         WHERE student_id = ? AND evaluator_student_id = ? AND evaluator_type = 'self' AND max_score > 0`, [id, id]);
    const help = await one('SELECT COUNT(*) AS n FROM help_requests WHERE student_id = ? AND created_at >= ? AND created_at < ?', [id, semesterStart(), semesterEnd()]);
    const reports = await one(
        `SELECT SUM(kind = 'bug') AS bugs, SUM(kind <> 'bug') AS requests FROM site_reports WHERE student_id = ? AND created_at >= ? AND created_at < ?`, [id, semesterStart(), semesterEnd()]);
    const msgs = await one(`SELECT COUNT(*) AS n FROM messages WHERE student_id = ? AND sender = 'student' AND created_at >= ? AND created_at < ?`, [id, semesterStart(), semesterEnd()]);
    const journal = await one(`SELECT COUNT(*) AS n FROM wd_journal WHERE student_id = ? AND content IS NOT NULL AND content <> '' AND entry_date >= ? AND entry_date < ?`, [id, semesterStart(), semesterEnd()]);
    const sprints = await one(
        `SELECT COUNT(*) AS n, AVG(correct / total) AS avg FROM wrs_sprint_attempts WHERE student_id = ? AND is_preview = 0 AND total > 0 AND started_at < ?`, [id, semesterEnd()]);
    const selfRate = await one('SELECT COUNT(*) AS n, AVG(level) AS avg FROM self_assessments WHERE student_id = ? AND updated_at < ?', [id, semesterEnd()]);
    const retakes = await one('SELECT COUNT(*) AS n FROM retake_clearances WHERE student_id = ?', [id]);
    const N = v => Number(v || 0);

    const areas = { work_ethic: [], quality: [], teamwork: [], communication: [], integrity: [], growth: [] };
    // Work Ethic & Reliability
    areas.work_ethic.push(ncns.length
        ? fact(countTone(ncns.length, 1, 3), `${s(ncns.length, 'no-call/no-show')}${longest >= 2 ? ` (${longest} in a row at most)` : ''}`, list(ncns.map(r => r.d)))
        : fact('good', `No no-call/no-shows in ${s(days.length, 'class day')}`));
    if (calledIn.length) areas.work_ethic.push(fact('info', `${s(calledIn.length, 'absence')} called in (excused)`, list(calledIn.map(r => r.d))));
    areas.work_ethic.push(tardy.length
        ? fact(countTone(tardy.length, 1, 4), `Tardy ${s(tardy.length, 'time')}, ${s(N(passes.n), 'Running Late form')} filled out`, list(tardy.map(r => r.d)))
        : fact('good', 'Never tardy'));
    const onTimePct = pctOf(onTimeIns, judged.length);
    if (judged.length) areas.work_ethic.push(fact(pctTone(onTimePct, 90, 75), `Clocked in on time ${onTimeIns} of ${judged.length} times (${onTimePct}%)`, lateIns.length ? `Late: ${list(lateIns)}` : ''));
    areas.work_ethic.push(missedClockIns.length
        ? fact(countTone(missedClockIns.length, 1, 4), `In class but never clocked in ${s(missedClockIns.length, 'time')}`, list(missedClockIns))
        : fact('good', 'Clocked in every day they were in class'));
    if (work.due) {
        areas.work_ethic.push(fact(work.missing.length ? countTone(work.missing.length, 1, 3) : 'good',
            work.missing.length ? `${s(work.missing.length, 'assignment')} missing of ${work.due} due so far` : `Nothing missing of ${work.due} due so far`,
            work.missing.map(m => `${m.title} (due ${md(m.due)})`).join('; ')));
        const avgLate = work.late.length ? Math.round(work.late.reduce((a, l) => a + l.days, 0) / work.late.length) : 0;
        if (work.late.length) {
            areas.work_ethic.push(fact(countTone(work.late.length, 1, 4), `Turned in ${s(work.late.length, 'assignment')} late, ${s(avgLate, 'day')} late on average (${work.onTime} on time)`,
                work.late.map(l => `${l.title} (due ${md(l.due)}, in ${md(l.on)}: ${s(l.days, 'day')})`).join('; ')));
        } else if (work.onTime) {
            areas.work_ethic.push(fact('good', work.onTime === 1 ? 'The 1 assignment they turned in was on time' : `All ${work.onTime} assignments they turned in were on time`));
        }
        if (work.excused) areas.work_ethic.push(fact('info', `${s(work.excused, 'assignment')} excused (EX)`));
    }
    // Quality of Work & Tools
    if (grade && grade.percent !== null && grade.percent !== undefined) {
        const g = Math.round(Number(grade.percent) * 10) / 10;
        areas.quality.push(fact(pctTone(g, 80, 70), `Semester 1 grade: ${g}%${grade.letterGrade ? ` (${grade.letterGrade})` : ''}`));
    }
    const testAvg = avgPct(work.tests), projAvg = avgPct(work.projects);
    if (testAvg !== null) areas.quality.push(fact(pctTone(testAvg, 80, 70), `Chapter test average: ${testAvg}% (${s(work.tests.length, 'test')})`));
    if (projAvg !== null) areas.quality.push(fact(pctTone(projAvg, 80, 70), `Project average: ${projAvg}% (${s(work.projects.length, 'project')})`));
    // Teamwork & Client Focus
    areas.teamwork.push(fact(N(peerGiven.n) ? 'good' : 'watch', `Wrote ${s(N(peerGiven.n), 'peer review')} for teammates`));
    const peerPct = N(peerGot.n) ? Math.round(Number(peerGot.avg) * 100) : null;
    if (peerPct !== null) areas.teamwork.push(fact(pctTone(peerPct, 80, 70), `Teammates scored their projects ${peerPct}% on average (${s(N(peerGot.n), 'review')})`));
    // Communication
    areas.communication.push(fact('info', `Used the "I'm stuck" button ${s(N(help.n), 'time')}`));
    areas.communication.push(fact('info', `Sent Ms. Miller ${s(N(msgs.n), 'message')} on the site`));
    if (N(reports.bugs) || N(reports.requests)) areas.communication.push(fact('good', `Reported ${s(N(reports.bugs), 'site bug')} and sent ${s(N(reports.requests), 'site request')}`));
    areas.communication.push(fact('info', `Wrote ${s(N(journal.n), 'work journal entry', 'work journal entries')}`));
    // Integrity & Professionalism
    areas.integrity.push(autoOut.length
        ? fact(countTone(autoOut.length, 1, 3), `Forgot to clock out ${s(autoOut.length, 'time')} (the site clocked them out)`, list(autoOut.map(r => r.d)))
        : fact('good', 'Clocked out of every shift'));
    const selfPct = N(selfGot.n) ? Math.round(Number(selfGot.avg) * 100) : null;
    if (selfPct !== null && peerPct !== null) {
        const gap = selfPct - peerPct;
        areas.integrity.push(fact(Math.abs(gap) > 15 ? 'watch' : 'good',
            `Scored their own projects ${selfPct}%; teammates gave ${peerPct}%${Math.abs(gap) > 15 ? ` (${Math.abs(gap)} points ${gap > 0 ? 'higher' : 'lower'} than peers)` : ' (honest self-assessment)'}`));
    }
    // Growth & Resourcefulness
    const wprPct = pctOf(rightAnswers, clocked.length);
    if (clocked.length) areas.growth.push(fact(pctTone(wprPct, 80, 60), `Clock-in WPR questions: ${rightAnswers} of ${clocked.length} right (${wprPct}%)`));
    if (N(sprints.n)) {
        const sp = Math.round(Number(sprints.avg) * 100);
        areas.growth.push(fact(pctTone(sp, 80, 60), `Workplace Readiness sprints: ${s(N(sprints.n), 'sprint')}, ${sp}% average`));
    }
    if (N(selfRate.n)) areas.growth.push(fact('info', `Rated their own understanding on ${s(N(selfRate.n), 'chapter')} (average ${Math.round(Number(selfRate.avg) * 10) / 10} of 4)`));
    if (N(retakes.n)) areas.growth.push(fact('good', `Unlocked ${s(N(retakes.n), 'test retake')} by finishing notes or worksheets`));

    return {
        areas,
        counts: {
            class_days: days.length, ncns: ncns.length, called_in: calledIn.length, tardy: tardy.length,
            clock_ins: clocked.length, on_time: onTimeIns, missed_clock_ins: missedClockIns.length, auto_clock_outs: autoOut.length,
            due: work.due, late: work.late.length, missing: work.missing.length,
        },
    };
}

// ---------- Pay outcome ----------
const overallOf = values => Math.min(4, Math.max(0, Math.round(values.reduce((a, b) => a + b, 0) / values.length)));

async function internRole(c) {
    const [[r]] = await c.execute(`SELECT id, title, hourly_rate FROM pay_roles WHERE title = 'Intern'`);
    return r || null;
}

// What an overall rating would do to this student's pay. Changes nothing.
function planPay(pay, overall, intern) {
    if (!pay) return { type: 'none', text: 'No job title on file, so pay doesn\'t change.' };
    const from = { from_role_id: pay.role_id, from_title: pay.title, from_rate: pay.rate };
    if (overall >= 3) {
        const to = round2(pay.rate * (1 + RAISE_PCT / 100));
        return { type: 'raise', ...from, to_role_id: pay.role_id, to_title: pay.title, to_rate: to,
            text: `${RAISE_PCT}% raise: ${pay.title}, ${money(pay.rate)} to ${money(to)}/hr` };
    }
    if (overall === 2 || pay.title === 'Intern' || !intern) {
        return { type: 'same', ...from, to_role_id: pay.role_id, to_title: pay.title, to_rate: pay.rate,
            text: `Pay stays the same: ${pay.title}, ${money(pay.rate)}/hr` };
    }
    return { type: 'intern', ...from, to_role_id: intern.id, to_title: intern.title, to_rate: Number(intern.hourly_rate),
        text: `Back to Intern: ${pay.title} ${money(pay.rate)} to Intern ${money(intern.hourly_rate)}/hr` };
}

// Undo the pay change a review's earlier save made, but only if nothing has
// changed their pay since (it's still the newest history row and their title
// is what it set). Returns false when it can't be undone safely.
async function undoPay(c, id, action) {
    if (!action || !action.history_id) return true;
    const [[st]] = await c.execute('SELECT role_id FROM students WHERE student_id = ?', [id]);
    const [[last]] = await c.execute('SELECT id FROM student_role_history WHERE student_id = ? ORDER BY id DESC LIMIT 1', [id]);
    if (!st || !last || Number(last.id) !== Number(action.history_id) || Number(st.role_id) !== Number(action.to_role_id)) return false;
    await c.execute('DELETE FROM student_role_history WHERE id = ? AND student_id = ?', [action.history_id, id]);
    await c.execute('UPDATE students SET role_id = ? WHERE student_id = ?', [action.from_role_id, id]);
    return true;
}

function payLine(a) {
    if (!a || a.type === 'none') return '';
    const { shortDay } = require('../lib/jobStatus');
    if (a.type === 'raise') return `${RAISE_PCT}% raise: ${a.to_title} at ${money(a.to_rate)}/hr starting ${shortDay(a.effective)}`;
    if (a.type === 'intern') return `Back to Intern at ${money(a.to_rate)}/hr starting ${shortDay(a.effective)}`;
    return `Pay stays the same: ${a.to_title} at ${money(a.to_rate)}/hr`;
}

function payMessage(a, overall) {
    const head = `Your performance review is done. Overall rating: ${overall} of 4 (${SCALE[overall]}).`;
    const { shortDay } = require('../lib/jobStatus');
    if (a.type === 'raise') return `${head}\n\nYou earned a ${RAISE_PCT}% raise: ${a.to_title}, ${money(a.from_rate)} to ${money(a.to_rate)}/hr starting ${shortDay(a.effective)}. Great work.`;
    if (a.type === 'intern') return `${head}\n\nAn overall rating of ${overall} means you move back to Intern (${money(a.to_rate)}/hr) starting ${shortDay(a.effective)}. Talk with Ms. Miller about what it will take to earn your ${a.from_title} title back.`;
    if (a.type === 'none') return head;
    return `${head}\n\nYour pay stays the same: ${a.to_title}, ${money(a.to_rate)}/hr. An overall 3 or 4 on your next review earns a ${RAISE_PCT}% raise.`;
}

const parse = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const questionsFor = (section, rec) => SELF_QUESTIONS
    .filter(q => !q.b2Only || classOf(section) === 'B2')
    .map(q => ({ key: q.key, text: q.text.replace('{title}', rec.title).replace('{rate}', `$${rec.rate.toFixed(2)}`) }));

// ---------- Student ----------

router.get('/student/perf-review', requireSelfOrStaff(), async (req, res) => {
    const id = String(req.query.student_id || '');
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [[st]] = await c.execute('SELECT student_id, first_name, section_id FROM students WHERE student_id = ?', [id]);
            if (!st || !REVIEW_SECTIONS.includes(st.section_id)) return { eligible: false };
            const [[slot]] = await c.execute(
                `SELECT DATE_FORMAT(review_date, '%Y-%m-%d') AS review_date, start_time, end_time FROM perf_review_slots WHERE student_id = ?`, [id]);
            const [[self]] = await c.execute('SELECT ratings_json, answers_json, submitted_at FROM perf_review_self WHERE student_id = ?', [id]);
            const [[score]] = await c.execute('SELECT ratings_json, score, goal, overall, pay_action FROM perf_review_scores WHERE student_id = ?', [id]);
            const rec = await employeeRecord(c, id);
            return {
                eligible: true, first_name: st.first_name, slot: slot || null,
                criteria: CRITERIA, scale: SCALE, pay_rule: PAY_RULE, questions: questionsFor(st.section_id, rec), job: { title: rec.title, rate: rec.rate },
                self: self ? { ratings: parse(self.ratings_json) || {}, answers: parse(self.answers_json) || {}, submitted_at: self.submitted_at } : null,
                review: score ? {
                    ratings: parse(score.ratings_json) || {}, score: Number(score.score), total: TOTAL_POINTS, goal: score.goal || '',
                    overall: score.overall === null ? null : Number(score.overall), pay: payLine(parse(score.pay_action)),
                } : null,
            };
        });
        res.json(out);
    } catch (e) { console.error('[perf-review] student get', e); res.status(500).json({ error: 'Could not load your review.' }); }
});

router.post('/student/perf-review/self', requireSelfOrStaff(), async (req, res) => {
    const id = String(req.body?.student_id || '');
    const ratings = req.body?.ratings || {};
    const answers = req.body?.answers || {};
    const submit = !!req.body?.submit;
    const clean = {};
    for (const cr of CRITERIA) {
        const v = Number(ratings[cr.key]);
        const proof = String((answers[`proof_${cr.key}`]) || '').slice(0, 2000);
        if (ratings[cr.key] !== null && ratings[cr.key] !== '' && Number.isInteger(v) && v >= 0 && v <= 4) clean[cr.key] = v;
        if (proof) answers[`proof_${cr.key}`] = proof;
    }
    const cleanAnswers = {};
    for (const [k, v] of Object.entries(answers)) if (/^[a-z_]{2,30}$/.test(k)) cleanAnswers[k] = String(v || '').slice(0, 4000);
    if (submit && Object.keys(clean).length < CRITERIA.length) return res.status(400).json({ error: 'Rate yourself on all 6 areas before you submit.' });
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [[scored]] = await c.execute('SELECT 1 AS x FROM perf_review_scores WHERE student_id = ?', [id]);
            if (scored && !isStaffSession(req)) return { status: 409, body: { error: 'Your review is done, so your self-review is locked.' } };
            await c.execute(
                `INSERT INTO perf_review_self (student_id, ratings_json, answers_json, submitted_at) VALUES (?, ?, ?, ${submit ? 'NOW()' : 'NULL'})
                 ON DUPLICATE KEY UPDATE ratings_json = VALUES(ratings_json), answers_json = VALUES(answers_json)${submit ? ', submitted_at = NOW()' : ''}`,
                [id, JSON.stringify(clean), JSON.stringify(cleanAnswers)]);
            return { status: 200, body: { success: true, submitted: submit } };
        });
        res.status(out.status).json(out.body);
    } catch (e) { console.error('[perf-review] self save', e); res.status(500).json({ error: 'Could not save. Try again.' }); }
});

// ---------- Teacher ----------

router.get('/admin/perf-reviews', async (req, res) => {
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [slots] = await c.execute(
                `SELECT p.id, DATE_FORMAT(p.review_date, '%Y-%m-%d') AS review_date, p.section_id AS class_period, p.start_time, p.end_time,
                        p.student_id, s.first_name, s.last_name, s.section_id,
                        sf.submitted_at, (sf.student_id IS NOT NULL) AS started, sc.score, sc.overall, sc.pay_action
                 FROM perf_review_slots p
                 LEFT JOIN students s ON s.student_id = p.student_id
                 LEFT JOIN perf_review_self sf ON sf.student_id = p.student_id
                 LEFT JOIN perf_review_scores sc ON sc.student_id = p.student_id
                 ORDER BY p.review_date, p.start_time`);
            slots.forEach(sl => { const a = parse(sl.pay_action); sl.pay_type = a ? a.type : null; delete sl.pay_action; });
            const scheduled = new Set(slots.filter(s => s.student_id).map(s => String(s.student_id)));
            const unscheduled = (await currentStudents(c)).filter(s => !scheduled.has(String(s.student_id)));
            return { days: REVIEW_DAYS, criteria: CRITERIA, scale: SCALE, total: TOTAL_POINTS, pay_rule: PAY_RULE, raise_pct: RAISE_PCT, slots, unscheduled };
        });
        res.json(out);
    } catch (e) { console.error('[perf-review] admin list', e); res.status(500).json({ error: 'Could not load the schedule.' }); }
});

router.post('/admin/perf-reviews/build', async (req, res) => {
    try { res.json(await withConnection(c => buildSchedule(c))); }
    catch (e) { console.error('[perf-review] build', e); res.status(500).json({ error: 'Could not build the schedule.' }); }
});

// Move a student to an open slot (absent on their day, swapping times).
router.post('/admin/perf-reviews/move', async (req, res) => {
    const id = String(req.body?.student_id || ''), slotId = Number(req.body?.slot_id);
    if (!id || !slotId) return res.status(400).json({ error: 'student_id and slot_id are required.' });
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [[slot]] = await c.execute('SELECT student_id FROM perf_review_slots WHERE id = ?', [slotId]);
            if (!slot) return { status: 404, body: { error: 'That time is gone.' } };
            if (slot.student_id) return { status: 409, body: { error: 'That time is already taken.' } };
            await c.execute('UPDATE perf_review_slots SET student_id = NULL WHERE student_id = ?', [id]);
            await c.execute('UPDATE perf_review_slots SET student_id = ? WHERE id = ?', [id, slotId]);
            return { status: 200, body: { success: true } };
        });
        res.status(out.status).json(out.body);
    } catch (e) { console.error('[perf-review] move', e); res.status(500).json({ error: 'Could not move that review.' }); }
});

// Add an extra time (e.g. a make-up during the final).
router.post('/admin/perf-reviews/slot', async (req, res) => {
    const { review_date, section_id, start_time } = req.body || {};
    const cls = classOf(section_id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(review_date || '') || !SLOT_MIN[cls] || !/^\d{1,2}:\d{2}$/.test(start_time || '')) {
        return res.status(400).json({ error: 'A date, A1 or B2, and a start time are required.' });
    }
    try {
        await withConnection(async (c) => {
            await ensureTables(c);
            const t = toMin(start_time);
            await c.execute('INSERT IGNORE INTO perf_review_slots (review_date, section_id, start_time, end_time) VALUES (?, ?, ?, ?)',
                [review_date, cls, toTime(t), toTime(t + SLOT_MIN[cls])]);
        });
        res.json({ success: true });
    } catch (e) { console.error('[perf-review] add slot', e); res.status(500).json({ error: 'Could not add that time.' }); }
});

router.delete('/admin/perf-reviews/slot/:id', async (req, res) => {
    try {
        const out = await withConnection(async (c) => {
            const [r] = await c.execute('DELETE FROM perf_review_slots WHERE id = ? AND student_id IS NULL', [Number(req.params.id)]);
            return r.affectedRows ? { status: 200, body: { success: true } } : { status: 409, body: { error: 'Move the student out first.' } };
        });
        res.status(out.status).json(out.body);
    } catch (e) { console.error('[perf-review] delete slot', e); res.status(500).json({ error: 'Could not delete that time.' }); }
});

router.get('/admin/perf-reviews/student/:id', async (req, res) => {
    const id = String(req.params.id);
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [[st]] = await c.execute('SELECT student_id, first_name, last_name, section_id FROM students WHERE student_id = ?', [id]);
            if (!st) return null;
            const rec = await employeeRecord(c, id);
            const [[slot]] = await c.execute(
                `SELECT id, DATE_FORMAT(review_date, '%Y-%m-%d') AS review_date, start_time FROM perf_review_slots WHERE student_id = ?`, [id]);
            const [[self]] = await c.execute('SELECT ratings_json, answers_json, submitted_at FROM perf_review_self WHERE student_id = ?', [id]);
            const [[score]] = await c.execute('SELECT ratings_json, score, goal, notes, overall, pay_action FROM perf_review_scores WHERE student_id = ?', [id]);
            const points = await talkingPoints(c, id, st.section_id);
            // What each overall rating would do to their pay right now (before
            // this review's own earlier change, which a re-save undoes first).
            const action = score ? parse(score.pay_action) : null;
            let pay = await currentPay(c, id);
            if (pay && action && action.history_id && action.type !== 'same') {
                pay = { ...pay, role_id: action.from_role_id, title: action.from_title, rate: Number(action.from_rate) };
            }
            const intern = await internRole(c);
            const outcomes = Object.fromEntries([0, 1, 2, 3, 4].map(o => [o, planPay(pay, o, intern).text]));
            return {
                student: st, record: rec, points, outcomes, slot: slot || null, questions: questionsFor(st.section_id, rec),
                self: self ? { ratings: parse(self.ratings_json) || {}, answers: parse(self.answers_json) || {}, submitted_at: self.submitted_at } : null,
                review: score ? {
                    ratings: parse(score.ratings_json) || {}, score: Number(score.score), goal: score.goal || '', notes: score.notes || '',
                    overall: score.overall === null ? null : Number(score.overall), pay: payLine(action),
                } : null,
            };
        });
        if (!out) return res.status(404).json({ error: 'Student not found.' });
        res.json(out);
    } catch (e) { console.error('[perf-review] student detail', e); res.status(500).json({ error: 'Could not load that student.' }); }
});

router.post('/admin/perf-reviews/score', async (req, res) => {
    const id = String(req.body?.student_id || '');
    const ratings = req.body?.ratings || {};
    const isRating = v => v !== null && v !== '' && v !== undefined && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 4;
    if (!id || CRITERIA.some(cr => !isRating(ratings[cr.key]))) {
        return res.status(400).json({ error: 'Rate all 6 areas from 0 to 4.' });
    }
    const values = CRITERIA.map(cr => Number(ratings[cr.key]));
    const given = req.body?.overall;
    if (given !== undefined && given !== null && given !== '' && !isRating(given)) return res.status(400).json({ error: 'The overall rating is 0 to 4.' });
    const overall = given === undefined || given === null || given === '' ? overallOf(values) : Number(given);
    const score = Math.round((values.reduce((a, b) => a + b, 0) / values.length / 4) * TOTAL_POINTS * 100) / 100;
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [[st]] = await c.execute('SELECT section_id FROM students WHERE student_id = ?', [id]);
            const exam = st && EXAMS[st.section_id];
            if (!exam) return { status: 400, body: { error: 'Only A1 and B2 students have a performance review.' } };
            const [[slot]] = await c.execute('SELECT id FROM perf_review_slots WHERE student_id = ?', [id]);
            const kept = Object.fromEntries(CRITERIA.map((cr, i) => [cr.key, values[i]]));
            const { dayAfter } = require('../lib/jobStatus');
            await c.beginTransaction();
            try {
                const [[prev]] = await c.execute('SELECT pay_action FROM perf_review_scores WHERE student_id = ? FOR UPDATE', [id]);
                const prevAction = parse(prev && prev.pay_action);
                let action, warning = '';
                if (await undoPay(c, id, prevAction)) {
                    const plan = planPay(await currentPay(c, id), overall, await internRole(c));
                    action = { ...plan, overall, effective: dayAfter(getLocalDateStr()), history_id: null };
                    if (plan.type === 'raise') action.history_id = await setPay(c, id, plan.to_role_id, action.effective, plan.to_rate);
                    if (plan.type === 'intern') action.history_id = await setPay(c, id, plan.to_role_id, action.effective, null);
                } else {
                    // Their pay changed after this review was first saved (a no-call/no-show
                    // firing, a Roster change): keep what the review did, never stack another change.
                    action = prevAction;
                    warning = 'Their title or pay changed after this review was first saved, so saving again didn\'t change pay. Use the Roster if it needs fixing.';
                }
                await c.execute(
                    `INSERT INTO perf_review_scores (student_id, slot_id, ratings_json, score, goal, notes, overall, pay_action) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE slot_id = VALUES(slot_id), ratings_json = VALUES(ratings_json), score = VALUES(score),
                       goal = VALUES(goal), notes = VALUES(notes), overall = VALUES(overall), pay_action = VALUES(pay_action)`,
                    [id, slot ? slot.id : null, JSON.stringify(kept), score,
                     String(req.body?.goal || '').slice(0, 2000) || null, String(req.body?.notes || '').slice(0, 4000) || null,
                     overall, JSON.stringify(action)]);
                // The rating IS the grade (like the Mock Interview): a re-rate always wins.
                await c.execute(
                    `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0)
                     ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0`,
                    [id, exam.exam_id, score, TOTAL_POINTS]);
                // The student gets it in writing, like a real review letter -- again only if the outcome changed.
                const same = prevAction && prevAction.type === action.type && prevAction.to_title === action.to_title
                    && Number(prevAction.to_rate) === Number(action.to_rate) && Number(prevAction.overall) === overall;
                if (!warning && !same) {
                    await c.execute(`INSERT INTO messages (student_id, sender, body) VALUES (?, 'teacher', ?)`, [id, payMessage(action, overall)]);
                }
                await c.commit();
                return { status: 200, body: { success: true, score, total: TOTAL_POINTS, overall, pay: payLine(action), warning } };
            } catch (err) { await c.rollback(); throw err; }
        });
        res.status(out.status).json(out.body);
    } catch (e) { console.error('[perf-review] score', e); res.status(500).json({ error: 'Could not save the review.' }); }
});

router.get('/admin/perf-reviews/questions', async (req, res) => {
    try {
        const rows = await withConnection(async (c) => {
            await ensureTables(c);
            const [r] = await c.execute('SELECT id, question_text FROM perf_review_questions ORDER BY sort_order, id');
            return r;
        });
        res.json(rows);
    } catch (e) { console.error('[perf-review] questions', e); res.status(500).json({ error: 'Could not load the questions.' }); }
});

router.post('/admin/perf-reviews/questions', async (req, res) => {
    const text = String(req.body?.question_text || '').trim();
    if (!text) return res.status(400).json({ error: 'Type a question first.' });
    try {
        await withConnection(async (c) => {
            await ensureTables(c);
            const [[{ next }]] = await c.execute('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM perf_review_questions');
            await c.execute('INSERT INTO perf_review_questions (question_text, sort_order) VALUES (?, ?)', [text.slice(0, 1000), next]);
        });
        res.json({ success: true });
    } catch (e) { console.error('[perf-review] add question', e); res.status(500).json({ error: 'Could not add that question.' }); }
});

router.delete('/admin/perf-reviews/questions/:id', async (req, res) => {
    try {
        await withConnection(c => c.execute('DELETE FROM perf_review_questions WHERE id = ?', [Number(req.params.id)]));
        res.json({ success: true });
    } catch (e) { console.error('[perf-review] delete question', e); res.status(500).json({ error: 'Could not remove that question.' }); }
});

module.exports = router;
module.exports.buildSchedule = buildSchedule;
module.exports.ensureTables = ensureTables;
module.exports.employeeRecord = employeeRecord;
module.exports.talkingPoints = talkingPoints;
