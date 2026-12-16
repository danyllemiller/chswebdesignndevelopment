// /js/admin/budget-game-leaderboard.js
import { apiFetch } from '../modules/api-client.js';

function money(n) {
    const v = Number(n) || 0;
    return (v < 0 ? '-$' : '$') + Math.abs(v).toFixed(2);
}

function scoreClass(score) {
    if (score >= 75) return 'score-high';
    if (score >= 45) return 'score-mid';
    return 'score-low';
}

function rankClass(rank) {
    if (rank === 1) return 'rank-1';
    if (rank === 2) return 'rank-2';
    if (rank === 3) return 'rank-3';
    return '';
}

function renderRows(rows) {
    const tbody = document.getElementById('leaderboardBody');
    if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="10" class="text-center p-5 text-muted">No one played The Paycheck during this quarter yet.</td></tr>`;
        return;
    }
    tbody.innerHTML = rows.map((r, i) => {
        const rank = i + 1;
        const medal = rank === 1 ? '<i class="fas fa-crown me-1"></i>' : '';
        return `
            <tr>
                <td class="rank-cell ${rankClass(rank)}">${medal}${rank}</td>
                <td class="fw-bold">${r.last_name}, ${r.first_name}</td>
                <td>${r.section_id || ''}</td>
                <td><span class="score-pill ${scoreClass(r.score)}">${r.score}</span></td>
                <td>${r.bills_paid}/${r.paychecks} <span class="text-muted small">(${Math.round(r.bills_rate * 100)}%)</span></td>
                <td>${Math.round(r.savings_rate * 100)}%</td>
                <td class="${r.overdrafts > 0 ? 'overdraft-flag' : ''}">${r.overdrafts}</td>
                <td>${r.life_events}${r.life_events_negative ? ` <span class="text-muted small">(${r.life_events_negative} rough)</span>` : ''}</td>
                <td>${money(r.net_worth)}</td>
                <td>${r.boss_trust ?? 50}</td>
            </tr>`;
    }).join('');
}

async function loadLeaderboard(start, end) {
    const tbody = document.getElementById('leaderboardBody');
    tbody.innerHTML = `<tr><td colspan="10" class="text-center p-5 text-muted"><div class="spinner-border text-primary mb-3"></div><br>Loading…</td></tr>`;
    try {
        const params = new URLSearchParams();
        if (start) params.set('start', start);
        if (end) params.set('end', end);
        const data = await apiFetch(`/api/admin/budget-game/leaderboard?${params.toString()}`);
        renderRows(data.rows || []);
        return data;
    } catch (e) {
        tbody.innerHTML = `<tr><td colspan="10" class="text-center p-5 text-danger">Failed to load leaderboard: ${e.message || e}</td></tr>`;
        return null;
    }
}

async function init() {
    const data = await loadLeaderboard();
    if (!data) return;

    const select = document.getElementById('quarterSelect');
    select.innerHTML = (data.quarters || []).map(q =>
        `<option value="${q.start}|${q.end}" ${q.start === data.start ? 'selected' : ''}>${q.label} (${q.start} – ${q.end})</option>`
    ).join('');

    select.addEventListener('change', () => {
        const [start, end] = select.value.split('|');
        loadLeaderboard(start, end);
    });
}

// Send & Request log (teacher 12/16): every student-to-student payment and request.
const escHtml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
async function loadZelleLog() {
    const body = document.getElementById('zelleLogBody');
    if (!body) return;
    try {
        const { rows } = await apiFetch('/api/admin/budget-game/zelle');
        if (!rows.length) { body.innerHTML = '<tr><td colspan="6" class="text-center text-muted p-3">No payments or requests yet.</td></tr>'; return; }
        const what = r => r.kind === 'send' ? 'Sent' : ({ paid: 'Request · paid', pending: 'Request · waiting', declined: 'Request · declined', canceled: 'Request · canceled' }[r.status] || r.status);
        body.innerHTML = rows.map(r => `
            <tr class="${r.kind === 'request' && r.status !== 'paid' ? 'text-muted' : ''}">
              <td class="text-nowrap">${new Date(r.resolved_at || r.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
              <td>${escHtml(r.payer)} <span class="text-muted small">${escHtml(r.payer_section || '')}</span></td>
              <td>${escHtml(r.payee)} <span class="text-muted small">${escHtml(r.payee_section || '')}</span></td>
              <td class="fw-bold">${money(r.amount)}</td>
              <td>${escHtml(r.memo)}</td>
              <td class="small">${what(r)}</td>
            </tr>`).join('');
    } catch (e) {
        body.innerHTML = `<tr><td colspan="6" class="text-center text-danger p-3">${escHtml(e.message)}</td></tr>`;
    }
}

document.addEventListener('DOMContentLoaded', init);
document.addEventListener('DOMContentLoaded', loadZelleLog);

// Workplace scenarios (teacher 12/16): what each student typed and decided.
async function loadWorkLog() {
    const body = document.getElementById('workLogBody');
    if (!body) return;
    try {
        const { rows } = await apiFetch('/api/admin/budget-game/work-scenarios');
        if (!rows.length) { body.innerHTML = '<tr><td colspan="7" class="text-center text-muted p-3">No answers yet.</td></tr>'; return; }
        const signed = n => (n > 0 ? '+' : '') + n;
        body.innerHTML = rows.map(r => `
            <tr>
              <td class="text-nowrap small">${new Date(r.answered_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
              <td class="text-nowrap">${escHtml(r.student)} <span class="text-muted small">${escHtml(r.section_id || '')}</span></td>
              <td class="small">${escHtml(r.message)}<div class="text-muted">${escHtml(r.skill)}</div></td>
              <td>${escHtml(r.response)}</td>
              <td class="small">${escHtml(r.decision)}</td>
              <td class="text-nowrap">${Number(r.money) ? money(r.money) : ''}</td>
              <td class="text-nowrap">${signed(Number(r.trust_change))} <span class="text-muted small">(${r.trust_after})</span></td>
            </tr>`).join('');
    } catch (e) {
        body.innerHTML = `<tr><td colspan="7" class="text-center text-danger p-3">${escHtml(e.message)}</td></tr>`;
    }
}
document.addEventListener('DOMContentLoaded', loadWorkLog);
