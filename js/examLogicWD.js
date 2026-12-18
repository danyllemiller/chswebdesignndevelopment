// /js/examLogicWD.js
/**
 * WEB DESIGN CHAPTER EXAM ENGINE (PROCTOR EDITION)
 * Uses MariaDB API + auth-guard.js. Mirrors js/examLogicCS.js's structure
 * (attempt limit, cooldown, tab lockdown, keep-highest grading) but pulls
 * from wd_questions by chapter, with a cumulative review slice from the
 * course's earlier chapters (same 5%-per-chapter formula as CS; see initExam)
 * and no unit-prerequisite gating.
 *
 * Semester finals (exams/wd1-final-exam.html, exams/wd2-final-exam.html) use the
 * same engine with config.finalMix (questions per chapter), config.examId and
 * config.timeLimitMinutes: no pre-work lock, one attempt (the teacher's daily
 * code unlocks another), and a countdown that auto-submits at 0:00.
 *
 * Pre-assessments (pre-assessments/<chapter page>.html) use it too, with config.pretest
 * (teacher 2026-12-07: "all pre-tests should be just as difficult as the actual chapter or
 * unit test"). Same question draw as the chapter's test page (same questionTypes, cumulative
 * review, section coverage), but: one attempt, no pre-work lock or school-hours gate, and it
 * saves the two pre-test columns -- "ChN Pre-Assessment [15 pts]" (completion, 10/10) and
 * "...-Score" (accuracy out of 10) -- instead of "ChN-Exam". Every pretest change below is
 * behind examConfig.pretest, so the real tests run exactly as before.
 */

const ENABLE_ATTEMPT_LIMIT = true;   // true = limit to 3 attempts, false = unlimited
const ENABLE_COOLDOWN = true;        // true = 45-min block after submit, false = no block
const ENABLE_WORKSHEET = true;       // true = show side-by-side notebook, false = quiz only
const MAX_ATTEMPTS = 3;
const COOLDOWN_MINUTES = 45;

const libs = [
    { id: 'jspdf-lib', src: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js' },
    { id: 'pdf-lib', src: 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js' }
];

libs.forEach(lib => {
    if (!document.getElementById(lib.id)) {
        const s = document.createElement('script');
        s.id = lib.id;
        s.src = lib.src;
        s.async = false;
        document.head.appendChild(s);
    }
});

const customStyle = document.createElement('style');
customStyle.innerHTML = `
    @media print {
        body * { visibility: hidden; }
        #exam-container, #exam-container * { visibility: visible; }
        #exam-container { position: absolute; left: 0; top: 0; width: 100%; }
        .no-print { display: none !important; }
        .review-section { max-height: none !important; overflow: visible !important; }
        .card { border: 1px solid #000 !important; shadow: none !important; }
    }

    .review-section { max-height: none !important; overflow: visible !important; height: auto !important; }

    #dac-modal-overlay {
        position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        background: rgba(0,0,0,0.7); display: none; z-index: 10000;
        align-items: center; justify-content: center;
        backdrop-filter: blur(4px);
    }
    .dac-modal-content {
        background: white; padding: 30px; border-radius: 12px;
        max-width: 500px; width: 90%; text-align: center;
        box-shadow: 0 20px 50px rgba(0,0,0,0.4); border: 3px solid var(--primary-color);
    }

    .badge-platinum {
        background: linear-gradient(135deg, #e5e5e5 0%, #ffffff 50%, #e5e5e5 100%) !important;
        color: #495057 !important; border: 2px solid #ced4da !important;
        box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    .badge-gold {
        background: linear-gradient(135deg, #ffd700 0%, #ffeb73 50%, #daa520 100%) !important;
        color: #664d03 !important; border: 2px solid #ffc107 !important;
        box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    .badge-silver {
        background: linear-gradient(135deg, #c0c0c0 0%, #e8e8e8 50%, #a9a9a9 100%) !important;
        color: #495057 !important; border: 2px solid #adb5bd !important;
        box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }

    .dac-modal-content.urgent {
        border: 5px solid #dc3545 !important;
        animation: dacUrgentPulse 0.9s ease-in-out infinite;
    }
    .dac-modal-content.urgent #dac-modal-title {
        color: #dc3545 !important; font-size: 1.9rem;
    }
    .dac-modal-content.urgent #dac-modal-body {
        font-size: 1.3rem !important; font-weight: 700; color: #212529 !important;
    }
    @keyframes dacUrgentPulse {
        0%, 100% { box-shadow: 0 0 0 6px rgba(220,53,69,.3), 0 20px 50px rgba(0,0,0,.5); }
        50%      { box-shadow: 0 0 0 16px rgba(220,53,69,.05), 0 20px 50px rgba(0,0,0,.5); }
    }
`;
document.head.appendChild(customStyle);

function injectModals() {
    if (document.getElementById('dac-modal-overlay')) return;
    const modalHtml = `
        <div id="dac-modal-overlay">
            <div class="dac-modal-content">
                <h3 id="dac-modal-title" class="fw-bold text-primary mb-3"></h3>
                <p id="dac-modal-body" class="mb-4 text-muted" style="font-size: 1.1rem; line-height: 1.5;"></p>
                <div id="dac-modal-footer" class="d-flex justify-content-center gap-3">
                    <button id="dac-modal-cancel" class="btn btn-outline-secondary px-4">Cancel</button>
                    <button id="dac-modal-confirm" class="btn btn-primary px-4 fw-bold">Submit Assessment</button>
                </div>
            </div>
        </div>`;
    if (document.body) {
        document.body.insertAdjacentHTML('beforeend', modalHtml);
    } else {
        document.addEventListener('DOMContentLoaded', () => document.body.insertAdjacentHTML('beforeend', modalHtml));
    }
}
injectModals();

function showDacConfirm(title, body, onConfirm, opts = {}) {
    injectModals();
    const overlay = document.getElementById('dac-modal-overlay');
    const titleEl = document.getElementById('dac-modal-title');
    const bodyEl = document.getElementById('dac-modal-body');
    const confirmBtn = document.getElementById('dac-modal-confirm');
    const cancelBtn = document.getElementById('dac-modal-cancel');

    titleEl.innerText = title;
    bodyEl.innerText = body;
    cancelBtn.style.display = 'inline-block';
    cancelBtn.innerText = opts.cancelText || "Cancel";
    confirmBtn.innerText = opts.confirmText || "Submit Assessment";
    overlay.style.display = 'flex';

    confirmBtn.onclick = () => { overlay.style.display = 'none'; onConfirm(); };
    cancelBtn.onclick = () => { overlay.style.display = 'none'; if (opts.onCancel) opts.onCancel(); };
}

function showDacAlert(title, body, opts = {}) {
    injectModals();
    const overlay = document.getElementById('dac-modal-overlay');
    const content = overlay.querySelector('.dac-modal-content');
    const titleEl = document.getElementById('dac-modal-title');
    const bodyEl = document.getElementById('dac-modal-body');
    const confirmBtn = document.getElementById('dac-modal-confirm');
    const cancelBtn = document.getElementById('dac-modal-cancel');

    titleEl.innerText = title;
    bodyEl.innerText = body;
    cancelBtn.style.display = 'none';
    confirmBtn.innerText = "OK";
    content.classList.toggle('urgent', !!opts.urgent);
    overlay.style.display = 'flex';

    confirmBtn.onclick = () => { overlay.style.display = 'none'; };
}

function waitForAuth(timeout = 8000) {
    return new Promise((resolve) => {
        if (window.dacAuthData) { resolve(window.dacAuthData); return; }
        const handler = () => { resolve(window.dacAuthData); };
        document.addEventListener('authComplete', handler, { once: true });
        setTimeout(() => {
            document.removeEventListener('authComplete', handler);
            resolve({ isAuthenticated: false, isTeacher: false });
        }, timeout);
    });
}

let examQuestions = [];
let userAnswers = {};
let flaggedQuestions = {}; // { [questionIndex]: true } -- questions the student marked to revisit
let currentIndex = 0;
let fName = "Unverified";
let lName = "";
let sClass = "N/A";
let studentId = "";
let chapterTitle = "";
let examIsActive = false;
let examProgressId = "";
let currentChapter = 1;
// Chapter numbers students see come from js/wd-chapters.js (new 8 + 8 order, 12/2026).
// currentChapter stays the INTERNAL id (Advanced HTML = 20) so exam ids and the question bank don't change.
function wdInfo(id) { const W = globalThis.WD_CHAPTERS; return (W && W.fromId(id)) || null; }
function wdNum(id) { const c = wdInfo(id); return c ? c.num : id; }

// Logged-out safeguard (js/exam-session-guard.js, 12/11): if the server stops
// knowing who the student is mid-test, stop and have them log back in
// instead of letting every save -- including the final score -- be refused.
const sessionGuardReady = (function loadSessionGuard() {
    if (window.ExamSessionGuard) return Promise.resolve(window.ExamSessionGuard);
    return new Promise(resolve => {
        const s = document.createElement('script');
        s.src = '/js/exam-session-guard.js?v=2';
        s.onload = () => resolve(window.ExamSessionGuard || null);
        s.onerror = () => resolve(null);
        document.head.appendChild(s);
    });
})();
function studentDisplayName() { return `${fName || ''} ${lName || ''}`.trim(); }
async function guardEnsureLoggedIn(context) {
    const g = await sessionGuardReady;
    if (g && studentId) await g.ensure(studentId, studentDisplayName(), context);
}
async function guardWaitForLogin(context) {
    const g = await sessionGuardReady;
    if (g && studentId) await g.waitForLogin(studentId, studentDisplayName(), context);
}
let examConfig = {};      // the page's initExam config
let examKey = "";         // gradebook exam_id: "Ch4-Exam", or the page's examId for a final
let timerStartedAt = 0;   // timed finals: when this attempt's clock started (ms)
let timerInterval = null;
let timerWarned = false;

const COOLDOWN_MS = COOLDOWN_MINUTES * 60 * 1000;
let attemptCount = 0;
let lastSubmissionTime = 0;

function getAttemptKey() {
    return `examAttempts_${studentId}_${examProgressId}`;
}

function loadAttemptData() {
    try {
        const attemptData = JSON.parse(localStorage.getItem(getAttemptKey()) || '{}');
        attemptCount = attemptData.count || 0;
        lastSubmissionTime = attemptData.lastSubmission || 0;
    } catch(e) {
        attemptCount = 0;
        lastSubmissionTime = 0;
    }
}

function saveAttemptData() {
    try {
        localStorage.setItem(getAttemptKey(), JSON.stringify({
            count: attemptCount,
            lastSubmission: lastSubmissionTime
        }));
    } catch(e) {
        console.warn("Could not save attempt data:", e);
    }
}

function canTakeExam() {
    if (ENABLE_ATTEMPT_LIMIT && attemptCount >= MAX_ATTEMPTS) {
        return { allowed: false, reason: 'attempts', message: `You have reached the maximum of ${MAX_ATTEMPTS} attempts for this exam.` };
    }
    if (ENABLE_COOLDOWN) {
        const timeSinceSubmission = Date.now() - lastSubmissionTime;
        if (lastSubmissionTime > 0 && timeSinceSubmission < COOLDOWN_MS) {
            const remainingMinutes = Math.ceil((COOLDOWN_MS - timeSinceSubmission) / 60000);
            return {
                allowed: false,
                reason: 'cooldown',
                message: `You must wait ${remainingMinutes} minute(s) before retaking this exam.`,
                remainingMs: COOLDOWN_MS - timeSinceSubmission
            };
        }
    }
    return { allowed: true };
}

// The teacher's daily code is checked on the server
// (/api/exam/verify-daily-code, server/lib/dailyCode.js). Its formula used to
// live right here in the browser, where any student could read it.
async function verifyDailyCode(code) {
    try {
        const res = await fetch('/api/exam/verify-daily-code', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
        });
        const data = await res.json().catch(() => ({}));
        return !!data.ok;
    } catch (e) { return false; }
}

function showCooldownMessage(remainingMs) {
    const container = document.getElementById('exam-container');
    if (!container) return;
    const cooldownEndTime = lastSubmissionTime + COOLDOWN_MS;
    container.innerHTML = `
        <div class="alert alert-warning text-center shadow">
            <h4 class="fw-bold text-warning"><i class="fas fa-clock"></i> Cooldown Period</h4>
            <p>You recently submitted this exam. You must wait before retaking it.</p>
            <div class="display-4 my-4 fw-bold text-primary" id="cooldown-countdown"><strong>--:--</strong></div>
            <p class="small text-muted">This page will automatically refresh when the cooldown ends.</p>
            <a href="#" id="override-toggle-link" class="small text-muted">Override</a>
            <div id="override-box" class="d-none mt-2">
                <div class="input-group input-group-sm mx-auto" style="max-width: 220px;">
                    <input type="password" id="override-code-input" class="form-control text-center" maxlength="6" inputmode="numeric" autocomplete="one-time-code" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore aria-label="Teacher code">
                    <button class="btn btn-outline-secondary" id="override-submit-btn">Go</button>
                </div>
            </div>
        </div>`;
    document.getElementById('override-toggle-link')?.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('override-box')?.classList.remove('d-none');
        document.getElementById('override-code-input')?.focus();
    });
    document.getElementById('override-submit-btn')?.addEventListener('click', async () => {
        const input = document.getElementById('override-code-input');
        if (input && await verifyDailyCode(input.value.trim())) {
            lastSubmissionTime = 0;
            saveAttemptData();
            window.location.reload();
        } else if (input) {
            input.value = '';
            input.placeholder = 'Try again';
        }
    });
    document.getElementById('override-code-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); document.getElementById('override-submit-btn')?.click(); }
    });
    const updateCountdown = () => {
        const remaining = cooldownEndTime - Date.now();
        if (remaining <= 0) { window.location.reload(); return; }
        const mins = Math.floor(remaining / 60000);
        const secs = Math.floor((remaining % 60000) / 1000);
        const countdownEl = document.getElementById('cooldown-countdown');
        if (countdownEl) countdownEl.innerHTML = `<strong>${mins}:${secs.toString().padStart(2, '0')}</strong>`;
        requestAnimationFrame(updateCountdown);
    };
    requestAnimationFrame(updateCountdown);
}

function showAttemptLimitMessage() {
    const container = document.getElementById('exam-container');
    if (!container) return;
    container.innerHTML = `
        <div class="alert alert-danger text-center shadow">
            <h4 class="fw-bold text-danger"><i class="fas fa-ban"></i> Maximum Attempts Reached</h4>
            <p>You have used all ${MAX_ATTEMPTS} attempts for this exam.</p>
            <p class="small text-muted">Please contact your instructor if you need to retake this assessment.</p>
            <a href="/student" class="btn btn-primary mt-3">Return to Student Portal</a>
        </div>`;
}

async function fetchExamQuestionsFromAPI(chapterNum) {
    try {
        const response = await fetch(`/api/wd-exam-questions?chapter=${chapterNum}`);
        if (!response.ok) throw new Error('Failed to fetch questions: ' + response.status);
        const data = await response.json();
        return data.questions || [];
    } catch (e) {
        console.error("[examLogicWD] Exception fetching questions:", e.message);
        return [];
    }
}

async function fetchMatchingQuestionsFromAPI(chapterNum) {
    try {
        const response = await fetch(`/api/wd-exam-matching?chapter=${chapterNum}`);
        if (!response.ok) throw new Error('Failed to fetch matching questions: ' + response.status);
        const data = await response.json();
        return data.questions || [];
    } catch (e) {
        console.error("[examLogicWD] Exception fetching matching questions:", e.message);
        return [];
    }
}

async function fetchImageLabelingQuestionsFromAPI(chapterNum) {
    try {
        const response = await fetch(`/api/wd-exam-image-labeling?chapter=${chapterNum}`);
        if (!response.ok) throw new Error('Failed to fetch image labeling questions: ' + response.status);
        const data = await response.json();
        return data.questions || [];
    } catch (e) {
        console.error("[examLogicWD] Exception fetching image labeling questions:", e.message);
        return [];
    }
}

let tabSwitchCount = 0;
let tabLockdownActive = false;

let serverFeedback = [];
let finalScore = 0;
let finalTotal = 0;
let finalPercentage = 0;

function escapeHtml(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// For text dropped into a single-quoted JS string literal inside an inline
// on*="..." attribute (e.g. ondrop="matchDrop(event, '${...}')"). The
// browser HTML-decodes the attribute value before handing it to the JS
// engine, so escapeHtml()'s &#039; comes back out as a bare ' -- running
// escapeHtml() first (as this used to) leaves nothing for a later
// .replace(/'/g, "\\'") to find, and any item/target text with a real
// apostrophe (e.g. "the website's address") silently breaks the handler's
// JS syntax, killing drag-and-drop for that one card with no visible
// error. Escaping backslash+quote for JS *before* the HTML-entity pass
// keeps the backslash-quote intact through HTML decoding instead.
function escapeForJsAttr(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Single source of truth for "what did the student answer, and was it
// right" -- used by the score tally, the on-screen review, the PDF report,
// and the missed-questions capture, so the four can never drift apart on
// what counts as correct again. (A past bug had the PDF report inferring
// correctness from "does a hint exist" instead of comparing the actual
// answer, which showed every question as CORRECT regardless of the real
// answer -- three/four separately-maintained copies of this exact logic is
// exactly how that kind of bug happens.)
function gradeQuestion(q, answer) {
    if (q.type === 'matching') {
        const answers = answer || {};
        const truePairs = q.pairs || [];
        const correctPairs = truePairs.filter(p => answers[p.item] === p.target).length;
        return {
            studentChoice: truePairs.length > 0 ? `${correctPairs} of ${truePairs.length} matched correctly` : 'Unanswered',
            isCorrect: truePairs.length > 0 && correctPairs === truePairs.length,
            partialCredit: truePairs.length > 0 ? correctPairs / truePairs.length : 0
        };
    }
    if (q.type === 'image_label') {
        const answers = answer || {};
        const trueZones = q.answerZones || [];
        const correctZones = trueZones.filter(z => answers[z.key] === z.label).length;
        return {
            studentChoice: trueZones.length > 0 ? `${correctZones} of ${trueZones.length} labeled correctly` : 'Unanswered',
            isCorrect: trueZones.length > 0 && correctZones === trueZones.length,
            partialCredit: trueZones.length > 0 ? correctZones / trueZones.length : 0
        };
    }
    const isAnswered = answer !== undefined && q.options && q.options.length > 0;
    const studentChoice = isAnswered ? q.options[answer] : 'Unanswered';
    const correctAnswer = q.answer || (q.options ? q.options[0] : '');
    const isCorrect = isAnswered && studentChoice.toLowerCase().trim() === correctAnswer.toLowerCase().trim();
    return { studentChoice, isCorrect, partialCredit: isCorrect ? 1 : 0, isAnswered };
}

function enableAntiCheat() {
    document.addEventListener('contextmenu', event => event.preventDefault());
    document.addEventListener('keydown', (e) => {
        if (e.key === 'F12' || (e.ctrlKey && e.shiftKey) || (e.metaKey && e.altKey)) e.preventDefault();
    });
    const style = document.createElement('style');
    style.innerHTML = `body { -webkit-user-select: none; -moz-user-select: none; -ms-user-select: none; user-select: none; }`;
    document.head.appendChild(style);
}
enableAntiCheat();

function setupTabLockdown() {
    if (tabLockdownActive) return;
    tabLockdownActive = true;
    document.addEventListener('visibilitychange', () => {
        if (window.__timeclockModalOpen) return;
        if (window.__examReloginOpen) return;   // away logging back in (js/exam-session-guard.js), not cheating
        if (examIsActive && document.visibilityState === 'hidden') {
            tabSwitchCount++;
            if (tabSwitchCount === 1) {
                showDacAlert(
                    "⚠️ SECURITY WARNING",
                    "You have switched tabs or left the exam window. This is your ONLY warning. If you leave the exam screen again, your test will be automatically submitted with your current score.",
                    { urgent: true }
                );
            } else if (tabSwitchCount >= 2) {
                examIsActive = false;
                window.examIsActive = false;
                showDacAlert(
                    "🚨 SECURITY VIOLATION",
                    "You left the exam screen multiple times. Your exam has been locked and submitted automatically."
                );
                processSubmission();
            }
        }
    });
}

function shuffleArray(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

// Picks `count` questions from `pool`, guaranteeing at least one question
// from every distinct `section` tag present before filling the rest
// randomly -- so no attempt can skip an entire topic area of the chapter.
// Falls back to plain random selection for any chapter whose questions have
// no section tag yet (see ch1-ch2-question-sections.sql), so every chapter
// besides 1 and 2 keeps today's exact behavior until it's tagged too.
// One chapter taught from more than one question bank (Chapter 16 = Databases + Emerging Tech): split `count`
// evenly between the banks (an odd one goes to a random bank), keep each bank's own section coverage, and fill
// any bank that runs short from the others.
function pickAcrossBanks(pool, count, banks) {
    const want = banks.map(() => Math.floor(count / banks.length));
    shuffleArray(banks.map((_, i) => i)).slice(0, count % banks.length).forEach(i => { want[i]++; });
    const picked = [];
    banks.forEach((b, i) => picked.push(...pickWithSectionCoverage(pool.filter(q => q._bank === b), want[i])));
    if (picked.length < count) {
        const taken = new Set(picked.map(q => q._bank + ':' + q.id));
        picked.push(...shuffleArray(pool.filter(q => !taken.has(q._bank + ':' + q.id))).slice(0, count - picked.length));
    }
    return shuffleArray(picked.slice(0, count));
}

function pickWithSectionCoverage(pool, count) {
    const sections = [...new Set(pool.map(q => q.section).filter(Boolean))];
    if (sections.length === 0) {
        return shuffleArray(pool).slice(0, count);
    }
    const bySection = {};
    sections.forEach(s => { bySection[s] = shuffleArray(pool.filter(q => q.section === s)); });

    const picked = [];
    const pickedIds = new Set();
    // One guaranteed pick per section first, in random section order so no
    // section is systematically favored when count < sections.length.
    shuffleArray(sections).forEach(s => {
        if (picked.length >= count) return;
        const q = bySection[s][0];
        if (q && !pickedIds.has(q.id)) { picked.push(q); pickedIds.add(q.id); }
    });

    // Fill remaining slots from whatever's left in the whole pool.
    if (picked.length < count) {
        const remaining = shuffleArray(pool.filter(q => !pickedIds.has(q.id)));
        picked.push(...remaining.slice(0, count - picked.length));
    }

    return shuffleArray(picked.slice(0, count));
}

// Semester final: finalMix = [{ chapter, mc, tf }, ...] -- that many MC and T/F
// from each chapter (teacher 2026-11-12: "100 question final", even split by
// chapter). A chapter short on one type gives its slots to leftovers from the
// other chapters so the test still reaches its full length.
async function buildFinalQuestions(finalMix) {
    const pools = await Promise.all(finalMix.map(m => fetchExamQuestionsFromAPI(m.chapter)));
    const picked = [];
    const leftovers = [];
    finalMix.forEach((m, i) => {
        const mc = shuffleArray(pools[i].filter(q => q.type === 'mc' || !q.type));
        const tf = shuffleArray(pools[i].filter(q => q.type === 'tf'));
        const mcPick = pickWithSectionCoverage(mc, m.mc || 0);
        const mcIds = new Set(mcPick.map(q => q.id));
        picked.push(...mcPick, ...tf.slice(0, m.tf || 0));
        leftovers.push(...mc.filter(q => !mcIds.has(q.id)), ...tf.slice(m.tf || 0));
    });
    const target = finalMix.reduce((sum, m) => sum + (m.mc || 0) + (m.tf || 0), 0);
    if (picked.length < target) picked.push(...shuffleArray(leftovers).slice(0, target - picked.length));
    return shuffleArray(picked);
}

// WD2 semester final (teacher 12/15): NOCTI-style. noctiMix = [{ chapters, areas, n }, ...] -- n multiple-choice
// questions from those chapters that js/nocti-areas.js tags to one of those NOCTI areas (questions it tags
// null, like careers or canvas physics, are never drawn). A short group borrows from the leftovers.
// noctiMix groups: { chapters, areas (optional), n, type: 'mc' (default) | 'tf' | 'matching', exclude: [ids] }.
// Every question must tag to a NOCTI area (js/nocti-areas.js); matching sets are tagged from their prompt + pairs.
// Teacher 12/15: the final mixes types like the chapter tests (multiple choice, true/false, matching).
async function buildNoctiQuestions(noctiMix) {
    const typeOf = g => g.type || 'mc';
    const chapters = [...new Set(noctiMix.filter(g => typeOf(g) !== 'matching').flatMap(g => g.chapters))];
    const matchChapters = [...new Set(noctiMix.filter(g => typeOf(g) === 'matching').flatMap(g => g.chapters))];
    const [pools, matchPools] = await Promise.all([
        Promise.all(chapters.map(ch => fetchExamQuestionsFromAPI(ch))),
        Promise.all(matchChapters.map(ch => fetchMatchingQuestionsFromAPI(ch)))
    ]);
    const areaFor = (window.NOCTI_AREAS && window.NOCTI_AREAS.areaFor) || (() => null);
    const all = [];
    pools.forEach((pool, i) => pool.forEach(q => {
        const type = q.type || 'mc';
        if (type !== 'mc' && type !== 'tf') return;
        const chNum = Number(q.chapter != null ? q.chapter : chapters[i]);
        const area = areaFor({ chapter_number: chNum, section: q.section || '', question_text: q.question || '', correct_answer: q.answer || '' });
        if (area) all.push({ ...q, noctiArea: area, chapterNum: chNum, noctiType: type, pickKey: `${type}:${q.id}` });
    }));
    matchPools.forEach((pool, i) => pool.forEach(q => {
        const chNum = matchChapters[i];
        const text = [q.prompt || q.question || '', ...(q.items || []), ...(q.targets || [])].join(' ');
        const area = areaFor({ chapter_number: chNum, section: '', question_text: text, correct_answer: '' });
        if (area) all.push({ ...q, type: 'matching', chapter: q.chapter != null ? q.chapter : chNum, noctiArea: area, chapterNum: chNum, noctiType: 'matching', pickKey: `matching:${q.id}` });
    }));
    const used = new Set();
    const picked = [];
    noctiMix.forEach(g => {
        const t = typeOf(g);
        const pool = all.filter(q => !used.has(q.pickKey) && q.noctiType === t && g.chapters.includes(q.chapterNum)
            && (!g.areas || g.areas.includes(q.noctiArea)) && !(g.exclude || []).includes(q.id));
        const pick = (t === 'mc' ? pickWithSectionCoverage(pool, g.n) : shuffleArray(pool)).slice(0, g.n);
        pick.forEach(q => used.add(q.pickKey));
        picked.push(...pick);
    });
    // A thin group gives its slots to multiple choice from the same chapters, so the test is always full length.
    const target = noctiMix.reduce((sum, g) => sum + g.n, 0);
    if (picked.length < target) {
        const chs = new Set(noctiMix.flatMap(g => g.chapters));
        picked.push(...shuffleArray(all.filter(q => !used.has(q.pickKey) && q.noctiType === 'mc' && chs.has(q.chapterNum))).slice(0, target - picked.length));
    }
    return shuffleArray(picked);
}

// WD2 final Part 2 (teacher 12/15): the practical opens only AFTER Part 1 is submitted, and is turned in on
// this page. config.practical = { examId, points, folder, templateId } -- the instructions come from the
// page's <template id=templateId>; files go to uploads/<student>/<folder>/...
function practicalCardHtml() {
    const p = examConfig.practical || {};
    const tpl = document.getElementById(p.templateId || 'final-practical');
    const folderName = escapeHtml(p.siteFolder || 'sierra-sprouts');
    return `
    <div class="card shadow border-success mx-auto mb-4 text-start" id="practical-card" style="max-width: 900px;">
        <div class="card-header bg-success text-white fw-bold fs-5">Part 2: Practical (${Number(p.points) || 0} points)</div>
        <div class="card-body">
            <div id="practical-score"></div>
            ${tpl ? tpl.innerHTML : ''}
            <div class="border border-success border-3 rounded p-3 mt-3 bg-light" id="practical-turnin">
                <h5 class="fw-bold mb-2">📤 Turn in Part 2</h5>
                <ol class="small mb-2">
                    <li>In VS Code, click <strong>File &rarr; Save All</strong>.</li>
                    <li>Click the box below (<strong>Choose Files</strong> / <strong>Browse</strong>), open your <mark>thumb drive</mark>, click your <mark>${folderName}</mark> folder once, then click <strong>Upload</strong>. If the browser asks to upload the files, click <strong>Upload</strong> again.</li>
                    <li>Click <strong>Turn In Part 2</strong>. It is scored automatically in a few seconds, and your score shows at the top of Part 2.</li>
                </ol>
                <p class="small fw-bold mb-2">You get <mark>3 turn-ins</mark>. Your best score counts, so you can fix things and turn it in again.</p>
                <input type="file" id="practical-folder" class="form-control mb-2" webkitdirectory directory multiple aria-label="Your ${folderName} folder">
                <button type="button" id="practical-submit" class="btn btn-success fw-bold">Turn In Part 2</button>
                <div id="practical-status" class="small mt-2"></div>
            </div>
        </div>
    </div>`;
}

const practicalResultId = () => `FinalAttempts_${studentId}_${(examConfig.practical || {}).examId}-Score`;
async function fetchPracticalResult() {
    try {
        const r = await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(practicalResultId())}`, { cache: 'no-store' });
        if (!r.ok) return null;
        const j = await r.json();
        return j && j.found ? j : null;
    } catch (e) { return null; }
}
function showPracticalResult(res) {
    const box = document.getElementById('practical-score');
    if (!box || !res || !res.last) return;
    const pts = Number(res.points) || Number((examConfig.practical || {}).points) || 0;
    const max = Number(res.maxTurnIns) || 3;
    const used = Number(res.turnIns) || 0;
    const left = Math.max(0, max - used);
    const f = n => String(Math.round(Number(n || 0) * 2) / 2);
    const rows = (res.last.jobs || []).map(j =>
        `<tr class="table-success"><th>${escapeHtml(j.name)}</th><th class="text-end text-nowrap">${f(j.earned)} / ${j.max}</th></tr>` +
        (j.items || []).map(i => `<tr><td>${i.earned >= i.pts ? '✅' : i.earned > 0 ? '🟡' : '❌'} ${escapeHtml(i.label)}</td><td class="text-end text-nowrap">${f(i.earned)} / ${i.pts}</td></tr>`).join('')).join('');
    box.innerHTML = `
        <div class="alert alert-info mb-3">
            <div class="fs-4 fw-bold">Part 2 score: ${f(res.last.score)} / ${pts}</div>
            <div>Turn-in ${res.last.attempt} of ${max}. Your best Part 2 score (the one in the gradebook): <strong>${f(res.best)} / ${pts}</strong>.</div>
            <div class="fw-bold mt-1">${left ? `${left} turn-in${left === 1 ? '' : 's'} left. ✅ = full points, 🟡 = some points, ❌ = no points: fix those, then turn it in again.` : 'No turn-ins left. Your best score counts.'}</div>
            <table class="table table-sm mt-2 mb-0 bg-white">${rows}</table>
        </div>`;
    const turnin = document.getElementById('practical-turnin');
    if (turnin && used >= max) turnin.innerHTML = '<div class="fw-bold">You have used all 3 turn-ins for Part 2. Your best score is in the gradebook.</div>';
}
async function waitForPracticalScore(prevAttempt) {
    const status = document.getElementById('practical-status');
    for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 2000));
        const res = await fetchPracticalResult();
        if (res && res.last && Number(res.last.attempt) > prevAttempt) {
            showPracticalResult(res);
            if (status) status.innerHTML = `<div class="alert alert-success fw-bold mb-0">✅ Scored: ${String(Math.round(Number(res.last.score) * 2) / 2)} / ${Number(res.points) || 0}. Your score is at the top of Part 2.</div>`;
            const card = document.getElementById('practical-card');
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }
    }
    if (status) status.innerHTML += '<div class="alert alert-warning fw-bold mt-2 mb-0">Your turn-in is saved, but the score is taking longer than usual. Refresh the page in a minute to see it.</div>';
}

function wirePractical() {
    const p = examConfig.practical || {};
    const btn = document.getElementById('practical-submit');
    const input = document.getElementById('practical-folder');
    const status = document.getElementById('practical-status');
    if (!btn || !input || !status) return;
    btn.addEventListener('click', async () => {
        const files = [...(input.files || [])].filter(f => f.name !== '.DS_Store' && !f.name.startsWith('._') && f.name !== 'Thumbs.db');
        if (!files.length) { status.innerHTML = `<span class="text-danger fw-bold">Choose your ${escapeHtml(p.siteFolder || 'sierra-sprouts')} folder first (step 2).</span>`; return; }
        const names = files.map(f => f.webkitRelativePath || f.name);
        const missing = (p.requiredFiles || ['template.html', 'css/style.css'])
            .filter(req => !names.some(n => n.toLowerCase() === req || n.toLowerCase().endsWith('/' + req)));
        if (missing.length && !confirm(`I don't see ${missing.join(' or ')} in that folder. Turn it in anyway?`)) return;
        btn.disabled = true;
        const prev = await fetchPracticalResult();
        const prevAttempt = prev && prev.last ? Number(prev.last.attempt) || 0 : 0;
        if (prev && Number(prev.turnIns) >= (Number(prev.maxTurnIns) || 3)) {
            btn.disabled = false;
            status.innerHTML = '<span class="text-danger fw-bold">You have already used all 3 turn-ins for Part 2.</span>';
            return;
        }
        let ok = 0, lastErr = '';
        for (let i = 0; i < files.length; i++) {
            btn.textContent = `Uploading ${i + 1} of ${files.length}...`;
            const fd = new FormData();
            fd.append('studentId', studentId);
            fd.append('assignment', p.examId);
            fd.append('file', files[i]);
            fd.append('path', `${p.folder}/${names[i]}`);
            try {
                const r = await fetch('/api/upload', { method: 'POST', body: fd });
                const j = await r.json().catch(() => ({}));
                if (j.success) ok++; else lastErr = j.error || `Server returned ${r.status}`;
            } catch (e) { lastErr = e.message || String(e); }
        }
        if (ok > 0) {
            try {
                const r = await fetch('/api/submit-exam', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ student_id: studentId, exam_id: p.examId, score: null, total_points: Number(p.points) || 0 }) });
                if (!r.ok) lastErr = lastErr || `Gradebook returned ${r.status}`;
            } catch (e) { lastErr = lastErr || e.message || String(e); }
        }
        btn.disabled = false;
        btn.textContent = 'Turn In Part 2';
        if (ok === files.length && !lastErr) {
            status.innerHTML = `<div class="alert alert-success fw-bold mb-0">✅ Part 2 is turned in (${ok} file${ok === 1 ? '' : 's'}). Scoring it now, this takes a few seconds...</div>`;
            btn.disabled = true;
            await waitForPracticalScore(prevAttempt);
            btn.disabled = false;
        } else if (ok > 0) {
            status.innerHTML = `<div class="alert alert-warning fw-bold mb-0">⚠️ ${ok} of ${files.length} files uploaded. Problem: ${escapeHtml(lastErr)}. Click Turn In Part 2 again, or show Ms. Miller this message.</div>`;
        } else {
            status.innerHTML = `<div class="alert alert-danger fw-bold mb-0">❌ Nothing uploaded: ${escapeHtml(lastErr)}. ${/401|authori/i.test(lastErr) ? 'You were logged out: log in again in a new tab, then come back and click Turn In Part 2.' : 'Show Ms. Miller this message.'}</div>`;
        }
    });
}

// Coming back after Part 1 is in (any day): Part 2 is right here, and Part 1 can be retaken while tries are left.
function renderPracticalHome() {
    const container = document.getElementById('exam-container');
    if (!container) return;
    const maxA = Number(examConfig.maxAttempts) || 1;
    const left = Math.max(0, maxA - finalAttemptsUsed);
    container.innerHTML = `
        <div class="alert alert-success text-center fw-bold mx-auto mb-4" style="max-width: 900px;">✅ Part 1 (the questions) is turned in. Your best Part 1 score is in the gradebook. Do Part 2 below.</div>
        ${practicalCardHtml()}
        ${left > 0 ? `<div class="text-center mb-4"><button type="button" id="retake-part1" class="btn btn-outline-primary fw-bold">Retake Part 1 (${left} ${left === 1 ? 'try' : 'tries'} left, your best score counts)</button></div>` : ''}`;
    wirePractical();
    fetchPracticalResult().then(showPracticalResult);
    const rb = document.getElementById('retake-part1');
    if (rb) rb.addEventListener('click', () => {
        if (confirm('Start Part 1 over with new questions? Your best Part 1 score stays in the gradebook.')) renderAuthScreen();
    });
}

async function initExam(config) {
    examConfig = config || {};
    currentChapter = config.chapter || 1;
    examKey = config.pretest ? `Ch${currentChapter} Pre-Assessment [15 pts]` : (config.examId || `Ch${currentChapter}-Exam`);

    // questionTypes = {mc, tf, matching, image_label} -- how many of each to
    // draw for this chapter's exam (EOP-style rework). Omitting it keeps the
    // original all-MC behavior for every other chapter untouched.
    const types = config.finalMix ? null : (config.questionTypes || null);
    // config.chapters: one chapter taught from more than one question bank (teacher 12/18/2026: Chapter 16 is ONE
    // chapter, Databases + Emerging Tech = internal banks 14 and 15). Each question remembers its bank (_bank) so
    // pickAcrossBanks can split every question type evenly between them; the grade ids still come from config.chapter.
    const bankChapters = (Array.isArray(config.chapters) && config.chapters.length) ? config.chapters.map(Number) : [currentChapter];
    const fromBanks = async (fn) => {
        const lists = await Promise.all(bankChapters.map(c => fn(c)));
        return lists.flatMap((list, i) => list.map(q => ({ ...q, _bank: bankChapters[i] })));
    };
    const pool = config.finalMix ? [] : await fromBanks(fetchExamQuestionsFromAPI);

    if (config.finalMix) {
        examQuestions = config.noctiMix ? await buildNoctiQuestions(config.noctiMix) : await buildFinalQuestions(config.finalMix);
    } else if (types) {
        const mcPool = shuffleArray(pool.filter(q => q.type === 'mc' || !q.type));
        const tfPool = shuffleArray(pool.filter(q => q.type === 'tf'));
        const matchingPool = (types.matching > 0) ? shuffleArray(await fromBanks(fetchMatchingQuestionsFromAPI)) : [];
        const imageLabelPool = (types.image_label > 0) ? shuffleArray(await fromBanks(fetchImageLabelingQuestionsFromAPI)) : [];

        // Cumulative review (teacher 2026-11-12: "chapter 2 test has some chapter 1 questions, chapter 3 test has
        // chapter 1 and 2 questions, chapter 4 test has chapter 1-3 questions AND mostly chapter 4 questions").
        // Same formula as CS's getWeightedQuestions: every earlier chapter of THIS course gets a 5% slice of the
        // test and the current chapter keeps the rest (Ch2 95/5, Ch3 90/5/5, Ch4 85/5/5/5 ... Ch8 65%). Web Design
        // 1 is Ch1-8 and Web Design 2 is Ch9-16, so Ch9 starts fresh. Review questions take MC slots, so the T/F,
        // matching and image-label counts don't change; a chapter with too few questions gives its slot back.
        // Earlier chapters of the same year in the NEW order (Year 1 = 1-8, Year 2 = 9-16).
        const me = wdInfo(currentChapter);
        let priorChapters = [];
        if (me) {
            priorChapters = globalThis.WD_CHAPTERS.list
                .filter(c => c.year === me.year && c.order < me.order && c.num < me.num).map(c => c.id)
                .filter(id => !bankChapters.includes(id));
        } else {
            const courseStart = currentChapter >= 9 ? 9 : 1;
            for (let c = courseStart; c < currentChapter; c++) priorChapters.push(c);
        }
        const testSize = (types.mc || 0) + (types.tf || 0) + (types.matching || 0) + (types.image_label || 0);
        const perPrior = Math.max(1, Math.round(testSize * 0.05));
        const priorPools = await Promise.all(priorChapters.map(c => fetchExamQuestionsFromAPI(c)));
        const reviewQuestions = [];
        priorPools.forEach(priorPool => {
            const mc = shuffleArray(priorPool.filter(q => q.type === 'mc' || !q.type));
            const tf = shuffleArray(priorPool.filter(q => q.type === 'tf'));
            reviewQuestions.push(...[...mc, ...tf].slice(0, perPrior));
        });
        const reviewTaken = reviewQuestions.slice(0, Math.max(0, (types.mc || 0) - 1));
        const currentMcCount = Math.max(0, (types.mc || 0) - reviewTaken.length);

        examQuestions = shuffleArray([
            ...reviewTaken,
            // pickWithSectionCoverage so a tagged chapter (Ch1, Ch2) always gets at least one MC from every
            // learning-target section; untagged chapters fall back to plain random, same as before.
            ...(bankChapters.length > 1 ? pickAcrossBanks(mcPool, currentMcCount, bankChapters) : pickWithSectionCoverage(mcPool, currentMcCount)),
            ...(bankChapters.length > 1 ? pickAcrossBanks(tfPool, types.tf || 0, bankChapters) : tfPool.slice(0, types.tf || 0)),
            ...(bankChapters.length > 1 ? pickAcrossBanks(matchingPool, types.matching || 0, bankChapters) : matchingPool.slice(0, types.matching || 0)),
            ...imageLabelPool.slice(0, types.image_label || 0)
        ]);
    } else {
        const count = config.questionCount || Math.min(20, pool.length);
        examQuestions = pickWithSectionCoverage(pool, count);
    }

    // Matching/image-label questions arrive with their items/targets/labels
    // already shuffled server-side (server/routes/assessments.js) -- only mc
    // needs its options reshuffled here. True/False stays exactly as the
    // server sends it (['True','False'], from option_a/option_b) -- shuffling
    // a 2-option T/F question doesn't add any real randomness (a 50/50 flip
    // either way) and just makes "True" sometimes render second, which reads
    // as inconsistent/wrong to a student used to seeing True first.
    examQuestions = examQuestions.map(q => {
        if (q.type !== 'mc') return q;
        return { ...q, options: shuffleArray(q.options) };
    });

    chapterTitle = config.chapterTitle || document.title || "Assessment";
    userAnswers = {};
    currentIndex = 0;

    const container = document.getElementById('exam-container');
    if (container) {
        container.innerHTML = `
            <div class="text-center p-5">
                <div class="spinner-border text-primary"></div>
                <p class="mt-2 fw-bold">Connecting to Database & Verifying Roster...</p>
            </div>`;
    }

    const authData = await waitForAuth();
    if (!authData.isAuthenticated) {
        window.location.replace(`/login.html?redirect=${encodeURIComponent(window.location.pathname)}`);
        return;
    }

    let storedUser = {};
    try { storedUser = JSON.parse(localStorage.getItem('user') || '{}'); } catch(e) {}
    const username = storedUser.username;
    studentId = storedUser.student_id || '';

    if (!username || !studentId) {
        window.location.replace(`/login.html?redirect=${encodeURIComponent(window.location.pathname)}`);
        return;
    }

    try {
        const profileRes = await fetch(`/api/student/profile?username=${encodeURIComponent(username)}`);
        if (!profileRes.ok) throw new Error('Profile not found');
        const profileData = await profileRes.json();
        fName = profileData.first_name || 'Unknown';
        lName = profileData.last_name || '';
        sClass = profileData.section_id || 'N/A';
    } catch (err) {
        console.error("Exam Engine: Roster lookup failed:", err);
        window.location.replace(`/login.html?redirect=${encodeURIComponent(window.location.pathname)}`);
        return;
    }

    // A final with config.opensOn (WD1 Semester 2 final, 12/17/2026) stays closed until that day (local date).
    // Demo sections (DEMO-...) can open it any time, for testing.
    if (config.opensOn && new Date().toLocaleDateString('en-CA') < config.opensOn && !/^DEMO-/i.test(String(sClass))) {
        const when = new Date(config.opensOn + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
        const box = document.getElementById('exam-container');
        if (box) box.innerHTML = `<div class="alert alert-info text-center fw-bold mx-auto my-5 p-4" style="max-width: 700px;">🔒 ${escapeHtml(chapterTitle || 'This final')} opens on ${escapeHtml(when)}.<br><span class="fw-normal">Come back on finals day.</span></div>`;
        return;
    }

    const todayStr = new Date().toISOString().split('T')[0];
    const safeTitle = (chapterTitle || "Assessment").replace(/\s+/g, '_');
    // A paused final (config.progressDate, teacher 12/14) keeps ONE save across days, so a student can
    // stop at the bell and pick up where they left off another day.
    examProgressId = `${config.pretest ? 'PreTest' : 'Summative'}_${studentId}_${safeTitle}_${config.progressDate || todayStr}`;

    // Pre-tests were never limited to school hours (the server only holds "-Exam" ids to 7am-4pm).
    const windowGate = config.pretest ? { ok: true } : await checkTestingWindow();
    if (!windowGate.ok) {
        renderTestingWindowBlock(windowGate.reason, windowGate.label);
        return;
    }

    // A final or a pre-test has no chapter pre-work; instead it is one attempt per student.
    if (examConfig.finalMix || examConfig.pretest) {
        if (examConfig.finalMix && Number(examConfig.maxAttempts) > 1) {
            finalAttemptsUsed = await getFinalAttemptsUsed();
            if (examConfig.practical && finalAttemptsUsed >= 1) { renderPracticalHome(); return; }
            if (finalAttemptsUsed >= Number(examConfig.maxAttempts)) { renderFinalTakenBlock(); return; }
        } else if (await hasSubmittedFinal()) { renderFinalTakenBlock(); return; }
    } else {
        const prework = await checkChapterPrework();
        if (!prework.ok) {
            renderPreworkBlock(prework);
            return;
        }
    }

    renderAuthScreen();
}

// Retakes on a final (config.maxAttempts, teacher 12/14: "web design should be able to retake the test up to
// two more after the first attempt"): attempts used = a small counter this page keeps in exam_progress under
// FinalAttempts_<student>_<exam> (no new server route needed mid-finals), and at least 1 once a score is in the
// gradebook (everyone who took it before retakes existed). The gradebook keeps the best score.
let finalAttemptsUsed = 0;
const finalAttemptsKey = () => `FinalAttempts_${studentId}_${examKey}`;
async function getFinalAttemptsUsed() {
    let counted = 0;
    try {
        const r = await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(finalAttemptsKey())}`);
        if (r.ok) { const d = await r.json(); if (d.found) counted = Number(d.count) || 0; }
    } catch (e) { /* fall back to the gradebook below */ }
    return Math.max(counted, (await hasSubmittedFinal()) ? 1 : 0);
}
async function recordFinalAttempt() {
    finalAttemptsUsed++;
    try {
        await fetch('/api/student/exam-progress', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, exam_id: finalAttemptsKey(), count: finalAttemptsUsed, timestamp: Date.now() })
        });
    } catch (e) { console.warn('Could not record the final attempt:', e); }
}

// One attempt on a final (or a pre-test): a score already in the gradebook locks the page.
// A pre-test reopens when the teacher clears that student's score, as it always has.
// Fails open on a network hiccup, same as the other gates.
async function hasSubmittedFinal() {
    try {
        const res = await fetch(`/api/student/grades?student_id=${encodeURIComponent(studentId)}`);
        if (!res.ok) return false;
        const data = await res.json();
        return (data.responses || []).some(r => r.exam_id === examKey &&
            (!examConfig.pretest || (r.score !== null && r.score !== undefined && r.score !== '')));
    } catch (e) {
        console.error('[examLogicWD] Final attempt check failed:', e);
        return false;
    }
}

function renderFinalTakenBlock() {
    const container = document.getElementById('exam-container');
    if (!container) return;
    container.innerHTML = `
        <div class="alert alert-info text-center shadow p-5">
            <h4 class="fw-bold"><i class="fas fa-check-circle me-2"></i>${examConfig.pretest ? 'Pre-Assessment Already Taken' : 'Final Already Submitted'}</h4>
            <p class="mb-4">${examConfig.pretest
                ? `You already took the ${escapeHtml(chapterTitle)} pre-assessment. Each pre-assessment can only be taken once. If you need to take it again, ask Ms. Miller.`
                : Number(examConfig.maxAttempts) > 1
                    ? `You have used all ${Number(examConfig.maxAttempts)} attempts on ${escapeHtml(chapterTitle)}. Your best score is in the gradebook.`
                    : `You have already turned in ${escapeHtml(chapterTitle)}. Your score is in the gradebook.`}</p>
            <a href="/student" class="btn btn-primary fw-bold">&laquo; Back to Portal</a>
            <div class="mt-3">
                <a href="#" id="override-toggle-link" class="small text-muted">Override</a>
                <div id="override-box" class="d-none mt-2">
                    <div class="input-group input-group-sm mx-auto" style="max-width: 220px;">
                        <input type="password" id="override-code-input" class="form-control text-center" maxlength="6" inputmode="numeric" autocomplete="one-time-code" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore aria-label="Teacher code">
                        <button class="btn btn-outline-secondary" id="override-submit-btn">Go</button>
                    </div>
                </div>
            </div>
        </div>`;
    document.getElementById('override-toggle-link')?.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('override-box')?.classList.remove('d-none');
        document.getElementById('override-code-input')?.focus();
    });
    document.getElementById('override-submit-btn')?.addEventListener('click', async () => {
        const input = document.getElementById('override-code-input');
        if (input && await verifyDailyCode(input.value.trim())) {
            renderAuthScreen();
        } else if (input) {
            input.value = '';
            input.placeholder = 'Try again';
        }
    });
    document.getElementById('override-code-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); document.getElementById('override-submit-btn')?.click(); }
    });
}

// ---- Timed finals: countdown pill, 5-minute warning, auto-submit at 0:00 ----
function getTimerKey() {
    return `examTimer_${studentId}_${examProgressId}`;
}

function startExamTimer() {
    const limitMs = (examConfig.timeLimitMinutes || 0) * 60000;
    if (!limitMs) return;
    // The clock keeps running through a refresh or a declined "resume": use
    // the earliest start on record from today's attempt (server save or this browser).
    let saved = 0;
    try { saved = Number(localStorage.getItem(getTimerKey())) || 0; } catch (e) {}
    // A paused final (config.progressDate) gets a fresh clock each sitting.
    if (examConfig.progressDate) { timerStartedAt = 0; saved = 0; }
    const starts = [timerStartedAt, saved].filter(t => t > 0 && Date.now() - t < 12 * 3600000);
    timerStartedAt = starts.length ? Math.min(...starts) : Date.now();
    try { localStorage.setItem(getTimerKey(), String(timerStartedAt)); } catch (e) {}

    let el = document.getElementById('exam-timer');
    if (!el) {
        el = document.createElement('div');
        el.id = 'exam-timer';
        el.className = 'no-print';
        el.setAttribute('role', 'timer');
        el.style.cssText = 'position:fixed; top:12px; right:12px; z-index:9999; padding:8px 18px; border-radius:999px; font-weight:700; font-size:1.3rem; background:#fff; border:3px solid var(--primary-color); color:var(--primary-color); box-shadow:0 4px 14px rgba(0,0,0,.25);';
        document.body.appendChild(el);
    }

    const tick = () => {
        const left = timerStartedAt + limitMs - Date.now();
        if (left <= 0) { el.textContent = '⏱ 0:00'; timeUp(); return; }
        const mins = Math.floor(left / 60000);
        const secs = Math.floor((left % 60000) / 1000);
        el.textContent = `⏱ ${mins}:${String(secs).padStart(2, '0')} left`;
        if (left <= 5 * 60000) {
            el.style.background = '#dc3545'; el.style.color = '#fff'; el.style.borderColor = '#dc3545';
            if (!timerWarned) {
                timerWarned = true;
                showDacAlert("5 Minutes Left", "You have 5 minutes left. When the timer hits 0:00, your test turns in automatically with the answers you have.", { urgent: true });
            }
        }
    };
    tick();
    if (examIsActive) timerInterval = setInterval(tick, 1000); // not if that first tick already ran out the clock
}

function stopExamTimer() {
    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
    document.getElementById('exam-timer')?.remove();
}

async function timeUp() {
    stopExamTimer();
    if (!examIsActive) return;
    const overlay = document.getElementById('dac-modal-overlay');
    if (overlay) overlay.style.display = 'none';
    await processSubmission();
    showDacAlert("Time's Up", `The ${examConfig.timeLimitMinutes} minutes ran out, so your test was turned in automatically with the answers you had.`);
}

// The chapter's Pre-Scale AND Pre-Assessment come before its exam (teacher
// 2026-10-23, same rule as CS units). Real enforcement is server-side in
// /api/submit-exam; this is the up-front locked screen so a student doesn't
// take the whole test and then lose it. Fails open on a network hiccup.
async function checkChapterPrework() {
    try {
        const examId = `Ch${currentChapter}-Exam`;
        const res = await fetch(`/api/exam/check-prerequisite?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examId)}`);
        if (!res.ok) return { ok: true };
        return await res.json();
    } catch (e) {
        console.error('[examLogicWD] Pre-work check failed:', e);
        return { ok: true };
    }
}

function renderPreworkBlock(prework) {
    const container = document.getElementById('exam-container');
    if (!container) return;
    // The exam page shares its file name with the chapter's Proficiency
    // Scale and Pre-Assessment pages (/exams/x.html, /proficiencyScales/x.html,
    // /pre-assessments/x.html).
    const page = location.pathname.split('/').pop();
    const steps = [];
    if (prework.preScaleOk === false) steps.push(`<a href="/proficiencyScales/${page}" class="btn btn-primary fw-bold m-1">1. Do the Proficiency Scale (Pre-Scale)</a>`);
    if (prework.preTestOk === false) steps.push(`<a href="/pre-assessments/${page}" class="btn btn-primary fw-bold m-1">${steps.length ? '2' : '1'}. Take the Pre-Assessment</a>`);
    container.innerHTML = `
        <div class="alert alert-warning text-center shadow p-5">
            <h4 class="fw-bold"><i class="fas fa-lock me-2"></i>This Exam Is Locked</h4>
            <p class="mb-3">Finish this chapter's pre-work first, then come back to this exam.</p>
            <div class="mb-3">${steps.join('')}</div>
            <a href="/student" class="btn btn-outline-secondary btn-sm fw-bold">&laquo; Back to Portal</a>
            <div class="mt-3">
                <a href="#" id="override-toggle-link" class="small text-muted">Override</a>
                <div id="override-box" class="d-none mt-2">
                    <div class="input-group input-group-sm mx-auto" style="max-width: 220px;">
                        <input type="password" id="override-code-input" class="form-control text-center" maxlength="6" inputmode="numeric" autocomplete="one-time-code" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore aria-label="Teacher code">
                        <button class="btn btn-outline-secondary" id="override-submit-btn">Go</button>
                    </div>
                </div>
            </div>
        </div>`;

    document.getElementById('override-toggle-link')?.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('override-box')?.classList.remove('d-none');
        document.getElementById('override-code-input')?.focus();
    });
    document.getElementById('override-submit-btn')?.addEventListener('click', async () => {
        const input = document.getElementById('override-code-input');
        const code = input ? input.value.trim() : '';
        try {
            const res = await fetch('/api/exam/unlock-prereq', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ student_id: studentId, unit_exam_id: `Ch${currentChapter}-Exam`, code })
            });
            if (res.ok) {
                window.location.reload();
            } else if (input) {
                input.value = '';
                input.placeholder = 'Try again';
            }
        } catch (e) {
            if (input) { input.value = ''; input.placeholder = 'Try again'; }
        }
    });
    document.getElementById('override-code-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); document.getElementById('override-submit-btn')?.click(); }
    });
}

// Tests only open 7am-4pm on real school days -- real enforcement is
// server-side in /api/submit-exam, this is just the up-front locked screen.
async function checkTestingWindow() {
    try {
        const res = await fetch('/api/exam/testing-window-status');
        if (!res.ok) return { ok: true }; // fail open on an API hiccup
        return await res.json();
    } catch (e) {
        console.error('[examLogicWD] Testing window check failed:', e);
        return { ok: true };
    }
}

function renderTestingWindowBlock(reason, label) {
    const container = document.getElementById('exam-container');
    if (!container) return;
    const message = reason === 'holiday'
        ? `Testing is closed today (${label}). Please wait until the next school day.`
        : reason === 'weekend'
            ? 'Testing is only open 7am-4pm on school days -- not weekends.'
            : 'Testing is only open 7am-4pm on school days. Please try again during school hours.';
    container.innerHTML = `
        <div class="alert alert-warning text-center shadow p-5">
            <h4 class="fw-bold"><i class="fas fa-lock me-2"></i>Testing Closed</h4>
            <p class="mb-4">${escapeHtml(message)}</p>
            <a href="/student" class="btn btn-warning fw-bold">&laquo; Back to Portal</a>
        </div>`;
}

function renderAuthScreen() {
    if (fName === "Unverified") {
        const container = document.getElementById('exam-container');
        if (container) {
            container.innerHTML = `
                <div class="alert alert-danger text-center shadow">
                    <h4 class="fw-bold">⚠️ Identity Verification Required</h4>
                    <p>Your portal session is not linked to an active student roster entry. Please log in again.</p>
                    <a href="/login.html" class="btn btn-danger">Log In as Active Student</a>
                </div>`;
        }
        return;
    }

    loadAttemptData();
    // Finals and pre-tests have their own one-attempt lock (hasSubmittedFinal), not the chapter tests' 3-try/45-min cooldown.
    const examPermission = (examConfig.finalMix || examConfig.pretest) ? { allowed: true } : canTakeExam();
    if (!examPermission.allowed) {
        if (examPermission.reason === 'attempts') { showAttemptLimitMessage(); return; }
        if (examPermission.reason === 'cooldown') { showCooldownMessage(examPermission.remainingMs); return; }
    }

    const container = document.getElementById('exam-container');
    if (!container) return;

    container.innerHTML = `
        <div class="card shadow border-primary mx-auto" style="max-width: ${examConfig.introNote ? 900 : 550}px;">
            <div class="card-header bg-primary text-center py-3">
                <h4 class="mb-0 text-white gochi">${examConfig.pretest ? 'Pre-Assessment' : examConfig.finalMix ? 'Semester Final' : 'Chapter Exam'}</h4>
            </div>
            <div class="card-body p-4 text-center">
                <h5 class="text-primary mb-3">${chapterTitle}</h5>
                ${examConfig.pretest ? `
                <div class="alert alert-light border border-secondary small text-start mb-4">
                    <strong>This is built just like the Chapter ${wdNum(currentChapter)} Test</strong>: the same question bank and the same kinds of questions${[1, 9].includes(wdNum(currentChapter)) ? '' : ', including a few from earlier chapters'}. You get <strong>one try</strong>. It shows what you already know before the chapter starts, so you can see how much you grow by the test.
                </div>` : ''}
                ${examConfig.timeLimitMinutes ? `
                <div class="p-3 rounded border border-primary mb-4 text-center">
                    <i class="fas fa-stopwatch text-primary fs-3 mb-2"></i>
                    <p class="small fw-bold text-dark mb-1">${examQuestions.length} questions · ${examConfig.timeLimitMinutes} minutes · one attempt</p>
                    <p class="x-small text-muted mb-0">The timer starts when you click Begin and keeps running if you refresh. When it reaches 0:00, your test turns in automatically.</p>
                </div>` : ''}
                ${examConfig.introNote ? `<div class="alert alert-warning text-start mb-4" style="font-size:.95rem;">${examConfig.introNote}</div>` : ''}
                <div class="alert alert-info py-3 mb-4 text-start border-info bg-light shadow-sm">
                    <div class="row align-items-center">
                        <div class="col-8">
                            <span class="small text-muted d-block mb-1 uppercase fw-bold" style="font-size:0.7rem; letter-spacing:1px;">Verified Student</span>
                            <span class="h5 mb-0 fw-bold text-dark">${fName} ${lName}</span>
                        </div>
                        <div class="col-4 border-start text-center">
                            <span class="small text-muted d-block mb-1 uppercase fw-bold" style="font-size:0.7rem; letter-spacing:1px;">Period</span>
                            <span class="h5 mb-0 fw-bold text-primary">${sClass}</span>
                        </div>
                    </div>
                </div>
                <div class="bg-site-secondary p-3 rounded border border-danger mb-4 text-center">
                    <i class="fas fa-lock text-danger fs-3 mb-2"></i>
                    <p class="small fw-bold text-dark mb-1">Tab Lockout Security Enabled</p>
                    <p class="x-small text-muted mb-0">Your Digital Notebook will automatically open side-by-side with the exam. You are strictly prohibited from switching to other browser tabs or using the website navigation.</p>
                </div>
                <div id="auth-footer">
                    <button onclick="checkResume()" class="btn btn-lg btn-primary w-100 fw-bold shadow-sm">Begin Assessment</button>
                </div>
            </div>
        </div>`;
}

// Shortened final (config.maxQuestions, teacher 12/14: 100 -> 75 mid-test). A saved session with more
// questions drops UNANSWERED ones, spread evenly through the list (so every chapter loses some), until
// maxQuestions are left. Answered questions are never dropped: a student who already answered more than
// maxQuestions keeps them all and is scored out of that many. Answers and flags move with their questions.
function trimToMaxQuestions() {
    const max = Number(examConfig.maxQuestions) || 0;
    if (!max || !Array.isArray(examQuestions) || examQuestions.length <= max) return;
    const answered = [], unanswered = [];
    examQuestions.forEach((q, i) => (gradeQuestion(q, userAnswers[i]).isAnswered ? answered : unanswered).push(i));
    const target = Math.max(max, answered.length);
    const drop = examQuestions.length - target;
    if (drop <= 0) return;
    const dropSet = new Set();
    for (let k = 0; k < drop; k++) dropSet.add(unanswered[Math.floor((k + 0.5) * unanswered.length / drop)]);
    const newQ = [], newA = {}, newF = {};
    examQuestions.forEach((q, i) => {
        if (dropSet.has(i)) return;
        const j = newQ.length;
        newQ.push(q);
        if (userAnswers[i] !== undefined) newA[j] = userAnswers[i];
        if (flaggedQuestions && flaggedQuestions[i] !== undefined) newF[j] = flaggedQuestions[i];
    });
    examQuestions = newQ; userAnswers = newA; flaggedQuestions = newF;
    const firstOpen = newQ.findIndex((q, j) => !gradeQuestion(q, newA[j]).isAnswered);
    currentIndex = firstOpen >= 0 ? firstOpen : 0;
}

async function checkResume() {
    const footer = document.getElementById('auth-footer');
    if (footer) footer.innerHTML = `<div class="spinner-border text-primary"></div><p class="small mt-2">Checking for saved progress...</p>`;

    try {
        const res = await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examProgressId)}`);
        if (res.ok) {
            const data = await res.json();
            if (data.found && examConfig.progressDate) {
                // Paused final: always pick up where they left off (no "Resume?" to cancel by mistake).
                userAnswers = data.userAnswers || {};
                flaggedQuestions = data.flaggedQuestions || {};
                currentIndex = data.currentIndex || 0;
                examQuestions = data.examQuestions || examQuestions;
                trimToMaxQuestions();
                showDacAlert("Welcome back", `Your saved answers are back. You have ${examQuestions.length} questions on this final.`);
            } else if (data.found) {
                const hoursSinceSave = (Date.now() - (data.timestamp || 0)) / (1000 * 60 * 60);
                // A timed final's clock carries over even if the student starts fresh.
                if (hoursSinceSave < 12 && data.timerStartedAt) timerStartedAt = data.timerStartedAt;
                if (hoursSinceSave < 12) {
                    if (confirm(`We found an unfinished session from ${new Date(data.timestamp || 0).toLocaleTimeString()}. Resume where you left off?`)) {
                        userAnswers = data.userAnswers || {};
                        flaggedQuestions = data.flaggedQuestions || {};
                        currentIndex = data.currentIndex || 0;
                        examQuestions = data.examQuestions || examQuestions;
                    }
                } else {
                    console.log("Old ghost save file detected. Starting fresh.");
                }
            }
        }
    } catch (err) {
        console.warn("Could not check progress, starting fresh.", err);
    }

    startExam();
}

window.lockdownIframe = function(iframe) {
    try {
        const doc = iframe.contentWindow.document;
        const s = doc.createElement('style');
        s.innerHTML = 'nav, footer, .footer, .site-footer, #nav-placeholder, #footer-placeholder, #footer-nav, .back-to-top { display: none !important; opacity: 0 !important; pointer-events: none !important; height: 0 !important; }';
        doc.head.appendChild(s);
    } catch(e) {}
};

function startExam() {
    guardEnsureLoggedIn('start:' + examProgressId);   // covers the test with "log back in" if the login already ended
    examIsActive = true;
    window.examIsActive = true; // read by js/student/timeclock.js's checkAutoPopup, so the clock-out reminder defers instead of covering an active test

    if (!document.getElementById('exam-lockdown-css')) {
        const lockdownStyle = document.createElement('style');
        lockdownStyle.id = 'exam-lockdown-css';
        lockdownStyle.innerHTML = `
            nav, footer, .footer, .site-footer, #nav-placeholder, #footer-placeholder, #footer-nav, .back-to-top {
                display: none !important; opacity: 0 !important; pointer-events: none !important;
                height: 0 !important; overflow: hidden !important;
            }
        `;
        document.head.appendChild(lockdownStyle);
    }

    const navEl = document.getElementById('nav-placeholder');
    const footerEl = document.getElementById('footer-placeholder');
    const footerNavEl = document.getElementById('footer-nav');
    if (navEl) navEl.style.display = 'none';
    if (footerEl) footerEl.style.display = 'none';
    if (footerNavEl) footerNavEl.style.display = 'none';

    const containerCol = document.getElementById('exam-container')?.parentElement;
    if (containerCol && containerCol.classList.contains('col-lg-9')) {
        containerCol.classList.remove('col-lg-9');
        containerCol.classList.add('col-12');
    }

    const examContainer = document.getElementById('exam-container');
    if (examContainer) {
        if (ENABLE_WORKSHEET) {
            examContainer.innerHTML = `
                <div class="row g-4">
                    <div class="col-lg-5 col-xl-5" id="quiz-pane"></div>
                    <div class="col-lg-7 col-xl-7 no-print">
                        <div class="card shadow-sm h-100 border-primary">
                            <div class="card-header bg-site-secondary border-bottom border-primary text-primary fw-bold py-2 d-flex justify-content-between align-items-center">
                                <span><i class="fas fa-book me-2"></i> My Digital Notebook</span>
                                <span class="badge bg-warning text-dark shadow-sm"><i class="fas fa-lock me-1"></i> Screen Locked</span>
                            </div>
                            <div class="card-body p-0" style="height: 80vh; min-height: 600px;">
                                <iframe src="/student/notes.html" onload="window.lockdownIframe(this)" style="width: 100%; height: 100%; border: none;"></iframe>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        } else {
            examContainer.innerHTML = `<div class="row g-4"><div class="col-12" id="quiz-pane"></div></div>`;
        }
    }

    startExamTimer(); // before renderQuestion so the first progress save carries the start time
    renderQuestion();
    setupTabLockdown();
}

async function syncProgress() {
    if (!examIsActive || !studentId) return;
    try {
        const res = await fetch('/api/student/exam-progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, exam_id: examProgressId, currentIndex, userAnswers, flaggedQuestions, examQuestions, timerStartedAt, timestamp: Date.now() })
        });
        if (res.status === 401 || res.status === 403) {
            await guardWaitForLogin('progress:' + examProgressId);
            return syncProgress();   // save the answers they kept on the page
        }
    } catch (err) {
        console.error("Failed to sync progress:", err);
    }
}

// Click-to-advance read-aloud for the current question only -- resets
// whenever the question itself changes, but survives a re-render of the
// SAME question (e.g. selectOption() redraws the whole pane every click),
// so picking an answer mid-reading doesn't interrupt it.
let qReadAloud = null;
let qReadAloudIndex = -1;

function startQuestionReadAloud() {
    const q = examQuestions[currentIndex];
    if (!qReadAloud || !q || !Array.isArray(q.options)) return;
    qReadAloud.start([q.question, ...q.options], renderQuestion);
}
function advanceQuestionReadAloud() {
    if (!qReadAloud) return;
    qReadAloud.next(renderQuestion);
}
function stopQuestionReadAloud() {
    if (!qReadAloud) return;
    qReadAloud.stop();
    renderQuestion();
}
window.addEventListener('pagehide', () => { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); });

function renderQuestion() {
    const pane = document.getElementById('quiz-pane');
    if (!pane) return;

    if (qReadAloudIndex !== currentIndex) {
        if (qReadAloud) qReadAloud.stop();
        qReadAloud = (typeof window.createStepReadAloud === 'function') ? window.createStepReadAloud() : null;
        qReadAloudIndex = currentIndex;
    }

    if (!examQuestions || examQuestions.length === 0) {
        pane.innerHTML = `
            <div class="alert alert-danger text-center">
                <h4>No Questions Available</h4>
                <p>Please contact your instructor - the question bank is empty for this chapter.</p>
            </div>`;
        return;
    }

    const q = examQuestions[currentIndex];
    const isFlagged = !!flaggedQuestions[currentIndex];

    const optionsHtml = q.type === 'matching' ? renderMatchingQuestion(q) : q.type === 'image_label' ? renderImageLabelingQuestion(q) : q.options.map((opt, i) => {
        const selectedClass = (userAnswers[currentIndex] === i) ? 'border-primary bg-site-secondary' : 'border-secondary';
        const checkedAttr = (userAnswers[currentIndex] === i) ? 'checked' : '';
        return `
            <div class="col-12 mb-3">
                <div class="card h-100 shadow-sm ${selectedClass}" onclick="selectOption(${i})" style="cursor: pointer; border-width: 2px !important;">
                    <div class="card-body d-flex align-items-center">
                        <input class="form-check-input me-3" type="radio" ${checkedAttr} style="pointer-events: none; border-color: var(--primary-color);">
                        <label class="form-check-label w-100 fw-bold" style="pointer-events: none; color: var(--primary-color);">${escapeHtml(opt)}</label>
                    </div>
                </div>
            </div>`;
    }).join('');

    const progressPercent = (currentIndex / examQuestions.length) * 100;
    const isLastQuestion = currentIndex === examQuestions.length - 1;
    const btnAction = isLastQuestion ? "confirmSubmit()" : "nextQuestion()";
    const btnText = isLastQuestion ? "Submit Test" : "Next";
    const prevDisabled = currentIndex === 0 ? "disabled" : "";
    // Students can move on without answering -- a question map lets them see
    // and jump to every question, so they can skim ahead and come back
    // rather than being blocked one at a time. Unanswered ones are caught
    // and listed for them right before final submit instead (confirmSubmit).
    const flagBtnClass = isFlagged ? "btn-warning" : "btn-outline-warning";
    const flagBtnLabel = isFlagged ? "Flagged" : "Flag for Review";

    const paletteHtml = examQuestions.map((qq, i) => {
        const answered = userAnswers[i] !== undefined;
        const flagged = !!flaggedQuestions[i];
        let cls = answered ? 'btn-secondary text-white' : 'btn-outline-secondary';
        if (flagged) cls = 'btn-warning';
        if (i === currentIndex) cls += ' border-primary border-3';
        const titleBits = [flagged ? 'flagged' : null, answered ? 'answered' : 'unanswered'].filter(Boolean).join(', ');
        return `<button type="button" class="btn btn-sm ${cls}" style="width: 2.5rem;" onclick="goToQuestion(${i})" title="Question ${i + 1} (${titleBits})">${i + 1}</button>`;
    }).join(' ');

    // Only for plain MC questions -- matching/image-labeling don't have a
    // flat list of answer choices to step through the same way.
    const canReadAloud = qReadAloud && Array.isArray(q.options);
    const readAloudHtml = !canReadAloud ? '' : !qReadAloud.isActive()
        ? `<button class="btn btn-sm btn-outline-primary fw-bold no-print" onclick="startQuestionReadAloud()">
               <i class="fas fa-volume-up me-1"></i>Read Aloud</button>`
        : `<span class="small text-muted fw-bold no-print">${qReadAloud.stepLabel()}</span>
           <button class="btn btn-sm btn-primary fw-bold no-print" onclick="advanceQuestionReadAloud()">
               ${qReadAloud.isLastStep() ? 'Done' : 'Next ▶'}</button>
           <button class="btn btn-sm btn-outline-secondary no-print" onclick="stopQuestionReadAloud()" title="Stop reading">
               <i class="fas fa-stop"></i></button>`;

    pane.innerHTML = `
        <div class="card shadow-sm border-0 h-100 p-4">
            <div class="text-center mb-4">
                <div class="d-flex justify-content-between small text-muted mb-2">
                    <span><strong>Student:</strong> ${escapeHtml(lName)}, ${escapeHtml(fName)} (${sClass})</span>
                </div>
                <div class="progress mb-3 no-print" style="height: 10px; background-color: var(--secondary-color);">
                    <div class="progress-bar bg-primary" style="width: ${progressPercent}%"></div>
                </div>
                <div class="d-flex flex-wrap justify-content-center gap-1 mb-3 no-print" aria-label="Jump to any question">${paletteHtml}</div>
                <div class="d-flex justify-content-between align-items-start gap-2">
                    <div class="text-start">
                        <h5 class="fw-bold text-primary mb-1">Question ${currentIndex + 1} of ${examQuestions.length}</h5>
                        <p class="small text-muted mb-0">${chapterTitle}</p>
                    </div>
                    <button class="btn btn-sm ${flagBtnClass} fw-bold no-print flex-shrink-0" onclick="toggleFlag()" title="Mark this question to come back to later">
                        <i class="fas fa-flag me-1"></i>${flagBtnLabel}
                    </button>
                </div>
                <h4 class="fw-bold text-dark lh-base mt-3" style="color: var(--primary-color);">${escapeHtml(q.question)}</h4>
                <div class="d-flex align-items-center justify-content-center gap-2 mt-2">${readAloudHtml}</div>
            </div>
            <div class="row mt-4 px-2">${optionsHtml}</div>
            <div class="d-flex justify-content-between mt-auto pt-4 border-top px-2 no-print">
                <button class="btn btn-outline-primary px-4 shadow-sm fw-bold" onclick="prevQuestion()" ${prevDisabled}>Previous</button>
                <button class="btn btn-primary px-5 shadow-sm fw-bold" onclick="${btnAction}">${btnText}</button>
            </div>
        </div>`;

    syncProgress();
}

// Drag-and-drop matching/labeling questions. userAnswers[currentIndex] holds
// a plain {item: target} map as pairs get placed (built up incrementally,
// not all-or-nothing) -- graded for partial credit in processSubmission.
let selectedMatchItem = null;

function renderMatchingQuestion(q) {
    const answers = userAnswers[currentIndex] || {};

    const itemsHtml = q.items.map(item => {
        const isPlaced = answers[item] !== undefined;
        const isSelected = selectedMatchItem === item;
        const cls = isPlaced ? 'border-success bg-light' : (isSelected ? 'border-primary bg-site-secondary' : 'border-secondary');
        return `
            <div class="matching-item card shadow-sm mb-2 ${cls}"
                 draggable="${isPlaced ? 'false' : 'true'}"
                 ondragstart="matchDragStart(event, '${escapeForJsAttr(item)}')"
                 onclick="matchItemClick('${escapeForJsAttr(item)}')"
                 style="cursor:pointer; border-width:2px !important;">
                <div class="card-body py-2 px-3 fw-bold small d-flex justify-content-between align-items-center">
                    <span>${escapeHtml(item)}</span>
                    ${isPlaced ? '<i class="fas fa-check-circle text-success"></i>' : ''}
                </div>
            </div>`;
    }).join('');

    const targetsHtml = q.targets.map(target => {
        const matchedItem = Object.keys(answers).find(item => answers[item] === target);
        return `
            <div class="matching-target card shadow-sm mb-2 ${matchedItem ? 'border-success' : 'border-secondary'}"
                 ondragover="event.preventDefault()"
                 ondrop="matchDrop(event, '${escapeForJsAttr(target)}')"
                 onclick="matchTargetClick('${escapeForJsAttr(target)}')"
                 style="cursor:pointer; border-width:2px !important; min-height:58px;">
                <div class="card-body py-2 px-3 small d-flex justify-content-between align-items-center">
                    <span>${escapeHtml(target)}</span>
                    ${matchedItem
                        ? `<span class="badge bg-success ms-2">${escapeHtml(matchedItem)}</span>`
                        : '<span class="text-muted fst-italic small ms-2">drop here</span>'}
                </div>
            </div>`;
    }).join('');

    return `
        <div class="col-12">
            <p class="text-muted small mb-3"><i class="fas fa-arrows-alt me-1"></i>Drag each item onto its match on the right &mdash; or click an item, then click its match. Click a placed item to undo it.</p>
        </div>
        <div class="col-md-6">
            <h6 class="fw-bold small text-muted mb-2">ITEMS</h6>
            ${itemsHtml}
        </div>
        <div class="col-md-6">
            <h6 class="fw-bold small text-muted mb-2">MATCH TO</h6>
            ${targetsHtml}
        </div>`;
}

function placeMatch(item, target) {
    const answers = { ...(userAnswers[currentIndex] || {}) };
    // A target or item already in use gets freed before the new pairing --
    // one item per target, one target per item.
    Object.keys(answers).forEach(k => { if (answers[k] === target) delete answers[k]; });
    delete answers[item];
    answers[item] = target;
    userAnswers[currentIndex] = answers;
    selectedMatchItem = null;
    renderQuestion();
}

function matchDragStart(event, item) {
    event.dataTransfer.setData('text/plain', item);
}
function matchDrop(event, target) {
    event.preventDefault();
    const item = event.dataTransfer.getData('text/plain');
    if (item) placeMatch(item, target);
}
function matchItemClick(item) {
    const answers = userAnswers[currentIndex] || {};
    if (answers[item] !== undefined) {
        // Already placed -- clicking it again undoes that pairing.
        const updated = { ...answers };
        delete updated[item];
        userAnswers[currentIndex] = Object.keys(updated).length ? updated : undefined;
        renderQuestion();
        return;
    }
    selectedMatchItem = (selectedMatchItem === item) ? null : item;
    renderQuestion();
}
function matchTargetClick(target) {
    if (!selectedMatchItem) return;
    placeMatch(selectedMatchItem, target);
}

// Image labeling: drag/click a text label onto a percentage-positioned zone
// overlaid on a diagram image. userAnswers[currentIndex] holds a plain
// {zoneKey: label} map, same shape/spirit as matching's {item: target}.
let selectedImageLabel = null;

function renderImageLabelingQuestion(q) {
    const answers = userAnswers[currentIndex] || {};
    const usedLabels = new Set(Object.values(answers));

    const zonesHtml = q.zones.map(zone => {
        const placedLabel = answers[zone.key];
        const borderColor = placedLabel ? 'rgba(25,135,84,.85)' : 'rgba(13,110,253,.6)';
        const bgColor = placedLabel ? 'rgba(25,135,84,.18)' : 'rgba(13,110,253,.08)';
        return `
            <div class="labeling-zone"
                 ondragover="event.preventDefault()"
                 ondrop="imageLabelDrop(event, '${escapeForJsAttr(zone.key)}')"
                 onclick="imageZoneClick('${escapeForJsAttr(zone.key)}')"
                 style="position:absolute; left:${zone.left}%; top:${zone.top}%; width:${zone.width}%; height:${zone.height}%;
                        border:3px dashed ${borderColor}; background:${bgColor}; border-radius:6px; padding:2px;
                        display:flex; align-items:center; justify-content:center; text-align:center; cursor:pointer;">
                ${placedLabel ? `<span class="badge bg-success" style="font-size:.68rem; white-space:normal;">${escapeHtml(placedLabel)}</span>` : ''}
            </div>`;
    }).join('');

    // Labels run in a horizontal row across the top rather than a side
    // column, so the image itself -- the thing students actually need to
    // read closely -- gets the full width instead of giving up a third of
    // it to a vertical list.
    const paletteHtml = q.labels.map(label => {
        const isPlaced = usedLabels.has(label);
        const isSelected = selectedImageLabel === label;
        const cls = isPlaced ? 'border-success bg-light' : (isSelected ? 'border-primary bg-site-secondary' : 'border-secondary');
        return `
            <div class="shadow-sm ${cls}"
                 draggable="${isPlaced ? 'false' : 'true'}"
                 ondragstart="imageLabelDragStart(event, '${escapeForJsAttr(label)}')"
                 onclick="imageLabelClick('${escapeForJsAttr(label)}')"
                 style="display:inline-flex; align-items:center; gap:6px; cursor:pointer; border-width:2px !important; border-style:solid; border-radius:20px; padding:6px 14px; font-weight:bold; font-size:.78rem; background:#fff; white-space:nowrap;">
                <span>${escapeHtml(label)}</span>
                ${isPlaced ? '<i class="fas fa-check-circle text-success"></i>' : ''}
            </div>`;
    }).join('');

    return `
        <div class="col-12 mb-2">
            <p class="text-muted small mb-2"><i class="fas fa-arrows-alt me-1"></i>Drag each label onto its correct spot on the image &mdash; or click a label, then click its spot. Click a placed label (or its spot) to undo it.</p>
            <div class="d-flex flex-wrap gap-2 mb-3">
                ${paletteHtml}
            </div>
        </div>
        <div class="col-12">
            <div style="position:relative; width:100%; border-radius:8px; overflow:hidden; border:1px solid #dee2e6; box-shadow:0 2px 8px rgba(0,0,0,.1);">
                <img src="${q.imageUrl}" style="width:100%; display:block;" draggable="false">
                ${zonesHtml}
            </div>
        </div>`;
}

function placeImageLabel(zoneKey, label) {
    const answers = { ...(userAnswers[currentIndex] || {}) };
    Object.keys(answers).forEach(k => { if (answers[k] === label) delete answers[k]; });
    delete answers[zoneKey];
    answers[zoneKey] = label;
    userAnswers[currentIndex] = answers;
    selectedImageLabel = null;
    renderQuestion();
}

function imageLabelDragStart(event, label) {
    event.dataTransfer.setData('text/plain', label);
}
function imageLabelDrop(event, zoneKey) {
    event.preventDefault();
    const label = event.dataTransfer.getData('text/plain');
    if (label) placeImageLabel(zoneKey, label);
}
function imageLabelClick(label) {
    const answers = userAnswers[currentIndex] || {};
    const placedZone = Object.keys(answers).find(k => answers[k] === label);
    if (placedZone) {
        const updated = { ...answers };
        delete updated[placedZone];
        userAnswers[currentIndex] = Object.keys(updated).length ? updated : undefined;
        renderQuestion();
        return;
    }
    selectedImageLabel = (selectedImageLabel === label) ? null : label;
    renderQuestion();
}
function imageZoneClick(zoneKey) {
    const answers = userAnswers[currentIndex] || {};
    if (!selectedImageLabel) {
        if (answers[zoneKey] !== undefined) {
            const updated = { ...answers };
            delete updated[zoneKey];
            userAnswers[currentIndex] = Object.keys(updated).length ? updated : undefined;
            renderQuestion();
        }
        return;
    }
    placeImageLabel(zoneKey, selectedImageLabel);
}

function selectOption(idx) { userAnswers[currentIndex] = idx; renderQuestion(); }
function nextQuestion() { selectedMatchItem = null; selectedImageLabel = null; currentIndex++; renderQuestion(); }
function prevQuestion() { selectedMatchItem = null; selectedImageLabel = null; currentIndex--; renderQuestion(); }
function goToQuestion(i) { if (i >= 0 && i < examQuestions.length) { selectedMatchItem = null; selectedImageLabel = null; currentIndex = i; renderQuestion(); } }
function toggleFlag() { flaggedQuestions[currentIndex] = !flaggedQuestions[currentIndex]; renderQuestion(); }

function confirmSubmit() {
    const unanswered = examQuestions.map((_, i) => i).filter(i => userAnswers[i] === undefined);

    if (unanswered.length > 0) {
        const list = unanswered.map(i => i + 1).join(', ');
        const plural = unanswered.length > 1;
        showDacConfirm(
            "You Have Unanswered Questions",
            `Question${plural ? 's' : ''} ${list} ${plural ? "don't" : "doesn't"} have an answer selected yet. If you submit now, ${plural ? 'they' : 'it'} will be scored as incorrect.\n\nGo back and answer ${plural ? 'them' : 'it'}, or submit anyway?`,
            processSubmission,
            { confirmText: "Submit Anyway", cancelText: "Go Back", onCancel: () => goToQuestion(unanswered[0]) }
        );
        return;
    }

    showDacConfirm(
        examConfig.pretest ? "Submit Pre-Assessment?" : examConfig.finalMix ? "Submit Final Exam?" : "Submit Chapter Exam?",
        "You have reached the end of the exam. Please review your answers if needed.\n\nAre you sure you are ready to submit your final answers for official grading?",
        processSubmission
    );
}

async function downloadPDFReport(event) {
    const btn = event.currentTarget;
    const { jsPDF } = window.jspdf;
    if (!jsPDF) return showDacAlert("Loading", "PDF engine is still loading. Please wait 2 seconds.");

    btn.disabled = true;
    const originalText = btn.innerHTML;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>Generating File...`;

    try {
        const doc = new jsPDF();
        let y = 20;
        doc.setFontSize(22); doc.setTextColor(0, 51, 153); doc.setFont("helvetica", "bold");
        doc.text(examConfig.pretest ? "PRE-ASSESSMENT REPORT" : examConfig.finalMix ? "FINAL EXAM REPORT" : "CHAPTER EXAM REPORT", 105, y, { align: "center" });
        y += 10;
        doc.setFontSize(14); doc.setTextColor(100); doc.setFont("helvetica", "italic");
        doc.text(chapterTitle, 105, y, { align: "center" });
        y += 15;
        doc.setDrawColor(200); doc.line(20, y, 190, y);
        y += 10;
        doc.setFontSize(12); doc.setTextColor(0); doc.setFont("helvetica", "bold");
        doc.text(`STUDENT: ${lName.toUpperCase()}, ${fName.toUpperCase()} (ID: ${studentId})`, 20, y);
        doc.text(`CLASS: ${sClass}`, 190, y, { align: "right" });
        y += 10;
        doc.text(`SCORE: ${finalScore} / ${finalTotal}`, 20, y);
        doc.text(`PERCENTAGE: ${finalPercentage}%`, 190, y, { align: "right" });
        y += 15;
        doc.setFontSize(16); doc.setTextColor(0, 51, 153); doc.text("DETAILED QUESTION REVIEW", 20, y);
        y += 5;
        doc.line(20, y, 190, y);
        y += 12;

        const feedbackMap = {};
        serverFeedback.forEach(item => feedbackMap[item.question.trim()] = item.hint);

        examQuestions.forEach((q, i) => {
            if (y > 250) { doc.addPage(); y = 20; }
            doc.setFontSize(11); doc.setTextColor(0); doc.setFont("helvetica", "bold");
            const qText = doc.splitTextToSize(`Question ${i + 1}: ${q.question}`, 170);
            doc.text(qText, 20, y);
            y += (qText.length * 6);

            const { studentChoice, isCorrect } = gradeQuestion(q, userAnswers[i]);
            const hint = !isCorrect ? feedbackMap[q.question.trim()] : undefined;

            doc.setFont("helvetica", "normal");
            doc.setTextColor(isCorrect ? 0 : 200, isCorrect ? 150 : 0, 0);
            doc.text(`Result: ${isCorrect ? 'CORRECT' : 'INCORRECT'}`, 25, y);
            y += 6;
            doc.setTextColor(0);
            doc.text(`Your Choice: ${studentChoice}`, 25, y);
            y += 8;

            if (!isCorrect && hint) {
                doc.setFontSize(10); doc.setTextColor(80);
                const hText = doc.splitTextToSize(`Study Hint: ${hint}`, 160);
                doc.setFillColor(245, 245, 245); doc.rect(25, y-1, 165, (hText.length * 5) + 4, 'F');
                doc.text(hText, 28, y + 4);
                y += (hText.length * 5) + 10;
            } else {
                y += 5;
            }
        });

        const safeTitle = (chapterTitle || "Assessment").replace(/\s+/g, '_');
        doc.save(`${examConfig.pretest ? 'PreAssessment' : 'ChapterExam'}_${lName}_${fName}_${safeTitle}.pdf`);
    } catch (err) {
        console.error("PDF Error:", err);
        showDacAlert("Download Error", "We couldn't generate the PDF automatically.");
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalText;
    }
}

async function processSubmission() {
    await guardEnsureLoggedIn('submit:' + examProgressId);
    examIsActive = false;
    window.examIsActive = false;
    stopExamTimer();
    try { localStorage.removeItem(getTimerKey()); } catch (e) {}

    const lockdownStyle = document.getElementById('exam-lockdown-css');
    if (lockdownStyle) lockdownStyle.remove();

    const navEl = document.getElementById('nav-placeholder');
    const footerEl = document.getElementById('footer-placeholder');
    const footerNavEl = document.getElementById('footer-nav');
    if (navEl) navEl.style.display = 'block';
    if (footerEl) footerEl.style.display = 'block';
    if (footerNavEl) footerNavEl.style.display = 'block';

    const containerCol = document.getElementById('exam-container')?.parentElement;
    if (containerCol && containerCol.classList.contains('col-12')) {
        containerCol.classList.remove('col-12');
        containerCol.classList.add('col-lg-9');
    }

    const container = document.getElementById('exam-container');
    if (!container) return;
    container.innerHTML = `<div class="text-center p-5"><div class="spinner-border text-primary"></div><h3 class="mt-4 text-primary">Grading & Submitting...</h3></div>`;

    const totalQuestions = examQuestions.length;
    let correctCount = 0; // can be fractional -- a matching question earns partial credit
    const feedbackList = [];
    // Per-question detail for the Most Missed Questions report
    // (server/routes/missed-questions.js) -- this used to only exist
    // transiently in a student's downloaded PDF, so a teacher had to
    // physically collect PDFs to see it. Recording it here, on every real
    // submission, means it's captured automatically going forward.
    const questionDetails = [];
    const MATCHED_TABLE_BY_TYPE = { matching: 'wd_matching_questions', image_label: 'wd_image_labeling_questions' };
    examQuestions.forEach((q, i) => {
        const { studentChoice, isCorrect, partialCredit, isAnswered } = gradeQuestion(q, userAnswers[i]);
        correctCount += partialCredit;
        if (isAnswered && !isCorrect && q.hint) feedbackList.push({ question: q.question.trim(), hint: q.hint });
        questionDetails.push({
            question_id: q.id, matched_table: MATCHED_TABLE_BY_TYPE[q.type] || 'wd_questions',
            question_text: q.question, student_choice: studentChoice, is_correct: isCorrect ? 1 : 0
        });
    });
    // Scored the same way CS scores its unit/final exams: raw correct count
    // out of however many items are actually on this attempt, not
    // normalized to a flat 100 (or any other fixed total) -- a matching
    // question still earns fractional credit for partially-correct pairs,
    // it just doesn't get rescaled afterward.
    finalScore = Math.round(correctCount * 100) / 100;
    finalTotal = totalQuestions;
    finalPercentage = finalTotal > 0 ? Math.round((finalScore / finalTotal) * 100) : 0;
    serverFeedback = feedbackList;

    // Saved progress is cleared only AFTER the score saves (below), so a
    // failed save can still be resumed and submitted again.
    attemptCount++;
    lastSubmissionTime = Date.now();
    saveAttemptData();

    const finalAssignmentKey = examKey;

    // A failed save here used to be silent -- caught, logged to the console
    // only, and the student still saw a normal "Assessment Submitted!"
    // screen with their real score, because everything below this point is
    // computed client-side regardless of whether the save worked. That's
    // exactly how a student can finish an exam, see and print a score, and
    // the gradebook never gets it (confirmed happening live 2026-09-24).
    // gradeSaveFailed now drives a banner on the results screen instead of
    // failing invisibly, and one retry covers a transient blip before
    // declaring it failed.
    let gradeSaveFailed = false;
    // A pre-test saves full completion credit on "ChN Pre-Assessment [15 pts]" and the real accuracy,
    // out of 10, on "...-Score" (same two columns the old pre-test engine, js/quizLogic.js, wrote).
    async function postPretest(body) {
        let r = await fetch('/api/submit-exam', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, ...body })
        });
        while (r.status === 401) {   // logged out: wait for re-login, then send it again
            await guardWaitForLogin('save:' + body.exam_id);
            r = await fetch('/api/submit-exam', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ student_id: studentId, ...body })
            });
        }
        if (!r.ok) {
            if (r.status === 503) {
                try { const errBody = await r.json(); if (errBody.testingPaused) alert(errBody.error); } catch {}
            }
            throw new Error(`submit-exam returned ${r.status}`);
        }
    }
    async function attemptSave() {
        if (examConfig.pretest) {
            await postPretest({ exam_id: finalAssignmentKey, score: 10, total_points: 10 });
            await postPretest({
                exam_id: finalAssignmentKey + '-Score',
                score: finalTotal > 0 ? Math.round(finalScore / finalTotal * 100) / 10 : 0, total_points: 10,
                chapter_title: chapterTitle, report_type: 'DIAGNOSTIC ASSESSMENT REPORT', question_details: questionDetails
            });
            return;
        }
        // A shortened final (config.maxQuestions) is worth maxQuestions points in the gradebook (the server
        // always uses the catalog's total_points). A student who answered more than maxQuestions before it was
        // shortened gets the same PERCENTAGE of those points.
        const maxQ = Number(examConfig.maxQuestions) || 0;
        const postScore = maxQ && finalTotal > 0 && finalTotal !== maxQ ? Math.round(finalScore / finalTotal * maxQ * 100) / 100 : finalScore;
        const postTotal = maxQ || finalTotal;
        let shouldSave = true;
        const gradesRes = await fetch(`/api/student/grades?student_id=${encodeURIComponent(studentId)}`);
        if (gradesRes.ok) {
            const gradesData = await gradesRes.json();
            const existing = (gradesData.responses || []).find(r => r.exam_id === finalAssignmentKey);
            if (existing) {
                const existingScore = Number(existing.score);
                if (existingScore > postScore) shouldSave = false;   // the gradebook keeps the best score
            }
        }
        if (!shouldSave) return;
        const saveBody = JSON.stringify({
            student_id: studentId, exam_id: finalAssignmentKey, score: postScore, total_points: postTotal,
            chapter_title: chapterTitle, report_type: examConfig.finalMix ? 'FINAL EXAM REPORT' : 'CHAPTER EXAM REPORT', question_details: questionDetails
        });
        let saveRes = await fetch('/api/submit-exam', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: saveBody });
        while (saveRes.status === 401) {   // logged out: wait for re-login, then send it again
            await guardWaitForLogin('save:' + finalAssignmentKey);
            saveRes = await fetch('/api/submit-exam', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: saveBody });
        }
        if (!saveRes.ok) {
            if (saveRes.status === 503 || saveRes.status === 403) {
                try {
                    const errBody = await saveRes.json();
                    if (errBody.testingPaused || saveRes.status === 403) alert(errBody.error);
                } catch {}
            }
            throw new Error(`submit-exam returned ${saveRes.status}`);
        }
    }
    try {
        await attemptSave();
    } catch (e1) {
        try {
            await attemptSave(); // one retry -- covers a transient network blip
        } catch (e2) {
            gradeSaveFailed = true;
            console.error("Could not save grade after retry:", e2);
            try {
                fetch('/api/client-error-log', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        message: `submit-exam grade save failed: ${e2.message}`,
                        stack: e2.stack, url: window.location.href, student_id: studentId,
                        context: `processSubmission:${finalAssignmentKey}:score=${finalScore}/${finalTotal}`
                    })
                });
            } catch {}
        }
    }
    if (!gradeSaveFailed) {
        try {
            await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examProgressId)}`, { method: 'DELETE' });
        } catch(e) { console.warn("Could not clear saved progress:", e); }
        if (examConfig.finalMix && Number(examConfig.maxAttempts) > 1) await recordFinalAttempt();
    }

    let badgeHtml = '';
    if (finalPercentage >= 100) badgeHtml = '<span class="badge rounded-pill badge-platinum shadow-sm ms-3 fs-5 align-middle"><i class="fas fa-crown text-dark me-1"></i> Platinum Rank</span>';
    else if (finalPercentage >= 85) badgeHtml = '<span class="badge rounded-pill badge-gold shadow-sm ms-3 fs-5 align-middle"><i class="fas fa-medal text-dark me-1"></i> Gold Rank</span>';
    else if (finalPercentage >= 75) badgeHtml = '<span class="badge rounded-pill badge-silver shadow-sm ms-3 fs-5 align-middle"><i class="fas fa-award text-dark me-1"></i> Silver Rank</span>';

    const feedbackMap = {};
    serverFeedback.forEach(item => feedbackMap[item.question.trim()] = item.hint);

    const reviewHtml = examQuestions.map((q, i) => {
        const { studentChoice, isCorrect } = gradeQuestion(q, userAnswers[i]);
        const hint = !isCorrect ? feedbackMap[q.question.trim()] : undefined;
        const reviewBadgeHtml = isCorrect
            ? `<span class="badge bg-success text-white me-2">✅ Correct</span>`
            : `<span class="badge bg-danger text-white me-2">❌ Incorrect</span>`;
        const hintHtml = (!isCorrect && hint)
            ? `<div class="mt-2 p-2 rounded bg-light border-start border-danger border-4"><p class="small mb-0 text-muted italic">💡 <strong>Study Hint:</strong> ${escapeHtml(hint)}</p></div>`
            : '';
        return `
            <div class="mb-4 border-bottom pb-3 text-start">
                <p class="mb-1 fw-bold text-dark">Q${i + 1}: ${escapeHtml(q.question)}</p>
                <p class="mb-1 small">Your Answer: <span class="${isCorrect ? 'text-success' : 'text-danger'} fw-bold">${escapeHtml(studentChoice)}</span></p>
                <div class="d-flex align-items-center mt-1">${reviewBadgeHtml}</div>
                ${hintHtml}
            </div>`;
    }).join('');

    let isRetake = !examConfig.finalMix && !examConfig.pretest && finalPercentage < 80; // a final or pre-test is one attempt, no retake message
    let boxStyle = isRetake ? "background-color: #FFF2CC; border: 2px solid #ffc107;" : "background-color: var(--site-secondary); border: 2px solid var(--primary-color);";
    let titleText = examConfig.pretest ? "Pre-Assessment Submitted!" : isRetake ? "Assessment Submitted - Retake Required" : "Assessment Submitted!";
    const pretestNote = examConfig.pretest ? `<div class="alert alert-info small mt-3 mb-0">Your full completion credit (10/10) is in the gradebook, and this score is saved as your starting point. You'll take the Chapter ${wdNum(currentChapter)} Test at the end of the chapter. <strong>This pre-assessment can only be taken once.</strong></div>` : '';
    // Pre-assessments sit next to their chapter page: /pre-assessments/x.html -> /year1|year2/x.html
    const chapterPageLink = examConfig.pretest
        ? `<a href="/${(wdInfo(currentChapter) || {}).folder || (currentChapter >= 9 ? 'year2' : 'year1')}/${escapeHtml(window.location.pathname.split('/').pop())}" class="btn btn-primary px-4 shadow-sm">Go to Chapter ${wdNum(currentChapter)} &raquo;</a>` : '';
    let titleColor = isRetake ? "text-warning" : "text-success";
    let retakeMsg = isRetake ? `<div class="alert alert-warning fw-bold mt-3"><i class="fas fa-exclamation-triangle"></i> Score is below 80%. You need to retake this test for exams and projects.</div>` : "";
    if (examConfig.finalMix && Number(examConfig.maxAttempts) > 1 && !gradeSaveFailed) {
        const maxA = Number(examConfig.maxAttempts), left = Math.max(0, maxA - finalAttemptsUsed);
        retakeMsg += `<div class="alert alert-info fw-bold mt-3"><i class="fas fa-rotate-right me-1"></i> This was attempt ${finalAttemptsUsed} of ${maxA}. ${left > 0 ? `You can take it ${left} more time${left === 1 ? '' : 's'}. Your best score counts.` : 'That was your last attempt. Your best score counts.'}</div>`;
    }
    const saveFailedBanner = gradeSaveFailed ? `
        <div class="alert alert-danger fw-bold text-start mb-3">
            <i class="fas fa-triangle-exclamation me-1"></i> Your score below did NOT save to the gradebook (connection problem).
            Screenshot or print this screen right now and show it to your teacher -- do not just retake the exam, this attempt needs to be entered manually.
        </div>` : '';

    container.innerHTML = `
        <div class="card shadow border-success mx-auto text-center" style="max-width: 750px;">
            <div class="card-body p-4 p-md-5">
                ${saveFailedBanner}
                <div class="display-4 mb-3 no-print">${isRetake ? '⚠️' : '✅'}</div>
                <h2 class="fw-bold ${titleColor} mb-3">${titleText}</h2>
                <div class="p-4 rounded text-start" style="${boxStyle}">
                    <h4 class="text-primary mb-1">${escapeHtml(lName)}, ${escapeHtml(fName)}</h4>
                    <p class="small text-muted mb-3">${sClass} | ${chapterTitle} | ID: ${studentId}</p>
                    <div class="d-flex align-items-center mt-2 mb-0">
                        <h1 class="display-3 fw-bold text-primary mb-0">${finalPercentage}%</h1>
                        ${badgeHtml}
                    </div>
                    ${retakeMsg}
                    ${pretestNote}
                    <p class="fw-bold mt-2 mb-4 text-dark border-bottom pb-2">${finalScore} out of ${finalTotal} points</p>
                    <div class="review-section mt-3" style="max-height: 400px; overflow-y: auto; padding-right: 10px;">
                        <h6 class="fw-bold text-primary mb-3">Detailed Performance Review:</h6>
                        ${reviewHtml}
                    </div>
                </div>
                <div class="mt-4 no-print d-flex justify-content-center gap-2">
                    <button onclick="downloadPDFReport(event)" class="btn btn-primary text-white px-4 shadow-sm">📥 Download PDF Report</button>
                    <a href="/student" class="btn btn-primary px-4 shadow-sm">&laquo; Back to Portal</a>
                    ${chapterPageLink}
                </div>
            </div>
        </div>`;
    // WD2 final: Part 2 opens right here, above the Part 1 results, as soon as Part 1 is submitted.
    if (examConfig.practical) {
        container.insertAdjacentHTML('afterbegin', `<div class="alert alert-success text-center fw-bold mx-auto mb-4" style="max-width: 900px;">✅ Part 1 is submitted (your score is below). Now do Part 2: the practical.</div>${practicalCardHtml()}`);
        wirePractical();
        fetchPracticalResult().then(showPracticalResult);
        window.scrollTo(0, 0);
    }
}

window.initExam = initExam;
window.initAdaptiveExam = initExam; // alias for the existing per-page inline config calls
window.selectOption = selectOption;
window.nextQuestion = nextQuestion;
window.prevQuestion = prevQuestion;
window.confirmSubmit = confirmSubmit;
window.processSubmission = processSubmission;
window.checkResume = checkResume;
window.downloadPDFReport = downloadPDFReport;
