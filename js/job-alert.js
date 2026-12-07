// js/job-alert.js
// No-call/no-show alert (teacher 2026-12-02, server/lib/jobStatus.js): a
// promoted student with 3 no-call/no-shows in a row or 5 in a quarter shows
// here until the teacher decides. Each date can be marked "Called in" (a
// parent excused it in IC), or she can drop the student to Intern (they get a
// message saying why and how to earn the job back) or keep their job.
// Teacher-only, and only on /admin/ pages: it names students, and other pages
// may be up on the projector.
(function () {
  if (!/^\/admin\//.test(location.pathname)) return;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const day = d => { const [y, m, dd] = d.split('-').map(Number); const t = new Date(y, m - 1, dd, 12); return `${t.toLocaleDateString('en-US', { weekday: 'short' })} ${m}/${dd}`; };
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not save.'); return r.json(); });
  let flags = [];

  function render() {
    let bar = document.getElementById('job-alert');
    if (!flags.length) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'job-alert';
      bar.className = 'no-print d-print-none';
      bar.setAttribute('role', 'alert');
      bar.addEventListener('click', onClick);
      const after = document.getElementById('payroll-print-alert');
      if (after) after.after(bar); else document.body.prepend(bar);
    }
    bar.innerHTML = flags.map((f, i) => `
      <div class="alert alert-danger d-flex flex-wrap align-items-center justify-content-between gap-2 mb-0 rounded-0 border-0 border-bottom border-danger shadow-sm py-2 px-3">
        <div>
          <div class="fw-bold"><i class="fas fa-user-slash me-2"></i>No-call/no-show: ${esc(f.first_name)} ${esc(f.last_name)} (${esc(f.section_id)}, ${esc(f.role_title)}) has ${esc(f.reason)}.</div>
          <div class="small mt-1 d-flex flex-wrap align-items-center gap-1">Not excused:
            ${f.days.map(d => `<button type="button" class="btn btn-sm btn-light border py-0" data-i="${i}" data-excuse="${esc(d.date)}" data-sec="${esc(d.section_id)}" title="A parent called in and it's excused in IC">${esc(day(d.date))} &middot; Called in</button>`).join('')}
          </div>
        </div>
        <div class="d-flex gap-2">
          <button type="button" class="btn btn-sm btn-danger fw-bold" data-i="${i}" data-fire="1"><i class="fas fa-arrow-down me-1"></i>Drop to Intern</button>
          <button type="button" class="btn btn-sm btn-outline-dark fw-bold" data-i="${i}" data-keep="1">Keep their job</button>
        </div>
      </div>`).join('');
  }

  async function onClick(e) {
    const btn = e.target.closest('button[data-i]');
    if (!btn) return;
    const f = flags[Number(btn.dataset.i)];
    const name = `${f.first_name} ${f.last_name}`;
    let req;
    if (btn.dataset.excuse) {
      if (!confirm(`Mark ${name}'s absence on ${day(btn.dataset.excuse)} as called in (excused)?\n\nIt stops counting as a no-call/no-show, and that day's clock-in is excused.`)) return;
      req = post('/api/admin/attendance/excuse', { student_id: f.student_id, section_id: btn.dataset.sec, date: btn.dataset.excuse, excused: true });
    } else if (btn.dataset.fire) {
      if (!confirm(`Drop ${name} from ${f.role_title} to Intern starting today?\n\nThey'll get a message from you listing the dates, and that one full pay period with no unexcused absences gets the ${f.role_title} job back automatically on the next payday.`)) return;
      req = post('/api/admin/job/fire', { student_id: f.student_id });
    } else if (btn.dataset.keep) {
      if (!confirm(`Keep ${name} as ${f.role_title}?\n\nThese absences won't count toward firing again. New ones still will.`)) return;
      req = post('/api/admin/job/keep', { student_id: f.student_id });
    } else return;
    btn.disabled = true;
    try { await req; await load(); }
    catch (err) { btn.disabled = false; alert(err.message); }
  }

  async function load() {
    try {
      const res = await fetch('/api/admin/job/flags');
      if (!res.ok) return;
      flags = (await res.json()).flags || [];
    } catch (e) { return; }
    render();
  }

  function start(authData) {
    if (!authData || !authData.isAuthenticated || !authData.isTeacher) return;
    load();
  }
  if (window.dacAuthData) start(window.dacAuthData);
  else document.addEventListener('authComplete', () => start(window.dacAuthData));
})();
