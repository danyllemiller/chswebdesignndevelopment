// js/student/performance-review.js
// The student's half of the finals-week Performance Review (teacher 2026-12-04;
// server/routes/perfReviews.js): their review time, the self-review they fill
// out before it, and afterward Ms. Miller's ratings, grade and their goal.
import { getLoggedInUser } from '../modules/user-session.js';
import { apiFetch } from '../modules/api-client.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const fmtTime = (t) => { const [h, m] = String(t).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };

let data = null;
const has = v => v !== null && v !== undefined && v !== '';
let ratings = {};
let user = null;

function slotCard() {
    if (!data.slot) return `<div class="alert alert-secondary"><i class="fas fa-calendar me-2"></i>Your review time isn't set yet. Ms. Miller will add you to the schedule.</div>`;
    const mins = Math.round((new Date(`2000-01-01T${data.slot.end_time}`) - new Date(`2000-01-01T${data.slot.start_time}`)) / 60000);
    return `<div class="alert alert-primary d-flex align-items-center gap-3">
      <i class="fas fa-calendar-check fa-2x"></i>
      <div><div class="fw-bold">${esc(fmtDate(data.slot.review_date))} at ${fmtTime(data.slot.start_time)}</div>
      <div class="small">A ${mins}-minute 1:1 with Ms. Miller at her desk during class. Finish your self-review before then and bring one piece of work you're proud of, ready to show.</div></div>
    </div>`;
}

function reviewCard() {
    const r = data.review;
    return `<div class="card shadow-sm border-success mb-4"><div class="card-body p-4">
      <h5 class="fw-bold text-success mb-1"><i class="fas fa-clipboard-check me-2"></i>Your review is done: ${r.score} / ${r.total}</h5>
      ${has(r.overall) ? `<div class="fw-bold">Overall rating: ${r.overall} of 4 (${esc(data.scale[r.overall])})</div>` : ''}
      ${r.pay ? `<div class="mb-2"><i class="fas fa-money-bill-wave text-success me-1"></i>${esc(r.pay)}</div>` : ''}
      <p class="small text-muted">Your rating next to Ms. Miller's for each area.</p>
      <table class="table table-sm align-middle mb-3"><thead><tr><th>Area</th><th class="text-center">You</th><th class="text-center">Ms. Miller</th></tr></thead><tbody>
      ${data.criteria.map(c => `<tr><td>${esc(c.label)} <span class="small text-muted">WPR ${esc(c.wpr)}</span></td>
        <td class="text-center">${data.self && has(data.self.ratings[c.key]) ? data.self.ratings[c.key] : '–'}</td>
        <td class="text-center fw-bold">${has(r.ratings[c.key]) ? r.ratings[c.key] : '–'}</td></tr>`).join('')}
      </tbody></table>
      ${r.goal ? `<div class="fw-bold small">Your goal for next semester</div><div class="p-2 bg-light rounded" style="white-space:pre-wrap;">${esc(r.goal)}</div>` : ''}
    </div></div>`;
}

function formHtml() {
    const self = data.self || { ratings: {}, answers: {} };
    ratings = { ...self.ratings };
    const locked = !!data.review;
    const dis = locked ? 'disabled' : '';
    return `<div class="card shadow-sm border-0 mb-4"><div class="card-body p-4">
      <h5 class="fw-bold mb-1">Part 1: Rate yourself</h5>
      <p class="small text-muted mb-2">Be honest. A manager trusts an employee who can see their own weak spots. Give one real example for each area: a date, a project, a moment.</p>
      <div class="small scale-key mb-2">${[0, 1, 2, 3, 4].map(v => `<span><strong>${v}</strong> ${esc(data.scale[v])}</span>`).join('')}</div>
      ${data.criteria.map(c => `<div class="crit">
        <div class="d-flex justify-content-between align-items-start gap-3 flex-wrap">
          <div style="max-width:30rem;"><div class="fw-bold">${esc(c.label)} <span class="small text-muted fw-normal">WPR ${esc(c.wpr)}</span></div>
            <div class="small text-muted">${esc(c.looks)}</div></div>
          <div class="text-nowrap">${[0, 1, 2, 3, 4].map(v => `<button type="button" class="btn btn-sm rate-btn ${ratings[c.key] === v ? 'btn-primary' : 'btn-outline-primary'} ms-1" data-rate="${c.key}" data-val="${v}" title="${esc(data.scale[v])}" ${dis}>${v}</button>`).join('')}</div>
        </div>
        <input type="text" class="form-control form-control-sm mt-2" data-answer="proof_${c.key}" placeholder="My proof: one real example" value="${esc(self.answers[`proof_${c.key}`] || '')}" ${dis}>
      </div>`).join('')}
      <h5 class="fw-bold mt-4 mb-2">Part 2: Talk it through</h5>
      ${data.questions.map((q, i) => `<div class="mb-3">
        <label class="form-label small fw-bold">${i + 1}. ${esc(q.text)}</label>
        <textarea class="form-control" rows="3" data-answer="${esc(q.key)}" ${dis}>${esc(self.answers[q.key] || '')}</textarea>
      </div>`).join('')}
      ${locked ? '' : `<div class="d-flex gap-2 align-items-center flex-wrap">
        <button type="button" class="btn btn-outline-primary fw-bold" id="saveDraft"><i class="fas fa-save me-1"></i>Save draft</button>
        <button type="button" class="btn btn-success fw-bold" id="submitSelf"><i class="fas fa-paper-plane me-1"></i>${self.submitted_at ? 'Update my self-review' : 'Submit to Ms. Miller'}</button>
        <span id="saveStatus" class="small">${self.submitted_at ? '<span class="text-success fw-bold"><i class="fas fa-check me-1"></i>Submitted. You can still change it until your review.</span>' : ''}</span>
      </div>`}
    </div></div>`;
}

function render() {
    const root = document.querySelector('[data-perf-review]');
    if (!data.eligible) {
        root.innerHTML = `<div class="alert alert-secondary">Performance reviews are for Web Design 1 (A1) and Web Design 2 / Advanced Studies (B2) this semester.</div>`;
        return;
    }
    root.innerHTML = slotCard()
        + `<div class="small text-muted mb-1"><i class="fas fa-id-badge me-1"></i>Your job: <strong>${esc(data.job.title)}</strong> at $${Number(data.job.rate).toFixed(2)}/hr</div>`
        + `<div class="small mb-3"><i class="fas fa-money-bill-wave text-success me-1"></i><strong>What it means for your pay:</strong> ${esc(data.pay_rule || '')} Your overall rating is the average of the 6 areas.</div>`
        + (data.review ? reviewCard() : '')
        + formHtml();
}

function collect() {
    const answers = {};
    document.querySelectorAll('[data-answer]').forEach(el => { answers[el.dataset.answer] = el.value; });
    return answers;
}

async function save(submit) {
    const st = document.getElementById('saveStatus');
    st.innerHTML = '<span class="text-muted">Saving…</span>';
    try {
        await apiFetch('/api/student/perf-review/self', { method: 'POST', body: JSON.stringify({ student_id: user.student_id, ratings, answers: collect(), submit }) });
        if (submit) { await load(); document.getElementById('saveStatus').innerHTML = '<span class="text-success fw-bold"><i class="fas fa-check me-1"></i>Submitted to Ms. Miller.</span>'; }
        else st.innerHTML = `<span class="text-success">Draft saved ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</span>`;
    } catch (e) { st.innerHTML = `<span class="text-danger">${esc(e.message)}</span>`; }
}

async function load() {
    data = await apiFetch(`/api/student/perf-review?student_id=${encodeURIComponent(user.student_id)}`);
    render();
}

document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rate]');
    if (b) {
        ratings[b.dataset.rate] = Number(b.dataset.val);
        b.parentElement.querySelectorAll('[data-rate]').forEach(x => {
            const on = Number(x.dataset.val) === ratings[b.dataset.rate];
            x.classList.toggle('btn-primary', on); x.classList.toggle('btn-outline-primary', !on);
        });
        return;
    }
    if (e.target.closest('#saveDraft')) save(false);
    if (e.target.closest('#submitSelf')) save(true);
});

(async () => {
    user = getLoggedInUser();
    const root = document.querySelector('[data-perf-review]');
    if (!user || !user.student_id) { root.innerHTML = '<p class="text-muted small mb-0">Log in to see your performance review.</p>'; return; }
    try { await load(); }
    catch (e) { root.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
})();
