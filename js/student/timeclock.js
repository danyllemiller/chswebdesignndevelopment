// /js/student/timeclock.js
import { getLoggedInUser } from '../modules/user-session.js';
import { apiFetch } from '../modules/api-client.js';
import { periodToCourseKey } from '../modules/grade-weights.js?v=5';

// js/dictate-textarea.js is injected as a separate, non-module <script> by
// loader.js -- dynamically created script tags don't guarantee execution
// order relative to this module script just because loader.js appends them
// first, so poll briefly instead of assuming window.attachDictateToTextarea
// already exists by the time a student opens the clock-out modal.
function attachDictateWhenReady(textareaId, attemptsLeft = 20) {
    const el = document.getElementById(textareaId);
    if (!el) return; // modal already moved on (e.g. re-rendered) -- nothing to attach to
    if (window.attachDictateToTextarea) { window.attachDictateToTextarea(el); return; }
    if (attemptsLeft <= 0) return; // dictate-textarea.js failed to load -- fail silent, typing still works
    setTimeout(() => attachDictateWhenReady(textareaId, attemptsLeft - 1), 150);
}

// Every previous fix here targeted a guessed cause and each one failed for
// some students with zero visible symptom -- there was no way to see what
// was actually throwing. This reports any error, caught or not, straight to
// the server logs (POST /api/client-error-log) so the real failure can be
// read directly. logTimeclockError() is used everywhere this file already
// has a catch block; the two window listeners below catch anything that
// happens outside all of them.
function logTimeclockError(context, err) {
    try {
        const payload = JSON.stringify({
            message: err && err.message ? err.message : String(err),
            stack: err && err.stack ? err.stack : null,
            url: window.location.href,
            student_id: studentData ? studentData.student_id : null,
            context,
            userAgent: navigator.userAgent,
            timestamp: new Date().toISOString()
        });
        // A plain fetch() here (the previous approach, with its own silent
        // .catch(() => {})) reports nothing at all whenever the connection
        // problem it's trying to report is itself what breaks this request
        // too -- confirmed live: two full days of real "can't clock in"
        // reports from students with zero matching entries in this exact
        // log, on every path that's supposed to catch and report exactly
        // this. navigator.sendBeacon queues the request in the browser
        // itself rather than opening a new fetch, so it survives the same
        // spotty-connection moments (and page unloads) that were most
        // likely swallowing the plain fetch attempt. Falls back to fetch
        // only if sendBeacon isn't available at all.
        let queued = false;
        if (navigator.sendBeacon) {
            const blob = new Blob([payload], { type: 'application/json' });
            queued = navigator.sendBeacon('/api/client-error-log', blob);
        }
        if (!queued) {
            fetch('/api/client-error-log', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payload
            }).catch(() => {});
        }
    } catch (e) { /* logging must never itself break the widget */ }
}

window.addEventListener('error', (ev) => {
    logTimeclockError('window.onerror', ev.error || { message: ev.message });
});
window.addEventListener('unhandledrejection', (ev) => {
    logTimeclockError('window.onunhandledrejection', ev.reason);
});

let studentData = null;
let currentQuestion = null;
let currentPromptText = null; // the question/prompt actually shown for the mode in progress (clock-in MC question or clock-out reflection), so it can be saved alongside the answer for the WD daily journal
let bellWindow = null; // { startMs, endMs } for whichever of the student's periods is currently active today, or null
let currentPeriod = null; // which of the student's (possibly multiple) periods bellWindow/getCourseKey resolved to

// checkStatus() gets triggered from four independent places (initial load,
// the 60s recheck interval, the visibilitychange handler, and the manual
// widget-button click) with no coordination between them. Two of those
// firing close together (e.g. the tab regains focus right as the interval
// also ticks, or a student clicks the button while an auto-recheck is
// still in flight) used to run two overlapping async checks that both
// fetched a question and both raced to write the same label/options DOM
// elements -- whichever response arrived second silently won, sometimes
// leaving the modal on a stale or half-written state with no visible
// error. This flag makes a second call while one's already running just
// wait for the in-flight one instead of starting a competing fetch.
let statusCheckPromise = null;
let checkStatusCallId = 0;

// ==============================================================================
// LOCKED POP-UP (teacher 2026-11-13): students clicked away from the once-a-day
// pop-up (or moved to another page before answering) and then had to find the
// button themselves every class. Now, inside the clock-in window (5 min before
// the bell through the end of class) and the clock-out window (5 min before
// the end through 10 min after), the pop-up can't be closed and comes back on
// every page until it's submitted. Never during an open test (checkAutoPopup).
// If loading or saving fails twice on a page, the student can close it; it
// locks again on their next page. A real refusal from the server (e.g. clock-in
// closed) unlocks right away, since there's nothing left to submit.
// ==============================================================================
let tcLock = null;               // 'in' | 'out' while the pop-up is locked open
let tcFailures = 0;              // load/save failures on this page while locked
let tcUnlockedThisPage = false;  // after 2 failures (or a server refusal), don't re-lock until the next page
const CLOCKOUT_LOCK_AFTER_MS = 10 * 60 * 1000;

function setLock(mode) {
    tcLock = mode || null;
    const locked = !!tcLock;
    ['tc-close-x', 'tc-not-now'].forEach(id => document.getElementById(id)?.classList.toggle('d-none', locked));
    const lockNote = document.getElementById('tc-lock-note');
    if (lockNote) {
        lockNote.textContent = tcLock === 'out' ? 'Class is almost over. Clock out to keep using the site.' : 'Clock in to start using the site.';
        lockNote.classList.toggle('d-none', !locked);
    }
}

// A load or save failed. Show Try again; after the second failure on a locked pop-up, let them close it.
function noteFailure() {
    document.getElementById('tc-retry-btn')?.classList.remove('d-none');
    if (!tcLock) return;
    tcFailures++;
    if (tcFailures >= 2) { tcUnlockedThisPage = true; setLock(null); }
}

// Done (saved, or the pulse finished): close the pop-up and refresh the buttons in place. This used to
// reload the page, which is fine for a pop-up a student chose to open but would throw away unsaved work
// (code in the CS editor, a half-written answer) now that the pop-up opens on its own and can't be skipped.
// Messages from a failed or closed try used to be cleared by the page reload; put the box back to normal.
function resetSuccessMsg() {
    const msg = document.getElementById('tc-success-msg');
    if (!msg) return;
    msg.className = 'alert alert-success mt-3 d-none text-center fw-bold';
    msg.textContent = 'Success!';
}

function finishTimeclock() {
    setLock(null);
    tcFailures = 0;
    resetSuccessMsg();
    document.getElementById('tc-retry-btn')?.classList.add('d-none');
    document.getElementById('tc-submit-btn')?.classList.remove('d-none');
    document.getElementById('tc-pulse-step')?.classList.add('d-none');
    document.getElementById('tc-commute-step')?.classList.add('d-none');
    const form = document.getElementById('tc-form');
    if (form) {
        form.classList.remove('d-none');
        form.querySelectorAll('input, textarea, button').forEach(el => { el.disabled = false; });
        form.querySelectorAll('.alert').forEach(el => el.remove()); // the right/wrong panel from the clock-in question
    }
    const modalEl = document.getElementById('timeclock-modal');
    const inst = modalEl && window.bootstrap && bootstrap.Modal.getInstance(modalEl);
    if (inst) inst.hide();
    document.dispatchEvent(new CustomEvent('timeclock:changed'));
    checkStatus();
}

// ==============================================================================
// 1. HELPERS & CONFIGURATION
// ==============================================================================

// Named "local" but was actually computing the UTC calendar date, which for
// any Pacific evening between ~5pm and midnight is already "tomorrow" -- this
// mismatched what the server actually stored clockin rows under (its own
// local date), so students who clocked in during that window would never be
// recognized as already clocked in, and kept getting the clock-IN prompt
// again instead of ever reaching clock-out.
function getLocalTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// ==============================================================================
// AUTO-POPUP: clock-in as soon as the student's period starts, clock-out
// reminder 5 minutes before it ends. Mirrors the day-type resolution already
// used by calendar.js / admin/daily-agenda.html (special-dates.csv + DB
// events, higher-priority event wins on a given date) so this never disagrees
// with what the calendar shows for today.
// ==============================================================================

function parseSpecialDatesCSV(text) {
    const dayTypes = new Map();
    const lines = text.split(/\r?\n/);
    const firstLine = lines.find(l => l.trim());
    const delim = firstLine && firstLine.includes('\t') ? '\t' : ',';
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        if (i === 0 && /^date/i.test(raw.split(delim)[0].trim())) continue;
        const cols = raw.split(delim);
        const date = cols[0]?.trim();
        const type = cols[1]?.trim();
        const description = delim === '\t' ? (cols[2]?.trim() || '') : cols.slice(2).join(',').trim();
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && type) dayTypes.set(date, { type, description });
    }
    return dayTypes;
}

const EVENT_TYPE_PRI = { A: 6, B: 5, C: 4, A_MIN: 3, B_MIN: 2, S: 2, OFF: 1, none: 0 };

function mergeEventIntoDayTypes(dayTypes, ev) {
    const existing = dayTypes.get(ev.event_date);
    if (existing) {
        if ((EVENT_TYPE_PRI[ev.type] ?? 0) > (EVENT_TYPE_PRI[existing.type] ?? 0)) existing.type = ev.type;
    } else {
        dayTypes.set(ev.event_date, { type: ev.type, description: ev.description || '' });
    }
}

// The calendar event type IS the bell_schedule.schedule_type key (S -> 'summer').
function getBellScheduleKey(dayTypes, dateStr) {
    const info = dayTypes.get(dateStr);
    if (!info || info.type === 'OFF' || info.type === 'none') return null;
    const jsDay = new Date(dateStr + 'T00:00:00').getDay();
    if (jsDay === 0 || jsDay === 6) return null;
    if (info.type === 'S') return 'summer';
    // 2-hour delay day: same day type, `<type>_DELAY` bell times (server/tardyLogic.js).
    return info.delayKey || info.type;
}

// A student can be enrolled in more than one of the teacher's periods (e.g.
// dual-enrolled in a WD period and a CS period, or Intervention plus a real
// class) via student_additional_sections. Returns every period code they
// should be checked against, primary first.
async function getAllStudentPeriods() {
    const primary = String(studentData.section_id || '').trim().toUpperCase();
    const periods = primary ? [primary] : [];
    try {
        const res = await fetch(`/api/admin/student-sections?student_id=${encodeURIComponent(studentData.student_id)}`);
        if (res.ok) {
            const extra = await res.json();
            (extra || []).forEach(s => {
                const p = String(s.section_id || '').trim().toUpperCase();
                if (p && !periods.includes(p)) periods.push(p);
            });
        }
    } catch (e) { /* fall back to just the primary period */ }
    return periods;
}

// Resolves today's start/end time (as ms-since-epoch) for whichever of the
// student's periods is actually happening right now -- not just their
// primary section, since a dual-enrolled student's other class may be the
// one currently in session. Also records which period that was in
// currentPeriod, so the clock-in question matches the RIGHT course. Falls
// back to the earliest period that meets today if none is active right
// this moment (keeps things stable for the manual widget/status check).
async function resolveTodaysBellWindow() {
    const periods = await getAllStudentPeriods();
    if (periods.length === 0) return null;

    try {
        const [csvText, eventsData, bellData] = await Promise.all([
            fetch('/special-dates.csv', { cache: 'no-cache' }).then(r => r.ok ? r.text() : '').catch(() => ''),
            fetch('/api/events').then(r => r.ok ? r.json() : { events: [] }).catch(() => ({ events: [] })),
            fetch('/api/bell-schedule').then(r => r.ok ? r.json() : { schedule: [] }).catch(() => ({ schedule: [] })),
        ]);

        const dayTypes = parseSpecialDatesCSV(csvText);
        (eventsData.events || []).forEach(ev => mergeEventIntoDayTypes(dayTypes, ev));
        (bellData.delays || []).forEach(d => {
            const info = dayTypes.get(d);
            if (info && (bellData.schedule || []).some(r => r.schedule_type === `${info.type}_DELAY`)) info.delayKey = `${info.type}_DELAY`;
        });

        const todayStr = getLocalTodayStr();
        const scheduleKey = getBellScheduleKey(dayTypes, todayStr);
        if (!scheduleKey) return null; // no school today (weekend/off/unscheduled)

        // Most students have a bare period code ("A1", "B4"), but a legacy
        // subset (mostly WD1/WD2) still carry a compound section_id like
        // "WD1-B4" -- an exact match against bell_schedule.period_label (which
        // only ever has bare codes) silently finds nothing for them. Fall back
        // to a substring match on the same period code, same convention
        // periodToCourseKey() already uses for course resolution.
        const schedule = bellData.schedule || [];
        const now = new Date();
        const nowMs = now.getTime();

        const windows = periods.map(period => {
            const row = schedule.find(r => r.schedule_type === scheduleKey && r.period_label === period)
                || schedule.find(r => r.schedule_type === scheduleKey && period.includes(r.period_label));
            if (!row) return null;
            const [startH, startM] = row.start_time.split(':').map(Number);
            const [endH, endM] = row.end_time.split(':').map(Number);
            const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startH, startM, 0);
            const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endH, endM, 0);
            return { period, startMs: start.getTime(), endMs: end.getTime() };
        }).filter(Boolean);

        if (windows.length === 0) return null; // none of this student's periods meet on today's day type

        const active = windows.find(w => nowMs >= w.startMs && nowMs <= w.endMs);
        let chosen = active || windows.sort((a, b) => a.startMs - b.startMs)[0];

        // A dual-enrolled student who never clocked out of an earlier period
        // today otherwise gets silently abandoned the moment their next
        // period becomes "active" -- everything below is scoped to whichever
        // period this function picks, so an unfinished earlier clock-out
        // would never be checked again. Finish that first: if any already-
        // ended period today still shows mode 'out' (clocked in, never out),
        // resolve to that period instead until it's actually completed.
        const pastEnded = windows.filter(w => nowMs > w.endMs).sort((a, b) => b.endMs - a.endMs);
        for (const w of pastEnded) {
            try {
                const res = await fetch(`/api/timeclock/status?student_id=${encodeURIComponent(studentData.student_id)}&period=${encodeURIComponent(w.period)}`);
                if (!res.ok) continue;
                const data = await res.json();
                const mode = data.mode || (data.type === 'out' ? 'done' : data.type === 'in' ? 'out' : 'in');
                if (mode === 'out') { chosen = w; break; }
            } catch (e) { /* ignore this period, keep the normal fallback */ }
        }

        currentPeriod = chosen.period;
        return { startMs: chosen.startMs, endMs: chosen.endMs };
    } catch (e) {
        console.error('[timeclock] Could not resolve today\'s bell window:', e);
        logTimeclockError('resolveTodaysBellWindow', e);
        return null;
    }
}

// Clears any leftover .modal-backdrop element and body scroll-lock classes
// that Bootstrap can strand behind if a show() call ever lands while a
// previous hide() fade transition hasn't fully finished yet. This modal is
// re-triggered very often -- auto-popup on load, every 60s recheck, every
// tab-refocus, every manual click -- so that race is not a rare edge case
// here, it's routine. Once it happens, the modal is technically "shown" in
// Bootstrap's internal state but paints behind/under the stale backdrop
// with zero visible result and no console error -- from the student's side
// that's just "clicking the timeclock button does nothing," and it was
// confirmed to accumulate across a single class period for a large share
// of a room (25 clocked in, only 15 auto-prompted to clock out) once enough
// show/hide cycles had happened. Called proactively via the modal's own
// 'hidden.bs.modal' event the instant a close transition genuinely
// finishes, not just reactively before the next show -- that's what keeps
// this from ever accumulating in the first place, instead of only papering
// over it for the next call.
function cleanupStrayModalState() {
    document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
    document.body.classList.remove('modal-open');
    document.body.style.removeProperty('overflow');
    document.body.style.removeProperty('padding-right');
}

// bootstrap.bundle.js is loaded as a plain global from its own <script> tag,
// not an ES module import -- unlike this file's actual imports (apiFetch,
// getLoggedInUser, etc.), which the module system guarantees are resolved
// before any of this file's own code runs, nothing guarantees `bootstrap`
// itself is already defined by the moment a click fires, especially on a
// fully cold load (confirmed live: a guest profile with zero cache produced
// "button clicked, nothing happens at all," which is exactly what a bare
// `bootstrap.Modal...` reference throws on if that global isn't ready yet).
// Poll briefly instead of assuming it's there.
function waitForBootstrap(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
        if (window.bootstrap && window.bootstrap.Modal) { resolve(); return; }
        const start = Date.now();
        const check = () => {
            if (window.bootstrap && window.bootstrap.Modal) { resolve(); return; }
            if (Date.now() - start > timeoutMs) { reject(new Error('bootstrap.bundle.js did not load in time')); return; }
            setTimeout(check, 100);
        };
        check();
    });
}

async function openTimeclockModal(locked = false) {
    const modalEl = document.getElementById('timeclock-modal');
    if (!modalEl) return;
    await waitForBootstrap();
    // A locked pop-up needs a static backdrop (no click-outside close) and no Esc. Bootstrap reads those
    // options only when the instance is created, so swap the instance when the kind changes while hidden.
    const isShown = modalEl.classList.contains('show');
    let inst = bootstrap.Modal.getInstance(modalEl);
    if (inst && inst.__tcLocked !== locked && !isShown) { inst.dispose(); inst = null; }
    if (!inst) {
        inst = new bootstrap.Modal(modalEl, locked ? { backdrop: 'static', keyboard: false } : {});
        inst.__tcLocked = locked;
    }
    if (locked) setLock(window.timeclock.currentMode);
    else if (!isShown) setLock(null);
    // Previously checked our own `.show()` CSS class as a manual "already
    // open" guard -- if that class and Bootstrap's actual internal state
    // ever fell out of sync (e.g. the auto-popup and a manual click both
    // touching the same modal around the same moment), every click after
    // that silently no-opped forever with no visible error, since the guard
    // returned early without ever calling .show() again. Bootstrap's own
    // getOrCreateInstance().show() already no-ops safely on an
    // already-shown modal using its own internal _isShown state, so let it
    // handle that instead of tracking it ourselves.
    //
    // Belt-and-suspenders alongside the 'hidden.bs.modal' listener below:
    // if the modal isn't currently shown, clear any stray backdrop/body-lock
    // state one more time right before asking Bootstrap to show it fresh.
    if (!modalEl.classList.contains('show')) cleanupStrayModalState();
    // Exam pages treat any visibilitychange as a possible click-out and can
    // auto-submit the test (see examLogicWD.js/examLogicCS.js setupTabLockdown).
    // This modal is an in-page overlay, not a real navigation, but it's
    // flagged here anyway so the exam lockdown never counts it against the
    // student if a browser fires visibilitychange around the modal/backdrop.
    window.__timeclockModalOpen = true;
    inst.show();
}

// Runs on load and on a 60s interval. Auto-opens the timeclock modal exactly
// once per mode per day — once dismissed, the floating widget button is still
// there for the student to finish it manually, but we don't keep yanking it
// back open every minute.
//
// Flags are scoped by student_id, not just date: sessionStorage is shared by
// every login that happens in the same browser tab, and school computers get
// reused across periods without the tab ever closing. A date-only flag meant
// whichever student's popup fired first that day silently suppressed it for
// every student after them on the same machine — hitting later periods
// (B6, B8...) far more than earlier ones simply by being later in the day.
// Flags are scoped by period too, not just student+date: a dual-enrolled
// student attends two genuinely separate class periods today, each with
// its own clock-in/out event, so each period's popup needs to be able to
// fire independently instead of one suppressing the other.
//
// The clock-out window is open-ended on the far side (no upper bound --
// checked below) since recording a late clock-out is still meaningful.
// Clock-in is deliberately NOT open-ended: it closes at bellWindow.endMs
// (checked in checkAutoPopup below, and enforced again server-side in
// checkStatusInner's "today's class has ended" message) because clocking
// in for a period that's already over doesn't mean anything. The 60s
// interval only fires reliably while the tab is in the foreground --
// browsers throttle timers in background tabs, which is exactly the kind
// of thing a student with several tabs open runs into constantly. A
// narrow window meant that if their tab wasn't focused at the precise
// moment, the check ran late, the window had already closed, and the
// popup silently never fired for the rest of the day. Better to prompt
// late (still accurate -- the recorded clock time reflects when they
// actually responded) than not at all. The once-per-day flag still
// prevents it from repeating once shown.
// 40-hour week (from 1/5/2027, server/lib/workWeek.js): an 85-minute class is two 8-hour workdays.
// Halfway through, students clock out (no reflection) and clock right back in (no question); the
// server sends the times as statusData.workday { days, start, end, halfway } and which half it is.
function tcNowMinutes() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
function tcHm(s) { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + m; }
function tcTime12(s) { const [h, m] = String(s).split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`; }
function tcIsHalfwayOut(statusData) {
    const w = statusData && statusData.workday;
    return !!(w && w.days === 2 && w.halfway && statusData.half !== 2 && tcNowMinutes() < tcHm(w.end) - 5);
}
// Shows the halfway clock-out or the clock-back-in form. Returns true when it did.
function renderWorkdayForm(mode, statusData, label, optsContainer, btn) {
    const w = statusData && statusData.workday;
    if (!w) return false;
    if (mode === 'in' && statusData.half === 2) {
        currentQuestion = null;
        currentPromptText = 'Clock back in for workday 2';
        label.innerHTML = `Workday 2<span class="d-block small text-muted fw-normal mt-1">Clock back in for the second half of class (${tcTime12(w.halfway)}–${tcTime12(w.end)}). No question this time.</span>`;
        optsContainer.innerHTML = `<input type="hidden" id="tc-in-fallback" value="Second half">`;
        btn.innerText = 'Clock Back In';
        return true;
    }
    if (mode === 'out' && tcIsHalfwayOut(statusData)) {
        currentPromptText = 'Halfway clock-out';
        label.innerHTML = `Halfway: workday 1 is done<span class="d-block small text-muted fw-normal mt-1">Clock out at ${tcTime12(w.halfway)}, then clock right back in for workday 2. Each half is one 8-hour workday on your paycheck, and each on-time punch earns the on-time bonus.</span>`;
        optsContainer.innerHTML = `<input type="hidden" id="tc-out-answer" value="Halfway">`;
        btn.innerText = 'Clock Out (halfway)';
        btn.disabled = false;
        return true;
    }
    return false;
}

function checkAutoPopup() {
    // A prior fix stopped the auto-popup's visibilitychange from being
    // miscounted as a tab-switch violation (window.__timeclockModalOpen,
    // checked in examLogicWD.js/examLogicCS.js's setupTabLockdown) -- but
    // that only protected the SCORE. The popup still visually covered an
    // active test, which is disruptive on its own and is what actually
    // reads as "getting kicked out of the test" to a student, regardless
    // of whether anything ended up counted against them. Skipping the
    // popup entirely while a test is active defers it instead: the once-
    // per-day sessionStorage flag below is only set once this function
    // actually proceeds, so the very next 60s recheck after the student
    // submits picks the reminder back up rather than losing it for the day.
    if (window.examIsActive) return;
    if (!bellWindow || !window.timeclock || !studentData) return;
    const now = Date.now();
    const mode = window.timeclock.currentMode;
    const todayStr = getLocalTodayStr();
    const who = studentData.student_id;
    const wherePeriod = currentPeriod || 'na';

    // Locked windows: comes back on every page until submitted (see setLock above). Not once a day.
    const lockIn = mode === 'in' && !window.timeclock.closed
        && now >= (bellWindow.startMs - 5 * 60 * 1000) && now <= bellWindow.endMs;
    const lockOut = mode === 'out'
        && now >= (bellWindow.endMs - 5 * 60 * 1000) && now <= bellWindow.endMs + CLOCKOUT_LOCK_AFTER_MS;
    if ((lockIn || lockOut) && !tcUnlockedThisPage) {
        const modalEl = document.getElementById('timeclock-modal');
        if (tcLock && modalEl && modalEl.classList.contains('show')) return; // already locked open
        openTimeclockModal(true).catch(e => { console.error('Timeclock locked pop-up error:', e); logTimeclockError('checkAutoPopup:lock', e); });
        return;
    }

    // 40-hour week: at the halfway point of an 85-minute class, pop up the halfway clock-out once
    const tw = window.timeclock.workday;
    if (mode === 'out' && tw && tw.days === 2 && tw.halfway && window.timeclock.half !== 2
        && tcNowMinutes() >= tcHm(tw.halfway) - 1 && tcNowMinutes() < tcHm(tw.end) - 5) {
        const flag = `tc_auto_shown_half_${who}_${wherePeriod}_${todayStr}`;
        if (!sessionStorage.getItem(flag)) {
            sessionStorage.setItem(flag, '1');
            openTimeclockModal().catch(e => { console.error('Timeclock halfway pop-up error:', e); logTimeclockError('checkAutoPopup:half', e); });
        }
        return;
    }

    // Clock-in opens 5 min before the bell and closes at the end of class --
    // it doesn't stay open indefinitely like clock-out does, since clocking
    // in after class is over doesn't mean anything.
    if (mode === 'in' && now >= (bellWindow.startMs - 5 * 60 * 1000) && now <= bellWindow.endMs) {
        const flag = `tc_auto_shown_in_${who}_${wherePeriod}_${todayStr}`;
        if (!sessionStorage.getItem(flag)) {
            sessionStorage.setItem(flag, '1');
            openTimeclockModal().catch(e => { console.error('Timeclock auto-popup error:', e); logTimeclockError('checkAutoPopup:in', e); });
        }
    } else if (mode === 'out' && now >= (bellWindow.endMs - 5 * 60 * 1000)) {
        const flag = `tc_auto_shown_out_${who}_${wherePeriod}_${todayStr}`;
        if (!sessionStorage.getItem(flag)) {
            sessionStorage.setItem(flag, '1');
            openTimeclockModal().catch(e => { console.error('Timeclock auto-popup error:', e); logTimeclockError('checkAutoPopup:out', e); });
        }
    }
}

// Resolves 'CS', 'WD1', or 'WD2' for whichever of the student's periods is
// currently active (set by resolveTodaysBellWindow) -- not just their
// primary section, so a dual-enrolled student sees the question for the
// class actually happening right now, not always their primary one.
function getCourseKey() {
    // Demo visitor logins sit in DEMO-A1/DEMO-B2/DEMO-A3 (teacher 12/3), which no course map
    // knows, so they fell back to 'CS' and the WD2 demo got a CS chapter question on 12/3
    // instead of the Workplace Readiness one. A demo section asks what its real class asks.
    const period = String(currentPeriod || studentData.section_id || '').replace(/^DEMO-/i, '');
    return periodToCourseKey(period) || 'CS';
}

// ==============================================================================
// 2. CORE LOGIC
// ==============================================================================

async function initTimeclock() {
    // Get student data from our shared session module
    studentData = getLoggedInUser();
    if (!studentData) return;

    // Teachers browse student pages too (loader.js shows them every student
    // nav menu so they can demo tools live) -- don't pop the timeclock for them.
    const isTeacher = studentData.role === 'admin' || studentData.section_id === 'Teacher'
        || String(studentData.username || '').includes('damiller');
    if (isTeacher) return;

    injectTimeclockUI();

    // Resolve which period is currently active BEFORE the first status
    // check, so a dual-enrolled student's clock-in question is scoped to
    // the right course from the very first render, not just after the
    // first 60s refresh tick.
    //
    // A whole class logging in within the same few seconds (start of
    // period) is exactly when a fetch inside resolveTodaysBellWindow() is
    // most likely to hiccup from network congestion -- each individual
    // fetch already falls back gracefully on its own, but if enough of
    // them fail at once the window resolves to null with no popup and no
    // visible error, recovering only on the next 60s tick. Retry a few
    // times, a few seconds apart, right at load so this recovers in
    // seconds instead of possibly up to a minute.
    bellWindow = await resolveTodaysBellWindow();
    for (let attempt = 0; !bellWindow && attempt < 4; attempt++) {
        await new Promise(r => setTimeout(r, 4000));
        bellWindow = await resolveTodaysBellWindow();
    }
    await checkStatus();
    checkAutoPopup();

    const recheck = async () => {
        const modalEl = document.getElementById('timeclock-modal');
        if (modalEl && modalEl.classList.contains('show')) return; // don't disrupt an in-progress submission
        bellWindow = await resolveTodaysBellWindow(); // re-resolve each tick: which period is "current" changes across the day
        await checkStatus();
        checkAutoPopup();
    };

    setInterval(recheck, 60 * 1000);

    // Browsers throttle setInterval in background tabs, so a student who
    // switches back to this tab could otherwise wait a while for the next
    // (possibly delayed) tick before getting a check that's actually due
    // right now. Re-check immediately the moment the tab becomes visible
    // again instead of waiting on the interval to catch up.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') recheck();
    });
}

// Public entry point -- every caller (initial load, the 60s interval, the
// visibility handler, the button click) goes through here. If a check is
// already running, piggyback on that same promise instead of starting a
// second overlapping one.
function checkStatus() {
    if (statusCheckPromise) return statusCheckPromise;
    statusCheckPromise = checkStatusInner().finally(() => { statusCheckPromise = null; });
    return statusCheckPromise;
}

async function checkStatusInner() {
    if (!studentData) return;

    // Tags this specific call so its DOM writes can be thrown away if a
    // newer call finishes first -- belt-and-suspenders alongside the
    // single-flight guard above, in case a caller ever bypasses checkStatus()
    // and calls this directly.
    const callId = ++checkStatusCallId;

    try {
        // Using our shared apiFetch module
        const periodParam = currentPeriod ? `&period=${encodeURIComponent(currentPeriod)}` : '';
        const statusData = await apiFetch(`/api/timeclock/status?student_id=${studentData.student_id}${periodParam}`);
        if (callId !== checkStatusCallId) return; // a newer check has since started; this response is stale

        const label = document.getElementById('tc-question-label');
        const optsContainer = document.getElementById('tc-options-container');
        const btn = document.getElementById('tc-submit-btn');

        // Normalize mode: API returns raw 'type' field ('in'/'out') or {mode} if already normalized
        const mode = statusData.mode || (statusData.type === 'out' ? 'done' : statusData.type === 'in' ? 'out' : 'in');
        window.timeclock.currentMode = mode;
        window.timeclock.workday = statusData.workday || null;
        window.timeclock.half = statusData.half || 1;
        window.timeclock.closed = !!statusData.closed; // clock-in closed for today: never lock the pop-up over a form they can't submit
        document.getElementById('tc-retry-btn')?.classList.add('d-none');
        document.getElementById('tc-submit-btn')?.classList.remove('d-none');

        if (mode === 'done') {
            document.getElementById('tc-form').style.display = 'none';
            document.getElementById('tc-success-msg').classList.remove('d-none');
            return;
        }

        // Clock-in only stays available through the end of that period --
        // once it's over, there's nothing meaningful to clock in for anymore.
        // The server says so too (statusData.closed), including on a day this
        // period doesn't meet; a missed clock-in can't be made up.
        if (mode === 'in' && (statusData.closed || (bellWindow && Date.now() > bellWindow.endMs))) {
            document.getElementById('tc-form').style.display = 'none';
            const successMsg = document.getElementById('tc-success-msg');
            successMsg.classList.remove('d-none', 'alert-success');
            successMsg.classList.add('alert-secondary');
            successMsg.textContent = statusData.closed || "Today's class has ended, so clock-in is closed. See you next class!";
            return;
        }

        if (renderWorkdayForm(mode, statusData, label, optsContainer, btn)) return;

        if (mode === 'in') {
            const category = `${getCourseKey()}_IN`;

            // Clock-in is always a real multiple-choice question -- WD1/WD2/AS
            // pull from the Workplace Readiness MC bank, CS from its chapter
            // test bank -- never a manually-typed question.
            currentQuestion = await apiFetch(`/api/timeclock/question?type=${category}`);
            if (callId !== checkStatusCallId) return; // superseded while this fetch was in flight

            label.innerHTML = `<span class="d-block small text-muted fw-normal mb-1">${currentQuestion.chapterLabel || ''}</span>${currentQuestion.question_text}`;
            currentPromptText = currentQuestion.question_text; // so the WD journal write on submit has the actual question asked

            if (currentQuestion.unavailable) {
                optsContainer.innerHTML = `<input type="hidden" id="tc-in-fallback" value="N/A - no question bank available">`;
            } else {
                optsContainer.innerHTML = (currentQuestion.options || []).map((opt, i) => `
                    <div class="form-check mb-2">
                        <input class="form-check-input" type="radio" name="tc-radio" value="${(opt || '').replace(/"/g, '&quot;')}" id="opt${i}" required>
                        <label class="form-check-label" for="opt${i}">${opt}</label>
                    </div>
                `).join('');
            }
            btn.innerText = "Submit & Clock In";
        }
        else if (mode === 'out') {
            const category = getCourseKey();
            const promptData = await apiFetch(`/api/timeclock/reflection-prompt?type=${category}&student_id=${encodeURIComponent(studentData.student_id)}`);
            if (callId !== checkStatusCallId) return; // superseded while this fetch was in flight
            currentPromptText = promptData.prompt_text;
            label.innerText = promptData.prompt_text;
            optsContainer.innerHTML = `<textarea id="tc-out-answer" class="form-control" rows="3" required></textarea>`;
            attachDictateWhenReady('tc-out-answer');
            btn.innerText = "Submit & Clock Out";
            btn.disabled = false;
        }
    } catch (e) {
        console.error("Timeclock check status error:", e);
        logTimeclockError('checkStatusInner', e);
        // Previously silent -- if this background check is what the
        // auto-popup ends up displaying (checkAutoPopup reads
        // window.timeclock.currentMode, which is already set by this point,
        // and can still open the modal even though the question/prompt
        // fetch below it just failed), a blank or stale modal was exactly
        // as confusing to a student as no popup at all. Leave a visible,
        // actionable message instead -- the widget button now has its own
        // fully independent retry path (handleManualOpen) that doesn't share
        // whatever just failed here.
        const label = document.getElementById('tc-question-label');
        const optsContainer = document.getElementById('tc-options-container');
        if (label) label.innerText = "Something went wrong loading the timeclock. Click Try again.";
        if (optsContainer) optsContainer.innerHTML = '';
        document.getElementById('tc-submit-btn')?.classList.add('d-none');
        noteFailure();
    }
}

function escapeHtmlTc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function handleTimeclockSubmit(e) {
    e.preventDefault();
    const mode = window.timeclock.currentMode;
    let answer = "";
    let isCorrect = null; // null = no gradable question (e.g. question bank empty); true/false once a real question was answered

    if (mode === 'in') {
        const fallback = document.getElementById('tc-in-fallback');
        if (fallback) {
            answer = fallback.value;
        } else {
            const checked = document.querySelector('input[name="tc-radio"]:checked');
            if (!checked) return;
            answer = checked.value;

            // Used to append a human-readable "Correct"/"Incorrect" note onto
            // `answer` here for the feedback modal below -- except that modal
            // (showTimeclockAnswerFeedback) already gets everything it shows
            // from currentQuestion/isCorrect directly, never from `answer`.
            // The appended text only ever mattered for server-side grading,
            // where it broke it: /api/timeclock/save re-verifies the answer
            // itself with an exact string match against the canonical correct
            // answer, so the moment this text got appended, that match could
            // never succeed again -- every WD1/WD2/AS student who chose
            // correctly was still scored as wrong, system-wide, every day
            // this ran. `answer` now stays exactly what was clicked.
            if (currentQuestion?.correct_answer) {
                isCorrect = checked.value === currentQuestion.correct_answer;
            }
        }
    } else {
        answer = document.getElementById('tc-out-answer').value;
    }

    // A gradable clock-in question used to just save and reload with no
    // indication of right/wrong until a student dug up their own shift log
    // later -- they asked to know right then, and if they missed it, WHY
    // the real answer is correct, not just told what it was. Reflection
    // (clock-out) answers have no "correct" concept, so they save straight
    // through same as before.
    if (mode === 'in' && isCorrect !== null) {
        showTimeclockAnswerFeedback(isCorrect, currentQuestion?.correct_answer, currentQuestion?.explanation, () => {
            finalizeTimeclockSubmit(mode, answer, isCorrect);
        });
        return;
    }

    await finalizeTimeclockSubmit(mode, answer, isCorrect);
}

function showTimeclockAnswerFeedback(isCorrect, correctAnswer, explanation, onContinue) {
    const form = document.getElementById('tc-form');
    if (!form) { onContinue(); return; }
    form.querySelectorAll('input, textarea, button').forEach(el => el.disabled = true);

    const panel = document.createElement('div');
    panel.className = `alert ${isCorrect ? 'alert-success' : 'alert-danger'} mt-3`;
    panel.innerHTML = isCorrect
        ? `<div class="fw-bold mb-1"><i class="fas fa-check-circle me-1"></i>Correct!</div>`
        : `<div class="fw-bold mb-1"><i class="fas fa-times-circle me-1"></i>Not quite.</div>
           <div class="mb-1">The correct answer was: <strong>${escapeHtmlTc(correctAnswer)}</strong></div>
           ${explanation ? `<div class="small">${escapeHtmlTc(explanation)}</div>` : ''}`;
    const continueBtn = document.createElement('button');
    continueBtn.type = 'button';
    continueBtn.className = 'btn btn-primary w-100 fw-bold py-2 mt-2';
    continueBtn.textContent = 'Continue';
    continueBtn.addEventListener('click', () => {
        continueBtn.disabled = true;
        continueBtn.textContent = 'Saving...';
        onContinue();
    });
    panel.appendChild(continueBtn);
    form.appendChild(panel);
}

async function finalizeTimeclockSubmit(mode, answer, isCorrect) {
    try {
        await apiFetch('/api/timeclock/save', {
            method: 'POST',
            body: JSON.stringify({
                student_id: studentData.student_id,
                section_id: currentPeriod || studentData.section_id,
                mode: mode,
                answer: answer,
                is_correct: isCorrect,
                prompt: currentPromptText
            })
        });
        // Clocking out is the one moment every student already passes
        // through, which is exactly why the Weekly Pulse lives here instead
        // of on a page students would have to remember to visit. It's a
        // genuinely separate, anonymous submission (see submitPulseStep) --
        // the clock-out itself has already fully succeeded by this point
        // either way, so a skipped or failed pulse never blocks it.
        // "Weekly" means Thursday/Friday only, not every single clock-out --
        // same plain getDay() idiom already used for day gating elsewhere
        // (server/routes/timeclock.js, server/helpers.js's testing-window check).
        const dow = new Date().getDay(); // 0=Sun..6=Sat
        const halfwayPunch = answer === 'Halfway' || answer === 'Second half';   // 40-hour week: the halfway clock-out and clock-back-in
        if (mode === 'out' && !halfwayPunch && (dow === 4 || dow === 5)) { setLock(null); showPulseStep(); return; } // saved: the pulse can be skipped
        if (mode === 'in' && !halfwayPunch && await showCommuteStep()) return; // its Continue button finishes the clock-in
        if (mode === 'out' && answer === 'Halfway') {
            // Straight into workday 2: reopen the pop-up as the clock-back-in once it has closed
            finishTimeclock();
            await checkStatus();
            setTimeout(() => openTimeclockModal().catch(err => logTimeclockError('halfway:reopen', err)), 450);
            return;
        }
        finishTimeclock();
    } catch (e) {
        console.error("Timeclock submit error:", e); logTimeclockError('handleTimeclockSubmit', e);
        // Never leave the student on "Saving..." with nothing happening: show
        // why (the server's own words, e.g. clock-in closed), or that it didn't save.
        const form = document.getElementById('tc-form'), msg = document.getElementById('tc-success-msg');
        // The server's refusals (clockinClosed in server/routes/timeclock.js) all end "can't be made up";
        // anything else (Wi-Fi, a 500, an expired login) is worth another try.
        const refused = /can't be made up/i.test(e.message || '');
        if (form && msg) {
            form.style.display = 'none';
            msg.classList.remove('d-none', 'alert-success');
            msg.classList.add('alert-warning');
            msg.textContent = refused ? e.message : "That didn't save. Click Try again, or tell your teacher.";
        }
        if (refused) { tcUnlockedThisPage = true; setLock(null); } // nothing left to submit today
        else noteFailure();
    }
}

// Getting to work (teacher 2026-12-03, students asked for it): right after a Web Design clock-in, the
// student picks how they got to work, and The Paycheck charges it once a day -- gas for their own vehicle
// (the real weekly U.S. gas price), a $0.50 bus pass, a taxi (double the gas), or a ride that's random.
// The rules and prices live in server/routes/budgetGame.js. Returns false when there's nothing to show
// (another class, already picked today, or the request failed), so the clock-in just finishes as before.
async function showCommuteStep() {
    if (!['WD1', 'WD2', 'AS'].includes(getCourseKey())) return false;
    const period = currentPeriod || studentData.section_id;
    let data;
    try {
        data = await Promise.race([
            apiFetch(`/api/student/budget-game/commute?student_id=${encodeURIComponent(studentData.student_id)}&period=${encodeURIComponent(period)}`),
            new Promise((_, reject) => setTimeout(() => reject(new Error('commute options timed out')), 8000))
        ]);
    } catch (e) { logTimeclockError('showCommuteStep', e); return false; }
    const step = document.getElementById('tc-commute-step');
    if (!data || !data.show || !step) return false;

    // A required step: nothing closes the pop-up until they pick (finishTimeclock unlocks it)
    tcLock = tcLock || 'in';
    ['tc-close-x', 'tc-not-now'].forEach(id => document.getElementById(id)?.classList.add('d-none'));
    document.getElementById('tc-lock-note')?.classList.add('d-none');
    document.getElementById('tc-form')?.classList.add('d-none');
    document.getElementById('tc-success-msg')?.classList.add('d-none');

    const money = n => (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2);
    const gas = data.gas || {};
    const weekNote = gas.week ? ` (U.S. average, week of ${new Date(gas.week + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})` : '';
    document.getElementById('tc-commute-gas').textContent =
        `Gas this week: $${Number(gas.price || 0).toFixed(3)} a gallon${weekNote}. Your checking: ${money(data.checking || 0)}. It comes out of The Paycheck.`;
    const icons = { drive: 'fa-car-side', bus: 'fa-bus', taxi: 'fa-taxi', ride: 'fa-people-arrows' };
    const box = document.getElementById('tc-commute-options');
    // A choice can be blocked by unpaid bills (canceled insurance: no driving; phone shut off: no ride)
    box.innerHTML = data.options.map((o, i) => `
        <button type="button" class="btn ${o.disabled ? 'btn-outline-secondary' : 'btn-outline-primary'} text-start py-2 tc-commute-btn" data-i="${i}"${o.disabled ? ' disabled' : ''}>
            <span class="fw-bold"><i class="fas ${o.disabled ? 'fa-ban' : (icons[o.mode] || 'fa-route')} me-2"></i>${escapeHtmlTc(o.label)}</span>
            <span class="float-end fw-bold">${o.disabled ? '' : o.cost === null ? '?' : money(o.cost)}</span>
            <span class="d-block small ${o.disabled ? 'text-danger' : 'text-muted'}">${escapeHtmlTc(o.math || '')}</span>
        </button>`).join('');
    if (!data.options.some(o => o.mode === 'drive')) {
        box.insertAdjacentHTML('beforeend', '<p class="small text-muted mb-0">No car yet? You can buy one at the Mall in The Paycheck. Then you pay for gas instead.</p>');
    }
    const result = document.getElementById('tc-commute-result');
    const cont = document.getElementById('tc-commute-continue');
    result.className = 'alert alert-info mt-3 mb-0 d-none';
    cont.classList.add('d-none');
    cont.onclick = () => finishTimeclock();
    box.querySelectorAll('.tc-commute-btn').forEach(btn => btn.addEventListener('click', async () => {
        const o = data.options[Number(btn.dataset.i)];
        box.querySelectorAll('button').forEach(b => { b.disabled = true; });
        btn.classList.replace('btn-outline-primary', 'btn-primary');
        try {
            const r = await apiFetch('/api/student/budget-game/commute', {
                method: 'POST',
                body: JSON.stringify({ student_id: studentData.student_id, period, mode: o.mode, vehicle_id: o.vehicle_id || null })
            });
            result.textContent = `${r.message} Checking is now ${money(r.checking)}.`;
            if (r.checking < 0) result.classList.replace('alert-info', 'alert-warning');
        } catch (e) {
            logTimeclockError('submitCommute', e);
            result.className = 'alert alert-warning mt-3 mb-0';
            result.textContent = /already picked/i.test(e.message || '') ? e.message : "That didn't save, but you're clocked in.";
        }
        result.classList.remove('d-none');
        cont.classList.remove('d-none');
    }));
    step.classList.remove('d-none');
    return true;
}

// Monday of the current week, as a plain YYYY-MM-DD string -- never a
// precise timestamp. This is the only thing that ties a pulse response to
// "when," and it's coarse on purpose: with a handful of students in a
// class, a real timestamp (down to the second) would let submission order
// re-identify who said what.
function getPulseWeekStr() {
    const d = new Date();
    const day = d.getDay(); // 0=Sun..6=Sat
    const diffToMonday = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diffToMonday);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let selectedPulseFeeling = null;

function showPulseStep() {
    const form = document.getElementById('tc-form');
    const pulseStep = document.getElementById('tc-pulse-step');
    const successMsg = document.getElementById('tc-success-msg');
    if (!pulseStep) { finishTimeclock(); return; } // defensive -- never strand a student on a broken step
    if (form) form.classList.add('d-none');
    if (successMsg) successMsg.classList.add('d-none');
    pulseStep.classList.remove('d-none');
    selectedPulseFeeling = null;
    pulseStep.querySelectorAll('.tc-pulse-feel-btn').forEach(b => b.classList.remove('btn-primary', 'text-white'));
}

function initPulseStep() {
    const pulseStep = document.getElementById('tc-pulse-step');
    if (!pulseStep) return;
    pulseStep.querySelectorAll('.tc-pulse-feel-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            selectedPulseFeeling = btn.dataset.feeling;
            pulseStep.querySelectorAll('.tc-pulse-feel-btn').forEach(b => {
                b.classList.remove('btn-primary', 'text-white');
                b.classList.add('btn-outline-secondary');
            });
            btn.classList.remove('btn-outline-secondary');
            btn.classList.add('btn-primary', 'text-white');
        });
    });
    document.getElementById('tc-pulse-skip-btn')?.addEventListener('click', () => finishTimeclock());
    document.getElementById('tc-pulse-submit-btn')?.addEventListener('click', submitPulseStep);
}

async function submitPulseStep() {
    const submitBtn = document.getElementById('tc-pulse-submit-btn');
    if (submitBtn) submitBtn.disabled = true;
    try {
        // Deliberately no student_id, name, or anything else identifying in
        // this payload -- even though this runs inside an already-logged-in
        // session, the pulse itself stays as anonymous as the two standalone
        // survey forms.
        if (selectedPulseFeeling) {
            await apiFetch('/api/survey/pulse/submit', {
                method: 'POST',
                body: JSON.stringify({
                    week: getPulseWeekStr(),
                    section: currentPeriod || studentData.section_id,
                    feeling: selectedPulseFeeling,
                    unsure_text: document.getElementById('tc-pulse-unsure')?.value?.trim() || '',
                    need_text: document.getElementById('tc-pulse-need')?.value?.trim() || '',
                    other_text: document.getElementById('tc-pulse-other')?.value?.trim() || ''
                })
            });
        }
    } catch (e) {
        console.error('Pulse submit error:', e);
        logTimeclockError('submitPulseStep', e);
    } finally {
        if (submitBtn) submitBtn.disabled = false;
        finishTimeclock();
    }
}

function injectTimeclockUI() {
    if (document.getElementById('tc-widget')) return;
    const uiHtml = `
    <div id="tc-widget" class="position-fixed bottom-0 end-0 m-4 z-3 d-flex gap-2">
        <button class="btn btn-success shadow-lg rounded-pill px-4 py-3" id="tc-clockin-btn">Clock In</button>
        <button class="btn btn-dark shadow-lg rounded-pill px-4 py-3" id="tc-clockout-btn">Clock Out</button>
    </div>
    <div class="modal fade" id="timeclock-modal" tabindex="-1" aria-hidden="true">
        <div class="modal-dialog modal-dialog-centered">
            <div class="modal-content shadow-lg border-0">
                <div class="modal-header bg-primary text-white">
                    <h5 class="modal-title">Employee Timecard</h5>
                    <button type="button" id="tc-close-x" class="btn-close btn-close-white" data-bs-dismiss="modal" aria-label="Close"></button>
                </div>
                <div class="modal-body bg-light p-4">
                    <div id="tc-status-badge" class="badge bg-secondary mb-3 w-100 py-2">STATUS: IDLE</div>
                    <p id="tc-lock-note" class="small fw-bold text-primary mb-3 d-none"></p>
                    <form id="tc-form">
                        <h6 id="tc-question-label" class="fw-bold text-dark mb-3"></h6>
                        <div id="tc-options-container" class="mb-4"></div>
                        <button type="submit" id="tc-submit-btn" class="btn btn-primary w-100 fw-bold py-3">Submit</button>
                        <button type="button" id="tc-not-now" class="btn btn-link w-100 mt-2 text-muted" data-bs-dismiss="modal">Not right now</button>
                    </form>
                    <div id="tc-pulse-step" class="d-none">
                        <h6 class="fw-bold text-dark mb-1">Friday Pulse</h6>
                        <p class="text-muted small mb-3">Two minutes before you go. No name, no grade — this is how your teacher finds out what to fix before next class. Skip anything you do not want to answer.</p>
                        <div class="mb-3">
                            <div class="fw-bold small mb-2">1. This week I felt…</div>
                            <div id="tc-pulse-feeling" class="d-grid gap-2" style="grid-template-columns: repeat(2, 1fr); display: grid;" role="radiogroup" aria-label="This week I felt">
                                <button type="button" class="btn btn-outline-secondary py-3 fw-bold tc-pulse-feel-btn" data-feeling="Lost">Lost</button>
                                <button type="button" class="btn btn-outline-secondary py-3 fw-bold tc-pulse-feel-btn" data-feeling="Behind">Behind</button>
                                <button type="button" class="btn btn-outline-secondary py-3 fw-bold tc-pulse-feel-btn" data-feeling="Steady">Steady</button>
                                <button type="button" class="btn btn-outline-secondary py-3 fw-bold tc-pulse-feel-btn" data-feeling="Ahead">Ahead</button>
                            </div>
                        </div>
                        <div class="mb-3">
                            <label for="tc-pulse-unsure" class="fw-bold small mb-1">2. The thing I am least sure about right now</label>
                            <textarea id="tc-pulse-unsure" class="form-control" rows="2" placeholder="A skill, a project step, an assignment — whatever is fuzziest."></textarea>
                        </div>
                        <div class="mb-3">
                            <label for="tc-pulse-need" class="fw-bold small mb-1">3. What I need from you next week</label>
                            <textarea id="tc-pulse-need" class="form-control" rows="2" placeholder="More time on… / show us again how to… / check my…"></textarea>
                        </div>
                        <div class="mb-3">
                            <label for="tc-pulse-other" class="fw-bold small mb-1">4. Anything else <span class="fw-normal text-muted">(optional)</span></label>
                            <textarea id="tc-pulse-other" class="form-control" rows="2"></textarea>
                        </div>
                        <button type="button" id="tc-pulse-submit-btn" class="btn btn-primary w-100 fw-bold py-3">Submit my pulse</button>
                        <button type="button" id="tc-pulse-skip-btn" class="btn btn-link w-100 mt-2 text-muted">Skip for now</button>
                        <p class="text-muted small mt-3 mb-0">No name is attached to this. Your teacher sees the week's responses together, not who sent which one.</p>
                    </div>
                    <div id="tc-commute-step" class="d-none">
                        <h6 class="fw-bold text-dark mb-1">How did you get to work today?</h6>
                        <p id="tc-commute-gas" class="text-muted small mb-3"></p>
                        <div id="tc-commute-options" class="d-grid gap-2"></div>
                        <div id="tc-commute-result" class="alert alert-info mt-3 mb-0 d-none"></div>
                        <button type="button" id="tc-commute-continue" class="btn btn-primary w-100 fw-bold py-2 mt-2 d-none">Continue</button>
                    </div>
                    <div id="tc-success-msg" class="alert alert-success mt-3 d-none text-center fw-bold">Success!</div>
                    <button type="button" id="tc-retry-btn" class="btn btn-warning w-100 fw-bold py-2 mt-2 d-none">Try again</button>
                </div>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', uiHtml);
    document.getElementById('tc-form').addEventListener('submit', handleTimeclockSubmit);
    // Bootstrap fires this the instant its own hide transition genuinely
    // finishes -- cleaning up here, not just before the next show(), is what
    // stops stray backdrop/body-lock state from ever accumulating across a
    // class period's worth of auto-popups, rechecks, and clicks.
    document.getElementById('timeclock-modal').addEventListener('hidden.bs.modal', cleanupStrayModalState);
    document.getElementById('timeclock-modal').addEventListener('hidden.bs.modal', () => { window.__timeclockModalOpen = false; });
    // While locked, nothing closes it (static backdrop and no Esc cover clicks and keys; this covers anything else).
    document.getElementById('timeclock-modal').addEventListener('hide.bs.modal', e => { if (tcLock) e.preventDefault(); });
    document.getElementById('tc-retry-btn').addEventListener('click', () => {
        handleManualOpen(window.timeclock.currentMode === 'out' ? 'out' : 'in');
    });
    document.getElementById('tc-clockin-btn').addEventListener('click', () => handleManualOpen('in'));
    document.getElementById('tc-clockout-btn').addEventListener('click', () => handleManualOpen('out'));
    initPulseStep();
}

// The manual button has to work unconditionally: a student called out of
// class early needs to be able to clock out right then, not wait for the
// "5 minutes before period end" auto-popup window; a student walking in
// late still needs to be able to clock in even though they missed the
// on-time window; and a click before or after the normal period entirely
// (an aide covering a different block, a make-up session) still needs to
// do something instead of nothing. Previously this routed through the same
// checkStatus()/checkStatusInner() pipeline the auto-popup and 60s recheck
// use -- sharing that path meant a click could silently no-op if another
// call's staleness token (checkStatusCallId) or the mode==='in'-past-
// bellWindow.endMs early return happened to apply, with zero visible
// feedback. Confirmed live: half of B6 had the server correctly reporting
// mode:'in' on every single status check, but the client never even
// attempted the follow-up question fetch -- some exception was being
// swallowed by the shared path's single catch-all with no visible sign of
// failure. This handler is fully self-contained (no bellWindow gate, no
// staleness token, no dependency on the interval/auto-popup state) and
// always leaves the student looking at real content or a visible error
// message -- never nothing.
// forcedMode is which button the student actually clicked ('in' or 'out'),
// now that Clock In and Clock Out are two separate always-visible buttons
// instead of one button whose meaning was inferred from server state. The
// server's real status is still fetched and is still the source of truth
// for what's actually allowed -- a student clicking "Clock In" a second
// time, or "Clock Out" before ever clocking in, gets a clear explanation
// instead of the wrong flow silently proceeding.
async function handleManualOpen(forcedMode) {
    const modalEl = document.getElementById('timeclock-modal');
    const label = document.getElementById('tc-question-label');
    const optsContainer = document.getElementById('tc-options-container');
    const btn = document.getElementById('tc-submit-btn');
    const form = document.getElementById('tc-form');
    const successMsg = document.getElementById('tc-success-msg');
    const clockInBtn = document.getElementById('tc-clockin-btn');
    const clockOutBtn = document.getElementById('tc-clockout-btn');
    const clickedBtn = forcedMode === 'out' ? clockOutBtn : clockInBtn;
    if (!modalEl || !label || !optsContainer || !btn || !form || !successMsg) {
        logTimeclockError('handleManualOpen:missingDom', {
            message: `required DOM element missing: modal=${!!modalEl} label=${!!label} opts=${!!optsContainer} btn=${!!btn} form=${!!form} success=${!!successMsg}`
        });
        return;
    }

    form.style.display = '';
    resetSuccessMsg();
    document.getElementById('tc-retry-btn')?.classList.add('d-none');
    label.innerText = 'Loading...';
    optsContainer.innerHTML = '';
    btn.classList.remove('d-none');
    btn.disabled = true;
    btn.innerText = 'Loading...';
    [clockInBtn, clockOutBtn].forEach(b => {
        if (!b) return;
        b.innerText = b === clockInBtn ? 'Clock In' : 'Clock Out';
        b.classList.remove('btn-danger');
        b.classList.add(b === clockInBtn ? 'btn-success' : 'btn-dark');
    });

    try {
        await openTimeclockModal();
    } catch (e) {
        // The modal itself couldn't open -- almost certainly
        // bootstrap.bundle.js hadn't finished loading yet. There's nowhere
        // inside a still-hidden modal to show that, so fall back to the one
        // element guaranteed visible without Bootstrap at all: the floating
        // button itself, with plain DOM/CSS changes that need nothing but
        // the browser's own rendering.
        console.error('Timeclock modal failed to open:', e);
        logTimeclockError('handleManualOpen:openModal', e);
        if (clickedBtn) {
            clickedBtn.innerText = (forcedMode === 'out' ? 'Clock Out' : 'Clock In') + ' (tap to retry)';
            clickedBtn.classList.add('btn-danger');
            clickedBtn.classList.remove('btn-success', 'btn-dark');
        }
        return;
    }

    try {
        const periodParam = currentPeriod ? `&period=${encodeURIComponent(currentPeriod)}` : '';
        const statusData = await apiFetch(`/api/timeclock/status?student_id=${studentData.student_id}${periodParam}`);
        const mode = statusData.mode || (statusData.type === 'out' ? 'done' : statusData.type === 'in' ? 'out' : 'in');
        window.timeclock.currentMode = mode;
        window.timeclock.workday = statusData.workday || null;
        window.timeclock.half = statusData.half || 1;

        if (mode === 'done') {
            form.style.display = 'none';
            successMsg.classList.remove('d-none');
            return;
        }

        // The button clicked doesn't match what the server says is actually
        // next -- tell the student plainly instead of either silently
        // no-oping or letting a mismatched submission through.
        if (mode !== forcedMode) {
            form.style.display = 'none';
            successMsg.classList.remove('d-none');
            successMsg.textContent = forcedMode === 'in'
                ? "You're already clocked in. Click Clock Out when you're ready to leave."
                : "You haven't clocked in yet. Click Clock In first.";
            return;
        }

        // Closed for today (class ended, or this period doesn't meet today):
        // the server refuses it, so say so before asking the question.
        if (mode === 'in' && statusData.closed) {
            form.style.display = 'none';
            successMsg.classList.remove('d-none', 'alert-success');
            successMsg.classList.add('alert-secondary');
            successMsg.textContent = statusData.closed;
            return;
        }

        if (renderWorkdayForm(mode, statusData, label, optsContainer, btn)) return;

        if (mode === 'in') {
            const category = `${getCourseKey()}_IN`;
            currentQuestion = await apiFetch(`/api/timeclock/question?type=${category}`);
            label.innerHTML = `<span class="d-block small text-muted fw-normal mb-1">${currentQuestion.chapterLabel || ''}</span>${currentQuestion.question_text}`;
            currentPromptText = currentQuestion.question_text; // so the WD journal write on submit has the actual question asked
            if (currentQuestion.unavailable) {
                optsContainer.innerHTML = `<input type="hidden" id="tc-in-fallback" value="N/A - no question bank available">`;
            } else {
                optsContainer.innerHTML = (currentQuestion.options || []).map((opt, i) => `
                    <div class="form-check mb-2">
                        <input class="form-check-input" type="radio" name="tc-radio" value="${(opt || '').replace(/"/g, '&quot;')}" id="opt${i}" required>
                        <label class="form-check-label" for="opt${i}">${opt}</label>
                    </div>
                `).join('');
            }
            btn.innerText = 'Submit & Clock In';
        } else if (mode === 'out') {
            const category = getCourseKey();
            const promptData = await apiFetch(`/api/timeclock/reflection-prompt?type=${category}&student_id=${encodeURIComponent(studentData.student_id)}`);
            currentPromptText = promptData.prompt_text;
            label.innerText = promptData.prompt_text;
            optsContainer.innerHTML = `<textarea id="tc-out-answer" class="form-control" rows="3" required></textarea>`;
            attachDictateWhenReady('tc-out-answer');
            btn.innerText = 'Submit & Clock Out';
        }
    } catch (e) {
        console.error('Timeclock manual open error:', e);
        logTimeclockError('handleManualOpen:fetch', e);
        label.innerText = "Something went wrong loading the timeclock. Click Try again, or tell your teacher if it keeps happening.";
        optsContainer.innerHTML = '';
        btn.classList.add('d-none'); // its old "Retry" label submitted an empty form; Try again below reloads it
        noteFailure();
    } finally {
        btn.disabled = false;
    }
}

// Preserve the global namespace for other scripts
window.timeclock = { currentMode: "idle" };

// This file is injected dynamically by loader.js (document.createElement +
// appendChild), not declared in the page's own markup -- a dynamically
// inserted script doesn't block DOMContentLoaded, so by the time this file
// finishes downloading and running, that event may have ALREADY fired
// (timing depends on the page's own size/complexity and network speed,
// which is exactly why this looked "random": it worked on slower/heavier
// pages that hadn't finished parsing yet, and silently never ran at all on
// faster/simpler ones). A DOMContentLoaded listener registered after the
// event already happened never fires, so BOTH the auto-popup and the
// manual widget button silently never appeared for those students. Same
// readyState check loader.js itself already uses for this exact reason.
if (document.readyState === 'loading') {
    document.addEventListener("DOMContentLoaded", initTimeclock);
} else {
    initTimeclock();
}