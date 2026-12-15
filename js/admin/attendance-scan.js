// /js/admin/attendance-scan.js
// Kiosk page for a USB barcode scanner (keyboard-emulation: it types the
// student ID then sends Enter, exactly like a keyboard would). The input
// is kept focused at all times so a scan always lands somewhere, and every
// result clears itself after a few seconds so the station is ready for the
// next student without anyone touching the screen.
import { apiFetch } from '../modules/api-client.js';
import { beep } from '../modules/scan-beep.js?v=1';
import { addCameraScan } from '../modules/camera-scan.js?v=1';

const TARDY_FORM_URL = `${location.origin}/student/tardy-form.html`;
let currentPeriod = null;
let feedbackTimer = null;
let currentRoster = [];
let noIdPanelOpen = false;

const input = document.getElementById('scanInput');
const periodLabel = document.getElementById('periodLabel');
const periodSelect = document.getElementById('periodSelect');
const panel = document.getElementById('feedbackPanel');
const icon = document.getElementById('feedbackIcon');
const nameEl = document.getElementById('feedbackName');
const subEl = document.getElementById('feedbackSub');
const tardyLinkBox = document.getElementById('tardyLinkBox');
const overrideBox = document.getElementById('overrideBox');
const overrideReason = document.getElementById('overrideReason');
const overrideBtn = document.getElementById('overrideBtn');
let pendingOverrideStudentId = null;
const noIdToggle = document.getElementById('noIdToggle');
const noIdPanel = document.getElementById('noIdPanel');
const nameSearch = document.getElementById('nameSearch');
const nameList = document.getElementById('nameList');
const rosterToggle = document.getElementById('rosterToggle');
const rosterPanel = document.getElementById('rosterPanel');
const rosterBody = document.getElementById('rosterBody');
let rosterPanelOpen = false;

// ---- Headcount mode (fire drills / evacuations / returning to class) ----
// Scans only check students off a list kept on this station; nothing is sent
// to the attendance API, so real present/tardy records stay exactly as they
// were and re-entering after a drill never counts as tardy. "Expected" is
// everyone scanned present or tardy this period today; students with no scan
// are listed separately as absent. Saved per date + period so a page reload
// mid-drill doesn't lose the count.
const hcPanel = document.getElementById('headcountPanel');
let headcount = null; // { key, counted: [student_id, ...] }
const hcKey = () => `attendance_headcount_${new Date().toLocaleDateString('en-CA')}_${currentPeriod}`;
function saveHeadcount() {
    try { if (headcount) localStorage.setItem(headcount.key, JSON.stringify(headcount.counted)); } catch (e) {}
}
function startHeadcount(fresh) {
    if (!currentPeriod) return;
    const key = hcKey();
    let counted = [];
    if (!fresh) { try { counted = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) {} }
    headcount = { key, counted };
    saveHeadcount();
    document.body.classList.add('headcount-on');
    hcPanel.classList.remove('d-none');
    document.querySelector('.scan-body h4').textContent = 'Headcount: Scan Your ID';
    refreshTally();
}
function endHeadcount() {
    if (headcount) { try { localStorage.removeItem(headcount.key); } catch (e) {} }
    headcount = null;
    document.body.classList.remove('headcount-on');
    hcPanel.classList.add('d-none');
    document.querySelector('.scan-body h4').textContent = 'Scan Your ID';
    refreshTally();
}
function renderHeadcount() {
    if (!headcount) return;
    const inClass = currentRoster.filter(r => r.status === 'present' || r.status === 'tardy');
    const absent = currentRoster.filter(r => !r.status);
    const counted = new Set(headcount.counted);
    const missing = inClass.filter(r => !counted.has(String(r.student_id)));
    document.getElementById('hcCounted').textContent = inClass.length - missing.length;
    document.getElementById('hcExpected').textContent = inClass.length;
    document.getElementById('hcMissing').textContent = missing.length;
    document.getElementById('hcMissingList').innerHTML = missing.length
        ? missing.map(r => `<button type="button" class="hc-name" data-hc-id="${r.student_id}">${r.first_name} ${r.last_name}</button>`).join('')
        : '<span class="fw-bold text-success"><i class="fas fa-circle-check me-1"></i>Everyone who was in class is accounted for.</span>';
    document.getElementById('hcAbsentNote').textContent = absent.length
        ? `Not in class today (no scan): ${absent.map(r => `${r.first_name} ${r.last_name}`).join(', ')}`
        : '';
}
function countStudent(studentId) {
    const id = String(studentId);
    const r = currentRoster.find(x => String(x.student_id) === id);
    if (!r) {
        beep(220, 400);
        showFeedback('error', { iconClass: 'fas fa-circle-xmark text-danger', name: 'Not on this period\'s list', sub: `ID ${id} isn't in ${currentPeriod}.` });
        return;
    }
    const already = headcount.counted.includes(id);
    if (!already) { headcount.counted.push(id); saveHeadcount(); }
    beep(880, 150);
    const note = r.status ? '' : ' (was marked absent today)';
    showFeedback('counted', { iconClass: 'fas fa-circle-check text-success', name: `${r.first_name} ${r.last_name}`, sub: (already ? 'Already accounted for' : 'Accounted for') + note });
    renderHeadcount();
}
document.getElementById('headcountStart').addEventListener('click', () => startHeadcount(true));
document.getElementById('headcountRestart').addEventListener('click', () => {
    if (confirm('Clear the headcount and start over? (Attendance is not affected.)')) startHeadcount(true);
});
document.getElementById('headcountEnd').addEventListener('click', endHeadcount);
document.getElementById('hcMissingList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-hc-id]');
    if (b && headcount) countStudent(b.dataset.hcId);
});

function focusInput() {
    input.value = '';
    input.focus();
}

function showFeedback(kind, { iconClass, name, sub, tardyLink, overrideStudentId, persistent }) {
    clearTimeout(feedbackTimer);
    panel.className = `feedback-panel mx-auto ${kind}`;
    panel.style.display = 'block';
    icon.innerHTML = `<i class="${iconClass}"></i>`;
    nameEl.textContent = name || '';
    subEl.textContent = sub || '';
    if (tardyLink) {
        tardyLinkBox.textContent = TARDY_FORM_URL;
        tardyLinkBox.classList.remove('d-none');
    } else {
        tardyLinkBox.classList.add('d-none');
    }
    if (overrideStudentId) {
        pendingOverrideStudentId = overrideStudentId;
        overrideReason.value = '';
        overrideBox.classList.remove('d-none');
    } else {
        pendingOverrideStudentId = null;
        overrideBox.classList.add('d-none');
    }
    if (!persistent) {
        feedbackTimer = setTimeout(() => { panel.style.display = 'none'; refreshTally(); }, kind === 'error' ? 6000 : 3500);
    }
}

async function loadCurrentPeriod() {
    try {
        const data = await apiFetch('/api/admin/attendance/current-period');
        const options = (data.periods || []).map(p =>
            `<option value="${p.label}" ${p.label === data.current ? 'selected' : ''}>${p.label}</option>`
        ).join('');
        periodSelect.innerHTML = options || '<option value="">No periods today</option>';
        currentPeriod = data.current || (data.periods[0] && data.periods[0].label) || null;
        if (currentPeriod) periodSelect.value = currentPeriod;
        periodLabel.textContent = currentPeriod ? `Period ${currentPeriod}` : 'No period in session';
        let resume = false;
        try { resume = !!(currentPeriod && localStorage.getItem(hcKey())); } catch (e) {}
        if (resume) { startHeadcount(false); return; }
        refreshTally();
    } catch (e) {
        periodLabel.textContent = /not authorized|401/i.test(e.message) ? 'Login expired: log in again' : 'Failed to load period';
        rosterError = e.message || 'network error';
        renderNameList();
    }
}

async function refreshTally() {
    if (!currentPeriod) return;
    try {
        const data = await apiFetch(`/api/admin/attendance/summary?section_id=${encodeURIComponent(currentPeriod)}`);
        const rows = data.rows || [];
        currentRoster = rows;
        document.getElementById('tallyPresent').textContent = rows.filter(r => r.status === 'present').length;
        document.getElementById('tallyTardy').textContent = rows.filter(r => r.status === 'tardy').length;
        document.getElementById('tallyAbsent').textContent = rows.filter(r => !r.status).length;
        rosterError = null;
        renderNameList();
        renderRosterTable();
        renderHeadcount();
    } catch (e) { rosterError = e.message || 'network error'; renderNameList(); }
}

function renderRosterTable() {
    if (currentRoster.length === 0) {
        rosterBody.innerHTML = '<tr><td colspan="3" class="text-center text-muted">No students found for this period.</td></tr>';
        return;
    }
    rosterBody.innerHTML = currentRoster.map(r => {
        const statusClass = r.status === 'present' ? 'status-present' : r.status === 'tardy' ? 'status-tardy' : 'status-none';
        const statusText = r.status ? r.status[0].toUpperCase() + r.status.slice(1) : 'Not yet';
        const time = r.scanned_at ? new Date(r.scanned_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
        return `<tr>
            <td class="fw-bold">${r.first_name} ${r.last_name}</td>
            <td><span class="status-badge ${statusClass}">${statusText}</span></td>
            <td>${time}</td>
        </tr>`;
    }).join('');
}

// Why the list is empty, shown in the list itself (teacher 2026-11-30: on her phone the names just didn't
// show up -- a failed roster load used to leave it silently blank).
let rosterError = null;
function renderNameList() {
    if (!currentPeriod) { nameList.innerHTML = '<div class="list-group-item text-muted small">Pick a period at the top first.</div>'; return; }
    if (rosterError) {
        nameList.innerHTML = /not authorized|401/i.test(rosterError)
            ? '<div class="list-group-item small text-danger fw-bold">Your login expired on this device. <a href="/login.html">Log in again</a>, then come back.</div>'
            : `<div class="list-group-item small text-danger">Couldn't load the names (${rosterError}). <button type="button" class="btn btn-link btn-sm p-0 align-baseline" id="rosterRetry">Try again</button></div>`;
        return;
    }
    const q = nameSearch.value.trim().toLowerCase();
    const filtered = q
        ? currentRoster.filter(r => `${r.first_name} ${r.last_name}`.toLowerCase().includes(q))
        : currentRoster;
    if (filtered.length === 0) {
        nameList.innerHTML = '<div class="list-group-item text-muted small">No matching students.</div>';
        return;
    }
    nameList.innerHTML = filtered.map(r => {
        const statusClass = r.status === 'present' ? 'marked-present' : r.status === 'tardy' ? 'marked-tardy' : '';
        const statusTag = r.status
            ? `<span class="small"><i class="fas ${r.status === 'present' ? 'fa-check' : 'fa-triangle-exclamation'} me-1"></i>${r.status[0].toUpperCase() + r.status.slice(1)} <span class="fw-normal text-muted">(click to clear)</span></span>`
            : '';
        return `<button type="button" class="list-group-item list-group-item-action name-list-item ${statusClass}" data-student-id="${r.student_id}"${r.status ? ' data-marked="1"' : ''}><span>${r.last_name}, ${r.first_name}</span>${statusTag}</button>`;
    }).join('');
}

async function handleScan(studentId) {
    if (headcount && currentPeriod) { countStudent(studentId); return; }
    if (!currentPeriod) { showFeedback('error', { iconClass: 'fas fa-exclamation-triangle text-danger', name: 'No period selected', sub: 'Pick a period above first.' }); return; }
    try {
        const res = await fetch('/api/admin/attendance/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, section_id: currentPeriod })
        });
        const data = await res.json();

        if (!res.ok) {
            if (data.needsForm) {
                beep(220, 400);
                showFeedback('error', {
                    iconClass: 'fas fa-clipboard-list text-danger',
                    name: data.student ? `${data.student.first_name} ${data.student.last_name}` : 'Tardy form needed',
                    sub: data.error,
                    tardyLink: true,
                    overrideStudentId: studentId,
                    persistent: true
                });
            } else {
                beep(220, 400);
                showFeedback('error', { iconClass: 'fas fa-circle-xmark text-danger', name: 'Not Recorded', sub: data.error || 'Scan failed.' });
            }
            return;
        }

        if (data.already) {
            beep(440, 150);
            showFeedback('already', {
                iconClass: 'fas fa-circle-check text-secondary',
                name: `${data.student.first_name} ${data.student.last_name}`,
                sub: `Already marked ${data.status} today.`
            });
            return;
        }

        if (data.status === 'present') {
            beep(880, 150);
            showFeedback('present', { iconClass: 'fas fa-circle-check text-success', name: `${data.student.first_name} ${data.student.last_name}`, sub: 'Present' });
        } else {
            beep(660, 250);
            showFeedback('tardy', { iconClass: 'fas fa-triangle-exclamation text-warning', name: `${data.student.first_name} ${data.student.last_name}`, sub: `Tardy — ${data.reason || 'no reason given'}` });
        }
    } catch (e) {
        showFeedback('error', { iconClass: 'fas fa-circle-xmark text-danger', name: 'Error', sub: 'Could not reach the server.' });
    }
}

input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && input.value.trim()) {
        const id = input.value.trim();
        input.value = '';
        handleScan(id);
    }
});
// An iPad, iPhone or laptop camera can read the ID instead of a scanner
addCameraScan(input, handleScan);

// A phone or tablet has no USB scanner: keeping the scan box focused would hold the on-screen keyboard
// up over the name list. On touch screens, skip the refocusing and open the name list right away.
const TOUCH = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
document.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'rosterRetry') { rosterError = null; nameList.innerHTML = '<div class="list-group-item text-muted small">Loading…</div>'; loadCurrentPeriod(); return; }
    if (TOUCH) return;
    if (e.target.closest && e.target.closest('nav, .navbar, .dropdown-menu, .offcanvas')) return; // using the site menu
    if (noIdPanelOpen || noIdPanel.contains(e.target) || e.target === noIdToggle) return;
    if (rosterPanel.contains(e.target) || e.target === rosterToggle) return;
    if (hcPanel.contains(e.target)) return;
    if (pendingOverrideStudentId && overrideBox.contains(e.target)) return;
    if (document.activeElement !== input) focusInput();
});
setInterval(() => {
    if (TOUCH || noIdPanelOpen || pendingOverrideStudentId) return;
    // Leave the focus alone while the site menu is open
    if (document.querySelector('.navbar-collapse.show, .navbar-collapse.collapsing, .dropdown-menu.show')) return;
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('nav, .navbar')) return;
    if (document.activeElement !== input) focusInput();
}, 2000);

overrideBtn.addEventListener('click', async () => {
    if (!pendingOverrideStudentId || !currentPeriod) return;
    const reason = overrideReason.value.trim();
    overrideBtn.disabled = true;
    try {
        const res = await fetch('/api/admin/attendance/mark-tardy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: pendingOverrideStudentId, section_id: currentPeriod, reason })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to mark tardy.');
        beep(660, 250);
        showFeedback('tardy', {
            iconClass: 'fas fa-triangle-exclamation text-warning',
            name: `${data.student.first_name} ${data.student.last_name}`,
            sub: data.already ? `Already marked ${data.status} today.` : `Tardy — ${data.reason || 'no reason given'}`
        });
    } catch (e) {
        showFeedback('error', { iconClass: 'fas fa-circle-xmark text-danger', name: 'Error', sub: e.message });
    } finally {
        overrideBtn.disabled = false;
    }
});

periodSelect.addEventListener('change', () => {
    if (headcount) endHeadcount();
    currentPeriod = periodSelect.value || null;
    periodLabel.textContent = currentPeriod ? `Period ${currentPeriod}` : 'No period selected';
    refreshTally();
});

noIdToggle.addEventListener('click', () => {
    noIdPanelOpen = !noIdPanelOpen;
    noIdPanel.classList.toggle('d-none', !noIdPanelOpen);
    if (noIdPanelOpen) {
        refreshTally();
        nameSearch.focus();
    } else {
        focusInput();
    }
});

nameSearch.addEventListener('input', renderNameList);

// A click on a name that's already marked clears that one student back to "Not marked" (teacher 2026-11-12: undo an
// accidental Present). Only this click clears -- a second barcode/camera scan goes through handleScan and just says
// "Already marked". Headcount mode keeps using clicks to check students off.
async function clearStudent(studentId) {
    const r = currentRoster.find(x => String(x.student_id) === String(studentId));
    const name = r ? `${r.first_name} ${r.last_name}` : 'Student';
    try {
        const res = await fetch('/api/admin/attendance/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student_id: studentId, section_id: currentPeriod })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not clear.');
        beep(330, 200);
        showFeedback('already', { iconClass: 'fas fa-rotate-left text-secondary', name, sub: 'Cleared: back to Not marked. Click the name again to mark them.' });
    } catch (e) {
        showFeedback('error', { iconClass: 'fas fa-circle-xmark text-danger', name: 'Not cleared', sub: e.message });
    }
    refreshTally();
}

nameList.addEventListener('click', (e) => {
    const btn = e.target.closest('.name-list-item');
    if (!btn) return;
    if (btn.dataset.marked && !headcount && currentPeriod) { clearStudent(btn.dataset.studentId); return; }
    handleScan(btn.dataset.studentId);
});

rosterToggle.addEventListener('click', () => {
    rosterPanelOpen = !rosterPanelOpen;
    rosterPanel.classList.toggle('d-none', !rosterPanelOpen);
    rosterToggle.innerHTML = rosterPanelOpen
        ? '<i class="fas fa-xmark me-1"></i>Hide List'
        : '<i class="fas fa-list me-1"></i>View List';
    if (rosterPanelOpen) refreshTally();
});

loadCurrentPeriod();
if (TOUCH) {
    noIdPanelOpen = true;
    noIdPanel.classList.remove('d-none');
    nameList.innerHTML = '<div class="list-group-item text-muted small">Loading names…</div>';
} else {
    focusInput();
}
