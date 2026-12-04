// js/admin/performance-reviews.js
// Finals-week Performance Reviews (teacher 2026-12-04; server/routes/perfReviews.js).
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, opts = {}) => {
    const res = await fetch('/api' + url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Server returned ${res.status}`);
    return data;
};
const fmtDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const fmtTime = (t) => { const [h, m] = String(t).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const money = (n) => `$${Number(n || 0).toFixed(2)}`;

let state = { criteria: [], scale: {}, total: 25, slots: [], days: [] };
let current = null; // { student_id, ratings }

// ---------- question script ----------
async function loadQuestions() {
    const list = document.getElementById('questionsList');
    try {
        const qs = await api('/admin/perf-reviews/questions');
        list.innerHTML = qs.length ? qs.map((q, i) => `
            <div class="question-row">
              <div class="question-num">${i + 1}.</div>
              <div class="question-text small">${esc(q.question_text)}</div>
              <button type="button" class="btn btn-sm btn-outline-secondary" data-remove-q="${q.id}" title="Remove"><i class="fas fa-times"></i></button>
            </div>`).join('') : '<div class="empty-note">No questions yet. Add one below.</div>';
    } catch (e) { list.innerHTML = `<div class="text-center py-3 text-danger small">${esc(e.message)}</div>`; }
}
document.getElementById('questionsList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove-q]');
    if (!b || !confirm('Remove this question from your script?')) return;
    await api(`/admin/perf-reviews/questions/${b.dataset.removeQ}`, { method: 'DELETE' }).catch(err => alert(err.message));
    loadQuestions();
});
document.getElementById('addQuestionBtn').addEventListener('click', async () => {
    const input = document.getElementById('newQuestionInput');
    if (!input.value.trim()) return;
    await api('/admin/perf-reviews/questions', { method: 'POST', body: JSON.stringify({ question_text: input.value.trim() }) }).catch(err => alert(err.message));
    input.value = '';
    loadQuestions();
});

// ---------- schedule ----------
function selfPill(s) {
    if (s.submitted_at) return '<span class="pill p-sub"><i class="fas fa-check me-1"></i>Self-review in</span>';
    if (Number(s.started)) return '<span class="pill p-draft">Self-review started</span>';
    return '<span class="pill p-none">No self-review yet</span>';
}

function openSlotsFor(cls) {
    return state.slots.filter(s => !s.student_id && s.class_period === cls);
}

function moveSelect(s) {
    const open = openSlotsFor(s.class_period);
    if (!open.length) return '';
    return `<select class="form-select form-select-sm d-inline-block w-auto" data-move="${esc(s.student_id)}" title="Move to another time">
        <option value="">Move…</option>
        ${open.map(o => `<option value="${o.id}">${esc(new Date(o.review_date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' }))} ${fmtTime(o.start_time)}</option>`).join('')}
      </select>`;
}

function render() {
    const box = document.getElementById('scheduleContainer');
    document.getElementById('buildRow').classList.toggle('d-none', state.slots.length > 0 && !state.unscheduled.length);
    const un = document.getElementById('unscheduled');
    un.innerHTML = state.unscheduled.length && state.slots.length ? `
      <div class="alert alert-warning small"><strong>Not on the schedule yet:</strong> ${state.unscheduled.map(s => `${esc(s.first_name)} ${esc(s.last_name)} (${esc(s.section_id)})`).join(', ')}.
      Click <strong>Build the schedule</strong> to give them the next open time, or add a time below.</div>` : '';
    if (!state.slots.length) { box.innerHTML = '<div class="card shadow-sm border-0"><div class="empty-note">No times yet. Click Build the schedule.</div></div>'; return; }
    const byDay = new Map();
    state.slots.forEach(s => {
        const k = `${s.review_date}|${s.class_period}`;
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(s);
    });
    box.innerHTML = [...byDay.entries()].map(([k, slots]) => {
        const [date, cls] = k.split('|');
        const day = state.days.find(d => d.date === date && d.section === cls);
        const makeup = day && !day.fill;
        const done = slots.filter(s => s.score !== null && s.score !== undefined).length;
        const people = slots.filter(s => s.student_id).length;
        return `<div class="card shadow-sm border-0 mb-3">
          <div class="day-header ${makeup ? 'makeup' : ''} d-flex justify-content-between">
            <span>${esc(fmtDate(date))} &middot; ${esc(cls)}${cls === 'B2' ? ' (WD2 + Advanced Studies)' : ' (WD1)'}${makeup ? ' &middot; make-ups' : ''}</span>
            <span class="small fw-normal">${done} of ${people} done</span>
          </div>
          <div class="card-body p-0">${slots.map(s => s.student_id ? `
            <div class="slot-row ${s.score !== null && s.score !== undefined ? 'scored' : ''}">
              <div class="fw-bold">${fmtTime(s.start_time)}</div>
              <div class="slot-name fw-semibold">${esc(s.last_name)}, ${esc(s.first_name)} ${s.section_id === 'AS-B2' ? '<span class="badge bg-info text-dark ms-1">AS</span>' : ''}</div>
              <div>${selfPill(s)}</div>
              <div>${s.score !== null && s.score !== undefined ? `<span class="pill p-sub">${Number(s.score)}/${state.total}</span>` : ''}</div>
              <div class="text-end text-nowrap">${moveSelect(s)}
                <button type="button" class="btn btn-sm ${s.score !== null && s.score !== undefined ? 'btn-outline-success' : 'btn-success'} fw-bold ms-1" data-review="${esc(s.student_id)}">${s.score !== null && s.score !== undefined ? 'Open' : 'Review'}</button></div>
            </div>` : `
            <div class="slot-row open">
              <div class="fw-bold text-muted">${fmtTime(s.start_time)}</div>
              <div class="slot-name">Open</div><div></div><div></div>
              <div class="text-end"><button type="button" class="btn btn-sm btn-outline-secondary" data-del-slot="${s.id}" title="Remove this time"><i class="fas fa-times"></i></button></div>
            </div>`).join('')}</div>
        </div>`;
    }).join('');
}

async function loadSchedule() {
    try {
        const data = await api('/admin/perf-reviews');
        state = { ...state, ...data };
        render();
    } catch (e) {
        document.getElementById('scheduleContainer').innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
    }
}

document.getElementById('buildBtn').addEventListener('click', async () => {
    const st = document.getElementById('buildStatus');
    st.textContent = 'Building…';
    try {
        const r = await api('/admin/perf-reviews/build', { method: 'POST' });
        st.textContent = `Done: ${r.assigned} student${r.assigned === 1 ? '' : 's'} scheduled.${r.unplaced.length ? ' No time left for: ' + r.unplaced.join(', ') : ''}`;
        loadSchedule();
    } catch (e) { st.textContent = e.message; }
});

document.getElementById('scheduleContainer').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-move]');
    if (!sel || !sel.value) return;
    try { await api('/admin/perf-reviews/move', { method: 'POST', body: JSON.stringify({ student_id: sel.dataset.move, slot_id: Number(sel.value) }) }); }
    catch (err) { alert(err.message); }
    loadSchedule();
});

document.getElementById('scheduleContainer').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-slot]');
    if (del) {
        await api(`/admin/perf-reviews/slot/${del.dataset.delSlot}`, { method: 'DELETE' }).catch(err => alert(err.message));
        return loadSchedule();
    }
    const rev = e.target.closest('[data-review]');
    if (rev) openReview(rev.dataset.review);
});

document.getElementById('addSlotBtn').addEventListener('click', async () => {
    const st = document.getElementById('addStatus');
    try {
        await api('/admin/perf-reviews/slot', { method: 'POST', body: JSON.stringify({
            review_date: document.getElementById('addDate').value,
            section_id: document.getElementById('addSection').value,
            start_time: document.getElementById('addTime').value,
        }) });
        st.textContent = 'Added.';
        loadSchedule();
    } catch (err) { st.textContent = err.message; }
});

// ---------- the review ----------
function critRow(cr, self, mgr) {
    const s = self && self.ratings ? self.ratings[cr.key] : null;
    const proof = self && self.answers ? self.answers[`proof_${cr.key}`] : '';
    return `<div class="crit">
      <div class="d-flex justify-content-between align-items-start gap-3">
        <div>
          <div class="fw-bold">${esc(cr.label)} <span class="text-muted small fw-normal">WPR ${esc(cr.wpr)}</span></div>
          <div class="small text-muted">${esc(cr.looks)}</div>
          <div class="self-tag mt-1">Self-rating: ${s ? `<strong>${s}</strong> (${esc(state.scale[s])})` : 'none'}${proof ? ` &middot; <em>"${esc(proof)}"</em>` : ''}</div>
        </div>
        <div class="text-nowrap">${[1, 2, 3, 4].map(v => `<button type="button" class="btn crit-btn ${mgr === v ? 'btn-primary' : 'btn-outline-primary'} ms-1" data-crit="${cr.key}" data-val="${v}" title="${esc(state.scale[v])}">${v}</button>`).join('')}</div>
      </div>
    </div>`;
}

async function openReview(studentId) {
    const modalEl = document.getElementById('reviewModal');
    const body = document.getElementById('reviewModalBody');
    document.getElementById('reviewModalStatus').textContent = '';
    body.innerHTML = '<div class="text-center py-4"><span class="spinner-border spinner-border-sm"></span></div>';
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
    try {
        const d = await api(`/admin/perf-reviews/student/${encodeURIComponent(studentId)}`);
        current = { student_id: studentId, ratings: { ...(d.review ? d.review.ratings : {}) } };
        const r = d.record;
        document.getElementById('reviewModalTitle').textContent = `Performance Review: ${d.student.first_name} ${d.student.last_name} (${d.student.section_id})`;
        const onTimePct = r.shifts ? Math.round((r.on_time / r.shifts) * 100) : null;
        const answers = d.self ? d.questions.map(q => {
            const a = d.self.answers[q.key];
            return `<div class="mb-2"><div class="small fw-bold">${esc(q.text)}</div><div class="answer">${a ? esc(a) : '<span class="text-muted fst-italic">No answer</span>'}</div></div>`;
        }).join('') : '<div class="text-muted fst-italic">No self-review yet. Ask the questions out loud instead.</div>';
        body.innerHTML = `
          <div class="row g-3">
            <div class="col-lg-5">
              <div class="rec-box mb-3">
                <div class="fw-bold mb-1"><i class="fas fa-id-badge me-1"></i>Employee record</div>
                <div>${esc(r.title)} &middot; ${money(r.rate)}/hr</div>
                <div>Attendance${r.attendance_since ? ` (scans since ${esc(r.attendance_since)})` : ''}: ${r.present} present, ${r.tardy} tardy, ${r.absent} no-call/no-show${r.called_in ? `, ${r.called_in} called in` : ''}</div>
                <div>Clock-ins: ${r.on_time} of ${r.shifts} on time${onTimePct !== null ? ` (${onTimePct}%)` : ''}</div>
                <div>Paychecks: ${r.checks}, ${r.hours} hrs, ${money(r.gross)} gross</div>
                ${d.slot ? `<div class="mt-1 text-muted small">Review time: ${esc(fmtDate(d.slot.review_date))}, ${fmtTime(d.slot.start_time)}</div>` : ''}
              </div>
              <div class="fw-bold mb-2">Their self-review ${d.self && d.self.submitted_at ? '<span class="pill p-sub ms-1">submitted</span>' : d.self ? '<span class="pill p-draft ms-1">draft</span>' : ''}</div>
              ${answers}
            </div>
            <div class="col-lg-7">
              <div class="fw-bold mb-1">Your ratings <span class="small text-muted fw-normal">1 Not yet &middot; 2 Getting there &middot; 3 Meets &middot; 4 Exceeds</span></div>
              <div id="critList">${state.criteria.map(cr => critRow(cr, d.self, current.ratings[cr.key])).join('')}</div>
              <div class="mt-3"><label class="form-label small fw-bold mb-1">Goal you agreed on for next semester (the student sees this)</label>
                <textarea id="reviewGoal" class="form-control form-control-sm" rows="2">${esc(d.review ? d.review.goal : (d.self && d.self.answers.goal) || '')}</textarea></div>
              <div class="mt-2"><label class="form-label small fw-bold mb-1">Private notes (only you see these)</label>
                <textarea id="reviewNotes" class="form-control form-control-sm" rows="2">${esc(d.review ? d.review.notes : '')}</textarea></div>
              <div class="mt-2 small" id="scorePreview"></div>
            </div>
          </div>`;
        updatePreview();
    } catch (e) { body.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
}

function updatePreview() {
    const vals = state.criteria.map(c => current.ratings[c.key]).filter(Boolean);
    const el = document.getElementById('scorePreview');
    if (!el) return;
    el.innerHTML = vals.length === state.criteria.length
        ? `<strong>Grade: ${Math.round((vals.reduce((a, b) => a + b, 0) / vals.length / 4) * state.total * 100) / 100} / ${state.total}</strong>`
        : `<span class="text-muted">${vals.length} of ${state.criteria.length} areas rated</span>`;
}

document.getElementById('reviewModalBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-crit]');
    if (!b || !current) return;
    current.ratings[b.dataset.crit] = Number(b.dataset.val);
    b.parentElement.querySelectorAll('[data-crit]').forEach(x => {
        const on = Number(x.dataset.val) === current.ratings[b.dataset.crit];
        x.classList.toggle('btn-primary', on); x.classList.toggle('btn-outline-primary', !on);
    });
    updatePreview();
});

document.getElementById('saveReviewBtn').addEventListener('click', async () => {
    const st = document.getElementById('reviewModalStatus');
    if (!current) return;
    try {
        const r = await api('/admin/perf-reviews/score', { method: 'POST', body: JSON.stringify({
            student_id: current.student_id, ratings: current.ratings,
            goal: document.getElementById('reviewGoal').value, notes: document.getElementById('reviewNotes').value,
        }) });
        st.innerHTML = `<span class="text-success fw-bold">Saved: ${r.score}/${r.total} is in the gradebook.</span>`;
        loadSchedule();
    } catch (e) { st.innerHTML = `<span class="text-danger">${esc(e.message)}</span>`; }
});

function start(auth) {
    if (!auth || !auth.isAuthenticated || !auth.isTeacher) return;
    loadQuestions();
    loadSchedule();
}
if (window.dacAuthData) start(window.dacAuthData);
else document.addEventListener('authComplete', () => start(window.dacAuthData));
