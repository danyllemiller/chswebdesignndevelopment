/**
 * wrs-test-ui.js -- the timed WRS test screen shared by the Monday WRS Sprint
 * (student/wrs-sprint.html) and the WPR Practice Test other teachers give
 * (wpr-practice/index.html). Laid out like a secure state test: one question
 * per screen, lettered choices, Previous/Next, Flag for Review, a question
 * navigator, on-screen Calculator and Scratch Paper, and a Review screen.
 *
 * Lockdown: a web page can't truly stop a student from switching tabs (only
 * a kiosk/lockdown browser can), so this runs full screen, hides all site
 * navigation, blocks right-click/copy/paste, and DETECTS leaving: the first
 * time a student switches to another tab, window or app the test locks behind
 * a warning; the second time it submits automatically. Leaving full screen on
 * its own only hides the test until the student goes back to full screen.
 *
 * Usage:
 *   WrsTestUI.enterFullscreen();               // synchronously, inside the Start click
 *   WrsTestUI.run({ mount, questions, answers, secondsLeft,
 *                   save(answers), saveBeacon(answers),
 *                   submit(answers, reason) -> Promise,   // reason: 'student' | 'time' | 'left-test'
 *                   onViolation(count),
 *                   clock() -> Promise<{ secondsLeft, readAloud, paused }>,  // optional: checked every clockEvery ms
 *                                                         // (default 15 s), for changes the teacher makes mid-test
 *                   clockEvery,
 *                   readAloud, paused,                    // supports the teacher turned on (WPR Practice): a Read aloud
 *                                                         // button, and the clock stopped for a break
 *                   noTranslate,                          // true: translating the page counts as leaving
 *                   untimed,                              // true: no clock and no time-up submit (the Baseline CFA)
 *                   onStop(answers, reason) -> Promise,   // optional: a "Stop for today" button that ends this sitting
 *                                                         // without submitting (NOCTI practice: up to 3 sittings);
 *                   leaveStops,                           // with onStop: leaving the test a 2nd time ends the sitting
 *                                                         // (reason 'left-test') instead of submitting
 *                   onEvent(name, data) });               // optional: what the student does on screen (a pilot-test recording)
 *   WrsTestUI.reviewHtml(result)                // results + every answered question
 *   WrsTestUI.scoreHtml(result)                 // just the score (answers held until the teacher ends the test)
 */
(function () {
    if (window.WrsTestUI) return;
    const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const CSS = `
      .wt-bar { position: sticky; top: 0; z-index: 20; background: #1f2a44; color: #fff; border-radius: .8rem; padding: .7rem 1rem; display: flex; align-items: center; justify-content: space-between; gap: .75rem; flex-wrap: wrap; margin-bottom: 1rem; }
      .wt-timer { font-size: 1.8rem; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: .03em; }
      .wt-timer.low { color: #ff8b8b; }
      .wt-meta { font-size: .85rem; font-weight: 700; color: #6c757d; text-transform: uppercase; letter-spacing: .05em; }
      .wt-q { font-size: 1.25rem; font-weight: 700; margin: .4rem 0 1rem; }
      .wt-opt { display: flex; align-items: center; gap: .75rem; width: 100%; text-align: left; border: 2px solid #ced4da; background: #fff; border-radius: .6rem; padding: .7rem 1rem; margin-bottom: .5rem; font-weight: 600; }
      .wt-opt:hover { border-color: #0d6efd; }
      .wt-opt.sel { border-color: #0d6efd; background: #e7f1ff; }
      .wt-opt .letter { flex: 0 0 2rem; height: 2rem; border-radius: 50%; border: 2px solid #6c757d; display: flex; align-items: center; justify-content: center; font-weight: 800; color: #495057; }
      .wt-opt.sel .letter { background: #0d6efd; border-color: #0d6efd; color: #fff; }
      .wt-tool { background: rgba(255,255,255,.12); color: #fff; font-weight: 700; border: 1px solid rgba(255,255,255,.35); }
      .wt-tool.on, .wt-tool:hover { background: #fff; color: #1f2a44; }
      .wt-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(34px, 1fr)); gap: 4px; }
      .wt-grid button { position: relative; border: 1px solid #ced4da; background: #fff; border-radius: 4px; font-size: .75rem; font-weight: 700; padding: 4px 0; font-variant-numeric: tabular-nums; }
      .wt-grid button.ans { background: #198754; border-color: #198754; color: #fff; }
      .wt-grid button.cur { outline: 3px solid #0d6efd; outline-offset: 1px; }
      .wt-grid button.flag::after { content: ''; position: absolute; top: 0; right: 0; border-top: 9px solid #ffc107; border-left: 9px solid transparent; }
      .wt-key { display: inline-block; width: 12px; height: 12px; border-radius: 2px; vertical-align: -1px; }
      .wt-num { font-size: 1.6rem; font-weight: 800; font-variant-numeric: tabular-nums; }
      /* Calculator and Scratch Paper: bigger on big screens, dragged by their title bar, Scratch Paper resizable (pilot 11-06) */
      .wt-panel { position: fixed; right: 18px; bottom: 18px; z-index: 1050; width: clamp(260px, 18vw, 420px); min-width: 220px; background: #fff; border-radius: .8rem; box-shadow: 0 .8rem 2rem rgba(0,0,0,.35); overflow: hidden; resize: horizontal; }
      .wt-panel.scratch { width: clamp(320px, 26vw, 600px); height: clamp(280px, 34vh, 560px); min-height: 180px; right: calc(36px + clamp(260px, 18vw, 420px)); resize: both; display: flex; flex-direction: column; }
      .wt-panel.scratch textarea { flex: 1; resize: none; font-size: clamp(1rem, .9vw, 1.3rem); }
      @media (max-width: 700px) { .wt-panel.scratch { right: 18px; bottom: 330px; } }
      .wt-head { background: #1f2a44; color: #fff; font-weight: 700; padding: .45rem .7rem; display: flex; justify-content: space-between; align-items: center; cursor: move; touch-action: none; user-select: none; }
      .wt-keys { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
      .wt-keys button { border: 1px solid #ced4da; background: #f8f9fa; border-radius: .4rem; padding: clamp(.5rem, .7vw, .9rem) 0; font-weight: 700; font-size: clamp(1.05rem, 1.1vw, 1.6rem); }
      .wt-flagged .wt-q { border-left: 6px solid #ffc107; padding-left: .7rem; }
      .wt-flagbtn { font-size: 1rem; padding: .4rem .9rem; }
      .wt-keys button.op { background: #e7f1ff; color: #0d6efd; }
      .wt-keys button.eq { background: #0d6efd; color: #fff; }
      #wtCalcDisplay { font-size: clamp(1.4rem, 1.4vw, 2rem); font-family: ui-monospace, Menlo, Consolas, monospace; }
      .wt-lock { position: fixed; inset: 0; z-index: 2000; background: rgba(17,24,39,.97); color: #fff; display: flex; align-items: center; justify-content: center; padding: 1.5rem; text-align: center; }
      .wt-lock .box { max-width: 520px; }
      body.wt-locked #nav-placeholder, body.wt-locked #footer-placeholder, body.wt-locked nav, body.wt-locked footer { display: none !important; }
      body.wt-locked { user-select: none; -webkit-user-select: none; }
      body.wt-locked textarea { user-select: text; -webkit-user-select: text; }
      .wt-got, .wt-missed { border-radius: 0 .5rem .5rem 0; padding: .7rem 1rem; margin-bottom: .6rem; }
      .wt-got { border-left: 4px solid #198754; background: #f1faf4; }
      .wt-missed { border-left: 4px solid #dc3545; background: #fdf3f4; }
      .wt-big { font-size: 3rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
      .wt-reading { background: #fff3cd !important; outline: 3px solid #ffc107; outline-offset: 2px; border-radius: .4rem; }
      #wtPause { z-index: 2001; }
    `;
    const PANELS = `
      <div id="wtCalc" class="wt-panel" hidden>
        <div class="wt-head" title="Drag to move"><span><i class="fas fa-grip-vertical me-2 opacity-50"></i><i class="fas fa-calculator me-1"></i>Calculator</span><button type="button" class="btn-close btn-close-white" data-wt-close="wtCalc" aria-label="Close calculator"></button></div>
        <div class="p-2">
          <input id="wtCalcDisplay" class="form-control text-end fw-bold mb-2" readonly value="0" aria-label="Calculator display">
          <div id="wtCalcKeys" class="wt-keys">
            <button data-k="C">C</button><button data-k="⌫">⌫</button><button data-k="%">%</button><button data-k="÷" class="op">÷</button>
            <button data-k="7">7</button><button data-k="8">8</button><button data-k="9">9</button><button data-k="×" class="op">×</button>
            <button data-k="4">4</button><button data-k="5">5</button><button data-k="6">6</button><button data-k="−" class="op">−</button>
            <button data-k="1">1</button><button data-k="2">2</button><button data-k="3">3</button><button data-k="+" class="op">+</button>
            <button data-k="±">±</button><button data-k="0">0</button><button data-k=".">.</button><button data-k="=" class="eq">=</button>
          </div>
        </div>
      </div>
      <div id="wtScratch" class="wt-panel scratch" hidden>
        <div class="wt-head" title="Drag to move. Drag the bottom-right corner to resize."><span><i class="fas fa-grip-vertical me-2 opacity-50"></i><i class="fas fa-pen-to-square me-1"></i>Scratch Paper</span><button type="button" class="btn-close btn-close-white" data-wt-close="wtScratch" aria-label="Close scratch paper"></button></div>
        <textarea id="wtScratchText" class="form-control border-0" rows="9" placeholder="Work things out here. This is not graded." aria-label="Scratch paper"></textarea>
      </div>
      <div id="wtLock" class="wt-lock" hidden>
        <div class="box">
          <div style="font-size:3rem"><i class="fas fa-triangle-exclamation text-warning"></i></div>
          <h2 class="fw-bold" id="wtLockTitle">You left the test</h2>
          <p class="fs-5" id="wtLockWhy">Switching to another tab, window, or app is not allowed during the test.</p>
          <p class="fs-5 fw-bold text-warning" id="wtLockWarn">This is your only warning. If you leave again, your test will be submitted.</p>
          <p class="small opacity-75">Your teacher can see that this happened. The clock is still running.</p>
          <button id="wtReturn" class="btn btn-warning btn-lg fw-bold mt-2">Return to the test</button>
        </div>
      </div>
      <div id="wtPause" class="wt-lock" hidden>
        <div class="box">
          <div style="font-size:3rem"><i class="fas fa-circle-pause text-info"></i></div>
          <h2 class="fw-bold">Your test is paused</h2>
          <p class="fs-5">Your teacher paused your test for a break. Your time is stopped, and your answers are saved.</p>
          <p class="fs-5 fw-bold text-info">Your test starts again when your teacher restarts it.</p>
        </div>
      </div>`;

    let installed = false;
    function install() {
        if (installed) return;
        installed = true;
        const st = document.createElement('style');
        st.textContent = CSS;
        document.head.appendChild(st);
        const div = document.createElement('div');
        div.innerHTML = PANELS;
        document.body.appendChild(div);
    }

    // How long the switch into full screen gets to settle before a lost focus or a full-screen change counts
    const SETTLE_MS = 3000;
    function fullscreenSupported() { return !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen); }
    function isFullscreen() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
    function enterFullscreen() {
        const el = document.documentElement;
        try {
            const p = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : (el.webkitRequestFullscreen && el.webkitRequestFullscreen());
            if (p && p.catch) p.catch(() => {});
        } catch (e) { /* not supported (e.g. iPhone) -- tab-leave detection still applies */ }
    }
    function exitFullscreen() {
        try { if (isFullscreen()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) {}
    }

    function run(opts) {
        install();
        const mount = opts.mount;
        const questions = opts.questions;
        const answers = opts.answers || {};
        const untimed = opts.untimed === true;
        // What the student does, for a pilot-test recording (opts.onEvent): never which answer they chose
        let viewedAt = Date.now();
        const emit = (name, data) => { try { if (opts.onEvent) opts.onEvent(name, { q: cur + 1, ...data }); } catch (e) {} };
        let endAt = Date.now() + opts.secondsLeft * 1000;
        const flagKey = opts.flagKey || 'wt_flags';
        let flags = new Set();
        try { flags = new Set(JSON.parse(sessionStorage.getItem(flagKey) || '[]')); } catch (e) {}
        let cur = 0, showNav = false, submitting = false, dirty = false, onReview = false, onStopScreen = false;
        let violations = 0, away = false;
        // Going into full screen takes a moment, and on some computers the window loses focus for longer than the
        // blur check waits while it switches (11-06 pilot: a big Windows monitor, where the switch at Start and again
        // at "Return to the test" counted as leaving twice, so the test submitted itself on question 1). So for
        // SETTLE_MS after asking for full screen, a lost focus or a full-screen change is checked once it settles.
        // Leaving full screen on its own (the page still in front) doesn't count: the test hides behind "Full
        // screen is off" (fsHidden) until the student goes back, and switching tabs or apps still counts while it's
        // hidden. A computer that won't stay in full screen after two tries gets the test in the window (fsOff).
        let settleUntil = Date.now() + SETTLE_MS, settleTimer = null, lostFocus = false, fsHidden = false, fsTries = 0, fsOff = false;
        // Supports the teacher can turn on (WPR Practice): Read aloud, and the clock paused for a break
        let readAloud = !!opts.readAloud, readHint = readAloud, speakError = false, paused = false, pausedLeft = 0;
        const calcPanel = document.getElementById('wtCalc');
        const scratchPanel = document.getElementById('wtScratch');
        const lock = document.getElementById('wtLock');
        const pausePanel = document.getElementById('wtPause');
        const answered = () => Object.keys(answers).length;
        const saveFlags = () => { try { sessionStorage.setItem(flagKey, JSON.stringify([...flags])); } catch (e) {} };
        // Text size (pilot 11-06: the classroom monitors were 2560 wide, where the test looked small). It starts bigger
        // on a wide window, the student changes it with A- / A+, and the page's column widens to match.
        const ZOOMS = [0.9, 1, 1.15, 1.3, 1.5, 1.75];
        let zoom = Number((() => { try { return sessionStorage.getItem('wt_zoom'); } catch (e) { return 0; } })())
            || (innerWidth >= 2200 ? 1.5 : innerWidth >= 1700 ? 1.3 : innerWidth >= 1400 ? 1.15 : 1);
        const column = mount.parentElement, columnMax = column ? column.style.maxWidth : '';
        const columnBase = column ? parseFloat(getComputedStyle(column).maxWidth) || 0 : 0;
        function applyZoom() {
            mount.style.zoom = zoom === 1 ? '' : String(zoom);
            if (column && columnBase) column.style.maxWidth = zoom > 1 ? `min(96vw, ${Math.round(columnBase * zoom)}px)` : columnMax;
        }
        function stepZoom(dir) {
            const i = ZOOMS.findIndex(z => z >= zoom - 0.001);
            zoom = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? ZOOMS.length - 1 : i) + dir))];
            try { sessionStorage.setItem('wt_zoom', String(zoom)); } catch (e) {}
            applyZoom();
        }
        applyZoom();

        document.body.classList.add('wt-locked');

        function timerText() {
            if (untimed) return { s: Infinity, text: 'No limit' };
            const s = paused ? pausedLeft : Math.max(0, Math.round((endAt - Date.now()) / 1000));
            const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
            return { s, text: h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}` };
        }
        function tickNow() {
            const t = timerText();
            const el = document.getElementById('wtTimer');
            if (el) { el.textContent = t.text; el.classList.toggle('low', t.s <= 60); }
            if (t.s <= 0 && !paused) timeUp();
        }
        // Before submitting for time, ask the server (opts.clock, WPR Practice) how much is left: a laptop that slept
        // or shut down comes back with its old end time, and time the computer was off doesn't count on the server
        // (2026-12-07 bug report: a test submitted itself as soon as the student got back in). The server's answer
        // resets the clock. A computer just back on may still be reconnecting, so it asks for up to ~20 seconds
        // before calling time with no answer. Without opts.clock (the Monday Sprint) time is up as before.
        let checkingTime = false;
        function timeUp() {
            if (checkingTime || submitting) return;
            if (!opts.clock) { finish('time'); return; }
            checkingTime = true;
            const ask = tries => Promise.resolve(opts.clock()).then(r => {
                checkingTime = false;
                if (submitting) return;
                const left = r ? r.secondsLeft : null;
                if (r && r.paused) { setPaused(true, left); return; }
                if (Number.isFinite(left) && left > 2) { endAt = Date.now() + left * 1000; emit('timeResync', { left }); tickNow(); return; }
                finish('time');
            }).catch(() => {
                if (submitting) { checkingTime = false; return; }
                if (tries < 6) { setTimeout(() => ask(tries + 1), 3000); return; }
                checkingTime = false; finish('time');
            });
            ask(1);
        }
        const tick = setInterval(tickNow, 250);
        const autosave = setInterval(() => { if (dirty) { dirty = false; Promise.resolve(opts.save(answers)).catch(() => { dirty = true; }); } }, 10000);
        // The teacher can change a student's time limit and supports mid-test; the screen catches up here.
        const clockCheck = opts.clock ? setInterval(() => {
            Promise.resolve(opts.clock()).then(r => {
                if (!r || submitting) return;
                if (typeof r.readAloud === 'boolean') setReadAloud(r.readAloud);
                setPaused(!!r.paused, r.secondsLeft);
                const left = r.secondsLeft;
                if (!paused && Number.isFinite(left) && Math.abs(Date.now() + left * 1000 - endAt) > 3000) { endAt = Date.now() + left * 1000; tickNow(); }
            }).catch(() => {});
        }, opts.clockEvery || 15000) : null;

        function bar(title) {
            return `<div class="wt-bar">
                <div class="d-flex align-items-center gap-3">
                  <div><div class="small opacity-75 fw-bold wt-tlabel">${untimed ? 'UNTIMED' : 'TIME REMAINING'}</div><div id="wtTimer" class="wt-timer">--:--</div></div>
                  <div class="fw-bold d-none d-sm-block">${title}</div>
                </div>
                <div class="d-flex gap-2 flex-wrap">
                  ${readAloud && !onReview ? `<button class="btn btn-sm wt-tool ${speaking ? 'on' : ''}" data-wt-tool="speak"><i class="fas ${speaking ? 'fa-stop' : 'fa-volume-high'} me-1"></i>${speaking ? 'Stop reading' : 'Read aloud'}</button>
                  <button class="btn btn-sm wt-tool ${readSlow ? 'on' : ''}" data-wt-tool="slow" aria-pressed="${readSlow}" title="Read more slowly"><i class="fas fa-gauge-simple me-1"></i>Slower</button>` : ''}
                  <button class="btn btn-sm wt-tool ${calcPanel.hidden ? '' : 'on'}" data-wt-tool="calc"><i class="fas fa-calculator me-1"></i>Calculator</button>
                  <button class="btn btn-sm wt-tool ${scratchPanel.hidden ? '' : 'on'}" data-wt-tool="scratch"><i class="fas fa-pen-to-square me-1"></i>Scratch Paper</button>
                  <span class="btn-group btn-group-sm" role="group" aria-label="Text size"><button class="btn wt-tool" data-wt-tool="smaller" title="Smaller text" aria-label="Smaller text">A−</button><button class="btn wt-tool" data-wt-tool="bigger" title="Bigger text" aria-label="Bigger text">A+</button></span>
                  ${opts.onStop && !onStopScreen ? '<button class="btn btn-sm btn-light fw-bold" data-wt="stop"><i class="fas fa-pause me-1"></i>Stop for today</button>' : ''}
                  ${onReview ? '' : `<button class="btn btn-sm btn-warning fw-bold" data-wt="review"><i class="fas fa-list-check me-1"></i>Review &amp; Submit${flags.size ? ` <span class="badge text-bg-dark ms-1"><i class="fas fa-flag me-1"></i>${flags.size} flagged</span>` : ''}</button>`}
                </div>
              </div>`;
        }

        function renderQuestion() {
            onReview = false; onStopScreen = false;
            const q = questions[cur];
            const isMatch = q.kind === 'matching';
            const kind = (q.kind === 'tf' ? 'True or False' : isMatch ? 'Matching' : 'Multiple Choice') + (q.topic === 'safety' ? ' · Workplace Safety' : '');
            const flagged = flags.has(cur);
            mount.innerHTML = `${bar(`Question ${cur + 1} of ${questions.length}`)}
              <div class="${flagged ? 'wt-flagged' : ''}">
              <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
                <div class="wt-meta">Question ${cur + 1} of ${questions.length} · ${kind}</div>
                <button class="btn wt-flagbtn ${flagged ? 'btn-warning' : 'btn-outline-dark'} fw-bold" data-wt="flag" aria-pressed="${flagged}"><i class="fas fa-flag me-1 ${flagged ? '' : 'text-warning'}"></i>${flagged ? 'Flagged: come back to this one' : 'Flag this question to come back to it'}</button>
              </div>
              ${readAloud && readHint ? '<div class="alert alert-info py-2 small fw-bold mt-2 mb-0"><i class="fas fa-headphones me-1"></i>Read aloud is on. Put on your headphones, then click <b>Read aloud</b> (or press R) to hear the question and the answers.</div>' : ''}
              ${readAloud && speakError ? '<div class="alert alert-warning py-2 small fw-bold mt-2 mb-0">Read aloud doesn\'t work in this browser. Raise your hand and tell your teacher.</div>' : ''}
              ${q.prompt && q.kind !== 'tf' ? `<div class="wt-prompt small fw-bold text-primary mt-2">${esc(q.prompt)}</div>` : ''}
              <div class="wt-q">${esc(q.q)}</div>
              </div>
              ${isMatch ? matchHtml(q) : `<div role="radiogroup">${q.options.map((o, i) => `<button class="wt-opt ${answers[cur] === i ? 'sel' : ''}" role="radio" aria-checked="${answers[cur] === i}" data-opt="${i}"><span class="letter">${LETTERS[i]}</span><span>${esc(o)}</span></button>`).join('')}</div>`}
              <div class="d-flex justify-content-between align-items-center my-3 gap-2">
                <button class="btn btn-outline-secondary fw-bold" data-wt="prev" ${cur === 0 ? 'disabled' : ''}><i class="fas fa-arrow-left me-1"></i>Previous</button>
                <button class="btn btn-link btn-sm fw-bold text-decoration-none" data-wt="nav">${showNav ? 'Hide' : 'Show'} question navigator</button>
                <button class="btn btn-primary fw-bold" data-wt="next" ${cur === questions.length - 1 ? 'disabled' : ''}>Next<i class="fas fa-arrow-right ms-1"></i></button>
              </div>
              ${showNav ? `<div class="small text-muted mb-1"><span class="wt-key" style="background:#198754"></span> answered &nbsp; <span class="wt-key" style="background:#ffc107"></span> flagged &nbsp; <span class="wt-key" style="outline:2px solid #0d6efd"></span> current</div>
              <div class="wt-grid">${questions.map((_, i) => `<button class="${answers[i] !== undefined ? 'ans' : ''} ${i === cur ? 'cur' : ''} ${flags.has(i) ? 'flag' : ''}" data-go="${i}">${i + 1}</button>`).join('')}</div>` : ''}
              <div class="small text-muted mt-2">${isMatch ? 'Shortcuts: ← → move · F flag (click outside the boxes first)' : `Shortcuts: A–D or 1–4 choose · ← → move · F flag${readAloud ? ' · R read aloud' : ''}`}</div>`;
            highlight();
            tickNow();
        }

        function renderReview() {
            onReview = true; onStopScreen = false;
            const unanswered = questions.map((_, i) => i).filter(i => answers[i] === undefined);
            const flagged = [...flags].sort((a, b) => a - b);
            const cell = i => `<button class="${answers[i] !== undefined ? 'ans' : ''} ${flags.has(i) ? 'flag' : ''}" data-go="${i}">${i + 1}</button>`;
            mount.innerHTML = `${bar('Review')}
              <h2 class="h5 fw-bold">Review your answers</h2>
              <div class="d-flex gap-4 flex-wrap mb-3">
                <div><span class="wt-num">${answered()}</span> answered</div>
                <div><span class="wt-num">${unanswered.length}</span> unanswered</div>
                <div><span class="wt-num text-warning">${flagged.length}</span> flagged</div>
              </div>
              ${flagged.length ? `<div class="fw-bold small mb-1"><i class="fas fa-flag text-warning me-1"></i>Flagged for review</div><div class="wt-grid mb-3">${flagged.map(cell).join('')}</div>` : ''}
              <div class="fw-bold small mb-1">All questions (click one to go back to it)</div>
              <div class="wt-grid mb-3">${questions.map((_, i) => cell(i)).join('')}</div>
              <div class="d-flex justify-content-between gap-2 flex-wrap">
                <button class="btn btn-outline-secondary fw-bold" data-wt="back"><i class="fas fa-arrow-left me-1"></i>Return to the test</button>
                <button class="btn btn-success fw-bold" data-wt="submit">Submit test${unanswered.length ? ` (${unanswered.length} unanswered)` : ''}</button>
              </div>`;
            tickNow();
        }

        // "Stop for today" (opts.onStop): a confirm screen, then the sitting ends without submitting.
        function renderStop() {
            stopReading();
            onReview = true; onStopScreen = true;
            const t = timerText();
            mount.innerHTML = `${bar('Stop for today')}
              <h2 class="h5 fw-bold">Stop for today?</h2>
              <p class="mb-2">Your answers are saved and <strong>your clock stops</strong> until you open the test again. Next time, you pick up right where you left off.</p>
              <div class="d-flex gap-4 flex-wrap mb-3">
                <div><span class="wt-num">${answered()}</span> of ${questions.length} answered</div>
                <div><span class="wt-num">${esc(t.text)}</span> left</div>
              </div>
              <div class="d-flex justify-content-between gap-2 flex-wrap">
                <button class="btn btn-outline-secondary fw-bold" data-wt="back"><i class="fas fa-arrow-left me-1"></i>Keep going</button>
                <button class="btn btn-dark fw-bold" data-wt="stopyes"><i class="fas fa-pause me-1"></i>Yes, stop for today</button>
              </div>`;
            tickNow();
        }
        async function stopNow(reason) {
            if (submitting) return;
            emit('stop', { reason: reason || 'student', answered: answered(), secs: Math.round((Date.now() - viewedAt) / 1000) });
            submitting = true;
            teardown();
            mount.innerHTML = `<p class="text-center fw-bold my-4">${reason === 'left-test' ? 'You left the test a second time, so this sitting ended. ' : ''}Saving your answers…</p>`;
            for (let attempt = 0; attempt < 3; attempt++) {
                try { await opts.onStop(answers, reason || 'student'); return; }
                catch (e) { await new Promise(r => setTimeout(r, 1500)); }
            }
            mount.innerHTML = '<div class="alert alert-danger">Your test could not be stopped. Tell your teacher. Your answers were saved as you went.</div>';
        }

        const go = (i, via) => {
            if (i < 0 || i >= questions.length) return;
            emit('nav', { to: i + 1, via: via || 'grid', secs: Math.round((Date.now() - viewedAt) / 1000), answered: answers[cur] !== undefined });
            viewedAt = Date.now();
            stopReading(); cur = i; renderQuestion();
        };
        const toggleFlag = () => { flags.has(cur) ? flags.delete(cur) : flags.add(cur); saveFlags(); emit('flag', { on: flags.has(cur) }); renderQuestion(); };
        // Matching (NOCTI practice, teacher 12/15): pick the match for each item from a dropdown.
        function matchHtml(q) {
            const a = Array.isArray(answers[cur]) ? answers[cur] : [];
            return `<div class="small fw-bold text-muted mb-2">Choose the match for each item.</div>` + q.items.map((it, k) =>
                `<div class="d-flex flex-wrap align-items-center gap-2 mb-2 p-2 border rounded bg-white">
                  <div class="fw-bold" style="flex:0 0 14rem;max-width:100%">${esc(it)}</div>
                  <select class="form-select" style="flex:1 1 18rem" data-match="${k}" aria-label="Match for ${esc(it)}">
                    <option value="">Choose a match…</option>
                    ${q.targets.map((t, ti) => `<option value="${ti}" ${a[k] === ti ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                  </select></div>`).join('');
        }
        function onMatchChange(e) {
            const sel = e.target && e.target.closest ? e.target.closest('select[data-match]') : null;
            if (!sel || submitting || paused) return;
            const q = questions[cur];
            const arr = Array.isArray(answers[cur]) ? answers[cur].slice() : new Array(q.items.length).fill(null);
            arr[Number(sel.dataset.match)] = sel.value === '' ? null : Number(sel.value);
            if (arr.every(v => v === null)) delete answers[cur]; else answers[cur] = arr;
            dirty = true;
            emit('answer', { via: 'match' });
        }
        const choose = (i, via) => { emit('answer', { via, changed: answers[cur] !== undefined && answers[cur] !== i }); answers[cur] = i; dirty = true; renderQuestion(); };

        // ---- Read aloud (a support the teacher turns on): the browser's own text-to-speech reads the question
        // and each answer choice, highlighting the part being read. readId ignores a cancelled reading's events.
        const synth = window.speechSynthesis || null;
        let speaking = false, readSlow = false, readingSel = null, readId = 0;
        function highlight() {
            mount.querySelectorAll('.wt-reading').forEach(el => el.classList.remove('wt-reading'));
            const el = speaking && readingSel ? mount.querySelector(readingSel) : null;
            if (el) el.classList.add('wt-reading');
        }
        function speakButton() {
            const b = mount.querySelector('[data-wt-tool="speak"]');
            if (b) { b.classList.toggle('on', speaking); b.innerHTML = `<i class="fas ${speaking ? 'fa-stop' : 'fa-volume-high'} me-1"></i>${speaking ? 'Stop reading' : 'Read aloud'}`; }
        }
        function stopReading() {
            readId++;
            if (synth && (speaking || synth.speaking || synth.pending)) synth.cancel();
            speaking = false; readingSel = null;
            highlight(); speakButton();
        }
        function readQuestion() {
            // No alert() here: a dialog takes focus, which the lockdown would count as leaving the test
            if (!synth || typeof SpeechSynthesisUtterance === 'undefined') { speakError = true; return renderQuestion(); }
            stopReading();
            const id = readId;
            if (readHint) { readHint = false; renderQuestion(); }
            const q = questions[cur];
            const parts = [];
            if (q.kind === 'tf') parts.push(['True or false?', null]);
            else if (q.prompt) parts.push([q.prompt, '.wt-prompt']);
            parts.push([q.q, '.wt-q']);
            if (q.kind === 'matching') q.items.forEach((it, k) => parts.push([it, `[data-match="${k}"]`]));
            else q.options.forEach((o, i) => parts.push([`${LETTERS[i]}. ${o}`, `[data-opt="${i}"]`]));
            const voices = synth.getVoices();
            const voice = voices.find(v => /^en[-_]US/i.test(v.lang) && v.localService) || voices.find(v => /^en[-_]US/i.test(v.lang)) || voices.find(v => /^en\b/i.test(v.lang)) || null;
            speaking = true;
            parts.forEach(([text, sel], i) => {
                const u = new SpeechSynthesisUtterance(text);
                if (voice) u.voice = voice;
                u.lang = voice ? voice.lang : 'en-US';
                u.rate = readSlow ? 0.75 : 1;
                u.onstart = () => { if (id === readId) { readingSel = sel; highlight(); } };
                if (i === parts.length - 1) u.onend = u.onerror = () => { if (id === readId) { speaking = false; readingSel = null; highlight(); speakButton(); } };
                synth.speak(u);
            });
            synth.resume();   // Chrome can be left paused by an earlier cancel
            speakButton();
        }
        // Supports the teacher changes mid-test (from the clock check)
        function setReadAloud(on) {
            if (on === readAloud) return;
            readAloud = on; readHint = on;
            if (!on) stopReading();
            onReview ? renderReview() : renderQuestion();
        }
        function setPaused(on, left) {
            if (on === paused) return;
            paused = on;
            emit('paused', { on });
            if (on) {
                pausedLeft = Number.isFinite(left) ? left : Math.max(0, Math.round((endAt - Date.now()) / 1000));
                stopReading();
                lock.hidden = true; away = false; fsHidden = false;
                pausePanel.hidden = false;
            } else {
                if (Number.isFinite(left)) endAt = Date.now() + left * 1000;
                pausePanel.hidden = true;
                // A break can mean stepping out of full screen; coming back from one doesn't count as leaving
                if (!fsOff && fullscreenSupported() && !isFullscreen()) { fsHidden = true; showLock('resume'); }
            }
            tickNow();
        }

        function onClick(e) {
            if (submitting || paused) return;
            const o = e.target.closest('[data-opt]'); if (o) return choose(Number(o.dataset.opt), 'click');
            const g = e.target.closest('[data-go]'); if (g) return go(Number(g.dataset.go), onReview ? 'review' : 'grid');
            const t = e.target.closest('[data-wt-tool]');
            if (t) emit('tool', { tool: t.dataset.wtTool });
            if (t && t.dataset.wtTool === 'speak') return speaking ? stopReading() : readQuestion();
            if (t && t.dataset.wtTool === 'slow') { readSlow = !readSlow; return renderQuestion(); }
            if (t && (t.dataset.wtTool === 'bigger' || t.dataset.wtTool === 'smaller')) { stepZoom(t.dataset.wtTool === 'bigger' ? 1 : -1); return onReview ? renderReview() : renderQuestion(); }
            if (t) { const p = t.dataset.wtTool === 'calc' ? calcPanel : scratchPanel; p.hidden = !p.hidden; return onReview ? renderReview() : renderQuestion(); }
            const b = e.target.closest('[data-wt]'); if (!b) return;
            const a = b.dataset.wt;
            if (a === 'prev') go(cur - 1, 'prev');
            else if (a === 'next') go(cur + 1, 'next');
            else if (a === 'nav') { showNav = !showNav; emit('navigator', { open: showNav }); renderQuestion(); }
            else if (a === 'flag') toggleFlag();
            else if (a === 'review') { stopReading(); emit('review', { answered: answered(), flagged: flags.size }); renderReview(); }
            else if (a === 'back') { emit('back'); viewedAt = Date.now(); renderQuestion(); }
            else if (a === 'submit') finish('student');
            else if (a === 'stop' && opts.onStop) renderStop();
            else if (a === 'stopyes' && opts.onStop) stopNow('student');
        }
        function onKey(e) {
            if (submitting || paused || !lock.hidden || onReview || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
            const q = questions[cur];
            const k = e.key.toUpperCase();
            const idx = /^[1-6]$/.test(k) ? Number(k) - 1 : LETTERS.indexOf(k);
            if (k === 'R' && readAloud) { e.preventDefault(); speaking ? stopReading() : readQuestion(); }
            else if (k === 'F') toggleFlag();
            else if (k.length === 1 && q.options && idx >= 0 && idx < q.options.length) { e.preventDefault(); choose(idx, 'key'); }
            else if (e.key === 'ArrowRight') go(cur + 1, 'key');
            else if (e.key === 'ArrowLeft') go(cur - 1, 'key');
        }
        mount.addEventListener('click', onClick);
        mount.addEventListener('change', onMatchChange);
        document.addEventListener('keydown', onKey);

        // ---- Calculator
        let calc = { display: '0', prev: null, op: null, fresh: true };
        const disp = document.getElementById('wtCalcDisplay');
        const compute = (a, b, op) => {
            const r = op === '+' ? a + b : op === '−' ? a - b : op === '×' ? a * b : op === '÷' ? (b === 0 ? NaN : a / b) : b;
            return Number.isFinite(r) ? String(Math.round(r * 1e10) / 1e10) : 'Error';
        };
        function onCalc(e) {
            const k = e.target.closest('[data-k]'); if (!k) return;
            const v = k.dataset.k;
            if (/^[0-9]$/.test(v)) { calc.display = calc.fresh || calc.display === '0' ? v : calc.display + v; calc.fresh = false; }
            else if (v === '.') { if (calc.fresh) { calc.display = '0.'; calc.fresh = false; } else if (!calc.display.includes('.')) calc.display += '.'; }
            else if (v === 'C') calc = { display: '0', prev: null, op: null, fresh: true };
            else if (v === '⌫') calc.display = calc.display.length > 1 ? calc.display.slice(0, -1) : '0';
            else if (v === '±') calc.display = calc.display.startsWith('-') ? calc.display.slice(1) : (calc.display === '0' ? '0' : '-' + calc.display);
            else if (v === '%') calc.display = String(Number(calc.display) / 100);
            else if (v === '=') { if (calc.op !== null) { calc.display = compute(Number(calc.prev), Number(calc.display), calc.op); calc.op = null; calc.prev = null; calc.fresh = true; } }
            else { if (calc.op !== null && !calc.fresh) calc.display = compute(Number(calc.prev), Number(calc.display), calc.op); calc.prev = calc.display; calc.op = v; calc.fresh = true; }
            disp.value = calc.display;
        }
        document.getElementById('wtCalcKeys').addEventListener('click', onCalc);
        function onClose(e) { const c = e.target.closest('[data-wt-close]'); if (c) { document.getElementById(c.dataset.wtClose).hidden = true; onReview ? renderReview() : renderQuestion(); } }
        document.addEventListener('click', onClose);
        // Drag the Calculator or Scratch Paper anywhere by its title bar, staying on the screen
        function onDrag(e) {
            const head = e.target.closest('.wt-panel > .wt-head');
            if (!head || e.target.closest('button')) return;
            const panel = head.parentElement, r = panel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
            e.preventDefault();
            try { head.setPointerCapture(e.pointerId); } catch (x) {}
            const move = ev => Object.assign(panel.style, {
                left: Math.min(Math.max(0, ev.clientX - dx), innerWidth - 80) + 'px', top: Math.min(Math.max(0, ev.clientY - dy), innerHeight - 40) + 'px', right: 'auto', bottom: 'auto' });
            const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); };
            head.addEventListener('pointermove', move); head.addEventListener('pointerup', up); head.addEventListener('pointercancel', up);
        }
        document.addEventListener('pointerdown', onDrag);

        // ---- Lockdown
        const block = e => { if (!(e.target && e.target.id === 'wtScratchText' && e.type !== 'paste')) e.preventDefault(); };
        ['contextmenu', 'copy', 'cut', 'paste', 'dragstart'].forEach(ev => document.addEventListener(ev, block));
        const LOCK = {
            leave: ['You left the test', 'Switching to another tab, window, or app is not allowed during the test.', 'This is your only warning. If you leave again, your test will be submitted.'],
            fullscreen: ['Full screen is off', 'Your test is hidden until you go back to full screen. This does not count as leaving the test.', 'Click Return to the test. Switching to another tab or app still counts as leaving.'],
            translate: ['Translating is not allowed', 'The state test is only in English, so this practice test is too. Turn the translator off and switch the page back to English, then return to the test.', 'This is your only warning. If the test is translated again, it will be submitted.'],
            still: ['The translator is still on', 'Turn the translator off and switch the page back to English first, then return to the test.', 'This is your only warning. If the test is translated again, it will be submitted.'],
            resume: ['Welcome back', 'Your teacher restarted your test, so your clock is running again.', 'Click Return to the test to go back to full screen.']
        };
        function showLock(kind) {
            const [title, why, w] = LOCK[kind];
            const warn = kind === 'leave' && opts.onStop && opts.leaveStops ? 'This is your only warning. If you leave again, this sitting ends and your clock stops.' : w;
            document.getElementById('wtLockTitle').textContent = title;
            document.getElementById('wtLockWhy').textContent = why;
            document.getElementById('wtLockWarn').textContent = warn;
            lock.hidden = false;
        }
        function leftTest(kind) {
            if (submitting || away || paused) return;   // stepping away during a break the teacher started is fine
            if (kind !== 'translate' && Date.now() < settleUntil) { if (kind === 'focus') lostFocus = true; return settleLater(); }   // still switching into full screen
            away = true; fsHidden = false;
            violations++;
            emit('left', { kind: kind || (document.visibilityState === 'hidden' ? 'tab' : 'focus'), count: violations });
            Promise.resolve(opts.onViolation && opts.onViolation(violations)).catch(() => {});
            if (violations >= 2) { if (opts.onStop && opts.leaveStops) stopNow('left-test'); else finish('left-test'); return; }
            showLock(kind === 'translate' ? 'translate' : 'leave');
        }
        function showFs() { if (fsHidden || away || submitting || paused) return; fsHidden = true; emit('fsHidden'); showLock('fullscreen'); }
        function settleLater() { clearTimeout(settleTimer); settleTimer = setTimeout(settled, Math.max(0, settleUntil - Date.now()) + 50); }
        function goFullscreen() { settleUntil = Date.now() + SETTLE_MS; enterFullscreen(); settleLater(); }
        // Once the switch has settled: still away from the page counts as leaving; still not in full screen hides the
        // test, and a second try that doesn't stick means this computer won't stay in full screen.
        function settled() {
            if (submitting || paused || away) return;
            if (document.visibilityState === 'hidden') return leftTest('tab');
            if (lostFocus && !document.hasFocus()) { lostFocus = false; return leftTest('focus'); }
            lostFocus = false;
            if (fsOff || !fullscreenSupported()) return;
            if (isFullscreen()) { fsTries = 0; return; }
            if (++fsTries >= 2) { fsOff = true; emit('fullscreenOff'); if (fsHidden) { fsHidden = false; lock.hidden = true; } return; }
            showFs();
        }
        const onVis = () => { if (document.visibilityState === 'hidden') leftTest('tab'); };
        const onBlur = () => setTimeout(() => { if (!document.hasFocus()) leftTest('focus'); }, 150);
        // Out of full screen together with leaving the page (Alt+Tab, another app) is leaving; on its own (Esc, or the
        // computer dropped it) the test only hides until the student goes back.
        const onFs = () => {
            if (fsOff || !fullscreenSupported() || isFullscreen()) return;
            if (Date.now() < settleUntil) return settleLater();
            setTimeout(() => { if (document.visibilityState === 'hidden' || !document.hasFocus()) leftTest(); else showFs(); }, 200);
        };
        document.addEventListener('visibilitychange', onVis);
        window.addEventListener('blur', onBlur);
        document.addEventListener('fullscreenchange', onFs);
        document.addEventListener('webkitfullscreenchange', onFs);
        // No translating (opts.noTranslate), like the state test. The page itself asks browsers not to translate
        // it (translate="no"); if a translator does it anyway, that counts as leaving the test.
        // Fixed English labels on the test bar (teacher 2026-12-07: every practice test is English only, like the
        // state test): a translator that leaves no marker (Safari, some extensions) still has to rewrite these.
        const FIXED_LABELS = [['.wt-tlabel', ['TIME REMAINING', 'UNTIMED']], ['[data-wt-tool="calc"]', ['Calculator']], ['[data-wt-tool="scratch"]', ['Scratch Paper']]];
        const labelsRewritten = () => FIXED_LABELS.some(([sel, ok]) => { const el = mount.querySelector(sel); return !!el && !ok.includes(el.textContent.trim()); });
        const translated = () => {
            const html = document.documentElement;
            return /\btranslated-(ltr|rtl)\b/.test(html.className)            // Chrome / Google Translate
                || (!!html.lang && !/^en\b/i.test(html.lang))                   // translators relabel the page's language
                || !!document.querySelector('font[style*="vertical-align"], [_msttexthash], [_msthash]')   // Google's and Edge's markers
                || labelsRewritten();                                            // any other translator (Safari, extensions)
        };
        const watch = opts.noTranslate ? new MutationObserver(() => { if (translated()) leftTest('translate'); }) : null;
        if (watch) {
            watch.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['lang', 'class'] });
            if (translated()) leftTest('translate');
        }
        document.getElementById('wtReturn').onclick = () => {
            if (watch && translated()) { showLock('still'); return; }
            emit('return');
            lock.hidden = true; away = false; fsHidden = false;
            if (!fsOff) goFullscreen();
        };
        settleLater();   // the Start click asked for full screen: check how it went once it settles
        const onUnload = e => {
            if (submitting) return;
            try { opts.saveBeacon && opts.saveBeacon(answers); } catch (err) {}
            e.preventDefault(); e.returnValue = '';
        };
        window.addEventListener('beforeunload', onUnload);

        function teardown() {
            clearInterval(tick); clearInterval(autosave); clearInterval(clockCheck); clearTimeout(settleTimer);
            mount.removeEventListener('click', onClick);
            mount.removeEventListener('change', onMatchChange);
            document.removeEventListener('keydown', onKey);
            document.getElementById('wtCalcKeys').removeEventListener('click', onCalc);
            document.removeEventListener('click', onClose);
            document.removeEventListener('pointerdown', onDrag);
            [calcPanel, scratchPanel].forEach(p => ['left', 'top', 'right', 'bottom', 'width', 'height'].forEach(k => { p.style[k] = ''; }));
            mount.style.zoom = ''; if (column) column.style.maxWidth = columnMax;
            ['contextmenu', 'copy', 'cut', 'paste', 'dragstart'].forEach(ev => document.removeEventListener(ev, block));
            document.removeEventListener('visibilitychange', onVis);
            window.removeEventListener('blur', onBlur);
            document.removeEventListener('fullscreenchange', onFs);
            document.removeEventListener('webkitfullscreenchange', onFs);
            window.removeEventListener('beforeunload', onUnload);
            if (watch) watch.disconnect();
            stopReading();
            calcPanel.hidden = true; scratchPanel.hidden = true; lock.hidden = true; pausePanel.hidden = true;
            document.body.classList.remove('wt-locked');
            try { sessionStorage.removeItem(flagKey); } catch (e) {}
            exitFullscreen();
        }

        async function finish(reason) {
            if (submitting) return;
            emit('finish', { reason, answered: answered(), flagged: flags.size, secs: Math.round((Date.now() - viewedAt) / 1000) });
            submitting = true;
            teardown();
            const msg = reason === 'time' ? "Time's up! " : reason === 'left-test' ? 'You left the test a second time, so it was submitted. ' : '';
            mount.innerHTML = `<p class="text-center fw-bold my-4">${msg}Scoring your test…</p>`;
            for (let attempt = 0; attempt < 3; attempt++) {
                try { await opts.submit(answers, reason, violations); return; }
                catch (e) { await new Promise(r => setTimeout(r, 1500)); }
            }
            mount.innerHTML = '<div class="alert alert-danger">Your test could not be submitted. Tell your teacher. Your answers were saved as you went.</div>';
        }

        renderQuestion();
        if (opts.paused) setPaused(true, opts.secondsLeft);   // reloaded the page during a break
    }

    // The score: how it ended, then correct / answered / accuracy.
    function scoreHtml(r, reason) {
        install();   // results can show without a test on this page load (a refresh while answers are held)
        const acc = r.answered ? Math.round((r.correct / r.answered) * 100) : 0;
        // A WPR Practice result says how it's scored (r.scoring): the Sprint by the questions answered, every other
        // test with unanswered questions counted as wrong. The class-site Sprint shows accuracy, as before.
        const third = r.score == null ? { n: acc, label: 'accuracy' }
            : { n: r.score, label: r.scoring === 'answered' ? 'score (of the questions you answered)' : 'score (unanswered count as wrong)' };
        const note = reason === 'time' ? '<div class="alert alert-warning py-2 fw-bold">Time\'s up! Your answers were submitted automatically.</div>'
            : reason === 'left-test' ? '<div class="alert alert-danger py-2 fw-bold">You left the test a second time, so it was submitted automatically.</div>'
            : reason === 'ended' ? '<div class="alert alert-warning py-2 fw-bold">Your teacher ended the test, so your saved answers were scored.</div>' : '';
        return `${note}
          <div class="d-flex flex-wrap gap-4 align-items-end mb-3">
            <div><div class="wt-big text-success">${r.correct}</div><div class="fw-bold text-muted">correct</div></div>
            <div><div class="wt-big">${r.answered}</div><div class="fw-bold text-muted">answered of ${r.total}</div></div>
            <div><div class="wt-big">${third.n}%</div><div class="fw-bold text-muted">${third.label}</div></div>
          </div>`;
    }
    // Score summary + every answered question (right or wrong, with the
    // correct answer for misses), with an All / Wrong-only filter.
    function reviewHtml(r, reason) {
        install();
        const list = r.review || r.missed || [];
        const wrong = list.filter(m => !m.right).length;
        const html = `${scoreHtml(r, reason)}
          <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mt-4 mb-2">
            <h2 class="h6 fw-bold mb-0">Every question you answered (${list.length})</h2>
            <div class="btn-group btn-group-sm" role="group">
              <button class="btn btn-outline-secondary fw-bold active" data-wt-filter="all">All</button>
              <button class="btn btn-outline-danger fw-bold" data-wt-filter="wrong">Wrong only (${wrong})</button>
            </div>
          </div>
          <div class="wt-review">${list.map(m => `<div class="${m.right ? 'wt-got' : 'wt-missed'}" data-right="${m.right ? 1 : 0}">
              <div class="small fw-bold ${m.right ? 'text-success' : 'text-danger'}"><i class="fas ${m.right ? 'fa-circle-check' : 'fa-circle-xmark'} me-1"></i>Question ${m.n} · ${m.right ? 'Right' : 'Wrong'}${m.topic === 'safety' || m.indicator === '1.2.4' ? ' · Workplace safety' : m.topic === 'worklife' ? ' · Work &amp; personal life' : ''}</div>
              ${m.prompt && m.prompt !== 'True or false?' ? `<div class="small text-muted fw-bold">${esc(m.prompt)}</div>` : ''}
              <div class="fw-bold">${esc(m.q)}</div>
              <div class="small mt-1"><span class="fw-bold ${m.right ? 'text-success' : 'text-danger'}">Your answer:</span> ${esc(m.yours)}</div>
              ${m.right ? '' : `<div class="small"><span class="text-success fw-bold">Correct answer:</span> ${esc(m.answer)}</div>`}
              ${(!m.right || m.topic === 'worklife') && m.hint ? `<div class="small text-muted mt-1">${esc(m.hint)}</div>` : ''}
            </div>`).join('')}</div>`;
        return html;
    }
    document.addEventListener('click', (e) => {
        const f = e.target.closest('[data-wt-filter]'); if (!f) return;
        const root = f.closest('.btn-group').parentElement.parentElement;
        root.querySelectorAll('[data-wt-filter]').forEach(b => b.classList.toggle('active', b === f));
        root.querySelectorAll('.wt-review [data-right]').forEach(el => { el.hidden = f.dataset.wtFilter === 'wrong' && el.dataset.right === '1'; });
    });

    window.WrsTestUI = { install, run, reviewHtml, scoreHtml, enterFullscreen, esc };
})();
