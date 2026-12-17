// WD2 semester final, Part 2 (Sierra Sprouts Jobs 1-2, 48 pts), 12/15-12/17/2026.
// Scores every Part 2 turn-in a few seconds after it lands, so students see their
// score right away (teacher 12/15: "scored automatically ... just like the 50 questions").
//   - each turn-in = one exam_attempts row the page posts with score NULL; this fills it in
//   - the gradebook (responses) keeps the best of the first 3 turn-ins, never lowers a score, never touches EX
//   - the result for the page goes in exam_progress FinalAttempts_<sid>_WD2-Final-Practical-Score
// Final-mode leniency (teacher agreed 12/15): nav pages need not exist, #fbf1ee = cream, CSS word tomato = half.
// Runs as systemd unit chs-wd2-practical-scorer (WorkingDirectory = repo root, for .env). The WD2 final part stops after 12/18.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const fs = require('fs');
const { withConnection } = require('../db');
const { checkSite } = require('../lib/sierraCheck');
const spoke = require('../lib/spokeCheck');

// Also scores Part 2 of the NOCTI practice test (student/nocti-practice.html, teacher 12/15): all 5 Sierra Sprouts
// jobs, 100 pts, strict practice mode; practice only, so no gradebook score and no turn-in limit.
const KINDS = {
    'WD2-Final-Practical': { folder: 'wd2-final-practical', points: 48, jobs: 2, final: true, maxTurnIns: 3, gradebook: true,
        until: new Date('2026-12-19T00:00:00-08:00') },
    'NOCTI-Practice-Practical': { folder: 'nocti-practice-practical', points: 100, jobs: 5, final: false, maxTurnIns: 0, gradebook: false },
    // WD1 Semester 2 final, Part 2 (exams/wd1-s2-final-exam.html, finals 6/1 + 6/3/2027): Spoke & Sprocket Jobs 1-2, 48 pts.
    'WD1-S2-Final-Practical': { folder: 'wd1-s2-final-practical', points: 48, jobs: 2, final: true, maxTurnIns: 3, gradebook: true,
        until: new Date('2027-06-12T00:00:00-07:00'), check: spoke.checkSite, labels: spoke.STUDENT_LABELS, mainFile: 'index.html', hint: /spoke|sprocket/i,
        needs: [[0, 'j1_valid', ['j1_header', 'j1_nav', 'j1_main']], [1, 'j2_valid', ['j2_body', 'j2_heads', 'j2_bars', 'j2_links', 'j2_img', 'j2_figure']]] },
};
const UPLOADS = process.env.PRACTICAL_UPLOADS || path.join(__dirname, '..', '..', 'uploads');
// What students see for each rubric line: where to look, never the answer (the checker's own labels name the answers).
const STUDENT_LABELS = {
    j3_title: 'index.html made from the template, with its title', j3_text: 'Home text from the client',
    j3_img: 'Home page image', j3_link: 'Newsletter link', j3_valid: 'index.html validator check',
    j4_about: 'about.html', j4_plots: 'plots.html', j4_events: 'events.html', j4_volunteer: 'volunteer.html',
    j4_same: 'Same template on every page, each with its own title',
    j5_form: 'Form sends to the client\'s address', j5_labels: 'Labels and names', j5_required: 'Required boxes and the email box',
    j5_zip: 'ZIP code box', j5_fieldset: 'Interest checkboxes and the Subscribe button',
    j1_folder: 'Folder set up (folder and file names)', j1_head: 'template.html page setup in the head',
    j1_link: 'Stylesheet linked', j1_header: 'Header: logo, site name, tagline', j1_nav: 'Nav: all 6 links',
    j1_main: 'Main area and footer', j1_valid: 'HTML validator check',
    j2_one: 'One stylesheet, no inline styles', j2_body: 'body', j2_heads: 'Headings',
    j2_bars: 'Header, footer and nav colors', j2_links: 'Nav link states and focus', j2_quote: 'blockquote',
    j2_article: 'article', j2_table: 'table', j2_valid: 'CSS validator check',
};
const resultId = (sid, exam) => `FinalAttempts_${sid}_${exam}-Score`;

// The newest copy of the site the student turned in (Extract All can nest it a level deeper).
// mainFile: the page that marks a copy (template.html for Sierra Sprouts, index.html for Spoke & Sprocket).
function newestSite(base, mainFile = 'template.html', hint = /sierra/i) {
    const found = [];
    (function walk(dir, depth) {
        if (depth > 4) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isFile() && e.name.toLowerCase() === mainFile) {
                let t = fs.statSync(p).mtimeMs;
                for (const f of cssIn(dir)) { try { t = Math.max(t, fs.statSync(f).mtimeMs); } catch (_) { /* gone */ } }
                found.push({ dir, t });
            } else if (e.isDirectory() && !/^(node_modules|\.git|__MACOSX)$/i.test(e.name)) walk(p, depth + 1);
        }
    })(base, 0);
    found.sort((a, b) => b.t - a.t);
    if (found.length) return found[0].dir;
    // No template.html turned in (12/17: a student turned in only style.css): score the folder that holds
    // their .html/.css files anyway, so the CSS still earns its Job 2 points.
    const loose = [];
    (function walk(dir, depth) {
        if (depth > 4) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        const work = entries.filter(e => e.isFile() && /\.(html?|css)$/i.test(e.name)).length + cssIn(dir).length;
        if (work) loose.push({ dir, work, sierra: hint.test(path.basename(dir)) ? 1 : 0 });
        for (const e of entries) if (e.isDirectory() && !/^(node_modules|\.git|__MACOSX|css|images)$/i.test(e.name)) walk(path.join(dir, e.name), depth + 1);
    })(base, 0);
    loose.sort((a, b) => b.sierra - a.sierra || b.work - a.work);
    return loose.length ? loose[0].dir : null;
}
function cssIn(dir) { // the .css files in dir/css
    try { return fs.readdirSync(path.join(dir, 'css')).filter(n => /\.css$/i.test(n)).map(n => path.join(dir, 'css', n)); } catch (_) { return []; }
}

function scoreStudent(sid, exam = 'WD2-Final-Practical') {
    const K = KINDS[exam];
    const base = path.join(UPLOADS, String(sid), K.folder);
    const siteDir = newestSite(base, K.mainFile, K.hint);
    const r = (K.check || checkSite)(base, { final: K.final, siteDir });
    r.jobs = r.jobs.slice(0, K.jobs);
    // A blank or starter file passes a validator, so the validator points need real work in that file.
    const item = (j, k) => r.jobs[j].items.find(i => i.key === k);
    const sumOf = (j, keys) => keys.reduce((n, k) => n + ((item(j, k) || {}).earned || 0), 0);
    const zero = (j, k, why) => { const i = item(j, k); if (i && i.earned) { i.earned = 0; i.parts = [{ label: why, ok: false }]; } };
    const needs = K.needs || [[0, 'j1_valid', ['j1_header', 'j1_nav', 'j1_main']], [1, 'j2_valid', ['j2_body', 'j2_heads', 'j2_bars', 'j2_links', 'j2_quote', 'j2_article', 'j2_table']]];
    for (const [j, k, keys] of needs) if (r.jobs[j] && sumOf(j, keys) === 0) zero(j, k, j ? 'no styles yet, so nothing to validate' : 'no header, nav or main yet, so nothing to validate');
    r.jobs.forEach(j => { j.earned = j.items.reduce((n, i) => n + i.earned, 0); });
    const jobs = r.jobs.map(j => ({
        name: j.name, max: j.max, earned: j.earned,
        items: j.items.map(i => ({ label: (K.labels || STUDENT_LABELS)[i.key] || i.label, pts: i.pts, earned: i.earned })),
    }));
    // Teacher detail (what was missed) goes to the service log only: journalctl -u chs-wd2-practical-scorer
    const missed = r.jobs.flatMap(j => j.items.filter(i => i.earned < i.pts)
        .map(i => `${i.key} ${i.earned}/${i.pts}: ${i.parts.filter(p => !p.ok).map(p => (p.partial ? '1/2 ' : '') + p.label).join(' | ')}`));
    const score = Math.min(K.points, jobs.reduce((n, j) => n + j.earned, 0));
    return { score, jobs, folder: r.folder, missed };
}

async function tick() {
    const now = new Date();
    const exams = Object.keys(KINDS).filter(e => !KINDS[e].until || now < KINDS[e].until);
    if (!exams.length) return;
    await withConnection(async (c) => {
        const [todo] = await c.execute(
            `SELECT id, student_id, exam_id, attempt_number FROM exam_attempts WHERE exam_id IN (${exams.map(() => '?').join(',')}) AND score IS NULL ORDER BY id`, exams);
        for (const a of todo) {
            const sid = String(a.student_id);
            const exam = a.exam_id;
            const K = KINDS[exam];
            let res;
            try { res = scoreStudent(sid, exam); } catch (e) { console.error(`[practical-scorer] ${exam} ${sid} check failed`, e); continue; }
            await c.execute('UPDATE exam_attempts SET score = ?, total_points = ? WHERE id = ?', [res.score, K.points, a.id]);
            const cap = K.maxTurnIns || 1000000;
            const [[agg]] = await c.execute(
                'SELECT COUNT(*) AS n, MAX(CASE WHEN attempt_number <= ? THEN score END) AS best FROM exam_attempts WHERE student_id = ? AND exam_id = ?',
                [cap, sid, exam]);
            const best = agg.best == null ? null : Number(agg.best);
            if (K.gradebook && best != null) {
                const [ex] = await c.execute('SELECT score FROM responses WHERE student_id = ? AND exam_id = ?', [sid, exam]);
                if (!ex.length) {
                    await c.execute('INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0)', [sid, exam, best, K.points]);
                } else {
                    const cur = ex[0].score;
                    const curNum = (cur == null || cur === '') ? null : Number(cur);
                    if (cur !== 'EX' && (curNum == null || Number.isNaN(curNum) || curNum < best)) {
                        await c.execute('UPDATE responses SET score = ?, total_points = ?, timestamp = NOW(), entered_in_ic = 0 WHERE student_id = ? AND exam_id = ?', [best, K.points, sid, exam]);
                    }
                }
            } else if (!K.gradebook) {
                // Practice only: the page's turn-in leaves a pending gradebook row; it never belongs in the gradebook.
                await c.execute('DELETE FROM responses WHERE student_id = ? AND exam_id = ?', [sid, exam]);
            }
            const payload = { turnIns: Number(agg.n), maxTurnIns: K.maxTurnIns, best, points: K.points,
                last: { attempt: a.attempt_number, score: res.score, scoredAt: new Date().toISOString(), jobs: res.jobs } };
            await c.execute(
                'INSERT INTO exam_progress (student_id, exam_id, progress_json, updated_at) VALUES (?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE progress_json = VALUES(progress_json), updated_at = NOW()',
                [sid, resultId(sid, exam), JSON.stringify(payload)]);
            console.log(`[practical-scorer] ${exam} ${sid} turn-in ${a.attempt_number}: ${res.score}/${K.points} (best ${best}) from ${res.folder}${res.missed.length ? '\n    ' + res.missed.join('\n    ') : ''}`);
        }
    });
}

if (require.main === module) {
    const once = process.argv.includes('--once');
    (async function loop() {
        try { await tick(); } catch (e) { console.error('[practical-scorer] tick failed', e); }
        if (once) process.exit(0);
        setTimeout(loop, 3000);
    })();
}
module.exports = { scoreStudent, newestSite };
