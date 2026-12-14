// Search during a test (Ms. Miller 12/14: "the search while they are taking the test should keep them
// within the test and only search their notes and keep them in their notebook. Any and all tests.")
//
// While a test is running -- window.examIsActive, set by js/examLogicWD.js, js/examLogicCS.js and
// js/quizLogic.js, or the parent page's flag for the notebook shown inside the test -- every site search
// box (the top-bar search, the phone menu search, the Search page's own box) stops going to
// student/search.html. It opens a "Search my notes" panel on the SAME page instead: only the student's
// own notes (/api/student/search-notes), a whole note shown right there (/api/student/search-note), and no
// links that leave the page. Loaded on every page by js/loader.js.
(function () {
    if (window.__chsTestNotesSearch) return;
    window.__chsTestNotesSearch = true;

    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const snip = s => (!s ? '' : `${s.before ? '…' : ''}${(s.parts || []).map(p => (p.hit ? `<mark>${esc(p.t)}</mark>` : esc(p.t))).join('')}${s.after ? '…' : ''}`);

    // A test is running on this page, or on the page this notebook is shown inside.
    function inTest() {
        const flag = w => { try { return !!w && w.examIsActive === true; } catch (e) { return false; } };
        if (flag(window)) return true;
        try { if (window.parent && window.parent !== window && flag(window.parent)) return true; } catch (e) { /* other site */ }
        try { if (window.top && window.top !== window && flag(window.top)) return true; } catch (e) { /* other site */ }
        return false;
    }

    function isSiteSearch(form) {
        if (!(form instanceof HTMLFormElement)) return false;
        return form.getAttribute('role') === 'search' || /\/student\/search\.html/.test(form.getAttribute('action') || '');
    }

    function studentId() {
        const auth = window.dacAuthData;
        if (auth && auth.user && auth.user.student_id) return String(auth.user.student_id);
        try { return String(JSON.parse(localStorage.getItem('user') || '{}').student_id || ''); } catch (e) { return ''; }
    }

    let panel = null, input = null, list = null, timer = null, seq = 0, terms = [];

    function buildPanel() {
        const style = document.createElement('style');
        style.textContent = `
          #tns-panel { position: fixed; inset: 0; z-index: 1085; background: rgba(15,23,42,.45); display: flex; align-items: flex-start; justify-content: center; padding: 3vh 12px; }
          #tns-panel .tns-box { background: #fff; width: min(760px, 100%); max-height: 94vh; display: flex; flex-direction: column; border-radius: .8rem; box-shadow: 0 10px 40px rgba(0,0,0,.35); overflow: hidden; }
          #tns-panel .tns-head { display: flex; align-items: center; gap: .5rem; padding: .75rem 1rem; background: #198754; color: #fff; font-weight: 800; }
          #tns-panel .tns-head .tns-close { margin-left: auto; background: #fff; color: #198754; border: 0; border-radius: .4rem; font-weight: 800; padding: .25rem .7rem; }
          #tns-panel .tns-form { padding: .75rem 1rem .25rem; }
          #tns-panel .tns-help { font-size: .82rem; color: #555; padding: 0 1rem .5rem; }
          #tns-panel .tns-list { overflow: auto; padding: .25rem 1rem 1rem; }
          #tns-panel .tns-card { border: 1px solid #dee2e6; border-radius: .6rem; padding: .75rem .9rem; margin-bottom: .7rem; }
          #tns-panel .tns-snip { color: #444; font-size: .92rem; margin: .15rem 0 .4rem; }
          #tns-panel mark { background: #fff3a8; padding: 0 .1em; border-radius: .2em; }
          #tns-panel .tns-full { border: 1px dashed #adb5bd; border-radius: .5rem; padding: .75rem; margin-top: .6rem; max-height: 50vh; overflow: auto; background: #fbfbfd; }
          #tns-panel .tns-full img { max-width: 100%; height: auto; }
          #tns-panel .tns-full a { pointer-events: none; color: inherit; text-decoration: underline dotted; }
          #tns-panel .tns-full table { border-collapse: collapse; } #tns-panel .tns-full td, #tns-panel .tns-full th { border: 1px solid #ccc; padding: 4px 6px; }`;
        document.head.appendChild(style);

        panel = document.createElement('div');
        panel.id = 'tns-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        panel.setAttribute('aria-label', 'Search my notes');
        panel.innerHTML = `
          <div class="tns-box">
            <div class="tns-head"><i class="fas fa-pen-to-square"></i> Search my notes <button type="button" class="tns-close" data-tns-close>Close</button></div>
            <form class="tns-form" data-tns-form>
              <div class="input-group">
                <input type="search" class="form-control" placeholder="Type a word or two from your notes" autocomplete="off" aria-label="Search my notes">
                <button class="btn btn-success fw-bold" type="submit"><i class="fas fa-search"></i></button>
              </div>
            </form>
            <div class="tns-help">During a test, search only looks in your own notes, and you stay on the test.</div>
            <div class="tns-list" aria-live="polite"></div>
          </div>`;
        document.body.appendChild(panel);
        input = panel.querySelector('input');
        list = panel.querySelector('.tns-list');

        panel.addEventListener('click', e => {
            if (e.target === panel || e.target.closest('[data-tns-close]')) { closePanel(); return; }
            const b = e.target.closest('[data-tns-show]');
            if (b) { toggleNote(b); return; }
            if (e.target.closest('.tns-full a')) e.preventDefault();   // links inside a note never leave the test
        });
        panel.querySelector('[data-tns-form]').addEventListener('submit', e => { e.preventDefault(); clearTimeout(timer); run(); });
        input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 300); });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && panel && panel.style.display !== 'none') closePanel(); });
    }

    function openPanel(q) {
        if (!panel) buildPanel();
        panel.style.display = '';
        input.value = q || '';
        input.focus();
        run();
    }
    function closePanel() { if (panel) panel.style.display = 'none'; }

    async function run() {
        const q = input.value.trim();
        if (q.length < 2) { list.innerHTML = '<div class="text-muted small">Type at least 2 letters.</div>'; return; }
        const sid = studentId();
        if (!sid) { list.innerHTML = '<div class="alert alert-light border">Log in with your student account to search your notes.</div>'; return; }
        const my = ++seq;
        list.style.opacity = '.55';
        let data;
        try {
            const r = await fetch(`/api/student/search-notes?student_id=${encodeURIComponent(sid)}&q=${encodeURIComponent(q)}`);
            data = r.ok ? await r.json() : { error: true };
        } catch (e) { data = { error: true }; }
        if (my !== seq) return;   // a newer search started
        list.style.opacity = '';
        if (data.error) { list.innerHTML = '<div class="alert alert-warning">Could not search your notes. Check your internet, then try again.</div>'; return; }
        terms = data.terms || [];
        const results = data.results || [];
        if (!results.length) { list.innerHTML = `<div class="alert alert-light border">None of your notes have <b>${esc(q)}</b>.</div>`; return; }
        list.innerHTML = results.map(n => `<div class="tns-card" data-source="${esc(n.source)}" data-id="${esc(n.id)}">
            <div class="fw-bold">${esc(n.title)}</div>
            <div class="small text-muted">${esc(n.where || '')}${n.category ? ` · ${esc(n.category)}` : ''}</div>
            <p class="tns-snip">${snip(n.snippet)}</p>
            <button type="button" class="btn btn-sm btn-outline-success fw-bold" data-tns-show>Show the whole note</button>
            <div class="tns-full d-none"></div>
          </div>`).join('');
    }

    function markTerms(root) {
        if (!terms.length) return;
        let re;
        try { re = new RegExp(`(?<![a-z0-9])(${terms.join('|')})[a-z0-9]*`, 'gi'); } catch (e) { return; }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        nodes.forEach(node => {
            const text = node.nodeValue; re.lastIndex = 0;
            if (!re.test(text)) return;
            re.lastIndex = 0;
            const frag = document.createDocumentFragment(); let at = 0, m;
            while ((m = re.exec(text))) {
                if (m.index > at) frag.appendChild(document.createTextNode(text.slice(at, m.index)));
                const mark = document.createElement('mark'); mark.textContent = m[0]; frag.appendChild(mark); at = m.index + m[0].length;
            }
            if (at < text.length) frag.appendChild(document.createTextNode(text.slice(at)));
            node.parentNode.replaceChild(frag, node);
        });
    }

    async function toggleNote(btn) {
        const card = btn.closest('[data-source]'), full = card.querySelector('.tns-full');
        if (!full.classList.contains('d-none')) { full.classList.add('d-none'); btn.textContent = 'Show the whole note'; return; }
        full.classList.remove('d-none'); btn.textContent = 'Hide the whole note';
        if (full.dataset.loaded) return;
        full.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Opening…';
        try {
            const r = await fetch(`/api/student/search-note?student_id=${encodeURIComponent(studentId())}&source=${encodeURIComponent(card.dataset.source)}&id=${encodeURIComponent(card.dataset.id)}`);
            const note = await r.json();
            if (!r.ok) throw new Error(note.error || 'Could not open that note.');
            if (note.html !== undefined) full.innerHTML = note.html || '<em class="text-muted">This note is empty.</em>';   // cleaned on the server
            else full.innerHTML = `<p class="mb-0">${esc(note.text || '')}</p>`;
            markTerms(full);
            full.dataset.loaded = '1';
        } catch (e) {
            full.innerHTML = `<span class="text-danger fw-bold">${esc(e.message)}</span>`;
        }
    }

    // Any site search box, during a test: search my notes on this page instead of going to the Search page.
    document.addEventListener('submit', e => {
        const form = e.target;
        if (!isSiteSearch(form) || form.hasAttribute('data-tns-form') || !inTest()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const box = form.querySelector('input[name="q"], input[type="search"], input[type="text"]');
        openPanel(box ? box.value.trim() : '');
    }, true);

    // The search boxes say what they search while a test is running.
    document.addEventListener('focusin', e => {
        const box = e.target;
        if (!(box instanceof HTMLInputElement) || !isSiteSearch(box.form) || box.form.hasAttribute('data-tns-form')) return;
        if (box.dataset.tnsPlaceholder === undefined) box.dataset.tnsPlaceholder = box.placeholder || '';
        box.placeholder = inTest() ? 'Search my notes' : box.dataset.tnsPlaceholder;
    });

    // The Search page itself, if it is ever open during a test: notes only, on this page.
    if (/\/student\/search\.html$/.test(location.pathname) && inTest()) {
        const q = new URLSearchParams(location.search).get('q') || '';
        const go = () => openPanel(q);
        if (document.body) go(); else document.addEventListener('DOMContentLoaded', go, { once: true });
    }
})();
