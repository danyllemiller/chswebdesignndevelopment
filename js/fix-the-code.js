// js/fix-the-code.js — the Fix-the-Code page (year2/fix-the-code.html?lab=ID)
// Web 2's Chapter 12-16 milestones are fix-the-code assignments this year (teacher 2026-11-30).
// The broken file opens in an editor with a live preview and a "Check my fixes" list, so it works on
// a Chromebook (no Notepad, github.com and WordPress blocked). Saves to the student's login
// (server/routes/fixCode.js) with a localStorage backup. Labs live in js/fix-the-code-labs.js.
import { getLoggedInUser } from '/js/modules/user-session.js';
import { LABS } from '/js/fix-the-code-labs.js';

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

const pageFor = code => LAB.type === 'css' ? LAB.template.replace('{{CSS}}', () => code) : code;

function renderGutter() {
    const n = ed.value.split('\n').length;
    gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    gutter.scrollTop = ed.scrollTop;
}
function renderPreview() { frame.srcdoc = pageFor(ed.value); }

// Checks run against a hidden copy of the page: same-origin so styles can be measured,
// with no allow-scripts so nothing a student types can run on the class site.
function runChecks() {
    return new Promise(resolve => {
        const box = document.createElement('iframe');
        box.setAttribute('sandbox', 'allow-same-origin');
        box.style.cssText = 'position:absolute;left:-9999px;width:1024px;height:700px;border:0';
        const code = ed.value;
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
        a.href = URL.createObjectURL(new Blob([ed.value], { type: LAB.type === 'css' ? 'text/css' : 'text/html' }));
        a.download = LAB.filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden' && !readOnly) {
            try { navigator.sendBeacon('/api/fix-code/state', new Blob([JSON.stringify({ student_id: studentId, lab: labId, code: ed.value, passed: lastPassed, total: LAB.checks.length })], { type: 'application/json' })); } catch (e) { /* ignore */ }
        }
    });
}
init();
