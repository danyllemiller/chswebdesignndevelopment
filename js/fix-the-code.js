// js/fix-the-code.js — the Fix-the-Code page (year2/fix-the-code.html?lab=ID)
// Web 2's Chapter 12-16 milestones are fix-the-code assignments this year (teacher 2026-11-30).
// The broken file opens in an editor with a live preview and a "Check my fixes" list, so it works on
// a Chromebook (no Notepad, github.com and WordPress blocked). Saves to the student's login
// (server/routes/fixCode.js) with a localStorage backup. Labs live in js/fix-the-code-labs.js.
import { getLoggedInUser } from '/js/modules/user-session.js';
import { LABS } from '/js/fix-the-code-labs.js?v=5';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const params = new URLSearchParams(location.search);
const labId = params.get('lab') || '';
const LAB = LABS[labId];
const me = getLoggedInUser() || {};
const isStaff = ['admin', 'teacher'].includes(String(me.role || '').toLowerCase()) || me.section_id === 'Teacher';
const viewing = isStaff && params.get('student') ? params.get('student') : null;
const studentId = viewing || me.student_id || me.studentId || '';
const readOnly = !!viewing;
const LOCAL_KEY = `fixCode:${labId}:${studentId}`;

const ed = $('#fc-editor'), gutter = $('#fc-gutter'), frame = $('#fc-preview');
let checkedOnce = false, saveT = null, pvT = null, lastPassed = 0;

// type 'json': the preview shows what an app reading the file gets (or the parse error).
function jsonPage(code) {
    let body;
    try {
        body = `<p class="ok">✅ Valid JSON. This is what Anna's app reads:</p><pre>${esc(JSON.stringify(JSON.parse(code), null, 2))}</pre>`;
    } catch (e) {
        body = `<p class="bad">❌ Not valid JSON yet. Anna's app can't read any of it.</p><pre>${esc(e.message)}</pre><p class="tip">The position in the message counts characters from the top. The real mistake is often just before it.</p>`;
    }
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>body{font-family:system-ui,sans-serif;margin:14px;color:#1f2328}pre{background:#f6f8fa;padding:10px;border-radius:6px;white-space:pre-wrap}.ok{color:#1a7f37;font-weight:700}.bad{color:#cf222e;font-weight:700}.tip{color:#57606a;font-size:13px}</style></head><body>${body}</body></html>`;
}

// type 'js': the student's script runs on the lab's page against a pretend API (LAB.mockData,
// url -> JSON), so it works offline and on a Chromebook. For checks, LAB.scenario (lab-authored)
// then clicks/types like a user and the page reports back: every fetch() URL, Console errors,
// and the HTML/text of each LAB.watch selector. The frame has no same-origin access to this page.
function jsPage(code, test) {
    const harness = `<script>
window.__state = { calls: [], errors: [] };
addEventListener('error', e => __state.errors.push(String(e.message || e)));
addEventListener('unhandledrejection', e => __state.errors.push(String((e.reason && e.reason.message) || e.reason)));
const __db = ${JSON.stringify(LAB.mockData || {}).replace(/</g, '\\u003c')};
window.fetch = function (url) {
  url = String(url); __state.calls.push(url);
  const key = Object.keys(__db).find(k => k.toLowerCase() === url.toLowerCase()), body = key ? __db[key] : null;
  return new Promise(res => setTimeout(() => res({ ok: !!body, status: body ? 200 : 404, statusText: body ? 'OK' : 'Not Found',
    json: async () => JSON.parse(JSON.stringify(body || { error: 'Not found' })) }), 120));
};
<\/script>`;
    const report = !test ? '' : `<script>
(async () => {
  try { ${LAB.scenario || ''} } catch (e) { __state.errors.push(String(e.message)); }
  await new Promise(r => setTimeout(r, 600));
  const watch = {};
  ${JSON.stringify(LAB.watch || [])}.forEach(s => { const el = document.querySelector(s);
    watch[s] = el ? { html: el.innerHTML, text: el.textContent, alts: [...el.querySelectorAll('img')].map(i => i.getAttribute('alt')) } : null; });
  parent.postMessage({ fixCodeState: { calls: __state.calls, errors: __state.errors, watch } }, '*');
})();
<\/script>`;
    const safe = String(code).replace(/<\/script/gi, '<\\/script');
    return LAB.template.replace('{{JS}}', () => `${harness}<script>\n${safe}\n<\/script>${report}`);
}

// type 'sql': a real SQLite database in the browser (sql.js, js/vendor/sql-js). LAB.setup builds the
// starting tables/data, then each of the student's statements runs on its own, so one broken query
// doesn't hide the others. SQL can't reach the page; the database lives only in memory.
let sqlReady = null;
function loadSql() {
    if (!sqlReady) sqlReady = new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = '/js/vendor/sql-js/sql-wasm.js';
        s.onload = () => window.initSqlJs({ locateFile: f => '/js/vendor/sql-js/' + f }).then(res, rej);
        s.onerror = () => rej(new Error('The SQL engine did not load. Refresh the page.'));
        document.head.appendChild(s);
    });
    return sqlReady;
}
const sqlStatements = code => String(code).split(';').map(s => s.trim()).filter(s => s.replace(/--[^\n]*/g, '').trim()).map(s => s + ';');
async function runSql(code) {
    const SQL = await loadSql();
    const db = new SQL.Database();
    db.run('PRAGMA foreign_keys = ON;');
    if (LAB.setup) db.exec(LAB.setup);
    const runs = sqlStatements(code).map(sql => {
        try { const r = db.exec(sql); return { sql, result: r[r.length - 1] || null, error: null }; }
        catch (e) { return { sql, result: null, error: String(e.message || e) }; }
    });
    return { db, runs };
}
async function sqlPage(code) {
    const firstLine = sql => (sql.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('--')) || sql).slice(0, 90);
    const table = r => `<table><tr>${r.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr>${r.values.slice(0, 50).map(row => `<tr>${row.map(v => `<td>${esc(v === null ? 'NULL' : v)}</td>`).join('')}</tr>`).join('')}</table><p class="n">${r.values.length} row${r.values.length === 1 ? '' : 's'}</p>`;
    let body;
    try {
        const { db, runs } = await runSql(code);
        db.close();
        body = runs.length ? runs.map((r, i) => `<div class="run"><div class="q">${i + 1}. ${esc(firstLine(r.sql))}</div>${r.error ? `<p class="bad">❌ ${esc(r.error)}</p>` : r.result ? table(r.result) : '<p class="ok">✅ Ran. (Nothing to show: it doesn\'t SELECT anything.)</p>'}</div>`).join('') : '<p>Type some SQL.</p>';
    } catch (e) { body = `<p class="bad">${esc(e.message || e)}</p>`; }
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>body{font-family:system-ui,sans-serif;margin:12px;color:#1f2328;font-size:14px}.run{margin-bottom:14px}.q{font-family:Consolas,Menlo,monospace;font-size:12.5px;background:#f6f8fa;padding:4px 8px;border-radius:4px}table{border-collapse:collapse;margin-top:6px}th,td{border:1px solid #d0d7de;padding:3px 8px;text-align:left}th{background:#f6f8fa}.ok{color:#1a7f37;font-weight:700;margin:4px 0}.bad{color:#cf222e;font-weight:700;margin:4px 0}.n{color:#57606a;font-size:12px;margin:2px 0}</style></head><body>${body}</body></html>`;
}

const pageFor = code => LAB.type === 'css' ? LAB.template.replace('{{CSS}}', () => code)
    : LAB.type === 'json' ? jsonPage(code)
    : LAB.type === 'js' ? jsPage(code, false)
    : code;

function renderGutter() {
    const n = ed.value.split('\n').length;
    gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    gutter.scrollTop = ed.scrollTop;
}
function renderPreview() {
    if (LAB.type === 'sql') { const code = ed.value; sqlPage(code).then(h => { if (ed.value === code) frame.srcdoc = h; }); return; }
    frame.srcdoc = pageFor(ed.value);
}

// Checks run against a hidden copy of the page: same-origin so styles can be measured,
// with no allow-scripts so nothing a student types can run on the class site.
function runChecks() {
    const code = ed.value;
    if (LAB.type === 'json') {
        let data; try { data = JSON.parse(code); } catch (e) { data = undefined; }
        return Promise.resolve(LAB.checks.map(c => { try { return !!c.test({ code, data }); } catch (e) { return false; } }));
    }
    if (LAB.type === 'sql') return runSql(code).then(({ db, runs }) => {
        const q = s => { const r = db.exec(s); return r[0] ? r[0].values : []; };
        const out = LAB.checks.map(c => { try { return !!c.test({ code, runs, db, q }); } catch (e) { return false; } });
        db.close();
        return out;
    }).catch(() => LAB.checks.map(() => false));
    if (LAB.type === 'js') return new Promise(resolve => {
        // Scripts only, no same-origin: the student's code can't reach this page. It reports by postMessage.
        const box = document.createElement('iframe');
        box.setAttribute('sandbox', 'allow-scripts');
        box.style.cssText = 'position:absolute;left:-9999px;width:800px;height:600px;border:0';
        let done = false;
        const finish = state => {
            if (done) return; done = true;
            removeEventListener('message', onMsg); clearTimeout(timer); box.remove();
            resolve(LAB.checks.map(c => { try { return !!c.test({ code, state }); } catch (e) { return false; } }));
        };
        const onMsg = e => { if (e.source === box.contentWindow && e.data && e.data.fixCodeState) finish(e.data.fixCodeState); };
        const timer = setTimeout(() => finish({ calls: [], errors: ['The page took too long. Is there an endless loop?'], watch: {} }), 4000);
        addEventListener('message', onMsg);
        box.srcdoc = jsPage(code, true);
        document.body.appendChild(box);
    });
    return new Promise(resolve => {
        const box = document.createElement('iframe');
        box.setAttribute('sandbox', 'allow-same-origin');
        box.style.cssText = 'position:absolute;left:-9999px;width:1024px;height:700px;border:0';
        box.srcdoc = pageFor(code);   // set before inserting, so the first load is this page, not about:blank
        box.onload = () => {
            const doc = box.contentDocument, win = box.contentWindow;
            const css = (sel, prop) => { const el = doc && doc.querySelector(sel); return el ? win.getComputedStyle(el)[prop] : ''; };
            const results = LAB.checks.map(c => { try { return !!c.test({ code, doc, css }); } catch (e) { return false; } });
            box.remove(); resolve(results);
        };
        document.body.appendChild(box);
    });
}
async function showChecks(save = true) {
    const results = await runChecks();
    const passed = results.filter(Boolean).length;
    lastPassed = passed;
    $('#fc-checks').innerHTML = LAB.checks.map((c, i) => `<div class="fc-check ${results[i] ? 'done' : ''}">${results[i] ? '✅' : '⬜'} ${esc(c.label)}${!results[i] && checkedOnce ? `<div class="fc-hint">Hint: ${esc(c.hint)}</div>` : ''}</div>`).join('');
    $('#fc-score').textContent = `${passed} of ${LAB.checks.length} fixed`;
    $('#fc-score').className = 'badge ' + (passed === LAB.checks.length ? 'bg-success' : 'bg-secondary');
    $('#fc-done').hidden = passed !== LAB.checks.length;
    if (save) scheduleSave(passed);
    return passed;
}

function scheduleSave(passed) {
    if (readOnly) return;
    clearTimeout(saveT);
    saveT = setTimeout(() => save(passed), 800);
}
async function save(passed) {
    try { localStorage.setItem(LOCAL_KEY, ed.value); } catch (e) { /* full */ }
    if (passed === undefined) passed = (await runChecks()).filter(Boolean).length;
    try {
        const res = await fetch('/api/fix-code/state', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, lab: labId, code: ed.value, passed, total: LAB.checks.length }) });
        const out = await res.json().catch(() => ({}));
        setStatus(res.ok ? 'Saved' : (out.error || 'Not saved'), !res.ok);
    } catch (e) { setStatus('Offline: saved on this device only', true); }
}
function setStatus(t, bad) { const el = $('#fc-status'); el.textContent = t; el.className = 'small ' + (bad ? 'text-danger' : 'text-muted'); }

async function init() {
    if (!LAB) { $('#fc-main').innerHTML = `<div class="alert alert-warning">That fix-the-code assignment wasn't found. Use the link on your chapter page.</div>`; return; }
    document.title = `${LAB.title} | Fix the Code`;
    $('#fc-back').href = LAB.chapterUrl; $('#fc-back').textContent = `« Back to ${LAB.chapterTitle}`;
    $('#fc-title').textContent = LAB.title;
    $('#fc-sub').textContent = `${LAB.points} points · this year's ${LAB.replaces} · fix ${LAB.filename}`;
    $('#fc-intro').innerHTML = LAB.intro;
    $('#fc-file').textContent = LAB.filename;
    $('#fc-turnin').innerHTML = `When every check is ✅, take a screenshot that shows your code and this list (<b>Chromebook:</b> Ctrl + Shift + Show windows · <b>Windows:</b> Windows + Shift + S) and upload it to the <b>${esc(LAB.dropbox)}</b> dropbox on the chapter page.`;

    let code = null;
    try {
        const res = await fetch(`/api/fix-code/state?student_id=${encodeURIComponent(studentId)}&lab=${encodeURIComponent(labId)}`, { credentials: 'same-origin' });
        if (res.ok) { const out = await res.json(); if (typeof out.code === 'string') code = out.code; }
    } catch (e) { /* offline */ }
    if (code === null && !readOnly) { try { code = localStorage.getItem(LOCAL_KEY); } catch (e) { /* none */ } }
    if (code === null) code = LAB.code;
    ed.value = code;
    if (readOnly) { ed.readOnly = true; $('#fc-reset').disabled = true; setStatus(`Teacher view: student ${studentId} (read-only)`, true); }
    renderGutter(); renderPreview(); showChecks(false);

    ed.addEventListener('input', () => { renderGutter(); clearTimeout(pvT); pvT = setTimeout(() => { renderPreview(); showChecks(); }, 450); });
    ed.addEventListener('scroll', () => { gutter.scrollTop = ed.scrollTop; });
    ed.addEventListener('keydown', e => {
        if (e.key === 'Tab' && !readOnly) { e.preventDefault(); const s = ed.selectionStart; ed.setRangeText('  ', s, ed.selectionEnd, 'end'); ed.dispatchEvent(new Event('input')); }
    });
    $('#fc-check').addEventListener('click', () => { checkedOnce = true; showChecks(); });
    $('#fc-reset').addEventListener('click', () => {
        if (!confirm('Start over with the original broken file? Your fixes will be erased.')) return;
        ed.value = LAB.code; checkedOnce = false; renderGutter(); renderPreview(); showChecks();
    });
    $('#fc-download').addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([ed.value], { type: { css: 'text/css', json: 'application/json', js: 'text/javascript', sql: 'application/sql' }[LAB.type] || 'text/html' }));
        a.download = LAB.filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden' && !readOnly) {
            try { navigator.sendBeacon('/api/fix-code/state', new Blob([JSON.stringify({ student_id: studentId, lab: labId, code: ed.value, passed: lastPassed, total: LAB.checks.length })], { type: 'application/json' })); } catch (e) { /* ignore */ }
        }
    });
}
init();
