// server/routes/wprFull.js
// WPR Full Practice Test (student/wpr-full-practice.html), Ms. Miller 12/16/2026:
// 100 random Workplace Readiness Skills questions in 1 hour, like the state
// test, once per class on the days in server/lib/wprGraded.js (FULL_TESTS).
// Graded for Web Design 1 and 2 (correct ÷ 4, out of 25, Career category;
// unanswered count as wrong); AS-B2 takes Web Design 2's test, ungraded.
// One try. Open on the test day and on school days after it for make-ups,
// until makeupUntil. Built like the Monday Sprint (wrsSprint.js): questions
// and answers stay server-side, the server's clock is the deadline, and
// answers autosave so a closed tab or an auto-submit still counts.
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireLogin, isStaffSession } = require('../helpers');
const { getLocalDateStr } = require('../tardyLogic');
const { buildTest } = require('../lib/wrsPool');
const accommodations = require('../lib/accommodations');
const wpr = require('../lib/wprGraded');

const LATE_GRACE_SECONDS = 30;
const secondsFor = async (connection, studentId) => Math.round(wpr.FULL_SECONDS * ((await accommodations.settingsFor(connection, studentId)).testTimeX || 1));
const toDateStr = d => (d instanceof Date) ? getLocalDateStr(d) : String(d).slice(0, 10);
const isWeekday = (dateStr) => { const g = new Date(`${dateStr}T12:00:00`).getDay(); return g >= 1 && g <= 5; };
const STAFF_KEY = 'preview';

async function ensureTable(connection) {
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS wpr_full_attempts (
            id             INT AUTO_INCREMENT PRIMARY KEY,
            student_id     VARCHAR(50) NOT NULL,
            test_date      DATE NOT NULL,
            course         VARCHAR(10) NULL,
            started_at     DATETIME NOT NULL,
            submitted_at   DATETIME NULL,
            questions_json LONGTEXT NOT NULL,
            answers_json   LONGTEXT NULL,
            answered       INT NULL,
            correct        INT NULL,
            total          INT NOT NULL DEFAULT 100,
            is_preview     TINYINT(1) NOT NULL DEFAULT 0,
            violations     INT NOT NULL DEFAULT 0,
            end_reason     VARCHAR(20) NULL,
            UNIQUE KEY uniq_student_test (student_id, test_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    await wpr.ensureExams(connection);   // the gradebook columns (once per server start)
}

// The test this student can take today (or the next one coming), by class.
async function testFor(connection, studentId, today) {
    const course = await wpr.courseOf(connection, studentId);
    const mine = wpr.FULL_TESTS.filter(t => t.course === wpr.scheduleCourse(course));
    const open = mine.find(t => today >= t.date && today <= t.makeupUntil && isWeekday(today)) || null;
    const next = mine.find(t => t.date > today) || null;
    return { course, open, next, graded: !!open && wpr.isGraded(course) };
}

const publicQuestions = qs => qs.map((q, i) => ({ n: i + 1, kind: q.kind, topic: q.topic || '', prompt: q.prompt, q: q.q, options: q.options }));

function grade(questions, answers) {
    let answered = 0, correct = 0;
    const review = [];
    questions.forEach((q, i) => {
        const a = answers[i];
        if (a === null || a === undefined || a === '') return;
        answered++;
        const right = Number(a) === q.correct;
        if (right) correct++;
        review.push({ n: i + 1, prompt: q.prompt, q: q.q, topic: q.topic || '', right, yours: q.options[Number(a)] ?? '', answer: q.options[q.correct], hint: q.hint });
    });
    return { answered, correct, review, missed: review.filter(r => !r.right) };
}

function cleanAnswers(raw, total) {
    const out = {};
    if (raw && typeof raw === 'object') {
        Object.entries(raw).forEach(([k, v]) => {
            const i = Number(k), n = Number(v);
            if (Number.isInteger(i) && i >= 0 && i < total && Number.isInteger(n) && n >= 0 && n < 10) out[i] = n;
        });
    }
    return out;
}

function resultFor(row) {
    const questions = JSON.parse(row.questions_json);
    const g = grade(questions, row.answers_json ? JSON.parse(row.answers_json) : {});
    const total = questions.length;
    const out = { answered: g.answered, correct: g.correct, total, review: g.review, missed: g.missed,
        score: Math.round((g.correct / total) * 100), scoring: 'all' };
    if (row.is_preview === 0 && wpr.isGraded(row.course)) { out.points = wpr.fullPoints(g.correct); out.outOf = wpr.FULL_POINTS; }
    return out;
}

async function finish(connection, row, answers, reason) {
    const g = grade(JSON.parse(row.questions_json), answers);
    await connection.execute(
        'UPDATE wpr_full_attempts SET submitted_at = NOW(), answers_json = ?, answered = ?, correct = ?, end_reason = ? WHERE id = ? AND submitted_at IS NULL',
        [JSON.stringify(answers), g.answered, g.correct, reason || 'time', row.id]);
    if (row.is_preview === 0 && wpr.isGraded(row.course)) {
        try {
            await wpr.postScore(connection, String(row.student_id), wpr.fullExamId(row.course, toDateStr(row.test_date)), wpr.fullPoints(g.correct), wpr.FULL_POINTS);
        } catch (e) { console.error('[wpr-full] gradebook post failed:', e.message); }
    }
}

// The attempt the student is working on right now (any test date).
async function inProgress(connection, studentId) {
    const [[row]] = await connection.execute(
        'SELECT * FROM wpr_full_attempts WHERE student_id = ? AND submitted_at IS NULL ORDER BY started_at DESC LIMIT 1', [studentId]);
    return row;
}

// GET /wpr-full/status
router.get('/wpr-full/status', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    const staff = isStaffSession(req);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            const today = getLocalDateStr();
            const t = await testFor(connection, studentId, today);
            const key = staff ? today : (t.open && t.open.date);
            const [[row]] = key ? await connection.execute(
                'SELECT * FROM wpr_full_attempts WHERE student_id = ? AND test_date = ?', [studentId, key]) : [[null]];
            let state = 'closed';
            if (!staff && !t.course) state = 'not-enrolled';
            else if (row && row.submitted_at && !staff) state = 'done';
            else if (row && !row.submitted_at) state = 'in-progress';
            else if (staff || t.open) state = 'open';
            const body = { state, today, preview: staff, graded: t.graded && !staff, points: wpr.FULL_POINTS, minutes: wpr.FULL_SECONDS / 60,
                testDate: t.open ? t.open.date : null, makeup: !!(t.open && today !== t.open.date), makeupUntil: t.open ? t.open.makeupUntil : null,
                nextTest: t.next ? t.next.date : null };
            if (state === 'done') body.result = resultFor(row);
            return body;
        });
        res.json(out);
    } catch (err) {
        console.error('[wpr-full] status error:', err);
        res.status(500).json({ error: 'Could not load the WPR Full Practice Test.' });
    }
});

// POST /wpr-full/start -- begins (or resumes) the attempt
router.post('/wpr-full/start', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    const staff = isStaffSession(req);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            const today = getLocalDateStr();
            const t = await testFor(connection, studentId, today);
            if (!staff && !t.course) return { status: 403, body: { error: 'The WPR Full Practice Test is for Web Design 1, Web Design 2 and AS-B2.' } };
            if (!staff && !t.open) return { status: 403, body: { error: 'The WPR Full Practice Test isn\'t open today.' } };
            const key = staff ? today : t.open.date;
            let [[row]] = await connection.execute('SELECT * FROM wpr_full_attempts WHERE student_id = ? AND test_date = ?', [studentId, key]);
            if (row && row.submitted_at && staff) {               // teacher previews can be retaken
                await connection.execute('DELETE FROM wpr_full_attempts WHERE id = ?', [row.id]);
                row = undefined;
            }
            if (row && row.submitted_at) return { status: 409, body: { error: 'You already took the WPR Full Practice Test.' } };
            if (!row) {
                const questions = buildTest(wpr.FULL_QUESTIONS);
                await connection.execute(
                    'INSERT IGNORE INTO wpr_full_attempts (student_id, test_date, course, started_at, questions_json, total, is_preview) VALUES (?, ?, ?, NOW(), ?, ?, ?)',
                    [studentId, key, staff ? STAFF_KEY : t.course, JSON.stringify(questions), questions.length, staff ? 1 : 0]);
                [[row]] = await connection.execute('SELECT * FROM wpr_full_attempts WHERE student_id = ? AND test_date = ?', [studentId, key]);
            }
            const [[{ now }]] = await connection.execute('SELECT NOW() AS now');
            const elapsed = (new Date(now) - new Date(row.started_at)) / 1000;
            const answers = row.answers_json ? JSON.parse(row.answers_json) : {};
            const seconds = await secondsFor(connection, studentId);
            if (elapsed > seconds + LATE_GRACE_SECONDS) {
                await finish(connection, row, answers);
                return { status: 409, body: { error: 'Time ran out on this test. Your saved answers were scored.', expired: true } };
            }
            return { status: 200, body: {
                questions: publicQuestions(JSON.parse(row.questions_json)),
                answers, secondsLeft: Math.max(0, Math.round(seconds - elapsed)),
                readAloud: (await accommodations.settingsFor(connection, studentId)).readAloud
            } };
        });
        res.status(out.status).json(out.body);
    } catch (err) {
        console.error('[wpr-full] start error:', err);
        res.status(500).json({ error: 'Could not start the WPR Full Practice Test.' });
    }
});

// POST /wpr-full/save -- { answers } autosave while the clock runs
router.post('/wpr-full/save', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        await withConnection(async (connection) => {
            await ensureTable(connection);
            const seconds = await secondsFor(connection, studentId);
            const [[row]] = await connection.execute(
                `SELECT id, total FROM wpr_full_attempts WHERE student_id = ? AND submitted_at IS NULL
                 AND started_at > NOW() - INTERVAL ${seconds + LATE_GRACE_SECONDS} SECOND ORDER BY started_at DESC LIMIT 1`, [studentId]);
            if (row) {
                await connection.execute('UPDATE wpr_full_attempts SET answers_json = ? WHERE id = ?',
                    [JSON.stringify(cleanAnswers(req.body && req.body.answers, row.total)), row.id]);
            }
        });
        res.json({ success: true });
    } catch (err) {
        console.error('[wpr-full] save error:', err);
        res.status(500).json({ error: 'Could not save.' });
    }
});

// POST /wpr-full/submit -- { answers, reason } finish (the page calls this at 0:00 too)
router.post('/wpr-full/submit', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            let row = await inProgress(connection, studentId);
            if (!row) {
                // Already submitted (a double click, or time ran out first): show that result.
                [[row]] = await connection.execute('SELECT * FROM wpr_full_attempts WHERE student_id = ? ORDER BY started_at DESC LIMIT 1', [studentId]);
                if (!row) return { status: 404, body: { error: 'No WPR Full Practice Test in progress.' } };
            } else {
                const [[{ now }]] = await connection.execute('SELECT NOW() AS now');
                const elapsed = (new Date(now) - new Date(row.started_at)) / 1000;
                const answers = elapsed <= (await secondsFor(connection, studentId)) + LATE_GRACE_SECONDS
                    ? cleanAnswers(req.body && req.body.answers, row.total)
                    : (row.answers_json ? JSON.parse(row.answers_json) : {});
                const reason = ['student', 'time', 'left-test'].includes(req.body && req.body.reason) ? req.body.reason : 'student';
                await finish(connection, row, answers, reason);
            }
            const [[done]] = await connection.execute('SELECT * FROM wpr_full_attempts WHERE id = ?', [row.id]);
            return { status: 200, body: { result: resultFor(done) } };
        });
        res.status(out.status).json(out.body);
    } catch (err) {
        console.error('[wpr-full] submit error:', err);
        res.status(500).json({ error: 'Could not submit.' });
    }
});

// POST /wpr-full/violation -- { count } the student left the test screen
router.post('/wpr-full/violation', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    const count = Math.max(1, Math.min(20, parseInt(req.body && req.body.count, 10) || 1));
    try {
        await withConnection(async (connection) => {
            await ensureTable(connection);
            await connection.execute(
                'UPDATE wpr_full_attempts SET violations = GREATEST(violations, ?) WHERE student_id = ? AND submitted_at IS NULL', [count, studentId]);
        });
        res.json({ success: true });
    } catch (err) {
        console.error('[wpr-full] violation error:', err);
        res.status(500).json({ error: 'Could not record.' });
    }
});

module.exports = router;
