// server/routes/perfReviews.js
// End-of-semester Performance Reviews for Web Design (teacher 2026-12-04). Every
// A1 (WD1) and B2 (WD2 + Advanced Studies) student gets a 1:1 review with Ms.
// Miller during finals week, on the days their period meets:
//   B2  Mon 12/14 (Wed 12/16 is held open for make-ups)
//   A1  Tue 12/15 and Thu 12/17 (23 students, so half each day)
// It runs like a real agency review: the employee fills out a self-review first
// (student/performance-review.html), then the manager talks it through and rates
// 6 areas 1-4, each tied to Nevada Workplace Readiness (WPR) indicators
// (admin/performance-reviews.html). The rating is the grade: average / 4 x 25 pts,
// Career Readiness category, the same math as the Mock Interview.
// /admin/ routes are staff-only (server/api.js).
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireSelfOrStaff, isStaffSession } = require('../helpers');
const { getDayTypes, getBellScheduleKeyForDate } = require('../tardyLogic');

const REVIEW_DAYS = [
    { date: '2026-12-14', section: 'B2', fill: true },
    { date: '2026-12-15', section: 'A1', fill: true },
    { date: '2026-12-16', section: 'B2', fill: false }, // make-ups only
    { date: '2026-12-17', section: 'A1', fill: true },
];
const SLOT_MIN = { A1: 5, B2: 10 };       // 23 students in A1 vs 5 in B2
const SKIP_START_MIN = 20;                // clock-in, attendance, do-now
const END_BUFFER_MIN = 5;                 // clear for clock-out
const REVIEW_SECTIONS = ['A1', 'B2', 'AS-B2'];
const classOf = sec => (sec === 'AS-B2' ? 'B2' : sec);

const TOTAL_POINTS = 25;
const EXAM_TITLE = 'Performance Review (Semester 1)';
const EXAMS = {
    A1: { exam_id: 'wd1_perf_review', course_id: '05254G1S', due: '2026-12-17' },
    B2: { exam_id: 'wd2_perf_review', course_id: '05254G2S', due: '2026-12-16' },
    'AS-B2': { exam_id: 'as_perf_review', course_id: '05254EF-201', due: '2026-12-16' },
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
const SCALE = { 1: 'Not yet', 2: 'Getting there', 3: 'Meets expectations', 4: 'Exceeds expectations' };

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
    return { start: toMin(p.start_time) + SKIP_START_MIN, end: toMin(p.end_time) - END_BUFFER_MIN };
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
    const [[job]] = await c.execute(
        `SELECT r.title, r.hourly_rate FROM students s LEFT JOIN pay_roles r ON r.id = s.role_id WHERE s.student_id = ?`, [id]);
    const [excCol] = await c.execute(`SHOW COLUMNS FROM attendance LIKE 'excused_at'`);
    const [[att]] = await c.execute(
        `SELECT SUM(status = 'present') AS present, SUM(status = 'tardy') AS tardy,
                SUM(status = 'absent'${excCol.length ? ' AND excused_at IS NULL' : ''}) AS absent,
                ${excCol.length ? "SUM(status = 'absent' AND excused_at IS NOT NULL)" : '0'} AS called_in
         FROM attendance WHERE student_id = ? AND REPLACE(section_id, 'AS-', '') IN ('A1', 'B2') AND date >= '2026-08-18'`, [id]);
    // On-time is saved with each clock-in grade (responses.on_time, server/routes/timeclock.js);
    // timesheets.in_answer holds the answer to the clock-in question.
    const [[tc]] = await c.execute(
        `SELECT COUNT(*) AS shifts, SUM(on_time = 1) AS on_time FROM responses
         WHERE student_id = ? AND (exam_id LIKE 'TC-WD1-%' OR exam_id LIKE 'TC-WD2-%' OR exam_id LIKE 'TC-AS-%') AND on_time IS NOT NULL`, [id]);
    const [[since]] = await c.execute(`SELECT DATE_FORMAT(MIN(date), '%c/%e') AS d FROM attendance WHERE REPLACE(section_id, 'AS-', '') IN ('A1', 'B2')`);
    const [[pay]] = await c.execute(
        `SELECT COUNT(*) AS checks, COALESCE(SUM(sp.regular_hours), 0) AS hours, COALESCE(SUM(sp.gross_pay), 0) AS gross
         FROM student_paystubs sp JOIN payroll_runs pr ON pr.id = sp.payroll_run_id
         WHERE sp.student_id = ? AND pr.period_start >= '2026-08-01'`, [id]);
    const n = v => Number(v || 0);
    return {
        title: job?.title || 'Web Developer', rate: n(job?.hourly_rate),
        attendance_since: since?.d || '', present: n(att.present), tardy: n(att.tardy), absent: n(att.absent), called_in: n(att.called_in),
        shifts: n(tc.shifts), on_time: n(tc.on_time),
        checks: n(pay.checks), hours: Math.round(n(pay.hours) * 10) / 10, gross: Math.round(n(pay.gross) * 100) / 100,
    };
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
            const [[score]] = await c.execute('SELECT ratings_json, score, goal FROM perf_review_scores WHERE student_id = ?', [id]);
            const rec = await employeeRecord(c, id);
            return {
                eligible: true, first_name: st.first_name, slot: slot || null,
                criteria: CRITERIA, scale: SCALE, questions: questionsFor(st.section_id, rec), job: { title: rec.title, rate: rec.rate },
                self: self ? { ratings: parse(self.ratings_json) || {}, answers: parse(self.answers_json) || {}, submitted_at: self.submitted_at } : null,
                review: score ? { ratings: parse(score.ratings_json) || {}, score: Number(score.score), total: TOTAL_POINTS, goal: score.goal || '' } : null,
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
        if (v >= 1 && v <= 4) clean[cr.key] = v;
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
                        sf.submitted_at, (sf.student_id IS NOT NULL) AS started, sc.score
                 FROM perf_review_slots p
                 LEFT JOIN students s ON s.student_id = p.student_id
                 LEFT JOIN perf_review_self sf ON sf.student_id = p.student_id
                 LEFT JOIN perf_review_scores sc ON sc.student_id = p.student_id
                 ORDER BY p.review_date, p.start_time`);
            const scheduled = new Set(slots.filter(s => s.student_id).map(s => String(s.student_id)));
            const unscheduled = (await currentStudents(c)).filter(s => !scheduled.has(String(s.student_id)));
            return { days: REVIEW_DAYS, criteria: CRITERIA, scale: SCALE, total: TOTAL_POINTS, slots, unscheduled };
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
            const [[score]] = await c.execute('SELECT ratings_json, score, goal, notes FROM perf_review_scores WHERE student_id = ?', [id]);
            return {
                student: st, record: rec, slot: slot || null, questions: questionsFor(st.section_id, rec),
                self: self ? { ratings: parse(self.ratings_json) || {}, answers: parse(self.answers_json) || {}, submitted_at: self.submitted_at } : null,
                review: score ? { ratings: parse(score.ratings_json) || {}, score: Number(score.score), goal: score.goal || '', notes: score.notes || '' } : null,
            };
        });
        if (!out) return res.status(404).json({ error: 'Student not found.' });
        res.json(out);
    } catch (e) { console.error('[perf-review] student detail', e); res.status(500).json({ error: 'Could not load that student.' }); }
});

router.post('/admin/perf-reviews/score', async (req, res) => {
    const id = String(req.body?.student_id || '');
    const ratings = req.body?.ratings || {};
    const values = CRITERIA.map(cr => Number(ratings[cr.key]));
    if (!id || values.some(v => !Number.isInteger(v) || v < 1 || v > 4)) {
        return res.status(400).json({ error: 'Rate all 6 areas from 1 to 4.' });
    }
    const score = Math.round((values.reduce((a, b) => a + b, 0) / values.length / 4) * TOTAL_POINTS * 100) / 100;
    try {
        const out = await withConnection(async (c) => {
            await ensureTables(c);
            const [[st]] = await c.execute('SELECT section_id FROM students WHERE student_id = ?', [id]);
            const exam = st && EXAMS[st.section_id];
            if (!exam) return { status: 400, body: { error: 'Only A1 and B2 students have a performance review.' } };
            const [[slot]] = await c.execute('SELECT id FROM perf_review_slots WHERE student_id = ?', [id]);
            const kept = Object.fromEntries(CRITERIA.map((cr, i) => [cr.key, values[i]]));
            await c.execute(
                `INSERT INTO perf_review_scores (student_id, slot_id, ratings_json, score, goal, notes) VALUES (?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE slot_id = VALUES(slot_id), ratings_json = VALUES(ratings_json), score = VALUES(score),
                   goal = VALUES(goal), notes = VALUES(notes)`,
                [id, slot ? slot.id : null, JSON.stringify(kept), score,
                 String(req.body?.goal || '').slice(0, 2000) || null, String(req.body?.notes || '').slice(0, 4000) || null]);
            // The rating IS the grade (like the Mock Interview): a re-rate always wins.
            await c.execute(
                `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0)
                 ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0`,
                [id, exam.exam_id, score, TOTAL_POINTS]);
            return { status: 200, body: { success: true, score, total: TOTAL_POINTS } };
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
