// Web Design chapter pages (Ch 1-16): until a student has done THIS chapter's Pre-Scale and
// Pre-Assessment, the page shows only its title, a lock card with the two steps, and the Materials
// Hub (teacher 2026-12-10: "i NEED that info before we start learning anything").
//
// Uses the same check as the chapter test's lock (/api/exam/check-prerequisite with ChN-Exam,
// server/routes/gradebook.js checkWdChapterPrework), so teachers pass, EX rows count, and the
// daily-code Override here is the same override row the test lock uses.
// Include in <head> right after loader.js:
//   <script src="/js/chapter-gate.js?v=1" data-chapter="4"></script>
// Fails open (shows the page) if the check can't be reached, so a server hiccup never blocks class.
// Never put « » or the words next/previous in a link here: includes/footer.html rewrites any such
// link into the chapter's prev/next link (12/10 the Start buttons became "Next: Chapter 4").
// Add ?lockpreview to a chapter page's address to see the locked view (teacher or student).
(function () {
    const me = document.currentScript;
    const chapter = parseInt(me && me.dataset.chapter, 10);
    if (!chapter) return;

    const root = document.documentElement;
    const style = document.createElement('style');
    style.textContent = `
        html.chgate-checking section.container-ultrawide { visibility: hidden; }
        .chgate-hidden { display: none !important; }
        .chgate-card { max-width: 760px; margin: 0 auto 3rem; }
        .chgate-step { display: flex; align-items: center; gap: .75rem; padding: .9rem 1rem; border: 2px solid #dee2e6; border-radius: .6rem; margin-bottom: .6rem; background: #fff; text-decoration: none; color: inherit; }
        .chgate-step.todo { border-color: #0d6efd; }
        .chgate-step.todo:hover { background: #f0f6ff; }
        .chgate-step.done { border-color: #198754; background: #f1faf4; }
        .chgate-step .chgate-box { font-size: 1.6rem; line-height: 1; }
        .chgate-step .chgate-go { margin-left: auto; font-weight: 700; color: #0d6efd; white-space: nowrap; }
        .chgate-step.done .chgate-go { color: #198754; }
        .chgate-hub .card { margin-bottom: 0 !important; }
    `;
    document.head.appendChild(style);
    root.classList.add('chgate-checking');

    const reveal = () => root.classList.remove('chgate-checking');
    const failSafe = setTimeout(reveal, 10000);

    const domReady = new Promise(r => document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', r, { once: true }) : r());
    const authReady = new Promise(r => {
        if (window.dacAuthData) return r(window.dacAuthData);
        document.addEventListener('authComplete', () => r(window.dacAuthData), { once: true });
        setTimeout(() => r(window.dacAuthData || null), 9000);
    });

    async function check(studentId) {
        try {
            const res = await fetch(`/api/exam/check-prerequisite?student_id=${encodeURIComponent(studentId)}&exam_id=Ch${chapter}-Exam`, { cache: 'no-store' });
            if (!res.ok) return null;
            return await res.json();
        } catch (e) {
            console.error('[chapter-gate] pre-work check failed:', e);
            return null;
        }
    }

    function lockPage(result, studentId) {
        const scope = document.querySelector('section.container-ultrawide');
        const hub = scope && [...scope.querySelectorAll('.card')].find(c => /materials hub/i.test((c.querySelector('.card-header') || {}).textContent || ''));
        if (!scope || !hub) return; // unexpected layout: leave the page alone

        // Only the prev/next links, the chapter title and its subtitle stay. Most pages have those as
        // direct children of the section; Ch 1, 2 and 8 wrap the title and the hub row in a col-12, so
        // the work happens inside the closest box that holds both the title and the hub.
        const h1 = scope.querySelector('h1');
        const lca = (a, b) => { const up = new Set(); for (let n = a; n; n = n.parentElement) up.add(n); for (let n = b; n; n = n.parentElement) if (up.has(n)) return n; return null; };
        let box = h1 ? lca(h1, hub) : null;
        if (!box || !scope.contains(box)) box = scope;
        const kids = [...box.children];
        const firstRow = kids.find(el => el.contains(hub));
        const titleBlock = h1 && kids.find(el => el.contains(h1));
        const keep = new Set();
        kids.slice(0, kids.indexOf(firstRow)).forEach(el => {
            if (el.tagName === 'NAV' || el.tagName === 'SCRIPT') keep.add(el);
            else if (el === titleBlock && (el === h1 || !el.querySelector('h2, section, .row'))) keep.add(el);
            else if (el.tagName === 'P' && el.previousElementSibling === h1) keep.add(el);
        });
        const page = location.pathname.split('/').pop();
        const step = (n, done, href, label) => done
            ? `<div class="chgate-step done"><span class="chgate-box">✅</span><span><b>${n}. ${label}</b></span><span class="chgate-go">Done</span></div>`
            : `<a class="chgate-step todo" href="${href}"><span class="chgate-box">⬜</span><span><b>${n}. ${label}</b></span><span class="chgate-go">Start &rarr;</span></a>`;

        const gate = document.createElement('div');
        gate.className = 'chgate-card';
        gate.innerHTML = `
            <div class="card shadow border-warning mb-4">
                <div class="card-header bg-warning fw-bold fs-5">🔒 Chapter ${(globalThis.WD_CHAPTERS && globalThis.WD_CHAPTERS.num(chapter)) || chapter} opens after your pre-work</div>
                <div class="card-body">
                    <p class="mb-3">Do these 2 things first. They show Ms. Miller what you already know before we start. When both say <b>Done</b>, come back to this page.</p>
                    ${step(1, result.preScaleOk, `/proficiencyScales/${page}`, 'Proficiency Scale (Pre-Scale)')}
                    ${step(2, result.preTestOk, `/pre-assessments/${page}`, 'Pre-Assessment')}
                    <div class="text-end mt-2">
                        <a href="#" class="small text-muted chgate-override-link">Override</a>
                        <div class="chgate-override-box d-none mt-2">
                            <div class="input-group input-group-sm ms-auto" style="max-width: 220px;">
                                <input type="password" class="form-control text-center chgate-code" maxlength="6" inputmode="numeric" autocomplete="one-time-code" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore aria-label="Teacher code">
                                <button class="btn btn-outline-secondary chgate-code-go" type="button">Go</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div class="chgate-hub"></div>`;
        box.insertBefore(gate, firstRow);
        gate.querySelector('.chgate-hub').appendChild(hub);
        kids.forEach(el => { if (!keep.has(el)) el.classList.add('chgate-hidden'); });
        // ...and anything after that box, up to the section (submission zone, later rows).
        for (let n = box; n && n !== scope; n = n.parentElement) {
            for (let sib = n.nextElementSibling; sib; sib = sib.nextElementSibling) sib.classList.add('chgate-hidden');
        }

        gate.querySelector('.chgate-override-link').addEventListener('click', e => {
            e.preventDefault();
            gate.querySelector('.chgate-override-box').classList.remove('d-none');
            gate.querySelector('.chgate-code').focus();
        });
        const input = gate.querySelector('.chgate-code');
        const submit = async () => {
            try {
                const res = await fetch('/api/exam/unlock-prereq', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ student_id: studentId, unit_exam_id: `Ch${chapter}-Exam`, code: input.value.trim() })
                });
                if (res.ok) return location.reload();
            } catch (e) { /* fall through */ }
            input.value = ''; input.placeholder = 'Try again';
        };
        gate.querySelector('.chgate-code-go').addEventListener('click', submit);
        input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });

        // Coming back with the Back button can show the old locked copy from the browser's cache.
        window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
        window.scrollTo(0, 0);
    }

    (async () => {
        const auth = await authReady;
        const studentId = auth && auth.user && auth.user.student_id;
        if (new URLSearchParams(location.search).has('lockpreview')) {
            await domReady; lockPage({ preScaleOk: false, preTestOk: false }, studentId); clearTimeout(failSafe); return reveal();
        }
        if (!auth || !auth.isAuthenticated || auth.isTeacher || !studentId) { await domReady; clearTimeout(failSafe); return reveal(); }
        const result = await check(studentId);
        await domReady;
        if (result && result.ok === false && (result.preScaleOk === false || result.preTestOk === false)) lockPage(result, studentId);
        clearTimeout(failSafe);
        reveal();
    })();
})();
