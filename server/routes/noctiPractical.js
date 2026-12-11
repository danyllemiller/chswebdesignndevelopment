// server/routes/noctiPractical.js
// NOCTI Practice Run auto-check (the hands-on half of the NOCTI practice; the
// written half is noctiPractice.js). Students turn in their whole sierra-sprouts
// folder in the Advanced HTML Guided Notebook, Day 8 (turn-in block with
// "autoCheck": "sierra-sprouts"). The notebook uploads the files to
// uploads/<student>/ as usual, then calls /student/nocti-practical/check, which
// scores the 31 rubric items (server/lib/sierraCheck.js) and posts the total to
// the gradebook as ch20_practice_run (100 pts). Students only see their score
// for each job; the teacher sees every item on admin/tools/nocti-practical.html
// and can change any item's points. A teacher change sticks: if the student
// turns in again, the check runs again but the changed items keep the
// teacher's points.
const path = require('path');
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireSelfOrStaff, requireStaff } = require('../helpers');
const { checkSite, findSiteFolder, applyOverrides, JOBS, ITEM_PTS } = require('../lib/sierraCheck');

const EXAM_ID = 'ch20_practice_run';
const SECTIONS = ['B2', 'WD2-A3', 'AS-B2', 'DEMO-B2'];
const UPLOADS_ROOT = path.join(__dirname, '..', '..', 'uploads');
const SID_RE = /^[A-Za-z0-9_-]{1,50}$/;

let ready = false;
async function ensureTable(c) {
    if (ready) return;
    await c.execute(`CREATE TABLE IF NOT EXISTS nocti_practical (
        student_id      VARCHAR(50)   NOT NULL PRIMARY KEY,
        result_json     MEDIUMTEXT    NOT NULL,
        auto_score      DECIMAL(5,1)  NOT NULL,
        overrides_json  TEXT          NULL,
        final_score     DECIMAL(5,1)  NOT NULL,
        teacher_note    TEXT          NULL,
        checked_at      DATETIME      NOT NULL,
        reviewed_at     DATETIME      NULL,
        reviewed_by     VARCHAR(100)  NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    ready = true;
}
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const staffName = req => (req.session && req.session.user && (req.session.user.username || req.session.user.name)) || 'teacher';

// Run the check on a student's uploads and save it (keeps the teacher's changes).
async function runCheck(c, sid, { countAsTurnIn }) {
    const result = checkSite(path.join(UPLOADS_ROOT, sid));
    // No Sierra Sprouts folder (single files, or the wrong folder): nothing is saved or graded.
    if (!result.folder) return { result, overrides: {}, final: null, noFolder: true };
    const [rows] = await c.execute('SELECT overrides_json FROM nocti_practical WHERE student_id = ?', [sid]);
    const overrides = rows.length ? parse(rows[0].overrides_json, {}) : {};
    const final = applyOverrides(result, overrides).total;
    await c.execute(
        `INSERT INTO nocti_practical (student_id, result_json, auto_score, overrides_json, final_score, checked_at)
         VALUES (?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE result_json = VALUES(result_json), auto_score = VALUES(auto_score), final_score = VALUES(final_score), checked_at = NOW()`,
        [sid, JSON.stringify(result), result.total, JSON.stringify(overrides), final]);
    await postGrade(c, sid, final, countAsTurnIn);
    return { result, overrides, final };
}
// Turn-ins stamp the time (that's what Late is judged by); a teacher re-check or
// points change only updates the score, so it never makes the work look late.
async function postGrade(c, sid, score, stampTime) {
    if (stampTime) {
        await c.execute(
            `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp) VALUES (?, ?, ?, 100, NOW())
             ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = 100, timestamp = NOW()`, [sid, EXAM_ID, score]);
    } else {
        const [r] = await c.execute('UPDATE responses SET score = ?, total_points = 100 WHERE student_id = ? AND exam_id = ?', [score, sid, EXAM_ID]);
        if (!r.affectedRows) await c.execute('INSERT INTO responses (student_id, exam_id, score, total_points, timestamp) VALUES (?, ?, ?, 100, NOW())', [sid, EXAM_ID, score]);
    }
}
const jobSummary = (result, overrides) => {
    const f = applyOverrides(result, overrides);
    return f.jobs.map(j => ({ name: j.name, earned: j.final, max: j.max }));
};
const hasFolder = sid => !!findSiteFolder(path.join(UPLOADS_ROOT, sid));

// ---- student: right after the notebook turn-in
router.post('/student/nocti-practical/check', requireSelfOrStaff(), async (req, res) => {
    const sid = String(req.body.student_id || '');
    if (!SID_RE.test(sid)) return res.status(400).json({ error: 'Unknown student.' });
    try {
        const out = await withConnection(async (c) => { await ensureTable(c); return runCheck(c, sid, { countAsTurnIn: true }); });
        if (!out.result.folder) return res.json({ found: false, error: 'Your files uploaded, but no sierra-sprouts folder with your pages was found. Turn in the whole folder (choose "Whole folder"), not single files.' });
        res.json({ found: true, total: out.final, jobs: jobSummary(out.result, out.overrides) });
    } catch (err) { console.error('[nocti-practical] check', err); res.status(500).json({ error: 'Your files uploaded, but the auto-check did not run. Tell Ms. Miller.' }); }
});

// ---- teacher
router.get('/admin/nocti-practical', requireStaff, async (req, res) => {
    try {
        const out = await withConnection(async (c) => {
            await ensureTable(c);
            const [students] = await c.query(
                `SELECT student_id, first_name, last_name, section_id FROM students WHERE section_id IN (?) ORDER BY FIELD(section_id, ?), last_name, first_name`, [SECTIONS, SECTIONS]);
            const [rows] = await c.query('SELECT student_id, result_json, auto_score, overrides_json, final_score, checked_at, reviewed_at, reviewed_by FROM nocti_practical');
            const byId = new Map(rows.map(r => [String(r.student_id), r]));
            const ids = new Set(students.map(s => String(s.student_id)));
            const extra = rows.filter(r => !ids.has(String(r.student_id))).map(r => ({ student_id: r.student_id, first_name: '', last_name: String(r.student_id), section_id: '' }));
            return [...students, ...extra].map(s => {
                const r = byId.get(String(s.student_id));
                const result = r ? parse(r.result_json, null) : null;
                const overrides = r ? parse(r.overrides_json, {}) : {};
                return {
                    student_id: s.student_id, name: [s.first_name, s.last_name].filter(Boolean).join(' '), section: s.section_id,
                    uploaded: hasFolder(String(s.student_id)),
                    checked: !!r, auto: r ? Number(r.auto_score) : null, final: r ? Number(r.final_score) : null,
                    jobs: result ? jobSummary(result, overrides) : null, folder: result ? result.folder : null,
                    review: result ? result.reviewCount : 0, changed: Object.keys(overrides).length,
                    checked_at: r ? r.checked_at : null, reviewed_at: r ? r.reviewed_at : null
                };
            });
        });
        res.json({ students: out, jobs: JOBS.map(j => ({ name: j.name, max: j.items.reduce((n, i) => n + i[2], 0) })) });
    } catch (err) { console.error('[nocti-practical] list', err); res.status(500).json({ error: 'Could not load the results.' }); }
});

router.get('/admin/nocti-practical/student', requireStaff, async (req, res) => {
    const sid = String(req.query.student_id || '');
    if (!SID_RE.test(sid)) return res.status(400).json({ error: 'Unknown student.' });
    try {
        const out = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute('SELECT * FROM nocti_practical WHERE student_id = ?', [sid]);
            const [s] = await c.execute('SELECT first_name, last_name, section_id FROM students WHERE student_id = ?', [sid]);
            return { row: r[0], st: s[0] };
        });
        if (!out.row) return res.status(404).json({ error: 'Not checked yet.' });
        const result = parse(out.row.result_json, {});
        const overrides = parse(out.row.overrides_json, {});
        const applied = applyOverrides(result, overrides);
        res.json({
            student_id: sid, name: out.st ? `${out.st.first_name} ${out.st.last_name}` : sid, section: out.st ? out.st.section_id : '',
            folder: result.folder, files: result.files || [], validation: result.validation || {},
            jobs: applied.jobs, total: applied.total, auto: Number(out.row.auto_score),
            note: out.row.teacher_note || '', checked_at: out.row.checked_at, reviewed_at: out.row.reviewed_at, reviewed_by: out.row.reviewed_by
        });
    } catch (err) { console.error('[nocti-practical] student', err); res.status(500).json({ error: 'Could not load this student.' }); }
});

router.post('/admin/nocti-practical/run', requireStaff, async (req, res) => {
    const ids = (Array.isArray(req.body.student_ids) ? req.body.student_ids : [req.body.student_id]).map(String).filter(x => SID_RE.test(x));
    if (!ids.length) return res.status(400).json({ error: 'No students.' });
    try {
        const done = await withConnection(async (c) => {
            await ensureTable(c);
            const out = [];
            for (const sid of ids.slice(0, 60)) {
                if (!hasFolder(sid)) { out.push({ student_id: sid, skipped: true }); continue; }
                const [had] = await c.execute('SELECT 1 FROM responses WHERE student_id = ? AND exam_id = ?', [sid, EXAM_ID]);
                const r = await runCheck(c, sid, { countAsTurnIn: !had.length });
                out.push(r.noFolder ? { student_id: sid, skipped: true } : { student_id: sid, total: r.final });
            }
            return out;
        });
        res.json({ success: true, results: done });
    } catch (err) { console.error('[nocti-practical] run', err); res.status(500).json({ error: 'Could not run the check.' }); }
});

router.post('/admin/nocti-practical/save', requireStaff, async (req, res) => {
    const sid = String(req.body.student_id || '');
    if (!SID_RE.test(sid)) return res.status(400).json({ error: 'Unknown student.' });
    const raw = req.body.overrides && typeof req.body.overrides === 'object' ? req.body.overrides : {};
    const overrides = {};
    for (const [k, v] of Object.entries(raw)) {
        if (!(k in ITEM_PTS) || v === null || v === '') continue;
        const n = Number(v);
        if (!Number.isFinite(n)) continue;
        overrides[k] = Math.max(0, Math.min(ITEM_PTS[k], Math.round(n * 2) / 2));
    }
    const note = typeof req.body.note === 'string' ? req.body.note.slice(0, 2000) : null;
    try {
        const out = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute('SELECT result_json FROM nocti_practical WHERE student_id = ?', [sid]);
            if (!r.length) return null;
            const result = parse(r[0].result_json, {});
            // An item set back to the auto points isn't a change.
            for (const j of result.jobs || []) for (const i of j.items) if (overrides[i.key] === i.earned) delete overrides[i.key];
            const final = applyOverrides(result, overrides).total;
            await c.execute('UPDATE nocti_practical SET overrides_json = ?, final_score = ?, teacher_note = ?, reviewed_at = NOW(), reviewed_by = ? WHERE student_id = ?',
                [JSON.stringify(overrides), final, note, staffName(req), sid]);
            await postGrade(c, sid, final, false);
            return { final, changed: Object.keys(overrides).length };
        });
        if (!out) return res.status(404).json({ error: 'Run the check first.' });
        res.json({ success: true, ...out });
    } catch (err) { console.error('[nocti-practical] save', err); res.status(500).json({ error: 'Could not save.' }); }
});

module.exports = router;
