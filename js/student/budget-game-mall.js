// /js/student/budget-game-mall.js
import { getLoggedInUser } from '../modules/user-session.js';
import { apiFetch } from '../modules/api-client.js';
import { createCartController } from './modules/budget-cart.js';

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

function isStaffUser(u) {
    return !!u && (u.role === 'admin' || u.section_id === 'Teacher');
}

// Mall shows every store category except groceries (its own page) -- new
// categories a teacher adds later via Store Manager show up automatically,
// with a generic icon/label fallback for anything not in this map.
const CATEGORY_META = {
    clothes:   { label: 'Clothes',   icon: 'fa-shirt' },
    household: { label: 'Household', icon: 'fa-house-chimney' },
    vehicles:  { label: 'Vehicles',  icon: 'fa-car' },
    housing:   { label: 'Housing',   icon: 'fa-house' },
    other:     { label: 'Other',     icon: 'fa-store' }
};

// Cars and homes can also be bought with a loan (Finance)
const FINANCEABLE = ['vehicles', 'housing'];

function itemCardHtml(item, category) {
    const img = item.image
        ? `<img src="${item.image}" alt="${item.label}" loading="lazy">`
        : `<i class="fas fa-box item-image-placeholder"></i>`;
    return `
        <div class="col-6 col-md-4 col-lg-3 col-xl-2">
            <div class="item-card">
                <div class="item-image-wrap">${img}</div>
                <div class="item-card-body">
                    <div class="item-label">${item.label}</div>
                    <div class="item-price-row">
                        <span class="item-price-tag">${money(item.price)}</span>
                        <button class="btn btn-sm btn-dark fw-bold add-to-cart-btn" data-key="${item.key}">Add</button>
                    </div>
                    ${FINANCEABLE.includes(category) ? `<button class="btn btn-sm btn-outline-primary fw-bold w-100 mt-2 finance-btn" data-key="${item.key}"><i class="fas fa-file-signature me-1"></i>Finance</button>` : ''}
                </div>
            </div>
        </div>`;
}

// The lender's offer for one car or home: the down payment, the payment every payday and the
// interest, or why the loan is denied. Signing pays the down payment and starts the payments.
let loanItemKey = null;
async function showLoanOffer(studentId, itemKey) {
    loanItemKey = itemKey;
    const body = document.getElementById('loanBody'), sign = document.getElementById('loanSignBtn');
    document.getElementById('loanCloseBtn').textContent = 'Not Now';
    body.innerHTML = '<div class="text-muted small">Checking with the lender…</div>';
    sign.classList.add('d-none');
    bootstrap.Modal.getOrCreateInstance(document.getElementById('loanModal')).show();
    try {
        const o = await apiFetch(`/api/student/budget-game/loan-offer?student_id=${encodeURIComponent(studentId)}&item_key=${encodeURIComponent(itemKey)}`);
        document.getElementById('loanTitle').textContent = `Finance a ${o.item || 'purchase'}`;
        const score = o.score ? `<p class="mb-2">Your credit score: <b>${o.score}</b> (${o.band})</p>` : '';
        if (!o.approved) {
            body.innerHTML = `${score}<div class="alert alert-danger mb-0"><i class="fas fa-ban me-1"></i>${o.reason}</div>`;
            return;
        }
        const late = o.kind === 'car' ? 'Miss 3 payments in a row and the lender repossesses it.' : 'Miss 4 payments in a row and the bank forecloses on it.';
        body.innerHTML = `${score}
            <table class="table table-sm mb-2">
                <tr><td>Price</td><td class="text-end fw-bold">${money(o.price)}</td></tr>
                <tr><td>Down payment (${o.down_pct}%), out of checking today</td><td class="text-end fw-bold">${money(o.down)}</td></tr>
                <tr><td>Loan</td><td class="text-end">${money(o.principal)} at ${o.apr}% APR</td></tr>
                <tr><td>Payment</td><td class="text-end fw-bold">${money(o.payment)} every payday for ${o.n} paydays</td></tr>
                <tr><td>Total you'll pay</td><td class="text-end fw-bold">${money(o.total)}</td></tr>
                <tr><td class="text-danger">Interest (the cost of borrowing)</td><td class="text-end text-danger fw-bold">${money(o.interest)}</td></tr>
            </table>
            <p class="small text-muted mb-0">The first payment is due next payday and goes on your bills. ${late}${o.kind === 'home' ? ' You also pay its Property Tax &amp; HOA every payday.' : ' You also pay Auto Insurance every payday.'}</p>
            ${o.checking < o.down ? `<div class="alert alert-warning mt-2 mb-0">You need ${money(o.down)} for the down payment, but you only have ${money(o.checking)} in checking.</div>` : ''}`;
        if (o.checking >= o.down) sign.classList.remove('d-none');
    } catch (e) {
        body.innerHTML = `<div class="alert alert-danger mb-0">${e.message || 'The lender couldn\'t be reached. Try again.'}</div>`;
    }
}

async function signLoan(studentId) {
    const body = document.getElementById('loanBody'), sign = document.getElementById('loanSignBtn');
    sign.disabled = true;
    try {
        const out = await apiFetch('/api/student/budget-game/finance', {
            method: 'POST', body: JSON.stringify({ student_id: studentId, item_key: loanItemKey })
        });
        body.innerHTML = `<div class="alert alert-success mb-0"><i class="fas fa-circle-check me-1"></i>${out.message} Checking is now ${money(out.checking)}.</div>`;
        sign.classList.add('d-none');
        document.getElementById('loanCloseBtn').textContent = 'Done';
    } catch (e) {
        body.insertAdjacentHTML('beforeend', `<div class="alert alert-danger mt-2 mb-0">${e.message || 'That didn\'t go through.'}</div>`);
    }
    sign.disabled = false;
}

async function init() {
    const authData = await waitForAuth();
    if (!authData.isAuthenticated) {
        window.location.replace(`/login.html?redirect=${encodeURIComponent(window.location.pathname)}`);
        return;
    }
    const studentData = getLoggedInUser();
    if (isStaffUser(studentData)) {
        document.getElementById('storeSections').classList.add('d-none');
        const msg = document.getElementById('blockedMsg');
        msg.classList.remove('d-none');
        msg.innerHTML = 'Staff: shopping pages are student-only for now. Use <a href="/student/budget-game.html">Staff Preview on The Paycheck</a> to review a student\'s balances, bills, and transaction history.';
        return;
    }
    if (!studentData || !studentData.student_id) {
        window.location.replace('/login.html');
        return;
    }

    const cart = createCartController('mall', studentData.student_id);
    await cart.refresh();

    try {
        const data = await apiFetch(`/api/student/budget-game/state?student_id=${encodeURIComponent(studentData.student_id)}`);
        const categories = Object.keys(data.store || {}).filter(c => c !== 'groceries' && data.store[c].length);
        const container = document.getElementById('storeSections');
        const nav = document.getElementById('mallNav');

        if (categories.length === 0) {
            container.innerHTML = '<div class="text-muted text-center py-5">The Mall is empty right now -- check back soon.</div>';
            return;
        }

        nav.classList.remove('d-none');
        nav.innerHTML = categories.map(cat => {
            const meta = CATEGORY_META[cat] || { label: cat[0].toUpperCase() + cat.slice(1), icon: 'fa-store' };
            return `<a href="#mall-${cat}"><i class="fas ${meta.icon} me-1"></i>${meta.label}</a>`;
        }).join('');

        container.innerHTML = categories.map(cat => {
            const meta = CATEGORY_META[cat] || { label: cat[0].toUpperCase() + cat.slice(1), icon: 'fa-store' };
            return `
                <div id="mall-${cat}">
                    <div class="store-section-header"><i class="fas ${meta.icon} me-2"></i>${meta.label}</div>
                    <div class="store-section-body">
                        <div class="row g-3">${data.store[cat].map(item => itemCardHtml(item, cat)).join('')}</div>
                    </div>
                </div>`;
        }).join('');

        container.querySelectorAll('.add-to-cart-btn').forEach(btn => {
            btn.addEventListener('click', () => cart.addItem(btn.dataset.key));
        });
        container.querySelectorAll('.finance-btn').forEach(btn => {
            btn.addEventListener('click', () => showLoanOffer(studentData.student_id, btn.dataset.key));
        });
        document.getElementById('loanSignBtn').addEventListener('click', () => signLoan(studentData.student_id));
    } catch (e) {
        document.getElementById('storeSections').innerHTML = `<div class="text-danger text-center py-5">Failed to load the Mall: ${e.message}</div>`;
    }
}

document.addEventListener('DOMContentLoaded', init);
