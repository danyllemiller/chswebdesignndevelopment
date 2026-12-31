// js/admin/payroll.js
/**
 * Master Payroll & Timeclock Dashboard
 * Uses MariaDB API + auth-guard.js for authentication.
 */

// ============================================================================
// CONSTANTS
// ============================================================================
const PAY_SCALES = {
    "Intern": 15.00,
    "Junior Developer": 20.00,
    "Web Developer": 35.00,
    "Senior Developer": 45.00,
    "Project Manager": 50.00,
    "UI/UX Designer": 38.52
};
const DEFAULT_ROLE = "Web Developer";
// On-time bonus a punch: $5, $10 from the 1/1/2027 paycheck on (server/lib/workWeek.js onTimeBonusFor)
const onTimeBonusFor = d => (String(d || '').slice(0, 10) >= '2027-01-01' ? 10 : 5);
// 5 Star points mirror server/routes/paystubs.js: floor(WD-only NET pay / 10),
// where net = gross minus 10% fed + 6.2% SS + 1.45% Medicare. Only Web Design
// (A1/B2) shifts earn them; CS shifts never do. Final points are set on payday.
const NET_PAY_RATE = 1 - (0.10 + 0.062 + 0.0145);
// From the first 40-hour paycheck (pay periods from 1/1/2027) a point is $100 of take-home, not $10
const starDivisor = d => (String(d || '').slice(0, 10) >= '2027-01-01' ? 100 : 10);
const STAR_SECTION_IDS = new Set(['A1', 'B2']);
const isStarShift = (sectionId) => STAR_SECTION_IDS.has(String(sectionId || '').replace(/^AS-/, ''));

// ============================================================================
// AUTH GUARD (MariaDB / auth-guard.js)
// ============================================================================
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

// ============================================================================
// CALENDAR CONFIG (MariaDB API)
// ============================================================================
let calendarConfig = null;

const defaultCalendarConfig = {
    termStart: "2025-08-01",
    termEnd: "2026-06-15",
    weeklyRoutine: {
        "1": "A", "2": "B", "3": "A", "4": "B", "5": "A"
    },
    exceptions: {
        A: [], B: [], A_MIN: [], B_MIN: [], OFF: []
    },
    bellTimes: {
        REGULAR: {
            "1_2": { start: "07:35", end: "09:00" },
            "3_4": { start: "09:10", end: "10:35" },
            "5_6": { start: "11:10", end: "12:35" },
            "7_8": { start: "12:42", end: "14:07" }
        },
        MINIMUM: {
            "1_2": { start: "07:35", end: "08:27" },
            "3_4": { start: "08:33", end: "09:25" },
            "5_6": { start: "09:50", end: "10:42" },
            "7_8": { start: "10:48", end: "11:40" }
        }
    }
};

async function loadCalendarConfig() {
    try {
        const res = await fetch('/api/admin/calendar-settings');
        if (res.ok) {
            calendarConfig = migrateCalendarConfig(await res.json());
        } else {
            calendarConfig = { ...defaultCalendarConfig };
        }
        if (typeof populateCalendarModal === "function") populateCalendarModal();
    } catch (e) {
        console.error("Error loading calendar config:", e);
        calendarConfig = { ...defaultCalendarConfig };
    }
}

function migrateCalendarConfig(config) {
    if (!config || !config.exceptions) return { ...defaultCalendarConfig };
    const exceptions = {
        A: config.exceptions.A || [],
        B: config.exceptions.B || [],
        A_MIN: config.exceptions.A_MIN || [],
        B_MIN: config.exceptions.B_MIN || [],
        OFF: config.exceptions.OFF || []
    };
    // Legacy migration: old config had a single "MIN" list
    if (config.exceptions.MIN && Array.isArray(config.exceptions.MIN)) {
        exceptions.A_MIN = [...exceptions.A_MIN, ...config.exceptions.MIN];
        exceptions.B_MIN = [...exceptions.B_MIN, ...config.exceptions.MIN];
    }
    return {
        ...defaultCalendarConfig,
        ...config,
        exceptions
    };
}

async function saveCalendarConfig() {
    const btn = document.getElementById('btnSaveCalendar');
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Saving...';
    btn.disabled = true;

    const cleanList = (str) => str.split(',').map(s => s.trim()).filter(s => s.length > 0);

    const newConfig = {
        termStart: document.getElementById('termStart').value,
        termEnd: document.getElementById('termEnd').value,
        weeklyRoutine: {
            "1": document.getElementById('dayMon').value,
            "2": document.getElementById('dayTue').value,
            "3": document.getElementById('dayWed').value,
            "4": document.getElementById('dayThu').value,
            "5": document.getElementById('dayFri').value
        },
        bellTimes: {
            REGULAR: {
                "1_2": { start: document.getElementById('regStart1').value, end: document.getElementById('regEnd1').value },
                "3_4": { start: document.getElementById('regStart3').value, end: document.getElementById('regEnd3').value },
                "5_6": { start: document.getElementById('regStart5').value, end: document.getElementById('regEnd5').value },
                "7_8": { start: document.getElementById('regStart7').value, end: document.getElementById('regEnd7').value }
            },
            MINIMUM: {
                "1_2": { start: document.getElementById('minStart1').value, end: document.getElementById('minEnd1').value },
                "3_4": { start: document.getElementById('minStart3').value, end: document.getElementById('minEnd3').value },
                "5_6": { start: document.getElementById('minStart5').value, end: document.getElementById('minEnd5').value },
                "7_8": { start: document.getElementById('minStart7').value, end: document.getElementById('minEnd7').value }
            }
        },
        exceptions: {
            A: cleanList(document.getElementById('excA').value),
            B: cleanList(document.getElementById('excB').value),
            A_MIN: cleanList(document.getElementById('excAMin').value),
            B_MIN: cleanList(document.getElementById('excBMin').value),
            OFF: cleanList(document.getElementById('excOff').value)
        }
    };

    try {
        const res = await fetch('/api/admin/calendar-settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(newConfig)
        });
        if (!res.ok) throw new Error('Server error');
        calendarConfig = newConfig;

        btn.innerHTML = '<i class="fas fa-check me-2"></i>Saved!';
        btn.classList.replace('btn-primary', 'btn-success');

        setTimeout(() => {
            const modal = bootstrap.Modal.getInstance(document.getElementById('calendarModal'));
            if (modal) modal.hide();
            btn.innerHTML = 'Save Global Configuration';
            btn.classList.replace('btn-success', 'btn-primary');
            btn.disabled = false;
            applyFiltersAndRender();
        }, 1500);
    } catch (e) {
        console.error("Error saving calendar config:", e);
        alert("Failed to save configuration.");
        btn.innerHTML = 'Save Global Configuration';
        btn.disabled = false;
    }
}

// ============================================================================
// BELL SCHEDULE HELPERS
// ============================================================================
function getBlockKey(periodStr) {
    if (!periodStr) return "1_2";
    const block = periodStr.includes('-') ? periodStr.split('-').pop() : periodStr;
    const blockNum = block.replace(/\D/g, '');
    if (blockNum === "3" || blockNum === "4") return "3_4";
    if (blockNum === "5" || blockNum === "6") return "5_6";
    if (blockNum === "7" || blockNum === "8") return "7_8";
    return "1_2";
}

function getDayType(dateStr) {
    if (!calendarConfig) return null;
    if (dateStr < calendarConfig.termStart || dateStr > calendarConfig.termEnd) return null;
    const exc = calendarConfig.exceptions;
    if (exc.OFF && exc.OFF.includes(dateStr)) return "OFF";
    if (exc.A && exc.A.includes(dateStr)) return "A";
    if (exc.B && exc.B.includes(dateStr)) return "B";
    if (exc.A_MIN && exc.A_MIN.includes(dateStr)) return "A_MIN";
    if (exc.B_MIN && exc.B_MIN.includes(dateStr)) return "B_MIN";
    const dayOfWeek = new Date(dateStr + "T12:00:00").getDay().toString();
    return calendarConfig.weeklyRoutine[dayOfWeek] || null;
}

function getBellStartMinutes(dateStr, periodStr) {
    const dayType = getDayType(dateStr);
    if (!dayType || dayType === "OFF") return null;
    const blockKey = getBlockKey(periodStr);
    const schedType = (dayType === "A_MIN" || dayType === "B_MIN") ? "MINIMUM" : "REGULAR";
    const sched = calendarConfig?.bellTimes?.[schedType]?.[blockKey];
    if (!sched) return null;
    const [h, m] = sched.start.split(':').map(Number);
    return h * 60 + m;
}

function getBellEndMinutes(dateStr, periodStr) {
    const dayType = getDayType(dateStr);
    if (!dayType || dayType === "OFF") return null;
    const blockKey = getBlockKey(periodStr);
    const schedType = (dayType === "A_MIN" || dayType === "B_MIN") ? "MINIMUM" : "REGULAR";
    const sched = calendarConfig?.bellTimes?.[schedType]?.[blockKey];
    if (!sched) return null;
    const [h, m] = sched.end.split(':').map(Number);
    return h * 60 + m;
}

function calcClockInStatus(clockInMs, dateStr, periodStr) {
    const startMin = getBellStartMinutes(dateStr, periodStr);
    if (startMin === null) return "On Time";
    const d = new Date(clockInMs);
    const actualMin = d.getHours() * 60 + d.getMinutes();
    if (actualMin < startMin) return "Overtime";
    if (actualMin <= startMin + 5) return "On Time";
    return "Late";
}

function calcClockOutStatus(clockOutMs, dateStr, periodStr) {
    const endMin = getBellEndMinutes(dateStr, periodStr);
    if (endMin === null) return "On Time";
    const d = new Date(clockOutMs);
    const actualMin = d.getHours() * 60 + d.getMinutes();
    if (actualMin < endMin - 5) return "Early Departure";
    if (actualMin >= endMin) return "Overtime";
    return "On Time";
}

function getExpectedDuration(dateStr, periodStr) {
    if (!periodStr || !calendarConfig) return 90;
    if (dateStr < calendarConfig.termStart || dateStr > calendarConfig.termEnd) return 90;

    const dayType = getDayType(dateStr);
    if (!dayType || dayType === "OFF") return 90;

    const block = periodStr.includes('-') ? periodStr.split('-').pop() : periodStr;
    const isADay = dayType === "A" || dayType === "A_MIN";
    const isBDay = dayType === "B" || dayType === "B_MIN";
    if ((isADay && block.startsWith("B")) || (isBDay && block.startsWith("A"))) return 90;

    const blockKey = getBlockKey(periodStr);
    const schedType = (dayType === "A_MIN" || dayType === "B_MIN") ? "MINIMUM" : "REGULAR";
    const sched = calendarConfig?.bellTimes?.[schedType]?.[blockKey];
    if (!sched) return 90;

    const [sH, sM] = sched.start.split(':').map(Number);
    const [eH, eM] = sched.end.split(':').map(Number);
    return (eH * 60 + eM) - (sH * 60 + sM);
}

// ============================================================================
// TIMESHEET ADAPTER: MariaDB row → legacy timesheet object shape
// ============================================================================
function adaptTimesheetRow(row, periodStr) {
    // date: MariaDB DATE serialized as ISO string or Date object
    const rawDate = row.date;
    let dateStr;
    if (rawDate instanceof Date) {
        dateStr = rawDate.toISOString().slice(0, 10);
    } else if (typeof rawDate === 'string') {
        dateStr = rawDate.slice(0, 10); // handle "2025-09-01" or "2025-09-01T..."
    } else {
        dateStr = String(rawDate).slice(0, 10);
    }

    const clockInTime = row.clock_in ? new Date(row.clock_in).getTime() : null;
    const clockOutTime = row.clock_out ? new Date(row.clock_out).getTime() : null;

    return {
        date: dateStr,
        clockInTime,
        clockOutTime,
        statusIn: clockInTime ? calcClockInStatus(clockInTime, dateStr, periodStr) : null,
        statusOut: clockOutTime ? calcClockOutStatus(clockOutTime, dateStr, periodStr) : null,
        autoClockedOut: !!row.auto_clocked_out,
        // From the server: what payroll pays (workday minutes from 1/5/2027, the 40-hour week) and the
        // on-time bonuses it counts (up to 4 in an 85-minute class: in, halfway out, back in, out)
        paidMinutes: row.paid_minutes ?? null,
        serverBonus: row.bonus ?? null,
        sectionId: row.section_id || periodStr || '',
        notebookIn: {
            question: "Clock-in knowledge check",
            answerGiven: row.in_answer || "",
            isCorrect: (row.score || 0) > 0
        },
        notebookOut: {
            question: "Clock-out reflection",
            answerGiven: row.out_answer || ""
        }
    };
}

// ============================================================================
// GLOBAL STATE
// ============================================================================
const _today = new Date();
const _pad = (n) => n < 10 ? '0' + n : n;
let currentDate = `${_today.getFullYear()}-${_pad(_today.getMonth() + 1)}-${_pad(_today.getDate())}`;

let roster = [];
let viewMode = 'daily';
const FIRST_PAY_PERIOD_START = "2026-08-16"; // first real payroll run of the year

let privacyMode = false;
let mappedNames = {};

function escapeHtml(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function getPayPeriodForDate(dateStr) {
    // Semi-monthly pay periods, matching real payroll runs (payroll_runs):
    // the 1st-15th and the 16th-last day of the month.
    const [y, m, day] = String(dateStr).split('T')[0].split('-').map(Number);
    const firstHalf = day <= 15;
    const ppStart = new Date(y, m - 1, firstHalf ? 1 : 16, 12);
    const ppEnd = new Date(y, m - 1, firstHalf ? 15 : new Date(y, m, 0).getDate(), 12);

    const startStr = `${ppStart.getFullYear()}-${_pad(ppStart.getMonth() + 1)}-${_pad(ppStart.getDate())}`;
    const endStr = `${ppEnd.getFullYear()}-${_pad(ppEnd.getMonth() + 1)}-${_pad(ppEnd.getDate())}`;

    return {
        startStr, endStr,
        friendly: `${ppStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${ppEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    };
}

// ============================================================================
// INIT
// ============================================================================
async function init() {
    const authData = await waitForAuth();

    if (!authData.isAuthenticated) {
        window.location.replace("/login.html?redirect=" + encodeURIComponent(window.location.pathname));
        return;
    }
    if (!authData.isTeacher) {
        alert("Security Alert: Teacher access required.");
        window.location.replace("/index.html");
        return;
    }

    document.getElementById('dateFilter').value = currentDate;

    await loadCalendarConfig();
    await loadRoster();
    loadDailyQuestions();

    // Pay Period picker: every semi-monthly period from the first payroll through the
    // current one (newest first). Picking one jumps straight to the Pay
    // Period view for it -- pay, bonuses, and 5 Star points for just that
    // period -- instead of having to find a date inside it and toggle views.
    const payPeriodSelect = document.getElementById('payPeriodFilter');
    const syncPayPeriodSelect = () => {
        if (payPeriodSelect) payPeriodSelect.value = getPayPeriodForDate(currentDate).startStr;
    };
    if (payPeriodSelect) {
        const periods = [];
        let cursor = getPayPeriodForDate(FIRST_PAY_PERIOD_START);
        const lastStart = getPayPeriodForDate(currentDate).startStr;
        for (let guard = 0; guard < 60; guard++) {
            periods.push(cursor);
            if (cursor.startStr >= lastStart) break;
            const next = new Date(cursor.endStr + 'T12:00:00'); next.setDate(next.getDate() + 1);
            cursor = getPayPeriodForDate(`${next.getFullYear()}-${_pad(next.getMonth() + 1)}-${_pad(next.getDate())}`);
        }
        payPeriodSelect.innerHTML = periods.reverse().map((pp, i) =>
            `<option value="${pp.startStr}">${pp.friendly}${i === 0 ? ' (current)' : ''}</option>`).join('');
        syncPayPeriodSelect();
        payPeriodSelect.addEventListener('change', (e) => {
            currentDate = e.target.value;
            document.getElementById('dateFilter').value = currentDate;
            viewMode = 'period';
            const vp = document.getElementById('vbtn-period');
            if (vp) vp.checked = true;
            applyFiltersAndRender();
            loadDailyQuestions();
        });
    }

    document.getElementById('dateFilter').addEventListener('change', (e) => {
        currentDate = e.target.value;
        syncPayPeriodSelect();
        applyFiltersAndRender();
        loadDailyQuestions();
    });

    const periodMenu = document.getElementById('periodFilterMenu');
    if (periodMenu) {
        periodMenu.addEventListener('change', (e) => {
            const box = e.target;
            if (!box.matches('input[type="checkbox"]')) return;
            const boxes = [...periodMenu.querySelectorAll('input[data-period]')];
            if (box.dataset.all !== undefined) {
                boxes.forEach(b => { b.checked = box.checked; });
            } else if (box.dataset.group !== undefined) {
                boxes.filter(b => b.dataset.course === box.dataset.group).forEach(b => { b.checked = box.checked; });
            }
            selectedPeriods.clear();
            boxes.filter(b => b.checked).forEach(b => selectedPeriods.add(b.dataset.period));
            refreshPeriodMenuState();
            const studentFilter = document.getElementById('studentFilter');
            if (studentFilter) studentFilter.value = 'All';
            updateStudentDropdown(getFilteredStudents([...selectedPeriods], 'All'));
            applyFiltersAndRender();
        });
    }

    const studentFilter = document.getElementById('studentFilter');
    if (studentFilter) studentFilter.addEventListener('change', () => applyFiltersAndRender());

    const vbtnDaily = document.getElementById('vbtn-daily');
    if (vbtnDaily) vbtnDaily.addEventListener('change', () => { viewMode = 'daily'; applyFiltersAndRender(); });

    const vbtnPeriod = document.getElementById('vbtn-period');
    if (vbtnPeriod) vbtnPeriod.addEventListener('change', () => { viewMode = 'period'; applyFiltersAndRender(); });

    const btnGenW2 = document.getElementById('btnGenerateW2');
    if (btnGenW2) btnGenW2.addEventListener('click', generateW2Forms);

    const btnInject = document.getElementById('btnInjectFakeData');
    if (btnInject) btnInject.addEventListener('click', injectFakeData);

    const btnSaveQ = document.getElementById('btnSaveQuestions');
    if (btnSaveQ) btnSaveQ.addEventListener('click', saveDailyQuestions);

    const btnSaveCal = document.getElementById('btnSaveCalendar');
    if (btnSaveCal) btnSaveCal.addEventListener('click', saveCalendarConfig);

    const btnAutoClockout = document.getElementById('btnAutoClockout');
    if (btnAutoClockout) btnAutoClockout.addEventListener('click', runAutoClockoutForSelectedDate);

    document.addEventListener('click', (e) => {
        const historyLink = e.target.closest('.view-student-history');
        if (historyLink) {
            e.preventDefault();
            viewStudentHistory(historyLink.dataset.studentId);
        }
        const privacyBtn = e.target.closest('#btnTogglePrivacy');
        if (privacyBtn) {
            privacyMode = !privacyMode;
            applyFiltersAndRender();
        }
    });
}

init();

// ============================================================================
// ROSTER (MariaDB API)
// ============================================================================
async function loadRoster() {
    try {
        const res = await fetch('/api/admin/payroll/roster');
        const data = await res.json();

        roster = (data.roster || []).map(s => ({
            id: s.student_id,
            firstName: s.first_name || '',
            lastName: s.last_name || '',
            period: s.section_id || '',
            username: s.username || '',
            role: s.pay_role_title || DEFAULT_ROLE,
            hourlyRate: parseFloat(s.hourly_rate) || PAY_SCALES[DEFAULT_ROLE]
        }));

        roster.sort((a, b) => a.lastName.localeCompare(b.lastName));
        updatePeriodDropdown();
        updateStudentDropdown(getFilteredStudents([...selectedPeriods], 'All'));
        applyFiltersAndRender();
    } catch (e) {
        console.error("Error loading roster:", e);
    }
}

// ============================================================================
// FILTERING LOGIC
// ============================================================================
// periodVals: array of class periods (e.g. ['A1','B2']) picked in the
// multi-select class filter. Empty array = nothing picked = no students.
function getFilteredStudents(periodVals, studentVal) {
    const wanted = new Set(Array.isArray(periodVals) ? periodVals : [periodVals]);
    let filtered = roster.filter(s => wanted.has(s.period));

    if (studentVal && studentVal !== 'All') {
        filtered = filtered.filter(s => s.id === studentVal);
    }

    return filtered;
}

function updateStudentDropdown(filteredStudents) {
    const studentSelect = document.getElementById('studentFilter');
    if (!studentSelect) return;

    studentSelect.innerHTML = '<option value="All">All Students in View</option>';

    const sorted = [...filteredStudents].sort((a, b) => a.lastName.localeCompare(b.lastName));
    sorted.forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.lastName}, ${s.firstName} (${s.period})`;
        studentSelect.appendChild(opt);
    });
}

// Multi-select class filter: one checkbox per class period, grouped by
// course, with an "All Classes" box and a select-all box per course.
const selectedPeriods = new Set();
const COURSE_BY_PERIOD = { A1: 'Web Design 1', B2: 'Web Design 2', A3: 'Computer Science', A5: 'Computer Science', B4: 'Computer Science', B6: 'Computer Science', B8: 'Computer Science' };
const COURSE_ORDER = ['Web Design 1', 'Web Design 2', 'Computer Science'];

function refreshPeriodMenuState() {
    const menu = document.getElementById('periodFilterMenu');
    const btn = document.getElementById('periodFilterBtn');
    if (!menu) return;
    const boxes = [...menu.querySelectorAll('input[data-period]')];
    const allBox = menu.querySelector('input[data-all]');
    if (allBox) {
        allBox.checked = boxes.length > 0 && boxes.every(b => b.checked);
        allBox.indeterminate = !allBox.checked && boxes.some(b => b.checked);
    }
    menu.querySelectorAll('input[data-group]').forEach(g => {
        const members = boxes.filter(b => b.dataset.course === g.dataset.group);
        g.checked = members.length > 0 && members.every(b => b.checked);
        g.indeterminate = !g.checked && members.some(b => b.checked);
    });
    if (btn) {
        const picked = boxes.filter(b => b.checked).map(b => b.dataset.period);
        btn.textContent = picked.length === 0 ? 'Select classes...'
            : (picked.length === boxes.length ? 'All Classes' : picked.join(', '));
    }
}

function updatePeriodDropdown() {
    const menu = document.getElementById('periodFilterMenu');
    if (!menu) return;
    const periods = [...new Set(
        roster.map(s => s.period).filter(p => p && p !== 'Teacher' && p !== 'Unassigned')
    )].sort();
    [...selectedPeriods].forEach(p => { if (!periods.includes(p)) selectedPeriods.delete(p); });

    const groups = {};
    periods.forEach(p => {
        const course = COURSE_BY_PERIOD[p] || 'Other';
        (groups[course] = groups[course] || []).push(p);
    });
    const order = [...COURSE_ORDER.filter(c => groups[c]), ...Object.keys(groups).filter(c => !COURSE_ORDER.includes(c))];

    let html = `<label class="dropdown-item fw-bold rounded"><input type="checkbox" class="form-check-input me-2" data-all>All Classes</label><div class="dropdown-divider"></div>`;
    order.forEach(course => {
        html += `<label class="dropdown-item fw-bold text-primary rounded mt-1"><input type="checkbox" class="form-check-input me-2" data-group="${course}">All ${course}</label>`;
        groups[course].forEach(p => {
            html += `<label class="dropdown-item ps-4 rounded"><input type="checkbox" class="form-check-input me-2" data-period="${p}" data-course="${course}"${selectedPeriods.has(p) ? ' checked' : ''}>${p}</label>`;
        });
    });
    menu.innerHTML = html;
    refreshPeriodMenuState();
}

function applyFiltersAndRender() {
    const periodVals = [...selectedPeriods];
    const studentFilter = document.getElementById('studentFilter');
    const studentVal = studentFilter ? studentFilter.value : 'All';

    if (periodVals.length === 0) {
        const theadRow = document.querySelector('thead tr');
        const tbody = document.getElementById('timesheetBody');
        if (theadRow) {
            theadRow.innerHTML = `
                <th class="py-3 px-3">Employee (Student)</th>
                <th class="py-3 text-center">Clock In</th>
                <th class="py-3 w-25">In: Knowledge Check</th>
                <th class="py-3 text-center">Clock Out</th>
                <th class="py-3 w-25">Out: Reflection</th>
                <th class="py-3 text-center">Time Logged</th>
                <th class="py-3 text-center">Est. Daily Pay</th>
                <th class="py-3 text-center border-end">Est. 5&#9733; Points</th>
            `;
        }
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="100%" class="text-center p-5 text-muted">
                <i class="fas fa-users-cog fa-3x mb-3 text-secondary"></i>
                <h4 class="fw-bold">No Class Selected</h4>
                <p>Pick one or more classes in the Filter Classes menu above to view employee timesheets.</p>
            </td></tr>`;
        }
        return;
    }

    const filteredStudents = getFilteredStudents(periodVals, studentVal);
    loadTimesheets(filteredStudents);
}

// ============================================================================
// LOAD TIMESHEETS (MariaDB API - bulk endpoints)
// ============================================================================
async function loadTimesheets(filteredStudents) {
    const tbody = document.getElementById('timesheetBody');
    const theadRow = document.querySelector('thead tr');

    const btnClass = privacyMode ? "btn-warning text-dark" : "btn-outline-light text-white";
    const btnIcon = privacyMode ? "fa-user-secret" : "fa-eye";
    const privacyToggleHtml = `
        <div class="d-flex justify-content-between align-items-center mb-1">
            <div class="fw-bold fs-6">Employee Info</div>
            <button id="btnTogglePrivacy" class="btn btn-sm ${btnClass} py-0 px-2 shadow-sm" style="border-radius: 4px; border: 1px solid rgba(255,255,255,0.5);" title="Toggle Privacy Mode">
                <i class="fas ${btnIcon}"></i>
            </button>
        </div>
    `;

    // Build a period lookup map from roster (needed for timesheet adaptation)
    const periodByStudentId = {};
    roster.forEach(s => { periodByStudentId[s.id] = s.period; });

    // ====================================================
    // PAY PERIOD VIEW
    // ====================================================
    if (viewMode === 'period') {
        const period = getPayPeriodForDate(currentDate);

        if (theadRow) {
            theadRow.innerHTML = `
                <th class="sticky-corner py-3 px-3">${privacyToggleHtml}</th>
                <th class="py-3 text-center">Pay Period</th>
                <th class="py-3 text-center">Shifts Logged</th>
                <th class="py-3 text-center">Total Time</th>
                <th class="py-3 text-center">Perf. Bonuses</th>
                <th class="py-3 text-center">Period Gross Pay</th>
                <th class="py-3 text-center border-end" title="Estimated: floor(Web Design net pay / 100; / 10 before 2027). Finalized on payday.">Est. 5&#9733; Points</th>
            `;
        }

        tbody.innerHTML = `<tr><td colspan="7" class="text-center p-5 text-muted"><div class="spinner-border text-primary mb-3"></div><br>Calculating Pay Period (${period.friendly})...</td></tr>`;

        try {
            const res = await fetch(`/api/admin/payroll/timesheets-period?from=${period.startStr}&to=${period.endStr}`);
            const data = await res.json();
            const rawTimesheets = data.timesheets || [];

            // Group timesheets by student_id
            const tsMap = {};
            rawTimesheets.forEach(row => {
                const pid = periodByStudentId[row.student_id] || '';
                const adapted = adaptTimesheetRow(row, row.section_id || pid); // judge each shift by ITS class's bell schedule (dual-enrolled students)
                if (!tsMap[row.student_id]) tsMap[row.student_id] = [];
                tsMap[row.student_id].push(adapted);
            });

            let html = '';
            filteredStudents.forEach(student => {
                let displayName = `${student.lastName.toUpperCase()}, ${student.firstName}`;
                let displayId = student.id;

                if (privacyMode) {
                    if (!mappedNames[student.id]) mappedNames[student.id] = `Student ${Object.keys(mappedNames).length + 1}`;
                    displayName = mappedNames[student.id];
                    displayId = "HIDDEN";
                }

                const shifts = tsMap[student.id] || [];
                const hourlyRate = student.hourlyRate || PAY_SCALES[student.role] || PAY_SCALES[DEFAULT_ROLE];

                let totalMins = 0;
                let totalGross = 0;
                let totalBonuses = 0, totalBonusPay = 0;
                let starGross = 0, starPts = 0;

                shifts.forEach(ts => {
                    let shiftMins = 0;
                    let shiftBonusCount = 0;

                    if (ts.statusIn === "On Time" || ts.statusIn === "Overtime") shiftBonusCount++;
                    if (!ts.autoClockedOut && (ts.statusOut === "On Time" || ts.statusOut === "Overtime")) shiftBonusCount++;
                    if (ts.serverBonus !== null) shiftBonusCount = ts.serverBonus;

                    if (ts.clockInTime) {
                        shiftMins = ts.clockOutTime
                            ? (ts.paidMinutes !== null ? Math.round(ts.paidMinutes) : Math.round((ts.clockOutTime - ts.clockInTime) / 60000))
                            : getExpectedDuration(ts.date, ts.sectionId || student.period);
                    }

                    totalMins += shiftMins;
                    totalBonuses += shiftBonusCount;
                    totalBonusPay += shiftBonusCount * onTimeBonusFor(ts.date);
                    const hours = shiftMins / 60;
                    const shiftPay = (hours * hourlyRate) + (shiftBonusCount * onTimeBonusFor(ts.date));
                    totalGross += shiftPay;
                    if (isStarShift(ts.sectionId)) { starGross += shiftPay; starPts += shiftPay * NET_PAY_RATE / starDivisor(ts.date); }
                });
                // Home hours: Web Design classwork at home, outside school hours (server/lib/overtime.js), for the
                // workweeks this paycheck pays (their Sunday is in the period). Up to 40 hrs/week at the regular
                // rate, past 40 is overtime at 1.5x.
                const home = (data.home || {})[student.id] || { regular_hours: 0, ot_hours: 0, holiday_work_hours: 0, home_minutes: 0, unpaid_minutes: 0 };
                const otHours = Number(home.ot_hours) || 0, homeHours = Number(home.regular_hours) || 0, hwHours = Number(home.holiday_work_hours) || 0;
                // Holiday pay: 8 hours for each school holiday in the period, every Web Design student
                const holHours = isStarShift(student.period) ? (data.holidays || []).reduce((a, h) => a + Number(h.hours || 0), 0) : 0;
                const otPay = homeHours * hourlyRate + otHours * hourlyRate * (Number(data.ot_multiplier) || 1.5)
                    + hwHours * hourlyRate * (Number(data.holiday_work_multiplier) || 2) + holHours * hourlyRate;
                if (otPay > 0) { totalGross += otPay; starGross += otPay; starPts += otPay * NET_PAY_RATE / starDivisor(period.startStr); }
                const starPoints = Math.floor(starPts);
                const starCell = starGross > 0
                    ? `<span class="fw-bold text-warning fs-5">&#9733; ${starPoints}</span>`
                    : `<span class="text-muted small" title="Only Web Design shifts earn 5 Star points">&mdash;</span>`;

                const overallHours = Math.floor(totalMins / 60);
                const overallRemainingMins = totalMins % 60;
                const durationText = totalMins > 0 ? `${overallHours}h ${overallRemainingMins}m` : '-';

                html += `
                    <tr>
                        <td class="sticky-col px-3">
                            <a href="#" class="text-decoration-none view-student-history" data-student-id="${student.id}" title="Audit Employee History">
                                <div class="fw-bold text-primary" style="cursor: pointer;">
                                    <i class="fas fa-search-dollar me-1 opacity-50"></i> ${displayName}
                                </div>
                            </a>
                            <div class="id-cell">${displayId} | ${student.role}</div>
                        </td>
                        <td class="text-center align-middle bg-light border-start border-end">
                            <div class="fw-bold text-dark small">${period.friendly}</div>
                        </td>
                        <td class="text-center align-middle border-end">
                            <span class="badge bg-secondary fs-6">${shifts.length}</span>
                        </td>
                        <td class="text-center align-middle bg-light border-end">
                            <div class="fw-bold text-dark fs-6">${durationText}</div>
                            ${homeHours + otHours + hwHours > 0 || home.unpaid_minutes > 0 ? `<div class="x-small text-muted" title="Classwork on the site outside school hours, for the weeks this paycheck pays: up to 40 hrs/week at the regular rate, past 40 at 1.5x, on a holiday 2x. Details: Activity Time page.">+ ${(homeHours + otHours + hwHours).toFixed(1)} h at home${otHours > 0 ? ` (${otHours.toFixed(1)} h overtime)` : ''}${hwHours > 0 ? ` (${hwHours.toFixed(1)} h holiday work, 2x)` : ''}${home.unpaid_minutes > 0 ? ` · ${home.unpaid_minutes} min not paid` : ''}</div>` : ''}
                            ${holHours > 0 ? `<div class="x-small text-muted">+ ${holHours} h holiday pay</div>` : ''}
                        </td>
                        <td class="text-center align-middle border-end">
                            <span class="fw-bold text-success">+$${totalBonusPay.toFixed(2)}</span>
                            <div class="x-small text-muted">(${totalBonuses}x Bonuses)</div>
                        </td>
                        <td class="text-center align-middle fw-bold text-success fs-5 bg-light">
                            $${totalGross.toFixed(2)}
                        </td>
                        <td class="text-center align-middle border-end">${starCell}</td>
                    </tr>
                `;
            });

            if (filteredStudents.length === 0) html = `<tr><td colspan="7" class="text-center p-5 text-muted fw-bold">No students match this filter.</td></tr>`;
            tbody.innerHTML = html;
        } catch (e) {
            console.error("Error loading period timesheets:", e);
            tbody.innerHTML = `<tr><td colspan="7" class="text-center text-danger p-4">Failed to load data.</td></tr>`;
        }
        return;
    }

    // ====================================================
    // DAILY VIEW
    // ====================================================
    if (theadRow) {
        theadRow.innerHTML = `
            <th class="sticky-corner py-3 px-3">${privacyToggleHtml}</th>
            <th class="py-3 text-center">Clock In</th>
            <th class="py-3 w-25">In: Knowledge Check</th>
            <th class="py-3 text-center">Clock Out</th>
            <th class="py-3 w-25">Out: Reflection</th>
            <th class="py-3 text-center">Time Logged</th>
            <th class="py-3 text-center">Est. Daily Pay</th>
            <th class="py-3 text-center border-end" title="Estimated: Web Design net pay / 100 (/ 10 before 2027). Points are totaled and rounded down on payday.">Est. 5&#9733; Points</th>
        `;
    }

    tbody.innerHTML = `<tr><td colspan="8" class="text-center p-5 text-muted"><div class="spinner-border text-primary mb-3"></div><br>Loading Timesheets for ${currentDate}...</td></tr>`;

    try {
        const res = await fetch(`/api/admin/payroll/timesheets-daily?date=${currentDate}`);
        const data = await res.json();
        const rawTimesheets = data.timesheets || [];

        // Build map: student_id → adapted timesheet
        const tsMap = {};
        rawTimesheets.forEach(row => {
            const pid = periodByStudentId[row.student_id] || '';
            const ts = adaptTimesheetRow(row, row.section_id || pid);
            const prev = tsMap[row.student_id];
            // 40-hour week: an 85-minute class has two rows (clocked out at halfway, back in). Show the day
            // as one: first clock-in, last clock-out, paid minutes and bonuses added up.
            if (prev && prev.sectionId === ts.sectionId) {
                prev.clockOutTime = ts.clockOutTime;
                prev.statusOut = ts.statusOut;
                prev.autoClockedOut = ts.autoClockedOut;
                prev.notebookOut = ts.notebookOut;
                prev.paidMinutes = (prev.paidMinutes ?? 0) + (ts.paidMinutes ?? 0);
                prev.serverBonus = (prev.serverBonus ?? 0) + (ts.serverBonus ?? 0);
                prev.halves = 2;
            } else tsMap[row.student_id] = ts;
        });

        let html = '';
        filteredStudents.forEach(student => {
            let displayName = `${student.lastName.toUpperCase()}, ${student.firstName}`;
            let displayId = student.id;

            if (privacyMode) {
                if (!mappedNames[student.id]) mappedNames[student.id] = `Student ${Object.keys(mappedNames).length + 1}`;
                displayName = mappedNames[student.id];
                displayId = "HIDDEN";
            }

            const ts = tsMap[student.id] || null;
            const hourlyRate = student.hourlyRate || PAY_SCALES[student.role] || PAY_SCALES[DEFAULT_ROLE];

            let dailyPay = 0;
            let durationMins = 0;

            if (ts) {
                let shiftBonusCount = 0;
                if (ts.statusIn === "On Time" || ts.statusIn === "Overtime") shiftBonusCount++;
                if (!ts.autoClockedOut && (ts.statusOut === "On Time" || ts.statusOut === "Overtime")) shiftBonusCount++;
                if (ts.serverBonus !== null) shiftBonusCount = ts.serverBonus;

                if (ts.clockInTime) {
                    durationMins = ts.clockOutTime
                        ? (ts.paidMinutes !== null ? Math.round(ts.paidMinutes) : Math.round((ts.clockOutTime - ts.clockInTime) / 60000))
                        : getExpectedDuration(currentDate, (ts && ts.sectionId) || student.period);
                }

                dailyPay = (durationMins / 60 * hourlyRate) + (shiftBonusCount * onTimeBonusFor(currentDate));
            }

            const dailyStars = ts && isStarShift(ts.sectionId) ? (dailyPay * NET_PAY_RATE / starDivisor(currentDate)) : null;
            const starCell = dailyStars !== null && dailyPay > 0
                ? `<span class="fw-bold text-warning">&#9733; ${dailyStars.toFixed(1)}</span>`
                : `<span class="text-muted small"${ts && !isStarShift(ts.sectionId) ? ' title="Only Web Design shifts earn 5 Star points"' : ''}>&mdash;</span>`;

            let durationText = durationMins > 0 ? `${Math.floor(durationMins / 60)}h ${durationMins % 60}m` : '-';
            if (durationMins > 0 && durationMins < 60) durationText = `${durationMins}m`;
            const durationStatus = ts && ts.clockInTime && !ts.clockOutTime ? `<div class="x-small text-muted fst-italic mt-1">(Assumed)</div>` : '';

            const inTime = ts?.clockInTime
                ? new Date(ts.clockInTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '<span class="text-danger small">No Punch</span>';
            const inStatus = ts?.statusIn === "Late"
                ? `<span class="badge bg-danger">LATE</span>`
                : (ts?.statusIn ? `<span class="badge bg-success text-uppercase">${ts.statusIn}</span>` : '');

            const outTime = ts?.clockOutTime
                ? new Date(ts.clockOutTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '<span class="text-danger small">No Punch</span>';
            const outStatus = ts?.autoClockedOut
                ? `<span class="badge bg-warning text-dark" title="Student never clocked out -- the system filled in the period's scheduled end time.">AUTO</span>`
                : ts?.statusOut === "Early Departure"
                ? `<span class="badge bg-danger">EARLY</span>`
                : (ts?.statusOut ? `<span class="badge bg-success text-uppercase">${ts.statusOut}</span>` : '');

            const inQ = escapeHtml(ts?.notebookIn?.question || "No data");
            const inA = escapeHtml(ts?.notebookIn?.answerGiven || "");
            const inScore = ts?.notebookIn?.isCorrect
                ? '<i class="fas fa-check-circle text-success ms-1"></i>'
                : '<i class="fas fa-times-circle text-danger ms-1"></i>';

            const outQ = escapeHtml(ts?.notebookOut?.question || "No data");
            const outA = escapeHtml(ts?.notebookOut?.answerGiven || "");

            html += `
                <tr>
                    <td class="sticky-col px-3">
                        <a href="#" class="text-decoration-none view-student-history" data-student-id="${student.id}" title="Audit Employee History">
                            <div class="fw-bold text-primary" style="cursor: pointer;">
                                <i class="fas fa-search-dollar me-1 opacity-50"></i> ${displayName}
                            </div>
                        </a>
                        <div class="id-cell">${displayId} | ${student.role}</div>
                    </td>
                    <td class="text-center align-middle bg-light border-start border-end">
                        <div class="fw-bold">${inTime}</div>
                        <div class="mt-1">${inStatus}</div>
                    </td>
                    <td class="small align-middle border-end">
                        ${ts?.clockInTime ? `<div class="text-muted fst-italic mb-1" style="font-size:0.75rem;">Q: ${inQ}</div><div class="fw-bold text-dark">A: ${inA} ${inScore}</div>` : '-'}
                    </td>
                    <td class="text-center align-middle bg-light border-end">
                        <div class="fw-bold">${outTime}</div>
                        <div class="mt-1">${outStatus}</div>
                    </td>
                    <td class="small align-middle border-end">
                        ${ts?.clockOutTime ? `<div class="text-muted fst-italic mb-1" style="font-size:0.75rem;">Q: ${outQ}</div><div class="fw-bold text-dark">A: ${outA}</div>` : '-'}
                    </td>
                    <td class="text-center align-middle border-end bg-light">
                        <div class="fw-bold text-dark fs-6">${durationText}</div>
                        ${durationStatus}
                    </td>
                    <td class="text-center align-middle fw-bold text-success fs-5">
                        $${dailyPay.toFixed(2)}
                    </td>
                    <td class="text-center align-middle border-end">${starCell}</td>
                </tr>
            `;
        });

        if (filteredStudents.length === 0) html = `<tr><td colspan="8" class="text-center p-5 text-muted fw-bold">No students match this filter.</td></tr>`;
        tbody.innerHTML = html;
    } catch (e) {
        console.error("Error loading timesheets:", e);
        tbody.innerHTML = `<tr><td colspan="8" class="text-center text-danger p-4">Failed to load data.</td></tr>`;
    }
}

// ============================================================================
// CALENDAR MODAL POPULATION
// ============================================================================
function populateCalendarModal() {
    if (!calendarConfig) return;

    document.getElementById('termStart').value = calendarConfig.termStart;
    document.getElementById('termEnd').value = calendarConfig.termEnd;

    document.getElementById('dayMon').value = calendarConfig.weeklyRoutine["1"] || "OFF";
    document.getElementById('dayTue').value = calendarConfig.weeklyRoutine["2"] || "OFF";
    document.getElementById('dayWed').value = calendarConfig.weeklyRoutine["3"] || "OFF";
    document.getElementById('dayThu').value = calendarConfig.weeklyRoutine["4"] || "OFF";
    document.getElementById('dayFri').value = calendarConfig.weeklyRoutine["5"] || "OFF";

    document.getElementById('regStart1').value = calendarConfig.bellTimes.REGULAR["1_2"].start;
    document.getElementById('regEnd1').value = calendarConfig.bellTimes.REGULAR["1_2"].end;
    document.getElementById('minStart1').value = calendarConfig.bellTimes.MINIMUM["1_2"].start;
    document.getElementById('minEnd1').value = calendarConfig.bellTimes.MINIMUM["1_2"].end;

    document.getElementById('regStart3').value = calendarConfig.bellTimes.REGULAR["3_4"].start;
    document.getElementById('regEnd3').value = calendarConfig.bellTimes.REGULAR["3_4"].end;
    document.getElementById('minStart3').value = calendarConfig.bellTimes.MINIMUM["3_4"].start;
    document.getElementById('minEnd3').value = calendarConfig.bellTimes.MINIMUM["3_4"].end;

    document.getElementById('regStart5').value = calendarConfig.bellTimes.REGULAR["5_6"].start;
    document.getElementById('regEnd5').value = calendarConfig.bellTimes.REGULAR["5_6"].end;
    document.getElementById('minStart5').value = calendarConfig.bellTimes.MINIMUM["5_6"].start;
    document.getElementById('minEnd5').value = calendarConfig.bellTimes.MINIMUM["5_6"].end;

    document.getElementById('regStart7').value = calendarConfig.bellTimes.REGULAR["7_8"].start;
    document.getElementById('regEnd7').value = calendarConfig.bellTimes.REGULAR["7_8"].end;
    document.getElementById('minStart7').value = calendarConfig.bellTimes.MINIMUM["7_8"].start;
    document.getElementById('minEnd7').value = calendarConfig.bellTimes.MINIMUM["7_8"].end;

    document.getElementById('excA').value = calendarConfig.exceptions.A.join(", ");
    document.getElementById('excB').value = calendarConfig.exceptions.B.join(", ");
    document.getElementById('excAMin').value = calendarConfig.exceptions.A_MIN.join(", ");
    document.getElementById('excBMin').value = calendarConfig.exceptions.B_MIN.join(", ");
    document.getElementById('excOff').value = calendarConfig.exceptions.OFF.join(", ");
}

// ============================================================================
// AUTO CLOCK-OUT (manual trigger -- same sweep runs automatically at 2:30 PM)
// ============================================================================
async function runAutoClockoutForSelectedDate() {
    const btn = document.getElementById('btnAutoClockout');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin me-2"></i>Checking…';
    try {
        const res = await fetch('/api/admin/payroll/auto-clockout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: currentDate })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Failed');

        if (!data.ran) {
            alert(data.reason || 'No school on this date -- nothing to close out.');
        } else if (data.closed === 0) {
            alert('Nothing to close out -- every clock-in on this date already has a clock-out.');
        } else {
            alert(`Closed out ${data.closed} missed punch${data.closed === 1 ? '' : 'es'} for ${currentDate}, using each student's scheduled period end time.` +
                (data.skipped ? ` (${data.skipped} skipped -- no bell-schedule time found for that period.)` : ''));
        }
        applyFiltersAndRender();
    } catch (e) {
        alert('Auto clock-out failed: ' + e.message);
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}

// ============================================================================
// AUDIT MODAL: VIEW INDIVIDUAL STUDENT HISTORY
// ============================================================================
async function viewStudentHistory(studentId) {
    const student = roster.find(s => s.id === studentId);
    if (!student) return;

    const modalNameDisplay = privacyMode
        ? (mappedNames[studentId] || "Hidden Student")
        : `${student.firstName} ${student.lastName}`;

    const modal = new bootstrap.Modal(document.getElementById('studentHistoryModal'));
    document.getElementById('studentHistoryTitle').innerHTML = `<i class="fas fa-history me-2"></i>Payroll History: ${modalNameDisplay}`;

    const body = document.getElementById('studentHistoryBody');
    body.innerHTML = `<div class="text-center p-5"><div class="spinner-border text-primary mb-3"></div><h5 class="text-muted fw-bold">Retrieving historical records...</h5></div>`;
    modal.show();

    try {
        const hourlyRate = student.hourlyRate || PAY_SCALES[student.role] || PAY_SCALES[DEFAULT_ROLE];
        const studentRole = student.role || DEFAULT_ROLE;

        const res = await fetch(`/api/payroll/timesheets?student_id=${encodeURIComponent(student.id)}`);
        const data = await res.json();
        const rawTimesheets = (data.timesheets || []).sort((a, b) => {
            const da = String(a.date).slice(0, 10);
            const db2 = String(b.date).slice(0, 10);
            return db2.localeCompare(da); // desc
        });

        let totalMins = 0;
        let totalGross = 0;
        let tableHtml = '';

        if (rawTimesheets.length === 0) {
            tableHtml = `<tr><td colspan="5" class="text-center p-4 text-muted fw-bold">No timesheets recorded for this employee.</td></tr>`;
        } else {
            rawTimesheets.forEach(row => {
                const ts = adaptTimesheetRow(row, row.section_id || student.period);
                let durationMins = 0;
                let shiftBonusCount = 0;

                if (ts.statusIn === "On Time" || ts.statusIn === "Overtime") shiftBonusCount++;
                if (!ts.autoClockedOut && (ts.statusOut === "On Time" || ts.statusOut === "Overtime")) shiftBonusCount++;
                if (ts.serverBonus !== null) shiftBonusCount = ts.serverBonus;

                if (ts.clockInTime) {
                    durationMins = ts.clockOutTime
                        ? (ts.paidMinutes !== null ? Math.round(ts.paidMinutes) : Math.round((ts.clockOutTime - ts.clockInTime) / 60000))
                        : getExpectedDuration(ts.date, ts.sectionId || student.period);
                    totalMins += durationMins;
                }

                const dailyPay = (durationMins / 60 * hourlyRate) + (shiftBonusCount * onTimeBonusFor(ts.date));
                totalGross += dailyPay;

                const friendlyDate = new Date(String(ts.date).split('T')[0] + "T12:00:00").toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                const inTime = ts.clockInTime ? new Date(ts.clockInTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--';
                let outTime = ts.clockOutTime ? new Date(ts.clockOutTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '<span class="text-danger">Missed Punch</span>';
                if (ts.autoClockedOut) outTime += ' <span class="badge bg-warning text-dark" title="Student never clocked out -- the system filled in the period\'s scheduled end time.">AUTO</span>';

                let durationText = durationMins > 0 ? `${Math.floor(durationMins / 60)}h ${durationMins % 60}m` : '-';
                if (durationMins > 0 && durationMins < 60) durationText = `${durationMins}m`;
                const durationNote = ts.clockInTime && !ts.clockOutTime ? `<br><span class="text-muted" style="font-size: 0.7rem;">(Assumed)</span>` : '';

                tableHtml += `
                    <tr class="text-center">
                        <td class="fw-bold text-start">${friendlyDate}</td>
                        <td class="${ts.statusIn === 'Late' ? 'text-danger fw-bold' : ''}">${inTime}</td>
                        <td class="${ts.statusOut === 'Early Departure' ? 'text-danger fw-bold' : ''}">${outTime}</td>
                        <td class="fw-bold text-dark">${durationText}${durationNote}</td>
                        <td class="fw-bold text-success">$${dailyPay.toFixed(2)}</td>
                    </tr>
                `;
            });
        }

        const overallHours = Math.floor(totalMins / 60);
        const overallRemainingMins = totalMins % 60;

        body.innerHTML = `
            <div class="row text-center mb-4 g-3">
                <div class="col-md-4">
                    <div class="p-3 bg-white border border-primary rounded shadow-sm h-100 d-flex flex-column justify-content-center">
                        <h6 class="text-muted fw-bold text-uppercase mb-1" style="letter-spacing: 1px;">Role / Rate</h6>
                        <h4 class="text-primary fw-bold mb-0">${studentRole}<br><span class="fs-6 text-dark">$${hourlyRate.toFixed(2)}/hr</span></h4>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="p-3 bg-white border border-success rounded shadow-sm h-100 d-flex flex-column justify-content-center">
                        <h6 class="text-muted fw-bold text-uppercase mb-1" style="letter-spacing: 1px;">YTD Hours Logged</h6>
                        <h3 class="text-success fw-bold mb-0">${overallHours}h ${overallRemainingMins}m</h3>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="p-3 bg-white border border-success rounded shadow-sm h-100 d-flex flex-column justify-content-center">
                        <h6 class="text-muted fw-bold text-uppercase mb-1" style="letter-spacing: 1px;">YTD Gross Pay</h6>
                        <h3 class="text-success fw-bold mb-0">$${totalGross.toFixed(2)}</h3>
                    </div>
                </div>
            </div>

            <h5 class="fw-bold text-dark border-bottom pb-2 mb-3">Itemized Shift Logs</h5>
            <div class="table-responsive" style="max-height: 400px;">
                <table class="table table-hover table-bordered bg-white shadow-sm align-middle small mb-0">
                    <thead class="bg-secondary text-white text-center sticky-top">
                        <tr>
                            <th>Date</th>
                            <th>Clock In</th>
                            <th>Clock Out</th>
                            <th>Time Logged</th>
                            <th>Shift Earnings</th>
                        </tr>
                    </thead>
                    <tbody>${tableHtml}</tbody>
                </table>
            </div>
        `;
    } catch (err) {
        console.error("Error loading student history:", err);
        body.innerHTML = `<div class="alert alert-danger fw-bold text-center"><i class="fas fa-exclamation-triangle me-2"></i>Failed to retrieve HR data from the server.</div>`;
    }
}

// ============================================================================
// DAILY QUESTIONS (MariaDB API)
// ============================================================================
const DAILY_QUESTION_GROUP_KEYS = ['WD1', 'WD2', 'WD_AS', 'CS_A', 'CS_B', 'CS_MON'];

async function loadDailyQuestions() {
    try {
        const res = await fetch(`/api/admin/daily-questions?date=${currentDate}`);
        if (res.ok) {
            const data = await res.json();
            const questions = data.questions || {};
            DAILY_QUESTION_GROUP_KEYS.forEach(key => {
                const el = document.getElementById(`q-${key}`);
                if (el) el.value = questions[key] || "";
            });
        }
    } catch (e) {
        console.error("Error loading questions", e);
    }
}

async function saveDailyQuestions() {
    const btn = document.getElementById('btnSaveQuestions');
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Saving...';
    btn.disabled = true;

    const questions = {};
    DAILY_QUESTION_GROUP_KEYS.forEach(key => {
        questions[key] = (document.getElementById(`q-${key}`)?.value || '').trim();
    });

    try {
        const res = await fetch('/api/admin/daily-questions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: currentDate, questions })
        });
        if (!res.ok) throw new Error('Server error');

        btn.innerHTML = '<i class="fas fa-check me-2"></i>Saved!';
        btn.classList.replace('btn-warning', 'btn-success');

        setTimeout(() => {
            const modal = bootstrap.Modal.getInstance(document.getElementById('questionModal'));
            if (modal) modal.hide();
            btn.innerHTML = 'Save Questions';
            btn.classList.replace('btn-success', 'btn-warning');
            btn.disabled = false;
        }, 1500);
    } catch (e) {
        console.error("Save error", e);
        alert("Failed to save questions.");
        btn.innerHTML = 'Save Questions';
        btn.disabled = false;
    }
}

// ============================================================================
// ADMIN TOOL: INJECT FAKE DATA FOR TESTING
// ============================================================================
async function injectFakeData() {
    const input = prompt("Enter the student ID or username to inject test data for:", "");
    if (!input) return;

    const key = input.toLowerCase().trim();
    const targetStudent = roster.find(s =>
        s.username === key || s.id === key || `${s.firstName} ${s.lastName}`.toLowerCase() === key
    );

    if (!targetStudent) {
        alert("Student not found in roster. Try using their exact username or student ID.");
        return;
    }

    if (!confirm(`Inject 45 days of fake timesheet data for ${targetStudent.firstName} ${targetStudent.lastName} (${targetStudent.id})?`)) return;

    const btn = document.getElementById('btnInjectFakeData');
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Injecting...';

    try {
        const fakeSheetsToInject = [];
        const now = new Date();

        for (let i = 0; i <= 45; i++) {
            const d = new Date(now.getTime() - (i * 24 * 60 * 60 * 1000));
            const dateStr = `${d.getFullYear()}-${_pad(d.getMonth() + 1)}-${_pad(d.getDate())}`;

            if (!calendarConfig || dateStr < calendarConfig.termStart || dateStr > calendarConfig.termEnd) continue;

            const dayType = getDayType(dateStr);
            if (!dayType || dayType === "OFF") continue;

            const block = (targetStudent.period && targetStudent.period.includes('-'))
                ? targetStudent.period.split('-').pop()
                : targetStudent.period;

            const isADay = dayType === "A" || dayType === "A_MIN";
            const isBDay = dayType === "B" || dayType === "B_MIN";
            if (block && isADay && block.startsWith("B")) continue;
            if (block && isBDay && block.startsWith("A")) continue;

            const blockKey = getBlockKey(targetStudent.period);
            const schedType = (dayType === "A_MIN" || dayType === "B_MIN") ? "MINIMUM" : "REGULAR";
            const sched = calendarConfig?.bellTimes?.[schedType]?.[blockKey];

            let sH = 8, sM = 0, eH = 9, eM = 30;
            if (sched) {
                [sH, sM] = sched.start.split(':').map(Number);
                [eH, eM] = sched.end.split(':').map(Number);
            }

            const clockInDate = new Date(d);
            clockInDate.setHours(sH, sM + Math.floor(Math.random() * 4), 0, 0);
            const clockOutDate = new Date(d);
            clockOutDate.setHours(eH, eM - Math.floor(Math.random() * 4), 0, 0);

            // Format as "YYYY-MM-DD HH:MM:SS" for MariaDB DATETIME
            const fmt = (dt) => `${dt.getFullYear()}-${_pad(dt.getMonth() + 1)}-${_pad(dt.getDate())} ${_pad(dt.getHours())}:${_pad(dt.getMinutes())}:00`;

            fakeSheetsToInject.push({
                date: dateStr,
                clock_in: fmt(clockInDate),
                clock_out: fmt(clockOutDate),
                in_answer: "Simulated clock-in answer",
                out_answer: "Simulated reflection response for testing purposes."
            });
        }

        const res = await fetch('/api/admin/inject-timesheets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: targetStudent.id, timesheets: fakeSheetsToInject })
        });
        const result = await res.json();

        alert(`Successfully injected ${result.count || fakeSheetsToInject.length} fake shifts for ${targetStudent.firstName} ${targetStudent.lastName}!`);
        applyFiltersAndRender();
    } catch (e) {
        console.error("Injection error", e);
        alert("Failed to inject data. Check console for details.");
    } finally {
        btn.innerHTML = '<i class="fas fa-database me-2"></i>Inject Test Data';
    }
}

// ============================================================================
// ADMIN TOOL: GENERATE W-2 SUMMARY (display only — no DB write required)
// ============================================================================
async function generateW2Forms() {
    const year = prompt("Enter the tax year to calculate W-2 totals for:", new Date().getFullYear());
    if (!year) return;

    const btn = document.getElementById('btnGenerateW2');
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Processing...';

    try {
        // Fetch ALL timesheets in the target year
        const res = await fetch(`/api/admin/payroll/timesheets-period?from=${year}-01-01&to=${year}-12-31`);
        const data = await res.json();
        const rawTimesheets = data.timesheets || [];

        const periodByStudentId = {};
        const rosterById = {};
        roster.forEach(s => {
            periodByStudentId[s.id] = s.period;
            rosterById[s.id] = s;
        });

        // Group and sum by student
        const summary = {};
        rawTimesheets.forEach(row => {
            const sid = row.student_id;
            const student = rosterById[sid];
            if (!student) return;
            const ts = adaptTimesheetRow(row, row.section_id || student.period);
            if (!summary[sid]) summary[sid] = { student, totalMins: 0, totalGross: 0, shifts: 0 };

            const hourlyRate = student.hourlyRate || PAY_SCALES[student.role] || PAY_SCALES[DEFAULT_ROLE];
            let shiftMins = 0;
            let bonuses = 0;
            if (ts.statusIn === "On Time" || ts.statusIn === "Overtime") bonuses++;
            if (!ts.autoClockedOut && (ts.statusOut === "On Time" || ts.statusOut === "Overtime")) bonuses++;
            if (ts.serverBonus !== null) bonuses = ts.serverBonus;
            if (ts.clockInTime) {
                shiftMins = ts.clockOutTime
                    ? (ts.paidMinutes !== null ? Math.round(ts.paidMinutes) : Math.round((ts.clockOutTime - ts.clockInTime) / 60000))
                    : getExpectedDuration(ts.date, ts.sectionId || student.period);
            }
            summary[sid].totalMins += shiftMins;
            summary[sid].totalGross += (shiftMins / 60 * hourlyRate) + (bonuses * onTimeBonusFor(ts.date));
            summary[sid].shifts++;
        });

        const activeEmployees = Object.values(summary).filter(e => e.totalGross > 0);
        if (activeEmployees.length === 0) {
            alert(`No timesheet records found for the year ${year}.`);
            return;
        }

        const lines = activeEmployees.map(e => {
            const fedTax = e.totalGross * 0.10;
            const ssTax = e.totalGross * 0.062;
            const medTax = e.totalGross * 0.0145;
            return `${e.student.lastName}, ${e.student.firstName} — Wages: $${e.totalGross.toFixed(2)} | Fed Tax: $${fedTax.toFixed(2)} | SS: $${ssTax.toFixed(2)} | Medicare: $${medTax.toFixed(2)} (${e.shifts} shifts)`;
        }).join('\n');

        alert(`W-2 Summary for ${year} — ${activeEmployees.length} Active Employees:\n\n${lines}\n\n(For official W-2 issuance, download this data to a spreadsheet.)`);
    } catch (e) {
        console.error("W2 generation error", e);
        alert("Failed to generate W-2 summary. Check console for details.");
    } finally {
        btn.innerHTML = '<i class="fas fa-file-signature me-2"></i>Issue W-2 Forms';
    }
}
