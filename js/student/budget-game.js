// /js/student/budget-game.js
// "The Paycheck" -- client for the real-pay budgeting game. Every real,
// finalized payroll run becomes a paycheck event server-side; this page just
// renders whatever balance/transaction state the server already synced.
import { getLoggedInUser } from '../modules/user-session.js';
import { apiFetch } from '../modules/api-client.js';

let studentData = null;
let previewStudentId = null; // set only in staff read-only preview mode
let isStaffPreview = false;

function money(n) {
    const v = Number(n) || 0;
    return (v < 0 ? '-$' : '$') + Math.abs(v).toFixed(2);
}

function waitForAuth(timeout = 8000) {
    return new Promise((resolve) => {
        if (window.dacAuthData) { resolve(window.dacAuthData); return; }
        const handler = () => resolve(window.dacAuthData);
        document.addEventListener('authComplete', handler, { once: true });
        setTimeout(() => {
            document.removeEventListener('authComplete', handler);
            resolve({ isAuthenticated: false });
        }, timeout);
    });
}

function showBlocked(message) {
    document.querySelector('.container').innerHTML = `
        <div class="alert alert-warning text-center shadow-sm mt-5">
            <h4 class="fw-bold"><i class="fas fa-lock me-2"></i>Not Available Yet</h4>
            <p class="mb-0">${message}</p>
            <a href="/student" class="btn btn-primary mt-3">&laquo; Back to Portal</a>
        </div>`;
}

function isStaffUser(u) {
    return !!u && (u.role === 'admin' || u.section_id === 'Teacher');
}

async function init() {
    const authData = await waitForAuth();
    if (!authData.isAuthenticated) {
        window.location.replace(`/login.html?redirect=${encodeURIComponent(window.location.pathname)}`);
        return;
    }

    studentData = getLoggedInUser();
    initStickyBalances(); // both staff preview and real students show the same balance row

    // Check staff FIRST, before falling back on studentData.student_id --
    // a teacher account (e.g. Danylle's own "damiller" login) is itself a
    // row in the students table, so it has a real (but meaningless, for
    // this page) student_id of its own. Checking student_id first meant a
    // staff login silently loaded as if it were that account's own empty
    // budget data instead of ever reaching the preview picker below.
    if (isStaffUser(studentData)) {
        initStaffPreview();
        return;
    }

    if (!studentData || !studentData.student_id) {
        window.location.replace('/login.html');
        return;
    }

    document.getElementById('payBillsBtn').addEventListener('click', payBills);
    document.querySelectorAll('[data-dir]').forEach(btn => {
        btn.addEventListener('click', () => transfer(btn.dataset.dir));
    });
    document.getElementById('billsList').addEventListener('click', e => {
        const btn = e.target.closest('[data-paybill]');
        if (btn) payOne('/api/student/budget-game/pay-bill', { bill_key: btn.dataset.paybill }, 'billsMsg');
    });
    document.getElementById('creditCard').addEventListener('click', e => {
        const loan = e.target.closest('[data-payoff]'), debt = e.target.closest('[data-paycoll]');
        if (loan && confirm(`Pay off this loan now for ${loan.dataset.cost}? Paying early saves the interest on the payments left.`)) {
            payOne('/api/student/budget-game/loan-payoff', { loan_id: loan.dataset.payoff }, 'creditMsg');
        }
        if (debt) payOne('/api/student/budget-game/pay-collection', { collection_id: debt.dataset.paycoll }, 'creditMsg');
    });
    document.getElementById('addRoommateBtn').addEventListener('click', () => housing('add_roommate'));
    initZelle();
    document.getElementById('housingCard').addEventListener('click', e => {
        const btn = e.target.closest('[data-housing]');
        if (btn) housing(btn.dataset.housing, btn.dataset.id);
    });

    await loadState();
    checkWorkScenario();
}

// The navbar (includes/navbar.html) is itself sticky-top with a height that
// varies by viewport (the countdown banner wraps differently, mobile
// collapses the menu), so a hardcoded px offset would drift out of sync --
// measuring it directly and re-measuring on resize keeps the balance bar
// pinned exactly below the real navbar instead of overlapping or gapping.
function initStickyBalances() {
    const bar = document.getElementById('stickyBalances');
    if (!bar) return;
    function positionBar() {
        const nav = document.querySelector('nav.navbar');
        bar.style.top = `${nav ? nav.getBoundingClientRect().height : 0}px`;
    }
    positionBar();
    window.addEventListener('resize', positionBar);
    setTimeout(positionBar, 500); // catches late navbar reflow (fonts/logo loading in)

    const sentinel = document.createElement('div');
    bar.before(sentinel);
    new IntersectionObserver(([entry]) => {
        bar.classList.toggle('is-pinned', !entry.isIntersecting);
    }, { threshold: 1 }).observe(sentinel);
}

async function loadState() {
    const targetId = previewStudentId || studentData.student_id;
    try {
        const data = await apiFetch(`/api/student/budget-game/state?student_id=${encodeURIComponent(targetId)}`);
        renderState(data);
    } catch (e) {
        console.error('Failed to load budget game state:', e);
    }
}

// Staff has no student_id of their own, so there's no roster of a staff
// member's own data to fetch -- they pick a real student from the actual
// class roster and view that student's real, live state. Read-only: the
// action buttons are simply never wired up with click handlers below, and
// renderState() disables/hides them outright so it's visually obvious too.
async function initStaffPreview() {
    isStaffPreview = true;
    document.getElementById('staffPreviewPicker').classList.remove('d-none');
    const select = document.getElementById('staffPreviewSelect');
    try {
        const roster = await apiFetch('/api/admin/roster');
        const students = roster
            .filter(s => !s.archived && s.role !== 'teacher' && s.student_id)
            .sort((a, b) => {
                const periodA = a.display_period || a.section_id || '';
                const periodB = b.display_period || b.section_id || '';
                return periodA.localeCompare(periodB) || `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`);
            });
        select.innerHTML = '<option value="">Select a student to preview…</option>' +
            students.map(s => `<option value="${s.student_id}">${s.last_name}, ${s.first_name} — ${s.display_period || s.section_id || ''}</option>`).join('');
    } catch (e) {
        select.innerHTML = '<option value="">Failed to load roster</option>';
        return;
    }
    select.addEventListener('change', () => {
        previewStudentId = select.value || null;
        document.getElementById('staffPreviewBanner').classList.toggle('d-none', !previewStudentId);
        if (previewStudentId) loadState();
    });
}

function renderState(data) {
    document.getElementById('balChecking').textContent = money(data.checking);
    document.getElementById('balSavings').textContent = money(data.savings);
    document.getElementById('balInvested').textContent = money(data.invested);
    document.getElementById('balNetWorth').textContent = money(data.net_worth);

    document.getElementById('billsTotal').textContent = money(data.bills_total);
    renderBills(data);

    const payBtn = document.getElementById('payBillsBtn');
    if (isStaffPreview) {
        payBtn.disabled = true;
        payBtn.innerHTML = '<i class="fas fa-eye me-1"></i>Staff Preview (Read-Only)';
    } else if (!(data.bills_total > 0)) {
        payBtn.disabled = true;
        payBtn.innerHTML = '<i class="fas fa-check me-1"></i>' + (data.bills_paid_this_period ? 'Paid This Period' : 'Nothing Due');
    } else {
        payBtn.disabled = false;
        payBtn.innerHTML = `<i class="fas fa-check me-1"></i>Pay All ${money(data.bills_total)}`;
    }
    document.querySelectorAll('[data-dir]').forEach(btn => { btn.disabled = isStaffPreview; });

    if (data.housing) renderHousing(data.housing);
    if (data.credit) renderCredit(data);
    renderTransactions(data.transactions);
    renderBossTrust(data.boss_trust);
    loadZelle();
    if (!isStaffPreview) {
        maybeShowPaycheckBanner(data.transactions);
        maybeShowLifeEventBanner(data.transactions);
        maybeShowNotices(data.transactions);
    }
}

// Bills: each one shows what's due this payday, anything past due (late fees included), and how
// far behind it is. Each has its own Pay button, so a student who can't cover everything picks
// what to pay first; a shut-off service has a Turn Back On button instead.
function renderBills(data) {
    const off = isStaffPreview ? ' disabled' : '';
    document.getElementById('billsList').innerHTML = data.bills.map(b => {
        const behind = `${b.missed} payday${b.missed === 1 ? '' : 's'} behind`;
        const badge = b.state === 'off' ? '<span class="badge text-bg-danger">SHUT OFF</span>'
            : b.state === 'canceled' ? '<span class="badge text-bg-danger">CANCELED</span>'
            : b.state === 'ended' ? '<span class="badge text-bg-danger">Pay it or it goes to collections next payday</span>'
            : b.kind === 'family' && b.missed ? `<span class="badge text-bg-warning">You owe your family</span>`
            : b.missed && b.act_at && b.missed >= b.act_at - 1 ? `<span class="badge text-bg-danger">FINAL NOTICE · ${behind}</span>`
            : b.missed ? `<span class="badge text-bg-warning">LATE · ${behind}</span>`
            : b.first_payment_next ? '<span class="badge text-bg-light border">First payment next payday</span>'
            : b.paid && b.amount > 0 ? '<span class="badge text-bg-success">Paid</span>' : '';
        const parts = [];
        if (b.amount > 0) parts.push(`This payday: ${money(b.amount)}${b.paid ? ' (paid)' : ''}`);
        if (b.past_due > 0) parts.push(`<span class="text-danger fw-bold">Past due: ${money(b.past_due)}</span>${b.kind === 'family' ? '' : ' (late fees included)'}`);
        if (b.fix_fee) parts.push(`${b.state === 'canceled' ? 'DMV reinstatement' : 'Reconnect'} fee: ${money(b.fix_fee)}`);
        const cost = Math.round((b.due_now + b.fix_fee) * 100) / 100;
        const btn = cost > 0
            ? `<button class="btn btn-sm ${b.fix_fee ? 'btn-danger' : 'btn-outline-primary'} fw-bold" data-paybill="${esc(b.key)}"${off}>${b.fix_fee ? 'Turn Back On' : 'Pay'} ${money(cost)}</button>`
            : '';
        return `<div class="bill-row${b.state !== 'ok' || b.missed ? ' bill-late' : ''}">
            <div><div class="small fw-bold">${esc(b.label)} ${badge}</div><div class="small text-muted">${parts.join(' · ') || '&nbsp;'}</div></div>
            <div>${btn}</div></div>`;
    }).join('');

    const r = data.rules;
    if (!r) return;
    document.getElementById('billRules').innerHTML = `
        <p class="mb-1">Every payday is one month of bills. Pay them before the next payday, or:</p>
        <ul class="mb-2">
            <li><b>1 missed payday:</b> the bill carries over with a late fee (${r.late_fee_pct}% of the bill, at least ${money(r.late_fee_min)}).</li>
            <li><b>2 missed:</b> another late fee and a final notice.</li>
            <li><b>3 missed:</b> your <b>phone or power is shut off</b> (living without it costs ${money(r.shutoff_costs.phone)} or ${money(r.shutoff_costs.utilities)} every payday, and you can't call for a ride without a phone; turning it back on costs ${money(r.reconnect_fee)}), your <b>auto insurance is canceled</b> (no driving to work until you pay it plus a ${money(r.reinstate_fee)} DMV fee), you're <b>evicted</b> (you stay with family, and what you owe plus ${money(r.court_costs)} court costs goes to collections), or your <b>car is repossessed</b> (sold at auction; you still owe what the sale doesn't cover, plus a ${money(r.repo_fee)} towing fee).</li>
            <li><b>4 missed on a home</b> (its mortgage or its Property Tax &amp; HOA): <b>foreclosure</b>. It's sold at auction: you get back anything left after the debt, or you still owe the rest.</li>
            <li><b>Credit score:</b> starts at ${data.credit.start}. +${data.credit.changes.on_time} every payday all your bills were paid, ${data.credit.changes.missed} for each missed bill, and a big drop for a shutoff, eviction, repossession or foreclosure.</li>
        </ul>
        <p class="text-muted mb-0">Real life: many states let a lender take a car after just one missed payment, but most wait until you're 2 to 3 months behind. A mortgage foreclosure can't even start until you're 4 months (120 days) behind.</p>`;
}

function renderCredit(data) {
    const c = data.credit, off = isStaffPreview ? ' disabled' : '';
    const scoreEl = document.getElementById('creditScore');
    scoreEl.textContent = c.score;
    scoreEl.style.color = c.score >= 740 ? '#0a6e3f' : c.score >= 670 ? '#2f9e44' : c.score >= 580 ? '#b8860b' : '#c0200f';
    document.getElementById('creditBand').textContent = `${c.band}${c.score < 580 ? ': lenders will say no' : ''}`;
    document.getElementById('creditMarker').style.left = `${Math.max(0, Math.min(100, (c.score - 300) / 550 * 100))}%`;

    document.getElementById('loanList').innerHTML = (data.loans || []).length
        ? data.loans.map(l => `<div class="housing-row"><span><b>${l.kind === 'car' ? 'Car loan' : 'Mortgage'}: ${esc(l.label)}</b> &mdash; ${money(l.payment)} a payday at ${l.apr}% APR · ${l.payments_made} of ${l.n_payments} payments made${l.past_due > 0 ? ` · <span class="text-danger fw-bold">${money(l.past_due)} past due</span>` : ''}</span>
            <button class="btn btn-outline-success btn-sm fw-bold" data-payoff="${l.id}" data-cost="${money(l.payoff)}"${off}>Pay It Off: ${money(l.payoff)}</button></div>`).join('')
        : '<div class="small text-muted">No loans. At <a href="/student/budget-game-mall.html">The Mall</a>, cars and homes have a Finance button: a little down now, then a payment every payday.</div>';

    document.getElementById('collectionList').innerHTML = (data.collections || []).length
        ? data.collections.map(c2 => `<div class="housing-row bill-late"><span><b>${esc(c2.label)}</b> &mdash; <span class="text-danger fw-bold">${money(c2.amount)}</span></span>
            <button class="btn btn-danger btn-sm fw-bold" data-paycoll="${c2.id}"${off}>Pay It Off</button></div>`).join('')
            + '<p class="small text-muted mb-0 mt-1">While anything is in collections, no lender will give you a loan. Paying it off raises your score.</p>'
        : '<div class="small text-muted">Nothing in collections. Keep it that way!</div>';
}

// One payment from a button in Bills or Credit: a bill, a debt in collections, or a loan payoff
async function payOne(url, body, msgId) {
    const msg = document.getElementById(msgId);
    msg.className = 'small mt-2';
    msg.textContent = '';
    try {
        const out = await apiFetch(url, { method: 'POST', body: JSON.stringify({ student_id: studentData.student_id, ...body }) });
        await loadState();
        msg.className = 'small mt-2 text-success fw-bold';
        msg.textContent = out.message || 'Paid.';
    } catch (e) {
        msg.className = 'small mt-2 text-danger fw-bold';
        msg.textContent = e.message || "That didn't go through. Try again.";
    }
}

// Late, final-notice, shutoff, eviction, repossession and paid-off notices since the last visit
function maybeShowNotices(txns) {
    const key = `budgetGameNoticeSeen:${studentData.student_id}`;
    let seen = null;
    try { seen = localStorage.getItem(key); } catch (e) {}
    const fresh = (txns || []).filter(t => t.type === 'notice' && (!seen || new Date(t.created_at) > new Date(seen))).slice(0, 5);
    if (!fresh.length) return;
    const banner = document.getElementById('noticeBanner');
    banner.innerHTML = '<div class="fw-bold mb-1"><i class="fas fa-envelope-open-text me-1"></i>You have mail about your bills</div>'
        + fresh.map(t => `<div class="small mb-1">${esc(t.description)}</div>`).join('');
    banner.classList.remove('d-none');
    try { localStorage.setItem(key, fresh[0].created_at); } catch (e) {}
}

// Where You Live: an apartment or a home they own, roommates, and the homes
// they own (live in one, rent out the rest, or rent out all of them and rent
// an apartment). The server does the math; this lays it out and asks before
// anything that brings Rent back or loses a tenant.
let housingState = null;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderHousing(h) {
    housingState = h;
    const off = isStaffPreview ? ' disabled' : '';
    document.getElementById('homeLine').innerHTML = h.home
        ? `<i class="fas fa-house me-1 text-success"></i>You live in your <b>${esc(h.home.label)}</b>. Instead of rent, you pay its Property Tax &amp; HOA: <b>${money(h.tax_hoa)}</b> every pay period.`
        : `<i class="fas fa-building me-1 text-primary"></i>You rent an apartment. Rent is 1/3 of your average paycheck: <b>${money(h.rent)}</b> every pay period.`;

    const place = h.home ? `Your ${h.home.label}` : 'Your apartment';   // plain text (textContent below)
    document.getElementById('roommateList').innerHTML = h.roommates.length
        ? h.roommates.map(m => `<div class="housing-row"><span><i class="fas fa-user me-1 text-muted"></i>${esc(m.name)}${m.pending ? ' <span class="badge text-bg-warning">moves in next payday</span>' : ''}</span>
            <button class="btn btn-outline-danger btn-sm" data-housing="remove_roommate" data-id="${m.id}"${off}>Ask to Move Out</button></div>`).join('')
        : `<div class="small text-muted">No roommates. You pay ${h.home ? 'the utilities' : 'the whole rent and utilities'} yourself.</div>`;
    document.getElementById('addRoommateBtn').disabled = isStaffPreview;
    document.getElementById('roommateHelp').textContent = (h.home
        ? `A roommate rents a spare room: they pay you ${money(h.room_rent)} every payday and split the utilities with you.`
        : 'A roommate splits the rent and utilities with you, so each of you pays less. But a roommate can come up short on their share, or move out.')
        + ` ${place} has room for ${h.rooms} roommate${h.rooms === 1 ? '' : 's'}.`;

    document.getElementById('propertyList').innerHTML = h.properties.length
        ? h.properties.map(p => {
            const what = p.status === 'live' ? 'You live here.'
                : p.status === 'rented' ? `Rented to ${esc(p.tenant || 'a tenant')}. They pay you <b>${money(p.tenant_rent)}</b> every payday.`
                : 'Empty. Nobody lives here, and you still pay its Property Tax &amp; HOA.';
            const btns = (p.status !== 'rented' ? `<button class="btn btn-primary btn-sm fw-bold" data-housing="rent_out" data-id="${p.id}"${off}>Rent It Out (${money(p.tenant_rent)}/payday)</button>` : `<button class="btn btn-outline-secondary btn-sm" data-housing="stop_renting" data-id="${p.id}"${off}>Stop Renting It</button>`)
                + (p.status !== 'live' ? ` <button class="btn btn-outline-primary btn-sm" data-housing="move_in" data-id="${p.id}"${off}>Move In</button>` : '');
            const tax = p.tax_hoa !== undefined ? ` Property Tax &amp; HOA: ${money(p.tax_hoa)} every payday.` : '';
            return `<div class="housing-row"><span><b>${esc(p.label)}</b> &mdash; ${what}${tax}</span><span>${btns}</span></div>`;
        }).join('') + `<p class="small text-muted mb-0 mt-2">Renting out a home: your tenant pays you every payday, but you still pay its Property Tax &amp; HOA, and repairs and empty months come out of your pocket. If you rent out the home you live in, you move into an apartment and pay Rent again.</p>`
        : `<div class="small text-muted">You don't own a home yet. Homes are in <a href="/student/budget-game-mall.html">The Mall</a> under Housing. Once you own one, you can live in it or rent it out to a tenant.</div>`;
}

async function housing(action, id) {
    const h = housingState, msg = document.getElementById('housingMsg');
    const p = h && h.properties.find(x => String(x.id) === String(id));
    if (action === 'rent_out' && p && p.status === 'live'
        && !confirm(`You'll move out of your ${p.label} and rent an apartment, so Rent (${money(h.rent)}) goes back on your bills. Your tenant pays you ${money(p.tenant_rent)} every payday, starting next payday.\n\nRent it out?`)) return;
    if (action === 'move_in' && p && p.status === 'rented'
        && !confirm(`${p.tenant || 'Your tenant'} will move out, and you won't get their rent anymore.\n\nMove into your ${p.label}?`)) return;
    msg.className = 'small mt-2';
    msg.textContent = '';
    try {
        const out = await apiFetch('/api/student/budget-game/housing', {
            method: 'POST',
            body: JSON.stringify({ student_id: studentData.student_id, action, property_id: action === 'remove_roommate' ? undefined : id, roommate_id: action === 'remove_roommate' ? id : undefined })
        });
        await loadState();
        msg.className = 'small mt-2 text-success fw-bold';
        msg.textContent = out.message || 'Done.';
    } catch (e) {
        msg.className = 'small mt-2 text-danger fw-bold';
        msg.textContent = e.message || 'That didn\'t work. Try again.';
    }
}

function renderTransactions(txns) {
    const log = document.getElementById('txnLog');
    if (!txns || txns.length === 0) {
        log.innerHTML = '<div class="text-muted text-center small py-4">No transactions yet.</div>';
        return;
    }
    log.innerHTML = txns.map(t => {
        const amt = Number(t.amount);
        const dateStr = new Date(t.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        return `
            <div class="txn-row">
                <div>
                    <div class="txn-desc${t.type === 'notice' ? ' fw-bold' : ''}">${esc(t.description)}</div>
                    <div class="txn-date">${dateStr}</div>
                </div>
                <div class="txn-amount ${amt >= 0 ? 'positive' : 'negative'}">${amt === 0 ? '' : `${amt > 0 ? '+' : ''}${money(amt)}`}</div>
            </div>`;
    }).join('');
}

function paycheckSeenKey() {
    return `budgetGamePaycheckSeen:${studentData.student_id}`;
}

function maybeShowPaycheckBanner(txns) {
    const latestPaycheck = (txns || []).find(t => t.type === 'paycheck');
    if (!latestPaycheck) return;
    let lastSeen = null;
    try { lastSeen = localStorage.getItem(paycheckSeenKey()); } catch (e) {}
    if (lastSeen === latestPaycheck.created_at) return;

    const banner = document.getElementById('paycheckBanner');
    const text = document.getElementById('paycheckBannerText');
    text.textContent = `Payday! ${latestPaycheck.description} — ${money(latestPaycheck.amount)} deposited.`;
    banner.style.display = 'block';
    try { localStorage.setItem(paycheckSeenKey(), latestPaycheck.created_at); } catch (e) {}
}

function lifeEventSeenKey() {
    return `budgetGameLifeEventSeen:${studentData.student_id}`;
}

function maybeShowLifeEventBanner(txns) {
    const latestEvent = (txns || []).find(t => t.type === 'life_event');
    if (!latestEvent) return;
    let lastSeen = null;
    try { lastSeen = localStorage.getItem(lifeEventSeenKey()); } catch (e) {}
    if (lastSeen === latestEvent.created_at) return;

    const banner = document.getElementById('lifeEventBanner');
    const text = document.getElementById('lifeEventBannerText');
    const amt = Number(latestEvent.amount);
    text.textContent = `${latestEvent.description} (${amt >= 0 ? '+' : ''}${money(amt)})`;
    banner.style.display = 'block';
    try { localStorage.setItem(lifeEventSeenKey(), latestEvent.created_at); } catch (e) {}
}

async function payBills() {
    const btn = document.getElementById('payBillsBtn');
    const msg = document.getElementById('billsMsg');
    btn.disabled = true;
    msg.className = 'small mt-2';
    msg.textContent = '';
    try {
        const out = await apiFetch('/api/student/budget-game/pay-bills', {
            method: 'POST',
            body: JSON.stringify({ student_id: studentData.student_id })
        });
        await loadState();
        if (out && out.message) { msg.className = 'small mt-2 text-success fw-bold'; msg.textContent = out.message; }
    } catch (e) {
        msg.classList.add('text-danger', 'fw-bold');
        msg.textContent = e.message || 'Could not pay bills.';
        btn.disabled = false;
    }
}

async function transfer(direction) {
    const input = document.getElementById('transferAmount');
    const msg = document.getElementById('transferMsg');
    const amount = parseFloat(input.value);
    if (!(amount > 0)) {
        msg.className = 'small mt-2 text-danger fw-bold';
        msg.textContent = 'Enter an amount greater than $0.';
        return;
    }
    msg.className = 'small mt-2';
    msg.textContent = '';
    try {
        await apiFetch('/api/student/budget-game/transfer', {
            method: 'POST',
            body: JSON.stringify({ student_id: studentData.student_id, direction, amount })
        });
        input.value = '';
        await loadState();
    } catch (e) {
        msg.classList.add('text-danger', 'fw-bold');
        msg.textContent = e.message || 'Could not complete transfer.';
    }
}

// ============================================================================
// SEND & REQUEST MONEY (teacher 12/16): pay a Web Design friend from checking,
// or ask them for money. Every payment takes the payer's own password; $500 a
// day sent (the server's ZELLE_DAILY_LIMIT). Server: server/routes/budgetGame.js (budget_game_zelle).
// ============================================================================
let zelleLookupTimer = null;
const zelleMode = () => document.querySelector('input[name="zelleMode"]:checked')?.value || 'send';

async function loadZelle() {
    const targetId = previewStudentId || studentData.student_id;
    let d;
    try { d = await apiFetch(`/api/student/budget-game/zelle?student_id=${encodeURIComponent(targetId)}`); }
    catch { return; }
    const card = document.getElementById('zelleCard');
    card.classList.toggle('d-none', !d.eligible);
    if (!d.eligible) return;
    document.getElementById('zelleForm').classList.toggle('d-none', isStaffPreview);
    document.getElementById('zelleLimit').innerHTML = isStaffPreview
        ? `Sent today: ${money(d.sent_today)} of ${money(d.limit)}.`
        : `You can send <b>${money(d.left_today)}</b> more today (the limit is ${money(d.limit)} a day). Your teacher can see every payment and what it was for.`;
    const memo = m => `<span class="text-muted">· “${esc(m)}”</span>`;
    const off = isStaffPreview ? ' disabled' : '';
    document.getElementById('zelleAskedOfMe').innerHTML = d.asked_of_me.length ? `
        <div class="alert alert-warning py-2">
          <div class="fw-bold mb-1"><i class="fas fa-bell me-1"></i>Money requests waiting on you</div>
          ${d.asked_of_me.map(r => `
            <div class="d-flex flex-wrap align-items-center gap-2 py-1 border-top">
              <div class="me-auto"><b>${esc(r.name)}</b> asks you for <b>${money(r.amount)}</b> ${memo(r.memo)}</div>
              <input type="password" class="form-control form-control-sm" style="width:11rem" placeholder="your password" autocomplete="off" data-zpw="${r.id}"${off}>
              <button class="btn btn-success btn-sm fw-bold" data-zpay="${r.id}"${off}>Pay ${money(r.amount)}</button>
              <button class="btn btn-outline-secondary btn-sm" data-zdecline="${r.id}"${off}>Decline</button>
            </div>`).join('')}
          <div class="small mt-1" id="zelleAskMsg"></div>
        </div>` : '';
    const statusText = { pending: '<span class="badge bg-warning text-dark">waiting</span>', paid: '<span class="badge bg-success">paid ✓</span>', declined: '<span class="badge bg-secondary">declined</span>', canceled: '<span class="badge bg-light text-muted border">canceled</span>' };
    const mine = d.my_requests.map(r => `
        <div class="d-flex flex-wrap align-items-center gap-2 py-1 border-top small">
          <div class="me-auto">You asked <b>${esc(r.name)}</b> for <b>${money(r.amount)}</b> ${memo(r.memo)}</div>
          ${statusText[r.status] || ''}
          ${r.status === 'pending' ? `<button class="btn btn-outline-danger btn-sm py-0" data-zcancel="${r.id}"${off}>Cancel</button>` : ''}
        </div>`).join('');
    const recent = d.recent.map(r => `
        <div class="d-flex flex-wrap gap-2 py-1 border-top small">
          <div class="me-auto">${r.direction === 'out' ? `You paid <b>${esc(r.name)}</b>` : `<b>${esc(r.name)}</b> paid you`} ${memo(r.memo)}</div>
          <b class="${r.direction === 'out' ? 'text-danger' : 'text-success'}">${r.direction === 'out' ? '−' : '+'}${money(r.amount)}</b>
        </div>`).join('');
    document.getElementById('zelleMine').innerHTML =
        (mine ? `<div class="fw-bold small mb-1">Your requests</div>${mine}` : '') +
        (recent ? `<div class="fw-bold small mb-1 mt-3">Recent payments (last 30 days)</div>${recent}` : '');
}

function zelleSetMode() {
    const send = zelleMode() === 'send';
    document.getElementById('zellePwWrap').classList.toggle('d-none', !send);
    document.querySelector('label[for="zelleUser"]').firstChild.textContent = send ? "1. Your friend's username " : '1. Username of the friend you’re asking ';
    zelleUpdateButton();
    zelleLookup();
}

function zelleUpdateButton() {
    const send = zelleMode() === 'send';
    const amt = parseFloat(document.getElementById('zelleAmount').value);
    const who = document.getElementById('zelleWho').dataset.name || '';
    const btn = document.getElementById('zelleGo');
    const amtText = amt > 0 ? ` ${money(amt)}` : '';
    btn.innerHTML = send
        ? `<i class="fas fa-paper-plane me-1"></i>Send${amtText}${who ? ` to ${esc(who)}` : ''}`
        : `<i class="fas fa-hand-holding-dollar me-1"></i>Request${amtText}${who ? ` from ${esc(who)}` : ''}`;
}

function zelleLookup() {
    clearTimeout(zelleLookupTimer);
    const who = document.getElementById('zelleWho');
    const username = document.getElementById('zelleUser').value.trim();
    who.dataset.name = '';
    if (!username) { who.innerHTML = ''; zelleUpdateButton(); return; }
    zelleLookupTimer = setTimeout(async () => {
        try {
            const r = await apiFetch(`/api/student/budget-game/zelle/lookup?student_id=${encodeURIComponent(studentData.student_id)}&username=${encodeURIComponent(username)}`);
            who.dataset.name = r.name;
            who.innerHTML = `<span class="text-success fw-bold"><i class="fas fa-circle-check me-1"></i>${zelleMode() === 'send' ? 'Sending to' : 'Asking'} ${esc(r.name)}</span> <span class="text-muted">Not the right person? Fix the username.</span>`;
        } catch (e) {
            who.innerHTML = `<span class="text-danger">${esc(e.message)}</span>`;
        }
        zelleUpdateButton();
    }, 400);
}

async function zelleSubmit() {
    const msg = document.getElementById('zelleMsg');
    const send = zelleMode() === 'send';
    const username = document.getElementById('zelleUser').value.trim();
    const amount = document.getElementById('zelleAmount').value;
    const memo = document.getElementById('zelleMemo').value.trim();
    const pw = document.getElementById('zellePw');
    const btn = document.getElementById('zelleGo');
    msg.className = 'small mt-2';
    btn.disabled = true;
    try {
        const body = send
            ? { student_id: studentData.student_id, to_username: username, amount, memo, password: pw.value }
            : { student_id: studentData.student_id, from_username: username, amount, memo };
        const r = await apiFetch(`/api/student/budget-game/zelle/${send ? 'send' : 'request'}`, { method: 'POST', body: JSON.stringify(body) });
        ['zelleUser', 'zelleAmount', 'zelleMemo', 'zellePw'].forEach(id => { document.getElementById(id).value = ''; });
        document.getElementById('zelleWho').innerHTML = '';
        document.getElementById('zelleWho').dataset.name = '';
        msg.className = 'small mt-2 text-success fw-bold';
        msg.textContent = r.message;
        await loadState();
    } catch (e) {
        pw.value = '';
        msg.className = 'small mt-2 text-danger fw-bold';
        msg.textContent = e.message || 'Nothing was sent. Try again.';
    }
    btn.disabled = false;
    zelleUpdateButton();
}

async function zelleAct(action, id) {
    const msg = document.getElementById('zelleAskMsg') || document.getElementById('zelleMsg');
    const body = { student_id: studentData.student_id, request_id: id };
    if (action === 'pay') body.password = document.querySelector(`[data-zpw="${id}"]`)?.value || '';
    try {
        const r = await apiFetch(`/api/student/budget-game/zelle/${action}`, { method: 'POST', body: JSON.stringify(body) });
        await loadState();
        const m = document.getElementById('zelleAskMsg') || document.getElementById('zelleMsg');
        m.className = 'small mt-1 text-success fw-bold';
        m.textContent = r.message;
    } catch (e) {
        msg.className = 'small mt-1 text-danger fw-bold';
        msg.textContent = e.message || 'That didn’t work. Try again.';
    }
}

function initZelle() {
    document.querySelectorAll('input[name="zelleMode"]').forEach(r => r.addEventListener('change', zelleSetMode));
    document.getElementById('zelleUser').addEventListener('input', zelleLookup);
    document.getElementById('zelleAmount').addEventListener('input', zelleUpdateButton);
    document.getElementById('zelleGo').addEventListener('click', zelleSubmit);
    document.getElementById('zelleCard').addEventListener('click', e => {
        const pay = e.target.closest('[data-zpay]'), dec = e.target.closest('[data-zdecline]'), can = e.target.closest('[data-zcancel]');
        if (pay) zelleAct('pay', pay.dataset.zpay);
        if (dec && confirm('Decline this request? They’ll see it was declined.')) zelleAct('decline', dec.dataset.zdecline);
        if (can) zelleAct('cancel', can.dataset.zcancel);
    });
}

// ============================================================================
// WORKPLACE SCENARIOS (teacher 12/16): about 1 in 3 visits, a message pops up
// from a boss, coworker or customer. Students type what they'd say (not
// judged; they see how a professional might say it) and pick what they
// decide; the decision changes checking and Boss Trust. Closing it means it
// comes back next visit. Server: server/routes/budgetGame.js.
// ============================================================================
let workScenario = null;

function renderBossTrust(v) {
    const n = Math.max(0, Math.min(100, Number(v ?? 50)));
    const bar = document.getElementById('bossTrustBar');
    if (!bar) return;
    bar.style.width = `${n}%`;
    bar.textContent = n;
    bar.className = 'progress-bar fw-bold ' + (n >= 70 ? 'bg-success' : n >= 40 ? 'bg-primary' : 'bg-danger');
    document.getElementById('bossTrustText').textContent =
        n >= 80 ? 'Your boss counts on you.' : n >= 60 ? 'Your boss trusts you.' : n >= 40 ? 'Your boss is still getting to know you.' : n >= 20 ? 'Your boss is watching you closely.' : 'Your job is at risk.';
}

async function checkWorkScenario() {
    try {
        const d = await apiFetch(`/api/student/budget-game/work-scenario?student_id=${encodeURIComponent(studentData.student_id)}&visit=1`);
        if (d && d.scenario) showWorkScenario(d.scenario);
    } catch { /* no scenario this time */ }
}

function workWordCount(text) {
    return String(text || '').trim().split(/\s+/).filter(w => /[a-z0-9]/i.test(w)).length;
}

function showWorkScenario(sc) {
    workScenario = sc;
    document.getElementById('workModalTitle').innerHTML = `<i class="fas fa-mobile-screen-button me-2"></i>New message: ${esc(sc.from)}`;
    document.getElementById('workModalBody').innerHTML = `
        <div class="p-3 mb-3 rounded-3 border bg-light fs-5">${esc(sc.message)}</div>
        <label class="form-label fw-bold" for="workResponse">1. ${esc(sc.ask)} <span class="fw-normal text-muted">Type exactly what you would say, in your own words (at least ${sc.min_words} words).</span></label>
        <textarea class="form-control" id="workResponse" rows="4" maxlength="1000"></textarea>
        <div class="small text-muted mt-1" id="workWords">0 words</div>
        <div class="fw-bold mt-3 mb-2">2. What do you decide to do?</div>
        ${sc.decisions.map((d, i) => `
          <div class="form-check mb-2">
            <input class="form-check-input" type="radio" name="workDecision" id="workDec${i}" value="${esc(d.key)}">
            <label class="form-check-label" for="workDec${i}">${esc(d.label)}</label>
          </div>`).join('')}
        <div class="small mt-2" id="workMsg"></div>
        <div class="small text-muted mt-2"><i class="fas fa-circle-info me-1"></i>Not ready? Close this and it will pop up again next time you open The Paycheck.</div>`;
    document.getElementById('workModalFooter').innerHTML =
        `<button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Answer later</button>
         <button type="button" class="btn btn-primary fw-bold" id="workSubmit"><i class="fas fa-paper-plane me-1"></i>Send my answer</button>`;
    const box = document.getElementById('workResponse');
    box.addEventListener('input', () => {
        const n = workWordCount(box.value);
        document.getElementById('workWords').textContent = `${n} word${n === 1 ? '' : 's'}${n < sc.min_words ? ` (${sc.min_words - n} more to go)` : ''}`;
    });
    document.getElementById('workSubmit').addEventListener('click', submitWorkScenario);
    bootstrap.Modal.getOrCreateInstance(document.getElementById('workModal')).show();
}

async function submitWorkScenario() {
    const msg = document.getElementById('workMsg');
    const response = document.getElementById('workResponse').value;
    const decision = document.querySelector('input[name="workDecision"]:checked')?.value;
    msg.className = 'small mt-2 text-danger fw-bold';
    if (workWordCount(response) < workScenario.min_words) { msg.textContent = `Type at least ${workScenario.min_words} words: exactly what you would say.`; return; }
    if (!decision) { msg.textContent = 'Pick what you decide to do.'; return; }
    const btn = document.getElementById('workSubmit');
    btn.disabled = true;
    try {
        const r = await apiFetch('/api/student/budget-game/work-scenario/answer', {
            method: 'POST',
            body: JSON.stringify({ student_id: studentData.student_id, log_id: workScenario.log_id, response, decision })
        });
        const moneyTxt = r.money === 0 ? 'No change to your pay' : `${r.money > 0 ? '+' : ''}${money(r.money)} ${r.money > 0 ? 'added to' : 'taken from'} checking`;
        const trustTxt = r.trust_change === 0 ? 'Boss Trust stayed the same' : `Boss Trust ${r.trust_change > 0 ? '+' : ''}${r.trust_change} (now ${r.boss_trust})`;
        document.getElementById('workModalTitle').innerHTML = '<i class="fas fa-briefcase me-2"></i>What happened';
        document.getElementById('workModalBody').innerHTML = `
            <p class="fs-5 mb-2">${esc(r.outcome)}</p>
            <div class="d-flex flex-wrap gap-2 mb-3">
              <span class="badge ${r.money > 0 ? 'bg-success' : r.money < 0 ? 'bg-danger' : 'bg-secondary'} fs-6">${moneyTxt}</span>
              <span class="badge ${r.trust_change > 0 ? 'bg-success' : r.trust_change < 0 ? 'bg-danger' : 'bg-secondary'} fs-6">${trustTxt}</span>
            </div>
            <div class="fw-bold">What you said:</div>
            <div class="p-2 mb-3 rounded border bg-light">${esc(r.said)}</div>
            <div class="fw-bold">How a professional might say it:</div>
            <div class="p-2 mb-3 rounded border border-success">${esc(r.pro)}</div>
            <div class="mb-1"><b>Remember:</b> ${esc(r.tip)}</div>
            <div class="small text-muted">Workplace Readiness skill: ${esc(r.skill)}</div>`;
        document.getElementById('workModalFooter').innerHTML = '<button type="button" class="btn btn-primary fw-bold" data-bs-dismiss="modal">Back to work</button>';
        workScenario = null;
        renderBossTrust(r.boss_trust);
        loadState();
    } catch (e) {
        btn.disabled = false;
        msg.textContent = e.message || 'Could not save your answer. Try again.';
    }
}

document.addEventListener('DOMContentLoaded', init);
