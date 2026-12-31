// File: /js/cs-interactive.js
/**
 * CHS Computer Science - Interactive Workspace Controller
 * ALL TABS VISIBLE VERSION.
 * Handles the nested 5-Unit/18-Chapter structure and granular progression gates.
 * Tabs are always visible. Left and right panes react dynamically to state.
 */

(function() {
    const patch = function(original) {
        return function(selector) {
            if (typeof selector === 'string' && selector.includes(',')) {
                const cleaned = selector.split(',').map(s => s.trim()).filter(s => s.length > 0).join(', ');
                if (cleaned !== selector) selector = cleaned === '' ? 'nothing_to_select' : cleaned;
            }
            try { return original.call(this, selector); }
            catch (e) { return document.createDocumentFragment().querySelectorAll('*'); }
        };
    };
    Document.prototype.querySelectorAll = patch(Document.prototype.querySelectorAll);
    Element.prototype.querySelectorAll = patch(Element.prototype.querySelectorAll);
})();

// ==========================================
// LAST POSITION TRACKING (Unit/Chapter)
// ==========================================
const LAST_POSITION_KEY = 'csLastPosition';

/**
 * Save the user's current position (unit/chapter) to localStorage.
 * Called whenever the user changes units or chapters.
 */
function saveLastPosition(unitNum, chapterNum = null, tabType = 'PRE_SCALE') {
    if (!currentStudentData || !currentStudentData.student_id) return;
    
    const positionData = {
        unit: unitNum,
        chapter: chapterNum,
        tabType: tabType,
        timestamp: Date.now(),
        student_id: currentStudentData.student_id
    };
    localStorage.setItem(LAST_POSITION_KEY, JSON.stringify(positionData));
    console.log('[lastPosition] Saved:', positionData);
}

/**
 * Get the user's last saved position from localStorage.
 * Returns null if no valid position exists or if data is stale (> 24 hours).
 */
function getLastPosition() {
    try {
        const stored = localStorage.getItem(LAST_POSITION_KEY);
        if (!stored) return null;
        
        const positionData = JSON.parse(stored);
        const age = Date.now() - positionData.timestamp;
        const MAX_AGE = 24 * 60 * 60 * 1000; // 24 hours
        
        if (age > MAX_AGE) {
            localStorage.removeItem(LAST_POSITION_KEY);
            console.log('[lastPosition] Expired, cleared');
            return null;
        }
        
        return positionData;
    } catch (e) {
        console.log('[lastPosition] Error:', e);
        return null;
    }
}

const HOSTGATOR_UPLOAD_URL = "/api/upload";
const HOSTGATOR_MANAGE_URL = "/api/manage-files";

// ========================================================
// GLOBAL CONFIGURATION - APPLIES TO ALL STUDENTS
// ========================================================
// Set these to true to REQUIRE completion, false to BYPASS (skip)
// Default: false = bypass/optional for all students
const GLOBAL_BYPASS_CONFIG = {
    requirePreScale: true,         // true = Pre-Scale REQUIRED before the Unit Test unlocks
    requireDiagnostic: true,      // true = Diagnostic Pre-Assessment REQUIRED before the Unit Test unlocks
    requireWorksheets: false,     // false = Worksheets NOT required (enable_worksheet=false)
    requireProject: true,         // true = Unit Project (self+peer review both complete) REQUIRED before the Unit Test unlocks
    bypassAll: false              // If true, bypasses all gating requirements
};
// Fall 2026 only: Units 1 and 2 didn't lock the Unit Test over the Unit Project. From spring 2027
// (first day 1/5/2027) every unit's project does (server/routes/gradebook.js's projectExemptUnits()).
const PROJECT_EXEMPT_UNITS = new Date() < new Date('2027-01-05T00:00:00') ? [1, 2] : [];

// Per the official test-out policy: testing out of a unit (80%+ on that
// unit's test) excuses a student from that unit's ASSIGNMENTS, not from the
// test itself — "everyone sits every unit test, every time." The CS Final
// Exam unlocks for early attempt once a student has SAT (taken, any score)
// all seven required unit tests — no unit's score, pass/fail, or test-out
// status is what's checked here, only whether the test was taken.
function hasSatUnitTest(n, grades) {
    return Object.keys(grades).some(k =>
        k.match(new RegExp(`Unit\\s*-?\\s*${n}\\b`, 'i')) &&
        k.match(/Summative|Exam|Final/i) &&
        !k.match(/Pre/i)
    );
}

// A unit test's best saved score ("Unit{n}-Exam" row), or null if not taken.
// pct is null when the score is excused (EX).
function unitExamRow(n, grades) {
    const r = grades[`Unit${n}-Exam`] ||
        Object.entries(grades).find(([k]) => k.match(new RegExp(`^Unit\\s*-?\\s*${n}\\b`, 'i')) && k.match(/Summative/i))?.[1];
    if (!r) return null;
    // null = the server didn't send a count; a saved score means at least 1 try
    const attempts = r.attempts === null || r.attempts === undefined ? null : Math.max(1, Number(r.attempts) || 0);
    if (String(r.score).toUpperCase() === 'EX') return { pct: null, score: 'EX', max: r.max, attempts };
    const sc = parseFloat(r.score), mx = parseFloat(r.max);
    return { pct: mx > 0 ? Math.round(sc / mx * 100) : 0, score: sc, max: mx, attempts };
}

function waitForAuth(timeout = 12000) {
    return new Promise((resolve) => {
        if (window.dacAuthData) { 
            resolve(window.dacAuthData); 
            return; 
        }
        const handler = () => { 
            resolve(window.dacAuthData); 
        };
        document.addEventListener('authComplete', handler, { once: true });
        setTimeout(() => {
            document.removeEventListener('authComplete', handler);
            resolve(window.dacAuthData || { isAuthenticated: false, isTeacher: false });
        }, timeout);
    });
}

// Default course map (fallback if JSON fails to load)
const DEFAULT_COURSE_MAP = [
    {
        unitNum: 1, name: "Unit 1: Digital Citizenship",
        chapters: [
            { ch: 1, title: "Ch 1: Essential Computer Skills", file: "essential_computer_skills.html" },
            { ch: 2, title: "Ch 2: Ethics, Privacy & Law", file: "ethics_privacy_law.html" }
        ]
    },
    {
        unitNum: 2, name: "Unit 2: Computing Systems",
        chapters: [
            { ch: 3, title: "Ch 3: How Computers Work", file: "how_computers_work.html" },
            { ch: 4, title: "Ch 4: Intro to Office Software", file: "intro_to_office_software.html" }
        ]
    },
    {
        unitNum: 3, name: "Unit 3: Data & Analysis",
        chapters: [
            { ch: 5, title: "Ch 5: The Language of Computers", file: "language_of_computers.html" },
            { ch: 6, title: "Ch 6: Storing Data", file: "storing_data.html" },
            { ch: 7, title: "Ch 7: Mastering Spreadsheets", file: "mastering_spreadsheets.html" },
            { ch: 8, title: "Ch 8: Computational Modeling", file: "computational_modeling.html" }
        ]
    },
    {
        unitNum: 4, name: "Unit 4: Beg. Algorithm & Programming",
        chapters: [
            { ch: 9, title: "Ch 9: Problem Solving & Algorithms", file: "problem_solving_algorithms.html" },
            { ch: 10, title: "Ch 10: Control Structures & Events", file: "control_structures_events.html" }
        ]
    },
    {
        unitNum: 5, name: "Unit 5: Impacts of Computing",
        chapters: [
            { ch: 11, title: "Ch 11: Culture, Equity & Bias", file: "culture_equity_bias.html" },
            { ch: 12, title: "Ch 12: Ethics & Societal Impact", file: "ethics_societal_impact.html" },
            { ch: 13, title: "Ch 13: AI & Cross-Disciplinary Tech", file: "ai_cross_disciplinary.html" }
        ]
    },
    {
        unitNum: 6, name: "Unit 6: Intermediate A&P",
        chapters: [
            { ch: 14, title: "Ch 14: Advanced Data Structures", file: "advanced_data_structures.html" },
            { ch: 15, title: "Ch 15: Modularity & Procedures", file: "modularity_procedures.html" },
            { ch: 16, title: "Ch 16: Software Development Lifecycle", file: "software_development_lifecycle.html" }
        ]
    },
    {
        unitNum: 7, name: "Unit 7: Networks and the Internet",
        chapters: [
            { ch: 17, title: "Ch 17: How the Internet Works", file: "how_the_internet_works.html" },
            { ch: 18, title: "Ch 18: Cybersecurity Threats", file: "cybersecurity_threats.html" },
            { ch: 19, title: "Ch 19: Defending Systems", file: "defending_systems.html" }
        ]
    }
];

// Dynamic course map loaded from JSON (stored globally)
let csCourseMap = DEFAULT_COURSE_MAP;

/**
 * Load course map from JSON config file
 * @returns {Promise<Array>} Course map array
 */
async function loadCourseMap() {
    try {
        const resp = await fetch('/data/cs-course-map.json?v=' + Date.now());
        if (resp.ok) {
            const data = await resp.json();
            if (data.courseMap && Array.isArray(data.courseMap) && data.courseMap.length > 0) {
                csCourseMap = data.courseMap;
                console.log('Course map loaded dynamically from JSON:', data.version || 'unknown version');
                console.log('Units loaded:', csCourseMap.length);
                return csCourseMap;
            }
        }
    } catch (e) {
        console.warn('Could not load course map from JSON, using default:', e.message);
    }
    csCourseMap = DEFAULT_COURSE_MAP;
    return csCourseMap;
}

let activeUnit = csCourseMap[0];
let activeTab = { type: 'PRE_SCALE' };
let pendingSection = null;   // a section of the chapter to open at (search results link ?goto=chapter&...&sec=)
let currentStudentData = null;
let chapterGateSeq = 0;      // the newest chapter-lock check (a slower, older one never draws over it)
let worksheetsLibrary = {};

const dom = {
    unitContainer: document.getElementById('unitTabsContainer'),
    chapContainer: document.getElementById('chapterTabsContainer'),
    curriculumFrame: document.getElementById('curriculum-frame'),
    assessmentFrame: document.getElementById('assessment-frame'),
    examOverlay: document.getElementById('exam-launch-overlay'),
    statusPill: document.getElementById('unit-status-pill'),
    paneTitle: document.getElementById('list-chapter-title'),
    readAloudBtn: document.getElementById('read-aloud-toggle-btn'),
    readAloudSettingsBtn: document.getElementById('read-aloud-settings-btn'),
    readAloudSettingsPanel: document.getElementById('read-aloud-settings-panel'),
    readAloudRateSelect: document.getElementById('read-aloud-rate-select'),
    readAloudVoiceSelect: document.getElementById('read-aloud-voice-select'),
    readAloudStartOverBtn: document.getElementById('read-aloud-start-over-btn'),
    viewJournal: document.getElementById('view-journal'),
    viewDropbox: document.getElementById('view-dropbox'),
    viewCode: document.getElementById('view-code')
};

// ============================================================================
// READ ALOUD (left-pane header button) -- reads whatever chapter is
// currently loaded in the curriculum iframe, via the Web Speech API. Lives
// in the parent page's fixed header instead of inside each of the 20
// /compsci/*.html chapter pages, so it's always in the same place
// regardless of which chapter is open or how far the student has scrolled.
// ============================================================================
(function initReadAloud() {
    if (!dom.readAloudBtn || !('speechSynthesis' in window)) {
        if (dom.readAloudBtn) dom.readAloudBtn.classList.add('d-none');
        return;
    }

    // Reads sentence-by-sentence rather than as one long utterance, so
    // stopping partway through has a real, stable position to remember --
    // clicking the button again resumes from that sentence instead of
    // starting over. Progress is saved to localStorage keyed by the
    // iframe's current chapter URL, since each chapter has its own
    // separate reading position and the parent page's own URL never
    // changes as chapters switch.
    let speaking = false;
    let chunks = [];
    let chunkIndex = 0;
    let progressKey = null;

    // Speed & voice are sitewide preferences (not per-chapter) -- shares
    // the same localStorage keys as js/read-aloud.js on the WD side, so a
    // student who sets a preferred speed/voice there gets it here too.
    // Voice choice is limited to English voices: the API only changes
    // accent/pronunciation, not translation, so a Spanish/Mandarin voice
    // would just mispronounce the English text rather than help.
    const RATE_KEY = 'readAloudRate';
    const VOICE_KEY = 'readAloudVoiceName';
    const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    let availableVoices = [];

    function getSavedRate() {
        const r = Number(localStorage.getItem(RATE_KEY));
        return RATES.includes(r) ? r : 1;
    }
    function saveRate(r) { localStorage.setItem(RATE_KEY, String(r)); }
    function getSavedVoiceName() { return localStorage.getItem(VOICE_KEY) || ''; }
    function saveVoiceName(name) { if (name) localStorage.setItem(VOICE_KEY, name); else localStorage.removeItem(VOICE_KEY); }
    function getSelectedVoice() {
        const savedName = getSavedVoiceName();
        return savedName ? (availableVoices.find(v => v.name === savedName) || null) : null;
    }

    function populateVoiceSelect() {
        if (!dom.readAloudVoiceSelect) return;
        availableVoices = window.speechSynthesis.getVoices();
        const savedName = getSavedVoiceName();
        dom.readAloudVoiceSelect.innerHTML = '<option value="">Default voice</option>';
        availableVoices
            .filter(v => v.lang.toLowerCase().startsWith('en'))
            .forEach(v => {
                const opt = document.createElement('option');
                opt.value = v.name;
                opt.textContent = `${v.name} (${v.lang})`;
                if (v.name === savedName) opt.selected = true;
                dom.readAloudVoiceSelect.appendChild(opt);
            });
    }

    if (dom.readAloudRateSelect) {
        RATES.forEach(r => {
            const opt = document.createElement('option');
            opt.value = r;
            opt.textContent = r + 'x';
            if (r === getSavedRate()) opt.selected = true;
            dom.readAloudRateSelect.appendChild(opt);
        });
        dom.readAloudRateSelect.addEventListener('change', () => saveRate(Number(dom.readAloudRateSelect.value)));
    }
    if (dom.readAloudVoiceSelect) {
        dom.readAloudVoiceSelect.addEventListener('change', () => saveVoiceName(dom.readAloudVoiceSelect.value));
        populateVoiceSelect();
        window.speechSynthesis.addEventListener('voiceschanged', populateVoiceSelect);
    }
    if (dom.readAloudSettingsBtn && dom.readAloudSettingsPanel) {
        dom.readAloudSettingsBtn.addEventListener('click', () => dom.readAloudSettingsPanel.classList.toggle('d-none'));
        document.addEventListener('click', (e) => {
            if (dom.readAloudSettingsPanel.contains(e.target) || e.target === dom.readAloudSettingsBtn || dom.readAloudSettingsBtn.contains(e.target)) return;
            dom.readAloudSettingsPanel.classList.add('d-none');
        });
    }
    if (dom.readAloudStartOverBtn) {
        dom.readAloudStartOverBtn.addEventListener('click', () => {
            stopReading();
            chunkIndex = 0;
            saveProgress();
            updateBtn();
            if (dom.readAloudSettingsPanel) dom.readAloudSettingsPanel.classList.add('d-none');
        });
    }

    function getProgressKey() {
        const src = dom.curriculumFrame && dom.curriculumFrame.src;
        return src && src !== 'about:blank' ? 'readAloudProgress:' + src : null;
    }

    function splitIntoChunks(text) {
        const matches = text.match(/[^.!?]+[.!?]+(?:\s+|$)/g);
        if (matches && matches.length > 0) return matches.map(s => s.trim()).filter(Boolean);
        return text.trim() ? [text.trim()] : [];
    }

    function getFrameText() {
        try {
            const frameDoc = dom.curriculumFrame && dom.curriculumFrame.contentDocument;
            if (!frameDoc || !frameDoc.body) return '';
            const clone = frameDoc.body.cloneNode(true);
            clone.querySelectorAll('nav, .no-print, .sticky-toc, script, style, iframe').forEach(el => el.remove());
            return (clone.innerText || clone.textContent || '').trim();
        } catch (e) {
            return ''; // cross-origin or not-yet-loaded -- nothing readable
        }
    }

    function saveProgress() {
        if (!progressKey) return;
        if (chunkIndex > 0 && chunkIndex < chunks.length) localStorage.setItem(progressKey, String(chunkIndex));
        else localStorage.removeItem(progressKey);
    }

    function updateBtn() {
        const resumable = !speaking && chunkIndex > 0;
        dom.readAloudBtn.innerHTML = speaking
            ? '<i class="fas fa-stop"></i>'
            : (resumable ? '<i class="fas fa-play"></i>' : '<i class="fas fa-volume-up"></i>');
        dom.readAloudBtn.title = speaking
            ? 'Stop reading'
            : (resumable ? `Resume reading (sentence ${chunkIndex + 1} of ${chunks.length})` : 'Read this chapter aloud');
        dom.readAloudBtn.classList.toggle('btn-danger', speaking);
        dom.readAloudBtn.classList.toggle('btn-light', !speaking);
    }

    function speakNext() {
        if (!speaking) return;
        if (chunkIndex >= chunks.length) {
            speaking = false;
            chunkIndex = 0;
            saveProgress();
            updateBtn();
            return;
        }
        const utterance = new SpeechSynthesisUtterance(chunks[chunkIndex]);
        utterance.rate = getSavedRate();
        const voice = getSelectedVoice();
        if (voice) utterance.voice = voice;
        utterance.onend = () => {
            if (!speaking) return; // stopped mid-sentence -- index already saved by stopReading()
            chunkIndex++;
            speakNext();
        };
        utterance.onerror = () => { speaking = false; saveProgress(); updateBtn(); };
        window.speechSynthesis.speak(utterance);
        updateBtn();
    }

    function stopReading() {
        speaking = false;
        window.speechSynthesis.cancel();
        saveProgress();
        updateBtn();
    }

    function startReading() {
        // Re-read fresh each click in case the chapter changed (or this is
        // the first read of this chapter this page load).
        progressKey = getProgressKey();
        chunks = splitIntoChunks(getFrameText());
        if (chunks.length === 0) return;
        const saved = progressKey ? Number(localStorage.getItem(progressKey)) : 0;
        if (Number.isInteger(saved) && saved > 0 && saved < chunks.length) chunkIndex = saved;
        else if (chunkIndex >= chunks.length) chunkIndex = 0;
        speaking = true;
        speakNext();
    }

    dom.readAloudBtn.addEventListener('click', () => { speaking ? stopReading() : startReading(); });
    // A new chapter loads a fresh document into the iframe -- stop reading
    // the old one, and reset in-memory tracking so the next click reads
    // (or resumes) the new chapter instead of stale state from the last one.
    if (dom.curriculumFrame) dom.curriculumFrame.addEventListener('load', () => {
        stopReading();
        chunks = [];
        chunkIndex = 0;
        progressKey = getProgressKey();
    });
    window.addEventListener('pagehide', () => {
        window.speechSynthesis.cancel();
        if (speaking) saveProgress();
    });
})();

// ============================================================================
// HELPER FUNCTIONS - Support both API-based and localStorage-based patterns
// ============================================================================

// Cache for progress data (populated from API calls)
let progressCache = {
    selfAssessments: {},
    grades: {},
    notes: {},
    loaded: false
};

/**
 * Get progress data - combines API data with localStorage fallback
 * @returns {Object} Progress object with keys like 'u1_prescale', 'u1_ch1_note', etc.
 */
function getProg() {
    // Return cached progress if loaded, otherwise return empty object
    // The actual loading happens via loadProgressData() called elsewhere
    const storageKey = `cs_progress_${currentStudentData?.student_id || 'temp'}`;
    try {
        const stored = localStorage.getItem(storageKey);
        if (stored) return JSON.parse(stored);
    } catch(e) { console.warn('getProg localStorage error:', e); }
    
    // Return converted cache data in the expected format for shorter code
    const prog = {};
    
    // Convert self-assessments to prescale format
    Object.keys(progressCache.selfAssessments).forEach(u => {
        if (progressCache.selfAssessments[u] > 0) {
            prog[`u${u}_prescale`] = progressCache.selfAssessments[u];
        }
    });
    
    // Convert grades to various formats
    Object.keys(progressCache.grades).forEach(k => {
        // Only the Diagnostic's own row ("Unit{n}-Pre"/"Unit{n}-Pre-Score") --
        // not "Unit{n} Pre-Scale", which the old /Pre/ test also matched.
        const diag = k.match(/^Unit\s*(\d+)-Pre(-Score)?$/i);
        if (diag) prog[`u${diag[1]}_diagnostic`] = 1;
        if (k.match(/(Ch|Chapter)/i)) {
            const match = k.match(/(Ch|Chapter)\s*0*(\d+)/i);
            if (match) prog[`u${activeUnit?.unitNum || 1}_ch${match[2]}_grade`] = 1;
        }
        if (k.match(/Summative/i) || k.match(/^Unit\s*\d+-Exam$/i)) {
            const match = k.match(/Unit\s*-?\s*(\d+)/i);
            if (match) prog[`u${match[1]}_exam`] = 1;
        }
    });
    
    // Convert notes to chapter note format
    Object.keys(progressCache.notes).forEach(key => {
        const match = key.match(/Ch\s*(\d+)/i);
        if (match) {
            prog[`u${activeUnit?.unitNum || 1}_ch${match[1]}_note`] = true;
        }
    });
    
    return prog;
}

/**
 * Check if a specific progress key is completed
 * @param {string} key - Key like 'u1_prescale', 'u1_ch1_note', 'u1_chapterDone', etc.
 * @returns {boolean} True if completed
 */
function hasCompleted(key) {
    const p = getProg();
    const val = p[key];
    return val !== undefined && val !== null && val !== 0;
}



/**
 * Save progress to localStorage (backup/cache)
 * @param {string} key - Progress key
 * @param {any} value - Progress value
 */
function saveProg(key, value) {
    if (!currentStudentData) return;
    const storageKey = `cs_progress_${currentStudentData.student_id}`;
    try {
        const stored = JSON.parse(localStorage.getItem(storageKey) || '{}');
        stored[key] = value;
        localStorage.setItem(storageKey, JSON.stringify(stored));
    } catch(e) { console.warn('saveProg error:', e); }
}

/**
 * Load all progress data from server APIs
 * @param {string} studentId - Student ID
 * @returns {Promise<Object>} Progress data
 */
async function loadProgressData(studentId) {
    if (!studentId) return {};
    
    const data = {
        selfAssessments: {},
        grades: {},
        notes: {},
        loaded: false
    };
    
    try {
        // Load self-assessments
        const saRes = await fetch(`/api/student/self-assessments?student_id=${encodeURIComponent(studentId)}`);
        if (saRes.ok) {
            const saData = await saRes.json();
            (saData.assessments || []).forEach(a => {
                const numMatch = String(a.chapter_id).match(/\d+/);
                if (numMatch) {
                    data.selfAssessments[numMatch[0]] = parseFloat(a.level);
                }
            });
        }
    } catch(e) { console.warn('Self-assessments API unavailable:', e); }
    
    try {
        // Load grades
        const gradesRes = await fetch(`/api/student/grades?student_id=${encodeURIComponent(studentId)}`);
        if (gradesRes.ok) {
            const gradesData = await gradesRes.json();
            (gradesData.responses || []).forEach(r => {
                data.grades[r.exam_id] = { score: r.score, max: r.total_points };
            });
        }
    } catch(e) { console.warn('Grades API unavailable:', e); }
    
    try {
        // Load notes
        const notesRes = await fetch(`/api/student/cs-notebook?student_id=${encodeURIComponent(studentId)}`);
        if (notesRes.ok) {
            const notesData = await notesRes.json();
            (notesData.notes || []).forEach(n => {
                data.notes[n.chapter] = true;
            });
        }
    } catch(e) { console.warn('Notes API unavailable:', e); }
    
    data.loaded = true;
    progressCache = data;
    
    return data;
}

// Expose helper functions globally for shorter code pattern compatibility
window.getProg = getProg;
window.hasCompleted = hasCompleted;

window.saveProg = saveProg;
window.loadProgressData = loadProgressData;

// Expose last position tracking functions globally
window.saveLastPosition = saveLastPosition;
window.getLastPosition = getLastPosition;

function setupOverwriteModal() {
    if (document.getElementById('overwriteModal')) return;
    const modalHtml = `
      <div class="modal fade" id="overwriteModal" tabindex="-1" aria-hidden="true" data-bs-backdrop="static">
        <div class="modal-dialog modal-dialog-centered modal-sm">
          <div class="modal-content shadow border-danger">
            <div class="modal-header py-2 bg-danger text-white">
              <h6 class="modal-title fw-bold mb-0 font-monospace"><i class="fas fa-exclamation-triangle me-1"></i> File Exists</h6>
            </div>
            <div class="modal-body bg-light text-center">
              <p id="overwriteModalMsg" class="small mb-3 text-dark fw-bold"></p>
              <div class="d-flex flex-column gap-2">
                <button type="button" class="btn btn-danger btn-sm fw-bold w-100 shadow-sm" data-action="overwrite">Overwrite File</button>
                <button type="button" class="btn btn-primary btn-sm fw-bold w-100 shadow-sm" data-action="copy">Keep Both (Make Copy)</button>
                <button type="button" class="btn btn-outline-danger btn-sm fw-bold w-100" data-action="overwriteAll">Overwrite All</button>
                <button type="button" class="btn btn-secondary btn-sm fw-bold w-100 shadow-sm" data-action="skip">Skip File</button>
                <button type="button" class="btn btn-outline-secondary btn-sm fw-bold w-100" data-action="skipAll">Skip All</button>
              </div>
            </div>
          </div>
        </div>
      </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function askForOverwrite(fileName) {
    return new Promise((resolve) => {
        const safeName = fileName.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        document.getElementById('overwriteModalMsg').innerHTML = `The file <br><span class="fw-bold text-danger font-monospace border-bottom border-danger">${safeName}</span><br> already exists.<br><br>What would you like to do?`;

        const modalEl = document.getElementById('overwriteModal');
        let modal = null;
        if (typeof bootstrap !== 'undefined') {
            modal = bootstrap.Modal.getInstance(modalEl) || new bootstrap.Modal(modalEl);
            modal.show();
        }

        const buttons = modalEl.querySelectorAll('button[data-action]');
        const cleanup = () => { buttons.forEach(btn => btn.removeEventListener('click', handleChoice)); };

        const handleChoice = (e) => {
            if (document.activeElement) document.activeElement.blur();
            const action = e.target.getAttribute('data-action');
            cleanup(); if(modal) modal.hide(); resolve(action);
        };

        buttons.forEach(btn => btn.addEventListener('click', handleChoice));
    });
}

async function loadWorksheetLibrary() {
    try {
        const resp = await fetch('/data/cs-worksheets.json?v=' + Date.now());
        if (resp.ok) worksheetsLibrary = await resp.json();
    } catch (e) { console.warn("Worksheet Library not found."); }
}
loadWorksheetLibrary();

function extractAutoTitle(htmlString, titleElement, defaultTitleString) {
    if (!titleElement) return;
    const current = titleElement.value.trim();
    if (current === '' || current === defaultTitleString || current.startsWith('Note: ')) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlString, 'text/html');
        const heading = doc.querySelector('h1, h2, h3, h4');
        if (heading && heading.textContent.trim()) {
            titleElement.value = heading.textContent.trim().substring(0, 80);
        } else if (current === '' || current === defaultTitleString) {
            const now = new Date();
            titleElement.value = "Note: " + now.toLocaleDateString() + " " + now.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
        }
    }
}

(async function init() {
    const authData = await waitForAuth();
    if (!authData.isAuthenticated) {
        window.location.replace("/login.html?redirect=" + encodeURIComponent(window.location.pathname));
        return;
    }

    // Load course map from JSON config (dynamic structure)
    await loadCourseMap();
    
    // Update activeUnit after loading course map
    activeUnit = csCourseMap[0];

    let storedUser = {};
    try { storedUser = JSON.parse(localStorage.getItem('user') || '{}'); } catch(e) {}
    const username = storedUser.username || authData.user?.username;
    const studentId = storedUser.student_id || authData.user?.student_id;

if (!username || !studentId) {
        window.location.replace("/login.html?redirect=" + encodeURIComponent(window.location.pathname));
        return;
    }

    // "Not linked to the roster" is only true for a 404. A 401 means the login
    // expired (send them to log in), and a 5xx or network error is usually a
    // server restart or a Wi-Fi blip, so try again a few times before saying
    // anything (2026-10-23: a student saw "not linked to the roster" for an
    // expired login and thought she'd been dropped from the class).
    let profileRes = null;
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            profileRes = await fetch(`/api/student/profile?username=${encodeURIComponent(username)}`);
            if (profileRes.ok || profileRes.status === 401 || profileRes.status === 404) break;
        } catch (e) { profileRes = null; }
        await new Promise(r => setTimeout(r, 2000));
    }
    if (profileRes && profileRes.status === 401) {
        localStorage.removeItem('user');
        window.location.replace("/login.html?redirect=" + encodeURIComponent(window.location.pathname));
        return;
    }
    try {
        if (!profileRes || !profileRes.ok) throw new Error(profileRes ? `HTTP ${profileRes.status}` : 'network');
        currentStudentData = await profileRes.json();
        currentStudentData.student_id = currentStudentData.student_id || studentId;

        const subtitle = document.getElementById('userSubtitle');
        if (subtitle) subtitle.innerText = `${currentStudentData.first_name} ${currentStudentData.last_name} | ID: ${currentStudentData.student_id}`;

        setupOverwriteModal();
        initCSInteractive(currentStudentData);
    } catch(e) {
        document.getElementById('cs-interactive-pane').innerHTML = profileRes && profileRes.status === 404
            ? `<div class="container text-center p-5 mt-5 shadow border rounded bg-white">
                <h2 class="text-danger gochi">Profile Not Linked</h2>
                <p>Your account is not linked to the roster. Tell your teacher your username: <strong>${String(username).replace(/[<>&"']/g, '')}</strong></p>
                <a href="/logout.html" class="btn btn-outline-danger mt-3">Log Out</a></div>`
            : `<div class="container text-center p-5 mt-5 shadow border rounded bg-white">
                <h2 class="text-warning gochi">The site didn't answer</h2>
                <p>This is usually a Wi-Fi hiccup or the site restarting. Wait a few seconds, then press Try Again.</p>
                <button type="button" class="btn btn-primary fw-bold mt-2" onclick="window.location.reload()">Try Again</button></div>`;
    }
})();

function renderTabs() {
    if (dom.unitContainer) {
        let unitHtml = csCourseMap.map(u =>
            `<button class="unit-tab-btn ${u.unitNum === activeUnit.unitNum && activeTab.type !== 'FINAL_EXAM' ? 'active' : ''}" data-unit="${u.unitNum}">
                ${u.name}
            </button>`
        ).join('');
        unitHtml += `<button class="unit-tab-btn final-exam-unit-btn ${activeTab.type === 'FINAL_EXAM' ? 'active' : ''}" data-unit="FINAL_EXAM">
            <i class="fas fa-graduation-cap me-1"></i> CS Final Exam
        </button>`;
        dom.unitContainer.innerHTML = unitHtml;
    }

    if (dom.chapContainer) {
        let chapHtml = '';

        // TABS ARE PERMANENTLY VISIBLE. NO CONDITIONALS HERE.
        chapHtml += `<button class="chapter-tab-btn ${activeTab.type === 'PRE_SCALE' ? 'active' : ''}" data-target="PRE_SCALE">
                        <i class="fas fa-balance-scale me-1 text-muted"></i> Pre-Scale
                     </button>`;

        chapHtml += `<button class="chapter-tab-btn ${activeTab.type === 'PRE_TEST' ? 'active' : ''}" data-target="PRE_TEST">
                        <i class="fas fa-clipboard-check me-1 text-muted"></i> Diagnostic
                     </button>`;

        activeUnit.chapters.forEach(c => {
            const isActive = activeTab.type === 'CHAPTER' && activeTab.data && activeTab.data.ch === c.ch;
            chapHtml += `<button class="chapter-tab-btn ${isActive ? 'active' : ''}" data-target="CH_${c.ch}">
                            ${c.title.split(':')[0]}
                         </button>`;
        });

        chapHtml += `<button class="chapter-tab-btn ${activeTab.type === 'PROJECT' ? 'active' : ''}" data-target="PROJECT">
                        <i class="fas fa-diagram-project me-1 text-muted"></i> Unit Project
                     </button>`;

        chapHtml += `<button class="chapter-tab-btn exam-tab-btn ${activeTab.type === 'EXAM' ? 'active' : ''}" data-target="EXAM">
                        <i class="fas fa-trophy me-1"></i> Unit ${activeUnit.unitNum} Exam
                     </button>`;

        chapHtml += `<button class="chapter-tab-btn ${activeTab.type === 'POST_SCALE' ? 'active' : ''}" data-target="POST_SCALE">
                        <i class="fas fa-chart-line me-1 text-muted"></i> Post-Scale
                     </button>`;

        dom.chapContainer.innerHTML = chapHtml;
    }
}

function initCSInteractive(student) {
    const viewJournal = document.getElementById('view-journal');
    const viewDropbox = document.getElementById('view-dropbox');
    const viewCode = document.getElementById('view-code');
    const viewActivities = document.getElementById('view-activities');
    const activitySelect = document.getElementById('activity-select');
    const btnStartActivity = document.getElementById('btn-start-activity');
    const activityEmptyMsg = document.getElementById('activity-empty-msg');
    const modeTitle = document.getElementById('workspace-mode-title');
    const modeBadge = document.getElementById('workspace-badge');

    // Track current workspace mode
    let currentWorkspaceMode = null;
    let currentChapterActivities = [];

    // Same chapter-number resolution the Notes/Worksheet flow already used
    // inline -- pulled out into its own function so the new Activities mode
    // (which also needs to know the current chapter) doesn't duplicate it.
    function resolveChapterNum() {
        let chapterNum = null;

        // Priority 1: If we're on a CHAPTER tab, use that chapter number
        if (activeTab.type === 'CHAPTER' && activeTab.data && activeTab.data.ch !== undefined) {
            chapterNum = activeTab.data.ch;
        }

        // Priority 2: For PRE_SCALE, PRE_TEST, PROJECT, EXAM, POST_SCALE - use unit's FIRST chapter
        if (chapterNum === null && (activeTab.type === 'PRE_SCALE' || activeTab.type === 'PRE_TEST' || activeTab.type === 'PROJECT' || activeTab.type === 'EXAM' || activeTab.type === 'POST_SCALE')) {
            if (activeUnit && activeUnit.chapters && activeUnit.chapters.length > 0) {
                chapterNum = activeUnit.chapters[0].ch;
            }
        }

        // Priority 3: Try to parse from curriculum frame URL (handles URLs like /compsci/essential_computer_skills.html)
        if (chapterNum === null && dom.curriculumFrame && dom.curriculumFrame.src && dom.curriculumFrame.src !== 'about:blank') {
            const frameSrc = dom.curriculumFrame.src;
            const chMatch = frameSrc.match(/(?:ch|chapter)[-_]?(\d+)/i);
            if (chMatch) {
                chapterNum = parseInt(chMatch[1], 10);
            }
            if (chapterNum === null) {
                const fileNameMatch = frameSrc.match(/\/([^/]+)\.html/i);
                if (fileNameMatch) {
                    const fileName = fileNameMatch[1];
                    for (const unit of csCourseMap) {
                        const found = unit.chapters.find(c => c.file === fileName);
                        if (found) { chapterNum = found.ch; break; }
                    }
                }
            }
        }

        // Fallback: Use first chapter of current unit or default to 1
        if (chapterNum === null || chapterNum === 0) {
            if (activeUnit && activeUnit.chapters && activeUnit.chapters.length > 0) {
                chapterNum = activeUnit.chapters[0].ch;
            } else {
                chapterNum = 1;
            }
        }
        return chapterNum;
    }

    // Populates the Activities dropdown with the real cs_ch#_* assignments
    // already seeded in the gradebook for the given chapter.
    async function loadChapterActivities(chapterNum) {
        if (!activitySelect) return;
        activitySelect.innerHTML = '<option value="">Loading activities...</option>';
        if (btnStartActivity) btnStartActivity.disabled = true;
        if (activityEmptyMsg) activityEmptyMsg.classList.add('d-none');
        try {
            const res = await fetch(`/api/student/cs-chapter-activities?chapter=${chapterNum}&student_id=${encodeURIComponent(student.student_id)}`);
            const data = await res.json();
            currentChapterActivities = data.activities || [];
            if (currentChapterActivities.length === 0) {
                activitySelect.innerHTML = '<option value="">No activities available</option>';
                if (activityEmptyMsg) activityEmptyMsg.classList.remove('d-none');
                return;
            }
            activitySelect.innerHTML = '<option value="">Select an activity…</option>' +
                currentChapterActivities.map(a => `<option value="${a.exam_id}">${/^CH\d+ /i.test(a.title) ? a.title : `Ch ${chapterNum}: ${a.title}`} (${a.total_points} pts)</option>`).join('');
            if (btnStartActivity) btnStartActivity.disabled = false;
        } catch (e) {
            activitySelect.innerHTML = '<option value="">Failed to load activities</option>';
        }
    }

    if (btnStartActivity) {
        btnStartActivity.addEventListener('click', () => {
            const selectedId = activitySelect ? activitySelect.value : '';
            if (!selectedId) return;
            const activity = currentChapterActivities.find(a => a.exam_id === selectedId);
            if (!activity) return;

            const chapterNum = resolveChapterNum();
            let chapterLabel = activeUnit ? `Unit ${activeUnit.unitNum} General` : 'General';
            if (activeTab.type === 'CHAPTER' && activeUnit) {
                chapterLabel = `Unit ${activeUnit.unitNum} - ${activeTab.data.title}`;
            }

            const notebookFrame = document.getElementById('notebook-frame');
            if (notebookFrame) {
                let notebookUrl = '/cs-notebook.html?mode=activity';
                notebookUrl += '&chapter=' + chapterNum;
                notebookUrl += '&chapterLabel=' + encodeURIComponent(chapterLabel);
                notebookUrl += '&activityId=' + encodeURIComponent(activity.exam_id);
                notebookUrl += '&activityTitle=' + encodeURIComponent(activity.title);
                notebookUrl += '&activityPoints=' + encodeURIComponent(activity.total_points);
                notebookUrl += '&t=' + Date.now();
                notebookFrame.src = notebookUrl;
            }

            // Switch straight to the note editor view without going through
            // switchWorkspaceView('journal') -- that would rebuild the iframe
            // URL from the generic chapter-notes logic and wipe out the
            // activity params just set above.
            if (viewActivities) viewActivities.classList.add('d-none');
            if (viewJournal) viewJournal.classList.remove('d-none');
            document.querySelectorAll('.mode-btn').forEach(btn => { btn.classList.remove('active'); btn.style.opacity = '0.7'; });
            const journalBtn = document.querySelector('.mode-btn[data-mode="journal"]');
            if (journalBtn) { journalBtn.classList.add('active'); journalBtn.style.opacity = '1'; }
            if (modeTitle) modeTitle.innerHTML = `<i class="fas fa-list-check me-2"></i> ${activity.title}`;
            if (modeBadge) { modeBadge.className = "badge bg-success text-white font-monospace shadow-sm"; modeBadge.innerText = "Activity Mode"; }
            currentWorkspaceMode = 'journal';
        });
    }

// Function to switch workspace views - ONLY ONE shows at a time
    function switchWorkspaceView(mode) {
        console.log('switchWorkspaceView mode:', mode);

        // Hide ALL views first
        if (viewJournal) viewJournal.classList.add('d-none');
        if (viewDropbox) viewDropbox.classList.add('d-none');
        if (viewCode) viewCode.classList.add('d-none');
        if (viewActivities) viewActivities.classList.add('d-none');

        // Update button states - keep the base colors but show active state
        document.querySelectorAll('.mode-btn').forEach(btn => {
            btn.classList.remove('active');
            btn.style.opacity = '0.7';
        });

// Show ONLY the selected view
        if ((mode === 'journal' || mode === 'worksheet') && viewJournal) {
            viewJournal.classList.remove('d-none');

            // Get current chapter number - prioritize activeTab data first
            let chapterNum = resolveChapterNum();

            // Load the notebook iframe with the appropriate mode and chapter.
            // chapterLabel tells cs-notebook.html which real chapter/unit
            // this note belongs to -- it used to hardcode every save as
            // "Unit Exam Scratchpad" regardless of what chapter a student
            // was actually viewing, which silently pooled every chapter's
            // notes into one bucket and made chapters overwrite each other.
            // Mirrors the labeling scheme the CS gradebook already expects
            // (Unit N - Chapter Title / Unit N Exam Scratchpad / Unit N General).
            const notebookFrame = document.getElementById('notebook-frame');
            if (notebookFrame) {
                let chapterLabel = activeUnit ? `Unit ${activeUnit.unitNum} General` : 'General';
                if (activeTab.type === 'CHAPTER' && activeUnit) {
                    chapterLabel = `Unit ${activeUnit.unitNum} - ${activeTab.data.title}`;
                } else if (activeTab.type === 'EXAM' && activeUnit) {
                    chapterLabel = `Unit ${activeUnit.unitNum} Exam Scratchpad`;
                }

                let notebookUrl = '/cs-notebook.html?mode=' + (mode === 'worksheet' ? 'worksheet' : 'notes');
                notebookUrl += '&chapter=' + chapterNum;
                notebookUrl += '&chapterLabel=' + encodeURIComponent(chapterLabel);
                notebookUrl += '&t=' + Date.now(); // Cache buster
                notebookFrame.src = notebookUrl;
                console.log('Loading notebook with:', notebookUrl, 'for chapter:', chapterNum, 'chapterLabel:', chapterLabel, 'activeTab:', activeTab.type);
            }
            
            // Highlight the clicked button
            const activeBtn = document.querySelector('.mode-btn[data-mode="' + mode + '"]');
            if (activeBtn) {
                activeBtn.classList.add('active');
                activeBtn.style.opacity = '1';
            }
            
            if (modeTitle) {
                if (mode === 'worksheet') {
                    modeTitle.innerHTML = '<i class="fas fa-file-invoice me-2"></i> Worksheet';
                } else {
                    modeTitle.innerHTML = '<i class="fas fa-pencil-alt me-2"></i> Notes';
                }
            }
            if (modeBadge) { 
                if (mode === 'worksheet') {
                    modeBadge.className = "badge bg-success text-white font-monospace shadow-sm";
                    modeBadge.innerText = "Worksheet Mode";
                } else {
                    modeBadge.className = "badge bg-primary text-white font-monospace shadow-sm";
                    modeBadge.innerText = "Notes Mode";
                }
}
        } else if (mode === 'dropbox' && viewDropbox) {
            viewDropbox.classList.remove('d-none');
            const activeBtn = document.querySelector('.mode-btn[data-mode="dropbox"]');
            if (activeBtn) {
                activeBtn.classList.add('active');
                activeBtn.style.opacity = '1';
            }
            if (modeTitle) modeTitle.innerHTML = '<i class="fas fa-cloud-upload-alt me-2"></i> File Upload';
            if (modeBadge) { modeBadge.className = "badge bg-info text-white font-monospace shadow-sm"; modeBadge.innerText = "Upload Mode"; }
        } else if (mode === 'code' && viewCode) {
            viewCode.classList.remove('d-none');
            const activeBtn = document.querySelector('.mode-btn[data-mode="code"]');
            if (activeBtn) {
                activeBtn.classList.add('active');
                activeBtn.style.opacity = '1';
            }
            if (modeTitle) modeTitle.innerHTML = '<i class="fas fa-code me-2"></i> Code Editor';
            if (modeBadge) { modeBadge.className = "badge bg-dark text-white font-monospace shadow-sm"; modeBadge.innerText = "Code Mode"; }
        } else if (mode === 'activities' && viewActivities) {
            viewActivities.classList.remove('d-none');
            const activeBtn = document.querySelector('.mode-btn[data-mode="activities"]');
            if (activeBtn) {
                activeBtn.classList.add('active');
                activeBtn.style.opacity = '1';
            }
            if (modeTitle) modeTitle.innerHTML = '<i class="fas fa-list-check me-2"></i> Activities';
            if (modeBadge) { modeBadge.className = "badge bg-success text-white font-monospace shadow-sm"; modeBadge.innerText = "Activities Mode"; }
            loadChapterActivities(resolveChapterNum());
        }

        currentWorkspaceMode = mode;
    }

    // Setup mode toggle button click handlers - called to enable manual mode switching
    function setupModeToggleHandlers() {
        document.querySelectorAll('.mode-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                const mode = btn.dataset.mode;
                switchWorkspaceView(mode);
            });
        });
    }

// Initialize mode toggle - set up click handlers and show initial view
    setupModeToggleHandlers();

    // Flashcards opens as its own page/tab rather than another workspace-view
    // mode -- it's a study aid a student reaches for independently of
    // whatever they're currently doing (notes, worksheet, upload), not
    // something that replaces the workspace content.
    document.getElementById('btn-flashcards')?.addEventListener('click', () => {
        const unitNum = activeUnit ? activeUnit.unitNum : '';
        const chapterNum = resolveChapterNum();
        const params = new URLSearchParams();
        if (unitNum !== '') params.set('unit', unitNum);
        if (chapterNum !== null && chapterNum !== undefined) params.set('chapter', chapterNum);
        window.location.href = `/cs-flashcards.html?${params.toString()}`;
    });

    // Hide ALL workspace views by default - user must select a mode
    if (viewJournal) viewJournal.classList.add('d-none');
    if (viewDropbox) viewDropbox.classList.add('d-none');
    if (viewCode) viewCode.classList.add('d-none');
    if (viewActivities) viewActivities.classList.add('d-none');

    // Show prompt message
    if (modeTitle) {
        modeTitle.innerHTML = '<i class="fas fa-hand-pointer me-2"></i> Select a Mode';
    }
    if (modeBadge) {
        modeBadge.className = "badge bg-secondary text-white font-monospace shadow-sm";
        modeBadge.innerText = "Choose Above";
    }

    // Load worksheet template helper
    function loadWorksheetTemplate() {
        const btnWorksheetCS = document.getElementById('tpl-worksheet');
        if (btnWorksheetCS && typeof btnWorksheetCS.onclick === 'function') {
            btnWorksheetCS.onclick();
        }
    }

let activeNoteId = null;
    let autoSaveTimer = null;
    
    // Progress tracking variables accessible from event handlers
    let selfAssessments = {};
    let selfAssessmentsLoaded = false;
    let grades = {};
    let gradesLoaded = false;
    let notes = {};
    let notesLoaded = false;
    // Unit Project completion, keyed by unitNum -> 'complete' | 'partial' | null.
    // 'complete' requires BOTH a self-review and a peer-review to have been
    // submitted (see saveEvaluationAndAggregate in server/routes/projects.js) --
    // a self-only submission stays 'partial' and does not unlock the exam.
    let projectStatus = {};
    let projectAfterTest = false;  // may take a unit test before its project (server/lib/projectExemptions.js)
    // chapter_projects rows for CS, cached forever after the first fetch since
    // the spec (chapter_project_id/exam_id per unit) doesn't change at runtime --
    // only projectStatus needs to be re-fetched as evaluations come in.
    let projectSpecsByUnit = null;

    const loadProjectSpecs = async () => {
        if (projectSpecsByUnit) return projectSpecsByUnit;
        projectSpecsByUnit = {};
        try {
            const specsRes = await fetch('/api/projects/specs?course_id=10003GS');
            if (specsRes.ok) {
                const specsData = await specsRes.json();
                (specsData.specs || []).forEach(spec => {
                    const numMatch = String(spec.chapter_id).match(/\d+/);
                    if (numMatch) {
                        projectSpecsByUnit[Number(numMatch[0])] = { chapter_project_id: spec.id, exam_id: spec.exam_id };
                    }
                });
            }
        } catch (e) { console.warn("Project specs API unavailable:", e); }
        return projectSpecsByUnit;
    };

const syncToGradebook = async (baseName, score, maxPoints) => {
        const finalAssignmentKey = `Ch${activeTab.data?.ch || '0'}-${baseName} [${maxPoints} pts]`;
        try {
            await fetch('/api/submit-exam', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    student_id: student.student_id,
                    exam_id: finalAssignmentKey.substring(0, 95),
                    score,
                    total_points: maxPoints
                })
            });
        } catch (e) { console.error("Gradebook sync failed:", e); }
    };

// Sync Pre-Scale to gradebook - 10 POINTS FIXED with keep-highest logic
    const syncPreScale = async (level) => {
        // Pre-scale ALWAYS gives 10 points when completed (level >= 1)
        // FIXED: Assignment name format to "Unit1 Pre-Scale" (no space between Unit and number)
        const key = `Unit${activeUnit.unitNum} Pre-Scale`;
        const newScore = level > 0 ? 10 : 0;
        try {
            // Check existing grade first and keep highest
            let shouldSave = true;
            const gradesRes = await fetch(`/api/student/grades?student_id=${encodeURIComponent(student.student_id)}`);
            if (gradesRes.ok) {
                const gradesData = await gradesRes.json();
                const existing = (gradesData.responses || []).find(r => r.exam_id === key);
                if (existing && Number(existing.score) > newScore) {
                    shouldSave = false;
                    console.log(`Unit${activeUnit.unitNum} Pre-Scale: Keeping higher existing score:`, existing.score);
                }
            }
            if (shouldSave) {
                await fetch('/api/submit-exam', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        student_id: student.student_id,
                        exam_id: key,
                        score: newScore,
                        total_points: 10
                    })
                });
            }
            console.log(`Unit${activeUnit.unitNum} Pre-Scale synced: ${newScore} points`);
        } catch (e) { console.error("Pre-Scale sync failed:", e); }
    };

// Pre-Assessment (Diagnostic) gradebook sync is now handled entirely by
// quizLogic.js itself, which writes both the flat completion credit and
// the student's real diagnostic accuracy -- see the message listener
// below for why this used to duplicate that write.

const checkProgressAndGate = async (isAutoAdvance = false) => {
        if (!currentStudentData) return;

        try {
            // Re-use outer variables instead of creating new local ones
            grades = {};
            gradesLoaded = false;
            try {
                const gradesRes = await fetch(`/api/student/grades?student_id=${encodeURIComponent(student.student_id)}`);
                if (gradesRes.ok) {
                    const gradesData = await gradesRes.json();
                    (gradesData.responses || []).forEach(r => {
                        grades[r.exam_id] = { score: r.score, max: r.total_points, attempts: r.attempts === undefined ? null : Number(r.attempts) };
                    });
                    gradesLoaded = true;
                }
            } catch(e) { console.warn("Grades API unavailable:", e); }

            selfAssessments = {};
            selfAssessmentsLoaded = false;
            try {
                const saRes = await fetch(`/api/student/self-assessments?student_id=${encodeURIComponent(student.student_id)}`);
                if (saRes.ok) {
                    const saData = await saRes.json();
                    (saData.assessments || []).forEach(a => {
                        const numMatch = String(a.chapter_id).match(/\d+/);
                        if (numMatch) {
                            selfAssessments[`unit${numMatch[0]}`] = parseFloat(a.level);
                        }
                    });
                    selfAssessmentsLoaded = true;
                }
} catch(e) { console.warn("Self-assessments API unavailable:", e); }

            notes = {};
            notesLoaded = false;
            try {
                const notesRes = await fetch(`/api/student/cs-notebook?student_id=${encodeURIComponent(student.student_id)}`);
                if (notesRes.ok) {
                    const notesData = await notesRes.json();
                    // Only mark as loaded if we actually got notes AND no error
                    if (notesData.notes && notesData.notes.length > 0 && !notesData.error) {
                        (notesData.notes || []).forEach(n => {
                            notes[n.chapter] = true;
                        });
                        notesLoaded = true;
                    }
                }
            } catch(e) { console.warn("Notes API unavailable:", e); }

            // Only the ACTIVE unit's project status is needed here (that's
            // the only one the gate below checks), so this stays a single
            // request per call instead of fetching all 7 units' status.
            try {
                const specs = await loadProjectSpecs();
                const spec = specs[activeUnit.unitNum];
                if (spec) {
                    const aggRes = await fetch(`/api/student/project-aggregate?student_id=${encodeURIComponent(student.student_id)}&chapter_project_id=${spec.chapter_project_id}&exam_id=${encodeURIComponent(spec.exam_id)}`);
                    if (aggRes.ok) {
                        const aggData = await aggRes.json();
                        // Excused students (server/lib/projectExemptions.js) never need the project.
                        projectStatus[activeUnit.unitNum] = aggData.projectExempt ? 'excused' : (aggData.aggregate ? aggData.aggregate.status : null);
                        projectAfterTest = !!aggData.projectAfterTest;
                    }
                }
            } catch (e) { console.warn("Project status API unavailable:", e); }

            // FIX: Default to NOT completed - be conservative
            // Only consider completed if ALL conditions are met:
            // 1. API actually loaded data (gradesLoaded === true)
            // 2. We found matching data for this specific unit
            // 3. NOT empty data
            // Same rule as the server gate (checkUnitPrerequisite in
            // server/routes/gradebook.js): the Pre-Scale counts from either
            // the self-assessment or its gradebook row, and ONLY the
            // Diagnostic's own "Unit{n}-Pre"/"Unit{n}-Pre-Score" row counts as
            // the Pre-Test. (The old /(Diagnostic|Pre-Assessment|Pre)/ test
            // also matched "Unit{n} Pre-Scale", so a Pre-Scale alone unlocked
            // the exam.)
            const hasPreScale = (selfAssessmentsLoaded &&
                              selfAssessments[`unit${activeUnit.unitNum}`] !== undefined &&
                              selfAssessments[`unit${activeUnit.unitNum}`] > 0) ||
                              (gradesLoaded && grades[`Unit${activeUnit.unitNum} Pre-Scale`] !== undefined);

            const hasPreTest = gradesLoaded &&
                              (grades[`Unit${activeUnit.unitNum}-Pre`] !== undefined || grades[`Unit${activeUnit.unitNum}-Pre-Score`] !== undefined);
                              
            // The unit test's gradebook row is "Unit{n}-Exam". (This used to look
            // for "Summative" in the name, which no CS test row has, so a finished
            // test always looked untaken and the tab kept offering it again.)
            const examRow = gradesLoaded ? unitExamRow(activeUnit.unitNum, grades) : null;
            const hasExam = !!examRow;
            const examPassed = !!examRow && (examRow.pct === null || examRow.pct >= 80);
            
            // FIX: hasAllChapWork - require BOTH notesLoaded AND actual notes exist
            // If API failed or returned empty, default to false
            const hasAllChapWork = notesLoaded && 
                                  Object.keys(notes).length > 0 &&
                                  activeUnit.chapters.every(c => {
                const hasNote = Object.keys(notes).some(key => key.includes(`Ch ${c.ch}`) || key.includes(`Ch${c.ch}`));
                const hasGrade = Object.keys(grades).some(k => k.match(new RegExp(`(Ch|Chapter)\\s*0*${c.ch}[-\s:]`, 'i')));
                return hasNote || hasGrade;
            });

// FIX: Better auto-advance logic with explicit defaults
            // ALWAYS start at PRE_SCALE for first-time users or if no progress
            if (isAutoAdvance) {
                // Default to PRE_SCALE if no completed items
                if (!hasPreScale && !hasPreTest) {
                    activeTab = { type: 'PRE_SCALE' };
                }
                else if (hasPreScale && !hasPreTest) {
                    activeTab = { type: 'PRE_TEST' };
                }
                else if (hasPreTest && !hasAllChapWork) {
                    // Find first incomplete chapter
                    let incompleteCh = activeUnit.chapters.find(c => {
                        const hasN = Object.keys(notes).some(key => key.includes(`Ch ${c.ch}`) || key.includes(`Ch${c.ch}`));
                        const hasG = Object.keys(grades).some(k => k.match(new RegExp(`(Ch|Chapter)\\s*0*${c.ch}[-\\s:]`, 'i')));
                        return !(hasN || hasG);
                    });
                    activeTab = { type: 'CHAPTER', data: incompleteCh || activeUnit.chapters[0] };
                }
                else if (hasAllChapWork && !hasExam) {
                    activeTab = { type: 'EXAM' };
                }
                else if (hasExam && !examPassed) {
                    activeTab = { type: 'EXAM' };   // under 80%: show the score + retake
                }
                else if (hasExam) {
                    activeTab = { type: 'POST_SCALE' };
                }
                else {
                    // Fallback - should not happen but default to PRE_SCALE
                    activeTab = { type: 'PRE_SCALE' };
                }
            }

            renderTabs();

// ==========================================
            // HIDE EVERYTHING TO RESET THE UI STATE
            // ==========================================
            // FIX: Add null checks to prevent TypeError
            if (dom.curriculumFrame && dom.curriculumFrame.classList) dom.curriculumFrame.classList.add('d-none');
            if (dom.assessmentFrame && dom.assessmentFrame.classList) dom.assessmentFrame.classList.add('d-none');
            if (dom.examOverlay && dom.examOverlay.classList) dom.examOverlay.classList.add('d-none');
            if (dom.statusPill && dom.statusPill.classList) dom.statusPill.classList.add('d-none');
// Workspace is ALWAYS accessible - don't hide it
            // NOTE: Workspace view is now controlled by the mode toggle buttons - user chooses which view to show

            // ==========================================
            // RENDER ACTIVE STATE & ENFORCE LOCKS
            // ==========================================
            if (activeTab.type === 'PRE_SCALE') {
                const url = `/proficiencyScales/cs-unit-${activeUnit.unitNum}.html?type=pre`;
                if(dom.assessmentFrame && !dom.assessmentFrame.src.includes(url)) dom.assessmentFrame.src = url;
                if(dom.assessmentFrame) dom.assessmentFrame.classList.remove('d-none');
                if(dom.paneTitle) dom.paneTitle.innerText = `Unit ${activeUnit.unitNum}: Pre-Evaluation Scale`;

                // Workspace is accessible - user manually selects mode via toggle buttons
                // Don't auto-show any view - let user choose
            }
else if (activeTab.type === 'PRE_TEST') {
                if (dom.paneTitle) dom.paneTitle.innerText = `Unit ${activeUnit.unitNum}: Diagnostic Pre-Assessment`;

                const bypassPreScale = !GLOBAL_BYPASS_CONFIG.requirePreScale || GLOBAL_BYPASS_CONFIG.bypassAll;
                const diagnosticUrl = `/pre-assessments/cs-unit-${activeUnit.unitNum}.html`;

                if (!hasPreScale && !bypassPreScale) {
                    // Pre-scale not done — locked
                    if (dom.examOverlay) {
                        dom.examOverlay.innerHTML = `<i class="fas fa-lock text-danger fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i><h3 class="fw-bold">Diagnostic Locked</h3><p class="text-muted px-4 mb-4">You must complete the <strong>Pre-Scale</strong> (the first tab) before you can take the diagnostic.</p>`;
                        dom.examOverlay.classList.remove('d-none');
                    }
                } else if (hasPreTest) {
                    // Already completed: pre-tests are ONE attempt (the pre-test page
                    // blocks a second try), so show the score and no retake button.
                    if (dom.examOverlay) {
                        dom.examOverlay.innerHTML = `<i class="fas fa-check-circle text-success fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i><h3 class="fw-bold text-success">Pre-Assessment: Done</h3><p class="text-muted px-4 mb-4">Pre-tests are <strong>one try only</strong>, so you don't take it again. It shows what you already know before the unit starts. It's okay if it's low!</p>`;
                        dom.examOverlay.classList.remove('d-none');
                    }
                } else {
                    // Not completed yet, unlocked → open pre-assessment window.
                    // On auto-advance: only open once per browser session per unit so the tab doesn't
                    // pop up again on every page reload before the student finishes.
                    // On manual tab click (!isAutoAdvance): always open (student explicitly requested it).
                    const sessionKey = `pretest_opened_u${activeUnit.unitNum}`;
                    if (!isAutoAdvance || !sessionStorage.getItem(sessionKey)) {
                        if (isAutoAdvance) sessionStorage.setItem(sessionKey, '1');
                        window.open(diagnosticUrl, '_blank');
                    }
                    if (dom.examOverlay) {
                        dom.examOverlay.innerHTML = `<i class="fas fa-external-link-alt text-primary fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i><h3 class="fw-bold">Diagnostic Pre-Assessment</h3><p class="text-muted px-4 mb-4">Complete the pre-assessment in the new tab, then return here to continue.</p><button class="btn btn-outline-primary btn-sm" onclick="sessionStorage.removeItem('${sessionKey}'); window.open('${diagnosticUrl}', '_blank')">Open Again</button>`;
                        dom.examOverlay.classList.remove('d-none');
                    }
                }
            }
            else if (activeTab.type === 'CHAPTER') {
                if (dom.paneTitle) dom.paneTitle.innerText = `${activeUnit.name} - ${activeTab.data.title}`;

                // Chapter lock (teacher 2026-12-11, from spring 2027): a unit's chapters open only after its
                // Pre-Scale AND Diagnostic are done. The server has the final say (/api/exam/check-prerequisite
                // with "Unit{n}-Chapters": override rows, EX rows, the teacher's account), so it's asked only
                // when this page thinks something is missing. Fails open if the check can't be reached.
                const unitNum = activeUnit.unitNum;
                const gateSeq = ++chapterGateSeq;
                let gate = null;
                if (!(hasPreScale && hasPreTest) && !GLOBAL_BYPASS_CONFIG.bypassAll) {
                    try {
                        const r = await fetch(`/api/exam/check-prerequisite?student_id=${encodeURIComponent(student.student_id)}&exam_id=Unit${unitNum}-Chapters`, { cache: 'no-store' });
                        if (r.ok) gate = await r.json();
                    } catch (e) { console.warn('Chapter lock check failed (showing the chapter):', e); }
                    if (gateSeq !== chapterGateSeq || activeTab.type !== 'CHAPTER') return;   // they clicked somewhere else meanwhile
                }
                if (gate && gate.ok === false) {
                    const step = (n, done, target, label) => done
                        ? `<div class="d-flex align-items-center gap-2 p-2 mb-2 border border-2 border-success rounded bg-light text-start"><span class="fs-4">✅</span><b>${n}. ${label}</b><span class="ms-auto fw-bold text-success">Done</span></div>`
                        : `<button type="button" class="d-flex align-items-center gap-2 p-2 mb-2 w-100 border border-2 border-primary rounded bg-white text-start cs-chgate-go" data-go="${target}"><span class="fs-4">⬜</span><b>${n}. ${label}</b><span class="ms-auto fw-bold text-primary">Start &rarr;</span></button>`;
                    if (dom.examOverlay) {
                        dom.examOverlay.innerHTML = `
                            <i class="fas fa-lock text-warning fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                            <h3 class="fw-bold">Unit ${unitNum} chapters open after your pre-work</h3>
                            <p class="text-muted px-4 mb-3">Do these 2 things first. They show Ms. Miller what you already know before we start. When both say <b>Done</b>, click this chapter again.</p>
                            <div class="mx-auto px-3" style="max-width: 460px;">
                                ${step(1, gate.preScaleOk, 'PRE_SCALE', 'Pre-Scale')}
                                ${step(2, gate.preTestOk, 'PRE_TEST', 'Diagnostic (Pre-Test)')}
                                <div class="text-end mt-2">
                                    <a href="#" class="small text-muted cs-chgate-override-link">Override</a>
                                    <div class="cs-chgate-override-box d-none mt-2">
                                        <div class="input-group input-group-sm ms-auto" style="max-width: 220px;">
                                            <input type="password" class="form-control text-center cs-chgate-code" maxlength="6" inputmode="numeric" autocomplete="one-time-code" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore aria-label="Teacher code">
                                            <button class="btn btn-outline-secondary cs-chgate-code-go" type="button">Go</button>
                                        </div>
                                    </div>
                                </div>
                            </div>`;
                        dom.examOverlay.classList.remove('d-none');
                        dom.examOverlay.querySelectorAll('.cs-chgate-go').forEach(b => b.addEventListener('click', () => {
                            const tab = dom.chapContainer && dom.chapContainer.querySelector(`.chapter-tab-btn[data-target="${b.dataset.go}"]`);
                            if (tab) tab.click();
                        }));
                        const codeInput = dom.examOverlay.querySelector('.cs-chgate-code');
                        dom.examOverlay.querySelector('.cs-chgate-override-link').addEventListener('click', e => {
                            e.preventDefault();
                            dom.examOverlay.querySelector('.cs-chgate-override-box').classList.remove('d-none');
                            codeInput.focus();
                        });
                        const submitCode = async () => {
                            try {
                                const r = await fetch('/api/exam/unlock-prereq', {
                                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ student_id: student.student_id, unit_exam_id: `Unit${unitNum}-Chapters`, code: codeInput.value.trim() })
                                });
                                if (r.ok) return checkProgressAndGate(false);
                            } catch (e) { /* fall through */ }
                            codeInput.value = ''; codeInput.placeholder = 'Try again';
                        };
                        dom.examOverlay.querySelector('.cs-chgate-code-go').addEventListener('click', submitCode);
                        codeInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submitCode(); } });
                    }
                } else {
                    // Allow them to READ the chapter content
                    const url = `/compsci/${activeTab.data.file}`;
                    if (dom.curriculumFrame && pendingSection) { dom.curriculumFrame.src = `${url}#${pendingSection}`; pendingSection = null; }
                    else if (dom.curriculumFrame && !dom.curriculumFrame.src.includes(url)) dom.curriculumFrame.src = url;
                    if (dom.curriculumFrame) dom.curriculumFrame.classList.remove('d-none');
                }

                // Workspace is accessible - user manually selects mode via toggle buttons
                // Don't auto-show any view based on chapter - let user choose
            }
            else if (activeTab.type === 'PROJECT') {
                if (dom.paneTitle) dom.paneTitle.innerText = `${activeUnit.name} - Unit Project`;

                // Same iframe the CHAPTER tab uses -- the project page is a full
                // standalone page (instructions, the self/peer grading widget,
                // and the turn-in dropbox all in one place), not a special
                // overlay, so a student can read the brief and submit without
                // leaving the workspace.
                const url = `/compsci/unit${activeUnit.unitNum}-project.html`;
                if (dom.curriculumFrame && !dom.curriculumFrame.src.includes(url)) dom.curriculumFrame.src = url;
                if (dom.curriculumFrame) dom.curriculumFrame.classList.remove('d-none');
            }
else if (activeTab.type === 'EXAM') {
                if (dom.paneTitle) dom.paneTitle.innerText = `Unit ${activeUnit.unitNum}: Final Assessment`;

                if (dom.examOverlay) dom.examOverlay.classList.remove('d-none');

                const bypassWorksheets = !GLOBAL_BYPASS_CONFIG.requireWorksheets || GLOBAL_BYPASS_CONFIG.bypassAll;
                const bypassPreScale   = !GLOBAL_BYPASS_CONFIG.requirePreScale   || GLOBAL_BYPASS_CONFIG.bypassAll;
                const bypassDiagnostic = !GLOBAL_BYPASS_CONFIG.requireDiagnostic || GLOBAL_BYPASS_CONFIG.bypassAll;
                const bypassProject    = !GLOBAL_BYPASS_CONFIG.requireProject    || GLOBAL_BYPASS_CONFIG.bypassAll;

                const worksUnlocked   = bypassWorksheets || hasAllChapWork;
                const scaleUnlocked   = bypassPreScale   || hasPreScale;
                const diagUnlocked    = bypassDiagnostic || hasPreTest;
                const projectUnlocked = bypassProject    || PROJECT_EXEMPT_UNITS.includes(activeUnit.unitNum) || (projectStatus[activeUnit.unitNum] === 'complete' || projectStatus[activeUnit.unitNum] === 'excused') || projectAfterTest;
                const examUnlocked    = worksUnlocked && scaleUnlocked && diagUnlocked && projectUnlocked;
                const openUnitTest = () => window.open(`/exams/cs-unit-${activeUnit.unitNum}-exam.html`, '_blank');

                if (examRow && dom.examOverlay) {
                    const scoreLine = examRow.pct === null
                        ? 'Your score is <strong>excused</strong>.'
                        : `Your best score: <strong>${examRow.pct}%</strong> (${examRow.score} out of ${examRow.max}).`;
                    const attemptsLine = examRow.attempts ? `<p class="mb-2">Attempts so far: <strong>${examRow.attempts}</strong></p>` : '';
                    if (examPassed) {
                        dom.examOverlay.innerHTML = `
                            <i class="fas fa-circle-check text-success fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                            <h3 class="fw-bold">Unit ${activeUnit.unitNum} Test: Done</h3>
                            <p class="fs-5 mb-2">${scoreLine}</p>
                            ${attemptsLine}
                            <p class="text-muted px-4 mb-4">You do <strong>not</strong> need to take it again.</p>
                            <button id="btn-exam-next" class="btn btn-primary btn-lg fw-bold px-5 shadow-sm">Next: Post-Scale &raquo;</button>
                            <div class="mt-3"><a href="#" id="btn-exam-reopen" class="small text-muted">Ms. Miller said to retake it? Open the test</a></div>`;
                    } else {
                        dom.examOverlay.innerHTML = `
                            <i class="fas fa-rotate-right text-warning fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                            <h3 class="fw-bold">Unit ${activeUnit.unitNum} Test: Retake Needed</h3>
                            <p class="fs-5 mb-2">${scoreLine}</p>
                            ${attemptsLine}
                            <p class="text-muted px-4 mb-4">You need <strong>80%</strong> to pass this unit. Study the unit's chapters (the flashcards help), then retake the test. Your best score is the one that counts.</p>
                            <button id="btn-exam-retake" class="btn btn-warning btn-lg fw-bold px-5 shadow-sm"><i class="fas fa-external-link-alt me-2"></i> Retake the Unit ${activeUnit.unitNum} Test</button>`;
                    }
                    setTimeout(() => {
                        const next = document.getElementById('btn-exam-next');
                        if (next) next.onclick = async () => { activeTab = { type: 'POST_SCALE' }; await checkProgressAndGate(false); };
                        const reopen = document.getElementById('btn-exam-reopen');
                        if (reopen) reopen.onclick = (e) => { e.preventDefault(); openUnitTest(); };
                        const retake = document.getElementById('btn-exam-retake');
                        if (retake) retake.onclick = openUnitTest;
                    }, 50);
                }
                else if (!examUnlocked && dom.examOverlay) {
                    const missing = [];
                    if (!scaleUnlocked) missing.push('the <strong>Pre-Scale</strong>');
                    if (!diagUnlocked) missing.push('the <strong>Diagnostic Pre-Assessment</strong>');
                    if (!worksUnlocked) missing.push('work for <strong>every chapter</strong> (Journal, Code, or File Upload)');
                    if (!projectUnlocked) missing.push('the <strong>Unit Project</strong> (self AND peer review both submitted)');
                    // This overlay is just a heads-up computed from what's
                    // already loaded client-side -- the real, authoritative
                    // gate (with the daily-code Override box) lives on the
                    // exam page itself (examLogicCS.js + server/routes/
                    // gradebook.js's checkUnitPrerequisite), same as the
                    // pre-existing prior-unit-score lock this workspace has
                    // never blocked on directly. Without a path to that page,
                    // a teacher clearing a student with the daily code had no
                    // way to actually get them to the screen the code works
                    // on -- this link is that path.
                    dom.examOverlay.innerHTML = `<i class="fas fa-ban text-danger fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i><h3 class="fw-bold">Exam Locked</h3><p class="text-muted px-4 mb-4">You must complete ${missing.join(', ')} before the exam unlocks.</p><a href="#" id="exam-locked-open-anyway" class="small text-muted">Already cleared by your teacher? Open the exam page</a>`;
                    setTimeout(() => {
                        const link = document.getElementById('exam-locked-open-anyway');
                        if (link) link.onclick = (e) => { e.preventDefault(); window.open(`/exams/cs-unit-${activeUnit.unitNum}-exam.html`, '_blank'); };
                    }, 50);
                } else if (dom.examOverlay) {
                    dom.examOverlay.innerHTML = `
                        <i class="fas fa-file-signature text-primary fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                        <h3 class="fw-bold">Summative Assessment Ready</h3>
                        <p class="text-muted px-4 mb-4">You have reached the end of this unit! The final exam will open in a <strong>secure new tab</strong>. Use the Journal scratchpad to help you.</p>
                        <button id="btn-launch-exam" class="btn btn-primary btn-lg fw-bold px-5 shadow-sm mt-2">
                            <i class="fas fa-external-link-alt me-2"></i> Launch Secure Exam
                        </button>
                    `;
                    setTimeout(() => {
                        const btn = document.getElementById('btn-launch-exam');
                        if (btn) btn.onclick = () => window.open(`/exams/cs-unit-${activeUnit.unitNum}-exam.html`, '_blank');
                    }, 50);
                }
            }
            else if (activeTab.type === 'POST_SCALE') {
                if (dom.paneTitle) dom.paneTitle.innerText = `Unit ${activeUnit.unitNum}: Post-Evaluation`;

if (!hasExam) {
                    dom.examOverlay.classList.remove('d-none');
                    dom.examOverlay.innerHTML = `<i class="fas fa-lock text-warning fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i><h3 class="fw-bold">Evaluation Locked</h3><p class="text-muted px-4 mb-4">You must complete the <strong>Unit ${activeUnit.unitNum} Summative Exam</strong> before filling out the final self-evaluation.</p>`;
                } else {
                    const url = `/proficiencyScales/cs-unit-${activeUnit.unitNum}.html?type=post`;
                    if(dom.assessmentFrame && !dom.assessmentFrame.src.includes(url)) dom.assessmentFrame.src = url;
                    if(dom.assessmentFrame) dom.assessmentFrame.classList.remove('d-none');
                }
            }
            else if (activeTab.type === 'FINAL_EXAM') {
                if (dom.paneTitle) dom.paneTitle.innerText = 'CS Course Final Exam';
                if (dom.examOverlay) dom.examOverlay.classList.remove('d-none');

                // Already took the Final: show the score instead of offering it again.
                const finalRow = gradesLoaded ? grades['Final-Exam'] : null;
                if (finalRow && dom.examOverlay) {
                    const ex = String(finalRow.score).toUpperCase() === 'EX';
                    const pct = !ex && parseFloat(finalRow.max) > 0 ? Math.round(parseFloat(finalRow.score) / parseFloat(finalRow.max) * 100) : null;
                    dom.examOverlay.innerHTML = `
                        <i class="fas fa-circle-check text-success fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                        <h3 class="fw-bold">CS Final: Done</h3>
                        <p class="fs-5 mb-2">${ex ? 'Your score is <strong>excused</strong>.' : `Your score: <strong>${pct}%</strong> (${finalRow.score} out of ${finalRow.max}).`}</p>
                        ${finalRow.attempts === null || finalRow.attempts === undefined ? '' : `<p class="mb-2">Attempts so far: <strong>${Math.max(1, Number(finalRow.attempts) || 0)}</strong></p>`}
                        <p class="text-muted px-4 mb-2">You do <strong>not</strong> need to take it again.</p>
                        <div class="mt-2"><a href="#" id="btn-final-reopen" class="small text-muted">Ms. Miller said to retake it? Open the Final</a></div>`;
                    setTimeout(() => {
                        const reopen = document.getElementById('btn-final-reopen');
                        if (reopen) reopen.onclick = (e) => { e.preventDefault(); window.open('/exams/cs-final-exam.html', '_blank'); };
                    }, 50);
                    await fetchNotes();
                    return;
                }

                // The server decides (/api/exam/check-prerequisite, exam_id
                // Final-Exam, the same lock the Final itself checks): open on
                // the class's final day and after, or early with 80%+ on every
                // Unit 1-7 test and the Unit 3-7 Projects finished (teacher
                // 2026-11-20). Units 0 and 8 are extra credit. If it can't be
                // reached, the Final page itself still checks.
                let lock = null;
                try {
                    const lockRes = await fetch(`/api/exam/check-prerequisite?student_id=${encodeURIComponent(currentStudentData.student_id)}&exam_id=Final-Exam`);
                    if (lockRes.ok) lock = await lockRes.json();
                } catch (e) { /* fall back below */ }
                if (!lock) lock = { ok: true };

                const dayLabel = (iso) => {
                    const d = new Date(`${iso}T12:00:00`);
                    return isNaN(d) ? '' : `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}`;
                };
                if (!lock.ok && dom.examOverlay) {
                    const pct = lock.earlyPct || 80;
                    const missing = [...(lock.missingExams || []).map(n => `<li>Take the Unit ${n} Test and get ${pct}% or better</li>`),
                        ...(lock.lowExams || []).map(x => `<li>Get ${pct}% or better on the Unit ${x.unit} Test (your best is ${x.pct}%)</li>`),
                        ...(lock.missingProjects || []).map(n => `<li>Finish the Unit ${n} Project (upload it, then your self review AND peer review)</li>`)].join('');
                    const day = lock.finalDay ? dayLabel(lock.finalDay) : '';
                    dom.examOverlay.innerHTML = `<i class="fas fa-lock text-danger fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                        <h3 class="fw-bold">Final Exam Locked</h3>
                        ${day ? `<p class="fs-5 mb-2">The CS Final opens for your class on <strong>${day}</strong>.</p>` : ''}
                        <p class="text-muted px-4 mb-2">To take it early, you need ${pct}% or better on every Unit 1&ndash;7 test and the Unit 3&ndash;7 Projects done. You still need to:</p>
                        <ul class="text-start text-danger fw-bold d-inline-block mb-0">${missing}</ul>
                        <p class="text-muted small mt-3">Units 0 and 8 are extra credit and not required.</p>`;
                } else if (dom.examOverlay) {
                    dom.examOverlay.innerHTML = `
                        <i class="fas fa-graduation-cap text-warning fa-4x mb-3 border p-3 rounded-circle bg-white shadow-sm"></i>
                        <h3 class="fw-bold">CS Course Final Exam</h3>
                        <p class="text-muted px-4 mb-4">${lock.finalDayOpen ? 'The CS Final is open for your class.' : 'You earned an early unlock: 80% or better on every unit test and your projects done.'} The final exam will open in a new tab.</p>
                        <button id="btn-launch-final" class="btn btn-success btn-lg fw-bold px-5 shadow-sm mt-2">
                            <i class="fas fa-graduation-cap me-2"></i> Launch CS Final Exam
                        </button>`;
                    setTimeout(() => {
                        const btn = document.getElementById('btn-launch-final');
                        if (btn) btn.onclick = () => window.open('/exams/cs-final-exam.html', '_blank');
                    }, 50);
                }
            }

            await fetchNotes();

        } catch (e) { console.error("Gating Check Failed:", e); }
    };

    if (typeof require !== 'undefined' && document.getElementById('monaco-container')) {
        if (!window.monacoEditorInstance && !window.monacoIsLoading) {
            window.monacoIsLoading = true;
            require.config({ paths: { 'vs': 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.36.1/min/vs' }});
            require(['vs/editor/editor.main'], function() {
                window.monacoEditorInstance = monaco.editor.create(document.getElementById('monaco-container'), {
                    value: '\n<div style="text-align: center; margin-top: 20px;">\n  <h1 style="color: #000099; font-family: sans-serif;">Code Runner Ready</h1>\n</div>',
                    language: 'html', theme: 'vs-dark', automaticLayout: true
                });
                window.monacoIsLoading = false;

                const runBtn = document.getElementById('btn-run-code');
                if (runBtn) {
                    runBtn.onclick = () => {
                        const outFrame = document.getElementById('code-output-frame');
                        if (outFrame) outFrame.srcdoc = window.monacoEditorInstance.getValue();
                    };
                }

                const saveCodeBtn = document.getElementById('btn-save-code');
                if (saveCodeBtn) {
                    saveCodeBtn.onclick = async () => {
                        saveCodeBtn.innerHTML = '⏳ Saving...';
                        const code = window.monacoEditorInstance.getValue();
                        const safeCh = activeTab.type === 'CHAPTER' ? activeTab.data.ch : 'Misc';
                        const file = new File([code], `Ch${safeCh}_logic.html`, {type: "text/html"});

                        try {
                            const formData = new FormData();
                            formData.append("studentId", student.student_id);
                            formData.append("assignment", `Chapter_${safeCh}`);
                            formData.append("file", file);
                            formData.append("path", `cs_code/${file.name}`);

                            const resp = await fetch(HOSTGATOR_UPLOAD_URL, { method: "POST", body: formData });
                            const res = await resp.json();

                            if (res.success) {
                                saveCodeBtn.innerHTML = '✅ Saved!';
                                await syncToGradebook('Code Sandbox', 25, 25);
                            } else { saveCodeBtn.innerHTML = '❌ Error'; }
                        } catch(e) { saveCodeBtn.innerHTML = '❌ Error'; }
                        setTimeout(() => { saveCodeBtn.innerHTML = '<i class="fas fa-save"></i> Save & Turn In'; }, 2000);
                    };
                }
            });
        }
    }

const contentIn = document.getElementById('note-content');
    const previewFrame = document.getElementById('preview-frame');
    const titleInput = document.getElementById('note-title');
    const catInput = document.getElementById('note-category');
    
    // ======================= FILE UPLOAD IN WORKSPACE =======================
    const fileDropZone = document.getElementById('file-drop-zone');
    const workspaceFileInput = document.getElementById('workspace-file-input');
    const gdocLinkInput = document.getElementById('gdoc-link-input');
    const btnEmbedGdoc = document.getElementById('btn-embed-gdoc');
    const uploadedFilesList = document.getElementById('uploaded-files-list');
    const filesDisplayArea = document.getElementById('files-display-area');
    const btnTurnIn = document.getElementById('btn-turn-in');
    
    let uploadedFiles = [];  // Track uploaded files
    
    // Handle click to browse files
    if (fileDropZone && workspaceFileInput) {
        fileDropZone.addEventListener('click', () => workspaceFileInput.click());
        
        workspaceFileInput.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                handleFiles(e.target.files);
            }
        });
    }
    
    // Handle drag and drop
    if (fileDropZone) {
        fileDropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            fileDropZone.classList.add('border-primary', 'bg-light');
        });
        
        fileDropZone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            fileDropZone.classList.remove('border-primary', 'bg-light');
        });
        
        fileDropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            fileDropZone.classList.remove('border-primary', 'bg-light');
            if (e.dataTransfer.files.length > 0) {
                handleFiles(e.dataTransfer.files);
            }
        });
    }
    
    // Handle Google Doc embed button
    if (btnEmbedGdoc && gdocLinkInput) {
        btnEmbedGdoc.addEventListener('click', async () => {
            const url = gdocLinkInput.value.trim();
            if (url && url.includes('docs.google.com')) {
                // Extract document ID
                let docId = '';
                const match = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
                if (match) {
                    docId = match[1];
                }
                
                // Create embed iframe or link
                const embedHtml = `<div class="gdoc-embed">
                    <iframe src="https://docs.google.com/document/d/${docId}/preview" class="w-100 border rounded" style="min-height: 400px;"></iframe>
                    <a href="${url}" target="_blank" class="btn btn-sm btn-outline-primary mt-1"><i class="fas fa-external-link-alt"></i> Open in New Tab</a>
                </div>`;
                
                // Add to content
                if (contentIn) {
                    contentIn.value += embedHtml;
                }
                updatePreview();
                triggerAutoSave();
                
                alert('Google Doc linked! You can now save or turn in your work.');
            } else {
                alert('Please enter a valid Google Doc URL (e.g., https://docs.google.com/document/d/...)');
            }
        });
    }
    
    // Process uploaded files
    async function handleFiles(files) {
        if (!files || files.length === 0) return;
        
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (file.name === '.DS_Store' || file.name.startsWith('._')) continue;
            
            // Show uploading status
            const fileCard = document.createElement('div');
            fileCard.className = 'card shadow-sm';
            fileCard.innerHTML = `
                <div class="card-body py-2 px-3 d-flex align-items-center justify-content-between">
                    <div>
                        <i class="fas fa-file-${getFileIcon(file.name)} text-primary me-2"></i>
                        <span class="small fw-bold">${file.name}</span>
                    </div>
                    <div class="spinner-border spinner-border-sm text-primary" role="status"></div>
                </div>`;
            
            if (filesDisplayArea) {
                uploadedFilesList.classList.remove('d-none');
                filesDisplayArea.appendChild(fileCard);
            }
            
            try {
                // Upload to server
                const formData = new FormData();
                formData.append("studentId", student.student_id);
                formData.append("assignment", activeTab.type === 'CHAPTER' ? `Ch${activeTab.data.ch}` : 'Workspace');
                formData.append("file", file);
                formData.append("path", `submissions/Ch${activeTab.data?.ch || 'Misc'}_${file.name}`);
                
                const resp = await fetch(HOSTGATOR_UPLOAD_URL, { method: "POST", body: formData });
                const res = await resp.json();
                
                if (res.success) {
                    uploadedFiles.push({ name: file.name, path: res.path });
                    fileCard.innerHTML = `
                        <div class="card-body py-2 px-3 d-flex align-items-center justify-content-between bg-success bg-opacity-10">
                            <div>
                                <i class="fas fa-check-circle text-success me-2"></i>
                                <span class="small fw-bold">${file.name}</span>
                            </div>
                            <button type="button" class="btn btn-sm btn-outline-danger" onclick="this.closest('.card').remove()">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>`;
                    
                    // Add file reference to notes content
                    if (contentIn) {
                        const ext = file.name.split('.').pop().toLowerCase();
                        if (['doc', 'docx', 'pdf'].includes(ext)) {
                            contentIn.value += `<p><i class="fas fa-paperclip"></i> Attached: <a href="${res.path}" target="_blank">${file.name}</a></p>`;
                        }
                    }
                    updatePreview();
                } else {
                    fileCard.innerHTML = `
                        <div class="card-body py-2 px-3 d-flex align-items-center bg-danger bg-opacity-10">
                            <i class="fas fa-exclamation-triangle text-danger me-2"></i>
                            <span class="small fw-bold text-danger">Upload failed: ${file.name}</span>
                        </div>`;
                }
            } catch (e) {
                fileCard.innerHTML = `
                    <div class="card-body py-2 px-3 d-flex align-items-center bg-danger bg-opacity-10">
                        <i class="fas fa-exclamation-triangle text-danger me-2"></i>
                        <span class="small fw-bold text-danger">Error: ${file.name}</span>
                    </div>`;
            }
        }
    }
    
    // Get file icon based on extension
    function getFileIcon(filename) {
        const ext = filename.split('.').pop().toLowerCase();
        const icons = {
            'pdf': 'pdf text-danger',
            'doc': 'file-word text-primary',
            'docx': 'file-word text-primary',
            'html': 'code text-dark',
            'txt': 'file-alt text-muted',
            'png': 'image text-info',
            'jpg': 'image text-info',
            'jpeg': 'image text-info',
            'gif': 'image text-info'
        };
        return icons[ext] || 'file';
    }
    
    // Turn In button handler
    if (btnTurnIn) {
        btnTurnIn.addEventListener('click', async () => {
            if (uploadedFiles.length === 0 && (!contentIn || !contentIn.value.trim())) {
                alert('Please add some content or upload a file before turning in.');
                return;
            }
            
            btnTurnIn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Turning In...';
            
            // Save the note first
            await saveJournalData(true);
            
            // If there are uploaded files, mark them as turned in
            if (uploadedFiles.length > 0) {
                await syncToGradebook('Artifact Upload', 25, 25);
            }
            
            btnTurnIn.innerHTML = '<i class="fas fa-check-circle me-2"></i> Turned In!';
            setTimeout(() => {
                btnTurnIn.innerHTML = '<i class="fas fa-check-circle me-2"></i> Turn In Work';
            }, 3000);
        });
    }

    function updatePreview() {
        if (!previewFrame || !contentIn) return;
        const htmlContent = contentIn.value;
        const srcDoc = `
            <!DOCTYPE html>
            <html>
            <head>
                <style>
                    :root { --primary: #000099; --secondary: #cfe1f0; --accent: #E07A5F; }
                    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; padding: 25px; color: #333; line-height: 1.6; }
                    h2, h3, h4 { color: var(--primary); border-bottom: 2px solid var(--secondary); padding-bottom: 5px; margin-top: 0; }
                    .donow { background: #fffcf0; border-left: 5px solid #ffc107; padding: 15px; margin: 15px 0; border-radius: 4px; }
                    .worksheet { font-family: 'Courier New', Courier, monospace; background: #f8f9fa; padding: 15px; border: 1px solid #ddd; }
                    .blank { border-bottom: 2px solid var(--primary); color: var(--primary); padding: 0 5px; font-weight: bold; }
                </style>
                <script>
                    function sync() { window.parent.postMessage({type:'updateHtml',content:document.body.innerHTML}, '*');}
                    document.addEventListener('keydown', function(e) {
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                            e.preventDefault(); document.execCommand('undo'); sync();
                        }
                    });
                <\/script>
            </head>
            <body contenteditable="true" oninput="sync()">${htmlContent || '<h2>Reflection</h2><p>Begin typing here...</p>'}</body>
            </html>
        `;
        previewFrame.srcdoc = srcDoc;
    }

    async function fetchNotes() {
        let chapterString = `Unit ${activeUnit.unitNum} General`;
        if (activeTab.type === 'CHAPTER') chapterString = `Unit ${activeUnit.unitNum} - ${activeTab.data.title}`;
        else if (activeTab.type === 'EXAM') chapterString = `Unit ${activeUnit.unitNum} Exam Scratchpad`;

        try {
            const res = await fetch(`/api/student/cs-notebook?student_id=${encodeURIComponent(student.student_id)}`);
            if (!res.ok) throw new Error('Failed to fetch notes');
            const data = await res.json();
            const allNotes = data.notes || [];
            const currentNotes = allNotes.filter(n => n.chapter === chapterString);

            if (currentNotes.length > 0) {
                const note = currentNotes[0];
                activeNoteId = note.id;
                if(titleInput) titleInput.value = note.title;
                if(contentIn) contentIn.value = note.content;
                updatePreview();
            } else {
                window.prepareNewNote();
            }
        } catch(e) {
            window.prepareNewNote();
        }
    }

    async function saveJournalData(isFinalSubmit = false) {
        if (!titleInput || !titleInput.value.trim()) return;

        const btn = document.getElementById('btn-save-note');
        let originalText = '<i class="fas fa-save me-2"></i> Save & Turn In Worksheet';

        if (btn) {
            if (!btn.innerHTML.includes('Auto-saving') && !btn.innerHTML.includes('Saving') && !btn.innerHTML.includes('Submitting')) {
                originalText = btn.innerHTML;
            }
            btn.innerHTML = isFinalSubmit ? '⏳ Submitting...' : '⏳ Auto-saving...';
        }

        let chapterString = `Unit ${activeUnit.unitNum} General`;
        if (activeTab.type === 'CHAPTER') chapterString = `Unit ${activeUnit.unitNum} - ${activeTab.data.title}`;
        else if (activeTab.type === 'EXAM') chapterString = `Unit ${activeUnit.unitNum} Exam Scratchpad`;

        const categoryVal = catInput ? catInput.value : "Reflection";

        const payload = {
            student_id: student.student_id,
            chapter: chapterString,
            title: titleInput.value.trim(),
            category: categoryVal,
            content: contentIn ? contentIn.value : "",
            is_submitted: isFinalSubmit,
            timestamp: Date.now()
        };

        try {
            const res = await fetch('/api/student/cs-notebook', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!res.ok) throw new Error('Save failed');

            if (btn) {
                btn.innerHTML = '✅ Saved!';
if (isFinalSubmit && categoryVal === 'Worksheet') {
                    await syncToGradebook('Worksheet', 20, 20);  // FIXED: 20 points for worksheet
                }
                setTimeout(() => { btn.innerHTML = originalText; }, 2000);
            }
        } catch (e) {
            if (btn) btn.innerHTML = '❌ Error';
            setTimeout(() => { if (btn) btn.innerHTML = originalText; }, 2000);
        }
    }

    function triggerAutoSave() {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = setTimeout(() => saveJournalData(false), 1500);
    }

    const addRichTextToolbar = () => {
        const frameContainer = previewFrame ? previewFrame.parentElement : null;
        if (frameContainer && !document.getElementById('rich-text-toolbar')) {
            frameContainer.style.display = 'flex';
            frameContainer.style.flexDirection = 'column';
            frameContainer.style.overflow = 'hidden';

            previewFrame.style.borderTopLeftRadius = '0';
            previewFrame.style.borderTopRightRadius = '0';
            previewFrame.style.overflow = 'auto';

            const rtToolbar = document.createElement('div');
            rtToolbar.id = 'rich-text-toolbar';
            rtToolbar.className = 'd-flex flex-wrap p-2 bg-secondary bg-opacity-10 border border-bottom-0 rounded-top border-secondary align-items-center';

            rtToolbar.innerHTML = `
                <div class="btn-group me-2 shadow-sm">
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="undo" title="Undo (Ctrl+Z)"><i class="fas fa-undo"></i></button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="redo" title="Redo (Ctrl+Y)"><i class="fas fa-redo"></i></button>
                </div>
                <div class="btn-group me-2 shadow-sm">
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="bold" title="Bold"><i class="fas fa-bold"></i></button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="italic" title="Italic"><i class="fas fa-italic"></i></button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="underline" title="Underline"><i class="fas fa-underline"></i></button>
                </div>
                <div class="btn-group me-2 shadow-sm">
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn fw-bold" data-command="formatBlock" data-val="H2" title="Heading 1">H1</button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn fw-bold" data-command="formatBlock" data-val="H3" title="Heading 2">H2</button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn fw-bold" data-command="formatBlock" data-val="P" title="Paragraph">P</button>
                </div>
                <div class="btn-group me-2 shadow-sm">
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="insertUnorderedList" title="Bullet List"><i class="fas fa-list-ul"></i></button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="insertOrderedList" title="Numbered List"><i class="fas fa-list-ol"></i></button>
                </div>
                <div class="btn-group shadow-sm">
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn text-warning" data-command="hiliteColor" data-val="#fff200" title="Highlight"><i class="fas fa-highlighter"></i></button>
                    <button type="button" class="btn btn-sm btn-light border-secondary rt-btn text-danger" data-command="removeFormat" title="Clear Formatting"><i class="fas fa-eraser"></i></button>
                </div>
                <div class="btn-group ms-2 shadow-sm">
                    <button type="button" class="btn btn-sm btn-light border-secondary" id="cs-dictate-btn" title="Speak your notes instead of typing"><i class="fas fa-microphone"></i> <span id="cs-dictate-btn-label">Dictate</span></button>
                </div>
            `;

            frameContainer.insertBefore(rtToolbar, previewFrame);

            rtToolbar.querySelectorAll('.rt-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    if (!previewFrame || !previewFrame.contentWindow) return;

                    const doc = previewFrame.contentWindow.document;
                    const cmd = btn.getAttribute('data-command');
                    const val = btn.getAttribute('data-val') || null;

                    if (cmd === 'hiliteColor') {
                        try {
                            if (!doc.execCommand('hiliteColor', false, val)) doc.execCommand('backColor', false, val);
                        } catch(err) { doc.execCommand('backColor', false, val); }
                    } else {
                        doc.execCommand(cmd, false, val);
                    }

                    previewFrame.contentWindow.focus();
                    if (contentIn) {
                        contentIn.value = doc.body.innerHTML;
                        extractAutoTitle(contentIn.value, titleInput, 'New Entry');
                        triggerAutoSave();
                    }
                });
            });

            setupDictateButton(rtToolbar);
        }
    };

    // Speech-to-text for the notebook, e.g. for a student whose IEP allows
    // speaking notes instead of typing them -- same Web Speech API
    // (SpeechRecognition) approach as js/read-aloud.js's text-to-speech,
    // reversed direction, and inserted through the same execCommand path
    // the rt-btn handlers above already use so it shares undo history and
    // autosave with normal typing.
    function setupDictateButton(rtToolbar) {
        const btn = rtToolbar.querySelector('#cs-dictate-btn');
        const label = rtToolbar.querySelector('#cs-dictate-btn-label');
        if (!btn) return;

        const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognitionImpl) {
            btn.disabled = true;
            btn.title = "Speech-to-text isn't supported in this browser -- try Chrome.";
            return;
        }

        let recognition = null;
        let listening = false;
        let userStopped = false;

        function ensureCursorInBody(win, doc) {
            const sel = win.getSelection();
            if (sel.rangeCount > 0 && doc.body.contains(sel.getRangeAt(0).startContainer)) return;
            const range = doc.createRange();
            range.selectNodeContents(doc.body);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
        }

        function insertTranscript(text) {
            if (!previewFrame || !previewFrame.contentWindow || !text) return;
            const doc = previewFrame.contentWindow.document;
            previewFrame.contentWindow.focus();
            ensureCursorInBody(previewFrame.contentWindow, doc);
            try { doc.execCommand('insertText', false, text); }
            catch (err) { console.error('Dictation insert error:', err); }
            if (contentIn) {
                contentIn.value = doc.body.innerHTML;
                extractAutoTitle(contentIn.value, titleInput, 'New Entry');
                triggerAutoSave();
            }
        }

        function setListeningUI(isListening) {
            listening = isListening;
            btn.classList.toggle('cs-dictating', isListening);
            label.textContent = isListening ? 'Listening…' : 'Dictate';
            btn.querySelector('i').className = isListening ? 'fas fa-stop' : 'fas fa-microphone';
        }

        function startRecognition() {
            recognition = new SpeechRecognitionImpl();
            recognition.continuous = true;
            recognition.interimResults = false;
            recognition.lang = 'en-US';

            recognition.onresult = (ev) => {
                for (let i = ev.resultIndex; i < ev.results.length; i++) {
                    if (ev.results[i].isFinal) {
                        const transcript = ev.results[i][0].transcript.trim();
                        if (transcript) insertTranscript(transcript + ' ');
                    }
                }
            };
            recognition.onerror = (ev) => {
                console.error('Dictation error:', ev.error);
                if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
                    userStopped = true;
                    setListeningUI(false);
                    alert('Microphone access was blocked. Allow microphone access for this site to use Dictate.');
                }
            };
            recognition.onend = () => {
                // The browser also ends a session on its own after a pause
                // even with continuous:true -- restart seamlessly unless the
                // student actually clicked Stop, so a pause mid-thought
                // doesn't require re-clicking the button.
                if (!userStopped) { try { recognition.start(); } catch (err) { /* already starting */ } }
                else setListeningUI(false);
            };

            userStopped = false;
            setListeningUI(true);
            recognition.start();
        }

        function stopRecognition() {
            userStopped = true;
            if (recognition) recognition.stop();
            setListeningUI(false);
        }

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            if (listening) stopRecognition(); else startRecognition();
        });
    }

    const setupTemplatesAndHTML = () => {
        const btnWorksheetCS = document.getElementById('tpl-worksheet');
        if (btnWorksheetCS) {
            btnWorksheetCS.onclick = () => {
                const chNum = activeTab.type === 'CHAPTER' ? activeTab.data.ch : 'Misc';
                const sheet = worksheetsLibrary[chNum];
                const renderedSheet = sheet && window.renderWorksheetHTML && window.renderWorksheetHTML(sheet);
                if (contentIn) contentIn.value = renderedSheet || `<div class="worksheet"><h3>Chapter ${chNum} Worksheet</h3><p>Worksheet content coming soon.</p></div>`;
                if (titleInput) titleInput.value = (sheet && sheet.title) || `Chapter ${chNum} Worksheet`;
                if (catInput) catInput.value = "Worksheet";
                updatePreview();
                triggerAutoSave();
            };
        }

        const btnDoNowCS = document.getElementById('tpl-donow');
        if (btnDoNowCS) {
            btnDoNowCS.onclick = () => {
                if(contentIn) contentIn.value += `<div class="donow"><h4>Daily Prompt</h4><p><strong>Question:</strong> [Paste Question Here]</p><hr><p><strong>My Response:</strong> </p></div>`;
                if (titleInput && (!titleInput.value || titleInput.value === 'New Entry Title' || titleInput.value === 'New Entry')) titleInput.value = "Do Now Response";
                if (catInput) catInput.value = "Do Now";
                updatePreview();
                triggerAutoSave();
            };
        }

        const btnHtmlCS = document.getElementById('tpl-html');
        if (btnHtmlCS) {
            btnHtmlCS.onclick = () => {
                if(contentIn) contentIn.value = `<h3>Topic: </h3><ul><li>Point 1</li><li>Point 2</li></ul>`;
                if (titleInput && (!titleInput.value || titleInput.value === 'New Entry Title' || titleInput.value === 'New Entry')) titleInput.value = "Topic Notes";
                if (catInput) catInput.value = "Notes";
                updatePreview();
                triggerAutoSave();
            };
        }

const btnHtmlTemplate = document.getElementById('tpl-html');
        if (btnHtmlTemplate && btnHtmlTemplate.parentNode && !document.getElementById('btn-toggle-code')) {
            const toggleBtn = document.createElement('button');
            toggleBtn.id = 'btn-toggle-code';
            toggleBtn.type = 'button';
            toggleBtn.className = 'btn btn-outline-dark fw-bold ms-auto';
            toggleBtn.innerHTML = '<i class="fas fa-code"></i> HTML';
            btnHtmlTemplate.parentNode.appendChild(toggleBtn);

            toggleBtn.onclick = () => {
                const rtToolbar = document.getElementById('rich-text-toolbar');
                if (contentIn.classList.contains('d-none')) {
                    contentIn.classList.remove('d-none', 'form-control');
                    contentIn.classList.add('notebook-textarea', 'mb-3', 'w-100', 'd-block');
                    toggleBtn.classList.replace('btn-outline-dark', 'btn-dark');
                    if (rtToolbar) rtToolbar.classList.add('d-none');
                    if (previewFrame) {
                        previewFrame.style.height = '300px';
                        previewFrame.style.marginBottom = '15px';
                    }
                } else {
                    contentIn.classList.add('d-none', 'form-control');
                    contentIn.classList.remove('notebook-textarea', 'mb-3', 'w-100', 'd-block');
                    toggleBtn.classList.replace('btn-dark', 'btn-outline-dark');
                    if (rtToolbar) rtToolbar.classList.remove('d-none');
                    if (previewFrame) {
                        previewFrame.style.height = '500px';
                        previewFrame.style.marginBottom = '0';
                    }
                }
            };
        }
    };

// ========================================================
    // LOAD SAVED NOTES FUNCTIONALITY
    // ========================================================
const escapeHtmlSimple = function(str) {
        if (typeof str !== 'string') return str;
        return str.replace(/&/g, "&amp;").replace(/</g, "<").replace(/>/g, ">").replace(/"/g, "\\x22").replace(/'/g, "&#039;");
    };

    const btnLoadNotes = document.getElementById('btn-load-notes');
    if (btnLoadNotes && !document.getElementById('loadNotesModal')) {
        btnLoadNotes.onclick = async () => {
            // Create modal if it doesn't exist
            if (!document.getElementById('loadNotesModal')) {
                const modalHtml = `
                    <div class="modal fade" id="loadNotesModal" tabindex="-1" aria-hidden="true">
                        <div class="modal-dialog modal-dialog-centered modal-lg">
                            <div class="modal-content">
                                <div class="modal-header bg-primary text-white">
                                    <h5 class="modal-title fw-bold"><i class="fas fa-folder-open me-2"></i> Load Saved Notes</h5>
                                    <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal" aria-label="Close"></button>
                                </div>
                                <div class="modal-body" style="max-height: 60vh; overflow-y: auto;">
                                    <div id="notes-list-container" class="text-center p-4">
                                        <div class="spinner-border text-primary"></div>
                                        <p class="mt-2 text-muted">Loading your saved notes...</p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>`;
                document.body.insertAdjacentHTML('beforeend', modalHtml);
            }

            // Show modal
            const modalEl = document.getElementById('loadNotesModal');
            let modal = null;
            if (typeof bootstrap !== 'undefined') {
                modal = new bootstrap.Modal(modalEl);
                modal.show();
            }

// Fetch all notes for this student
                const listContainer = document.getElementById('notes-list-container');
                try {
                    const res = await fetch(`/api/student/cs-notebook?student_id=${encodeURIComponent(student.student_id)}`);
                    if (!res.ok) throw new Error('Failed to fetch');
                    const data = await res.json();
                    const allNotes = data.notes || [];

                    if (allNotes.length === 0) {
                        listContainer.innerHTML = `
                            <div class="text-center p-4">
                                <i class="fas fa-clipboard text-muted fs-1 mb-3"></i>
                                <p class="text-muted">No saved notes found. Start a new entry!</p>
                            </div>`;
                        return;
                    }

                    // Sort by timestamp descending (newest first)
                    allNotes.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
                    
                    // Filter to only keep ONE note per unique title (the most recent one)
                    const uniqueNotesMap = new Map();
                    allNotes.forEach(n => {
                        // Ignore a leading "CH10 "/"U4 " tag so a note saved before activity
                        // titles gained one still dedupes against one saved after.
                        const titleKey = (n.title || '').trim().toLowerCase().replace(/^(ch|u)\d+\s+/, '');
                        // Only add if we haven't seen this title yet (first one is most recent due to sort)
                        if (titleKey && !uniqueNotesMap.has(titleKey)) {
                            uniqueNotesMap.set(titleKey, n);
                        }
                    });
                    const uniqueNotes = Array.from(uniqueNotesMap.values());
                    
                    if (uniqueNotes.length === 0) {
                        listContainer.innerHTML = `
                            <div class="text-center p-4">
                                <i class="fas fa-clipboard text-muted fs-1 mb-3"></i>
                                <p class="text-muted">No saved notes found. Start a new entry!</p>
                            </div>`;
                        return;
                    }

                    const notesHtml = uniqueNotes.map(n => {
                    const date = n.timestamp ? new Date(n.timestamp).toLocaleDateString() : 'Unknown date';
                    const preview = n.content ? n.content.substring(0, 80).replace(/<[^>]*>/g, '') + '...' : 'No content';
                    return `
                        <div class="card mb-2 shadow-sm note-card" style="cursor: pointer; border-left: 4px solid var(--primary-color);" data-id="${n.id}" data-title="${escapeHtmlSimple(n.title || '')}" data-content="${escapeHtmlSimple(n.content || '')}">
                            <div class="card-body py-2">
                                <div class="d-flex justify-content-between align-items-start">
                                    <div>
                                        <h6 class="mb-1 fw-bold text-primary">${escapeHtmlSimple(n.title || 'Untitled')}</h6>
                                        <p class="mb-0 small text-muted">${escapeHtmlSimple(n.chapter || 'General')} | ${date}</p>
                                        <p class="mb-0 small text-muted mt-1" style="font-style: italic;">${escapeHtmlSimple(preview)}</p>
                                    </div>
                                    <span class="badge bg-light text-dark border">${escapeHtmlSimple(n.category || 'Note')}</span>
                                </div>
                            </div>
                        </div>`;
                }).join('');

                listContainer.innerHTML = `<div class="text-start">${notesHtml}</div>`;

                // Add click handlers to load notes
                listContainer.querySelectorAll('.note-card').forEach(card => {
                    card.onclick = () => {
                        const noteId = card.dataset.id;
                        const noteTitle = card.dataset.title;
                        const noteContent = card.dataset.content;
                        
                        // Load into the current note form
                        if (titleInput) titleInput.value = noteTitle;
                        if (contentIn) contentIn.value = noteContent;
                        if (catInput) catInput.value = card.querySelector('.badge')?.innerText || 'Notes';
                        
                        // Update the preview
                        updatePreview();
                        triggerAutoSave();
                        
                        // Close modal
                        if (modal) modal.hide();
                    };
                });
            } catch (e) {
                listContainer.innerHTML = `<div class="text-center p-4 text-danger">
                    <i class="fas fa-exclamation-triangle fs-1 mb-2"></i>
                    <p>Could not load notes. Please try again.</p>
                </div>`;
            }
        };
    }

    window.prepareNewNote = function() {
        activeNoteId = null;
        const noteForm = document.getElementById('note-form');
        if(noteForm) noteForm.reset();
        if(contentIn) contentIn.value = `<h2>New Entry Title</h2><p>Start writing your notes here...</p>`;
        if(titleInput) titleInput.value = `New Entry Title`;
        updatePreview();
    };

    window.addEventListener('prepareNewNote', () => window.prepareNewNote());

    const urlParams = new URLSearchParams(window.location.search);
    const isExamMode = urlParams.get('mode') === 'exam';
    const examUnitParam = parseInt(urlParams.get('unit') || '1', 10);

    if (isExamMode) {
        activeUnit = csCourseMap.find(u => u.unitNum === examUnitParam) || csCourseMap[0];
        activeTab = { type: 'EXAM' };

        const navContainer = document.querySelector('.course-nav-container');
        if (navContainer) navContainer.style.display = 'none';

        const leftPane = document.getElementById('left-pane-card');
        if (leftPane && leftPane.parentElement) leftPane.parentElement.style.display = 'none';

        const rightPane = viewJournal.closest('.col-lg-6');
        if (rightPane) {
            rightPane.classList.remove('col-lg-6');
            rightPane.classList.add('col-lg-12');
        }

        if (viewJournal) viewJournal.classList.remove('d-none');

        if (modeTitle) modeTitle.innerHTML = `<i class="fas fa-pencil-alt me-2"></i> Exam Scratchpad`;
        if (modeBadge) {
            modeBadge.className = "badge bg-secondary text-white font-monospace shadow-sm";
            modeBadge.innerText = "Notes Mode";
        }

        const headerRow = document.querySelector('h1.gochi');
        if (headerRow) headerRow.closest('.row').classList.add('d-none');

        addRichTextToolbar();
        setupTemplatesAndHTML();

        if (contentIn) {
            contentIn.addEventListener('input', () => {
                extractAutoTitle(contentIn.value, titleInput, 'New Entry Title');
                try {
                    if (previewFrame.contentWindow?.document?.body) {
                        previewFrame.contentWindow.document.body.innerHTML = contentIn.value;
                    } else updatePreview();
                } catch (e) { updatePreview(); }
                triggerAutoSave();
            });
        }

        if (titleInput) titleInput.addEventListener('input', triggerAutoSave);
        if (catInput) catInput.addEventListener('change', triggerAutoSave);

        window.addEventListener('message', (ev) => {
            if (ev.data && ev.data.type === 'updateHtml' && contentIn) {
                contentIn.value = ev.data.content;
                extractAutoTitle(ev.data.content, titleInput, 'New Entry Title');
                triggerAutoSave();
            }
        });

        const noteForm = document.getElementById('note-form');
        if (noteForm) {
            noteForm.onsubmit = async (e) => {
                e.preventDefault();
                if (autoSaveTimer) clearTimeout(autoSaveTimer);
                await saveJournalData(true);
            };
        }

        fetchNotes();
        return; 
    } else {
        addRichTextToolbar();
        setupTemplatesAndHTML();

        if (contentIn) {
            contentIn.addEventListener('input', () => {
                extractAutoTitle(contentIn.value, titleInput, 'New Entry Title');
                try {
                    if (previewFrame.contentWindow?.document?.body) {
                        previewFrame.contentWindow.document.body.innerHTML = contentIn.value;
                    } else updatePreview();
                } catch (e) { updatePreview(); }
                triggerAutoSave();
            });
        }

        if (titleInput) titleInput.addEventListener('input', triggerAutoSave);
        if (catInput) catInput.addEventListener('change', triggerAutoSave);

        window.addEventListener('message', (ev) => {
            if (ev.data && ev.data.type === 'updateHtml' && contentIn) {
                contentIn.value = ev.data.content;
                extractAutoTitle(ev.data.content, titleInput, 'New Entry Title');
                triggerAutoSave();
            }
        });

        const noteForm = document.getElementById('note-form');
        if (noteForm) {
            noteForm.onsubmit = async (e) => {
                e.preventDefault();
                if (autoSaveTimer) clearTimeout(autoSaveTimer);
                await saveJournalData(true);
            };
        }

        const csFileInput = document.getElementById('fileInput');
        if (csFileInput) {
            csFileInput.onchange = async function() {
                const files = this.files;
                if(files.length === 0) return;
                const dropZone = document.getElementById('dropZone');
                const originalHtml = dropZone ? dropZone.innerHTML : "";
                if(dropZone) dropZone.innerHTML = `<h5 class="fw-bold text-primary mb-2 mt-4">⏳ Processing...</h5>`;

                let successCount = 0;
                let existingFiles = [];
                try {
                    const listData = new FormData();
                    listData.append("action", "list");
                    listData.append("studentId", student.student_id);
                    const listRes = await fetch(HOSTGATOR_MANAGE_URL, { method: "POST", body: listData });
                    const listJson = await listRes.json();
                    if (listJson.success) {
                        const prefix = `uploads/${student.student_id}/`;
                        existingFiles = listJson.files.map(f => f.path.startsWith(prefix) ? f.path.substring(prefix.length) : f.path);
                    }
                } catch (err) { console.warn("Could not fetch existing files.", err); }

                let skipAll = false;
                let overwriteAll = false;

                for (let i = 0; i < files.length; i++) {
                    if (files[i].name === '.DS_Store' || files[i].name.startsWith('._') || files[i].name === 'Thumbs.db') continue;

                    const chapterStr = activeTab.type === 'CHAPTER' ? `Ch${activeTab.data.ch}` : `Misc`;
                    let finalPath = `submissions/${chapterStr}_${files[i].name}`;

                    if (existingFiles.includes(finalPath)) {
                        if (skipAll) continue;
                        if (!overwriteAll) {
                            const choice = await askForOverwrite(finalPath);
                            if (choice === 'skipAll') { skipAll = true; continue; }
                            else if (choice === 'skip') { continue; }
                            else if (choice === 'overwriteAll') { overwriteAll = true; }
                            else if (choice === 'copy') {
                                const pathParts = finalPath.split('/');
                                const fName = pathParts.pop();
                                const fPath = pathParts.length > 0 ? pathParts.join('/') + '/' : '';

                                const nameParts = fName.split('.');
                                const ext = nameParts.length > 1 ? '.' + nameParts.pop() : '';
                                const base = nameParts.join('.');

                                let copyCount = 1;
                                let newPath = `${fPath}${base} (Copy)${ext}`;
                                while (existingFiles.includes(newPath)) {
                                    copyCount++;
                                    newPath = `${fPath}${base} (Copy ${copyCount})${ext}`;
                                }
                                finalPath = newPath;
                            }
                        }
                    }

                    const formData = new FormData();
                    formData.append("studentId", student.student_id);
                    formData.append("assignment", chapterStr);
                    formData.append("file", files[i]);
                    formData.append("path", finalPath);

                    try {
                        const resp = await fetch(HOSTGATOR_UPLOAD_URL, { method: "POST", body: formData });
                        const res = await resp.json();
                        if (res.success) {
                            successCount++;
                            existingFiles.push(finalPath);
                        }
                    } catch(e) { console.error("Upload error", e); }
                }

                if(dropZone) {
                    if (successCount > 0) {
                        dropZone.innerHTML = `<h5 class="fw-bold text-success mb-2 mt-4">✅ Upload Complete!</h5>`;
                        await syncToGradebook('Artifact Upload', 25, 25);
                    } else {
                        dropZone.innerHTML = `<h5 class="fw-bold text-danger mb-2 mt-4">❌ Upload Failed / Skipped</h5>`;
                    }
                    setTimeout(() => { dropZone.innerHTML = originalHtml; }, 3000);
                }
            };
        }

        document.body.addEventListener('click', async (e) => {
            const unitBtn = e.target.closest('.unit-tab-btn');
            const chapBtn = e.target.closest('.chapter-tab-btn');

            if (unitBtn) {
                const unitVal = unitBtn.dataset.unit;
                if (unitVal === 'FINAL_EXAM') {
                    // Always through the server's Final lock (final day, or the
                    // 80%-on-every-test early unlock), which shows either the
                    // lock or the Launch button.
                    activeTab = { type: 'FINAL_EXAM' };
                    await checkProgressAndGate(false);
                } else {
                    activeUnit = csCourseMap.find(u => u.unitNum === parseInt(unitVal, 10));
                    await checkProgressAndGate(true);
                }
            }

if (chapBtn) {
                const target = chapBtn.getAttribute('data-target');

                // Set the active tab based on which button was clicked
                if (target === 'PRE_SCALE') {
                    activeTab = { type: 'PRE_SCALE' };
                }
                else if (target === 'PRE_TEST') {
                    activeTab = { type: 'PRE_TEST' };
                }
                else if (target === 'EXAM') {
                    // Show the tab: its Launch button, the lock, or (once taken) the score.
                    // It used to open the test window right away, even for a finished test.
                    activeTab = { type: 'EXAM' };
                }
                else if (target === 'POST_SCALE') {
                    activeTab = { type: 'POST_SCALE' };
                }
                else if (target.startsWith('CH_')) {
                    const chNum = parseInt(target.split('_')[1]);
                    activeTab = { type: 'CHAPTER', data: activeUnit.chapters.find(c => c.ch === chNum) };
                }
                else if (target === 'PROJECT') {
                    activeTab = { type: 'PROJECT' };
                }

                // Call checkProgressAndGate to handle the UI - it has all the logic for rendering
                // Pass false to NOT auto-advance - we want to stay on the clicked tab
                await checkProgressAndGate(false);
            }
        });

        window.addEventListener('refreshUserProgress', async () => {
            await checkProgressAndGate(true);
        });

        // When a student comes back to this tab from a test tab, reload their
        // grades so the Unit Test / Final tab shows the new score right away.
        document.addEventListener('visibilitychange', async () => {
            if (document.visibilityState === 'visible' && activeTab && (activeTab.type === 'EXAM' || activeTab.type === 'FINAL_EXAM')) {
                await checkProgressAndGate(false);
            }
        });

window.addEventListener('message', async (event) => {
            if (event.data.type === 'diagnostic_complete' ||
                event.data.type === 'scale_complete' ||
                (event.data && event.data.score !== undefined && !event.data.type)) {
                // Refresh progress to update the UI state
                window.dispatchEvent(new CustomEvent('refreshUserProgress'));
                
// Sync Pre-Scale completion to gradebook - FIXED 10 POINTS
                if (event.data.type === 'scale_complete' || event.data.scaleType === 'pre') {
                    await syncPreScale(10);  // FIXED: Always pass 10 points (not level)
                    console.log("Pre-Scale synced: 10 pts fixed");
                }

                // quizLogic.js (the diagnostic itself) already syncs the
                // gradebook directly before it ever posts this message --
                // flat 10pt completion credit on "Unit{n}-Pre" PLUS the
                // student's real accuracy on "Unit{n}-Pre-Score" (e.g.
                // 12/25). This handler used to ALSO call its own
                // syncPreAssessment(15, 15) here -- a second, independent
                // write to the same "Unit{n}-Pre" key, hardcoded to 15
                // points with no real-score component at all. Racing
                // against quizLogic.js's write explains both the
                // inconsistent point totals seen live (10 vs 15 depending
                // on which write landed last) and, more importantly, why
                // most students' real diagnostic score never made it into
                // the gradebook: quizLogic.js's OWN sync only reliably
                // completes flat-credit-first, so anything that competes
                // for the same request cycle risks the second, real-score
                // write. Removed -- quizLogic.js's own sync is the complete,
                // correct one; this only needs to refresh the UI now.
                if (event.data.type === 'diagnostic_complete') {
                    // Tell the scale iframe (curriculum-frame) to refresh its grade bars
                    // so the pre-system-overlay unlocks without the user needing to reload
                    if (dom.curriculumFrame && dom.curriculumFrame.contentWindow) {
                        dom.curriculumFrame.contentWindow.postMessage({ type: 'refresh_scores' }, '*');
                    }
                }
            }
        });

// ==========================================
        // RESTORE LAST POSITION (Unit/Chapter)
        // ==========================================
        const savedPosition = getLastPosition();
        if (savedPosition) {
            // Find the saved unit
            const savedUnit = csCourseMap.find(u => u.unitNum === savedPosition.unit);
            if (savedUnit) {
                activeUnit = savedUnit;
                // Restore the tab type
                if (savedPosition.tabType === 'CHAPTER' && savedPosition.chapter !== null) {
                    const chapterData = activeUnit.chapters.find(c => c.ch === savedPosition.chapter);
                    if (chapterData) {
                        activeTab = { type: 'CHAPTER', data: chapterData };
                        console.log('[lastPosition] Restored to Chapter', savedPosition.chapter);
                    } else {
                        activeTab = { type: savedPosition.tabType || 'PRE_SCALE' };
                    }
                } else {
                    activeTab = { type: savedPosition.tabType || 'PRE_SCALE' };
                }
                console.log('[lastPosition] Restored:', savedPosition);
            }
        }
        
        // ==========================================
        // SAVE POSITION ON USER INTERACTION
        // ==========================================
        // Setup automatic position saving when user clicks unit/chapter buttons
        const originalClickHandler = document.body.onclick;
        document.body.addEventListener('click', function(e) {
            const unitBtn = e.target.closest('.unit-tab-btn');
            const chapBtn = e.target.closest('.chapter-tab-btn');
            
            if (unitBtn && activeUnit) {
                // Save position when unit changes
                saveLastPosition(activeUnit.unitNum, null, activeTab.type);
            }
            if (chapBtn && activeUnit) {
                const target = chapBtn.getAttribute('data-target');
                let chapNum = null;
                let tabType = activeTab.type;
                
                if (target && target.startsWith('CH_')) {
                    chapNum = parseInt(target.split('_')[1]);
                    tabType = 'CHAPTER';
                } else if (target === 'PRE_SCALE') {
                    tabType = 'PRE_SCALE';
                } else if (target === 'PRE_TEST') {
                    tabType = 'PRE_TEST';
                } else if (target === 'PROJECT') {
                    tabType = 'PROJECT';
                } else if (target === 'EXAM') {
                    tabType = 'EXAM';
                } else if (target === 'POST_SCALE') {
                    tabType = 'POST_SCALE';
                }
                
                saveLastPosition(activeUnit.unitNum, chapNum, tabType);
            }
        }, true);

// Deep-link support for the exam report's "Back to Class" button:
        // ?goto=unit&unit=N lands on unit N's default tab (used after a passing
        // score, advancing to the next unit), ?goto=chapter&unit=N&ch=M lands on
        // a specific chapter (used after a failing score, to restart that unit's
        // content), and ?goto=final lands on the CS Final Exam tab (used after
        // passing the last unit). Takes priority over both the saved-position
        // restore above and the normal auto-advance-by-progress logic, since the
        // exam report is telling us exactly where the student should land.
        const gotoParam = urlParams.get('goto');
        let skipAutoAdvance = false;
        if (gotoParam === 'final') {
            activeTab = { type: 'FINAL_EXAM' };
            skipAutoAdvance = true;
        } else if (gotoParam === 'unit') {
            const gotoUnit = parseInt(urlParams.get('unit') || '', 10);
            const found = csCourseMap.find(u => u.unitNum === gotoUnit);
            if (found) {
                activeUnit = found;
                activeTab = { type: 'PRE_SCALE' };
                skipAutoAdvance = true;
            }
        } else if (gotoParam === 'chapter') {
            const gotoUnit = parseInt(urlParams.get('unit') || '', 10);
            const gotoCh = parseInt(urlParams.get('ch') || '', 10);
            const found = csCourseMap.find(u => u.unitNum === gotoUnit);
            if (found) {
                activeUnit = found;
                const chapterData = found.chapters.find(c => c.ch === gotoCh);
                activeTab = chapterData ? { type: 'CHAPTER', data: chapterData } : { type: 'PRE_SCALE' };
                const sec = urlParams.get('sec');
                if (chapterData && sec && /^[\w-]+$/.test(sec)) pendingSection = sec;
                skipAutoAdvance = true;
            }
        }

// Initialize with default states, which renders the initial UI before DB replies
        renderTabs();
        checkProgressAndGate(!skipAutoAdvance);
        
        // ==========================================
        // RENDER SELF-ASSESSMENT PROGRESS CHART
        // ==========================================
        // Load saved self-assessments from localStorage and display as a progress chart
        if (typeof Chart !== 'undefined') {
            renderSelfAssessmentChart();
        }
    }
}

// Function to render the self-assessment progress chart
window.renderSelfAssessmentChart = function() {
    try {
        const historyKey = 'cs_self_assessment_history';
        const stored = JSON.parse(localStorage.getItem(historyKey) || '{}');
        if (Object.keys(stored).length === 0) return;
        
        // Build chart data from all saved units
        const labels = [];
        const preData = [];
        const postData = [];
        
        for (let u = 0; u <= 8; u++) {
            const key = 'unit' + u;
            if (stored[key]) {
                labels.push('Unit ' + u);
                if (stored[key].mode === 'pre') {
                    preData.push(stored[key].level || 0);
                    postData.push(0);
                } else if (stored[key].mode === 'post') {
                    preData.push(0);
                    postData.push(stored[key].level || 0);
                }
            } else {
                preData.push(0);
                postData.push(0);
            }
        }
        
        // Create or update chart container
        let chartContainer = document.getElementById('self-assessment-chart-container');
        if (!chartContainer) {
            // Find a good spot - try the status area or create one
            const statusArea = document.getElementById('unit-status-pill');
            if (statusArea) {
                chartContainer = document.createElement('div');
                chartContainer.id = 'self-assessment-chart-container';
                chartContainer.className = 'mt-3 p-2 bg-light rounded';
                chartContainer.innerHTML = '<h6 class="mb-2 fw-bold text-primary">Self-Assessment Progress</h6><canvas id="sa-progress-chart" height="150"></canvas>';
                statusArea.parentNode.insertBefore(chartContainer, statusArea.nextSibling);
            }
        }
        
        if (chartContainer) {
            const ctx = document.getElementById('sa-progress-chart');
            if (ctx) {
                new Chart(ctx, {
                    type: 'bar',
                    data: {
                        labels: labels,
                        datasets: [
                            { label: 'Pre-Scale', data: preData, backgroundColor: 'rgba(0, 0, 153, 0.7)', borderRadius: 4 },
                            { label: 'Post-Scale', data: postData, backgroundColor: 'rgba(88, 129, 88, 0.7)', borderRadius: 4 }
                        ]
                    },
                    options: {
                        responsive: true,
                        scales: { y: { beginAtZero: true, max: 4, ticks: { stepSize: 1 } } }
                    }
                });
            }
        }
    } catch(e) { console.warn("Chart render failed:", e); }
};
