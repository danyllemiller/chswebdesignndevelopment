// server/routes/fixCode.js
// Fix-the-Code page (year2/fix-the-code.html?lab=ID, js/fix-the-code.js): Web 2's
// Chapters 12-16 milestones are fix-the-code assignments this year (teacher,
// 2026-11-30), done in the browser so they work on Chromebooks. This stores each
// student's edited file and how many checks pass, so work started in class can be
// finished at home and the teacher can see progress. Turn-in is still the
// screenshot in the Guided Notebook dropbox; nothing here writes grades.
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireSelfOrStaff } = require('../helpers');

const MAX_BYTES = 200 * 1024;
const LAB_RE = /^[a-z0-9-]{3,60}$/;

let ready = false;
async function ensureTable(c) {
    if (ready) return;
    await c.execute(`CREATE TABLE IF NOT EXISTS fix_code (
        student_id  VARCHAR(50)  NOT NULL,
        lab_id      VARCHAR(60)  NOT NULL,
        code        MEDIUMTEXT   NOT NULL,
        passed      INT          NOT NULL DEFAULT 0,
        total       INT          NOT NULL DEFAULT 0,
        updated_at  DATETIME     NOT NULL,
        PRIMARY KEY (student_id, lab_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    ready = true;
}

router.get('/fix-code/state', requireSelfOrStaff(), async (req, res) => {
    const lab = String(req.query.lab || '');
    if (!LAB_RE.test(lab)) return res.status(400).json({ error: 'Unknown assignment.' });
    try {
        const row = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute('SELECT code, passed, total, updated_at FROM fix_code WHERE student_id = ? AND lab_id = ?', [String(req.query.student_id), lab]);
            return r[0];
        });
        res.json(row ? { code: row.code, passed: row.passed, total: row.total, updated_at: row.updated_at } : { code: null });
    } catch (err) { console.error('[fix-code] load', err); res.status(500).json({ error: 'Could not load your file.' }); }
});

router.post('/fix-code/state', requireSelfOrStaff(), async (req, res) => {
    const sid = String(req.body.student_id || ''), lab = String(req.body.lab || '');
    const code = typeof req.body.code === 'string' ? req.body.code : null;
    if (!sid || !LAB_RE.test(lab) || code === null) return res.status(400).json({ error: 'Nothing to save.' });
    if (Buffer.byteLength(code) > MAX_BYTES) return res.status(413).json({ error: 'That file is too big to save.' });
    const passed = Math.max(0, Math.min(99, parseInt(req.body.passed, 10) || 0));
    const total = Math.max(0, Math.min(99, parseInt(req.body.total, 10) || 0));
    try {
        await withConnection(async (c) => {
            await ensureTable(c);
            await c.execute(
                `INSERT INTO fix_code (student_id, lab_id, code, passed, total, updated_at) VALUES (?, ?, ?, ?, ?, NOW())
                 ON DUPLICATE KEY UPDATE code = VALUES(code), passed = VALUES(passed), total = VALUES(total), updated_at = NOW()`,
                [sid, lab, code, passed, total]);
        });
        res.json({ success: true });
    } catch (err) { console.error('[fix-code] save', err); res.status(500).json({ error: 'Could not save.' }); }
});

// Teacher: everyone's progress on one assignment (open a student's file read-only
// with year2/fix-the-code.html?lab=ID&student=STUDENT_ID).
router.get('/admin/fix-code', async (req, res) => {
    const lab = String(req.query.lab || '');
    if (!LAB_RE.test(lab)) return res.status(400).json({ error: 'Unknown assignment.' });
    try {
        const rows = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute(
                `SELECT f.student_id, f.passed, f.total, f.updated_at, s.first_name, s.last_name, s.section_id
                 FROM fix_code f LEFT JOIN students s ON s.student_id = f.student_id WHERE f.lab_id = ? ORDER BY s.section_id, s.last_name`, [lab]);
            return r;
        });
        res.json({ rows });
    } catch (err) { console.error('[fix-code] admin', err); res.status(500).json({ error: 'Could not load.' }); }
});

module.exports = router;
