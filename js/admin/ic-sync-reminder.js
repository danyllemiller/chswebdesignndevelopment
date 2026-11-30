// /js/admin/ic-sync-reminder.js
import { apiFetch } from '../modules/api-client.js';

const pendingBody = document.getElementById('pendingBody');
const markAllBtn = document.getElementById('markAllBtn');
const markSelectedBtn = document.getElementById('markSelectedBtn');

function fmtTime(d) {
    return new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function fmtDate(d) {
    return new Date(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

async function load() {
    pendingBody.innerHTML = `<tr><td colspan="5" class="text-center p-5 text-muted"><div class="spinner-border text-primary mb-3"></div><br>Loading…</td></tr>`;
    try {
        const data = await apiFetch('/api/admin/attendance/ic-pending');
        const rows = data.rows || [];
        if (rows.length === 0) {
            pendingBody.innerHTML = '<tr><td colspan="5" class="text-center p-5 text-muted"><i class="fas fa-circle-check fa-2x text-success mb-2"></i><br>All caught up -- nothing pending.</td></tr>';
            markSelectedBtn.classList.add('d-none');
            return;
        }
        pendingBody.innerHTML = rows.map(r => {
            // An excused (signed) pass on a tardy flips the real IC action --
            // present, not tardy -- so this has to read as the opposite of
            // the ordinary tardy badge, not a footnote on it.
            const isExcused = r.status === 'tardy' && r.had_pass === 'yes';
            // More than 15 minutes late is an EXTENDED tardy in Infinite Campus (teacher 2026-11-30).
            // The time is when the late pass was filled out (or the tardy scan if there was no pass).
            const isExtended = r.status === 'tardy' && !isExcused && r.extended;
            const lateLine = r.status === 'tardy' && r.late_at
                ? `<div class="late-note${isExtended ? ' extended' : ''}">${r.form_at ? 'Late pass filled out' : 'Scanned'} at ${fmtTime(r.late_at)}${r.minutes_late == null ? '' : r.minutes_late < 1 ? ' · on time / under 1 min' : ` · ${r.minutes_late} min late`}</div>`
                : '';
            const actionHtml = isExcused
                ? `<span class="status-badge status-excused"><i class="fas fa-circle-check me-1"></i>Mark PRESENT</span><div class="excused-note">Signed pass on file -- excused</div>${lateLine}`
                : isExtended
                    ? `<span class="status-badge status-extended"><i class="fas fa-clock me-1"></i>Mark EXTENDED TARDY</span>${lateLine}`
                    : `<span class="status-badge status-${r.status}">Mark ${r.status[0].toUpperCase() + r.status.slice(1)}</span>${lateLine}`;
            return `
            <tr class="${isExcused ? 'excused-row' : isExtended ? 'extended-row' : ''}">
                <td><input type="checkbox" class="form-check-input row-check" value="${r.id}"></td>
                <td class="fw-bold">${r.first_name} ${r.last_name}</td>
                <td>${r.section_id}</td>
                <td>${fmtDate(r.date)}</td>
                <td>${actionHtml}</td>
            </tr>`;
        }).join('');
        markSelectedBtn.classList.remove('d-none');
    } catch (e) {
        pendingBody.innerHTML = `<tr><td colspan="5" class="text-center p-4 text-danger">Failed to load: ${e.message}</td></tr>`;
    }
}

markAllBtn.addEventListener('click', async () => {
    if (!confirm('Mark every pending row as done in Infinite Campus?')) return;
    try {
        await apiFetch('/api/admin/attendance/ic-sync', { method: 'POST', body: JSON.stringify({ all: true }) });
        load();
    } catch (e) { alert('Failed: ' + e.message); }
});

markSelectedBtn.addEventListener('click', async () => {
    const ids = [...document.querySelectorAll('.row-check:checked')].map(c => Number(c.value));
    if (ids.length === 0) { alert('Select at least one row first.'); return; }
    try {
        await apiFetch('/api/admin/attendance/ic-sync', { method: 'POST', body: JSON.stringify({ ids }) });
        load();
    } catch (e) { alert('Failed: ' + e.message); }
});

document.addEventListener('DOMContentLoaded', load);
