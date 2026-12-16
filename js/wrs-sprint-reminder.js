// Monday WRS Sprint reminder (teacher request 2026-10-26): a bar under the
// menu on every page for Web Design 1 and 2 students while this week's Sprint
// (Monday, or a make-up later that week) or the WPR Full Practice Test is
// open and not finished (server/routes/wrsSprint.js decides). Loaded by
// includes/site-footer.html, which js/loader.js fetches fresh on every page.
(function () {
    if (window.self !== window.top || /wrs-sprint|wpr-full-practice|\/exams\//i.test(location.pathname)) return;
    let checked = false;
    function addBar(html) {
        const bar = document.createElement('div');
        bar.className = 'wrs-reminder alert alert-warning rounded-0 border-0 mb-0 py-2 px-3 d-flex flex-wrap justify-content-center align-items-center gap-2 fw-bold';
        bar.innerHTML = html;
        const nav = document.getElementById('nav-placeholder');
        const last = document.querySelectorAll('.wrs-reminder');
        if (last.length) last[last.length - 1].after(bar); else if (nav) nav.after(bar); else document.body.prepend(bar);
    }
    async function check(auth) {
        if (checked || !auth || !auth.isAuthenticated || auth.isTeacher) return;
        const section = String(auth.studentClass || auth.section_id || '').toUpperCase();
        if (!(section === 'B2' || section === 'AS-B2' || section === 'A1' || section.startsWith('WD2') || section.startsWith('WD1'))) return;
        checked = true;
        try {
            const res = await fetch('/api/wpr-full/status', { credentials: 'same-origin' });
            const ft = res.ok ? await res.json() : null;
            if (ft && !ft.preview && ['open', 'in-progress'].includes(ft.state) && !/wpr-full-practice/.test(location.pathname)) {
                addBar(`<span><i class="fas fa-clipboard-check me-1"></i>WPR Full Practice Test${ft.makeup ? ' (make-up)' : ''} is open: 100 questions, 1 hour${ft.graded ? ', graded' : ''}.</span>`
                    + `<a class="btn btn-sm btn-dark fw-bold" href="/student/wpr-full-practice.html">${ft.state === 'in-progress' ? 'Finish it now' : 'Take it now'}</a>`);
            }
        } catch (e) { /* the reminder is extra; never break the page over it */ }
        try {
            const res = await fetch('/api/wrs-sprint/status', { credentials: 'same-origin' });
            if (!res.ok) return;
            const st = await res.json();
            // A beta tester's state stays "open" after finishing, so today's
            // history entry counts as done too.
            const doneToday = st.state === 'done' || (st.history || []).some(h => h.week === st.today);
            if (st.preview || doneToday || !['open', 'in-progress'].includes(st.state) || !(st.isMonday || st.makeup || st.practice)) return;
            addBar(`<span><i class="fas fa-bolt me-1"></i>${st.makeup ? 'Make-up: this week\'s WRS Sprint is open until Friday' : 'Monday WRS Sprint is open today'}: 10 minutes, one try${st.graded ? `, graded (${st.points} pts)` : ''}.</span>`
                + `<a class="btn btn-sm btn-dark fw-bold" href="/student/wrs-sprint.html">${st.state === 'in-progress' ? 'Finish it now' : 'Take it now'}</a>`);
        } catch (e) { /* the reminder is extra; never break the page over it */ }
    }
    if (window.dacAuthData) check(window.dacAuthData);
    else document.addEventListener('authComplete', () => check(window.dacAuthData));
})();
