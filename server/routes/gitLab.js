// server/routes/gitLab.js
// Git Terminal practice page (year2/git-terminal.html, js/git-terminal.js): a pretend
// Git Bash and a pretend GitHub that run in the browser, because student Chromebooks
// can't run Git Bash and the district blocks github.com (teacher, 2026-11-30). This
// route only stores each student's practice state so work started in class can be
// finished at home, and lets a student "git clone" a classmate's practice repo for
// the Chapter 11 peer review. Nothing here touches the gradebook: milestones are
// still turned in as screenshots in the Guided Notebook dropboxes.
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireSelfOrStaff, requireLogin, isStaffSession } = require('../helpers');

const MAX_BYTES = 480 * 1024;
// Practice GitHub usernames: lowercase letters, numbers, dashes (like real GitHub, lowercased)
const USER_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

let ready = false;
async function ensureTable(c) {
    if (ready) return;
    await c.execute(`CREATE TABLE IF NOT EXISTS git_lab (
        student_id  VARCHAR(50)  NOT NULL PRIMARY KEY,
        gh_user     VARCHAR(40)  NULL,
        state       MEDIUMTEXT   NOT NULL,
        updated_at  DATETIME     NOT NULL,
        UNIQUE KEY uniq_gh_user (gh_user)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    ready = true;
}

router.get('/git-lab/state', requireSelfOrStaff(), async (req, res) => {
    try {
        const row = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute('SELECT gh_user, state, updated_at FROM git_lab WHERE student_id = ?', [String(req.query.student_id)]);
            return r[0];
        });
        if (!row) return res.json({ state: null });
        let state = null;
        try { state = JSON.parse(row.state); } catch (e) { state = null; }
        res.json({ state, gh_user: row.gh_user, updated_at: row.updated_at });
    } catch (err) { console.error('[git-lab] load', err); res.status(500).json({ error: 'Could not load your terminal.' }); }
});

router.post('/git-lab/state', requireSelfOrStaff(), async (req, res) => {
    const sid = String(req.body.student_id || '');
    const state = req.body.state;
    if (!sid || !state || typeof state !== 'object') return res.status(400).json({ error: 'Nothing to save.' });
    const json = JSON.stringify(state);
    if (Buffer.byteLength(json) > MAX_BYTES) return res.status(413).json({ error: 'Your practice files are too big to save. Delete some uploaded files (rm) and try again.' });
    const gh = state.gh && typeof state.gh.user === 'string' && USER_RE.test(state.gh.user) ? state.gh.user : null;
    try {
        await withConnection(async (c) => {
            await ensureTable(c);
            await c.execute(
                `INSERT INTO git_lab (student_id, gh_user, state, updated_at) VALUES (?, ?, ?, NOW())
                 ON DUPLICATE KEY UPDATE gh_user = VALUES(gh_user), state = VALUES(state), updated_at = NOW()`,
                [sid, gh, json]);
        });
        res.json({ success: true });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That practice username belongs to someone else. Pick another one.' });
        console.error('[git-lab] save', err); res.status(500).json({ error: 'Could not save.' });
    }
});

// Claim a practice GitHub username before using it (so two students can't share one)
router.post('/git-lab/username', requireSelfOrStaff(), async (req, res) => {
    const sid = String(req.body.student_id || '');
    const name = String(req.body.gh_user || '').trim().toLowerCase();
    if (!USER_RE.test(name)) return res.status(400).json({ error: 'Use lowercase letters, numbers, and dashes only (like jordan-reyes-chs).' });
    try {
        const out = await withConnection(async (c) => {
            await ensureTable(c);
            const [taken] = await c.execute('SELECT student_id FROM git_lab WHERE gh_user = ? AND student_id <> ?', [name, sid]);
            if (taken.length) return { taken: true };
            await c.execute(
                `INSERT INTO git_lab (student_id, gh_user, state, updated_at) VALUES (?, ?, '{}', NOW())
                 ON DUPLICATE KEY UPDATE gh_user = VALUES(gh_user), updated_at = NOW()`, [sid, name]);
            return { taken: false };
        });
        if (out.taken) return res.status(409).json({ error: 'That username belongs to someone else. Pick another one.' });
        res.json({ success: true, gh_user: name });
    } catch (err) { console.error('[git-lab] username', err); res.status(500).json({ error: 'Could not save your username.' }); }
});

// "git clone https://github.com/<owner>/<repo>.git" for a classmate's practice repo.
// Only what that student pushed (their practice GitHub), never their working files.
// A private repo answers "not found" to anyone but its owner and staff, like GitHub.
router.get('/git-lab/clone', requireLogin, async (req, res) => {
    const owner = String(req.query.owner || '').toLowerCase();
    const repo = String(req.query.repo || '');
    if (!USER_RE.test(owner) || !REPO_RE.test(repo)) return res.status(404).json({ error: 'Repository not found.' });
    try {
        const row = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute('SELECT student_id, state FROM git_lab WHERE gh_user = ?', [owner]);
            return r[0];
        });
        if (!row) return res.status(404).json({ error: 'Repository not found.' });
        let st = null;
        try { st = JSON.parse(row.state); } catch (e) { st = null; }
        const r = st && st.gh && st.gh.repos && st.gh.repos[repo];
        const me = req.session.user && String(req.session.user.student_id || '');
        if (!r || (r.private && me !== String(row.student_id) && !isStaffSession(req))) return res.status(404).json({ error: 'Repository not found.' });
        res.json({ repo: r });
    } catch (err) { console.error('[git-lab] clone', err); res.status(500).json({ error: 'Could not reach the practice GitHub.' }); }
});

// Teacher: everyone's practice username and last save (open a student's terminal read-only
// with year2/git-terminal.html?student=ID).
router.get('/admin/git-lab', async (req, res) => {
    try {
        const rows = await withConnection(async (c) => {
            await ensureTable(c);
            const [r] = await c.execute(
                `SELECT g.student_id, g.gh_user, g.updated_at, s.first_name, s.last_name, s.section_id
                 FROM git_lab g LEFT JOIN students s ON s.student_id = g.student_id ORDER BY s.section_id, s.last_name`);
            return r;
        });
        res.json({ rows });
    } catch (err) { console.error('[git-lab] admin', err); res.status(500).json({ error: 'Could not load.' }); }
});

module.exports = router;
