// server/routes/noctiPractice.js
// NOCTI Written Practice (student/nocti-practice.html): a full-length practice
// of the NOCTI 4750 Web Design written test, to see how long it takes.
// 143 questions, 3 hours, in up to 3 sittings (NOCTI allows
// 1, 2 or 3 sessions). Each test is a new random draw weighted like the NOCTI
// blueprint (server/lib/noctiAreas.js): most questions come from the class
// question bank (wd_questions), plus a few on blueprint topics the bank barely
// covers, from a server-only file (GAP_FILE, which holds answers, so it is not
// in the repo). The clock only runs while the student is in a sitting:
// "Stop for today" banks the time used, and a sitting left open (closed laptop,
// bell rang) stops counting at the last time the page checked in.
// Practice only: no gradebook column, and no answers are shown afterward
// (the questions are the chapter-test bank), only the score by area and time.
const fs = require('fs');
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireLogin, requireStaff, isStaffSession } = require('../helpers');
const accommodations = require('../lib/accommodations');
const { AREAS, areaFor } = require('../lib/noctiAreas');

// 12/11/2026: Advanced Studies only for now; add 'B2' (Web Design 2) after the 12/18 finals.
const SECTIONS = ['B2', 'AS-B2', 'DEMO-B2'];   // B2 added 12/17 after the WD2 semester final
const TEST_SECONDS = 3 * 60 * 60;
const TOTAL = AREAS.reduce((n, a) => n + a.count, 0); // 143
const STALE_SECONDS = 90;      // no check-in for this long = the sitting ended at the last check-in
const LATE_GRACE_SECONDS = 30;
const GAP_FILE = process.env.NOCTI_GAP_FILE || '/var/lib/chs-nocti-practice/gap.json';
// Teacher 12/15: the same mix as the chapter tests (17 multiple choice, 5 true/false, 3 matching of 25),
// in every area. An area short on true/false or matching fills the slot with multiple choice.
const TF_SHARE = 5 / 25;
const MATCH_SHARE = 3 / 25;
const PRACTICAL_EXAM = 'NOCTI-Practice-Practical';   // Part 2, scored by server/scripts/wd2-practical-scorer.js

async function ensureTable(connection) {
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS nocti_practice_attempts (
            id                 INT AUTO_INCREMENT PRIMARY KEY,
            student_id         VARCHAR(50) NOT NULL,
            started_at         DATETIME NOT NULL,
            submitted_at       DATETIME NULL,
            questions_json     LONGTEXT NOT NULL,
            answers_json       LONGTEXT NULL,
            qtimes_json        LONGTEXT NULL,
            total              INT NOT NULL,
            answered           INT NULL,
            correct            INT NULL,
            areas_json         TEXT NULL,
            limit_seconds      INT NOT NULL,
            active_seconds     INT NOT NULL DEFAULT 0,
            session_started_at DATETIME NULL,
            last_seen_at       DATETIME NULL,
            sessions           INT NOT NULL DEFAULT 0,
            sessions_json      TEXT NULL,
            violations         INT NOT NULL DEFAULT 0,
            end_reason         VARCHAR(20) NULL,
            is_preview         TINYINT(1) NOT NULL DEFAULT 0,
            KEY idx_student (student_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
}

async function inSection(connection, studentId) {
    const [[s]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ? LIMIT 1', [studentId]);
    if (s && SECTIONS.includes(s.section_id)) return true;
    const [extra] = await connection.execute(
        `SELECT 1 FROM student_additional_sections WHERE student_id = ? AND section_id IN (${SECTIONS.map(() => '?').join(',')}) LIMIT 1`,
        [studentId, ...SECTIONS]);
    return extra.length > 0;
}

const shuffle = arr => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function loadGap() {
    try { const g = JSON.parse(fs.readFileSync(GAP_FILE, 'utf8')); return { fill: g.fill || {}, items: Array.isArray(g.items) ? g.items : [] }; }
    catch (e) { return { fill: {}, items: [] }; }
}

// One question with its choices shuffled; correct = index into options.
function fromBank(r, area) {
    const opts = [r.option_a, r.option_b, r.option_c, r.option_d].map(o => (o == null ? '' : String(o).trim()));
    if (opts.some(o => !o) || new Set(opts).size !== 4) return null;
    const right = String(r.correct_answer || '').trim();
    if (!opts.includes(right)) return null;
    const order = shuffle([0, 1, 2, 3]);
    const options = order.map(i => opts[i]);
    return { area, src: 'bank:' + r.question_id, q: String(r.question_text).trim(), options, correct: options.indexOf(right) };
}
function fromTf(r, area) {
    const opts = [r.option_a, r.option_b].map(o => (o == null ? '' : String(o).trim()));
    const right = String(r.correct_answer || '').trim();
    if (opts.some(o => !o) || !opts.includes(right)) return null;
    return { kind: 'tf', area, src: 'bank:' + r.question_id, q: String(r.question_text).trim(), options: opts, correct: opts.indexOf(right) };
}
// Matching: items and targets each shuffled; correct[k] = the index of item k's target.
function fromMatching(r, pairs, area) {
    const items = shuffle(pairs.map(p => String(p.item)));
    const targets = shuffle(pairs.map(p => String(p.target)));
    const correct = items.map(it => targets.indexOf(String(pairs.find(p => String(p.item) === it).target)));
    return { kind: 'matching', area, src: 'matching:' + r.question_id, q: String(r.prompt).trim().replace(/^Drag each /i, 'Match each ').replace(/ onto /i, ' with '), items, targets, correct };
}
function fromGap(it, n) {
    const order = shuffle([0, 1, 2, 3]);
    const options = order.map(i => it.options[i]);
    return { area: it.area, src: 'gap:' + n, q: it.q, options, correct: order.indexOf(it.correct) };
}

// 143 questions: each area's NOCTI count. True/false and matching come from the bank; multiple choice is a few
// from the gap file and the rest from the bank.
async function buildTest(connection) {
    const [rows] = await connection.execute(
        `SELECT question_id, chapter_number, section, question_text, option_a, option_b, option_c, option_d, correct_answer, question_type
         FROM wd_questions WHERE question_type IN ('mc', 'tf')`);
    const [mrows] = await connection.execute('SELECT question_id, chapter_number, prompt, pairs_json FROM wd_matching_questions');
    const pools = { mc: {}, tf: {}, matching: {} };
    const seen = new Set();
    shuffle(rows).forEach(r => {
        const area = areaFor(r);
        if (!area) return;
        const key = norm(r.question_text);
        if (!key || seen.has(key)) return;
        const q = r.question_type === 'tf' ? fromTf(r, area) : fromBank(r, area);
        if (!q) return;
        seen.add(key);
        (pools[r.question_type === 'tf' ? 'tf' : 'mc'][area] = pools[r.question_type === 'tf' ? 'tf' : 'mc'][area] || []).push(q);
    });
    shuffle(mrows).forEach(r => {
        let pairs;
        try { pairs = JSON.parse(r.pairs_json); } catch (e) { return; }
        if (!Array.isArray(pairs) || pairs.length < 2) return;
        if (new Set(pairs.map(p => String(p.item))).size !== pairs.length || new Set(pairs.map(p => String(p.target))).size !== pairs.length) return;
        const text = [r.prompt, ...pairs.map(p => p.item), ...pairs.map(p => p.target)].join(' ');
        const area = areaFor({ chapter_number: r.chapter_number, section: '', question_text: text, correct_answer: '' });
        if (!area) return;
        (pools.matching[area] = pools.matching[area] || []).push(fromMatching(r, pairs, area));
    });
    const gap = loadGap();
    const out = [];
    AREAS.forEach(a => {
        const tf = (pools.tf[a.key] || []).slice(0, Math.round(a.count * TF_SHARE));
        const match = (pools.matching[a.key] || []).slice(0, Math.round(a.count * MATCH_SHARE));
        const nMc = a.count - tf.length - match.length;
        const gapPool = shuffle(gap.items.map((it, n) => ({ it, n })).filter(x => x.it.area === a.key));
        const want = Math.min(Number(gap.fill[a.key]) || 0, gapPool.length, nMc);
        const picked = gapPool.slice(0, want).map(x => fromGap(x.it, x.n));
        const bank = pools.mc[a.key] || [];
        picked.push(...bank.slice(0, nMc - picked.length));
        // A thin bank area borrows extra gap questions rather than coming up short
        if (picked.length < nMc) picked.push(...gapPool.slice(want, want + nMc - picked.length).map(x => fromGap(x.it, x.n)));
        out.push(...picked, ...tf, ...match);
    });
    return shuffle(out);
}

const publicQuestions = qs => qs.map((q, i) => q.kind === 'matching'
    ? { n: i + 1, kind: 'matching', topic: '', prompt: '', q: q.q, items: q.items, targets: q.targets }
    : { n: i + 1, kind: q.kind === 'tf' ? 'tf' : 'mc', topic: '', prompt: '', q: q.q, options: q.options });

// qs (the attempt's questions) checks each answer against its own question: a choice index for multiple choice and
// true/false, an array of target indexes (null = not chosen yet) for matching.
function cleanAnswers(raw, total, qs) {
    const out = {};
    if (raw && typeof raw === 'object') {
        Object.entries(raw).forEach(([k, v]) => {
            const i = Number(k);
            if (!Number.isInteger(i) || i < 0 || i >= total) return;
            const q = qs && qs[i];
            if (q && q.kind === 'matching') {
                if (!Array.isArray(v) || v.length !== q.items.length) return;
                const arr = v.map(x => (x === null || x === '' ? null : Number(x))).map(x => (Number.isInteger(x) && x >= 0 && x < q.targets.length ? x : null));
                if (arr.some(x => x !== null)) out[i] = arr;
                return;
            }
            const n = Number(v);
            const max = q && Array.isArray(q.options) ? q.options.length : 4;
            if (!Array.isArray(v) && Number.isInteger(n) && n >= 0 && n < max) out[i] = n;
        });
    }
    return out;
}
function cleanTimes(raw, total) {
    const out = new Array(total).fill(0);
    if (Array.isArray(raw)) raw.slice(0, total).forEach((v, i) => { const n = Math.round(Number(v)); if (Number.isFinite(n) && n > 0) out[i] = Math.min(n, TEST_SECONDS * 2); });
    return out;
}

function grade(questions, answers, qtimes) {
    let answered = 0, correct = 0;
    const by = {};
    AREAS.forEach(a => { by[a.key] = { key: a.key, name: a.name, total: 0, answered: 0, correct: 0, seconds: 0 }; });
    questions.forEach((q, i) => {
        const b = by[q.area]; if (!b) return;
        b.total++;
        b.seconds += (qtimes && qtimes[i]) || 0;
        const a = answers[i];
        if (a === undefined || a === null) return;
        if (q.kind === 'matching') {
            // Part credit: each right pair earns its share of the question's 1 point
            if (!Array.isArray(a) || !a.some(x => x !== null && x !== undefined)) return;
            answered++; b.answered++;
            const got = q.correct.filter((t, k) => a[k] === t).length / q.correct.length;
            correct += got; b.correct += got;
            return;
        }
        answered++; b.answered++;
        if (Number(a) === q.correct) { correct++; b.correct++; }
    });
    const r1 = n => Math.round(n * 10) / 10;
    return { answered, correct: r1(correct), areas: AREAS.map(a => ({ ...by[a.key], correct: r1(by[a.key].correct) })) };
}

// Seconds used so far, and the row's sitting closed if it went stale.
async function settle(connection, row) {
    const [[{ now }]] = await connection.execute('SELECT NOW() AS now');
    const t = d => new Date(d).getTime();
    let active = row.active_seconds, open = !!row.session_started_at;
    if (open) {
        const seen = row.last_seen_at ? t(row.last_seen_at) : t(row.session_started_at);
        if ((t(now) - seen) / 1000 > STALE_SECONDS) {
            // Nobody checked in for a while: the sitting ended at the last check-in.
            const secs = Math.max(0, Math.round((seen - t(row.session_started_at)) / 1000));
            await closeSession(connection, row, secs, row.last_seen_at);
            active = row.active_seconds + secs; open = false;
            row.active_seconds = active; row.session_started_at = null;
        } else {
            active = row.active_seconds + Math.max(0, Math.round((t(now) - t(row.session_started_at)) / 1000));
        }
    }
    return { now, used: active, open, left: Math.max(0, row.limit_seconds - active) };
}

async function closeSession(connection, row, secs, endedAt) {
    const list = row.sessions_json ? JSON.parse(row.sessions_json) : [];
    const last = list[list.length - 1];
    if (last && !last.end) { last.end = endedAt ? new Date(endedAt).toISOString() : new Date().toISOString(); last.secs = (last.secs || 0) + secs; }
    await connection.execute(
        'UPDATE nocti_practice_attempts SET active_seconds = active_seconds + ?, session_started_at = NULL, sessions_json = ? WHERE id = ?',
        [secs, JSON.stringify(list), row.id]);
    row.sessions_json = JSON.stringify(list);
}

async function openSession(connection, row) {
    const list = row.sessions_json ? JSON.parse(row.sessions_json) : [];
    list.push({ start: new Date().toISOString(), end: null, secs: 0 });
    await connection.execute(
        'UPDATE nocti_practice_attempts SET session_started_at = NOW(), last_seen_at = NOW(), sessions = sessions + 1, sessions_json = ? WHERE id = ?',
        [JSON.stringify(list), row.id]);
}

const current = async (connection, studentId) => {
    const [[row]] = await connection.execute(
        'SELECT * FROM nocti_practice_attempts WHERE student_id = ? ORDER BY id DESC LIMIT 1', [studentId]);
    return row;
};

function summary(row, used) {
    const qs = JSON.parse(row.questions_json);
    const answers = row.answers_json ? JSON.parse(row.answers_json) : {};
    const qtimes = row.qtimes_json ? JSON.parse(row.qtimes_json) : null;
    const g = grade(qs, answers, qtimes);
    const usedSecs = used != null ? used : row.active_seconds;
    return {
        id: row.id,
        total: qs.length,
        answered: g.answered,
        correct: row.submitted_at ? g.correct : null,
        areas: row.submitted_at ? g.areas : null,
        usedSeconds: usedSecs,
        limitSeconds: row.limit_seconds,
        sessions: row.sessions,
        // At this pace, how long all 143 would take
        projectedSeconds: g.answered ? Math.round(usedSecs / g.answered * qs.length) : null,
        endReason: row.end_reason || '',
        startedAt: row.started_at, submittedAt: row.submitted_at
    };
}

async function finish(connection, row, answers, qtimes, reason, used) {
    const qs = JSON.parse(row.questions_json);
    const g = grade(qs, answers, qtimes);
    await connection.execute(
        `UPDATE nocti_practice_attempts SET submitted_at = NOW(), answers_json = ?, qtimes_json = ?, answered = ?, correct = ?, areas_json = ?,
         active_seconds = ?, session_started_at = NULL, end_reason = ? WHERE id = ? AND submitted_at IS NULL`,
        [JSON.stringify(answers), JSON.stringify(qtimes), g.answered, Math.round(g.correct), JSON.stringify(g.areas), Math.min(used, row.limit_seconds), reason, row.id]);
    if (row.session_started_at) {
        const list = row.sessions_json ? JSON.parse(row.sessions_json) : [];
        const last = list[list.length - 1];
        if (last && !last.end) { last.end = new Date().toISOString(); last.secs = Math.max(0, used - row.active_seconds); }
        await connection.execute('UPDATE nocti_practice_attempts SET sessions_json = ? WHERE id = ?', [JSON.stringify(list), row.id]);
    }
}

// GET /nocti-practice/status
router.get('/nocti-practice/status', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    const staff = isStaffSession(req);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            if (!staff && !(await inSection(connection, studentId))) return { state: 'not-enrolled' };
            const row = await current(connection, studentId);
            const base = { preview: staff, testSeconds: Math.round(TEST_SECONDS * ((await accommodations.settingsFor(connection, studentId)).testTimeX || 1)), total: TOTAL };
            if (!row) return { ...base, state: 'open' };
            if (row.submitted_at) return { ...base, state: 'done', result: summary(row) };
            const s = await settle(connection, row);
            return { ...base, state: 'in-progress', progress: summary(row, s.used) };
        });
        res.json(out);
    } catch (err) {
        console.error('[nocti-practice] status error:', err);
        res.status(500).json({ error: 'Could not load the NOCTI practice test.' });
    }
});

// POST /nocti-practice/start { fresh } -- start a new test, or begin the next sitting of the one in progress
router.post('/nocti-practice/start', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    const staff = isStaffSession(req);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            if (!staff && !(await inSection(connection, studentId))) return { status: 403, body: { error: 'The NOCTI practice test is open to Advanced Studies (AS-B2) right now.' } };
            let row = await current(connection, studentId);
            if (!row || row.submitted_at) {
                if (row && !(req.body && req.body.fresh)) return { status: 409, body: { error: 'You already finished this practice test.' } };
                const questions = await buildTest(connection);
                const limit = Math.round(TEST_SECONDS * ((await accommodations.settingsFor(connection, studentId)).testTimeX || 1));
                const [ins] = await connection.execute(
                    `INSERT INTO nocti_practice_attempts (student_id, started_at, questions_json, total, limit_seconds, is_preview)
                     VALUES (?, NOW(), ?, ?, ?, ?)`, [studentId, JSON.stringify(questions), questions.length, limit, staff ? 1 : 0]);
                [[row]] = await connection.execute('SELECT * FROM nocti_practice_attempts WHERE id = ?', [ins.insertId]);
            }
            const s = await settle(connection, row);
            if (s.left <= 0) {
                const answers = row.answers_json ? JSON.parse(row.answers_json) : {};
                await finish(connection, row, answers, cleanTimes(row.qtimes_json ? JSON.parse(row.qtimes_json) : [], row.total), 'time', s.used);
                return { status: 409, body: { error: 'Your 3 hours are used up, so your saved answers were scored.', expired: true } };
            }
            if (!s.open) await openSession(connection, row);
            else await connection.execute('UPDATE nocti_practice_attempts SET last_seen_at = NOW() WHERE id = ?', [row.id]);
            const [[fresh]] = await connection.execute('SELECT * FROM nocti_practice_attempts WHERE id = ?', [row.id]);
            return { status: 200, body: {
                attemptId: fresh.id,
                questions: publicQuestions(JSON.parse(fresh.questions_json)),
                answers: fresh.answers_json ? JSON.parse(fresh.answers_json) : {},
                qtimes: cleanTimes(fresh.qtimes_json ? JSON.parse(fresh.qtimes_json) : [], fresh.total),
                secondsLeft: s.left, sitting: fresh.sessions,
                readAloud: (await accommodations.settingsFor(connection, studentId)).readAloud
            } };
        });
        res.status(out.status).json(out.body);
    } catch (err) {
        console.error('[nocti-practice] start error:', err);
        res.status(500).json({ error: 'Could not start the NOCTI practice test.' });
    }
});

// The attempt in progress, for save/clock/stop/submit
async function openRow(connection, studentId, attemptId) {
    const row = await current(connection, studentId);
    if (!row || row.submitted_at || (attemptId && Number(attemptId) !== row.id)) return null;
    return row;
}

// POST /nocti-practice/save { attemptId, answers, qtimes } -- autosave; also a check-in
router.post('/nocti-practice/save', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        await withConnection(async (connection) => {
            await ensureTable(connection);
            const row = await openRow(connection, studentId, req.body && req.body.attemptId);
            if (!row) return;
            const s = await settle(connection, row);
            if (!s.open || s.left <= -LATE_GRACE_SECONDS) return;
            await connection.execute('UPDATE nocti_practice_attempts SET answers_json = ?, qtimes_json = ?, last_seen_at = NOW() WHERE id = ?',
                [JSON.stringify(cleanAnswers(req.body.answers, row.total, JSON.parse(row.questions_json))), JSON.stringify(cleanTimes(req.body.qtimes, row.total)), row.id]);
        });
        res.json({ success: true });
    } catch (err) {
        console.error('[nocti-practice] save error:', err);
        res.status(500).json({ error: 'Could not save.' });
    }
});

// GET /nocti-practice/clock?attemptId= -- check-in every 15 s; the server's time left
router.get('/nocti-practice/clock', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            const row = await openRow(connection, studentId, req.query.attemptId);
            if (!row) return { secondsLeft: 0 };
            const s = await settle(connection, row);
            // Back from a closed laptop: the time away didn't count, and this sitting picks up again now
            if (!s.open) await connection.execute('UPDATE nocti_practice_attempts SET session_started_at = NOW(), last_seen_at = NOW(), sessions_json = ? WHERE id = ?',
                [JSON.stringify((() => { const l = row.sessions_json ? JSON.parse(row.sessions_json) : []; const last = l[l.length - 1]; if (last) last.end = null; return l; })()), row.id]);
            else await connection.execute('UPDATE nocti_practice_attempts SET last_seen_at = NOW() WHERE id = ?', [row.id]);
            return { secondsLeft: s.left };
        });
        res.json(out);
    } catch (err) {
        console.error('[nocti-practice] clock error:', err);
        res.status(500).json({ error: 'Could not check the clock.' });
    }
});

// POST /nocti-practice/stop { attemptId, answers, qtimes, reason } -- end this sitting; the clock stops
router.post('/nocti-practice/stop', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            const row = await openRow(connection, studentId, req.body && req.body.attemptId);
            if (!row) return { status: 404, body: { error: 'No practice test in progress.' } };
            const s = await settle(connection, row);
            if (s.left > -LATE_GRACE_SECONDS) {
                await connection.execute('UPDATE nocti_practice_attempts SET answers_json = ?, qtimes_json = ? WHERE id = ?',
                    [JSON.stringify(cleanAnswers(req.body.answers, row.total, JSON.parse(row.questions_json))), JSON.stringify(cleanTimes(req.body.qtimes, row.total)), row.id]);
            }
            if (s.open) await closeSession(connection, row, Math.min(s.used, row.limit_seconds) - row.active_seconds, null);
            if (req.body && req.body.reason === 'left-test') await connection.execute('UPDATE nocti_practice_attempts SET end_reason = ? WHERE id = ?', ['left-test', row.id]);
            const [[after]] = await connection.execute('SELECT * FROM nocti_practice_attempts WHERE id = ?', [row.id]);
            return { status: 200, body: { progress: summary(after) } };
        });
        res.status(out.status).json(out.body);
    } catch (err) {
        console.error('[nocti-practice] stop error:', err);
        res.status(500).json({ error: 'Could not stop.' });
    }
});

// POST /nocti-practice/submit { attemptId, answers, qtimes, reason } -- finish and score
router.post('/nocti-practice/submit', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            let row = await current(connection, studentId);
            if (!row) return { status: 404, body: { error: 'No practice test in progress.' } };
            if (!row.submitted_at) {
                const s = await settle(connection, row);
                // Past the time limit, only the last autosave counts.
                const late = s.left < -LATE_GRACE_SECONDS;
                const answers = late ? (row.answers_json ? JSON.parse(row.answers_json) : {}) : cleanAnswers(req.body && req.body.answers, row.total, JSON.parse(row.questions_json));
                const qtimes = cleanTimes(late ? (row.qtimes_json ? JSON.parse(row.qtimes_json) : []) : req.body && req.body.qtimes, row.total);
                const reason = ['student', 'time'].includes(req.body && req.body.reason) ? req.body.reason : 'student';
                await finish(connection, row, answers, qtimes, reason, s.used);
                [[row]] = await connection.execute('SELECT * FROM nocti_practice_attempts WHERE id = ?', [row.id]);
            }
            return { status: 200, body: { result: summary(row) } };
        });
        res.status(out.status).json(out.body);
    } catch (err) {
        console.error('[nocti-practice] submit error:', err);
        res.status(500).json({ error: 'Could not submit.' });
    }
});

// POST /nocti-practice/violation -- the student left the test screen
router.post('/nocti-practice/violation', requireLogin, async (req, res) => {
    const studentId = String(req.session.user.student_id);
    try {
        await withConnection(async (connection) => {
            await ensureTable(connection);
            await connection.execute(
                'UPDATE nocti_practice_attempts SET violations = violations + 1 WHERE student_id = ? AND submitted_at IS NULL ORDER BY id DESC LIMIT 1', [studentId]);
        });
        res.json({ success: true });
    } catch (err) {
        console.error('[nocti-practice] violation error:', err);
        res.status(500).json({ error: 'Could not record.' });
    }
});

// GET /admin/nocti-practice -- every attempt (teacher previews left out)
router.get('/admin/nocti-practice', requireStaff, async (req, res) => {
    try {
        const out = await withConnection(async (connection) => {
            await ensureTable(connection);
            const [rows] = await connection.execute(
                `SELECT a.*, s.first_name, s.last_name, s.section_id FROM nocti_practice_attempts a
                 LEFT JOIN students s ON s.student_id = a.student_id
                 WHERE a.is_preview = 0 ORDER BY s.last_name, s.first_name, a.id`);
            const [prac] = await connection.execute(
                `SELECT student_id, COUNT(*) AS n, MAX(score) AS best, MAX(timestamp) AS lastAt FROM exam_attempts
                 WHERE exam_id = ? AND score IS NOT NULL GROUP BY student_id`, [PRACTICAL_EXAM]);
            const [pracRes] = await connection.execute(
                `SELECT student_id, progress_json FROM exam_progress WHERE exam_id = CONCAT('FinalAttempts_', student_id, '_', ?, '-Score')`, [PRACTICAL_EXAM]);
            const practical = {};
            prac.forEach(p => { practical[p.student_id] = { turnIns: Number(p.n), best: p.best == null ? null : Number(p.best), lastAt: p.lastAt }; });
            pracRes.forEach(p => {
                try {
                    const j = JSON.parse(p.progress_json);
                    if (practical[p.student_id] && j.last) practical[p.student_id].lastJobs = (j.last.jobs || []).map(x => ({ name: x.name, earned: x.earned, max: x.max }));
                } catch (e) { /* skip a bad row */ }
            });
            const list = [];
            for (const r of rows) {
                const s = r.submitted_at ? null : await settle(connection, r);
                list.push({ ...summary(r, s ? s.used : null), studentId: r.student_id, name: `${r.last_name || ''}, ${r.first_name || ''}`.replace(/^, |, $/g, '') || r.student_id,
                    section: r.section_id || '', done: !!r.submitted_at, inSitting: s ? s.open : false, violations: r.violations || 0,
                    areas: r.submitted_at && r.areas_json ? JSON.parse(r.areas_json) : null, sittings: r.sessions_json ? JSON.parse(r.sessions_json) : [],
                    practical: practical[r.student_id] || null });
            }
            return { areas: AREAS, attempts: list };
        });
        res.json(out);
    } catch (err) {
        console.error('[nocti-practice] admin error:', err);
        res.status(500).json({ error: 'Could not load the NOCTI practice results.' });
    }
});

// POST /admin/nocti-practice/delete { id } -- remove an attempt (a false start)
router.post('/admin/nocti-practice/delete', requireStaff, async (req, res) => {
    const id = parseInt(req.body && req.body.id, 10);
    if (!id) return res.status(400).json({ error: 'Missing id.' });
    try {
        await withConnection(async (connection) => {
            await ensureTable(connection);
            await connection.execute('DELETE FROM nocti_practice_attempts WHERE id = ?', [id]);
        });
        res.json({ success: true });
    } catch (err) {
        console.error('[nocti-practice] delete error:', err);
        res.status(500).json({ error: 'Could not delete.' });
    }
});

module.exports = router;
module.exports._test = { buildTest, grade, AREAS, TOTAL };
