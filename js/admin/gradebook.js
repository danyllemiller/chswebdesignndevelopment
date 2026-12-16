/**
 * CHS Web Design - Master Teacher Gradebook Controller (MariaDB Edition)
 * This script powers the administrative gradebook interface, handling real-time MariaDB data synchronization
 * for student rosters, assignments, and grades. It features a dynamically weighted grading engine based on course type,
 * period-specific due dates with smart auto-fill from student submissions, automatic calendar-aware exemptions for
 * timeclock entries, and inline editing for rapid grade entry, all while maintaining strict privacy and sorting controls.
 */

// Weighted grading config is shared with the student dashboard via js/modules/grade-weights.js —
// edit there, not here, so teacher and student views never diverge.
import { COURSE_WEIGHTS, getAssignmentCategory, periodToCourseKey } from '../modules/grade-weights.js?v=5';
import { dueFor } from '../modules/due-extension.js?v=1';
// Extra school days on assignments per student, from master-gradebook-data (set on every load)
let dueExt = { days: {}, off: new Set(), joined: {} };
// A student's own due date for one column: extra school days from an accommodation plan, and for a late enrollee,
// none at all for anything that came due before they joined its course (server/lib/lateEnrollment.js), so it's
// never missing or late for them
function studentDue(due, key, studentId) {
    const d = dueFor(due, key, dueExt.days[studentId], dueExt.off);
    const joined = (dueExt.joined[studentId] || {})[allAssignments[key]?.targetCourse];
    return joined && d && d < joined ? '' : d;
}

// Dynamically load Chart.js for the Analytics Graph
if (!document.getElementById('chartjs-lib')) {
    const script = document.createElement('script');
    script.id = 'chartjs-lib';
    script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
    document.head.appendChild(script);
}

// Matches data/cs-course-map.json -- which chapters' classwork
// (cs_chN_activity_name) belong to which unit's exam. Kept in sync with
// the identical copies in server/gradeCalc.js and js/student/dashboard.js.
const CS_UNIT_CHAPTERS = {
    1: [1, 2], 2: [3, 4], 3: [5, 6, 7, 8], 4: [9, 10],
    5: [11, 12, 13], 6: [14, 15, 16], 7: [17, 18, 19]
};
function unitForCsChapter(ch) {
    for (const unit in CS_UNIT_CHAPTERS) {
        if (CS_UNIT_CHAPTERS[unit].includes(ch)) return Number(unit);
    }
    return null;
}

// Period-group filtering (the "All WD1"/"All CS" dropdown options) needs to
// resolve a bare period code (A1, A3, B2...) to its course the same way
// periodToCourseKey() does for grade weighting, so the two can't disagree.
function periodGroupPrefix(period) {
    return periodToCourseKey(period) || String(period).split('-')[0];
}

let allStudents = [];
let allGrades = {};
let allAssignments = {};
let pendingProjects = new Set(); // `${studentId}::${examId}` for CS unit / WD chapter projects awaiting upload + peer review
// Every attempt at a unit/chapter test or final, from the server's
// exam_attempts log: { studentId: { examId: [[score, total, 'YYYY-MM-DD HH:MM'], ...] } }, oldest first.
let testAttempts = {};
let calendarConfig = null;
let privacyMode = false;
let showSummaryColumns = true;
// Off (the default): only this week's columns and earlier ones somebody turned in (isCurrentColumn).
// On: every assignment. Kept across a refresh like the rest of the view, not across visits.
let showAllColumns = false;
// Points or percent in the score cells (the "Show %" toolbar button). Display
// only: typing in a cell is always points, and Copy Scores still copies points
// for IC. Remembered on this computer.
let showPercent = (() => { try { return localStorage.getItem('gbScoreMode') === 'pct'; } catch (e) { return false; } })();

// What a score cell shows: a check for full credit, otherwise the points or,
// in percent mode, the score out of the column's possible points.
function formatScore(val, max) {
    if (Number(val) === Number(max)) return '<span class="check-mark">✔</span>';
    if (!showPercent || !Number(max)) return escapeHtml(String(val));
    return `${Math.round((Number(val) / Number(max)) * 100)}%`;
}
let currentSortMode = 'lastName';
let assignmentSortMode = 'dueDate'; // 'dueDate' | 'weight' | 'alpha'
let assignmentSortDir = 'desc';
let allStickers = {}; // student_id -> [{ id, sticker_name, awarded_at }]
let stickerModalStudentId = null;

const STICKER_DIR = '/images/Big-Motivational-Reward-Stickers-Bundle/';
const STICKERS = [
    'A+', 'APEELING WORK', 'APTLY DONE', 'AWESOME WORK', 'BEE YOUR BEST', 'BEEUTIFUL WORK',
    'BRILLIANT WORK', 'CHERRY GOOD', 'CHERRY SWEET WORK', 'DONUT GIVE UP', 'DREAM BIG',
    'EXCELLENT', 'FANTASTIC WORK', 'FINTASTIC WORK', 'GOOD JOB', 'GRAPE JOB',
    'GREAT JOB BRAVOCADO', 'GREAT WORK LETTUCE CELEBRATE', 'HOLIDAY CHEERS', 'HOLLY JOLLY GREAT WORK',
    'I AM SNOW PROUD OF YOU', 'KEEP IT UP', 'KEEP LEARNING', 'KEEP SHINING', 'KEEP UP THE GOOD WORK',
    'LOOKING ROCK', 'NICE WORK SPOTTED', 'NICE WORK', 'ONE IN A MELON', 'ORANGE YOU A SMARTIE',
    'OTTERLY AMAZING', 'PURRFECT JOB', 'SHINE BRIGHT', 'SHOOT FOR THE STARS', 'SIMPLY GOOD', 'STAR',
    'SUPER COOL WORK', 'SUPER COOL', 'SUPER', 'THIS WORK IS SODALIGHTFUL', 'THUMBS UP',
    'TOADALLY TERRIFIC', 'TOTALLY BANANAS', 'TRY AGAIN', 'WAY TO GO', 'WELL DONE (2)', 'WELL DONE (3)',
    'WELL DONE', 'WHALE DONE', 'YOU ARE A GIFT', 'YOU ARE A SHINING STAR', 'YOU ARE A STAR',
    'YOU ARE LLAMAZING', 'YOU ARE OUT OF THIS WORLD', 'YOU ARE PURRFECT', 'YOU DID IT (2)', 'YOU DID IT',
    'YOU ROCK', 'YOU SNAILED IT', "YOU'RE LIKE A HUG IN A MUG", "YOU'RE ONE SMART COOKIE",
    "YOU'RE THE BERRY BEST", "YOU'VE GOT MAGIC IN YOU", 'YOUR WORK SHINES'
];
function stickerImgUrl(name) { return STICKER_DIR + encodeURIComponent(name + '.png'); }
window.earliestSubmissions = {}; 

// ---- Test history: first date taken, each retake, the last date ----
const isTestColumn = key => /Exam/i.test(key);
function attemptsFor(studentId, key) {
    const byExam = testAttempts[studentId];
    if (!byExam) return [];
    const k = Object.keys(byExam).find(x => cleanKey(x) === cleanKey(key));
    return k ? byExam[k] : [];
}
// 'YYYY-MM-DD HH:MM' -> '10/14/26' (or '10/14/26 9:42 AM' with the time)
function fmtTaken(t, withTime) {
    if (!t) return '';
    const [d, tm] = String(t).split(' ');
    const [y, m, dd] = d.split('-');
    let out = `${Number(m)}/${Number(dd)}/${y.slice(2)}`;
    if (withTime && tm) {
        let [h, mi] = tm.split(':').map(Number);
        const ap = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        out += ` ${h}:${String(mi).padStart(2, '0')} ${ap}`;
    }
    return out;
}
const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
const attemptScore = a => (a[0] === null ? '?' : `${a[0]}/${a[1] ?? '?'}`) + (a[0] !== null && a[1] ? ` (${Math.round(a[0] / a[1] * 100)}%)` : '');

function escapeHtml(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// Cached from the most recent renderGradebook() call so the "Copy Scores"
// button (delegated click handler, outside that function's scope) can read
// the exact same row order and grade data currently on screen, instead of
// recomputing the sort/grouping logic a second time.
let lastOrderedStudents = [];
let lastGrades = {};
let lastSortedKeys = [];

const cleanKey = (str) => {
    if (!str) return "";
    return str.toString()
              .replace(/\s*[\[\(]\d+\s*pts?[\]\)]/i, '')
              .replace(/[^a-zA-Z0-9]/g, '')
              .toLowerCase()
              .trim();
};

// ========================================================
// Helper to sort students globally
// ========================================================
function sortStudentsArray(studentsArray) {
    return studentsArray.sort((a, b) => {
        const aLast = a.lastName || '';
        const bLast = b.lastName || '';
        const aFirst = a.firstName || '';
        const bFirst = b.firstName || '';
        const aPeriod = a.matchedPeriod || a.period || '';
        const bPeriod = b.matchedPeriod || b.period || '';

        if (currentSortMode === 'lastName') {
            return aLast.localeCompare(bLast);
        } else if (currentSortMode === 'firstName') {
            return aFirst.localeCompare(bFirst);
        } else if (currentSortMode === 'periodLast') {
            return aPeriod.localeCompare(bPeriod) || aLast.localeCompare(bLast);
        } else if (currentSortMode === 'periodFirst') {
            return aPeriod.localeCompare(bPeriod) || aFirst.localeCompare(bFirst);
        }
        return 0;
    });
}

// ========================================================
// 1. INJECT CUSTOM BOOTSTRAP MODALS & CONTROLS
// ========================================================
function injectControls() {
    if (document.getElementById('gbControlsInjected')) return;
    
const toggleHtml = `
    <div id="gbControlsInjected" class="ms-2 d-flex gap-2 align-items-center">
        <select id="sortStudentFilter" class="form-select form-select-sm border-primary text-primary fw-bold shadow-sm" style="width: auto;" title="Sort Students By">
            <option value="lastName">Sort: Last Name</option>
            <option value="firstName">Sort: First Name</option>
            <option value="periodLast">Sort: Period, Last Name</option>
            <option value="periodFirst">Sort: Period, First Name</option>
        </select>
        <select id="sortAssignmentFilter" class="form-select form-select-sm border-info text-info fw-bold shadow-sm" style="width: auto;" title="Sort Assignment Columns By">
            <option value="dueDate">Assignments: Due Date</option>
            <option value="weight">Assignments: Weight (Category)</option>
            <option value="alpha">Assignments: Alphabetical</option>
        </select>
        <button type="button" id="btnAssignmentSortDir" class="btn btn-sm btn-outline-info fw-bold shadow-sm" title="Reverse assignment sort direction">
            <i class="fas fa-arrow-up-a-z me-1"></i> Backward
        </button>
        <button type="button" id="btnSyncSheets" class="btn btn-sm btn-warning fw-bold shadow-sm" title="Pull Master Grades from Google Sheet">
            <i class="fas fa-cloud-download-alt me-1"></i> Sync Sheets
        </button>
        <button type="button" id="btnAddAssignment" class="btn btn-sm btn-success fw-bold shadow-sm" title="Manually Add Assignment">
            <i class="fas fa-plus me-1"></i> Assignment
        </button>
        <button type="button" id="btnClearAllAssignments" class="btn btn-sm btn-danger fw-bold shadow-sm" title="Clear all assignments and grades for fresh start">
            <i class="fas fa-trash-alt me-1"></i> Clear All
        </button>
        <button type="button" id="btnToggleSummaries" class="btn btn-sm btn-outline-primary active fw-bold shadow-sm" title="Toggle Summary Columns">
            <i class="fas fa-table-columns me-1"></i> Summaries
        </button>
        <button type="button" id="btnToggleAllColumns" class="btn btn-sm btn-outline-primary fw-bold shadow-sm" title="Off: only assignments due this week, plus earlier ones somebody has turned in. On: every assignment, including later chapters. Grades always count every assignment.">
            <i class="fas fa-eye me-1"></i> All Assignments
        </button>
        <button type="button" id="btnToggleScoreMode" class="btn btn-sm btn-outline-primary fw-bold shadow-sm" title="Show scores as points or as percents (display only: you still type points)">
            <i class="fas fa-percent me-1"></i> <span id="scoreModeLabel">Show %</span>
        </button>
    </div>`;
    
    const filterContainer = document.querySelector('.d-flex.flex-wrap.gap-3.align-items-center.no-print');
    if (filterContainer) {
        const printBtn = filterContainer.querySelector('button[onclick="window.print()"]');
        if(printBtn) printBtn.insertAdjacentHTML('beforebegin', toggleHtml);
        else filterContainer.insertAdjacentHTML('beforeend', toggleHtml);
    }

    const sortFilter = document.getElementById('sortStudentFilter');
    if (sortFilter) {
        sortFilter.addEventListener('change', (e) => {
            currentSortMode = e.target.value;
            const periodVal = document.getElementById('periodFilter') ? document.getElementById('periodFilter').value : 'All';
            updateStudentDropdown(getFilteredStudents(periodVal, 'All'));
            applyFiltersAndRender();
        });
    }

    const sortAssignmentFilter = document.getElementById('sortAssignmentFilter');
    if (sortAssignmentFilter) {
        sortAssignmentFilter.addEventListener('change', (e) => {
            assignmentSortMode = e.target.value;
            applyFiltersAndRender();
        });
    }

    const btnAssignmentSortDir = document.getElementById('btnAssignmentSortDir');
    if (btnAssignmentSortDir) {
        btnAssignmentSortDir.addEventListener('click', () => {
            assignmentSortDir = assignmentSortDir === 'asc' ? 'desc' : 'asc';
            paintSortDirButton();
            applyFiltersAndRender();
        });
    }

    const btnToggleSummaries = document.getElementById('btnToggleSummaries');
    if (btnToggleSummaries) {
        btnToggleSummaries.addEventListener('click', (e) => {
            showSummaryColumns = !showSummaryColumns;
            e.currentTarget.classList.toggle('active', showSummaryColumns);
            applyFiltersAndRender();
        });
    }

    document.getElementById('btnToggleAllColumns')?.addEventListener('click', () => {
        setAllColumnsButton(!showAllColumns);
        applyFiltersAndRender();
    });

    const btnToggleScoreMode = document.getElementById('btnToggleScoreMode');
    const paintScoreMode = () => {
        btnToggleScoreMode?.classList.toggle('active', showPercent);
        const label = document.getElementById('scoreModeLabel');
        if (label) label.textContent = showPercent ? 'Show Points' : 'Show %';
    };
    paintScoreMode();
    btnToggleScoreMode?.addEventListener('click', () => {
        showPercent = !showPercent;
        try { localStorage.setItem('gbScoreMode', showPercent ? 'pct' : 'pts'); } catch (e) { /* not remembered */ }
        paintScoreMode();
        // Redraw only the cells, not the whole table, so unsaved edits stay put.
        document.querySelectorAll('#gradebookBody .grade-cell').forEach(cell => {
            const v = cell.dataset.currentScore;
            if (cell.querySelector('input')) return; // mid-edit
            if (v === '' || v === 'EX' || v === undefined || isNaN(Number(v))) return;
            const extras = [...cell.querySelectorAll('.late-badge, .raw-score-marker, .retake-marker')];
            cell.innerHTML = formatScore(v, cell.dataset.currentMax);
            extras.forEach(x => cell.appendChild(x));
        });
        document.querySelectorAll('#gradebookBody .class-avg-val').forEach(td => {
            td.textContent = showPercent ? td.dataset.avgPct : td.dataset.avgPts;
        });
    });

const btnAddAssignment = document.getElementById('btnAddAssignment');
    if (btnAddAssignment) {
        btnAddAssignment.addEventListener('click', () => {
            document.getElementById('addColName').value = '';
            document.getElementById('addColPts').value = '100';
            document.getElementById('addColDueDate').value = '';
            document.getElementById('addColInstructions').value = '';
            document.querySelectorAll('.addcol-course-check').forEach(cb => cb.checked = (cb.id === 'addColCourseAll'));
            renderPeriodDateInputs('addColPeriodDates', {}, 'success');
            getModal('addColModal').show();
        });
    }

    // Clear All Assignments button handler
    const btnClearAllAssignments = document.getElementById('btnClearAllAssignments');
    if (btnClearAllAssignments) {
        btnClearAllAssignments.addEventListener('click', async () => {
            if (!confirm("⚠️ CLEAR ALL ASSIGNMENTS & GRADES?\n\nThis will delete ALL assignments and ALL student grades. This cannot be undone!\n\nUse this to start a fresh school year.")) return;
            if (!confirm("Are you absolutely sure? All gradebook data will be permanently deleted.")) return;
            
            const btn = btnClearAllAssignments;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i> Clearing...';
            btn.disabled = true;
            
            try {
                const res = await fetch('/api/admin/clear-all-assignments', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'}
                });
                
                if (res.ok) {
                    alert('✅ All assignments and grades have been cleared! You can now start fresh for the new school year.');
                    loadData(); // Reload the gradebook
                } else {
                    const j = await res.json().catch(()=>({}));
                    alert(j.error || 'Failed to clear assignments.');
                }
            } catch (err) {
                console.error(err);
                alert('An error occurred while clearing assignments.');
            } finally {
                btn.innerHTML = '<i class="fas fa-trash-alt me-1"></i> Clear All';
                btn.disabled = false;
            }
        });
    }

    // ==========================================
    // SYNC LOGIC: STRICT OVERWRITE (Highest Score Wins)
    // ==========================================
    const btnSyncSheets = document.getElementById('btnSyncSheets');
    if (btnSyncSheets) {
        btnSyncSheets.addEventListener('click', async (e) => {
            if(!confirm("Sync Google Sheet grades? This will overwrite existing grades ONLY if the Sheet score is HIGHER.")) return;
            
            const btn = e.currentTarget;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i> Syncing...';
            btn.disabled = true;
            
            try {
                const scriptUrl = "https://script.google.com/macros/s/AKfycbyoX6MTNxThGNVQtIn4e_OgJoYUGUdPPKY9lbXf63h3H9fwGOxUeToxptyORS7LgWVNeg/exec";
                const response = await fetch(scriptUrl);
                const json = await response.json();
                
                if (json.result === "success" && json.data) {
                    let payload = [];
                    const gradebookAssignmentKeys = Object.keys(allAssignments);

                    Object.keys(json.data).forEach(studentId => {
                        const incomingGrades = json.data[studentId];
                        const currentGrades = allGrades[studentId] || {};
                        let updatesForStudent = {};
                        let hasUpdates = false;

                        Object.keys(incomingGrades).forEach(incomingKey => {
                            const incomingData = incomingGrades[incomingKey];
                            const incomingScore = incomingData.score === "EX" ? "EX" : (Number(incomingData.score) || 0);

                            const match = gradebookAssignmentKeys.find(gbKey => cleanKey(gbKey) === cleanKey(incomingKey)) || incomingKey;
                            
                            const currentEntry = currentGrades[match];
                            let currentScore = "";
                            if (currentEntry) {
                                const raw = typeof currentEntry === 'object' ? currentEntry.score : currentEntry;
                                currentScore = raw === "EX" ? "EX" : (Number(raw) || 0);
                            }

                            let shouldUpdate = false;
                            
                            if (currentScore === "" || currentScore === undefined || currentScore === null) {
                                shouldUpdate = true; 
                            } else if (incomingScore === "EX" && currentScore !== "EX") {
                                shouldUpdate = true;
                            } else if (typeof incomingScore === 'number' && typeof currentScore === 'number') {
                                if (incomingScore > currentScore) {
                                    shouldUpdate = true; 
                                }
                            }

                            if (shouldUpdate) {
                                updatesForStudent[match] = {
                                    score: incomingScore,
                                    max: incomingData.max || 100
                                };
                                hasUpdates = true;
                            }
                        });
                        
                        if (hasUpdates) {
                            payload.push({ studentId, updates: updatesForStudent });
                        }
                    });
                    
                    if (payload.length > 0) {
                        await fetch('/api/admin/batch-update-grades', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ batch: payload })
                        });
                        alert(`Sync complete! Updated grades for ${payload.length} students based on highest scores.`);
                        loadData(); 
                    } else alert("Sync complete! All current gradebook scores were higher than or equal to the spreadsheet.");
                } else alert("Failed to read data from Google Sheet.");
            } catch (err) {
                console.error("Sync Error:", err);
                alert("An error occurred during sync.");
            } finally {
                btn.innerHTML = '<i class="fas fa-cloud-download-alt me-1"></i> Sync Sheets';
                btn.disabled = false;
            }
        });
    }
}

function renderPeriodDateInputs(containerId, existingPeriodDates = {}, colorClass = 'primary') {
    const container = document.getElementById(containerId);
    if (!container) return;
    
    const periods = [...new Set(allStudents.map(s => s.period))]
                    .filter(p => p && p !== 'Unassigned' && p !== 'Teacher')
                    .sort();
    
    if (periods.length === 0) {
        container.innerHTML = '';
        return;
    }

    let html = `
        <div class="col-12 mt-2 border-top pt-3">
            <label class="form-label small fw-bold text-muted mb-2"><i class="fas fa-calendar-day me-1"></i> Period-Specific Due Dates (Overrides Global)</label>
        </div>
    `;
    
    periods.forEach(p => {
        const val = existingPeriodDates[p] || '';
        html += `
        <div class="col-6 col-md-4 mb-3">
            <label class="form-label text-${colorClass} mb-1" style="font-size: 0.7rem; font-weight: 800;">${p}</label>
            <input type="date" class="form-control form-control-sm border-${colorClass} fw-bold period-due-date-input" data-period="${p}" value="${val}">
        </div>
        `;
    });
    
    container.innerHTML = html;
}

function injectModals() {
    if (document.getElementById('gbModalsInjected')) return;
    const modalHtml = `
    <div id="gbModalsInjected"></div>
    
    <div class="modal fade" id="addColModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content shadow border-success">
          <div class="modal-header bg-success text-white py-2">
            <h6 class="modal-title fw-bold"><i class="fas fa-plus me-2"></i>Create New Assignment</h6>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body bg-light">
            <div class="mb-3">
              <label class="form-label small fw-bold text-muted">Assignment Name</label>
              <input type="text" id="addColName" class="form-control border-success fw-bold" placeholder="e.g. Ch5-Summative Exam">
            </div>
            <div class="mb-3">
              <label class="form-label small fw-bold text-muted">Instructions / Description (Optional)</label>
              <textarea id="addColInstructions" class="form-control border-success" rows="2" placeholder="Instructions for students..."></textarea>
            </div>
            <div class="row mb-3">
                <div class="col-12">
                  <label class="form-label small fw-bold text-muted">Target Course Visibility</label>
                  <div class="form-check">
                    <input class="form-check-input addcol-course-check" type="checkbox" value="All" id="addColCourseAll" checked>
                    <label class="form-check-label small fw-bold" for="addColCourseAll">All Courses &amp; Periods</label>
                  </div>
                  <div class="border-top pt-2 mt-2">
                    <p class="small text-muted mb-1">Or pick one or more specific courses (e.g. Web 2 AND AS for the same assignment):</p>
                    <div class="form-check">
                      <input class="form-check-input addcol-course-check" type="checkbox" value="WD1" id="addColCourseWD1">
                      <label class="form-check-label small" for="addColCourseWD1">Web Design 1 (WD1)</label>
                    </div>
                    <div class="form-check">
                      <input class="form-check-input addcol-course-check" type="checkbox" value="WD2" id="addColCourseWD2">
                      <label class="form-check-label small" for="addColCourseWD2">Advanced Web Design (WD2)</label>
                    </div>
                    <div class="form-check">
                      <input class="form-check-input addcol-course-check" type="checkbox" value="AS" id="addColCourseAS">
                      <label class="form-check-label small" for="addColCourseAS">Advanced Studies (AS)</label>
                    </div>
                    <div class="form-check">
                      <input class="form-check-input addcol-course-check" type="checkbox" value="CS" id="addColCourseCS">
                      <label class="form-check-label small" for="addColCourseCS">Computer Science (CS)</label>
                    </div>
                  </div>
                </div>
            </div>
            <div class="row mb-1">
                <div class="col-6">
                  <label class="form-label small fw-bold text-muted">Max Points</label>
                  <input type="number" id="addColPts" class="form-control border-success fw-bold" value="100">
                </div>
                <div class="col-6">
                  <label class="form-label small fw-bold text-muted">Global Due Date</label>
                  <input type="date" id="addColDueDate" class="form-control border-success fw-bold">
                </div>
            </div>
            <div class="row" id="addColPeriodDates"></div>
          </div>
          <div class="modal-footer py-2">
            <button type="button" class="btn btn-outline-secondary btn-sm fw-bold" data-bs-dismiss="modal">Cancel</button>
            <button type="button" id="btnSaveAddCol" class="btn btn-success btn-sm fw-bold px-4">Create</button>
          </div>
        </div>
      </div>
    </div>

    <div class="modal fade" id="analyticsModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered modal-lg">
        <div class="modal-content shadow border-info">
          <div class="modal-header bg-info text-white py-2">
            <h6 class="modal-title fw-bold" id="analyticsModalTitle"><i class="fas fa-chart-bar me-2"></i>Assignment Analytics</h6>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="row text-center g-3 mb-3">
                <div class="col-4"><div class="p-3 bg-light rounded border"><h3 id="statMean" class="text-primary mb-1">-</h3><small class="fw-bold text-muted text-uppercase">Mean</small></div></div>
                <div class="col-4"><div class="p-3 bg-light rounded border"><h3 id="statMedian" class="text-primary mb-1">-</h3><small class="fw-bold text-muted text-uppercase">Median</small></div></div>
                <div class="col-4"><div class="p-3 bg-light rounded border"><h3 id="statPass" class="text-success mb-1">-</h3><small class="fw-bold text-muted text-uppercase">Mastery</small></div></div>
            </div>
            <div class="border rounded p-3 bg-light mb-3">
                <h6 class="text-center fw-bold text-muted mb-1 text-uppercase" style="letter-spacing: 1px; font-size: 0.8rem;">Mastery by Period</h6>
                <div style="height: 250px; position: relative;"><canvas id="periodAnalyticsChart"></canvas></div>
            </div>
            <p id="masteryDescription" class="text-center text-secondary small fst-italic mb-0"></p>
          </div>
        </div>
      </div>
    </div>

    <div class="modal fade" id="editColModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content shadow border-primary">
          <div class="modal-header bg-primary text-white py-2">
            <h6 class="modal-title fw-bold"><i class="fas fa-edit me-2"></i>Edit Assignment Column</h6>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body bg-light">
            <input type="hidden" id="editColOldName">
            <div class="mb-3">
              <label class="form-label small fw-bold text-muted">Assignment Name</label>
              <input type="text" id="editColNewName" class="form-control border-primary fw-bold">
            </div>
            <div class="mb-3">
              <label class="form-label small fw-bold text-muted">Instructions / Description (Optional)</label>
              <textarea id="editColInstructions" class="form-control border-primary" rows="2" placeholder="Instructions for students..."></textarea>
            </div>
            <div class="row mb-3">
                <div class="col-12">
                  <label class="form-label small fw-bold text-muted">Target Course Visibility</label>
                  <div class="form-check">
                    <input class="form-check-input editcol-course-check" type="checkbox" value="All" id="editColCourseAll">
                    <label class="form-check-label small fw-bold" for="editColCourseAll">All Courses &amp; Periods</label>
                  </div>
                  <div class="border-top pt-2 mt-2">
                    <p class="small text-muted mb-1">Check additional courses to also assign this to them (a new linked column is added per course you check beyond the current one):</p>
                    <div class="form-check">
                      <input class="form-check-input editcol-course-check" type="checkbox" value="WD1" id="editColCourseWD1">
                      <label class="form-check-label small" for="editColCourseWD1">Web Design 1 (WD1)</label>
                    </div>
                    <div class="form-check">
                      <input class="form-check-input editcol-course-check" type="checkbox" value="WD2" id="editColCourseWD2">
                      <label class="form-check-label small" for="editColCourseWD2">Advanced Web Design (WD2)</label>
                    </div>
                    <div class="form-check">
                      <input class="form-check-input editcol-course-check" type="checkbox" value="AS" id="editColCourseAS">
                      <label class="form-check-label small" for="editColCourseAS">Advanced Studies (AS)</label>
                    </div>
                    <div class="form-check">
                      <input class="form-check-input editcol-course-check" type="checkbox" value="CS" id="editColCourseCS">
                      <label class="form-check-label small" for="editColCourseCS">Computer Science (CS)</label>
                    </div>
                  </div>
                </div>
            </div>
            <div class="row mb-1">
                <div class="col-6">
                  <label class="form-label small fw-bold text-muted">Max Points</label>
                  <input type="number" id="editColNewPts" class="form-control border-primary fw-bold">
                </div>
                <div class="col-6">
                  <label class="form-label small fw-bold text-muted">Global Due Date</label>
                  <input type="date" id="editColDueDate" class="form-control border-primary fw-bold">
                </div>
            </div>
            <div class="row" id="editColPeriodDates"></div>
          </div>
          <div class="modal-footer py-2">
            <button type="button" class="btn btn-outline-secondary btn-sm fw-bold" data-bs-toggle="modal" data-bs-target="#editColModal">Cancel</button>
            <button type="button" id="btnSaveColEdit" class="btn btn-primary btn-sm fw-bold px-4">Save Changes</button>
          </div>
        </div>
      </div>
    </div>

    <div class="modal fade" id="deleteColModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content shadow border-danger">
          <div class="modal-header bg-danger text-white py-2">
            <h6 class="modal-title fw-bold"><i class="fas fa-exclamation-triangle me-2"></i>Delete Assignment</h6>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body bg-light text-center">
            <p class="mb-2 fw-bold text-dark">Are you absolutely sure?</p>
            <p class="small text-muted mb-3">This will permanently delete <br><span id="deleteColName" class="text-danger fw-bold border-bottom border-danger"></span><br> and ALL recorded scores.</p>
            <input type="hidden" id="deleteColTarget">
          </div>
          <div class="modal-footer py-2 justify-content-center">
            <button type="button" class="btn btn-outline-secondary btn-sm fw-bold" data-bs-dismiss="modal">Cancel</button>
            <button type="button" id="btnConfirmDeleteCol" class="btn btn-danger btn-sm fw-bold px-4">Delete</button>
          </div>
        </div>
      </div>
    </div>

    <div class="modal fade" id="stickerModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered modal-lg">
        <div class="modal-content shadow border-warning">
          <div class="modal-header bg-warning py-2">
            <h6 class="modal-title fw-bold"><i class="fas fa-star me-2"></i>Award a Sticker — <span id="stickerModalStudentName"></span></h6>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body bg-light">
            <div id="stickerGrid" class="d-flex flex-wrap gap-2 mb-3" style="max-height:340px; overflow-y:auto;"></div>
            <hr>
            <p class="small fw-bold text-muted mb-1">Already awarded</p>
            <div id="stickerAwardedList" class="d-flex flex-wrap gap-2"></div>
          </div>
          <div class="modal-footer py-2">
            <button type="button" class="btn btn-outline-secondary btn-sm fw-bold" data-bs-dismiss="modal">Close</button>
          </div>
        </div>
      </div>
    </div>

    <div class="modal fade" id="changePeriodModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content shadow border-primary">
          <div class="modal-header bg-primary text-white py-2">
            <h6 class="modal-title fw-bold"><i class="fas fa-right-left me-2"></i>Change Period — <span id="changePeriodStudentName"></span></h6>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body bg-light">
            <label class="form-label small fw-bold text-muted">New Period</label>
            <select id="changePeriodSelect" class="form-select fw-bold border-primary"></select>
            <input type="hidden" id="changePeriodStudentId">
          </div>
          <div class="modal-footer py-2">
            <button type="button" class="btn btn-outline-secondary btn-sm fw-bold" data-bs-dismiss="modal">Cancel</button>
            <button type="button" id="btnSaveChangePeriod" class="btn btn-primary btn-sm fw-bold px-4">Save</button>
          </div>
        </div>
      </div>
    </div>

    <div class="modal fade" id="dropStudentModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content shadow border-danger">
          <div class="modal-header bg-danger text-white py-2">
            <h6 class="modal-title fw-bold"><i class="fas fa-user-minus me-2"></i>Mark as Dropped</h6>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body bg-light text-center">
            <p class="mb-2 fw-bold text-dark">Mark <span id="dropStudentName" class="text-danger"></span> as dropped?</p>
            <p class="small text-muted mb-0">They'll be archived and removed from active rosters and gradebook views, but their grade history is kept. You can restore them later from the roster's year filter.</p>
            <input type="hidden" id="dropStudentId">
          </div>
          <div class="modal-footer py-2 justify-content-center">
            <button type="button" class="btn btn-outline-secondary btn-sm fw-bold" data-bs-dismiss="modal">Cancel</button>
            <button type="button" id="btnConfirmDropStudent" class="btn btn-danger btn-sm fw-bold px-4">Mark as Dropped</button>
          </div>
        </div>
      </div>
    </div>

    <div id="studentContextMenu" class="shadow border rounded bg-white py-1" style="display:none; position:fixed; z-index:3000; min-width:190px;">
        <button type="button" class="dropdown-item ctx-change-period"><i class="fas fa-right-left me-2 text-primary"></i>Change Period</button>
        <button type="button" class="dropdown-item ctx-drop-student text-danger"><i class="fas fa-user-minus me-2"></i>Mark as Dropped</button>
    </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    // "All Courses" and picking specific courses are mutually exclusive --
    // checking one clears the other, so saveAddCol never has to guess which
    // the teacher actually meant.
    document.querySelectorAll('.addcol-course-check').forEach(cb => {
        cb.addEventListener('change', () => {
            if (cb.id === 'addColCourseAll') {
                if (cb.checked) document.querySelectorAll('.addcol-course-check').forEach(other => { if (other !== cb) other.checked = false; });
            } else if (cb.checked) {
                document.getElementById('addColCourseAll').checked = false;
            }
        });
    });

    document.querySelectorAll('.editcol-course-check').forEach(cb => {
        cb.addEventListener('change', () => {
            if (cb.id === 'editColCourseAll') {
                if (cb.checked) document.querySelectorAll('.editcol-course-check').forEach(other => { if (other !== cb) other.checked = false; });
            } else if (cb.checked) {
                document.getElementById('editColCourseAll').checked = false;
            }
        });
    });

    document.getElementById('btnSaveAddCol').addEventListener('click', saveAddCol);
    document.getElementById('btnSaveColEdit').addEventListener('click', saveColEdit);
    document.getElementById('btnConfirmDeleteCol').addEventListener('click', confirmDeleteCol);
    document.getElementById('btnSaveChangePeriod').addEventListener('click', saveChangePeriod);
    document.getElementById('btnConfirmDropStudent').addEventListener('click', confirmDropStudent);

    injectControls();
    injectStudentContextMenu();
}

// ========================================================
// STUDENT RIGHT-CLICK CONTEXT MENU (Change Period / Mark as Dropped)
// ========================================================
function injectStudentContextMenu() {
    const menu = document.getElementById('studentContextMenu');

    document.addEventListener('contextmenu', (e) => {
        const cell = e.target.closest('.student-info-cell');
        if (!cell) return;
        e.preventDefault();
        menu.dataset.studentId = cell.dataset.studentId;
        menu.dataset.studentName = cell.dataset.studentName;
        menu.dataset.currentPeriod = cell.dataset.currentPeriod;

        // Keep the menu fully on-screen regardless of where along the row it was triggered.
        const menuWidth = 190, menuHeight = 90;
        const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
        const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
        menu.style.display = 'block';
    });

    document.addEventListener('click', (e) => {
        if (!menu.contains(e.target)) menu.style.display = 'none';
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') menu.style.display = 'none';
    });

    menu.querySelector('.ctx-change-period').addEventListener('click', () => {
        menu.style.display = 'none';
        openChangePeriodModal(menu.dataset.studentId, menu.dataset.studentName, menu.dataset.currentPeriod);
    });
    menu.querySelector('.ctx-drop-student').addEventListener('click', () => {
        menu.style.display = 'none';
        openDropStudentModal(menu.dataset.studentId, menu.dataset.studentName);
    });
}

function openChangePeriodModal(studentId, studentName, currentPeriod) {
    document.getElementById('changePeriodStudentName').textContent = studentName;
    document.getElementById('changePeriodStudentId').value = studentId;

    // Real, currently-in-use periods only — same source as the period filter dropdown.
    const allPeriods = allStudents.flatMap(s => [s.period, ...(s.additional_sections || []).map(a => a.section_id)]);
    const periods = [...new Set(allPeriods)].filter(p => p && p !== 'Teacher' && p !== 'Unassigned').sort();

    const select = document.getElementById('changePeriodSelect');
    select.innerHTML = periods.map(p => `<option value="${escapeHtml(p)}" ${p === currentPeriod ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('');
    getModal('changePeriodModal').show();
}

async function saveChangePeriod() {
    const studentId = document.getElementById('changePeriodStudentId').value;
    const newPeriod = document.getElementById('changePeriodSelect').value;
    const btn = document.getElementById('btnSaveChangePeriod');
    btn.disabled = true;
    try {
        const res = await fetch('/api/admin/save-student', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, section_id: newPeriod })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || 'Failed to change period');
        }
        getModal('changePeriodModal').hide();
        await loadData();
        applyFiltersAndRender();
    } catch (e) {
        alert('Could not change period: ' + e.message);
    } finally {
        btn.disabled = false;
    }
}

function openDropStudentModal(studentId, studentName) {
    document.getElementById('dropStudentName').textContent = studentName;
    document.getElementById('dropStudentId').value = studentId;
    getModal('dropStudentModal').show();
}

async function confirmDropStudent() {
    const studentId = document.getElementById('dropStudentId').value;
    const btn = document.getElementById('btnConfirmDropStudent');
    btn.disabled = true;
    try {
        const res = await fetch('/api/admin/archive-students', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_ids: [studentId] })
        });
        if (!res.ok) throw new Error('Failed to archive student');
        getModal('dropStudentModal').hide();
        await loadData();
        applyFiltersAndRender();
    } catch (e) {
        alert('Could not mark student as dropped: ' + e.message);
    } finally {
        btn.disabled = false;
    }
}

function openStickerModal(studentId) {
    stickerModalStudentId = studentId;
    const student = allStudents.find(s => s.studentId === studentId);
    document.getElementById('stickerModalStudentName').textContent = student ? `${student.firstName} ${student.lastName}` : studentId;

    const grid = document.getElementById('stickerGrid');
    grid.innerHTML = '';
    STICKERS.forEach(name => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-light border p-1';
        btn.title = name;
        btn.style.width = '64px';
        btn.style.height = '64px';
        const img = document.createElement('img');
        img.src = stickerImgUrl(name);
        img.alt = name;
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'contain';
        btn.appendChild(img);
        btn.addEventListener('click', () => awardSticker(studentId, name));
        grid.appendChild(btn);
    });

    renderAwardedStickers(studentId);
    getModal('stickerModal').show();
}

function renderAwardedStickers(studentId) {
    const wrap = document.getElementById('stickerAwardedList');
    wrap.innerHTML = '';
    const awarded = allStickers[studentId] || [];
    if (awarded.length === 0) {
        const p = document.createElement('p');
        p.className = 'text-muted small mb-0';
        p.textContent = 'None yet.';
        wrap.appendChild(p);
        return;
    }
    awarded.forEach(a => {
        const chip = document.createElement('span');
        chip.className = 'badge bg-white text-dark border d-flex align-items-center gap-1 p-2';
        const img = document.createElement('img');
        img.src = stickerImgUrl(a.sticker_name);
        img.alt = a.sticker_name;
        img.style.width = '24px';
        img.style.height = '24px';
        img.style.objectFit = 'contain';
        const label = document.createElement('span');
        label.textContent = a.sticker_name;
        const removeIcon = document.createElement('i');
        removeIcon.className = 'fas fa-xmark ms-1';
        removeIcon.style.cursor = 'pointer';
        removeIcon.addEventListener('click', () => removeSticker(a.id, studentId));
        chip.append(img, label, removeIcon);
        wrap.appendChild(chip);
    });
}

async function awardSticker(studentId, stickerName) {
    try {
        const res = await fetch('/api/admin/award-sticker', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, sticker_name: stickerName })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to award sticker');
        if (!allStickers[studentId]) allStickers[studentId] = [];
        allStickers[studentId].unshift({ id: data.id, student_id: studentId, sticker_name: stickerName, awarded_at: new Date().toISOString() });
        renderAwardedStickers(studentId);
        applyFiltersAndRender();
    } catch (e) {
        alert('Failed to award sticker: ' + e.message);
    }
}

async function removeSticker(id, studentId) {
    try {
        const res = await fetch('/api/admin/remove-sticker', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to remove sticker');
        allStickers[studentId] = (allStickers[studentId] || []).filter(a => a.id !== id);
        renderAwardedStickers(studentId);
        applyFiltersAndRender();
    } catch (e) {
        alert('Failed to remove sticker: ' + e.message);
    }
}

const getModal = (id) => bootstrap.Modal.getInstance(document.getElementById(id)) || new bootstrap.Modal(document.getElementById(id));

// ========================================================
// 2. DATA LOADING & RENDERING
// ========================================================

// Resolves which single course a view is scoped to, if any — 'All-CS' or a
// specific CS period both resolve to 'CS'. Returns null for the unfiltered
// 'All' view, where there's no single course to weight everyone against.
function getViewCourseKey(periodVal) {
    if (!periodVal || periodVal === 'All') return null;
    if (periodVal.startsWith('All-')) return periodVal.slice(4);
    return periodToCourseKey(periodVal);
}

// A student matches a course/period filter either through their primary
// period or through an additional (non-primary) section — e.g. a CS-primary
// student who's also enrolled in a WD1 period should still show up,
// correctly weighted, when that other course's gradebook is filtered. (A
// same-day attempt to restrict this to primary-period-only was reverted
// per the teacher: dual-enrolled students must keep showing up in every
// period they're actually in.) matchedPeriod records which period actually
// qualified them so period-specific due dates/exemptions use the right one
// for this view.
function getFilteredStudents(periodVal, studentVal) {
    let filtered = allStudents.map(s => ({ ...s, matchedPeriod: s.period }));

    if (periodVal !== 'All') {
        const groupPrefix = periodVal.startsWith('All-') ? periodVal.slice(4) : null;

        filtered = filtered.filter(s => {
            if (groupPrefix ? periodGroupPrefix(s.period) === groupPrefix : s.period === periodVal) {
                return true;
            }
            const extraMatch = (s.additional_sections || []).find(a =>
                groupPrefix ? periodGroupPrefix(a.section_id) === groupPrefix : a.section_id === periodVal
            );
            if (extraMatch) { s.matchedPeriod = extraMatch.section_id; return true; }
            return false;
        });
    }

    if (studentVal && studentVal !== 'All') filtered = filtered.filter(s => s.studentId === studentVal);
    return filtered;
}

function updateStudentDropdown(filteredStudents) {
    const select = document.getElementById('studentFilter');
    if (!select) return;
    select.innerHTML = '<option value="All">All Students in View</option>';
    sortStudentsArray([...filteredStudents]).forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.studentId;
        opt.textContent = `${s.lastName}, ${s.firstName} (${s.period})`;
        select.appendChild(opt);
    });
}

const COURSE_GROUP_NAMES = {
    'WD1': 'Web Design 1',
    'WD2': 'Web Design 2',
    'CS': 'Computer Science',
    'AS': 'Advanced Studies',
    'INTV': 'Intervention'
};

// Shared by both the pre-load period picker (populated from the lightweight
// /admin/gradebook-periods list, before any grade data has been fetched)
// and the post-load refresh (populated from allStudents) -- same grouped
// <option>/<optgroup> markup either way, just a different source for the
// raw period list and whether a "nothing chosen yet" placeholder is needed.
function buildPeriodOptionsHtml(periods, includePlaceholder) {
    let html = includePlaceholder ? '<option value="" selected disabled>Select a period or group to load…</option>' : '';
    html += '<option value="All">All Periods (slow — loads the whole school)</option>';

    if (periods.length === 0) return html;

    const groupedPeriods = {};
    periods.forEach(p => {
        const prefix = periodGroupPrefix(p);
        if (!groupedPeriods[prefix]) groupedPeriods[prefix] = [];
        groupedPeriods[prefix].push(p);
    });

    Object.keys(groupedPeriods).sort().forEach(prefix => {
        const name = COURSE_GROUP_NAMES[prefix] || prefix;
        html += `<option value="All-${prefix}">All ${name}</option>`;
    });

    Object.keys(groupedPeriods).sort().forEach(prefix => {
        const name = COURSE_GROUP_NAMES[prefix] || prefix;
        html += `<optgroup label="${name}">`;
        groupedPeriods[prefix].forEach(p => {
            html += `<option value="${p}">${p}</option>`;
        });
        html += `</optgroup>`;
    });

    return html;
}

// Populates the period picker BEFORE any grade data loads, straight from
// the lightweight /admin/gradebook-periods endpoint -- letting the teacher
// choose a scope first instead of waiting through a whole-school load just
// to see the dropdown populate. Left unselected on purpose (the disabled
// placeholder option) so nothing auto-loads until she actually picks one.
async function initPeriodPicker() {
    const select = document.getElementById('periodFilter');
    if (!select) return;
    select.innerHTML = '<option value="" selected disabled>Loading periods…</option>';
    try {
        const res = await fetch('/api/admin/gradebook-periods');
        const data = res.ok ? await res.json() : { periods: [] };
        select.innerHTML = buildPeriodOptionsHtml(data.periods || [], true);
    } catch (e) {
        console.error('Failed to load periods', e);
        select.innerHTML = '<option value="All">All Periods</option>';
    }
    document.getElementById('gradebookBody').innerHTML =
        '<tr><td colspan="100%" class="text-center p-5 text-muted">Select a period or group above to load its gradebook.</td></tr>';
}

// Filter options are the same weighted categories COURSE_WEIGHTS/getAssignmentCategory
// already use to compute the real final grade (grade-weights.js) -- so "Tests/Quizzes"
// here means exactly the assignments counted in that weight bucket, not a separate
// manually-tagged label that could drift out of sync with how grades actually add up.
const CATEGORY_LABELS = { project_quiz: 'Projects, Tests & Quizzes', assignment: 'Assignments', final: 'Final Exam', career: 'Career Readiness' };

// A clock-in is identified by its exam_id naming pattern (matching the exact
// check grade-weights.js uses), not by weight bucket -- CS folds clock-ins
// into its "assignment" weight while WD1/WD2 fold them into "career", so a
// weight-category filter alone could never isolate "just the clock-ins" the
// same way across every course. "__clockins" is handled as its own special
// case in renderGradebook rather than mapped through getAssignmentCategory.
const isClockIn = (key) => { const l = key.toLowerCase(); return l.startsWith('tc-') || l.includes('timeclock'); };

// Same cross-cutting problem as clock-ins, in the other direction: CS's
// "Unit1-Pre"/"Unit1-Pre-Score"/"Unit1 Pre-Scale" carry no weight keyword so
// getAssignmentCategory buckets them as plain "assignment", while WD's
// "Ch1 Pre-Assessment [15 pts]" matches "assessment" and lands in
// "project_quiz" instead -- so a weight-category filter alone would show
// pre-tests under a different label per course, or miss CS's entirely.
const isPreAssessment = (key) => /pre-scale|pre-assessment|^unit\d+-pre(-score)?$|^cs-unit-\d+$/i.test(key);

function updateCategoryDropdown() {
    const select = document.getElementById('categoryFilter');
    if (!select) return;
    const currentVal = select.value;
    let html = '<option value="All">All Categories</option>';
    html += '<option value="__labsactivities">Labs / Activities Only</option>';
    Object.keys(CATEGORY_LABELS).forEach(key => { html += `<option value="${key}">${CATEGORY_LABELS[key]}</option>`; });
    html += '<option value="__clockins">Clock-Ins</option>';
    html += '<option value="__preassessment">Pre-Tests / Pre-Scale</option>';
    select.innerHTML = html;
    if ([...select.options].some(opt => opt.value === currentVal)) select.value = currentVal;
    else select.value = 'All';
}

// ── Remembered view (teacher 2026-11-20) ────────────────────────────────
// A REFRESH keeps every filter (period, student, category, Needs IC Entry
// Only, both sorts, sort direction, Summaries). Leaving the page and coming
// back starts clean. Kept in sessionStorage (this tab only) and used only
// when the browser says this load was a reload.
const VIEW_KEY = 'gb-view-v1';
let pendingViewRestore = null; // { student, category } applied once the period's data is in

function paintSortDirButton() {
    const btn = document.getElementById('btnAssignmentSortDir');
    if (btn) btn.innerHTML = assignmentSortDir === 'asc'
        ? '<i class="fas fa-arrow-down-a-z me-1"></i> Forward'
        : '<i class="fas fa-arrow-up-a-z me-1"></i> Backward';
}

function setNeedsIcButton(active) {
    const btn = document.getElementById('needsIcFilterBtn');
    if (!btn) return;
    btn.classList.toggle('active', active);
    btn.classList.toggle('btn-outline-primary', !active);
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('text-white', active);
}

function setAllColumnsButton(on) {
    showAllColumns = !!on;
    const btn = document.getElementById('btnToggleAllColumns');
    if (!btn) return;
    btn.classList.toggle('active', showAllColumns);
    btn.classList.toggle('btn-outline-primary', !showAllColumns);
    btn.classList.toggle('btn-primary', showAllColumns);
    btn.classList.toggle('text-white', showAllColumns);
}

function saveView() {
    const val = id => document.getElementById(id)?.value;
    const period = val('periodFilter');
    if (!period) return;
    try {
        sessionStorage.setItem(VIEW_KEY, JSON.stringify({
            period, student: val('studentFilter') || 'All', category: val('categoryFilter') || 'All',
            needsIc: !!document.getElementById('needsIcFilterBtn')?.classList.contains('active'),
            sortStudents: currentSortMode, sortAssignments: assignmentSortMode,
            sortDir: assignmentSortDir, summaries: showSummaryColumns, allColumns: showAllColumns
        }));
    } catch (e) { /* storage blocked: the view just isn't remembered */ }
}

// The saved view, but only when this page load is a refresh; any other way
// of arriving (a link, the address bar, Back/Forward) clears it.
function savedViewForThisLoad() {
    let isReload = false;
    try { isReload = performance.getEntriesByType('navigation')[0]?.type === 'reload'; } catch (e) { /* old browser */ }
    try {
        if (!isReload) { sessionStorage.removeItem(VIEW_KEY); return null; }
        return JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null');
    } catch (e) { return null; }
}

function restoreView(saved) {
    const hasOption = (el, v) => !!el && [...el.options].some(o => o.value === v && !o.disabled);
    const sortStudents = document.getElementById('sortStudentFilter');
    if (hasOption(sortStudents, saved.sortStudents)) { currentSortMode = saved.sortStudents; sortStudents.value = saved.sortStudents; }
    const sortAssignments = document.getElementById('sortAssignmentFilter');
    if (hasOption(sortAssignments, saved.sortAssignments)) { assignmentSortMode = saved.sortAssignments; sortAssignments.value = saved.sortAssignments; }
    if (saved.sortDir === 'asc' || saved.sortDir === 'desc') { assignmentSortDir = saved.sortDir; paintSortDirButton(); }
    if (typeof saved.summaries === 'boolean') {
        showSummaryColumns = saved.summaries;
        document.getElementById('btnToggleSummaries')?.classList.toggle('active', showSummaryColumns);
    }
    setNeedsIcButton(!!saved.needsIc);
    setAllColumnsButton(!!saved.allColumns);
    const periodSel = document.getElementById('periodFilter');
    if (!hasOption(periodSel, saved.period)) return;
    periodSel.value = saved.period;
    pendingViewRestore = { student: saved.student, category: saved.category };
    loadData(saved.period);
}

function applyFiltersAndRender() {
    // After a refresh: the student and category picks go back in once the
    // period's data (and so its student list) has loaded.
    if (pendingViewRestore) {
        const r = pendingViewRestore;
        pendingViewRestore = null;
        [['studentFilter', r.student], ['categoryFilter', r.category]].forEach(([id, v]) => {
            const el = document.getElementById(id);
            if (el && v && [...el.options].some(o => o.value === v)) el.value = v;
        });
    }
    const periodVal = document.getElementById('periodFilter')?.value || 'All';
    const studentVal = document.getElementById('studentFilter')?.value || 'All';
    const categoryVal = document.getElementById('categoryFilter')?.value || 'All';
    if (!periodVal || periodVal.includes('Select')) {
        document.getElementById('gradebookBody').innerHTML = '<tr><td colspan="100%" class="text-center p-5 text-muted"><h4>No Class Selected</h4></td></tr>';
        return;
    }
    saveView();
    renderGradebook(getFilteredStudents(periodVal, studentVal), allGrades, periodVal, categoryVal);
}

window.addEventListener('DOMContentLoaded', () => {
    const user = JSON.parse(localStorage.getItem('user'));
    
    if (!user || (user.role !== 'admin' && user.section_id !== 'Teacher' && !user.username?.includes('damiller'))) {
        window.location.replace("/login-test.html");
        return;
    }
    
    injectModals();
    // Populate the period picker first, from the lightweight periods-only
    // endpoint -- the full gradebook (loadData) only fires once the teacher
    // actually picks a period or group below, instead of pulling every
    // student's entire grade history before she's had any chance to choose.
    const savedView = savedViewForThisLoad();
    initPeriodPicker().then(() => { if (savedView) restoreView(savedView); });
    // Coming back with Back/Forward can show this page straight from the
    // browser's memory, filters and all; start it clean instead.
    window.addEventListener('pageshow', (ev) => {
        if (!ev.persisted) return;
        try { sessionStorage.removeItem(VIEW_KEY); } catch (e) { /* ignore */ }
        location.reload();
    });

    document.getElementById('periodFilter')?.addEventListener('change', (e) => {
        if (!e.target.value) return; // the disabled placeholder option -- ignore
        document.getElementById('studentFilter').value = 'All';
        loadData(e.target.value);
    });

    document.getElementById('studentFilter')?.addEventListener('change', applyFiltersAndRender);
    document.getElementById('categoryFilter')?.addEventListener('change', applyFiltersAndRender);

    document.getElementById('markEnteredIcBtn')?.addEventListener('click', markEnteredIcForCurrentView);

    document.getElementById('needsIcFilterBtn')?.addEventListener('click', (e) => {
        setNeedsIcButton(!e.currentTarget.classList.contains('active'));
        applyFiltersAndRender();
    });
});

// Scoped to exactly what's rendered on screen right now -- period, student,
// and category filters all included -- by reusing lastOrderedStudents/
// lastSortedKeys from the most recent render rather than re-deriving the
// filters here, so this can never drift out of sync with what the table
// actually shows. Previously this only respected the period filter: the
// student filter was hardcoded to "All" and the category filter (added
// later) wasn't consulted at all, so "Verify in IC" cleared every column
// for the whole period regardless of what was actually visible.
async function markEnteredIcForCurrentView() {
    const periodVal = document.getElementById('periodFilter')?.value || 'All';
    const categoryVal = document.getElementById('categoryFilter')?.value || 'All';
    const visibleKeys = new Set(lastSortedKeys.map(k => cleanKey(k)));
    const pairs = [];
    lastOrderedStudents.forEach(s => {
        const sGrades = allGrades[s.studentId] || {};
        Object.entries(sGrades).forEach(([examId, g]) => {
            if (!visibleKeys.has(cleanKey(examId))) return;
            if (g && typeof g === 'object' && g.score !== '' && g.score !== undefined && g.score !== null && !g.enteredIC) {
                pairs.push({ student_id: s.studentId, exam_id: examId });
            }
        });
    });

    if (pairs.length === 0) {
        alert('No new grades to mark — nothing currently needs entering into IC in this view.');
        return;
    }
    const scopeParts = [];
    if (periodVal !== 'All') scopeParts.push(periodVal);
    if (categoryVal !== 'All') scopeParts.push(CATEGORY_LABELS[categoryVal] || (categoryVal === '__clockins' ? 'Clock-Ins' : categoryVal === '__preassessment' ? 'Pre-Tests / Pre-Scale' : categoryVal === '__labsactivities' ? 'Labs / Activities Only' : categoryVal));
    if (!confirm(`Mark ${pairs.length} grade(s) as entered in IC${scopeParts.length ? ` for ${scopeParts.join(' — ')}` : ''}?`)) return;

    const btn = document.getElementById('markEnteredIcBtn');
    btn.disabled = true;
    try {
        const res = await fetch('/api/admin/mark-grades-entered-ic', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pairs })
        });
        if (!res.ok) throw new Error();
        // See the matching comment in markColumnEnteredIc -- the server
        // write above already succeeded; this only updates the in-memory
        // cache, and a stale allGrades (period/view switched mid-request)
        // must not throw a false "Failed" alert over an update that
        // actually went through.
        pairs.forEach(p => {
            if (allGrades[p.student_id] && allGrades[p.student_id][p.exam_id]) {
                allGrades[p.student_id][p.exam_id].enteredIC = true;
            }
        });
        applyFiltersAndRender();
    } catch (e) {
        alert('Failed to mark grades as entered. Try again.');
    } finally {
        btn.disabled = false;
    }
}

// "Needs IC Entry Only" + "Verified in IC" mark everything currently
// visible at once -- this is the column-level equivalent, one assignment
// at a time, for going through IC entry test-by-test/assignment-by-
// assignment instead of needing to filter everything else out of view
// first. Scoped to whichever students are currently filtered into view
// (same students param renderGradebook already has), not the whole roster.
function getColumnIcStatus(students, grades, key) {
    const targetKey = cleanKey(key);
    let hasScored = false, allEntered = true;
    students.forEach(s => {
        const sGrades = grades[s.studentId] || {};
        const matchKey = Object.keys(sGrades).find(k => cleanKey(k) === targetKey);
        if (!matchKey) return;
        const g = sGrades[matchKey];
        if (g && typeof g === 'object' && g.score !== '' && g.score !== undefined && g.score !== null) {
            hasScored = true;
            if (!g.enteredIC) allEntered = false;
        }
    });
    if (!hasScored) return 'none';
    return allEntered ? 'done' : 'pending';
}

async function markColumnEnteredIc(key) {
    const targetKey = cleanKey(key);
    const pairs = [];
    lastOrderedStudents.forEach(s => {
        const sGrades = allGrades[s.studentId] || {};
        const matchKey = Object.keys(sGrades).find(k => cleanKey(k) === targetKey);
        if (!matchKey) return;
        const g = sGrades[matchKey];
        if (g && typeof g === 'object' && g.score !== '' && g.score !== undefined && g.score !== null && !g.enteredIC) {
            pairs.push({ student_id: s.studentId, exam_id: matchKey });
        }
    });
    if (pairs.length === 0) {
        alert('Nothing to mark for this assignment -- either no one has a score yet, or it\'s already entered.');
        return;
    }
    if (!confirm(`Mark ${pairs.length} grade(s) for "${displayTitle(key)}" as entered in IC?`)) return;
    try {
        const res = await fetch('/api/admin/mark-grades-entered-ic', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pairs })
        });
        if (!res.ok) throw new Error();
        // The server write above already succeeded -- this just updates the
        // in-memory cache so the screen reflects it without a full reload.
        // allGrades can be reassigned by a loadData() call (switching
        // period/view) while this fetch was in flight, in which case a pair
        // built from the OLD allGrades no longer has a matching entry in
        // the NEW one. That used to throw here and land in the catch below,
        // showing "Failed to mark this assignment as entered" even though
        // the database update had already gone through -- confirmed live
        // (25 of 26 A3 Unit3-Exam rows got marked; the 26th just never
        // updated on screen). Missing an entry now just skips it; a later
        // reload picks up the real, already-correct server state anyway.
        pairs.forEach(p => {
            if (allGrades[p.student_id] && allGrades[p.student_id][p.exam_id]) {
                allGrades[p.student_id][p.exam_id].enteredIC = true;
            }
        });
        applyFiltersAndRender();
    } catch (e) {
        alert('Failed to mark this assignment as entered. Try again.');
    }
}

async function loadData(period) {
    try {
        const scope = period || document.getElementById('periodFilter')?.value || 'All';
        const response = await fetch(`/api/admin/master-gradebook-data?period=${encodeURIComponent(scope)}`);
        if (!response.ok) {
            throw new Error(`Failed to fetch gradebook data. HTTP ${response.status}`);
        }

        const data = await response.json();

        if (!data || typeof data !== 'object') {
            throw new Error('Malformed API payload: expected an object response.');
        }

        const studentsRaw = Array.isArray(data.students) ? data.students : [];
        const assignmentsRaw = data.assignments;
        const gradesRaw = data.grades;
        // Students whose accommodation plans give extra school days on assignments (admin/accommodations.html)
        dueExt = { days: data.extensions || {}, off: new Set(data.offDays || []), joined: data.joined || {} };

        allStudents = studentsRaw.map(d => ({
            ...d,
            studentId: d.student_id,
            displaySchoolId: d.student_id,
            period: d.section_id,
            firstName: d.first_name,
            lastName: d.last_name,
            username: d.username
        })).filter(s => s.period !== "Teacher");

        // The period dropdown itself is left alone here on purpose --
        // allStudents is now just the scoped subset that was actually
        // requested, and rebuilding the dropdown from it would shrink the
        // option list down to only the currently-loaded period. The full
        // list was already populated once, up front, by initPeriodPicker().
        updateStudentDropdown(allStudents);

        calendarConfig = data.calendarConfig || null;

        allAssignments = {};
        if (assignmentsRaw && typeof assignmentsRaw === 'object' && !Array.isArray(assignmentsRaw)) {
            allAssignments = assignmentsRaw;
        } else if (Array.isArray(assignmentsRaw)) {
            assignmentsRaw.forEach(e => {
                allAssignments[e.exam_id] = {
                    maxPoints: e.total_points,
                    dueDate: e.due_date || '',
                    instructions: e.instructions || '',
                    targetCourse: e.course_id || 'All',
                    category: e.category,
                    periodDueDates: e.period_due_dates ? (typeof e.period_due_dates === 'string' ? JSON.parse(e.period_due_dates) : e.period_due_dates) : {}
                };
            });
        }

        // CS unit projects started (file uploaded or a review submitted) but
        // not yet graded: shown as PENDING (server/lib/csProjectGate.js).
        pendingProjects = new Set((Array.isArray(data.pending) ? data.pending : []).map(p => `${p.student_id}::${p.exam_id}`));
        testAttempts = (data.testAttempts && typeof data.testAttempts === 'object') ? data.testAttempts : {};

        allGrades = {};
        if (gradesRaw && typeof gradesRaw === 'object' && !Array.isArray(gradesRaw)) {
            allGrades = gradesRaw;
        } else if (Array.isArray(gradesRaw)) {
            gradesRaw.forEach(g => {
                if (!allGrades[g.student_id]) {
                    allGrades[g.student_id] = {};
                }
                allGrades[g.student_id][g.exam_id] = {
                    score: g.score,
                    max: g.total_points,
                    timestamp: g.timestamp,
                    enteredIC: !!g.entered_in_ic,
                    onTime: g.on_time // 1/0 for a timeclock check-in, null for everything else
                };
            });
        }

        try {
            const stickerRes = await fetch('/api/admin/stickers');
            if (stickerRes.ok) {
                const stickerData = await stickerRes.json();
                allStickers = {};
                (stickerData.stickers || []).forEach(row => {
                    if (!allStickers[row.student_id]) allStickers[row.student_id] = [];
                    allStickers[row.student_id].push(row);
                });
            }
        } catch (e) { console.error('Failed to load stickers', e); }

        updateCategoryDropdown();
        applyFiltersAndRender();
    } catch (e) {
        console.error(e);
        document.getElementById('gradebookBody').innerHTML = '<tr><td colspan="100%" class="text-center p-5 text-danger"><h4>Failed to load MariaDB Server Data</h4></td></tr>';
    }
}

// SMART CALENDAR EXCEPTION CHECKER FOR TIMECLOCK
function isStudentScheduledOn(periodStr, dateStr) {
    if (!calendarConfig) return true;
    if (!periodStr) return false;
    const now = new Date();
    const [m, d] = dateStr.split('/');
    let targetDate = new Date(now.getFullYear(), parseInt(m) - 1, parseInt(d));
    const fullDateStr = `${targetDate.getFullYear()}-${String(targetDate.getMonth()+1).padStart(2, '0')}-${String(targetDate.getDate()).padStart(2, '0')}`;

    if (calendarConfig.dates && typeof calendarConfig.dates === 'object') {
        let dayType = null;
        if (calendarConfig.dates.A?.includes(fullDateStr)) dayType = 'A';
        else if (calendarConfig.dates.B?.includes(fullDateStr)) dayType = 'B';
        else if (calendarConfig.dates.A_MIN?.includes(fullDateStr)) dayType = 'A_MIN';
        else if (calendarConfig.dates.B_MIN?.includes(fullDateStr)) dayType = 'B_MIN';
        
        if (!dayType) return false; 
        const block = periodStr.includes('-') ? periodStr.split('-').pop() : periodStr;
        if (dayType.startsWith('A') && block.startsWith("B")) return false;
        if (dayType.startsWith('B') && block.startsWith("A")) return false;
        return true;
    }
    return true;
}

function parseAssignmentInfo(name) {
    const ptsMatch = name.match(/[\[\(](\d+)\s*pts?[\]\)]/i);
    if (ptsMatch) return { maxPoints: parseInt(ptsMatch[1], 10) };

    const lowerName = name.toLowerCase();
    if (lowerName.includes('pre-test') || lowerName.includes('pretest') || lowerName.includes('diagnostic')) return { maxPoints: 10 };
    if (lowerName.includes('test') || lowerName.includes('exam') || lowerName.includes('summative')) return { maxPoints: 20 };
    if (lowerName.includes('lab') || lowerName.includes('ch ') || lowerName.match(/ch\d+/)) return { maxPoints: 25 };

    return { maxPoints: 100 };
}

function isAssignmentVisible(name, period) {
    if (!period || period === 'All' || period === 'Teacher') return true;

    // Timeclock entries (TC-{courseKey}-{date}) are written to the exams
    // table with a real course_id at creation time (server/routes/
    // timeclock.js), same as every other assignment -- they used to be
    // unconditionally visible in every period regardless of that course_id,
    // which is exactly what leaked a dual-enrolled student's CS check-ins
    // into a Web Design period filter (and vice versa). Falling through to
    // the normal targetCourse check below filters them correctly, and the
    // existing "no targetCourse yet -> visible" fallback further down still
    // covers the case this was originally guarding against (a same-day
    // check-in whose exams-table row hasn't been created yet).

    // Map backend relational course codes to frontend shorthand prefixes
    const courseMap = {
        '05254G1S': 'WD1',
        '05254G2S': 'WD2',
        '10003GS': 'CS',
        '05254ES': 'AS',       // last year's archived AS course code
        '05254EF-201': 'AS',   // this year's real AS-B2 course code
        '99999999': 'Teacher'
    };
    
    const rawTarget = allAssignments[name]?.targetCourse;
    if (!rawTarget || rawTarget === 'All') return true;
    
    const resolvedTarget = courseMap[rawTarget] || rawTarget;
    
    // Handle All-[Course] filtering (e.g., 'All-WD1' matches 'WD1')
    if (period.startsWith('All-')) {
        const prefix = period.split('-')[1];
        return resolvedTarget === prefix;
    }

    // period is a specific period code (e.g. "A5", "B2", or a legacy "WD1-A1")
    return periodGroupPrefix(period) === resolvedTarget;
}

function abbreviateAssignmentName(name) {
    let abbr = name.replace(/\s*[\[\(]\d+\s*pts?[\]\)]/i, '').trim();
    if (abbr.toUpperCase().startsWith('TC-')) return abbr;
    
    abbr = abbr.replace(/Chapter\s*(\d+)/i, 'Ch$1')
               .replace(/Unit\s*(\d+)/i, 'Unit$1')
               .replace(':', '-');
               
    abbr = abbr.replace(/\b(Summative|Formative|Assessment|Assignment)\b/ig, '').replace(/Lab\s*/i, 'Ch ').trim();
    
    if (!abbr.includes('-') && abbr.includes(' ')) {
        abbr = abbr.replace(' ', '-');
    }
    
    if (abbr.includes('-')) {
        let parts = abbr.split('-');
        let prefix = parts[0].trim();
        let suffixWords = parts.slice(1).join('-').trim().replace(/['"()\[\]]/g, '').split(/[\s\/]+/); 
        
        if (suffixWords.length > 1 && suffixWords[0].toLowerCase() === 'the') {
            suffixWords.shift();
        }
        
        if (suffixWords.length > 0 && suffixWords[0].length > 0) abbr = prefix + '-' + suffixWords[0];
        else abbr = prefix;
    }
    return abbr.replace(/\s+/g, ' ').replace(/--+/g, '-').replace(/-+$/, '').trim();
}

// abbreviateAssignmentName() is a heuristic that only works on natural-
// language exam_ids (e.g. "Ch10-Canvas Coordinate Art Lab") -- it mangles
// short registry slugs like "ch10_lab1" (its own "Lab" regex matches the
// "lab" inside "ch10_lab1" and splices garbage into the middle of it).
// Those slugs already have a real, curriculum-accurate title in the exams
// table (exams.title, loaded into allAssignments[key].title), so prefer
// that whenever it's a genuine title and not just the slug repeated back.
// "U4" for a unit-level item (Unit4-Project, "Unit4 Pre-Scale"), "CH10" for
// a chapter-level one (cs_ch10_..., ch10_lab1, ch10_milestone, "Ch10-...") --
// read straight off the exam_id, which already encodes it for every entry in
// the CS_MAP/WD_MAP course maps (admin/due-dates.html). Prefixed onto column
// headers so a column can be matched to its IC category at a glance.
function chapterUnitTag(key) {
    let m = key.match(/^Unit\s*[-_]?\s*(\d+)/i);
    if (m) return `U${m[1]}`;
    m = key.match(/(?:^|_)ch(?:apter)?\s*[-_]?\s*(\d+)/i);
    if (m) return `CH${m[1]}`;
    return '';
}

function displayTitle(key) {
    const title = allAssignments[key]?.title;
    let label;
    if (!title || title === key) {
        label = abbreviateAssignmentName(key);
    } else {
        let clean = title.replace(/^(Milestones?|Project|Capstone|Final Project|Lab|Walkthrough)\s*[\d&\s-]*:\s*/i, '').trim();
        clean = clean.replace(/\s*[\[\(]\d+\s*pts?[\]\)]/i, '').trim();
        label = clean || abbreviateAssignmentName(key);
    }
    const tag = chapterUnitTag(key);
    // Natural-language ids ("Ch10-Canvas...", "Unit4 Pre-Scale") already lead
    // with their own chapter/unit after abbreviation -- don't double it up.
    if (!tag || /^(ch(apter)?|unit|u)\s*-?\s*\d/i.test(label)) return label;
    return `${tag} ${label}`;
}

function resolveDueDate(key, periodFilterVal) {
    window.earliestSubmissions = {};
    allStudents.forEach(s => {
        const sGrades = allGrades[s.studentId] || {};
        Object.keys(sGrades).forEach(k => {
            if (sGrades[k]?.timestamp) {
                const d = new Date(sGrades[k].timestamp);
                if (!isNaN(d.getTime())) {
                    const dStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                    if (!window.earliestSubmissions[k]) window.earliestSubmissions[k] = {};
                    if (!window.earliestSubmissions[k][s.period] || dStr < window.earliestSubmissions[k][s.period]) window.earliestSubmissions[k][s.period] = dStr;
                    if (!window.earliestSubmissions[k].global || dStr < window.earliestSubmissions[k].global) window.earliestSubmissions[k].global = dStr;
                }
            }
        });
    });

    const reg = allAssignments[key];
    if (periodFilterVal !== 'All' && !periodFilterVal.startsWith('All-') && reg?.periodDueDates?.[periodFilterVal]) return reg.periodDueDates[periodFilterVal];
    return reg?.dueDate || window.earliestSubmissions[key]?.global || '';
}

// The filter for the columns drawn when "All Assignments" is off (see renderGradebook): due this
// week (Monday through Sunday), or due before this week and turned in by somebody in the view
// (a score other than EX, or a project waiting on self + peer grading). dueDate is the column's
// resolved due date: the period's own, the assignment's, or else its first turn-in.
function isCurrentColumn(students, grades, assignmentMap) {
    const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const monday = new Date(); monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
    const weekStart = ymd(monday), weekEnd = ymd(sunday);

    const turnedIn = new Set();
    const inView = new Set(students.map(s => String(s.studentId)));
    students.forEach(s => {
        Object.entries(grades[s.studentId] || {}).forEach(([k, g]) => {
            const score = g && typeof g === 'object' ? g.score : g;
            if (score !== undefined && score !== null && score !== '' && String(score).toUpperCase() !== 'EX') turnedIn.add(cleanKey(k));
        });
    });
    pendingProjects.forEach(p => {
        const [sid, examId] = p.split('::');
        if (inView.has(sid)) turnedIn.add(cleanKey(examId));
    });

    return key => {
        const due = String(assignmentMap.get(key)?.dueDate || '').slice(0, 10);
        if (due > weekEnd) return false;
        if (due && due >= weekStart) return true;
        return turnedIn.has(cleanKey(key));
    };
}

function renderGradebook(students, grades, currentPeriod, categoryFilterVal) {
    const thead = document.getElementById('gradebookHead');
    const tbody = document.getElementById('gradebookBody');
    const assignmentMap = new Map();
    const seenCleanKeys = new Set();

    // Same course-key resolution used for weight-based sorting below, reused
    // here so the category filter checks a column against the exact weight
    // bucket ("Tests/Quizzes" == project_quiz, etc.) it actually counts
    // toward in the real final-grade calculation.
    const courseKeyForView = getViewCourseKey(currentPeriod) || 'CS';
    const categoryVal = categoryFilterVal || 'All';
    const columnMatchesCategory = (key) => {
        if (categoryVal === 'All') return true;
        if (categoryVal === '__clockins') return isClockIn(key);
        if (categoryVal === '__preassessment') return isPreAssessment(key);
        // Labs/Activities Only: the plain "assignment" weight bucket already
        // excludes every test/quiz/exam/summative/project/milestone (all
        // "project_quiz"), but pre-scales and CS's clock-ins also fall into
        // "assignment" by default (no weight keyword of their own) -- strip
        // those two out explicitly so this is really just labs/activities.
        if (categoryVal === '__labsactivities') {
            return getAssignmentCategory(key, courseKeyForView, allAssignments[key]?.category) === 'assignment' && !isPreAssessment(key) && !isClockIn(key);
        }
        return getAssignmentCategory(key, courseKeyForView, allAssignments[key]?.category) === categoryVal;
    };

    // "Needs IC Entry Only" narrows the whole view down to just the columns
    // that currently have at least one real, un-entered score -- a new
    // assignment (nothing entered yet) or an existing one where a retake
    // beat the old score (save-grade resets entered_in_ic on any change).
    // Built once here from the full, unfiltered grade set so it reflects
    // reality regardless of which columns would otherwise be visible.
    const needsIcOnly = document.getElementById('needsIcFilterBtn')?.classList.contains('active');
    let keysNeedingIc = null;
    if (needsIcOnly) {
        keysNeedingIc = new Set();
        Object.values(grades).forEach(sGrades => {
            Object.entries(sGrades || {}).forEach(([key, g]) => {
                if (g && typeof g === 'object' && g.score !== '' && g.score !== undefined && g.score !== null && !g.enteredIC) {
                    keysNeedingIc.add(cleanKey(key));
                }
            });
        });
    }

    Object.keys(allAssignments).forEach(key => {
        // "-Score" entries hold the raw accuracy behind a flat completion
        // credit (e.g. diagnostic performance behind "Unit3-Pre"'s 15/15).
        // They're shown as a tooltip on the real column, not their own column.
        if (key.endsWith('-Score')) return;
        if (!columnMatchesCategory(key)) return;
        if (keysNeedingIc && !keysNeedingIc.has(cleanKey(key))) return;
        if(key !== 'lastSubmitDate' && isAssignmentVisible(key, currentPeriod)) {
            const ck = cleanKey(key);
            if (!seenCleanKeys.has(ck)) {
                seenCleanKeys.add(ck);
                const storedMax = allAssignments[key].maxPoints;
                const info = { ...parseAssignmentInfo(key), dueDate: resolveDueDate(key, currentPeriod), instructions: allAssignments[key].instructions || '' };
                if (storedMax !== undefined && storedMax !== null) info.maxPoints = storedMax;
                assignmentMap.set(key, info);
            }
        }
    });

    students.forEach(s => {
        const sGrades = grades[s.studentId] || {};
        Object.keys(sGrades).forEach(key => {
            if (key.endsWith('-Score')) return;
            if (!columnMatchesCategory(key)) return;
            if (keysNeedingIc && !keysNeedingIc.has(cleanKey(key))) return;
            if(key !== 'lastSubmitDate' && isAssignmentVisible(key, currentPeriod)) {
                const ck = cleanKey(key);
                if (!seenCleanKeys.has(ck)) {
                    seenCleanKeys.add(ck);
                    const storedMax = allAssignments[key]?.maxPoints ?? sGrades[key]?.max;
                    const info = { ...parseAssignmentInfo(key), dueDate: resolveDueDate(key, currentPeriod), instructions: '' };
                    if (storedMax !== undefined && storedMax !== null) info.maxPoints = storedMax;
                    assignmentMap.set(key, info);
                }
            }
        });
    });

    // Assignment column sort/filter — Due Date, Weight (category, e.g. Final
    // outweighs a regular Assignment), or Alphabetical, each forward/backward.
    // "Weight" uses the active view's course when filtered; falls back to CS
    // for an unfiltered/mixed view, since it's just an ordering aid there.
    const sortWeights = COURSE_WEIGHTS[courseKeyForView] || COURSE_WEIGHTS.CS;
    // gradedKeys: every assignment in the view; the grade columns (Points, Possible, %) always
    // count all of them. sortedKeys (below) is just the columns drawn on screen.
    const gradedKeys = Array.from(assignmentMap.keys()).sort((a, b) => {
        let cmp;
        if (assignmentSortMode === 'weight') {
            const wA = sortWeights[getAssignmentCategory(a, courseKeyForView, allAssignments[a]?.category)] || 0;
            const wB = sortWeights[getAssignmentCategory(b, courseKeyForView, allAssignments[b]?.category)] || 0;
            cmp = wB - wA || a.localeCompare(b);
        } else if (assignmentSortMode === 'alpha') {
            cmp = a.localeCompare(b);
        } else {
            cmp = (assignmentMap.get(a).dueDate || '9999').localeCompare(assignmentMap.get(b).dueDate || '9999') || a.localeCompare(b);
        }
        return assignmentSortDir === 'desc' ? -cmp : cmp;
    });
    // Ms. Miller 12/9: no empty columns for chapters that haven't started. Unless "All
    // Assignments" is on, a column shows only if it's due this week (Mon-Sun), or it was due
    // before that and somebody in the view has turned it in. Due after this week = hidden, even
    // with an early turn-in (one student's January pre-scales); it shows in its own due week,
    // and Needs IC Entry Only always shows every column with a new score. "Somebody" is anyone in
    // the period, even with one student picked, so that student's missing work still shows.
    const sortedKeys = (showAllColumns || needsIcOnly) ? gradedKeys
        : gradedKeys.filter(isCurrentColumn(getFilteredStudents(currentPeriod, 'All'), grades, assignmentMap));

    if (needsIcOnly && sortedKeys.length === 0) {
        thead.innerHTML = '';
        tbody.innerHTML = '<tr><td class="text-center p-5 text-success"><i class="fas fa-circle-check fa-2x mb-3 d-block"></i><h5 class="fw-bold mb-0">All caught up!</h5><p class="text-muted mb-0">Nothing in this view needs entering into IC right now.</p></td></tr>';
        lastOrderedStudents = students; lastGrades = grades; lastSortedKeys = [];
        return;
    }

    let headHtml = '<tr><th class="sticky-corner px-2 pb-2">';
    const privacyIcon = privacyMode ? "fa-user-secret" : "fa-eye";
    headHtml += `<div class="d-flex justify-content-between align-items-center mb-1">Student Info<button id="btnTogglePrivacy" class="btn btn-sm ${privacyMode?'btn-warning':'btn-outline-light'} py-0 px-2"><i class="fas ${privacyIcon}"></i></button></div></th>`;
    
    if (showSummaryColumns) headHtml += '<th class="header-summary">Points</th><th class="header-summary">Possible</th><th class="header-summary">Weighted %</th><th class="header-summary border-right-heavy">Grade</th>';
    headHtml += '<th class="header-summary border-right-heavy">Stickers</th>';

    sortedKeys.forEach((key, i) => {
        const info = assignmentMap.get(key);
        let tooltip = `${allAssignments[key]?.title || key}${info.dueDate ? ' | Due: ' + info.dueDate : ''}${info.instructions ? ' | ' + info.instructions : ''}`;
        // Copy Scores: unit tests only (Unit1-Exam, Unit2-Exam, ...) -- for
        // pulling just that one column's scores, in gradebook row order,
        // into whatever format the district/admin wants them reported in,
        // without copying the whole gradebook.
        const isUnitExam = /^Unit\d+-Exam$/i.test(key);
        const copyBtn = isUnitExam
            ? `<i class="fas fa-copy text-white-50 x-small copy-scores-btn" data-assignment="${key}" title="Copy scores for this test, in gradebook order"></i>`
            : '';
        // T/A/C column-header tag: a one-letter tag for what this column
        // actually counts toward -- Test/Quiz (includes Final), Assignment,
        // or Career Readiness -- reusing the exact category the real grade
        // calculation already uses (getAssignmentCategory), so the letter
        // can never disagree with what the column is actually weighted as.
        const catForTag = getAssignmentCategory(key, courseKeyForView, allAssignments[key]?.category);
        const CATEGORY_TAG = { project_quiz: 'T', final: 'T', assignment: 'A', career: 'C' };
        const CATEGORY_TAG_TITLE = { project_quiz: 'Project/Test/Quiz', final: 'Final Exam', assignment: 'Assignment', career: 'Career Readiness' };
        const tagLetter = CATEGORY_TAG[catForTag] || '';
        const tagBadge = tagLetter
            ? `<span class="badge bg-light text-dark border fw-bold mb-1" style="font-size:.62rem;" title="${CATEGORY_TAG_TITLE[catForTag]}">${tagLetter}</span>`
            : '';
        // Per-column IC marker: click to mark just THIS assignment entered
        // in IC, instead of needing "Needs IC Entry Only" + "Verified in IC"
        // to isolate and clear one column at a time. Icon state mirrors the
        // blue un-entered-cell highlighting below -- green check once every
        // scored student in this view is entered, otherwise an actionable
        // outline icon; nothing shown at all if no one has a score yet.
        const icStatus = getColumnIcStatus(students, grades, key);
        const icIcon = icStatus === 'done'
            ? `<i class="fas fa-circle-check text-success x-small mark-ic-col-btn" data-assignment="${key}" title="All entered in IC"></i>`
            : icStatus === 'pending'
            ? `<i class="far fa-circle-check text-white-50 x-small mark-ic-col-btn" data-assignment="${key}" title="Mark this assignment entered in IC"></i>`
            : '';
        // Test history: unit/chapter tests and finals that anyone in this view has taken
        const historyBtn = (isTestColumn(key) && students.some(s => attemptsFor(s.studentId, key).length))
            ? `<i class="fas fa-clock-rotate-left text-white-50 x-small test-history-btn" data-assignment="${key}" title="Test history: first date taken, every retake, and each score"></i>`
            : '';
        headHtml += `<th class="header-main-blue" data-col-index="${i}"><div class="h-100 d-flex flex-column align-items-center justify-content-end pb-2">
            ${tagBadge}
            <span class="vertical-text analytics-trigger text-white fw-bold" title="${tooltip.replace(/"/g, "'")}" data-assignment="${key}">${escapeHtml(displayTitle(key))}</span>
            <div class="d-flex flex-column gap-1 align-items-center w-100">${historyBtn}${copyBtn}${icIcon}<i class="fas fa-edit text-white-50 x-small edit-col-btn" data-assignment="${key}"></i><i class="fas fa-trash-alt text-white-50 x-small delete-col-btn" data-assignment="${key}"></i></div></div></th>`;
    });
    thead.innerHTML = headHtml + '</tr>';

    let html = '<tr class="calc-row"><td class="sticky-col p-2 bg-light text-dark fw-bold border-bottom" style="font-size: 0.8rem;"><i class="fas fa-calendar-day text-warning me-1"></i> Due Date</td>';
    if(showSummaryColumns) html += `<td colspan="4" class="bg-light border-bottom text-center text-muted border-right-heavy">-</td>`;
    html += `<td class="bg-light border-bottom border-right-heavy">-</td>`;
    sortedKeys.forEach(key => {
        const info = assignmentMap.get(key);
        let dateText = '-';
        if (info.dueDate) {
            const cleanDate = info.dueDate.split('T')[0].split(' ')[0];
            const [y, m, d] = cleanDate.split('-');
            if (m && d) {
                dateText = `${parseInt(m)}/${parseInt(d)}`;
            }
        }
        html += `<td class="calc-val bg-light text-muted fw-bold border-bottom text-center" style="font-size:0.75rem;">${dateText}</td>`; 
    });
    html += '</tr>';

    const averages = sortedKeys.map(key => {
        const info = assignmentMap.get(key);
        let sum = 0, count = 0;
        students.forEach(s => {
            const g = grades[s.studentId]?.[Object.keys(grades[s.studentId]||{}).find(k=>cleanKey(k)===cleanKey(key))];
            const score = g ? (typeof g === 'object' ? g.score : g) : "";
            if (score !== "" && score !== "EX" && !isNaN(Number(score))) { sum += Number(score); count++; }
        });
        const avgPct = (count > 0 && info.maxPoints) ? `${Math.round((sum / count) / info.maxPoints * 100)}%` : '-';
        return { avg: count > 0 ? (sum / count).toFixed(1) : '-', avgPct, max: info.maxPoints };
    });

    html += '<tr class="calc-row"><td class="sticky-col p-2 bg-light text-dark fw-bold border-bottom">Possible Points</td>';
    if(showSummaryColumns) html += `<td colspan="4" class="bg-light border-bottom text-center text-muted border-right-heavy">-</td>`;
    html += `<td class="bg-light border-bottom border-right-heavy">-</td>`;
    averages.forEach(a => html += `<td class="calc-val bg-light text-dark fw-bold border-bottom text-center">${a.max}</td>`);
    html += '</tr>';

    html += '<tr class="calc-row"><td class="sticky-col p-2 bg-secondary text-white fw-bold">Class Average</td>';
    if(showSummaryColumns) html += `<td colspan="4" class="bg-secondary border-bottom text-center text-white-50 border-right-heavy">-</td>`;
    html += `<td class="bg-secondary border-right-heavy">-</td>`;
    averages.forEach(a => html += `<td class="calc-val class-avg-val bg-secondary text-white fw-bold text-center" data-avg-pts="${a.avg}" data-avg-pct="${a.avgPct}">${showPercent ? a.avgPct : a.avg}</td>`);
    html += '</tr>';

    // Viewing a grouped course (e.g. "All Comp Sci") clusters students by
    // period with a header row between each, regardless of the Sort dropdown —
    // otherwise "All CS" just interleaves every period's students together.
    const isGroupedView = currentPeriod.startsWith('All-');
    // Grouped views always need students clustered by period (the group
    // header rows assume contiguous same-period blocks), but should still
    // respect whichever last/first-name choice is selected as the tiebreaker
    // within each period, instead of hardcoding it.
    let orderedStudents;
    if (isGroupedView) {
        const byFirst = currentSortMode === 'firstName' || currentSortMode === 'periodFirst';
        orderedStudents = [...students].sort((a, b) => {
            const periodCmp = (a.matchedPeriod || a.period || '').localeCompare(b.matchedPeriod || b.period || '');
            if (periodCmp !== 0) return periodCmp;
            return byFirst
                ? (a.firstName || '').localeCompare(b.firstName || '')
                : (a.lastName || '').localeCompare(b.lastName || '');
        });
    } else {
        orderedStudents = sortStudentsArray(students);
    }
    let lastGroupPeriod = null;
    // When a specific course's gradebook is filtered (e.g. "All Comp Sci" or
    // a single CS period), every student in the list — whether it's their
    // primary class or an additional one — gets weighted using THAT course's
    // scheme and only counts assignments belonging to it (sortedKeys is
    // already scoped to the active view via isAssignmentVisible). Only the
    // unfiltered "All" view falls back to each student's own primary course.
    const viewCourseKey = getViewCourseKey(currentPeriod);
    const today = new Date(); today.setHours(0, 0, 0, 0);

    orderedStudents.forEach((s, rowIndex) => {
        const displayPeriod = s.matchedPeriod || s.period;
        if (isGroupedView && displayPeriod !== lastGroupPeriod) {
            lastGroupPeriod = displayPeriod;
            html += `<tr class="table-primary"><td colspan="100%" class="fw-bold py-2 px-3"><i class="fas fa-users me-2"></i>Period ${escapeHtml(displayPeriod || 'Unassigned')}</td></tr>`;
        }

        const sGrades = grades[s.studentId] || {};
        // Only honor the view's course as an override if it's a real graded
        // course (has its own weight scheme) — a view like "All Intervention"
        // mixes students from different real courses, so each still needs
        // their own primary course's weights, not a shared one.
        const courseKey = (viewCourseKey && COURSE_WEIGHTS[viewCourseKey]) ? viewCourseKey : (periodToCourseKey(s.period) || 'CS');

        // Alternating row background for better readability
        const rowBgClass = rowIndex % 2 === 0 ? 'bg-white' : 'bg-light';
        
        let earned = 0, possible = 0, catEarned = {assignment:0, project_quiz:0, final:0, career:0}, catPossible = {assignment:0, project_quiz:0, final:0, career:0};

        // Every assignment counts toward the grade, shown on screen or not.
        gradedKeys.forEach(key => {
            // CS-only mastery exemption: once a student scores 80%+ on a
            // unit's exam, that unit's chapter classwork (cs_chN_*) is
            // exempt -- it exists to build toward mastery, which no longer
            // matters once the exam itself proves it. Pre-Test, Pre-Scale,
            // and timeclock entries are NEVER exempt. Mirrors
            // js/student/dashboard.js and server/gradeCalc.js -- this copy
            // previously exempted Unit#-Pre/Pre-Scale instead, the opposite
            // of what's wanted, and disagreed with the student's own
            // dashboard percentage as a result.
            // 12/11: only classwork with NO score is excused by the exam;
            // scored classwork always counts (a better test score can
            // never lower the grade). Same in server/gradeCalc.js.
            const isCsActivity = courseKey === 'CS' && /^cs_ch\d+_/.test(key);
            const csOwnKey = isCsActivity ? Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(key)) : null;
            const csOwn = csOwnKey ? sGrades[csOwnKey] : null;
            const csOwnScore = csOwn ? (typeof csOwn === 'object' ? csOwn.score : csOwn) : '';
            const csNoScore = csOwnScore === null || csOwnScore === undefined || csOwnScore === '';
            if (isCsActivity && csNoScore) {
                const chMatch = key.match(/^cs_ch(\d+)_/);
                const unit = chMatch ? unitForCsChapter(Number(chMatch[1])) : null;
                if (unit) {
                    const examKey = `Unit${unit}-Exam`;
                    const examFuzzy = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(examKey));
                    const examEntry = examFuzzy ? sGrades[examFuzzy] : null;
                    const examScore = examEntry ? (typeof examEntry === 'object' ? examEntry.score : examEntry) : null;
                    const examMax = (examEntry && typeof examEntry === 'object' && examEntry.max) ? Number(examEntry.max) : allAssignments[examKey]?.maxPoints;
                    if (examScore !== null && examScore !== undefined && examScore !== '' && examMax
                        && (Number(examScore) / examMax) >= 0.80) {
                        return;
                    }
                }
            }

            const fuzzyKey = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(key));
            const g = fuzzyKey ? sGrades[fuzzyKey] : null;
            const score = g ? (typeof g === 'object' ? g.score : g) : "";

            // Period-specific exemption check: If assignment has period due dates, and student's period has no due date, and student is ungraded
            const reg = allAssignments[key];
            const hasPeriodDueDates = reg?.periodDueDates && Object.values(reg.periodDueDates).some(d => d);
            const studentPeriodDueDate = reg?.periodDueDates?.[displayPeriod];
            const isPeriodExempt = hasPeriodDueDates && !studentPeriodDueDate && (score === "" || score === undefined);
            if (isPeriodExempt) return;

            // Excused work is fully excluded from both earned and possible,
            // regardless of due date -- previously this fell through to the
            // past-due zero-counting branch below once the due date passed,
            // silently counting an EX as a 0 against the denominator and
            // tanking the percentage for anyone with excused work.
            if (score === "EX") return;

            const hasScore = score !== undefined && score !== null && score !== "";
            if (!hasScore) {
                // A CS Activity is never counted as a punishing zero just for
                // being overdue -- it stays excluded (missing, not 0) until
                // either the student actually turns it in, or the unit exam
                // check above proves mastery some other way.
                if (isCsActivity) return;
                // Same treatment for a self/peer/auto-graded project milestone
                // (chapter_projects): it only gets a real score once an
                // evaluation actually runs (server/routes/projects.js), so a
                // due date passing before that happens stays excluded rather
                // than counting as a punishing zero. Matches
                // js/student/dashboard.js and server/gradeCalc.js.
                if (reg?.isProjectMilestone) return;
                // A turned-in WD chapter project waiting on self + peer
                // grading is PENDING, not a 0 (server/lib/csProjectGate.js).
                if (pendingProjects.has(`${s.studentId}::${key}`)) return;
                // Ungraded — only count it as a missed zero once its due date
                // has actually passed, so students aren't dinged for work
                // that isn't due yet. Matches js/student/dashboard.js.
                const effectiveDueDate = studentDue(studentPeriodDueDate || reg?.dueDate, key, s.studentId);
                const isPastDue = !!effectiveDueDate && new Date(effectiveDueDate + 'T00:00:00') < today;
                if (!isPastDue) return;
            }

            const num = hasScore ? Number(score) : 0;
            const max = (g && typeof g === 'object' && g.max) ? Number(g.max) : assignmentMap.get(key).maxPoints;
            earned += num; possible += max;
            const cat = getAssignmentCategory(key, courseKey, allAssignments[key]?.category);
            catEarned[cat] += num; catPossible[cat] += max;
        });

        const weights = COURSE_WEIGHTS[courseKey];
        let weighted = 0, weightSum = 0;
        Object.keys(catPossible).forEach(cat => { if(catPossible[cat]>0 && weights[cat] > 0){ weighted += (catEarned[cat]/catPossible[cat])*weights[cat]; weightSum += weights[cat]; }});
        let pct = weightSum > 0 ? Math.round((weighted/weightSum)*100) : (possible > 0 ? Math.round((earned/possible)*100) : 0);
        let letter = pct >= 90 ? 'A' : pct >= 80 ? 'B' : pct >= 70 ? 'C' : pct >= 60 ? 'D' : 'F';

// Alternating row background - gray/white pattern for readability
        const rowClass = rowIndex % 2 === 0 ? 'gradebook-row-even' : 'gradebook-row-odd';
const cellClass = rowIndex % 2 === 0 ? 'gradebook-cell-even' : 'gradebook-cell-odd';
        html += `<tr class="${rowClass}"><td class="sticky-col student-info-cell p-2 ${cellClass}" data-student-id="${s.studentId}" data-student-name="${escapeHtml(`${s.firstName} ${s.lastName}`)}" data-current-period="${escapeHtml(displayPeriod || '')}" title="${escapeHtml((privacyMode?'HIDDEN':s.displaySchoolId) + ' | ' + displayPeriod)} — right-click for options"><div><span class="fw-bold">${privacyMode?`Student ${rowIndex+1}`:`${s.lastName.toUpperCase()}, ${s.firstName}`}</span></div></td>`;
// Summary cells match row background
        if (showSummaryColumns) html += `<td class="text-center ${cellClass}">${earned.toFixed(2)}</td><td class="text-center ${cellClass}">${possible.toFixed(2)}</td><td class="text-center ${cellClass} text-primary fw-bold">${pct}%</td><td class="text-center border-right-heavy fw-bold ${cellClass}">${letter}</td>`;

        const stickerCount = (allStickers[s.studentId] || []).length;
        html += `<td class="text-center border-right-heavy ${cellClass}"><button type="button" class="btn btn-sm btn-outline-warning award-sticker-btn" data-student-id="${s.studentId}" title="Award a sticker">
            <i class="fas fa-star"></i>${stickerCount > 0 ? ` ${stickerCount}` : ''}</button></td>`;

        sortedKeys.forEach((key, colIndex) => {
            const fuzzyKey = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(key));
            const g = fuzzyKey ? sGrades[fuzzyKey] : null;
            const info = assignmentMap.get(key);
let score = "", display = '', bg = "";
            
            // Period-specific exemption check
            const reg = allAssignments[key];
            const hasPeriodDueDates = reg?.periodDueDates && Object.values(reg.periodDueDates).some(d => d);
            const studentPeriodDueDate = reg?.periodDueDates?.[displayPeriod];
            const isPeriodExempt = hasPeriodDueDates && !studentPeriodDueDate;

            if (g) {
                score = typeof g === 'object' ? g.score : g;
                if (score === "EX") display = '<span class="badge bg-secondary px-1 text-white shadow-sm">EX</span>';
                else {
                    display = formatScore(score, info.maxPoints);
                    const pct = Number(score) / info.maxPoints;
                    // Only exams get a score-based color: red under 60%,
                    // orange 60-70%, yellow 70-80%, nothing at 80%+ (also the
                    // mastery threshold that exempts a unit's chapter
                    // classwork). Matches "Exam" in either course's naming
                    // convention (Unit1-Exam, Final-Exam, WD-Ch1-Exam, ...).
                    // Every other assignment type (Pre-Test, Pre-Scale,
                    // classwork, worksheets...) gets no score-based
                    // highlight at all -- there used to be a flat "below 80%"
                    // yellow applied here regardless of assignment type,
                    // which is exactly what made some Unit#-Pre cells turn
                    // color for no reason anyone could explain from the
                    // score alone.
                    if (/Exam/i.test(key)) {
                        if (pct < 0.60) bg = "background-color: rgb(240, 155, 155);";
                        else if (pct < 0.70) bg = "background-color: rgb(245, 191, 137);";
                        else if (pct < 0.80) bg = "background-color: #FFF2CC;";
                    }
                    // A new/updated score not yet copied into IC takes visual
                    // priority over the low-score highlight above -- once
                    // marked entered, the cell falls back to whatever bg (if
                    // any) it would've had otherwise. Blue on purpose: red,
                    // orange, and yellow are all reserved for exam score
                    // quality now, and this is an unrelated workflow signal
                    // ("needs copying into IC"), not a score-quality one --
                    // reusing yellow here is exactly what made it ambiguous
                    // with the new 70-80% exam tier.
                    if (score !== "" && typeof g === 'object' && !g.enteredIC) bg = "background-color: rgb(174, 214, 241);";
                }
                // "L" corner badge = turned in/clocked in late, on every
                // graded cell, not just timeclock -- a raw score alone can't
                // tell a late-but-correct answer from an on-time-but-wrong
                // one, or a late-but-full-credit submission from an on-time
                // one. A TC- row uses onTime (bell-schedule-precise, set at
                // /timeclock/save); everything else compares the submission
                // date against the assignment's own due date -- same
                // due-date resolution (period-specific first) the past-due
                // "missing" check below already uses.
                if (score !== "EX" && typeof g === 'object') {
                    const isTcKey = key.startsWith('TC-');
                    let isLate = false;
                    if (isTcKey) {
                        isLate = g.onTime === 0;
                    } else {
                        const effectiveDueDate = studentDue(studentPeriodDueDate || reg?.dueDate, key, s.studentId);
                        const submittedDateStr = g.timestamp ? String(g.timestamp).split('T')[0].split(' ')[0] : null;
                        isLate = !!(effectiveDueDate && submittedDateStr && submittedDateStr > effectiveDueDate);
                    }
                    if (isLate) {
                        display += `<span class="late-badge" title="${isTcKey ? 'Clocked in late' : 'Turned in late'}" style="position:absolute;top:1px;right:2px;font-size:.6rem;font-weight:800;color:#fff;background:#dc3545;border-radius:3px;padding:0 3px;line-height:1.3;">L</span>`;
                        bg += 'position:relative;';
                    }
                }
            } else {
                if (isPeriodExempt) {
                    display = '<span class="badge bg-secondary px-1 text-white shadow-sm">EX</span>';
                } else {
                    let isTC = key.match(/TC-(?:In|Out)\s+(\d{1,2}\/\d{1,2})/i);
                    if (isTC && !isStudentScheduledOn(displayPeriod, isTC[1])) display = '<span class="badge bg-secondary px-1 text-white shadow-sm">EX</span>';
                    else {
                        // CS-only mastery exemption: once a student scores
                        // 80%+ on a unit's exam, that unit's chapter classwork
                        // is exempt -- shown with the same EX badge a teacher
                        // would type manually, so it reads identically to any
                        // other exemption and is obviously safe to skip when
                        // copying grades into IC. Never applies to Pre-Test,
                        // Pre-Scale, or timeclock entries (those aren't
                        // cs_chN_* keys, so the regex below can't match them).
                        const chMatch = key.match(/^cs_ch(\d+)_/);
                        const unit = chMatch ? unitForCsChapter(Number(chMatch[1])) : null;
                        let masteryExempt = false;
                        if (unit) {
                            const examEntry = sGrades[`Unit${unit}-Exam`];
                            const examScore = examEntry ? (typeof examEntry === 'object' ? examEntry.score : examEntry) : null;
                            const examMax = allAssignments[`Unit${unit}-Exam`]?.maxPoints;
                            if (examScore !== null && examScore !== undefined && examScore !== '' && examMax
                                && (Number(examScore) / examMax) >= 0.80) {
                                display = '<span class="badge bg-secondary px-1 text-white shadow-sm">EX</span>';
                                masteryExempt = true;
                            }
                        }
                        // Didn't reach 80% on the unit exam (or hasn't taken
                        // it yet) and hasn't turned the activity in -- a CS
                        // Activity stays a plain blank cell regardless of due
                        // date, same as the student's own dashboard/percentage
                        // no longer counting it as a zero. It only stops being
                        // "missing" once real evidence exists (a submission,
                        // or the exam proving mastery above).
                        //
                        // Every other assignment, in every course -- labs,
                        // milestones, tests, career-readiness items -- gets
                        // flagged the moment its due date passes with nothing
                        // recorded: a red "M" plus a red cell background, so
                        // it can't be missed scanning a full row. This is the
                        // general rule the CS Activity exemption above is the
                        // one deliberate carve-out from, not the other way
                        // around.
                        // A self/peer/auto-graded project milestone
                        // (chapter_projects) only gets a real score once an
                        // evaluation actually runs -- a due date passing
                        // before that isn't "missing" the way a lab or exam
                        // is, so it stays a plain blank cell instead of a red
                        // M. Matches the row-summary calc above and
                        // js/student/dashboard.js / server/gradeCalc.js.
                        if (pendingProjects.has(`${s.studentId}::${key}`)) {
                            display = '<span class="badge bg-warning text-dark px-1 shadow-sm" title="Needs an uploaded file AND a confirmed peer review before the grade posts">PENDING</span>';
                        } else if (!unit && !reg?.isProjectMilestone) {
                            const effectiveDueDate = studentDue(studentPeriodDueDate || reg?.dueDate, key, s.studentId);
                            const isPastDue = !!effectiveDueDate && new Date(effectiveDueDate + 'T00:00:00') < today;
                            if (isPastDue) {
                                display = '<span class="text-danger fw-bold" title="Missing">M</span>';
                                bg = "background-color: rgb(240, 155, 155);";
                            }
                        }
                    }
                }
            }

            // If this column has a companion raw-accuracy exam_id ("{key}-Score",
            // e.g. a diagnostic's real performance behind its flat completion
            // credit), surface it as a small clickable on-cell marker -- checked
            // against allAssignments (every known exam_id) rather than just this
            // student's own sGrades, so the marker still appears -- as an empty
            // "+" -- when the real score was never recorded at all, giving a way
            // to enter it that isn't otherwise on this page.
            const rawKey = Object.keys(allAssignments).find(k => cleanKey(k) === cleanKey(key + '-Score'));
            if (rawKey) {
                const rawSGradeKey = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(rawKey));
                const raw = rawSGradeKey ? sGrades[rawSGradeKey] : null;
                const rawScore = raw ? (typeof raw === 'object' ? raw.score : raw) : '';
                const rawMax = (raw && typeof raw === 'object' && raw.max) ? raw.max : (allAssignments[rawKey]?.maxPoints || '');
                const hasRaw = rawScore !== '' && rawScore !== undefined && rawScore !== null;
                const rawPct = (hasRaw && rawMax) ? Math.round((Number(rawScore) / Number(rawMax)) * 100) : '';
                const markerLabel = hasRaw ? `${rawScore}${rawMax ? '/' + rawMax : ''}` : '+';
                const markerTitle = hasRaw
                    ? `Actual score: ${rawScore}${rawMax ? '/' + rawMax : ''}${rawPct !== '' ? ' (' + rawPct + '%)' : ''} -- click to edit`
                    : 'Click to record the actual score earned';
                display += `<sup class="raw-score-marker text-muted ms-1" style="font-size:0.6em;cursor:pointer;text-decoration:underline dotted;${hasRaw ? '' : 'opacity:.5;'}" title="${markerTitle}" data-raw-key="${rawKey}" data-raw-score="${hasRaw ? rawScore : ''}" data-raw-max="${rawMax}" data-student-id="${s.studentId}">${markerLabel}</sup>`;
            }

            // Hover a test cell for its attempts; a small ×N means it was taken N times.
            let cellTitle = '';
            if (isTestColumn(key)) {
                const atts = attemptsFor(s.studentId, key);
                if (atts.length) {
                    cellTitle = atts.map((a, n) => `${ordinal(n + 1)} try ${fmtTaken(a[2])}: ${attemptScore(a)}`).join('\n');
                    if (atts.length > 1) display += `<sup class="retake-marker text-muted ms-1" style="font-size:0.6em;">×${atts.length}</sup>`;
                }
            }
            html += `<td class="grade-cell text-center border-end" style="${bg}"${cellTitle ? ` title="${escapeHtml(cellTitle)}"` : ''} data-student-id="${s.studentId}" data-assignment="${key}" data-current-score="${score}" data-current-max="${info.maxPoints}" data-row-index="${rowIndex}" data-col-index="${colIndex}">${display}</td>`;
        });
        html += '</tr>';
    });
    tbody.innerHTML = html;
    stickCalcRows(thead);

    lastOrderedStudents = orderedStudents;
    lastGrades = grades;
    fitGradebookPane();
    lastSortedKeys = sortedKeys;

    const tooltipTriggerList = [].slice.call(document.querySelectorAll('[data-bs-toggle="tooltip"]'));
    tooltipTriggerList.map(function (tooltipTriggerEl) { return new bootstrap.Tooltip(tooltipTriggerEl); });
}

// The grade table's box is as tall as the window (teacher 12/16: keep the box
// large, about 20 students; she scrolls the page to see the rest), even though
// #gbMain is drawn at 80% (css/teacher-gradebook.css) and the teacher may also
// use per-page zoom (js/page-zoom.js): divide the window height by both scales.
// The menu bar (#nav-placeholder) stays at the top; the yellow Save Changes bar sits
// under it when it shows; #gbHeader (title, filters, buttons) sticks under both.
function fitGradebookPane() {
    const pane = document.querySelector('.gradebook-container .table-responsive');
    if (!pane) return;
    const main = document.getElementById('gbMain');
    const scale = (main && parseFloat(getComputedStyle(main).zoom)) || 1;
    const pageZoom = parseFloat(document.documentElement.style.zoom) || 1;
    pane.style.maxHeight = Math.max(300, (window.innerHeight - 4) / (scale * pageZoom)) + 'px';
    const nav = document.getElementById('nav-placeholder');
    const bar = document.getElementById('pendingChangesBar');
    const header = document.getElementById('gbHeader');
    const navH = nav ? nav.getBoundingClientRect().height : 0;
    const barH = bar ? bar.getBoundingClientRect().height : 0;
    if (bar) bar.style.top = (navH / pageZoom) + 'px';
    if (header) header.style.top = ((navH + barH) / (scale * pageZoom)) + 'px';
}
window.addEventListener('resize', fitGradebookPane);
window.addEventListener('DOMContentLoaded', fitGradebookPane);
new MutationObserver(fitGradebookPane).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
if (window.ResizeObserver) {
    // The menu bar fills in after load, and the Save Changes bar comes and goes.
    const ro = new ResizeObserver(() => fitGradebookPane());
    ['nav-placeholder', 'pendingChangesBar', 'gbHeader'].forEach(id => { const el = document.getElementById(id); if (el) ro.observe(el); });
}

// Pins the Due Date / Possible Points / Class Average rows directly beneath
// the sticky assignment-name header, so scrolling only moves student rows.
// Offsets are measured from the actual rendered heights (rather than
// hardcoded) since the header's row height varies with content.
function stickCalcRows(thead) {
    requestAnimationFrame(() => {
        const calcRows = document.querySelectorAll('#gradebookBody tr.calc-row');
        if (!thead || !calcRows.length) return;
        let top = thead.offsetHeight;
        calcRows.forEach((row, i) => {
            const isLast = i === calcRows.length - 1;
            row.querySelectorAll('td').forEach(td => {
                td.style.position = 'sticky';
                td.style.top = top + 'px';
                if (!td.classList.contains('sticky-col')) td.style.zIndex = 9;
                if (isLast) td.style.boxShadow = '0 0.125rem 0.25rem rgba(0,0,0,0.15)';
            });
            top += row.offsetHeight;
        });
    });
}

// ========================================================
// ANALYTICS & MODAL HANDLERS
// ========================================================
window.showAnalytics = function(dbKey, displayLabel) {
    let percents = [];
    let periodData = {};
    const periodVal = document.getElementById('periodFilter').value;
    let filtered = getFilteredStudents(periodVal, 'All');

    // The gradebook roster (getFilteredStudents) deliberately includes a
    // dual-enrolled student under every period/group they're actually in --
    // that's the student LIST, and it must keep showing them everywhere
    // they're really enrolled (reverted once already after removing them
    // broke that). But this stats popup is different: when a specific
    // period is picked, "mean/median/mastery for A1" should reflect A1's
    // own kids, not also fold in a CS-primary student's real score just
    // because they're additionally rostered into A1. getFilteredStudents
    // tags matchedPeriod with whichever period actually qualified a student
    // -- their own primary period when matched that way, or the additional
    // section when matched only through that -- so dropping anyone whose
    // matchedPeriod isn't their real primary period keeps the roster
    // untouched everywhere else while scoping just these stats to the
    // period's home students.
    if (periodVal !== 'All') {
        filtered = filtered.filter(s => s.matchedPeriod === s.period);
    }

    // Pre-assessments/diagnostics award flat completion credit for taking them
    // (e.g. always 15/15) and store the real diagnostic accuracy separately
    // under a "-Score" companion key. Analytics needs to answer "how much did
    // students already know before this unit," not "who clicked through the
    // quiz" -- so prefer the real "-Score" entry when one exists.
    //
    // Every student's own (score, max) pair comes straight off their actual
    // grade record and its matching exams.total_points -- never a guessed or
    // hardcoded point total. Because a quiz's question count can change over
    // time (older submissions may be out of a different total than newer
    // ones), raw scores from different totals aren't comparable, so each
    // student is normalized to a percentage before averaging -- that's what
    // stays correct "for all tests everywhere" regardless of how many
    // questions a given test currently has.
    filtered.forEach(s => {
        const sGrades = allGrades[s.studentId] || {};
        const fuzzyScoreKey = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(dbKey + '-Score'));
        const fuzzyKey = fuzzyScoreKey || Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(dbKey));
        const entry = fuzzyKey ? sGrades[fuzzyKey] : null;
        if (!entry || typeof entry !== 'object') return;
        const score = entry.score;
        const entryMax = Number(entry.max) || Number(allAssignments[fuzzyKey]?.maxPoints) || 0;
        if (score === "" || score === undefined || score === "EX" || isNaN(Number(score)) || !entryMax) return;
        const pct = (Number(score) / entryMax) * 100;
        percents.push(pct);
        if (!periodData[s.period]) periodData[s.period] = [];
        periodData[s.period].push(pct);
    });

    if (percents.length === 0) return alert("No scores to analyze.");
    percents.sort((a,b)=>a-b);
    const mean = (percents.reduce((a,b)=>a+b,0)/percents.length).toFixed(1);
    const mid = Math.floor(percents.length / 2);
    const median = (percents.length % 2 !== 0 ? percents[mid] : ((percents[mid-1]+percents[mid])/2)).toFixed(1);
    const pass = Math.round((percents.filter(p=>p>=80).length / percents.length)*100);

    // The column header itself stays abbreviated (abbreviateAssignmentName)
    // to fit the vertical gradebook layout, but the modal has room to show
    // the real, full assignment title from the exams table.
    document.getElementById('analyticsModalTitle').innerText = allAssignments[dbKey]?.title || displayLabel;
    document.getElementById('statMean').innerText = mean + '%';
    document.getElementById('statMedian').innerText = median + '%';
    document.getElementById('statPass').innerText = pass + "%";
    document.getElementById('masteryDescription').innerText = `Out of ${percents.length} attempts, ${pass}% reached Mastery (80%+).`;

    const ctx = document.getElementById('periodAnalyticsChart');
    if (window.analyticsChartInstance) window.analyticsChartInstance.destroy();
    window.analyticsChartInstance = new Chart(ctx, {
        type: 'bar',
        data: { labels: Object.keys(periodData).sort(), datasets: [{ label: 'Mean %', data: Object.keys(periodData).sort().map(p=>(periodData[p].reduce((a,b)=>a+b,0)/periodData[p].length).toFixed(1)), backgroundColor: 'rgba(54, 162, 235, 0.7)', borderRadius: 5 }] },
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, max: 100 } } }
    });
    getModal('analyticsModal').show();
};

// =========================================
// UNSAVED GRADE CHANGES
// Every cell edit used to POST /api/admin/save-grade the instant you
// tabbed/clicked away -- a typo landed in the real gradebook immediately,
// with no way back (confirmed live: the responses table just gets
// overwritten in place, nothing else keeps the old value). Edits now
// stage locally here and only actually save when Save Changes is
// clicked, so a mistake can be caught and discarded before it's real.
// =========================================
const pendingChanges = new Map(); // `${studentId}::${assignment}` -> { studentId, assignment, newScore, newMax, oldScore, oldMax, cellEl }

function renderGradeCellValue(cell, val, max) {
    if (val === "EX") cell.innerHTML = '<span class="badge bg-secondary px-1 text-white shadow-sm">EX</span>';
    else if (val === "" || val === undefined || val === null) cell.innerHTML = '<span class="text-danger small fw-bold">MISSING</span>';
    else cell.innerHTML = formatScore(val, max);
}

function updatePendingChangesBar() {
    const bar = document.getElementById('pendingChangesBar');
    const countEl = document.getElementById('pendingChangesCount');
    if (!bar || !countEl) return;
    if (pendingChanges.size === 0) {
        bar.classList.add('d-none');
    } else {
        bar.classList.remove('d-none');
        countEl.textContent = `${pendingChanges.size} unsaved change${pendingChanges.size === 1 ? '' : 's'}`;
    }
}

async function commitPendingChanges() {
    if (pendingChanges.size === 0) return;
    const btn = document.getElementById('savePendingBtn');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Saving...';

    const byStudent = new Map();
    pendingChanges.forEach(ch => {
        if (!byStudent.has(ch.studentId)) byStudent.set(ch.studentId, {});
        byStudent.get(ch.studentId)[ch.assignment] = { score: ch.newScore, max: ch.newMax };
    });
    const batch = [...byStudent.entries()].map(([studentId, updates]) => ({ studentId, updates }));

    try {
        const res = await fetch('/api/admin/batch-update-grades', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ batch })
        });
        if (!res.ok) throw new Error(`Server returned ${res.status}`);
        pendingChanges.forEach(ch => {
            if (!allGrades[ch.studentId]) allGrades[ch.studentId] = {};
            allGrades[ch.studentId][ch.assignment] = { score: ch.newScore, max: ch.newMax, timestamp: new Date().toISOString() };
            ch.cellEl.classList.remove('pending-change');
        });
        pendingChanges.clear();
        updatePendingChangesBar();
        applyFiltersAndRender(); // now safe/worthwhile -- averages etc. should reflect the just-saved data
    } catch (e) {
        console.error('Batch save failed:', e);
        alert("Couldn't save changes -- please try again. Your edits are still here, nothing was lost.");
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}

function discardPendingChanges() {
    if (pendingChanges.size === 0) return;
    if (!confirm(`Discard ${pendingChanges.size} unsaved change${pendingChanges.size === 1 ? '' : 's'}? This cannot be undone.`)) return;
    pendingChanges.forEach(ch => {
        ch.cellEl.classList.remove('pending-change');
        if (ch.type === 'raw') {
            ch.cellEl.dataset.rawScore = ch.oldScore;
            ch.cellEl.textContent = (ch.oldScore === "" || ch.oldScore === null || ch.oldScore === undefined) ? '+' : `${ch.oldScore}${ch.oldMax ? '/' + ch.oldMax : ''}`;
            ch.cellEl.style.opacity = (ch.oldScore === "" || ch.oldScore === null || ch.oldScore === undefined) ? '.5' : '1';
        } else {
            ch.cellEl.dataset.currentScore = ch.oldScore;
            renderGradeCellValue(ch.cellEl, ch.oldScore, ch.oldMax);
        }
    });
    pendingChanges.clear();
    updatePendingChangesBar();
}

document.getElementById('savePendingBtn')?.addEventListener('click', commitPendingChanges);
document.getElementById('discardPendingBtn')?.addEventListener('click', discardPendingChanges);

window.addEventListener('beforeunload', (e) => {
    if (pendingChanges.size > 0) {
        e.preventDefault();
        e.returnValue = 'You have unsaved grade changes. Leave anyway?';
        return e.returnValue;
    }
});

document.addEventListener('click', (e) => {
    const target = e.target;
    if (target.closest('#btnTogglePrivacy')) { privacyMode = !privacyMode; applyFiltersAndRender(); return; }
    if (target.closest('.analytics-trigger')) { const t = target.closest('.analytics-trigger'); showAnalytics(t.dataset.assignment, t.innerText); return; }

    if (target.closest('.test-history-btn')) { showTestHistory(target.closest('.test-history-btn').dataset.assignment); return; }

    if (target.closest('.mark-ic-col-btn')) {
        markColumnEnteredIc(target.closest('.mark-ic-col-btn').dataset.assignment);
        return;
    }

    if (target.closest('.copy-scores-btn')) {
        const btn = target.closest('.copy-scores-btn');
        const key = btn.dataset.assignment;
        // Same lookup the Class Average row already uses (fuzzy-matched via
        // cleanKey, since a score can be stored under a slightly different
        // key spelling than the column header) -- keeps "what gets copied"
        // consistent with "what the gradebook already shows as this
        // student's score for this test."
        const scores = lastOrderedStudents.map(s => {
            const sGrades = lastGrades[s.studentId] || {};
            const matchKey = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(key));
            const g = matchKey ? sGrades[matchKey] : null;
            const score = g ? (typeof g === 'object' ? g.score : g) : '';
            return score === undefined || score === null ? '' : String(score);
        });
        navigator.clipboard.writeText(scores.join('\n')).then(() => {
            const original = btn.className;
            btn.className = 'fas fa-check text-success x-small';
            setTimeout(() => { btn.className = original; }, 1500);
        }).catch(() => alert('Could not copy to clipboard. Try again.'));
        return;
    }

    if (target.closest('.edit-col-btn')) {
        const key = target.closest('.edit-col-btn').dataset.assignment;
        document.getElementById('editColOldName').value = key;
        // Strip both the "[100 pts]" suffix and, if this row is one course
        // of a multi-course set (see saveAddCol), its "(WD2)"-style course
        // suffix -- the teacher should see and edit the plain assignment
        // name either way, not the internal per-course exam_id.
        document.getElementById('editColNewName').value = key
            .replace(/\s*[\[\(]\d+\s*pts?[\]\)]/i, '')
            .replace(/\s*\((?:WD1|WD2|AS|CS)\)\s*$/i, '');
        // The catalog's real point value first: WD's pre-assessment ids still
        // say "[15 pts]" even though they're worth 10, so parsing the name
        // alone pre-filled 15 and one Save quietly made the column 15.
        document.getElementById('editColNewPts').value = allAssignments[key]?.maxPoints ?? parseAssignmentInfo(key).maxPoints;
        document.getElementById('editColDueDate').value = allAssignments[key]?.dueDate || "";
        document.getElementById('editColInstructions').value = allAssignments[key]?.instructions || "";
        // targetCourse holds the raw DB course_id (e.g. '10003GS') -- map it
        // back to the short code and check only that box. Any OTHER courses
        // this same assignment already exists under (sibling rows from a
        // multi-course create) aren't detectable from this one row alone,
        // so they're intentionally left unchecked here -- checking them
        // again would just re-save that sibling unchanged, harmless, but
        // there's no reliable way to know they exist without asking the
        // teacher, so this only ever pre-checks what THIS row actually is.
        const rawTarget = allAssignments[key]?.targetCourse;
        const courseCodeMap = { '05254G1S': 'WD1', '05254G2S': 'WD2', '10003GS': 'CS', '05254ES': 'AS', '05254EF-201': 'AS' };
        const currentCourse = courseCodeMap[rawTarget] || rawTarget || 'All';
        document.querySelectorAll('.editcol-course-check').forEach(cb => cb.checked = (cb.value === currentCourse));
        renderPeriodDateInputs('editColPeriodDates', allAssignments[key]?.periodDueDates || {}, 'primary');
        getModal('editColModal').show();
        return;
    }
    
    if (target.closest('.delete-col-btn')) {
        const key = target.closest('.delete-col-btn').dataset.assignment;
        document.getElementById('deleteColName').innerText = key;
        document.getElementById('deleteColTarget').value = key;
        getModal('deleteColModal').show();
        return;
    }

    if (target.closest('.award-sticker-btn')) {
        openStickerModal(target.closest('.award-sticker-btn').dataset.studentId);
        return;
    }

    const rawMarker = target.closest('.raw-score-marker');
    if (rawMarker) {
        const studentId = rawMarker.dataset.studentId;
        const rawKey = rawMarker.dataset.rawKey;
        const currentRaw = rawMarker.dataset.rawScore;
        const currentRawMax = rawMarker.dataset.rawMax;
        const input = prompt(`Actual score earned${currentRawMax ? ' (out of ' + currentRawMax + ')' : ''} for ${rawKey}:`, currentRaw || '');
        if (input === null) return;
        const val = input.trim();
        const final = val === "" ? "" : Number(val);
        if (val !== "" && isNaN(final)) { alert('Enter a number.'); return; }

        const pendingKey = `${studentId}::${rawKey}`;
        const existing = pendingChanges.get(pendingKey);
        const trueOriginalScore = existing ? existing.oldScore : (currentRaw || "");
        const trueOriginalMax = existing ? existing.oldMax : (Number(currentRawMax) || 0);

        if (String(final) === String(trueOriginalScore)) {
            pendingChanges.delete(pendingKey);
        } else {
            pendingChanges.set(pendingKey, {
                studentId, assignment: rawKey, newScore: final, newMax: Number(currentRawMax) || trueOriginalMax,
                oldScore: trueOriginalScore, oldMax: trueOriginalMax, cellEl: rawMarker, type: 'raw'
            });
        }
        rawMarker.dataset.rawScore = final;
        rawMarker.textContent = final === "" ? '+' : `${final}${currentRawMax ? '/' + currentRawMax : ''}`;
        rawMarker.style.opacity = final === "" ? '.5' : '1';
        rawMarker.classList.toggle('pending-change', pendingChanges.has(pendingKey));
        updatePendingChangesBar();
        return;
    }

    const cell = target.closest('.grade-cell');
    if (cell && !target.classList.contains('inline-edit-input')) {
        if (cell.querySelector('input')) return;
        const studentId = cell.dataset.studentId, assignment = cell.dataset.assignment;
        const currentScore = cell.dataset.currentScore, currentMax = cell.dataset.currentMax;
        const rowIndex = parseInt(cell.dataset.rowIndex), colIndex = parseInt(cell.dataset.colIndex);

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'form-control inline-edit-input text-center fw-bold border-warning shadow-sm';
        input.style.height = '24px';
        input.placeholder = 'pts';
        input.title = `Type points (out of ${currentMax})`;
        input.value = (currentScore === "MISSING" || !currentScore) ? "" : currentScore;
        cell.innerHTML = ''; cell.appendChild(input); input.focus();

        let isSaving = false;
        const save = () => {
            if (isSaving) return; isSaving = true;
            const val = input.value.trim().toUpperCase();
            let final = val === "EX" ? "EX" : (val === "" ? "" : Number(val));
            if (val !== "" && val !== "EX" && isNaN(final)) { renderGradeCellValue(cell, currentScore, currentMax); return; }

            if (String(final) !== String(currentScore)) {
                // Stage the change locally instead of saving immediately --
                // nothing reaches the real gradebook until Save Changes is
                // clicked, so a typo here is a non-event, not a scare.
                const key = `${studentId}::${assignment}`;
                const existing = pendingChanges.get(key);
                const trueOriginalScore = existing ? existing.oldScore : currentScore;
                const trueOriginalMax = existing ? existing.oldMax : Number(currentMax);

                if (String(final) === String(trueOriginalScore)) {
                    // Edited back to the original value -- no longer a real change
                    pendingChanges.delete(key);
                    cell.classList.remove('pending-change');
                } else {
                    pendingChanges.set(key, {
                        studentId, assignment, newScore: final, newMax: Number(currentMax),
                        oldScore: trueOriginalScore, oldMax: trueOriginalMax, cellEl: cell
                    });
                    cell.classList.add('pending-change');
                }
                cell.dataset.currentScore = final;
                renderGradeCellValue(cell, final, currentMax);
                updatePendingChangesBar();
            } else renderGradeCellValue(cell, currentScore, currentMax);
        };

        const nav = (rd, cd) => {
            const next = document.querySelector(`.grade-cell[data-row-index="${rowIndex + rd}"][data-col-index="${colIndex + cd}"]`);
            if (next) next.click();
        };

        input.onblur = () => save();
        input.onkeydown = (e) => {
            if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.keyCode === 13) { 
                e.preventDefault(); save(); setTimeout(() => nav(1, 0), 40); 
            } else if (e.key === 'Tab') { 
                e.preventDefault(); save(); setTimeout(() => nav(0, e.shiftKey ? -1 : 1), 40); 
            } else if (e.key === 'ArrowDown') { e.preventDefault(); save(); setTimeout(() => nav(1, 0), 40); 
            } else if (e.key === 'ArrowUp') { e.preventDefault(); save(); setTimeout(() => nav(-1, 0), 40); 
            } else if (e.key === 'Escape') { isSaving = true; renderGradeCellValue(cell, currentScore, currentMax); }
        };
    }
});

// Test history window (clock icon on a test column): for every student in the
// current view, the first date taken, each attempt's date and score, and the
// last date taken; plus the first date the test was given in each period.
function showTestHistory(key) {
    const max = allAssignments[key]?.maxPoints;
    const rows = lastOrderedStudents.map((s, i) => {
        const sGrades = lastGrades[s.studentId] || {};
        const gk = Object.keys(sGrades).find(k => cleanKey(k) === cleanKey(key));
        const g = gk ? sGrades[gk] : null;
        return {
            name: privacyMode ? `Student ${i + 1}` : `${s.lastName.toUpperCase()}, ${s.firstName}`,
            period: s.matchedPeriod || s.period || '',
            atts: attemptsFor(s.studentId, key),
            best: g ? (typeof g === 'object' ? g.score : g) : ''
        };
    });
    const firstByPeriod = {};
    rows.forEach(r => {
        if (!r.atts.length) return;
        const d = r.atts[0][2];
        if (!firstByPeriod[r.period] || d < firstByPeriod[r.period]) firstByPeriod[r.period] = d;
    });
    const given = Object.keys(firstByPeriod).sort()
        .map(p => `<span class="badge bg-light text-dark border me-1">${escapeHtml(p)}: ${fmtTaken(firstByPeriod[p])}</span>`).join('') || '<span class="text-muted">No one in this view has taken it yet.</span>';
    const taken = rows.filter(r => r.atts.length).length;
    const retook = rows.filter(r => r.atts.length > 1).length;

    const body = rows.map(r => {
        if (!r.atts.length) return `<tr class="text-muted"><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.period)}</td><td colspan="4">Not taken yet</td><td class="text-center">${r.best === '' ? '' : escapeHtml(String(r.best))}</td></tr>`;
        const list = r.atts.map((a, n) => {
            const pct = (a[0] !== null && a[1]) ? a[0] / a[1] : null;
            const color = pct === null ? '' : pct >= 0.8 ? 'text-success' : pct >= 0.6 ? 'text-warning-emphasis' : 'text-danger';
            return `<div class="text-nowrap"><b>${ordinal(n + 1)}</b> ${fmtTaken(a[2], true)} · <span class="fw-bold ${color}">${attemptScore(a)}</span></div>`;
        }).join('');
        const last = r.atts.length > 1 ? fmtTaken(r.atts[r.atts.length - 1][2]) : '<span class="text-muted">No retake</span>';
        return `<tr><td class="fw-bold">${escapeHtml(r.name)}</td><td>${escapeHtml(r.period)}</td><td class="text-center">${r.atts.length}</td><td>${fmtTaken(r.atts[0][2])}</td><td>${list}</td><td>${last}</td><td class="text-center fw-bold">${r.best === '' ? '' : escapeHtml(String(r.best))}${(max && r.best !== '' && !isNaN(Number(r.best))) ? `<span class="text-muted fw-normal">/${max}</span>` : ''}</td></tr>`;
    }).join('');

    let modal = document.getElementById('testHistoryModal');
    if (!modal) {
        document.body.insertAdjacentHTML('beforeend', `
        <div class="modal fade" id="testHistoryModal" tabindex="-1" aria-hidden="true"><div class="modal-dialog modal-xl modal-dialog-scrollable"><div class="modal-content">
            <div class="modal-header"><h5 class="modal-title fw-bold" id="testHistoryTitle"></h5><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>
            <div class="modal-body" id="testHistoryBody"></div>
            <div class="modal-footer"><button type="button" class="btn btn-outline-primary btn-sm fw-bold" id="testHistoryCopy"><i class="fas fa-copy me-1"></i>Copy for a spreadsheet</button><button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Close</button></div>
        </div></div></div>`);
        modal = document.getElementById('testHistoryModal');
    }
    document.getElementById('testHistoryTitle').textContent = `Test history · ${displayTitle(key)}`;
    document.getElementById('testHistoryBody').innerHTML = `
        <p class="mb-1"><b>First given:</b> ${given}</p>
        <p class="small text-muted mb-3">${taken} of ${rows.length} students in this view have taken it; ${retook} retook it. Dates are when each student submitted. The gradebook keeps each student's best score.</p>
        <div class="table-responsive"><table class="table table-sm table-striped align-middle small mb-0">
            <thead class="table-light"><tr><th>Student</th><th>Period</th><th class="text-center">Tries</th><th>First taken</th><th>Every attempt (date · score)</th><th>Last taken</th><th class="text-center">In gradebook</th></tr></thead>
            <tbody>${body}</tbody></table></div>`;

    // Tab-separated, one row per student, one date + score pair per attempt.
    const most = Math.max(1, ...rows.map(r => r.atts.length));
    const head = ['Student', 'Period', 'Tries', 'First taken', 'Last taken', 'In gradebook'];
    for (let n = 1; n <= most; n++) head.push(`Try ${n} date`, `Try ${n} score`);
    const tsv = [head.join('\t'), ...rows.map(r => {
        const cols = [r.name, r.period, r.atts.length, r.atts.length ? fmtTaken(r.atts[0][2]) : 'Not taken',
            r.atts.length > 1 ? fmtTaken(r.atts[r.atts.length - 1][2]) : '', r.best];
        r.atts.forEach(a => cols.push(fmtTaken(a[2], true), a[0] === null ? '' : `${a[0]}/${a[1] ?? ''}`));
        return cols.join('\t');
    })].join('\n');
    document.getElementById('testHistoryCopy').onclick = (e) => {
        const btn = e.currentTarget;
        navigator.clipboard.writeText(tsv).then(() => {
            const html = btn.innerHTML; btn.innerHTML = '<i class="fas fa-check me-1"></i>Copied';
            setTimeout(() => { btn.innerHTML = html; }, 1500);
        }).catch(() => alert('Could not copy to clipboard. Try again.'));
    };
    bootstrap.Modal.getOrCreateInstance(modal).show();
}

async function saveAddCol() {
    const name = document.getElementById('addColName').value.trim();
    const pts = Number(document.getElementById('addColPts').value) || 100;
    const date = document.getElementById('addColDueDate').value;
    const inst = document.getElementById('addColInstructions').value;

    if (!name) return alert("Name required");

    // exams.course_id is a single FK column (one row can't belong to two
    // courses at once), so "assign to Web 2 AND AS" creates one exam row
    // per selected course instead of trying to cram both into one column.
    // Each shares the same base name/points/due date and only differs by
    // its course suffix, so they read as the same assignment everywhere a
    // teacher actually looks at them (they're just filtered to different
    // period views, same as any other assignment). Picking only one course
    // (or "All") behaves exactly as before -- no suffix, one row.
    const checked = [...document.querySelectorAll('.addcol-course-check:checked')].map(cb => cb.value);
    const courses = checked.length ? checked : ['All'];

    const periodDates = {};
    document.querySelectorAll('#addColPeriodDates .period-due-date-input').forEach(i => periodDates[i.dataset.period] = i.value);

    // Map visible track types back to database state code keys to satisfy relational constraints
    const dbCourseMap = {
        'WD1': '05254G1S',
        'WD2': '05254G2S',
        'CS':  '10003GS',
        'AS':  '05254EF-201',
        'All': '05254G1S'
    };

    const isMulti = courses.length > 1 && !courses.includes('All');
    try {
        for (const course of courses) {
            const dbCourseId = dbCourseMap[course] || '05254G1S';
            const finalName = isMulti ? `${name} (${course}) [${pts} pts]` : `${name} [${pts} pts]`;
            await fetch('/api/admin/save-assignment', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ exam_id: finalName, title: isMulti ? `${name} (${course})` : name, total_points: pts, due_date: date || null, instructions: inst, course_id: dbCourseId })
            });
            allAssignments[finalName] = { maxPoints: pts, dueDate: date, instructions: inst, targetCourse: dbCourseId, periodDueDates: periodDates };
        }
        updateCategoryDropdown();
        applyFiltersAndRender();
        getModal('addColModal').hide();
    } catch (err) { alert("Failed to save new column."); }
}

async function saveColEdit() {
    const old = document.getElementById('editColOldName').value;
    const name = document.getElementById('editColNewName').value.trim();
    const pts = Number(document.getElementById('editColNewPts').value) || 100;
    const date = document.getElementById('editColDueDate').value;
    const inst = document.getElementById('editColInstructions').value;

    const periodDates = {};
    document.querySelectorAll('#editColPeriodDates .period-due-date-input').forEach(i => periodDates[i.dataset.period] = i.value);

    const dbCourseMap = {
        'WD1': '05254G1S',
        'WD2': '05254G2S',
        'CS':  '10003GS',
        'AS':  '05254EF-201',
        'All': '05254G1S'
    };
    const courseCodeMap = { '05254G1S': 'WD1', '05254G2S': 'WD2', '10003GS': 'CS', '05254ES': 'AS', '05254EF-201': 'AS' };

    const checked = [...document.querySelectorAll('.editcol-course-check:checked')].map(cb => cb.value);
    const courses = checked.length ? checked : ['All'];
    const isMulti = courses.length > 1 && !courses.includes('All');

    // The row being edited belongs to one real course today -- if that
    // course is still checked, it keeps being THAT row (renamed/updated in
    // place, existing student scores follow via edit-assignment). Any other
    // checked course is purely additive: a new sibling row, same as
    // Create's saveAddCol, never touching scores that already exist
    // elsewhere. Nothing checked here is ever deleted.
    const originalCourse = courseCodeMap[allAssignments[old]?.targetCourse] || allAssignments[old]?.targetCourse || 'All';
    const primaryCourse = courses.includes(originalCourse) ? originalCourse : courses[0];

    try {
        for (const course of courses) {
            const dbCourseId = dbCourseMap[course] || '05254G1S';
            const finalName = isMulti ? `${name} (${course}) [${pts} pts]` : `${name} [${pts} pts]`;
            const finalTitle = isMulti ? `${name} (${course})` : name;

            if (course === primaryCourse) {
                await fetch('/api/admin/edit-assignment', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({ old_exam_id: old, exam_id: finalName, title: finalTitle, total_points: pts, due_date: date || null, instructions: inst, course_id: dbCourseId })
                });
                delete allAssignments[old];
                Object.keys(allGrades).forEach(sId => {
                    if (allGrades[sId][old]) {
                        allGrades[sId][finalName] = allGrades[sId][old];
                        delete allGrades[sId][old];
                    }
                });
            } else {
                await fetch('/api/admin/save-assignment', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({ exam_id: finalName, title: finalTitle, total_points: pts, due_date: date || null, instructions: inst, course_id: dbCourseId })
                });
            }
            allAssignments[finalName] = { maxPoints: pts, dueDate: date, periodDueDates: periodDates, instructions: inst, targetCourse: dbCourseId };
        }
        updateCategoryDropdown();
        applyFiltersAndRender();
        getModal('editColModal').hide();
    } catch (err) { alert("Failed to save edits."); }
}

async function confirmDeleteCol() {
    const target = document.getElementById('deleteColTarget').value;
    try {
        await fetch('/api/admin/delete-assignment', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ exam_id: target })
        });
        
        delete allAssignments[target];
        applyFiltersAndRender();
        getModal('deleteColModal').hide();
    } catch (err) { alert("Failed to delete column."); }
}
