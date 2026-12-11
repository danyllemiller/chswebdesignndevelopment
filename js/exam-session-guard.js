// /js/exam-session-guard.js
// Keeps a test from being lost when the student's login ends mid-test
// (12/11: Lili Skvarna finished the CS Unit 5 test, 21/25, but her login
// had ended at question 1, so every save -- including the final score --
// was refused and nothing reached the gradebook).
//
// Pages only remember the login in the browser (localStorage), so a test
// page can't tell on its own that the SERVER no longer knows who the
// student is. This asks the server, using a route that only answers for
// the logged-in student (GET /api/student/exam-progress with a dummy
// exam_id: 200 = still logged in as this student, 401 = not).
//
// Loaded on demand by js/examLogicCS.js and js/examLogicWD.js. Classic
// script; exposes window.ExamSessionGuard.
(function () {
    if (window.ExamSessionGuard) return;

    const CHECK_ID = '__session_check__';
    let waiting = null;          // one shared "log back in" promise at a time

    // true = logged in as this student, false = not, null = couldn't tell
    // (network blip / server restarting -- never block the student on that).
    async function check(studentId) {
        if (!studentId) return null;
        try {
            const r = await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${CHECK_ID}`,
                { cache: 'no-store', credentials: 'same-origin' });
            if (r.status === 401 || r.status === 403) return false;
            return r.ok ? true : null;
        } catch (e) { return null; }
    }

    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

    function report(studentId, context) {
        try {
            fetch('/api/client-error-log', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: 'Logged out during a test', student_id: studentId, context, url: location.href, timestamp: new Date().toISOString() })
            }).catch(() => {});
        } catch (e) {}
    }

    // Covers the test with a "log back in" screen and resolves once the
    // server says this student is logged in again. Answers stay in memory
    // on this page the whole time; the caller retries its save afterward.
    function waitForLogin(studentId, studentName, context) {
        if (waiting) return waiting;
        report(studentId, context || 'test');
        waiting = new Promise(resolve => {
            const box = document.createElement('div');
            box.id = 'exam-relogin-overlay';
            box.setAttribute('role', 'alertdialog');
            box.setAttribute('aria-modal', 'true');
            box.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,40,.88);display:flex;align-items:center;justify-content:center;padding:16px;';
            box.innerHTML = `
                <div style="background:#fff;max-width:560px;width:100%;border-radius:12px;padding:28px;box-shadow:0 10px 40px rgba(0,0,0,.4);font-size:1.05rem;line-height:1.45;color:#111;">
                    <div style="font-size:2.4rem;line-height:1;margin-bottom:8px;">🔒</div>
                    <h2 style="font-size:1.5rem;font-weight:700;color:#b00020;margin:0 0 8px;">You've been logged out</h2>
                    <p style="margin:0 0 12px;"><strong>Your answers are safe on this page. Do NOT close this tab.</strong> The gradebook can't save your test until you log back in.</p>
                    <ol style="margin:0 0 16px;padding-left:22px;">
                        <li>Click <strong>Log in again</strong>. It opens in a new tab.</li>
                        <li>Log in as <strong>${esc(studentName || 'yourself')}</strong>.</li>
                        <li>Come back to this tab. It keeps going on its own.</li>
                    </ol>
                    <div style="display:flex;gap:10px;flex-wrap:wrap;">
                        <button type="button" data-g="login" style="background:#000099;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:700;font-size:1rem;cursor:pointer;">Log in again</button>
                        <button type="button" data-g="check" style="background:#fff;color:#000099;border:2px solid #000099;border-radius:8px;padding:8px 16px;font-weight:700;font-size:1rem;cursor:pointer;">I logged back in</button>
                    </div>
                    <p data-g="msg" style="margin:12px 0 0;font-size:.95rem;color:#555;" aria-live="polite">Still logged out. Checking every few seconds…</p>
                </div>`;
            document.body.appendChild(box);
            // Logging in means leaving this tab; the tests' tab-switch lockdown
            // skips while this is set, so it isn't counted as cheating.
            window.__examReloginOpen = true;
            const msg = box.querySelector('[data-g="msg"]');
            let timer = null, busy = false;
            async function tryNow(fromClick) {
                if (busy) return; busy = true;
                const ok = await check(studentId);
                busy = false;
                if (ok === true) {
                    clearInterval(timer);
                    window.removeEventListener('focus', onFocus);
                    box.remove();
                    window.__examReloginOpen = false;
                    waiting = null;
                    resolve(true);
                } else if (fromClick) {
                    msg.textContent = ok === false
                        ? `Still not logged in as ${studentName || 'you'}. Log in on the other tab, then come back.`
                        : 'Can\'t reach the server right now. Wait a few seconds and try again.';
                    msg.style.color = '#b00020';
                }
            }
            function onFocus() { tryNow(false); }
            box.querySelector('[data-g="login"]').addEventListener('click', () => {
                window.open('/login.html', '_blank');
                msg.textContent = 'Log in on the new tab, then come back here.';
                msg.style.color = '#555';
            });
            box.querySelector('[data-g="check"]').addEventListener('click', () => tryNow(true));
            window.addEventListener('focus', onFocus);
            timer = setInterval(() => tryNow(false), 3000);
        });
        return waiting;
    }

    // Check now; if logged out, wait for the student to log back in.
    async function ensure(studentId, studentName, context) {
        const ok = await check(studentId);
        if (ok === false) await waitForLogin(studentId, studentName, context);
        return true;
    }

    window.ExamSessionGuard = { check, waitForLogin, ensure };
})();
