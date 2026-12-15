// WD2 semester final, Part 2 (Sierra Sprouts Jobs 1-2, 48 pts), 12/15-12/17/2026.
// Scores every Part 2 turn-in a few seconds after it lands, so students see their
// score right away (teacher 12/15: "scored automatically ... just like the 50 questions").
//   - each turn-in = one exam_attempts row the page posts with score NULL; this fills it in
//   - the gradebook (responses) keeps the best of the first 3 turn-ins, never lowers a score, never touches EX
//   - the result for the page goes in exam_progress FinalAttempts_<sid>_WD2-Final-Practical-Score
// Final-mode leniency (teacher agreed 12/15): nav pages need not exist, #fbf1ee = cream, CSS word tomato = half.
// Runs as systemd unit chs-wd2-practical-scorer (WorkingDirectory = repo root, for .env); exits after 12/18.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const fs = require('fs');
const { withConnection } = require('../db');
const { checkSite } = require('../lib/sierraCheck');

const EXAM = 'WD2-Final-Practical';
const POINTS = 48;
const MAX_TURNINS = 3;
const UPLOADS = path.join(__dirname, '..', '..', 'uploads');
const FOLDER = 'wd2-final-practical';
const STOP_AFTER = new Date('2026-12-19T00:00:00-08:00');
// What students see for each rubric line: where to look, never the answer (the checker's own labels name the answers).
const STUDENT_LABELS = {
    j1_folder: 'Folder set up (folder and file names)', j1_head: 'template.html page setup in the head',
    j1_link: 'Stylesheet linked', j1_header: 'Header: logo, site name, tagline', j1_nav: 'Nav: all 6 links',
    j1_main: 'Main area and footer', j1_valid: 'HTML validator check',
    j2_one: 'One stylesheet, no inline styles', j2_body: 'body', j2_heads: 'Headings',
    j2_bars: 'Header, footer and nav colors', j2_links: 'Nav link states and focus', j2_quote: 'blockquote',
    j2_article: 'article', j2_table: 'table', j2_valid: 'CSS validator check',
};
const resultId = sid => `FinalAttempts_${sid}_${EXAM}-Score`;

// The newest copy of the site the student turned in (Extract All can nest it a level deeper).
function newestSite(base) {
    const found = [];
    (function walk(dir, depth) {
        if (depth > 4) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isFile() && e.name.toLowerCase() === 'template.html') {
                let t = fs.statSync(p).mtimeMs;
                try { t = Math.max(t, fs.statSync(path.join(dir, 'css', 'style.css')).mtimeMs); } catch (_) { /* no css yet */ }
                found.push({ dir, t });
            } else if (e.isDirectory() && !/^(node_modules|\.git|__MACOSX)$/i.test(e.name)) walk(p, depth + 1);
        }
    })(base, 0);
    found.sort((a, b) => b.t - a.t);
    return found.length ? found[0].dir : null;
}

function scoreStudent(sid) {
    const base = path.join(UPLOADS, String(sid), FOLDER);
    const siteDir = newestSite(base);
    const r = checkSite(base, { final: true, siteDir });
    // A blank or starter file passes a validator, so the validator points need real work in that file.
    const item = (j, k) => r.jobs[j].items.find(i => i.key === k);
    const sumOf = (j, keys) => keys.reduce((n, k) => n + ((item(j, k) || {}).earned || 0), 0);
    const zero = (j, k, why) => { const i = item(j, k); if (i && i.earned) { i.earned = 0; i.parts = [{ label: why, ok: false }]; } };
    if (sumOf(0, ['j1_header', 'j1_nav', 'j1_main']) === 0) zero(0, 'j1_valid', 'no header, nav or main yet, so nothing to validate');
    if (sumOf(1, ['j2_body', 'j2_heads', 'j2_bars', 'j2_links', 'j2_quote', 'j2_article', 'j2_table']) === 0) zero(1, 'j2_valid', 'no styles yet, so nothing to validate');
    r.jobs.forEach(j => { j.earned = j.items.reduce((n, i) => n + i.earned, 0); });
    const jobs = r.jobs.slice(0, 2).map(j => ({
        name: j.name, max: j.max, earned: j.earned,
        items: j.items.map(i => ({ label: STUDENT_LABELS[i.key] || i.label, pts: i.pts, earned: i.earned })),
    }));
    // Teacher detail (what was missed) goes to the service log only: journalctl -u chs-wd2-practical-scorer
    const missed = r.jobs.slice(0, 2).flatMap(j => j.items.filter(i => i.earned < i.pts)
        .map(i => `${i.key} ${i.earned}/${i.pts}: ${i.parts.filter(p => !p.ok).map(p => (p.partial ? '1/2 ' : '') + p.label).join(' | ')}`));
    const score = Math.min(POINTS, jobs.reduce((n, j) => n + j.earned, 0));
    return { score, jobs, folder: r.folder, missed };
}

async function tick() {
    await withConnection(async (c) => {
        const [todo] = await c.execute(
            'SELECT id, student_id, attempt_number FROM exam_attempts WHERE exam_id = ? AND score IS NULL ORDER BY id', [EXAM]);
        for (const a of todo) {
            const sid = String(a.student_id);
            let res;
            try { res = scoreStudent(sid); } catch (e) { console.error(`[wd2-scorer] ${sid} check failed`, e); continue; }
            await c.execute('UPDATE exam_attempts SET score = ?, total_points = ? WHERE id = ?', [res.score, POINTS, a.id]);
            const [[agg]] = await c.execute(
                'SELECT COUNT(*) AS n, MAX(CASE WHEN attempt_number <= ? THEN score END) AS best FROM exam_attempts WHERE student_id = ? AND exam_id = ?',
                [MAX_TURNINS, sid, EXAM]);
            const best = agg.best == null ? null : Number(agg.best);
            if (best != null) {
                const [ex] = await c.execute('SELECT score FROM responses WHERE student_id = ? AND exam_id = ?', [sid, EXAM]);
                if (!ex.length) {
                    await c.execute('INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0)', [sid, EXAM, best, POINTS]);
                } else {
                    const cur = ex[0].score;
                    const curNum = (cur == null || cur === '') ? null : Number(cur);
                    if (cur !== 'EX' && (curNum == null || Number.isNaN(curNum) || curNum < best)) {
                        await c.execute('UPDATE responses SET score = ?, total_points = ?, timestamp = NOW(), entered_in_ic = 0 WHERE student_id = ? AND exam_id = ?', [best, POINTS, sid, EXAM]);
                    }
                }
            }
            const payload = { turnIns: Number(agg.n), maxTurnIns: MAX_TURNINS, best, points: POINTS,
                last: { attempt: a.attempt_number, score: res.score, scoredAt: new Date().toISOString(), jobs: res.jobs } };
            await c.execute(
                'INSERT INTO exam_progress (student_id, exam_id, progress_json, updated_at) VALUES (?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE progress_json = VALUES(progress_json), updated_at = NOW()',
                [sid, resultId(sid), JSON.stringify(payload)]);
            console.log(`[wd2-scorer] ${sid} turn-in ${a.attempt_number}: ${res.score}/${POINTS} (best ${best}) from ${res.folder}${res.missed.length ? '\n    ' + res.missed.join('\n    ') : ''}`);
        }
    });
}

if (require.main === module) {
    const once = process.argv.includes('--once');
    (async function loop() {
        if (new Date() > STOP_AFTER) { console.log('[wd2-scorer] final is over, exiting'); process.exit(0); }
        try { await tick(); } catch (e) { console.error('[wd2-scorer] tick failed', e); }
        if (once) process.exit(0);
        setTimeout(loop, 3000);
    })();
}
module.exports = { scoreStudent, newestSite };
