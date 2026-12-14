// exam-engine.js
/**
 * COMPUTER SCIENCE SUMMATIVE EXAM ENGINE (PROCTOR EDITION)
 * Uses MariaDB API + auth-guard.js.
 * - Dynamic 5-Question Per Chapter pooling logic (15 or 20 total questions).
 * - Interactive CS Notebook iframe integration.
 * - Grade keep-highest logic preserved.
 *
 * Pre-assessments (pre-assessments/cs-unit-N.html) use it too, with config.pretest and
 * config.pretestId ("Unit3-Pre"): teacher 2026-12-07, "all pre-tests should be just as difficult
 * as the actual chapter or unit test". Same weighted 25-question draw as the unit test page, but
 * one attempt, no unit/retake/school-hours gates, no study guide, and it saves the two pre-test
 * columns -- "UnitN-Pre" (completion, 10/10) and "UnitN-Pre-Score" (number right) -- instead of
 * "UnitN-Exam". Every pretest change is behind pretestMode, so the unit tests run exactly as before.
 */

// ======================================================
// ⚡ EASY TOGGLE SETTINGS (Change true/false here)
// ======================================================
const ENABLE_ATTEMPT_LIMIT = true;   // true = limit to 3 attempts, false = unlimited
const ENABLE_COOLDOWN = true;        // true = 45-min block after submit, false = no block
const ENABLE_WORKSHEET = true;        // true = show side-by-side notebook, false = quiz only
const MAX_ATTEMPTS = 3;
const COOLDOWN_MINUTES = 45;
// ======================================================

// A student's score is computed and shown entirely client-side, before
// the save even happens -- so a save failure was previously invisible:
// they'd see "Assessment Submitted!" while the real score silently never
// reached the gradebook, with nothing logged anywhere (a bare
// console.warn, client-only, never sent to the server). Reports the real
// failure so a repeat of this is diagnosable instead of a mystery.
function logExamSaveError(context, err, extra) {
    try {
        fetch('/api/client-error-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: err && err.message ? err.message : String(err),
                stack: err && err.stack ? err.stack : null,
                url: window.location.href,
                context,
                ...extra,
                userAgent: navigator.userAgent,
                timestamp: new Date().toISOString()
            })
        }).catch(() => {});
    } catch (e) { /* logging must never itself break the exam flow */ }
}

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
        color: #495057 !important;
        border: 2px solid #ced4da !important;
        box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    .badge-gold {
        background: linear-gradient(135deg, #ffd700 0%, #ffeb73 50%, #daa520 100%) !important;
        color: #664d03 !important;
        border: 2px solid #ffc107 !important;
        box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    .badge-silver {
        background: linear-gradient(135deg, #c0c0c0 0%, #e8e8e8 50%, #a9a9a9 100%) !important;
        color: #495057 !important;
        border: 2px solid #adb5bd !important;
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

// Safe Modal Injection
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

// ==========================================
// AUTH GUARD (MariaDB / auth-guard.js)
// ==========================================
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

// Global Variables
let examQuestions = [];
let userAnswers = {};
let flaggedQuestions = {}; // { [questionIndex]: true } -- questions the student marked to revisit
let currentIndex = 0;
let fName = "Unverified";
let lName = "";
let sClass = "N/A";
let studentId = "";
let webhookUrl = "";
let chapterTitle = "";
let examIsActive = false;
let examProgressId = "";
let currentUnit = 1;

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
let pretestMode = false;   // config.pretest: this page is a unit's pre-assessment
let progressDate = '';     // config.progressDate: a paused test keeps ONE save across days (CS Final, teacher 12/14)
let pretestId = "";        // its gradebook id, e.g. "Unit3-Pre"

const COOLDOWN_MS = COOLDOWN_MINUTES * 60 * 1000;
let attemptCount = 0;
let lastSubmissionTime = 0;

// ==========================================
// ATTEMPT TRACKING & COOLDOWN LOGIC
// ==========================================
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

// The CS Final (unit 9): 3 attempts in all, best score kept (12/14). The count lives on the
// server (exam_progress row FinalAttempts_<student>_Final-Exam) so it holds across days and
// devices; a Final-Exam score already in the gradebook counts as at least one attempt.
let csFinalServerAttempts = 0;
const isCsFinal = () => !pretestMode && String(currentUnit) === '9';
const csFinalAttemptsKey = () => `FinalAttempts_${studentId}_Final-Exam`;
async function getCsFinalAttemptsUsed() {
    let counted = 0, submitted = false;
    try {
        const r = await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(csFinalAttemptsKey())}`);
        if (r.ok) { const d = await r.json(); if (d.found) counted = Number(d.count) || 0; }
    } catch (e) { /* fall back to the gradebook below */ }
    try {
        const g = await fetch(`/api/student/grades?student_id=${encodeURIComponent(studentId)}`);
        if (g.ok) { const { responses = [] } = await g.json(); submitted = responses.some(r => r.exam_id === 'Final-Exam'); }
    } catch (e) { /* fails open, like the other gates */ }
    return Math.max(counted, submitted ? 1 : 0);
}
async function recordCsFinalAttempt() {
    csFinalServerAttempts = Math.max(csFinalServerAttempts + 1, attemptCount);
    try {
        await fetch('/api/student/exam-progress', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, exam_id: csFinalAttemptsKey(), count: csFinalServerAttempts, timestamp: Date.now() })
        });
    } catch (e) { console.warn('Could not record the CS Final attempt:', e); }
}

function canTakeExam() {
    // Check attempt count (if enabled)
    if (ENABLE_ATTEMPT_LIMIT && attemptCount >= MAX_ATTEMPTS) {
        return { allowed: false, reason: 'attempts', message: `You have reached the maximum of ${MAX_ATTEMPTS} attempts for this exam.` };
    }
    
    // Check cooldown time (if enabled)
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
            <div class="display-4 my-4 fw-bold text-primary" id="cooldown-countdown">
                <strong>--:--</strong>
            </div>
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
        const now = Date.now();
        const remaining = cooldownEndTime - now;

        if (remaining <= 0) {
            window.location.reload();
            return;
        }

        const mins = Math.floor(remaining / 60000);
        const secs = Math.floor((remaining % 60000) / 1000);

        const countdownEl = document.getElementById('cooldown-countdown');
        if (countdownEl) {
            countdownEl.innerHTML = `<strong>${mins}:${secs.toString().padStart(2, '0')}</strong>`;
        }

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
            attemptCount = 0;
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
}

// EMBEDDED FALLBACK QUESTIONS FOR EXAM ENGINE (when API is empty)
// Unit 0: Office Productivity - used when database has no questions
const csExamFallbackQuestions = {
    0: [
        { chapter: 0, question: "What is the primary function of Microsoft Word?", options: ["Word Processing", "Spreadsheet Calculations", "Presentation Graphics", "Database Management"], answer: "Word Processing" },
        { chapter: 0, question: "Which Excel feature automatically calculates values in cells?", options: ["Formulas", "Images", "Comments", "Page Layout"], answer: "Formulas" },
        { chapter: 0, question: "In Excel, what is a group of related cells called?", options: ["Range", "Chart", "Pivot Table", "Macro"], answer: "Range" },
        { chapter: 0, question: "What file extension do modern Word documents use?", options: [".docx", ".doc", ".txt", ".rtf"], answer: ".docx" },
        { chapter: 0, question: "PowerPoint is primarily used for:", options: ["Creating presentations", "Writing code", "Managing databases", "Sending emails"], answer: "Creating presentations" },
        { chapter: 0, question: "What does PDF stand for?", options: ["Portable Document Format", "Personal Data File", "Print Document First", "Protected Digital Format"], answer: "Portable Document Format" },
        { chapter: 0, question: "Which Microsoft Office application is best for budgets?", options: ["Excel", "Word", "PowerPoint", "Access"], answer: "Excel" },
        { chapter: 0, question: "OneDrive is Microsoft's:", options: ["Cloud Storage", "Email Service", "Web Browser", "Antivirus"], answer: "Cloud Storage" },
        { chapter: 0, question: "What is the intersection of a row and column in Excel called?", options: ["Cell", "Block", "Grid", "Box"], answer: "Cell" },
        { chapter: 0, question: "Which Office app creates professional resumes?", options: ["Word", "Excel", "PowerPoint", "Outlook"], answer: "Word" }
    ],
    a: [
        { chapter: "a", question: "What component pulls heat away from the CPU?", options: ["Heat Sink", "Power Supply", "Cooling Fan", "RAM"], answer: "Heat Sink" },
        { chapter: "a", question: "CPU speed is measured in:", options: ["GHz", "GB", "MBps", "dpi"], answer: "GHz" },
        { chapter: "a", question: "A 3.0 GHz CPU handles how many cycles per second?", options: ["3 Billion", "3 Million", "3 Thousand", "3 Trillion"], answer: "3 Billion" },
        { chapter: "a", question: "External devices like printers are called:", options: ["Peripherals", "Components", "Nodes", "Modules"], answer: "Peripherals" },
        { chapter: "a", question: "Which processor handles graphics?", options: ["GPU", "CPU", "RAM", "BIOS"], answer: "GPU" },
        { chapter: "a", question: "Motherboard size is called:", options: ["Form Factor", "Layout", "Design", "Architecture"], answer: "Form Factor" },
        { chapter: "a", question: "Permanent memory that cannot be easily erased is:", options: ["ROM", "RAM", "Cache", "Virtual Memory"], answer: "ROM" },
        { chapter: "a", question: "What boots the computer?", options: ["BIOS/UEFI", "Windows", "Kernel", "Driver"], answer: "BIOS/UEFI" },
        { chapter: "a", question: "The on/off switch in a CPU is a:", options: ["Transistor", "Capacitor", "Resistor", "Diode"], answer: "Transistor" },
        { chapter: "a", question: "Transistors double every two years is:", options: ["Moore's Law", "Gates' Principle", "Turing's Theory", "Silicon Rule"], answer: "Moore's Law" }
    ]
};

// Fetch questions from the API based on unit number
async function fetchExamQuestionsFromAPI(unitNum) {
    console.log("[examLogicCS] fetchExamQuestionsFromAPI called with unit:", unitNum);
    try {
        const apiUrl = `/api/cs-exam-questions?unit=${unitNum}`;
        console.log("[examLogicCS] Fetching from:", apiUrl);
        
        const response = await fetch(apiUrl);
        console.log("[examLogicCS] Response status:", response.status);
        
        if (!response.ok) {
            const errText = await response.text();
            console.error("[examLogicCS] API error response:", errText);
            throw new Error('Failed to fetch questions: ' + response.status);
        }
        
        const data = await response.json();
        console.log("[examLogicCS] API response:", JSON.stringify(data).substring(0, 500));
        
        if (!data.questions || data.questions.length === 0) {
            console.error("[examLogicCS] WARNING: API returned 0 questions!");
            console.error("[examLogicCS] Using embedded fallback for unit:", unitNum);
            
            // Try embedded fallback first
            let fallbackKey = unitNum;
            if (unitNum === "a" || unitNum === "A") fallbackKey = "a";
            
            // Try to find fallback - convert string "0" to number 0 for object key
            if (csExamFallbackQuestions[fallbackKey]) {
                console.log("[examLogicCS] Using embedded fallback questions:", csExamFallbackQuestions[fallbackKey].length);
                return csExamFallbackQuestions[fallbackKey];
            }
            
            // Try numeric to string conversion
            if (typeof unitNum === 'number' && csExamFallbackQuestions[String(unitNum)]) {
                return csExamFallbackQuestions[String(unitNum)];
            }
            
            // Try string to number conversion  
            if (typeof unitNum === 'string' && csExamFallbackQuestions[parseInt(unitNum, 10)]) {
                return csExamFallbackQuestions[parseInt(unitNum, 10)];
            }
            
            // Try legacy format
            if ((unitNum === "a" || unitNum === "A") && csExamFallbackQuestions["a"]) {
                return csExamFallbackQuestions["a"];
            }
            
            return [];
        }
        
        return data.questions || [];
    } catch (e) {
        console.error("[examLogicCS] Exception in fetchExamQuestionsFromAPI:", e.message);
        console.error("[examLogicCS] Stack:", e.stack);
        
        // Try fallback on exception too
        let fallbackKey = unitNum;
        if (unitNum === "a" || unitNum === "A") fallbackKey = "a";
        if (csExamFallbackQuestions[fallbackKey]) {
            console.log("[examLogicCS] Exception - using embedded fallback:", csExamFallbackQuestions[fallbackKey].length);
            return csExamFallbackQuestions[fallbackKey];
        }
        
        return [];
    }
}

// Fetch questions for multiple units (used for weighted mixing)
async function fetchQuestionsForWeightedMix(targetUnit) {
    const allQuestions = {};
    
    // Handle chapter "a" as a special case (only fetch for "a")
    if (targetUnit === "a") {
        allQuestions["a"] = await fetchExamQuestionsFromAPI("a");
        return allQuestions;
    }
    
    // Handle numeric units - fetch from 1 up to target unit
    const targetNum = parseInt(targetUnit, 10);
    for (let u = 1; u <= targetNum; u++) {
        const questions = await fetchExamQuestionsFromAPI(u);
        allQuestions[u] = questions;
    }
    
    return allQuestions;
}

// Weighted question mixing logic with new distribution for units a-8
function getWeightedQuestions(allQuestionsByUnit, targetUnit, totalQuestions = 25) {
    // Target unit = 100 - 5*(number of prior units); every prior unit back
    // to Unit 1 gets a flat 5% slice, never a unit that hasn't been taught
    // yet. Unit 3 previously pulled 5% from Unit 4 (a FUTURE unit) instead
    // of Unit 1 -- a real bug, not a data problem, that put untaught
    // content on the test. Units 5-7 also silently dropped the most
    // distant prior units instead of including all of them, which on top
    // of not matching the intended formula meant the percentages never
    // actually summed to 100 (the shortfall got silently absorbed into the
    // target unit's own share instead).
    const weights = {
        a: { a: 100 },
        1: { 1: 100 },
        2: { 2: 95, 1: 5 },
        3: { 3: 90, 2: 5, 1: 5 },
        4: { 4: 85, 3: 5, 2: 5, 1: 5 },
        5: { 5: 80, 4: 5, 3: 5, 2: 5, 1: 5 },
        6: { 6: 75, 5: 5, 4: 5, 3: 5, 2: 5, 1: 5 },
        7: { 7: 70, 6: 5, 5: 5, 4: 5, 3: 5, 2: 5, 1: 5 },
        8: { 8: 65, 7: 5, 6: 5, 5: 5, 4: 5 }
    };
    
    const unitWeights = weights[targetUnit] || { [targetUnit]: 100 };
    const selectedQuestions = [];
    
    // Calculate how many questions to pull from each unit
    const questionsPerUnit = {};
    for (const unit in unitWeights) {
        questionsPerUnit[unit] = Math.round(totalQuestions * (unitWeights[unit] / 100));
    }
    
    // Ensure we get exactly totalQuestions
    let totalAllocated = Object.values(questionsPerUnit).reduce((a, b) => a + b, 0);
    if (totalAllocated < totalQuestions) {
        // Add remaining to target unit
        questionsPerUnit[targetUnit] += (totalQuestions - totalAllocated);
    }
    
// Shuffle and select questions from each unit
    for (const unit in questionsPerUnit) {
        const count = questionsPerUnit[unit];
        const unitQuestions = [...(allQuestionsByUnit[unit] || [])];
        
        // Shuffle the questions for this unit
        for (let i = unitQuestions.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [unitQuestions[i], unitQuestions[j]] = [unitQuestions[j], unitQuestions[i]];
        }
        
        selectedQuestions.push(...unitQuestions.slice(0, count));
    }
    
    // Final shuffle of all selected questions
    for (let i = selectedQuestions.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [selectedQuestions[i], selectedQuestions[j]] = [selectedQuestions[j], selectedQuestions[i]];
    }
    
    return selectedQuestions.slice(0, totalQuestions);
}

let tabSwitchCount = 0;
let tabLockdownActive = false;

let serverFeedback = [];
let studyGuide = null;
let finalScore = 0;
let finalTotal = 0;
let finalPercentage = 0;

function escapeHtml(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// Single source of truth for "what did the student answer, and was it
// right" -- used by the score tally, the on-screen review, the PDF report,
// and the missed-questions capture, so the four can never drift apart on
// what counts as correct again.
function gradeQuestion(q, answer) {
    const isAnswered = answer !== undefined && q.options && q.options.length > 0;
    const studentChoice = isAnswered ? q.options[answer] : 'Unanswered';
    const correctAnswer = q.answer || (q.options ? q.options[0] : '');
    const isCorrect = isAnswered && studentChoice.toLowerCase().trim() === correctAnswer.toLowerCase().trim();
    return { studentChoice, isCorrect, isAnswered };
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

// Units 1-7 are the real sequential curriculum (see CS_MAP in
// admin/due-dates.html); Unit 0 is a standalone intro assessment with no
// prerequisite, and Unit 8 is an orphaned page not linked anywhere on the
// site, so neither gets gated. Unit 1 has no PREVIOUS unit to score-check
// but still has its own Unit Project, so it's included here now too (the
// server-side check skips the score half for Unit 1 on its own).
async function checkUnitPrerequisite(unit) {
    const unitNum = parseInt(unit, 10);
    // 9 is cs-final-exam.html's own number for the CS Final (there is no real Unit 9). It locks
    // until the class's final day, or early with 80%+ on every unit test and the Unit 3-7 Projects
    // finished (server/routes/gradebook.js checkCsFinalPrereq).
    const isFinal = unitNum === 9;
    if (!isFinal && (isNaN(unitNum) || unitNum < 1 || unitNum > 7)) return { ok: true };

    const examId = isFinal ? 'Final-Exam' : `Unit${unitNum}-Exam`;
    try {
        // Shared with the real server-side gate (server/routes/gradebook.js)
        // instead of duplicating the score check here -- this version also
        // checks unit_prereq_overrides, so a teacher's unlock (from either
        // the admin tool or the code box below) actually takes effect here
        // instead of leaving the student stuck on this screen forever.
        const res = await fetch(`/api/exam/check-prerequisite?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examId)}`);
        if (!res.ok) return { ok: true }; // fail open on an API hiccup
        return await res.json();
    } catch (e) {
        console.error('[examLogicCS] Prerequisite check failed:', e);
        return { ok: true }; // fail open -- server-side check is the real gate
    }
}

// "Mon 12/14" from the lock's "2026-12-14".
function csFinalDayLabel(iso) {
    const d = new Date(`${iso}T12:00:00`);
    return isNaN(d) ? '' : `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}`;
}

function renderPrerequisiteBlock(prereq, unit) {
    const container = document.getElementById('exam-container');
    if (!container) return;
    const unitExamId = prereq.final ? 'Final-Exam' : `Unit${parseInt(unit, 10)}-Exam`;

    const reasonsHtml = [];
    if (prereq.final) {
        const pctNeeded = prereq.earlyPct || 80;
        const items = [...(prereq.missingExams || []).map(n => `<li>Take the <strong>Unit ${n} Test</strong> and get ${pctNeeded}% or better</li>`),
            ...(prereq.lowExams || []).map(x => `<li>Get ${pctNeeded}% or better on the <strong>Unit ${x.unit} Test</strong> (your best is ${x.pct}%)</li>`),
            ...(prereq.missingProjects || []).map(n => `<li>Finish the <strong>Unit ${n} Project</strong>: upload it, then get your self review AND peer review in</li>`)];
        const day = prereq.finalDay ? csFinalDayLabel(prereq.finalDay) : '';
        if (day) reasonsHtml.push(`<p class="mb-2 fs-5">The CS Final opens for your class on <strong>${day}</strong>.</p>`);
        reasonsHtml.push(`<p class="mb-2">To take it early, you need ${pctNeeded}% or better on every Unit 1&ndash;7 test and the Unit 3&ndash;7 Projects done. You still need to:</p>
            <ul class="text-start d-inline-block mb-3">${items.join('')}</ul>`);
    }
    if (prereq.preScaleOk === false || prereq.preTestOk === false) {
        const missing = [prereq.preScaleOk === false ? 'the <strong>Pre-Scale</strong>' : '', prereq.preTestOk === false ? 'the <strong>Pre-Test (Diagnostic)</strong>' : ''].filter(Boolean).join(' and ');
        reasonsHtml.push(`<p class="mb-1">You need to finish ${missing} for this unit before you can take the exam.</p>
            <p class="text-muted small mb-3">Find them on the Pre-Scale and Diagnostic tabs back in the workspace.</p>`);
    }
    if (prereq.scoreOk === false) {
        const prevLabel = prereq.prevExamId.replace(/-/g, ' ').replace('Exam', 'Exam');
        reasonsHtml.push(`<p class="mb-1">You need a score of at least <strong>60%</strong> on <strong>${escapeHtml(prevLabel)}</strong> to unlock this exam.</p>
            <p class="text-muted small mb-3">Your current score on ${escapeHtml(prevLabel)}: ${(prereq.pct || 0).toFixed(0)}%</p>`);
    }
    if (prereq.projectOk === false) {
        reasonsHtml.push(`<p class="mb-1">You need to complete this unit's <strong>Project</strong> first — both a <strong>self review</strong> AND an in-person <strong>peer review</strong> have to be submitted.</p>
            <p class="text-muted small mb-3">Find it on the Unit Project tab back in the workspace.</p>`);
    }

    container.innerHTML = `
        <div class="alert alert-warning text-center shadow p-5">
            <h4 class="fw-bold"><i class="fas fa-lock me-2"></i>${prereq.final ? 'The CS Final Is Locked' : 'This Unit Is Locked'}</h4>
            ${reasonsHtml.join('')}
            <a href="/cs-interactive.html" data-back-to-class class="btn btn-warning fw-bold">&laquo; Back to Class</a>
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
                body: JSON.stringify({ student_id: studentId, unit_exam_id: unitExamId, code })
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

// After a failed attempt (<80%), a retake is blocked until the teacher
// clears the required next step (notes after attempt 1, worksheets after
// attempt 2) -- real enforcement is server-side in /api/submit-exam, this
// is just the up-front locked screen so a student isn't retaking a test
// that won't be accepted.
async function checkRetakeGate(unit) {
    const unitNum = parseInt(unit, 10);
    if (isNaN(unitNum)) return { ok: true };
    const examId = `Unit${unitNum}-Exam`;
    try {
        const res = await fetch(`/api/exam/retake-status?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examId)}`);
        if (!res.ok) return { ok: true }; // fail open on an API hiccup
        return await res.json();
    } catch (e) {
        console.error('[examLogicCS] Retake gate check failed:', e);
        return { ok: true }; // fail open -- server-side check is the real gate
    }
}

function renderRetakeBlock(requirement, message, unit) {
    const container = document.getElementById('exam-container');
    if (!container) return;
    const label = requirement === 'notes' ? 'Write Your Notes First' : 'Finish Your Unit Work First';
    const unitNum = parseInt(unit, 10);
    const flashcardsLink = !isNaN(unitNum)
        ? `<a href="/cs-flashcards.html?unit=${unitNum}" target="_blank" class="btn btn-outline-primary fw-bold ms-2"><i class="fas fa-layer-group me-1"></i> Study Flashcards</a>`
        : '';
    container.innerHTML = `
        <div class="alert alert-warning text-center shadow p-5">
            <h4 class="fw-bold"><i class="fas fa-lock me-2"></i>${label}</h4>
            <p class="mb-4">${escapeHtml(message)}</p>
            <a href="/cs-interactive.html" data-back-to-class class="btn btn-warning fw-bold">&laquo; Back to Class</a>${flashcardsLink}
        </div>`;
}

// Tests only open 7am-4pm on real school days -- real enforcement is
// server-side in /api/submit-exam, this is just the up-front locked screen.
async function checkTestingWindow() {
    try {
        const res = await fetch('/api/exam/testing-window-status');
        if (!res.ok) return { ok: true }; // fail open on an API hiccup
        return await res.json();
    } catch (e) {
        console.error('[examLogicCS] Testing window check failed:', e);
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
            <a href="/cs-interactive.html" data-back-to-class class="btn btn-warning fw-bold">&laquo; Back to Class</a>
        </div>`;
}

async function initExam(config) {
    // Extract unit number from config if provided (default to "a")
    currentUnit = config.unit || config.chapter || "a";
    pretestMode = !!config.pretest;
    progressDate = config.progressDate || '';
    pretestId = config.pretestId || `Unit${currentUnit}-Pre`;

    let pool = Array.isArray(config) ? config : (config.questions || []);
    
    // Handle backward compatibility - convert old chapter config to unit
    if (!config.unit && config.chapter) {
        currentUnit = config.chapter;
    }
    
    // If no questions provided, fetch from API
    if (pool.length === 0 && currentUnit) {
        // Check if weighted mixing is enabled for unit 2+
        if (config.useWeightedMix && currentUnit > 1) {
            console.log("[examLogicCS] Using weighted question mix for unit:", currentUnit);
            const allQuestions = await fetchQuestionsForWeightedMix(currentUnit);
            pool = getWeightedQuestions(allQuestions, currentUnit, config.questionCount || 25);
        } else {
            console.log("[examLogicCS] Fetching questions from API for unit:", currentUnit);
            pool = await fetchExamQuestionsFromAPI(currentUnit);
        }
    }

    // COMPUTER SCIENCE LOGIC: Exact 5 Questions per chapter pulled dynamically
    if (config.perChapter) {
        const questionsByChapter = {};
        pool.forEach(q => {
            if (!questionsByChapter[q.chapter]) questionsByChapter[q.chapter] = [];
            questionsByChapter[q.chapter].push(q);
        });

        const selectedQuestions = [];
        for (const chapter in questionsByChapter) {
            const chapterPool = [...questionsByChapter[chapter]];
            for (let i = chapterPool.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [chapterPool[i], chapterPool[j]] = [chapterPool[j], chapterPool[i]];
            }
            selectedQuestions.push(...chapterPool.slice(0, config.perChapter));
        }

        for (let i = selectedQuestions.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [selectedQuestions[i], selectedQuestions[j]] = [selectedQuestions[j], selectedQuestions[i]];
        }
        examQuestions = selectedQuestions;
    } else {
        let shuffledPool = [...pool];
        for (let i = shuffledPool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffledPool[i], shuffledPool[j]] = [shuffledPool[j], shuffledPool[i]];
        }
        const count = config.questionCount || Math.min(20, shuffledPool.length);
        examQuestions = shuffledPool.slice(0, count);
    }

    // Shuffle Options within each question
    examQuestions = examQuestions.map(q => {
        let opts = [...q.options];
        for (let i = opts.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [opts[i], opts[j]] = [opts[j], opts[i]];
        }
        return { ...q, options: opts };
    });

// MARIADB ONLY - No Google Sheets webhook
    webhookUrl = "";

    chapterTitle = config.chapterTitle || document.title || "Assessment";
    userAnswers = {};
    currentIndex = 0;

    // Show loading state while auth resolves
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

    // Sequential unlock: Unit N (2-7) requires 60%+ on Unit N-1's exam. Real
    // enforcement lives server-side in /api/submit-exam -- this is just the
    // friendly heads-up so a student isn't left guessing why their score
    // never saved. Fails open on a network hiccup rather than hard-locking
    // someone who's actually eligible.
    // A pre-test has none of the unit test's gates (the workspace only opens it after the
    // Pre-Scale, and pre-tests were never limited to school hours); it is one attempt instead.
    if (pretestMode) {
        if (await hasTakenPretest()) { renderPretestTakenBlock(); return; }
    } else {
    const prereq = await checkUnitPrerequisite(currentUnit);
    if (!prereq.ok) {
        renderPrerequisiteBlock(prereq, currentUnit);
        return;
    }

    const retakeGate = await checkRetakeGate(currentUnit);
    if (!retakeGate.ok) {
        renderRetakeBlock(retakeGate.requirement, retakeGate.message, currentUnit);
        return;
    }

    const windowGate = await checkTestingWindow();
    if (!windowGate.ok) {
        renderTestingWindowBlock(windowGate.reason, windowGate.label);
        return;
    }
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

    const todayStr = new Date().toISOString().split('T')[0];
    const safeTitle = (chapterTitle || "Assessment").replace(/\s+/g, '_');
    // A paused test (config.progressDate) keeps one save under that date, so a student who runs out of
    // class time picks up where they left off on another day (and after 4 PM, when the UTC date flips).
    examProgressId = `${pretestMode ? 'PreTest' : 'Summative'}_${studentId}_${safeTitle}_${progressDate || todayStr}`;
    if (isCsFinal()) csFinalServerAttempts = await getCsFinalAttemptsUsed();

    renderAuthScreen();
}

// One attempt per pre-test: a score in the gradebook locks it. The teacher reopens it by
// clearing that student's score, as before. Fails open on a network hiccup.
async function hasTakenPretest() {
    try {
        const res = await fetch(`/api/student/grades?student_id=${encodeURIComponent(studentId)}`);
        if (!res.ok) return false;
        const { responses = [] } = await res.json();
        return responses.some(r => r.exam_id === pretestId && r.score !== null && r.score !== undefined && r.score !== '');
    } catch (e) {
        console.error('[examLogicCS] Pre-test attempt check failed:', e);
        return false;
    }
}

function renderPretestTakenBlock() {
    const container = document.getElementById('exam-container');
    if (!container) return;
    container.innerHTML = `
        <div class="alert alert-info text-center shadow p-5">
            <h4 class="fw-bold"><i class="fas fa-check-circle me-2"></i>Pre-Assessment Already Taken</h4>
            <p class="mb-4">You already took the ${escapeHtml(chapterTitle)}. Each pre-assessment can only be taken once. If you need to take it again, ask Ms. Miller.</p>
            <a href="/cs-interactive.html" data-back-to-class class="btn btn-primary fw-bold">&laquo; Back to Class</a>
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

    // Check attempt and cooldown restrictions
    loadAttemptData();
    if (isCsFinal()) attemptCount = Math.max(attemptCount, csFinalServerAttempts);
    const examPermission = pretestMode ? { allowed: true } : canTakeExam(); // a pre-test is one attempt (hasTakenPretest), not 3 tries + cooldown
    
    if (!examPermission.allowed) {
        if (examPermission.reason === 'attempts') {
            showAttemptLimitMessage();
            return;
        } else if (examPermission.reason === 'cooldown') {
            showCooldownMessage(examPermission.remainingMs);
            return;
        }
    }

    const container = document.getElementById('exam-container');
    if (!container) return;

    container.innerHTML = `
        <div class="card shadow border-primary mx-auto" style="max-width: 550px;">
            <div class="card-header bg-primary text-center py-3">
                <h4 class="mb-0 text-white gochi">${pretestMode ? 'Pre-Assessment' : 'Summative Assessment'}</h4>
            </div>
            <div class="card-body p-4 text-center">
                <h5 class="text-primary mb-3">${chapterTitle}</h5>
                ${pretestMode ? `
                <div class="alert alert-light border border-secondary small text-start mb-4">
                    <strong>This is built just like the Unit Test</strong>: the same question bank and the same number of questions${(String(currentUnit) === 'a' || String(currentUnit) === '1') ? '' : ', including a few review questions from earlier units'}. You get <strong>one try</strong>. It shows what you already know before the unit starts, so you can see how much you grow by the test.
                </div>` : ''}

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

async function checkResume() {
    const footer = document.getElementById('auth-footer');
    if (footer) footer.innerHTML = `<div class="spinner-border text-primary"></div><p class="small mt-2">Checking for saved progress...</p>`;

    try {
        const res = await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examProgressId)}`);
        if (res.ok) {
            const data = await res.json();
            if (data.found && progressDate) {
                // Paused test: always pick up where they left off (no "Resume?" to cancel by mistake).
                userAnswers = data.userAnswers || {};
                flaggedQuestions = data.flaggedQuestions || {};
                currentIndex = data.currentIndex || 0;
                examQuestions = data.examQuestions || examQuestions;
                const done = examQuestions.filter((q, i) => userAnswers[i] !== undefined && userAnswers[i] !== null && userAnswers[i] !== '').length;
                showDacAlert("Welcome back", `Your saved answers are back: ${done} of ${examQuestions.length} answered. Pick up where you left off.`);
            } else if (data.found) {
                const hoursSinceSave = (Date.now() - (data.timestamp || 0)) / (1000 * 60 * 60);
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

// Global function to cleanly handle iframe lockdown styling without nested quotes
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
                display: none !important;
                opacity: 0 !important;
                pointer-events: none !important;
                height: 0 !important;
                overflow: hidden !important;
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
        // Conditionally show worksheet/notebook based on ENABLE_WORKSHEET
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
<iframe src="/cs-notebook.html?chapterLabel=${encodeURIComponent('Unit ' + currentUnit + ' Exam Scratchpad')}" onload="window.lockdownIframe(this)" style="width: 100%; height: 100%; border: none;"></iframe>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        } else {
            // Worksheet disabled - show only quiz pane
            examContainer.innerHTML = `
                <div class="row g-4">
                    <div class="col-12" id="quiz-pane"></div>
                </div>
            `;
        }
    }

    renderQuestion();
    setupTabLockdown();
}

async function syncProgress() {
    if (!examIsActive || !studentId) return;
    try {
        const res = await fetch('/api/student/exam-progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                student_id: studentId,
                exam_id: examProgressId,
                currentIndex,
                userAnswers,
                flaggedQuestions,
                examQuestions,
                timestamp: Date.now()
            })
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

    // Defensive check for empty questions
    if (!examQuestions || examQuestions.length === 0) {
        pane.innerHTML = `
            <div class="alert alert-danger text-center">
                <h4>No Questions Available</h4>
                <p>Please contact your instructor - the question bank is empty for this unit.</p>
                <p class="small text-muted">Error: examQuestions array is empty</p>
            </div>`;
        return;
    }

    const q = examQuestions[currentIndex];
    const isFlagged = !!flaggedQuestions[currentIndex];

    const optionsHtml = q.options.map((opt, i) => {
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

    // Pre-calculate clean variables to prevent IDE syntax parsers from breaking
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

function selectOption(idx) { userAnswers[currentIndex] = idx; renderQuestion(); }
function nextQuestion() { currentIndex++; renderQuestion(); }
function prevQuestion() { currentIndex--; renderQuestion(); }
function goToQuestion(i) { if (i >= 0 && i < examQuestions.length) { currentIndex = i; renderQuestion(); } }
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
        pretestMode ? "Submit Pre-Assessment?" : "Submit Summative Assessment?",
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
        doc.text(pretestMode ? "PRE-ASSESSMENT REPORT" : "SUMMATIVE ASSESSMENT REPORT", 105, y, { align: "center" });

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
            if (isCorrect) { doc.setTextColor(0, 150, 0); }
            else { doc.setTextColor(200, 0, 0); }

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
        doc.save(`${pretestMode ? 'PreAssessment' : 'Summative'}_${lName}_${fName}_${safeTitle}.pdf`);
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

    const payload = {
        studentId: String(studentId), firstName: fName, lastName: lName, studentClass: sClass,
        chapter: chapterTitle, testType: "Summative", notesUrl: "Side-by-Side Digital Notebook Module", total: examQuestions.length,
        answers: examQuestions.map((q, i) => ({
            question: q.question.trim(),
            selected: userAnswers[i] !== undefined ? q.options[userAnswers[i]].trim() : "Unanswered"
        }))
    };

    // Declared here (not inside the try block below) so it's still in scope
    // down at the /api/submit-exam call, which happens after that block ends.
    let questionDetails = [];

    try {
        // Calculate score using MariaDB (not Google Sheets webhook)
        const totalQuestions = examQuestions.length;
        let correctCount = 0;
        const feedbackList = [];
        // Per-chapter tally (q.chapter is the real chapter_number the
        // question bank already tags each question with, from
        // /api/cs-exam-questions) -- only meaningful on the Final, which is
        // the only exam mixing questions across many chapters at once, but
        // harmless to compute everywhere.
        const chapterTally = {};

        examQuestions.forEach((q, i) => {
            const { studentChoice, isCorrect, isAnswered } = gradeQuestion(q, userAnswers[i]);
            if (isAnswered) {
                if (isCorrect) {
                    correctCount++;
                } else if (q.hint) {
                    feedbackList.push({ question: q.question.trim(), hint: q.hint });
                }
                if (q.chapter !== undefined && q.chapter !== null) {
                    const key = String(q.chapter);
                    if (!chapterTally[key]) chapterTally[key] = { correct: 0, total: 0 };
                    chapterTally[key].total++;
                    if (isCorrect) chapterTally[key].correct++;
                }
            }
            questionDetails.push({
                question_id: q.id, matched_table: 'questions', question_text: q.question,
                student_choice: studentChoice, is_correct: isCorrect ? 1 : 0
            });
        });

        finalScore = correctCount;
        finalTotal = totalQuestions;
        finalPercentage = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
        serverFeedback = feedbackList;

        // Personalized study guide: the cumulative Final OR a real unit exam
        // (1-7 -- same range checkUnitPrerequisite treats as real), only on
        // a failing score, grounded in which real chapters this attempt's
        // wrong answers actually came from (server/routes/assessments.js
        // maps that back to the real course map + worksheet bank). A unit
        // exam passes its own unit number so the guide only ever names that
        // unit's own chapters -- see buildStudyGuide's restrictUnit comment
        // for why the weighted-mix review questions from prior units are
        // deliberately excluded there.
        studyGuide = null;
        const isCumulativeFinal = chapterTitle === 'CS Final Exam';
        const realUnitNum = parseInt(currentUnit, 10);
        const isRealUnitExam = !isCumulativeFinal && !isNaN(realUnitNum) && realUnitNum >= 1 && realUnitNum <= 7;
        if (!pretestMode && (isCumulativeFinal || isRealUnitExam) && finalPercentage < 80) {
            try {
                const guideRes = await fetch('/api/student/study-guide/generate', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        student_id: studentId, chapter_tally: chapterTally, overall_pct: finalPercentage,
                        unit: isRealUnitExam ? realUnitNum : null
                    })
                });
                if (guideRes.ok) {
                    const guideData = await guideRes.json();
                    studyGuide = guideData.guide || null;
                }
            } catch (e) { console.error('[examLogicCS] Study guide generation failed:', e); }
        }
    } catch (err) {
        console.error("Scoring error:", err);
        finalScore = 0;
        finalTotal = examQuestions.length;
        finalPercentage = 0;
    }

// Saved progress is now cleared only AFTER the score saves (below), so a
// failed save can still be resumed and submitted again.

    // Save attempt data for tracking (increment count and set submission time)
    if (isCsFinal()) attemptCount = Math.max(attemptCount, csFinalServerAttempts);
    attemptCount++;
    lastSubmissionTime = Date.now();
    saveAttemptData();
    console.log("[examLogicCS] Attempt saved:", attemptCount, "at", new Date(lastSubmissionTime).toLocaleTimeString());

// Build assignment key for gradebook (e.g. "Unit1-Exam")
    const unitNumMatch = chapterTitle ? chapterTitle.match(/(?:unit|chapter|ch)\s*(\d+)/i) : null;
    const unitNum = unitNumMatch ? unitNumMatch[1] : (currentUnit || 1);
    // Unit 9 is cs-final-exam.html's reserved sentinel for the cumulative CS
    // Final Exam (CS only has 7 real units) -- this used to fall through to
    // the generic "Unit${unitNum}-Exam" format and save as "Unit9-Exam",
    // which getAssignmentCategory() (checks for the literal substring
    // "final") never recognized as the Final category, and which nobody
    // looking at the gradebook would recognize as "the final exam" either.
    const finalAssignmentKey = pretestMode ? pretestId : String(unitNum) === '9' ? 'Final-Exam' : `Unit${unitNum}-Exam`;

// "Keep highest" grade logic — check existing grade and keep the higher one.
// This check and the actual save used to share one try/catch, so a
// network hiccup on the CHECK (e.g. the server briefly restarting, which
// happens during deploys) threw before the save was ever attempted --
// silently discarding a real score with nothing logged anywhere. Now
// isolated: a failed check just skips the "keep highest" comparison
// (defaults to saving) instead of aborting the save entirely.
let shouldSave = true;
if (!pretestMode) try { // a pre-test always saves both of its columns (below)
    const gradesRes = await fetch(`/api/student/grades?student_id=${encodeURIComponent(studentId)}`);
    if (gradesRes.ok) {
        const gradesData = await gradesRes.json();
        const existing = (gradesData.responses || []).find(r => r.exam_id === finalAssignmentKey);
        if (existing) {
            const existingScore = Number(existing.score);
            // Only skip saving if existing score is HIGHER than new score (keep highest)
            if (existingScore > finalScore) {
                shouldSave = false;
                console.log("[examLogicCS] Keeping higher existing score:", existingScore, "vs new:", finalScore);
            } else {
                console.log("[examLogicCS] New score is higher or equal, updating grade:", finalScore, "vs existing:", existingScore);
            }
        }
    }
} catch (e) {
    console.warn("[examLogicCS] Could not check existing grade, saving anyway:", e);
    logExamSaveError('checkExistingGrade:' + finalAssignmentKey, e, { student_id: studentId });
}

let gradeSaveSucceeded = !shouldSave; // "kept the existing higher score" counts as a successful outcome, not a failure to warn about
if (shouldSave) {
    // A save that fails here means real, already-computed exam work
    // vanishes with no other record of it existing -- worth a few quick
    // retries against exactly the kind of brief server hiccup (a deploy
    // restart) that caused this to go unnoticed before.
    const MAX_SAVE_ATTEMPTS = 3;
    let lastErr = null;
    // A pre-test saves full completion credit on "UnitN-Pre" first, then the number right on
    // "UnitN-Pre-Score" with the per-question detail (the two columns js/quizLogic.js wrote).
    const saveBodies = pretestMode
        ? [{ student_id: studentId, exam_id: pretestId, score: 10, total_points: 10 },
           { student_id: studentId, exam_id: pretestId + '-Score', score: finalScore, total_points: finalTotal,
             chapter_title: chapterTitle, report_type: 'DIAGNOSTIC ASSESSMENT REPORT', question_details: questionDetails }]
        : [{ student_id: studentId, exam_id: finalAssignmentKey, score: finalScore, total_points: finalTotal,
             chapter_title: chapterTitle, report_type: 'SUMMATIVE ASSESSMENT REPORT', question_details: questionDetails }];
    let savedCount = 0;
    for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS && !gradeSaveSucceeded; attempt++) {
        try {
            const saveRes = await fetch('/api/submit-exam', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(saveBodies[savedCount])
            });
            if (saveRes.status === 401) {
                await guardWaitForLogin('save:' + saveBodies[savedCount].exam_id);
                attempt--; continue;   // logged back in: try again, doesn't use up a try
            }
            if (!saveRes.ok) {
                const errText = await saveRes.text();
                lastErr = new Error(`Server returned ${saveRes.status}: ${errText}`);
                console.error("Grade save failed (attempt " + attempt + "):", errText);
                if (saveRes.status === 503) {
                    try {
                        const errBody = JSON.parse(errText);
                        if (errBody.testingPaused) { alert(errBody.error); break; } // testing deliberately paused -- retrying won't help
                    } catch {}
                }
            } else {
                console.log("[examLogicCS] Grade saved:", saveBodies[savedCount].exam_id, saveBodies[savedCount].score, "/", saveBodies[savedCount].total_points);
                savedCount++;
                if (savedCount < saveBodies.length) { attempt--; continue; } // next column, same retry budget
                gradeSaveSucceeded = true;
            }
        } catch (e) {
            lastErr = e;
            console.warn("[examLogicCS] Grade save attempt " + attempt + " failed:", e);
        }
        if (!gradeSaveSucceeded && attempt < MAX_SAVE_ATTEMPTS) {
            await new Promise(r => setTimeout(r, 1500 * attempt));
        }
    }
    if (!gradeSaveSucceeded) {
        logExamSaveError('submitExam:' + finalAssignmentKey, lastErr || new Error('Unknown save failure'), {
            student_id: studentId, score: finalScore, total_points: finalTotal
        });
    }
} else {
    console.log("[examLogicCS] Grade not saved (existing score higher):", finalAssignmentKey);
}
if (isCsFinal() && (gradeSaveSucceeded || !shouldSave)) await recordCsFinalAttempt();
if (gradeSaveSucceeded) {
    try {
        await fetch(`/api/student/exam-progress?student_id=${encodeURIComponent(studentId)}&exam_id=${encodeURIComponent(examProgressId)}`, {
            method: 'DELETE'
        });
    } catch(e) { console.warn("Could not clear saved progress:", e); }
}

    let badgeHtml = '';
    if (finalPercentage >= 100) {
        badgeHtml = '<span class="badge rounded-pill badge-platinum shadow-sm ms-3 fs-5 align-middle"><i class="fas fa-crown text-dark me-1"></i> Platinum Rank</span>';
    } else if (finalPercentage >= 85) {
        badgeHtml = '<span class="badge rounded-pill badge-gold shadow-sm ms-3 fs-5 align-middle"><i class="fas fa-medal text-dark me-1"></i> Gold Rank</span>';
    } else if (finalPercentage >= 75) {
        badgeHtml = '<span class="badge rounded-pill badge-silver shadow-sm ms-3 fs-5 align-middle"><i class="fas fa-award text-dark me-1"></i> Silver Rank</span>';
    }

    const feedbackMap = {};
    serverFeedback.forEach(item => feedbackMap[item.question.trim()] = item.hint);

    // Cleanly structure HTML mapping to prevent IDE syntax parsers from breaking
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
                <div class="d-flex align-items-center mt-1">
                    ${reviewBadgeHtml}
                </div>
                ${hintHtml}
            </div>`;
    }).join('');

    // Determine if retake is needed based on local percentage
    let isRetake = !pretestMode && finalPercentage < 80; // a pre-test is one attempt, no retake message
    let boxStyle = isRetake ? "background-color: #FFF2CC; border: 2px solid #ffc107;" : "background-color: var(--site-secondary); border: 2px solid var(--primary-color);";
    let titleText = pretestMode ? "Pre-Assessment Submitted!" : isRetake ? "Assessment Submitted - Retake Required" : "Assessment Submitted!";
    const pretestNote = pretestMode ? `<div class="alert alert-info small mt-3 mb-0">Your full completion credit (10/10) is in the gradebook, and this score is saved as your starting point. You'll take the Unit Test at the end of the unit. <strong>This pre-assessment can only be taken once.</strong></div>` : '';
    let titleColor = isRetake ? "text-warning" : "text-success";
    let retakeMsg = isRetake ? `<div class="alert alert-warning fw-bold mt-3"><i class="fas fa-exclamation-triangle"></i> Score is below 80%. You need to retake this test for exams and projects.</div>` : "";
    if (isCsFinal()) {
        const left = Math.max(0, MAX_ATTEMPTS - attemptCount);
        retakeMsg = `<div class="alert alert-info fw-bold mt-3"><i class="fas fa-redo me-1"></i> This was attempt ${Math.min(attemptCount, MAX_ATTEMPTS)} of ${MAX_ATTEMPTS}. ${left > 0 ? `You can take it ${left} more time${left === 1 ? '' : 's'}.` : 'That was your last attempt.'} Your best score counts.</div>`;
    }

    let studyGuideHtml = '';
    if (studyGuide && studyGuide.chapters && studyGuide.chapters.length > 0) {
        const chapterRows = studyGuide.chapters.map(c => `
            <div class="d-flex justify-content-between align-items-start border-bottom py-2">
                <div>
                    <p class="mb-1 fw-bold">Ch ${c.chapter}: ${escapeHtml(c.title)}</p>
                    <p class="mb-1 small text-muted">Missed ${escapeHtml(c.missed)} on this attempt (${c.accuracyPct}%)</p>
                    <div class="d-flex flex-wrap gap-2 mt-1">
                        <a href="${escapeHtml(c.file)}" target="_blank" class="btn btn-sm btn-outline-primary">Reread Chapter ${c.chapter}</a>
                        ${c.worksheetTitle ? `<span class="badge bg-light text-dark border align-self-center">Redo: ${escapeHtml(c.worksheetTitle)}</span>` : ''}
                        <a href="${escapeHtml(c.flashcardsUrl)}" target="_blank" class="btn btn-sm btn-outline-secondary">Unit ${c.unitNum} Flashcards</a>
                    </div>
                </div>
            </div>`).join('');
        studyGuideHtml = `
            <div class="alert alert-info text-start mt-3 mb-0">
                <h6 class="fw-bold text-primary mb-2"><i class="fas fa-book-open me-1"></i> Your Personalized Study Guide</h6>
                <p class="small text-muted mb-2">Based on what you actually missed on this attempt. This is saved to your account -- ask your teacher if you need to see it again later.</p>
                ${chapterRows}
            </div>`;
    }

    // The score above is always real (computed locally from the student's
    // own answers) -- this only covers whether it actually reached the
    // gradebook after retrying. Telling the truth here, instead of a blanket
    // "Submitted!", is what makes this catchable instead of a silent loss.
    let saveFailedMsg = '';
    if (!gradeSaveSucceeded) {
        titleText = 'Assessment Complete — NOT Yet Saved';
        titleColor = 'text-danger';
        saveFailedMsg = `<div class="alert alert-danger fw-bold mt-3"><i class="fas fa-triangle-exclamation"></i> Your score (${finalPercentage}%) did NOT save to the gradebook after several tries -- please screenshot this screen right now and show your teacher. Do not close this page yet.</div>`;
    }

    // "Back to Class" routing, units 1-7 only (the real sequential curriculum --
    // see CS_MAP in admin/due-dates.html). 80%+ advances to the next unit's
    // default tab (or the Final Exam tab, past unit 7); under 80% restarts the
    // same unit from its first chapter, matching the retake requirement above.
    const UNIT_FIRST_CHAPTER = { 1: 1, 2: 3, 3: 5, 4: 9, 5: 11, 6: 14, 7: 17 };
    const backNavUnit = parseInt(currentUnit, 10);
    let backToClassUrl = '/cs-interactive.html';
    if (!pretestMode && !isNaN(backNavUnit) && backNavUnit >= 1 && backNavUnit <= 7) {
        if (!isRetake) {
            backToClassUrl = backNavUnit < 7
                ? `/cs-interactive.html?goto=unit&unit=${backNavUnit + 1}`
                : `/cs-interactive.html?goto=final`;
        } else {
            backToClassUrl = `/cs-interactive.html?goto=chapter&unit=${backNavUnit}&ch=${UNIT_FIRST_CHAPTER[backNavUnit]}`;
        }
    }

    container.innerHTML = `
        <div class="card shadow border-success mx-auto text-center" style="max-width: 750px;">
            <div class="card-body p-4 p-md-5">
                <div class="display-4 mb-3 no-print">${isRetake ? '⚠️' : '✅'}</div>
                <h2 class="fw-bold ${titleColor} mb-3">${titleText}</h2>
                <div class="p-4 rounded text-start" style="${boxStyle}">
                    <h4 class="text-primary mb-1">${escapeHtml(lName)}, ${escapeHtml(fName)}</h4>
                    <p class="small text-muted mb-3">${sClass} | ${chapterTitle} | ID: ${studentId}</p>

                    <div class="d-flex align-items-center mt-2 mb-0">
                        <h1 class="display-3 fw-bold text-primary mb-0">${finalPercentage}%</h1>
                        ${badgeHtml}
                    </div>
                    ${saveFailedMsg}
                    ${retakeMsg}
                    ${pretestNote}
                    ${studyGuideHtml}
                    <p class="fw-bold mt-2 mb-4 text-dark border-bottom pb-2">${finalScore} out of ${finalTotal} correct</p>

                    <div class="review-section mt-3" style="max-height: 400px; overflow-y: auto; padding-right: 10px;">
                        <h6 class="fw-bold text-primary mb-3">Detailed Performance Review:</h6>
                        ${reviewHtml}
                    </div>
                </div>
                <div class="mt-4 no-print d-flex justify-content-center gap-2">
                    <button onclick="downloadPDFReport(event)" class="btn btn-primary text-white px-4 shadow-sm">📥 Download PDF Report</button>
                    <a href="${backToClassUrl}" data-back-to-class class="btn btn-primary px-4 shadow-sm">&laquo; Back to Class</a>
                </div>
            </div>
        </div>`;

    // The CS workspace (js/cs-interactive.js) opens a pre-test in its own window and listens for this
    // to unlock the next tab, same as with the old pre-test engine.
    if (pretestMode && gradeSaveSucceeded) {
        try { (window.opener || window.parent || window).postMessage({ type: 'diagnostic_complete', score: finalScore }, '*'); } catch (e) {}
    }
}

// ---------------------------------------------------------
// BACK TO CLASS: the class workspace opens tests in their own tab. Send that
// class tab to the right place (it reloads with the new score) and close this
// test tab, so students don't end up with two class tabs, one still showing
// "Launch Secure Exam". If this tab wasn't opened by the workspace (the
// browser won't let a page close a tab it didn't open), just go there here.
// ---------------------------------------------------------
document.addEventListener('click', (e) => {
    const link = e.target.closest && e.target.closest('a[data-back-to-class]');
    if (!link) return;
    e.preventDefault();
    const url = link.getAttribute('href') || '/cs-interactive.html';
    try {
        const op = window.opener;
        if (op && !op.closed && op.location.origin === window.location.origin) {
            op.location.href = url;
            op.focus();
            window.close();
        }
    } catch (err) { /* opener is another site or gone */ }
    setTimeout(() => { window.location.href = url; }, 400);
});

// ---------------------------------------------------------
// EXPLICIT GLOBAL BINDING
// ---------------------------------------------------------
window.initExam = initExam;
window.initAdaptiveExam = initExam; // Alias for HTML backward compatibility
window.fetchExamQuestionsFromAPI = fetchExamQuestionsFromAPI;
window.fetchQuestionsForWeightedMix = fetchQuestionsForWeightedMix;
window.getWeightedQuestions = getWeightedQuestions;
window.selectOption = selectOption;
window.nextQuestion = nextQuestion;
window.prevQuestion = prevQuestion;
window.confirmSubmit = confirmSubmit;
window.processSubmission = processSubmission;
window.checkResume = checkResume;
window.downloadPDFReport = downloadPDFReport;

// FAILSAFE: Trigger window.onload manually if it was missed
setTimeout(() => {
    if (examQuestions && examQuestions.length === 0 && typeof window.onload === 'function') {
        try {
            window.onload();
        } catch(e) {
            console.error("Failsafe trigger error", e);
        }
    }
}, 500);