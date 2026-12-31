// /server/routes/budgetGame.js
// "The Paycheck" -- a real-money budgeting game, live for every level (WD1
// included as of 2026-10-01, not just WD2/AS). Every real,
// finalized payroll run (server/routes/payroll.js) becomes a paycheck event
// here: the first time a student opens the game after a new payroll run
// posts, that real net_pay deposits into their in-game checking balance,
// savings earns a small guaranteed interest bump, and anything invested
// takes a real (simulated) market swing -- up or down. Everything else
// (bills, the store, moving money between buckets) is purely in-game, but
// the money arriving in the first place is always their own real pay.
const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { withConnection } = require('../db');
const { requireSelfOrStaff, requireStaff, isStaffSession } = require('../helpers');
const bcrypt = require('bcrypt');
const { WORK_SCENARIOS } = require('../lib/workScenarios');
const { QUARTER_BOUNDARIES } = require('../tardyLogic');
const workWeek = require('../lib/workWeek');

const STORE_IMAGE_ROOT = path.join(__dirname, '..', '..', 'images', 'budget-game-store');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

const STATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_state (
    student_id VARCHAR(50) PRIMARY KEY,
    checking_balance DECIMAL(10,2) NOT NULL DEFAULT 0,
    savings_balance DECIMAL(10,2) NOT NULL DEFAULT 0,
    invested_balance DECIMAL(10,2) NOT NULL DEFAULT 0,
    last_synced_paystub_id INT DEFAULT NULL,
    bills_paid_through_paystub_id INT DEFAULT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const TXN_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    type VARCHAR(30) NOT NULL,
    description VARCHAR(200) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    balance_after DECIMAL(10,2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_student (student_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const STORE_ITEMS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_store_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    item_key VARCHAR(60) NOT NULL UNIQUE,
    category VARCHAR(30) NOT NULL,
    label VARCHAR(100) NOT NULL,
    price DECIMAL(12,2) NOT NULL,
    image_url VARCHAR(255) DEFAULT NULL,
    sort_order INT DEFAULT 0,
    active TINYINT(1) DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// Starting catalog (real Carson City prices since 12/31/2026; the live prices are the table's), rows in a
// real table instead of hardcoded, so a teacher can add real student-submitted
// photos (or whole new items) from admin/tools/budget-game-store.html without
// a code deploy. Only seeded once, on an empty table, so it never stomps on
// items a teacher has since added, edited, or deactivated.
const SEED_STORE_ITEMS = [
    { item_key: 'milk', category: 'groceries', label: 'Milk', price: 4.29, sort_order: 1 },
    { item_key: 'bread', category: 'groceries', label: 'Bread', price: 3.79, sort_order: 2 },
    { item_key: 'fruit', category: 'groceries', label: 'Fresh Fruit', price: 6.49, sort_order: 3 },
    { item_key: 'frozen_meal', category: 'groceries', label: 'Frozen Meal', price: 5.49, sort_order: 4 },
    { item_key: 'snacks', category: 'groceries', label: 'Snacks', price: 4.99, sort_order: 5 },
    { item_key: 'tshirt', category: 'clothes', label: 'T-Shirt', price: 18.00, sort_order: 1 },
    { item_key: 'jeans', category: 'clothes', label: 'Jeans', price: 55.00, sort_order: 2 },
    { item_key: 'shoes', category: 'clothes', label: 'Shoes', price: 85.00, sort_order: 3 },
    { item_key: 'jacket', category: 'clothes', label: 'Jacket', price: 120.00, sort_order: 4 }
];

const CARDS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_cards (
    student_id VARCHAR(50) PRIMARY KEY,
    card_number VARCHAR(19) NOT NULL,
    card_name VARCHAR(100) NOT NULL,
    expiry VARCHAR(5) NOT NULL,
    cvv VARCHAR(3) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const CART_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_cart_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    item_key VARCHAR(60) NOT NULL,
    quantity INT NOT NULL DEFAULT 1,
    added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY unique_cart_item (student_id, item_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// One row per vehicle a student has actually bought (category 'vehicles' in
// budget_game_store_items) -- not just a flag, so a student who buys more
// than one still only owes one Auto Insurance bill (computeBillsForStudent
// below only checks whether any row exists), but the purchase history
// itself survives if that ever needs to change.
const VEHICLES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_vehicles (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    item_key VARCHAR(60) NOT NULL,
    label VARCHAR(100) NOT NULL,
    purchased_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_student (student_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// Same one-row-per-purchase shape as vehicles above. Owning any property
// here means computeBillsForStudent stops charging Rent (you don't rent a
// place you bought) and starts charging the much smaller Property Tax &
// HOA bill instead -- the real trade a home purchase actually makes.
const PROPERTIES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_properties (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    item_key VARCHAR(60) NOT NULL,
    label VARCHAR(100) NOT NULL,
    purchased_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_student (student_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// Renting out a home you own, and roommates (a student's request, teacher OK
// 2026-10-29). A property's status: 'live' (the student lives there -- at most
// one), 'rented' (a tenant pays the owner every payday) or 'empty'. A roommate
// lives wherever the student does: place is 'apartment' (renting) or the id
// of the property they live in; active = 0 until the next payday, so a
// roommate never splits a bill that was already due without them.
const ROOMMATES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_roommates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    place VARCHAR(20) NOT NULL,
    name VARCHAR(60) NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_student (student_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
let propertyColumnsReady = false;

// Paying late (see BILL_RULES): where each bill stands. missed = paydays in a row it went
// unpaid; past_due = what carried over, late fees included; status ok | off (phone or
// utilities shut off) | canceled (auto insurance) | family (rent: staying with family after
// an eviction); paid_through = the pay period (paystub id) it was last paid for.
const BILL_STATUS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_bill_status (
    student_id VARCHAR(50) NOT NULL,
    bill_key VARCHAR(40) NOT NULL,
    kind VARCHAR(12) NOT NULL DEFAULT '',
    label VARCHAR(160) NOT NULL DEFAULT '',
    missed INT NOT NULL DEFAULT 0,
    past_due DECIMAL(10,2) NOT NULL DEFAULT 0,
    status VARCHAR(10) NOT NULL DEFAULT 'ok',
    paid_through INT DEFAULT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (student_id, bill_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// A car loan or a mortgage from the Mall. asset_id is the budget_game_vehicles or
// budget_game_properties row; starts_after is the pay period it was signed in (the first
// payment is due the next one).
const LOANS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_loans (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    kind VARCHAR(10) NOT NULL,
    item_key VARCHAR(60) NOT NULL,
    label VARCHAR(100) NOT NULL,
    asset_id INT NOT NULL,
    price DECIMAL(10,2) NOT NULL,
    down_payment DECIMAL(10,2) NOT NULL,
    principal DECIMAL(10,2) NOT NULL,
    apr DECIMAL(5,2) NOT NULL,
    n_payments INT NOT NULL,
    payment DECIMAL(10,2) NOT NULL,
    payments_made INT NOT NULL DEFAULT 0,
    starts_after INT DEFAULT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_student (student_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// Debts sent to a collection agency: what's left after an eviction, a repossession or a
// foreclosure, or a bill that ended unpaid.
const COLLECTIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_collections (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    kind VARCHAR(12) NOT NULL,
    label VARCHAR(200) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    paid_at TIMESTAMP NULL DEFAULT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_student (student_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
let stateColumnsReady = false;

// Added after groceries/clothes were already seeded -- the empty-table
// seed below only fires once, ever, so these go in through their own
// idempotent check instead (same INSERT ... WHERE NOT EXISTS pattern
// everywhere else in this codebase self-migrates new rows).
const VEHICLE_ITEMS = [
    { item_key: 'used_sedan', category: 'vehicles', label: 'Used Sedan', price: 16000.00, sort_order: 1 },
    { item_key: 'motorcycle', category: 'vehicles', label: 'Motorcycle', price: 7500.00, sort_order: 2 },
    { item_key: 'pickup_truck', category: 'vehicles', label: 'Pickup Truck', price: 32000.00, sort_order: 3 }
];

// Cheapest to priciest, same real-world ordering a renter-turned-buyer
// would actually shop in.
const PROPERTY_ITEMS = [
    { item_key: 'trailer', category: 'housing', label: 'Trailer', price: 135000.00, sort_order: 1 },
    { item_key: 'condo', category: 'housing', label: 'Condo', price: 300000.00, sort_order: 2 },
    { item_key: 'townhome', category: 'housing', label: 'Townhome', price: 400000.00, sort_order: 3 },
    { item_key: 'single_family_home', category: 'housing', label: 'Single-Family Home', price: 525000.00, sort_order: 4 }
];

async function ensureTables(connection) {
    await connection.execute(STATE_TABLE_SQL);
    await connection.execute(TXN_TABLE_SQL);
    await connection.execute(STORE_ITEMS_TABLE_SQL);
    await connection.execute(CARDS_TABLE_SQL);
    await connection.execute(CART_TABLE_SQL);
    await connection.execute(VEHICLES_TABLE_SQL);
    await connection.execute(PROPERTIES_TABLE_SQL);
    await connection.execute(ROOMMATES_TABLE_SQL);
    await connection.execute(COMMUTES_TABLE_SQL);
    await connection.execute(GAS_PRICES_TABLE_SQL);
    await connection.execute(BILL_STATUS_TABLE_SQL);
    await connection.execute(LOANS_TABLE_SQL);
    await connection.execute(COLLECTIONS_TABLE_SQL);
    if (!stateColumnsReady) {
        await connection.execute(`ALTER TABLE budget_game_state ADD COLUMN IF NOT EXISTS credit_score INT NOT NULL DEFAULT ${CREDIT_START},
            ADD COLUMN IF NOT EXISTS assessed_through INT NULL`);
        // Late notices explain the math, so they run longer than 200 characters
        const [[col]] = await connection.execute(
            `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'budget_game_transactions' AND COLUMN_NAME = 'description'`);
        if (col && Number(col.len) < 400) await connection.execute('ALTER TABLE budget_game_transactions MODIFY description VARCHAR(400) NOT NULL');
        stateColumnsReady = true;
    }
    if (!propertyColumnsReady) {
        await connection.execute(`ALTER TABLE budget_game_properties ADD COLUMN IF NOT EXISTS status VARCHAR(10) NOT NULL DEFAULT 'live',
            ADD COLUMN IF NOT EXISTS tenant_name VARCHAR(60) NULL`);
        // Real prices (12/31/2026): what each car and home cost, and each loan's paydays a year
        await connection.execute('ALTER TABLE budget_game_properties ADD COLUMN IF NOT EXISTS price_paid DECIMAL(12,2) NULL');
        await connection.execute('ALTER TABLE budget_game_vehicles ADD COLUMN IF NOT EXISTS price_paid DECIMAL(12,2) NULL');
        await connection.execute('ALTER TABLE budget_game_loans ADD COLUMN IF NOT EXISTS pays_per_year TINYINT NOT NULL DEFAULT 12');
        propertyColumnsReady = true;
    }
    const [[{ cnt }]] = await connection.execute('SELECT COUNT(*) AS cnt FROM budget_game_store_items');
    if (cnt === 0) {
        for (const item of SEED_STORE_ITEMS) {
            await connection.execute(
                `INSERT INTO budget_game_store_items (item_key, category, label, price, sort_order) VALUES (?, ?, ?, ?, ?)`,
                [item.item_key, item.category, item.label, item.price, item.sort_order]
            );
        }
    }
    for (const item of [...VEHICLE_ITEMS, ...PROPERTY_ITEMS]) {
        await connection.execute(
            `INSERT INTO budget_game_store_items (item_key, category, label, price, sort_order)
             SELECT ?, ?, ?, ?, ? FROM (SELECT 1) AS dummy
             WHERE NOT EXISTS (SELECT 1 FROM budget_game_store_items WHERE item_key = ?)`,
            [item.item_key, item.category, item.label, item.price, item.sort_order, item.item_key]
        );
    }
}

// "groceries" is its own page/checkout (the Grocery Store); every other
// category (clothes, household, other, ...) lives together on one Mall
// page with a shared cart -- new categories added later via Store Manager
// automatically land in the Mall without needing code changes here.
function storeForCategory(category) {
    return category === 'groceries' ? 'groceries' : 'mall';
}

function randomDigits(n) {
    let s = '';
    for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 10);
    return s;
}

// Issued once per student, first time they touch the card/cart/checkout --
// a realistic-LOOKING 16-digit number (clearly fake test-range BIN, not a
// real network's actual range) and a few-years-out expiry, so "My Card"
// has something to actually show without ever being a usable real card
// number by construction.
async function ensureCard(connection, studentId) {
    const [[existing]] = await connection.execute('SELECT * FROM budget_game_cards WHERE student_id = ?', [studentId]);
    if (existing) return existing;

    const [[student]] = await connection.execute('SELECT first_name, last_name FROM students WHERE student_id = ?', [studentId]);
    const cardName = student ? `${student.first_name} ${student.last_name}`.toUpperCase() : 'CHS STUDENT';
    const cardNumber = `4900 ${randomDigits(4)} ${randomDigits(4)} ${randomDigits(4)}`;
    const now = new Date();
    const expiryYear = String((now.getFullYear() + 3) % 100).padStart(2, '0');
    const expiryMonth = String(Math.floor(Math.random() * 12) + 1).padStart(2, '0');
    const expiry = `${expiryMonth}/${expiryYear}`;
    const cvv = randomDigits(3);

    await connection.execute(
        `INSERT INTO budget_game_cards (student_id, card_number, card_name, expiry, cvv) VALUES (?, ?, ?, ?, ?)`,
        [studentId, cardNumber, cardName, expiry, cvv]
    );
    return { student_id: studentId, card_number: cardNumber, card_name: cardName, expiry, cvv };
}

async function getStoreCatalog(connection) {
    const [rows] = await connection.execute(
        `SELECT item_key, category, label, price, image_url FROM budget_game_store_items WHERE active = 1 ORDER BY category, sort_order, label`
    );
    const catalog = {};
    rows.forEach(r => {
        if (!catalog[r.category]) catalog[r.category] = [];
        catalog[r.category].push({ key: r.item_key, label: r.label, price: Number(r.price), image: r.image_url });
    });
    return catalog;
}

async function getActiveItemByKey(connection, itemKey) {
    const [[row]] = await connection.execute(
        `SELECT item_key, category, label, price, image_url FROM budget_game_store_items WHERE item_key = ? AND active = 1`,
        [itemKey]
    );
    return row ? { key: row.item_key, category: row.category, label: row.label, price: Number(row.price), image: row.image_url } : null;
}

function slugify(text) {
    return String(text).toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'item';
}

const BLOCKED_IMG_EXTENSIONS = new Set(['php', 'php3', 'php4', 'php5', 'phtml', 'phar', 'cgi', 'pl', 'py', 'rb', 'sh', 'exe', 'jsp', 'asp', 'aspx', 'svg', 'html', 'htm']);
const ALLOWED_IMG_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

function saveStoreImage(category, itemKey, file) {
    const ext = (file.originalname.split('.').pop() || '').toLowerCase();
    if (BLOCKED_IMG_EXTENSIONS.has(ext) || !ALLOWED_IMG_EXTENSIONS.has(ext)) return null;
    const safeCategory = slugify(category);
    const dir = path.join(STORE_IMAGE_ROOT, safeCategory);
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${itemKey}-${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(dir, filename), file.buffer, { mode: 0o644 });
    return `/images/budget-game-store/${safeCategory}/${filename}`;
}

// Rent follows the real "30% rule" (here 1/3, so it tracks a quick mental-math
// ratio) of this student's OWN average real paycheck -- their rent should
// scale with their own actual income, same as every other number in this
// game is theirs, not a shared flat rate. Utilities/phone stay small and
// fixed; rent is the one bill meant to feel proportionate to what they
// actually earn. Falls back to the original flat $6 for a student with no
// finalized paycheck yet (nothing to average), so Bills never shows $0 due
// before their first real payday.
async function computeBillsForStudent(connection, studentId) {
    // This pay period's prices: real ones from the first 40-hour paycheck on (see PRICES)
    const [[st0]] = await connection.execute('SELECT last_synced_paystub_id FROM budget_game_state WHERE student_id = ?', [studentId]);
    const isNew = await paystubIsNew(connection, st0 ? st0.last_synced_paystub_id : null);
    const P = priceSet(isNew);
    // A one-time bonus on a check (the 12/15 Christmas Bonus) isn't income you can count on, so it
    // never raises rent; with real prices, rent averages the 40-hour paychecks only (averagePay).
    const avgPay = await averagePay(connection, studentId, isNew);
    const rentAmount = avgPay ? round2(avgPay / 3) : P.rentFallback;

    // Living in a place you bought (category 'housing') replaces Rent with
    // Property Tax & HOA, not an addition to it -- you don't pay rent on a
    // home you own. That's the actual trade a real home purchase makes: a
    // bigger one-time cost in exchange for a smaller recurring one from then
    // on. Every home you own costs its Property Tax & HOA, lived in or not.
    // Roommates split rent (when renting) and utilities evenly.
    const h = await housingFor(connection, studentId);
    const [[state]] = await connection.execute(
        'SELECT last_synced_paystub_id, bills_paid_through_paystub_id FROM budget_game_state WHERE student_id = ?', [studentId]);
    const period = state ? state.last_synced_paystub_id : null;   // this pay period (its paystub)
    const [statusRows] = await connection.execute('SELECT * FROM budget_game_bill_status WHERE student_id = ?', [studentId]);
    const status = Object.fromEntries(statusRows.map(r => [r.bill_key, r]));
    const ways = h.roommates.filter(m => m.active).length + 1;
    const share = ways > 1 ? ` (your share, split ${ways} ways)` : '';
    const bills = [];
    const add = (key, kind, label, amount, extra = {}) => bills.push({ key, kind, label, amount: round2(amount), ...extra });
    const taxLabel = p => `Property Tax & HOA (${p.label}, ${p === h.home ? 'your home' : p.status === 'rented' ? 'rented out' : 'empty'})`;
    if (h.home) add(`tax_${h.home.id}`, 'tax', taxLabel(h.home), taxFor(P, h.home.item_key), { property_id: h.home.id, asset_label: h.home.label });
    else if (status.rent && status.rent.status === 'family') add('rent', 'family', 'Chip in at home (staying with family after the eviction)', rentAmount / 2);
    else add('rent', 'rent', `Rent${share}`, rentAmount / ways);
    h.props.filter(p => p !== h.home).forEach(p => add(`tax_${p.id}`, 'tax', taxLabel(p), taxFor(P, p.item_key), { property_id: p.id, asset_label: p.label }));
    add('utilities', 'utilities', `Utilities${share}`, P.utilities / ways);
    add('phone', 'phone', 'Phone Bill', P.phone);

    // Owning a car isn't free -- only shows up once they've actually bought
    // one from the Mall (category 'vehicles'), same "the bill follows the
    // real choice" logic as housing above.
    const [[vehicleRow]] = await connection.execute(
        'SELECT id FROM budget_game_vehicles WHERE student_id = ? LIMIT 1', [studentId]
    );
    if (vehicleRow) add('auto_insurance', 'insurance', 'Auto Insurance', P.insurance);

    // Loans: the first payment is due the pay period after the one it was signed in
    const [loans] = await connection.execute(
        "SELECT * FROM budget_game_loans WHERE student_id = ? AND status = 'active' ORDER BY id", [studentId]);
    for (const l of loans) {
        const billed = period !== null && (l.starts_after === null || period > l.starts_after);
        const behind = status[`loan_${l.id}`] ? status[`loan_${l.id}`].missed : 0;
        add(`loan_${l.id}`, l.kind === 'car' ? 'car_loan' : 'mortgage',
            `${l.kind === 'car' ? 'Car Loan' : 'Mortgage'}: ${l.label} (payment ${Math.min(l.n_payments, l.payments_made + behind + 1)} of ${l.n_payments})`,
            billed ? Number(l.payment) : 0,
            { loan_id: l.id, first_payment_next: !billed, asset_label: l.label, [l.kind === 'car' ? 'vehicle_id' : 'property_id']: l.asset_id });
    }

    // What's owed on each: this period's charge, anything past due, and whether it's shut off
    for (const b of bills) {
        const s = status[b.key];
        b.row_status = s ? s.status : 'ok';
        b.state = s && (s.status === 'off' || s.status === 'canceled') ? s.status : 'ok';
        if (b.state !== 'ok') b.amount = 0;   // no new charges while it's shut off or canceled
        b.past_due = s ? Number(s.past_due) : 0;
        b.missed = s ? s.missed : 0;
        b.paid = period !== null && (state.bills_paid_through_paystub_id === period || (!!s && s.paid_through === period));
        b.due_now = round2((b.paid ? 0 : b.amount) + b.past_due);
        b.fix_fee = b.state === 'off' ? P.reconnect : b.state === 'canceled' ? P.reinstate : 0;
        b.paid_through = s ? s.paid_through : null;
    }
    // A bill that ended (the car's gone, you moved out) with money still owed stays until it's paid;
    // at the next payday it goes to collections.
    for (const s of statusRows) {
        if (Number(s.past_due) > 0 && !bills.some(b => b.key === s.bill_key)) {
            bills.push({ key: s.bill_key, kind: s.kind, label: s.label, amount: 0, row_status: s.status, state: 'ended',
                         past_due: Number(s.past_due), missed: s.missed, paid: true, due_now: Number(s.past_due), fix_fee: 0 });
        }
    }

    return {
        bills, period, rentAmount, housing: h, prices: P, isNew,
        total: round2(bills.reduce((sum, b) => sum + b.amount, 0)),
        // "Pay All" covers everything except shut-off services (each has its own Turn Back On button)
        due_total: round2(bills.filter(b => b.state === 'ok' || b.state === 'ended').reduce((sum, b) => sum + b.due_now, 0))
    };
}

// ---- Renting out homes and roommates ---------------------------------------
// A tenant's rent depends on the home (a house rents for more than a
// trailer); a roommate in a home you own pays a flat room rent. Home types
// added later in the Store Manager rent for PRICES tenantDefault and have one
// spare room.
const ROOMS = { apartment: 2, trailer: 1, condo: 1, townhome: 2, single_family_home: 3 };

// ---- Prices: play money until the 40-hour week, real Carson City prices after ----------
// The teacher approved the real price list 12/31/2026 (with the 40-hour week, a Web Developer takes
// home about $2,300 a paycheck instead of about $75). A pay period that starts on or after
// NEW_PAY_FROM (the 1/1-1/15/2027 paycheck on) uses `new`: its bills, late fees, shut-off costs, life
// events and rent from tenants and roommates. Anything from an older pay period (the 12/16-12/31
// check included) settles at the old prices. Loans signed before keep their terms (pays_per_year),
// and cars and homes bought before keep what they cost (price_paid). Store prices are in the table.
// Bills are per paycheck: half of a monthly bill, since paychecks come twice a month.
const NEW_PAY_FROM = workWeek.NEW_PAY_FROM;
const PRICES = {
    old: { utilities: 2, phone: 2, insurance: 5, tax: {}, taxDefault: 8, rentFallback: 6,
           lateMin: 1, reconnect: 5, reinstate: 10, court: 10, repo: 10, foreclosure: 20, shutoff: { utilities: 4, phone: 3 },
           tenant: { trailer: 12, condo: 16, townhome: 20, single_family_home: 28 }, tenantDefault: 16, room: 8 },
    new: { utilities: 90, phone: 40, insurance: 95,
           // Property Tax & HOA: a trailer's is mostly lot rent; a condo's and townhome's are HOA dues plus
           // tax; a house is tax and insurance, no HOA
           tax: { trailer: 300, condo: 250, townhome: 225, single_family_home: 175 }, taxDefault: 250,
           rentFallback: 330,   // no paycheck yet: a third of an Intern's take-home
           lateMin: 25, reconnect: 75, reinstate: 251 /* Nevada DMV */, court: 300, repo: 450, foreclosure: 1500,
           shutoff: { utilities: 150, phone: 50 },
           tenant: { trailer: 500, condo: 750, townhome: 950, single_family_home: 1200 }, tenantDefault: 750, room: 400 }
};
const priceSet = isNew => PRICES[isNew ? 'new' : 'old'];
const ymdOf = v => v instanceof Date ? localYmd(v) : String(v || '').slice(0, 10);
const isNewPeriod = periodStart => !!periodStart && ymdOf(periodStart) >= NEW_PAY_FROM;
const taxFor = (P, itemKey) => P.tax[itemKey] ?? P.taxDefault;
// The pay period a paystub is for, or (no paycheck yet) today's date, decides the prices
async function paystubIsNew(connection, paystubId) {
    if (paystubId === null || paystubId === undefined) return localYmd() >= NEW_PAY_FROM;
    const [[r]] = await connection.execute(
        'SELECT pr.period_start FROM student_paystubs sp JOIN payroll_runs pr ON pr.id = sp.payroll_run_id WHERE sp.id = ?', [paystubId]);
    return r ? isNewPeriod(r.period_start) : localYmd() >= NEW_PAY_FROM;
}
// The next paycheck: the pay period after the last one payroll finalized (for "starting next payday")
async function nextPayIsNew(connection) {
    const [[r]] = await connection.execute('SELECT MAX(period_end) AS e FROM payroll_runs WHERE is_finalized = 1');
    if (!r || !r.e) return localYmd() >= NEW_PAY_FROM;
    return localYmd(new Date(new Date(`${ymdOf(r.e)}T12:00:00`).getTime() + 86400000)) >= NEW_PAY_FROM;
}
// A student's average take-home, one-time bonuses (extra_net) left out. With real prices it averages the
// 40-hour paychecks only, so the old small checks don't pull rent or a loan limit down; until there is
// one, every paycheck.
async function averagePay(connection, studentId, isNew) {
    // One-time bonuses, overtime and holiday work (home classwork, server/lib/overtime.js) are left out: rent
    // and loan limits follow the regular paycheck, so studying at home never raises a student's rent.
    const q = `SELECT AVG(sp.net_pay - COALESCE(sp.extra_net, 0) - COALESCE(sp.overtime_net, 0) - COALESCE(sp.holiday_work_net, 0)) AS avg_pay, COUNT(*) AS n
               FROM student_paystubs sp JOIN payroll_runs pr ON sp.payroll_run_id = pr.id
               WHERE sp.student_id = ? AND pr.is_finalized = 1`;
    if (isNew) {
        const [[r]] = await connection.execute(`${q} AND pr.period_start >= ?`, [studentId, NEW_PAY_FROM]);
        if (r && Number(r.n) > 0) return Number(r.avg_pay);
    }
    const [[r]] = await connection.execute(q, [studentId]);
    return r && r.avg_pay !== null ? Number(r.avg_pay) : null;
}
const FIRST_NAMES = ['Jordan', 'Riley', 'Avery', 'Morgan', 'Casey', 'Quinn', 'Drew', 'Jamie', 'Reese', 'Skyler', 'Rowan', 'Emerson', 'Parker', 'Hayden', 'Sage', 'Dakota'];
const LAST_NAMES = ['Rivera', 'Nguyen', 'Brooks', 'Patel', 'Kim', 'Okafor', 'Garcia', 'Sullivan', 'Chen', 'Hughes', 'Ramos', 'Foster'];
const fakeName = (taken = []) => {
    for (let i = 0; i < 20; i++) {
        const n = `${FIRST_NAMES[Math.floor(Math.random() * FIRST_NAMES.length)]} ${LAST_NAMES[Math.floor(Math.random() * LAST_NAMES.length)]}`;
        if (!taken.includes(n)) return n;
    }
    return `${FIRST_NAMES[0]} ${LAST_NAMES[0]}`;
};
const tenantRentFor = (itemKey, P) => P.tenant[itemKey] ?? P.tenantDefault;

// Being a landlord isn't free money: rolled once per rented home per payday.
const LANDLORD_EVENT_CHANCE = 0.2;
const LANDLORD_EVENTS = [
    { key: 'small_repair', message: 'A leaky faucet needed a plumber.', amount: -5.00, real: -150.00, weight: 5 },
    { key: 'big_repair', message: 'The water heater broke, and you paid for a new one.', amount: -12.00, real: -1400.00, weight: 3 },
    { key: 'damage', message: "Your tenant damaged the carpet. Their deposit covered part of it, and you paid the rest.", amount: -6.00, real: -400.00, weight: 2 },
    { key: 'vacancy', message: 'Your tenant moved out, so it sat empty this pay period (no rent). Cleaning and advertising it cost {cost}, and a new tenant moves in next pay period.', amount: -4.00, real: -300.00, weight: 3 },
    { key: 'late_fee', message: 'Your tenant paid late and owed you a late fee.', amount: 3.00, real: 75.00, weight: 2 }
];
// Roommates help, until they don't: rolled once per roommate per payday.
const ROOMMATE_EVENT_CHANCE = 0.15;
const ROOMMATE_EVENTS = [
    { key: 'short', weight: 3 },
    { key: 'moved_out', weight: 2 },
    { key: 'chipped_in', message: 'chipped in extra for groceries.', amount: 3.00, real: 60.00, weight: 3 },
    { key: 'broke_something', message: 'broke the microwave, and you split a new one.', amount: -4.00, real: -60.00, weight: 2 }
];
const pickWeighted = list => {
    let roll = Math.random() * list.reduce((sum, e) => sum + e.weight, 0);
    for (const e of list) { if (roll < e.weight) return e; roll -= e.weight; }
    return list[list.length - 1];
};

// Where the student lives, what they own, and who lives with them
async function housingFor(connection, studentId) {
    const [props] = await connection.execute(
        'SELECT id, item_key, label, status, tenant_name FROM budget_game_properties WHERE student_id = ? ORDER BY id', [studentId]);
    const home = props.find(p => p.status === 'live') || null;
    const place = home ? String(home.id) : 'apartment';
    const [mates] = await connection.execute(
        'SELECT id, place, name, active FROM budget_game_roommates WHERE student_id = ? ORDER BY id', [studentId]);
    return { props, home, place, rooms: home ? (ROOMS[home.item_key] ?? 1) : ROOMS.apartment, roommates: mates.filter(m => m.place === place) };
}

// One payday's housing: new roommates move in, tenants and roommates pay, and
// sometimes something happens. Returns the new checking balance (allowed to
// go negative, same as life events).
async function housingTurn(connection, studentId, checking, isNew = false) {
    const { housing: h } = await computeBillsForStudent(connection, studentId);
    const P = priceSet(isNew);   // the prices of the paycheck being paid out
    const avg = await averagePay(connection, studentId, isNew);
    const rentAmount = avg ? round2(avg / 3) : P.rentFallback;
    const evAmount = ev => (isNew && ev.real !== undefined ? ev.real : ev.amount);
    for (const m of h.roommates.filter(m => !m.active)) {
        await connection.execute('UPDATE budget_game_roommates SET active = 1 WHERE id = ?', [m.id]);
        m.active = 1;
    }
    for (const p of h.props.filter(p => p.status === 'rented')) {
        const ev = Math.random() < LANDLORD_EVENT_CHANCE ? pickWeighted(LANDLORD_EVENTS) : null;
        if (!ev || ev.key !== 'vacancy') {
            const rent = tenantRentFor(p.item_key, P);
            checking = round2(checking + rent);
            await logTxn(connection, studentId, 'rent_income', `Rent from your tenant ${p.tenant_name || ''} (${p.label})`.replace('  ', ' '), rent, checking);
        } else {
            const tenant = fakeName([p.tenant_name]);
            await connection.execute('UPDATE budget_game_properties SET tenant_name = ? WHERE id = ?', [tenant, p.id]);
        }
        if (ev) {
            const amt = evAmount(ev);
            checking = round2(checking + amt);
            await logTxn(connection, studentId, 'landlord', `Your ${p.label}: ${ev.message.replace('{cost}', `$${Math.abs(amt).toFixed(2)}`)}`, amt, checking);
        }
    }
    const living = h.roommates.filter(m => m.active), ways = living.length + 1;
    for (const m of living) {
        const ev = Math.random() < ROOMMATE_EVENT_CHANCE ? pickWeighted(ROOMMATE_EVENTS) : null;
        if (h.home) {
            const paid = ev && ev.key === 'short' ? round2(P.room / 2) : P.room;
            checking = round2(checking + paid);
            await logTxn(connection, studentId, 'room_rent', paid < P.room ? `${m.name} could only pay half their room rent this pay period` : `Room rent from your roommate ${m.name}`, paid, checking);
        } else if (ev && ev.key === 'short') {
            const covered = round2(rentAmount / ways);
            checking = round2(checking - covered);
            await logTxn(connection, studentId, 'roommate', `${m.name} couldn't pay their share of the rent, so you covered it`, -covered, checking);
        }
        if (ev && ev.key === 'moved_out') {
            await connection.execute('DELETE FROM budget_game_roommates WHERE id = ?', [m.id]);
            await logTxn(connection, studentId, 'housing', `${m.name} moved out. You can find a new roommate on The Paycheck page.`, 0, checking);
        } else if (ev && ev.amount) {
            const amt = evAmount(ev);
            checking = round2(checking + amt);
            await logTxn(connection, studentId, 'roommate', `${m.name} ${ev.message}`, amt, checking);
        }
    }
    return checking;
}

// ---- Paying late: real consequences (students asked; teacher 2026-12-03) ----------------
// One payday is one bill cycle (a "month" in the game). A bill not paid by the next payday:
//   1 missed: it carries over with a late fee (10% of the bill, at least $1)
//   2 missed: another late fee, and a final notice
//   3 missed: phone or utilities shut off, auto insurance canceled, evicted (rent), car
//             repossessed (car loan). In many states a lender can legally take a car after
//             one missed payment, but most wait until a borrower is 60-90 days behind.
//   4 missed: a home is foreclosed on (its mortgage, or its Property Tax & HOA). The real
//             federal rule: a mortgage foreclosure can't even start until 120 days behind.
// A shut-off or canceled bill stops charging but costs something else every payday until it's
// turned back on. A credit score (300-850) follows every payday and decides whether a lender
// says yes to a loan, and at what rate.
// Late fee 10% (at least PRICES lateMin); the reconnect fee (phone or power back on), the DMV's auto
// insurance reinstatement fee, eviction court costs, repossession towing and storage, and the
// foreclosure fee are in PRICES too.
const LATE_FEE_RATE = 0.10;
const AUCTION_SHARE = { car: 0.50, home: 0.60 };   // what a repossessed car or foreclosed home sells for
const BILL_RULES = {
    rent:      { late: true, act: 3, action: 'evict' },
    family:    { late: false },   // family doesn't charge late fees or evict; it just carries over
    tax:       { late: true, act: 4, action: 'foreclose' },
    utilities: { late: true, act: 3, action: 'shutoff' },
    phone:     { late: true, act: 3, action: 'shutoff' },
    insurance: { late: true, act: 3, action: 'cancel' },
    car_loan:  { late: true, act: 3, action: 'repo' },
    mortgage:  { late: true, act: 4, action: 'foreclose' }
};
const WHAT_HAPPENS = {
    shutoff: b => b.kind === 'phone' ? 'your phone gets shut off' : 'your power and water get shut off',
    cancel: () => "your insurance is canceled and you can't drive",
    evict: () => "you'll be evicted",
    repo: b => `the lender repossesses your ${b.asset_label || 'car'}`,
    foreclose: b => `${b.kind === 'mortgage' ? 'the bank' : 'the county'} forecloses and takes your ${b.asset_label || 'home'}`
};
// Every payday a service is shut off, living without it costs something (PRICES shutoff)
const SHUTOFF_COSTS = {
    utilities: { message: 'Your power is shut off: your food spoiled, and you ate out instead.' },
    phone:     { message: 'Your phone is shut off, so you bought a prepaid phone card to get by.' }
};
const CREDIT_START = 650;
const CREDIT = { on_time: 10, missed: -15, shutoff: -20, evict: -50, repo: -70, foreclose: -100, collection_paid: 10, loan_paid: 20 };
const creditBand = s => s >= 800 ? 'Exceptional' : s >= 740 ? 'Very Good' : s >= 670 ? 'Good' : s >= 580 ? 'Fair' : 'Poor';
// Loans by credit score (about what U.S. lenders charged in 2026): APR and down payment.
// Under 580, or anything in collections: denied.
const LOAN_TIERS = [
    { min: 740, car: 7, home: 6, down: 0.10 },
    { min: 670, car: 10, home: 6.75, down: 0.10 },
    { min: 580, car: 15, home: 7.75, down: 0.20 }
];
// Paydays: 5 years for a car, 30 for a home, paid twice a month (since 12/31/2026; loans signed before
// were 24 and 60 paydays at a month's interest each payday, and keep it: budget_game_loans.pays_per_year)
const LOAN_PAYMENTS = { car: 120, home: 720 };
const PAYS_PER_YEAR = 24;      // interest each payday: half a month's
const LOAN_MAX_SHARE = 0.40;   // all loan payments together: at most 40% of an average paycheck (40-hour ones)

const lateFee = (amount, P) => round2(Math.max(P.lateMin, amount * LATE_FEE_RATE));
const paydayRate = (apr, perYear) => Number(apr) / 100 / (Number(perYear) || 12);
function loanPayment(principal, apr, n, perYear = PAYS_PER_YEAR) {
    const r = paydayRate(apr, perYear);
    return r === 0 ? principal / n : principal * r / (1 - Math.pow(1 + r, -n));
}
// What it takes to pay off the k payments still to come, today (their interest is saved)
function payoffOf(payment, apr, k, perYear = 12) {
    if (k <= 0) return 0;
    const r = paydayRate(apr, perYear);
    return round2(r === 0 ? payment * k : payment * (1 - Math.pow(1 + r, -k)) / r);
}
// Payments a loan still has coming after what's past due and this period's (if unpaid)
const futurePayments = (l, b) => l.n_payments - l.payments_made - (b ? b.missed + (b.amount > 0 && !b.paid ? 1 : 0) : 0);

async function adjustCredit(connection, studentId, delta) {
    if (!delta) return;
    await connection.execute('UPDATE budget_game_state SET credit_score = LEAST(850, GREATEST(300, credit_score + ?)) WHERE student_id = ?', [delta, studentId]);
}
async function saveBillRow(connection, studentId, b, f) {
    await connection.execute(
        `INSERT INTO budget_game_bill_status (student_id, bill_key, kind, label, missed, past_due, status, paid_through)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE kind = VALUES(kind), label = VALUES(label), missed = VALUES(missed),
           past_due = VALUES(past_due), status = VALUES(status), paid_through = VALUES(paid_through)`,
        [studentId, b.key, b.kind, String(b.label).slice(0, 160), f.missed, round2(f.past_due), f.status, f.paid_through ?? null]);
}
const dropBillRow = (connection, studentId, key) =>
    connection.execute('DELETE FROM budget_game_bill_status WHERE student_id = ? AND bill_key = ?', [studentId, key]);
async function toCollections(connection, studentId, kind, label, amount) {
    if (!(amount > 0)) return;
    await connection.execute('INSERT INTO budget_game_collections (student_id, kind, label, amount) VALUES (?, ?, ?, ?)',
        [studentId, kind, label.slice(0, 200), round2(amount)]);
}
const notice = (connection, studentId, text, checking) => logTxn(connection, studentId, 'notice', text, 0, checking);

// Repossession or foreclosure: the lender (or the county, for unpaid property tax) takes it and
// sells it at auction. The sale pays what's owed; anything left over goes back to the owner, and
// anything still owed goes to collections.
async function takeBack(connection, studentId, { kind, assetId, itemKey, label, loan, owed, who, fee }, checking) {
    let price = loan ? Number(loan.price) : 0;
    if (!loan) {
        // What it cost (a home bought at the old prices sells for what it cost then), else today's price
        const [[own]] = await connection.execute(
            `SELECT price_paid FROM ${kind === 'car' ? 'budget_game_vehicles' : 'budget_game_properties'} WHERE id = ?`, [assetId]);
        const [[row]] = await connection.execute('SELECT price FROM budget_game_store_items WHERE item_key = ?', [itemKey]);
        price = own && own.price_paid !== null ? Number(own.price_paid) : row ? Number(row.price) : 0;
    }
    const sold = round2(price * AUCTION_SHARE[kind]);
    let wasHome = false;
    if (kind === 'car') {
        await connection.execute('DELETE FROM budget_game_vehicles WHERE id = ? AND student_id = ?', [assetId, studentId]);
    } else {
        const [[p]] = await connection.execute('SELECT status FROM budget_game_properties WHERE id = ?', [assetId]);
        wasHome = !!p && p.status === 'live';
        await connection.execute('DELETE FROM budget_game_properties WHERE id = ? AND student_id = ?', [assetId, studentId]);
        await connection.execute('DELETE FROM budget_game_roommates WHERE student_id = ? AND place = ?', [studentId, String(assetId)]);
        await dropBillRow(connection, studentId, `tax_${assetId}`);
    }
    if (loan) {
        await connection.execute('UPDATE budget_game_loans SET status = ? WHERE id = ?', [kind === 'car' ? 'repossessed' : 'foreclosed', loan.id]);
        await dropBillRow(connection, studentId, `loan_${loan.id}`);
    }
    // A mortgage or tax bill on the same home that's already paid off doesn't stay behind
    if (kind === 'home') {
        const [[other]] = await connection.execute(
            "SELECT id FROM budget_game_loans WHERE student_id = ? AND kind = 'home' AND asset_id = ? AND status = 'active'", [studentId, assetId]);
        if (other) {
            await connection.execute("UPDATE budget_game_loans SET status = 'foreclosed' WHERE id = ?", [other.id]);
            await dropBillRow(connection, studentId, `loan_${other.id}`);
        }
    }
    const left = round2(sold - owed);
    let text = kind === 'car'
        ? `REPOSSESSED: 3 paydays behind, so the lender took your ${label}.`
        : `FORECLOSED: ${who} took your ${label}.${wasHome ? " You're back to renting an apartment." : ''}`;
    text += ` It sold at auction for $${sold.toFixed(2)}, and you owed $${owed.toFixed(2)} (with late fees and a $${Number(fee || 0).toFixed(2)} ${kind === 'car' ? 'towing' : 'foreclosure'} fee).`;
    if (left > 0) {
        checking = round2(checking + left);
        text += ` You get the $${left.toFixed(2)} left over.`;
        await logTxn(connection, studentId, 'auction', `Left over after the auction of your ${label}`, left, checking);
    } else if (left < 0) {
        await toCollections(connection, studentId, kind === 'car' ? 'repo' : 'foreclosure', `${label}: still owed after the ${kind === 'car' ? 'repossession' : 'foreclosure'} auction`, -left);
        text += ` You still owe $${(-left).toFixed(2)}, and it went to collections.`;
    }
    await notice(connection, studentId, text, checking);
    await adjustCredit(connection, studentId, kind === 'car' ? CREDIT.repo : CREDIT.foreclose);
    return checking;
}

// At payday: the pay period that just ended. Each bill not paid in it is late (see BILL_RULES).
// Runs once per period (assessed_through), and only for the period the student could see and pay.
async function assessMissedBills(connection, studentId, period, checking) {
    const [claim] = await connection.execute(
        'UPDATE budget_game_state SET assessed_through = ? WHERE student_id = ? AND (assessed_through IS NULL OR assessed_through < ?)',
        [period, studentId, period]);
    if (!claim.affectedRows) return checking;
    const book = await computeBillsForStudent(connection, studentId);
    if (book.period !== period) return checking;
    const P = book.prices;   // the prices of the pay period that just ended
    let credit = 0, billed = 0, missedAny = false;
    const gone = new Set();   // homes and cars already taken this payday
    for (const b of book.bills) {
        if ((b.property_id && gone.has(`p${b.property_id}`)) || (b.vehicle_id && gone.has(`v${b.vehicle_id}`))) continue;
        if (b.state === 'ended') {
            await toCollections(connection, studentId, 'bill', `${b.label}: never paid after the bill ended`, b.past_due);
            await dropBillRow(connection, studentId, b.key);
            await notice(connection, studentId, `COLLECTIONS: the $${b.past_due.toFixed(2)} still owed on ${b.label} went to a collection agency.`, checking);
            credit += CREDIT.missed;
            continue;
        }
        if (b.state !== 'ok' || b.amount <= 0) continue;   // shut off or canceled (no new charges), or not due yet
        if (b.kind !== 'family') billed++;
        if (b.paid) continue;

        const rule = BILL_RULES[b.kind] || { late: true };
        const fee = rule.late ? lateFee(b.amount, P) : 0;
        const missed = b.missed + 1;
        const pastDue = round2(b.past_due + b.amount + fee);
        if (b.kind === 'family') {
            await saveBillRow(connection, studentId, b, { missed, past_due: pastDue, status: 'family', paid_through: b.paid_through });
            await notice(connection, studentId, `You didn't chip in at home this payday. Your family is keeping track: you owe them $${pastDue.toFixed(2)}.`, checking);
            continue;
        }
        missedAny = true;
        credit += CREDIT.missed;

        if (!rule.act || missed < rule.act) {
            await saveBillRow(connection, studentId, b, { missed, past_due: pastDue, status: 'ok', paid_through: b.paid_through });
            await notice(connection, studentId, rule.act && missed === rule.act - 1
                ? `FINAL NOTICE: ${b.label} is ${missed} paydays behind ($${pastDue.toFixed(2)} with late fees). Miss one more payday and ${WHAT_HAPPENS[rule.action](b)}.`
                : `LATE${missed > 1 ? ` (${missed} paydays behind)` : ''}: you missed ${b.label}, so it carries over with a $${fee.toFixed(2)} late fee. You owe $${pastDue.toFixed(2)} on it now.`, checking);
            continue;
        }

        if (rule.action === 'shutoff' || rule.action === 'cancel') {
            await saveBillRow(connection, studentId, b, { missed, past_due: pastDue, status: rule.action === 'cancel' ? 'canceled' : 'off', paid_through: b.paid_through });
            credit += CREDIT.shutoff;
            await notice(connection, studentId,
                b.kind === 'phone'
                    ? `SHUT OFF: your phone is off (${missed} paydays behind). Until it's back, a prepaid phone card costs $${P.shutoff.phone.toFixed(2)} every payday, and you can't call anyone for a ride to work. To turn it back on, pay the $${pastDue.toFixed(2)} you owe plus a $${P.reconnect.toFixed(2)} reconnect fee.`
                : b.kind === 'utilities'
                    ? `SHUT OFF: your power and water are off (${missed} paydays behind). Until they're back, living without them costs $${P.shutoff.utilities.toFixed(2)} every payday. To turn them back on, pay the $${pastDue.toFixed(2)} you owe plus a $${P.reconnect.toFixed(2)} reconnect fee.`
                    : `CANCELED: your auto insurance was canceled (${missed} paydays behind). Driving without insurance is against the law, so you can't drive to work until it's back. To get it back, pay the $${pastDue.toFixed(2)} you owe plus a $${P.reinstate.toFixed(2)} DMV reinstatement fee.`,
                checking);
        } else if (rule.action === 'evict') {
            const owed = round2(pastDue + P.court);
            await toCollections(connection, studentId, 'eviction', `Eviction: unpaid rent, late fees and $${P.court.toFixed(2)} court costs`, owed);
            await saveBillRow(connection, studentId, b, { missed: 0, past_due: 0, status: 'family', paid_through: null });
            const [left] = await connection.execute("DELETE FROM budget_game_roommates WHERE student_id = ? AND place = 'apartment'", [studentId]);
            credit += CREDIT.evict;
            await notice(connection, studentId,
                `EVICTED: ${missed} paydays without rent, so the court ordered you out${left.affectedRows ? ', and your roommates moved out too' : ''}. You're staying with family now and chip in half of what your rent was. The $${owed.toFixed(2)} you owe your old landlord (with court costs) went to collections. Pay it off to rent an apartment again.`,
                checking);
        } else if (rule.action === 'repo') {
            const [[loan]] = await connection.execute('SELECT * FROM budget_game_loans WHERE id = ?', [b.loan_id]);
            const owed = round2(pastDue + payoffOf(Number(loan.payment), loan.apr, loan.n_payments - loan.payments_made - missed, loan.pays_per_year) + P.repo);
            checking = await takeBack(connection, studentId, { kind: 'car', assetId: loan.asset_id, label: loan.label, loan, owed, fee: P.repo }, checking);
            gone.add(`v${loan.asset_id}`);
        } else if (rule.action === 'foreclose') {
            const pid = b.property_id;
            const taxB = book.bills.find(x => x.key === `tax_${pid}`);
            const mortB = book.bills.find(x => x.kind === 'mortgage' && x.property_id === pid);
            let owed = P.foreclosure + (taxB ? (taxB === b ? pastDue : taxB.due_now) : 0);
            let loan = null;
            if (mortB) {
                [[loan]] = await connection.execute('SELECT * FROM budget_game_loans WHERE id = ?', [mortB.loan_id]);
                owed += mortB === b
                    ? pastDue + payoffOf(Number(loan.payment), loan.apr, loan.n_payments - loan.payments_made - missed, loan.pays_per_year)
                    : mortB.due_now + payoffOf(Number(loan.payment), loan.apr, futurePayments(loan, mortB), loan.pays_per_year);
            }
            const [[prop]] = await connection.execute('SELECT item_key, label FROM budget_game_properties WHERE id = ?', [pid]);
            if (prop) {
                checking = await takeBack(connection, studentId, {
                    kind: 'home', assetId: pid, itemKey: prop.item_key, label: prop.label, loan, owed: round2(owed), fee: P.foreclosure,
                    // With a mortgage, the lender pays the property tax from escrow, so the bank is the one that forecloses
                    who: mortB ? 'The bank' : 'The county (for unpaid property tax and HOA dues)'
                }, checking);
            }
            gone.add(`p${pid}`);
        }
    }
    if (billed && !missedAny) credit += CREDIT.on_time;
    await adjustCredit(connection, studentId, credit);
    return checking;
}

// Paying a bill in full: this period's charge, anything past due and, for a shut-off service,
// the fee to turn it back on. A loan counts every payment this covers. Returns a note when a
// loan is paid off or the student can rent again.
async function settleBill(connection, studentId, b, period) {
    if (b.state === 'ended') { await dropBillRow(connection, studentId, b.key); return null; }
    if (b.loan_id) {
        const covered = (b.amount > 0 && !b.paid ? 1 : 0) + b.missed;
        if (covered) await connection.execute('UPDATE budget_game_loans SET payments_made = LEAST(n_payments, payments_made + ?) WHERE id = ?', [covered, b.loan_id]);
        const [[l]] = await connection.execute('SELECT * FROM budget_game_loans WHERE id = ?', [b.loan_id]);
        if (l && l.payments_made >= l.n_payments) {
            await connection.execute("UPDATE budget_game_loans SET status = 'paid' WHERE id = ?", [l.id]);
            await dropBillRow(connection, studentId, b.key);
            await adjustCredit(connection, studentId, CREDIT.loan_paid);
            return `PAID OFF: your ${l.kind === 'car' ? 'car loan' : 'mortgage'} on the ${l.label} is paid in full. You own it free and clear!`;
        }
    }
    await saveBillRow(connection, studentId, b, { missed: 0, past_due: 0, status: b.row_status === 'family' ? 'family' : 'ok', paid_through: period });
    return b.kind === 'family' ? leaveFamilyIfClear(connection, studentId) : null;
}

// After an eviction: once the eviction debt is paid and the family is paid back, the student
// rents an apartment again (Rent replaces chipping in at home).
async function leaveFamilyIfClear(connection, studentId) {
    const [[row]] = await connection.execute("SELECT past_due FROM budget_game_bill_status WHERE student_id = ? AND bill_key = 'rent' AND status = 'family'", [studentId]);
    if (!row || Number(row.past_due) > 0) return null;
    const [[{ open }]] = await connection.execute(
        "SELECT COUNT(*) AS open FROM budget_game_collections WHERE student_id = ? AND kind = 'eviction' AND paid_at IS NULL", [studentId]);
    if (Number(open)) return null;
    await connection.execute("UPDATE budget_game_bill_status SET status = 'ok' WHERE student_id = ? AND bill_key = 'rent'", [studentId]);
    return "The eviction is paid off and you're square with your family, so you can rent an apartment again. Rent replaces chipping in at home.";
}

// Can this student get a loan for this car or home, and on what terms?
async function loanOffer(connection, studentId, item) {
    const kind = item.category === 'vehicles' ? 'car' : item.category === 'housing' ? 'home' : null;
    if (!kind) return { approved: false, reason: 'Only cars and homes can be bought with a loan.' };
    const [[state]] = await connection.execute('SELECT credit_score FROM budget_game_state WHERE student_id = ?', [studentId]);
    const score = state ? Number(state.credit_score) : CREDIT_START;
    const base = { kind, item: item.label, price: item.price, score, band: creditBand(score) };
    const [[{ open }]] = await connection.execute(
        'SELECT COUNT(*) AS open FROM budget_game_collections WHERE student_id = ? AND paid_at IS NULL', [studentId]);
    if (Number(open)) {
        return { ...base, approved: false, reason: `Denied: you have ${open} unpaid debt${Number(open) === 1 ? '' : 's'} in collections. No lender will approve a loan until ${Number(open) === 1 ? "it's" : "they're"} paid.` };
    }
    const tier = LOAN_TIERS.find(t => score >= t.min);
    if (!tier) return { ...base, approved: false, reason: `Denied: your credit score is ${score} (${creditBand(score)}). Lenders want at least 580. Pay every bill on time to bring it up.` };
    // One-time bonuses don't count as income for a loan, and once there are 40-hour paychecks only they count
    const avgPay = round2((await averagePay(connection, studentId, true)) || 0);
    if (!(avgPay > 0)) return { ...base, approved: false, reason: 'Denied: lenders need proof of income. Once your first paycheck comes in, try again.' };
    const apr = tier[kind], n = LOAN_PAYMENTS[kind];
    const down = round2(item.price * tier.down), principal = round2(item.price - down);
    const payment = round2(loanPayment(principal, apr, n));
    const [[{ owing }]] = await connection.execute(
        "SELECT COALESCE(SUM(payment), 0) AS owing FROM budget_game_loans WHERE student_id = ? AND status = 'active'", [studentId]);
    const maxPay = round2(avgPay * LOAN_MAX_SHARE);
    if (Number(owing) + payment > maxPay) {
        return { ...base, approved: false, reason: `Denied: the payment would be $${payment.toFixed(2)} a payday${Number(owing) > 0 ? `, on top of the $${Number(owing).toFixed(2)} you already pay on loans` : ''}. Lenders keep loan payments under ${LOAN_MAX_SHARE * 100}% of your average paycheck ($${avgPay.toFixed(2)}), so $${maxPay.toFixed(2)}.` };
    }
    return { ...base, approved: true, apr, n, pays_per_year: PAYS_PER_YEAR, down, down_pct: Math.round(tier.down * 100), principal, payment,
             total: round2(down + payment * n), interest: round2(payment * n - principal) };
}

// A car or home from the Mall: a vehicle row, or a property (the first one is where they live)
async function addOwned(connection, studentId, item) {
    if (item.category === 'vehicles') {
        const [r] = await connection.execute('INSERT INTO budget_game_vehicles (student_id, item_key, label, price_paid) VALUES (?, ?, ?, ?)',
            [studentId, item.key, item.label, item.price ?? null]);
        return r.insertId;
    }
    const [[live]] = await connection.execute("SELECT id FROM budget_game_properties WHERE student_id = ? AND status = 'live' LIMIT 1", [studentId]);
    const [r] = await connection.execute('INSERT INTO budget_game_properties (student_id, item_key, label, status, price_paid) VALUES (?, ?, ?, ?, ?)',
        [studentId, item.key, item.label, live ? 'empty' : 'live', item.price ?? null]);
    if (!live) await connection.execute("DELETE FROM budget_game_roommates WHERE student_id = ? AND place = 'apartment'", [studentId]);
    return r.insertId;
}

const SAVINGS_INTEREST_RATE = 0.02;   // guaranteed, applied per new paycheck synced
const INVEST_MIN_RETURN = -0.10;      // simulated market swing, applied per new paycheck synced
const INVEST_MAX_RETURN = 0.15;

// "Game of Life"-style random life events -- rolled once per newly-synced
// real paycheck (same "one real paycheck = one real turn" cadence the
// interest/investment rolls above use), so they stay rare and different
// for each student rather than firing on every page load or hitting
// everyone at once. weight controls how often an event is picked relative
// to the others once LIFE_EVENT_CHANCE has already decided an event fires
// at all -- common inconveniences are weighted heavily, milestones are
// deliberately rare so they still feel special when they land.
const LIFE_EVENT_CHANCE = 0.3; // 30% chance per new paycheck that ANY event fires
// amount: play money (pay periods before 1/1/2027); real: what it costs in Carson City (see PRICES)
const LIFE_EVENTS = [
    // Common minor expenses
    { key: 'dentist', label: 'Dentist Checkup', message: 'Time for your 6-month dentist checkup.', amount: -4.00, real: -150.00, weight: 10 },
    { key: 'flat_tire', label: 'Flat Tire', message: 'You got a flat tire and had to patch it.', amount: -6.00, real: -35.00, weight: 10 },
    { key: 'cracked_screen', label: 'Cracked Phone Screen', message: 'You dropped your phone and cracked the screen.', amount: -8.00, real: -200.00, weight: 8 },
    { key: 'parking_ticket', label: 'Parking Ticket', message: 'Oops -- you got a parking ticket.', amount: -3.00, real: -40.00, weight: 10 },
    { key: 'vet_bill', label: 'Vet Visit', message: 'Your pet needed a check-up at the vet.', amount: -5.00, real: -90.00, weight: 8 },
    { key: 'birthday_gift', label: "Friend's Birthday", message: "You bought a gift for a friend's birthday.", amount: -3.00, real: -30.00, weight: 10 },
    { key: 'oil_change', label: 'Oil Change', message: 'Your car needed an oil change.', amount: -4.00, real: -75.00, weight: 9 },
    { key: 'haircut', label: 'Haircut', message: 'You got a haircut.', amount: -3.00, real: -30.00, weight: 9 },
    { key: 'fast_food', label: 'Ate Out With Friends', message: 'You grabbed food with friends after school.', amount: -4.00, real: -25.00, weight: 10 },
    // Moderate, less frequent setbacks
    { key: 'car_trouble', label: 'Car Trouble', message: 'Your car broke down and needed real repairs.', amount: -15.00, real: -800.00, weight: 5 },
    { key: 'doctor_visit', label: 'Doctor Visit', message: 'You got sick and had to see a doctor.', amount: -10.00, real: -180.00, weight: 6 },
    { key: 'lost_phone', label: 'Lost Your Phone', message: 'You lost your phone and had to replace it.', amount: -14.00, real: -450.00, weight: 4 },
    { key: 'speeding_ticket', label: 'Speeding Ticket', message: 'You got pulled over for speeding.', amount: -12.00, real: -250.00, weight: 4 },
    { key: 'home_repair', label: 'Something Broke at Home', message: 'Something broke at home and needed fixing.', amount: -12.00, real: -300.00, weight: 5 },
    // Windfalls
    { key: 'birthday_cash', label: 'Birthday Cash', message: 'Grandma sent you some birthday cash!', amount: 10.00, real: 50.00, weight: 8 },
    { key: 'found_money', label: 'Found Money', message: 'You found cash in an old jacket pocket!', amount: 5.00, real: 20.00, weight: 7 },
    { key: 'tax_refund', label: 'Tax Refund', message: 'You got a small tax refund.', amount: 8.00, real: 300.00, weight: 5 },
    { key: 'garage_sale', label: 'Garage Sale', message: 'You sold some old stuff at a garage sale.', amount: 7.00, real: 120.00, weight: 6 },
    { key: 'raffle_win', label: 'Won a Raffle', message: 'You won a school raffle prize!', amount: 6.00, real: 50.00, weight: 5 },
    // Rare milestones -- bigger financial swing, more narrative weight
    { key: 'got_married', label: 'Got Married!', message: 'Congratulations -- you got married! The wedding cost more than expected, but you also got some generous gifts.', amount: -10.00, real: -3000.00, weight: 1 },
    { key: 'had_baby', label: 'Had a Baby!', message: "Congratulations -- you're a parent now! Time to budget for diapers and baby gear.", amount: -20.00, real: -1500.00, weight: 1 },
    { key: 'bought_car', label: 'Bought a (Used) Car', message: 'You saved up and bought your first car!', amount: -25.00, real: -2000.00, weight: 1 },
    { key: 'moved_out', label: 'Moved Into Your Own Place', message: 'You moved into your first apartment -- deposit and moving costs added up.', amount: -22.00, real: -2500.00, weight: 1 },
    { key: 'got_raise', label: 'Got a Raise!', message: 'Your hard work paid off -- you got a raise!', amount: 15.00, real: 500.00, weight: 1 }
];
const LIFE_EVENT_TOTAL_WEIGHT = LIFE_EVENTS.reduce((sum, e) => sum + e.weight, 0);

function pickLifeEvent() {
    let roll = Math.random() * LIFE_EVENT_TOTAL_WEIGHT;
    for (const e of LIFE_EVENTS) {
        if (roll < e.weight) return e;
        roll -= e.weight;
    }
    return LIFE_EVENTS[LIFE_EVENTS.length - 1];
}

function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

async function logTxn(connection, studentId, type, description, amount, balanceAfter) {
    await connection.execute(
        `INSERT INTO budget_game_transactions (student_id, type, description, amount, balance_after)
         VALUES (?, ?, ?, ?, ?)`,
        [studentId, type, String(description).slice(0, 400), round2(amount), round2(balanceAfter)]
    );
}

// Pulls in any real, finalized paystubs the student has earned since the
// last time this game synced, depositing each one's net_pay into checking,
// then applies one round of savings interest / investment return per newly
// synced paycheck (so a semester with 3 real payroll runs plays out as 3
// real financial "turns", not one lump sum).
async function syncRealPay(connection, studentId) {
    const [[state]] = await connection.execute(
        'SELECT * FROM budget_game_state WHERE student_id = ?', [studentId]
    );
    let current = state || {
        student_id: studentId, checking_balance: 0, savings_balance: 0,
        invested_balance: 0, last_synced_paystub_id: null, bills_paid_through_paystub_id: null
    };

    const [paystubs] = await connection.execute(
        `SELECT sp.id, sp.net_pay, sp.role_title, sp.extra_lines, pr.period_start, pr.period_end
         FROM student_paystubs sp
         JOIN payroll_runs pr ON sp.payroll_run_id = pr.id
         WHERE sp.student_id = ? AND pr.is_finalized = 1
         ORDER BY pr.period_end ASC, sp.id ASC`,
        [studentId]
    );

    const newOnes = current.last_synced_paystub_id
        ? paystubs.filter(p => p.id > current.last_synced_paystub_id)
        : paystubs;

    if (newOnes.length === 0) {
        if (!state) {
            await connection.execute(
                `INSERT INTO budget_game_state (student_id) VALUES (?)`, [studentId]
            );
        }
        return;
    }

    let checking = Number(current.checking_balance);
    let savings = Number(current.savings_balance);
    let invested = Number(current.invested_balance);
    let lastId = current.last_synced_paystub_id;

    // Services already shut off cost something every payday (only ones off before this payday)
    const [shutOff] = await connection.execute("SELECT kind FROM budget_game_bill_status WHERE student_id = ? AND status = 'off'", [studentId]);
    // The pay period that just ended: any bill left unpaid is now late (see BILL_RULES). Pay
    // periods the student never opened the game in (more than one new paycheck at once) aren't
    // charged, since they never saw those bills.
    if (state && current.last_synced_paystub_id !== null) {
        checking = await assessMissedBills(connection, studentId, current.last_synced_paystub_id, checking);
    }

    for (const stub of newOnes) {
        const stubNew = isNewPeriod(stub.period_start), P = priceSet(stubNew);   // this paycheck's prices
        for (const r of shutOff) {
            const cost = SHUTOFF_COSTS[r.kind];
            if (!cost) continue;
            const amt = P.shutoff[r.kind];
            checking = round2(checking - amt);
            await logTxn(connection, studentId, 'shutoff', cost.message, -amt, checking);
        }
        const pay = Number(stub.net_pay);
        if (pay > 0) {
            checking = round2(checking + pay);
            const periodLabel = stub.period_end ? new Date(stub.period_end).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
            let extras = [];
            try { extras = JSON.parse(stub.extra_lines || '[]').map(l => l.label); } catch { extras = []; }
            const incl = extras.length ? `, incl. ${extras.join(' + ')}` : '';
            await logTxn(connection, studentId, 'paycheck', `Paycheck deposited (${stub.role_title || 'pay period'}${periodLabel ? ', ' + periodLabel : ''}${incl})`, pay, checking);

            // Random "Game of Life" event -- not every period, not every
            // student, never the same one twice in a row for the same
            // reason. Checking is allowed to go negative here (unlike a
            // student-initiated buy/pay-bills, which block if they can't
            // afford it) -- getting caught short by a surprise expense is
            // the actual lesson, same as it would be for real.
            if (Math.random() < LIFE_EVENT_CHANCE) {
                const event = pickLifeEvent();
                const amt = stubNew ? event.real : event.amount;
                checking = round2(checking + amt);
                await logTxn(connection, studentId, 'life_event', `${event.label} -- ${event.message}`, amt, checking);
            }
        }
        // Tenants and roommates pay every pay period, worked or not
        checking = await housingTurn(connection, studentId, checking, stubNew);
        if (savings > 0) {
            const interest = round2(savings * SAVINGS_INTEREST_RATE);
            if (interest > 0) {
                savings = round2(savings + interest);
                await logTxn(connection, studentId, 'interest', 'Savings interest', interest, savings);
            }
        }
        if (invested > 0) {
            const rate = INVEST_MIN_RETURN + Math.random() * (INVEST_MAX_RETURN - INVEST_MIN_RETURN);
            const change = round2(invested * rate);
            invested = round2(invested + change);
            await logTxn(connection, studentId, 'invest_return', `Investment ${change >= 0 ? 'gain' : 'loss'} (${(rate * 100).toFixed(1)}%)`, change, invested);
        }
        lastId = stub.id;
    }

    if (state) {
        await connection.execute(
            `UPDATE budget_game_state SET checking_balance = ?, savings_balance = ?, invested_balance = ?,
             last_synced_paystub_id = ? WHERE student_id = ?`,
            [checking, savings, invested, lastId, studentId]
        );
    } else {
        await connection.execute(
            `INSERT INTO budget_game_state (student_id, checking_balance, savings_balance, invested_balance, last_synced_paystub_id)
             VALUES (?, ?, ?, ?, ?)`,
            [studentId, checking, savings, invested, lastId]
        );
    }
}

// ---- Getting to work (the commute) ------------------------------------------
// Right after clocking in, a Web Design student picks how they got to work
// today (students asked for it; teacher 2026-12-03), once a day:
//   - their own vehicle: gas = the real U.S. weekly average price for regular
//     (FRED series GASREGW, EIA's number, checked a few times a day) times the
//     gallons that vehicle burns on the game's round-trip commute
//   - a bus pass: half a sedan's gas, but fixed for the whole school year
//     (teacher 2026-12-03): priced once from the gas price the week school
//     started (school_config regular_start), the way a transit pass is
//   - a taxi: double the gas for a sedan
//   - a ride from a friend or family member: random -- free, chip in for gas,
//     or the ride falls through and it's a taxi
// It comes out of checking right away, and like a surprise life event it can
// take checking below zero.
const COMMUTES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_commutes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    commute_date DATE NOT NULL,
    mode VARCHAR(10) NOT NULL,
    detail VARCHAR(200) NOT NULL,
    gas_price DECIMAL(5,3) DEFAULT NULL,
    cost DECIMAL(6,2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_student_day (student_id, commute_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
const GAS_PRICES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS budget_game_gas_prices (
    week_of DATE PRIMARY KEY,
    price DECIMAL(5,3) NOT NULL,
    fetched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
const COMMUTE_MILES_OLD = 4;             // round trip, in game miles (before the 40-hour week)
// From the 40-hour week (1/5/2027, real prices): about 8 miles each way across Carson City, charged
// for each workday, so an 85-minute class (2 workdays, server/lib/workWeek.js) is 2 round trips; the
// bus is the real JAC fare, $1 each way.
const COMMUTE_MILES = 16;
const BUS_FARE = 2.00;
const commuteIsReal = () => localYmd() >= workWeek.WORK_WEEK_START;
const SEDAN_MPG = 28;
const MPG_BY_ITEM = { motorcycle: 55, used_sedan: SEDAN_MPG, pickup_truck: 20 };
const GAS_FALLBACK = 3.50;               // only until the first real price comes in
const GAS_SOURCE_URL = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=GASREGW';
const GAS_RECHECK_MS = 6 * 60 * 60 * 1000;
const RIDE_DRIVERS = ['A friend', 'Your mom', 'Your dad', 'Your grandma', 'Your older cousin', 'Your aunt', 'A coworker', 'Your neighbor'];
// The game's clock-in classes (same periods as PERIOD_COURSE_MAP in routes/timeclock.js)
const COMMUTE_PERIODS = { A1: 'WD1', B2: 'WD2', AS: 'AS' };
const commuteCourse = period => {
    const p = String(period || '').trim().toUpperCase();
    return COMMUTE_PERIODS[p] || COMMUTE_PERIODS[p.match(/^[A-Z]+/)?.[0]] || null;
};
const localYmd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Teacher-added vehicles (Store Manager) get a sensible mpg from their name
function mpgFor(vehicle) {
    if (MPG_BY_ITEM[vehicle.item_key]) return MPG_BY_ITEM[vehicle.item_key];
    const name = `${vehicle.item_key} ${vehicle.label}`;
    if (/motor|bike|scooter|moped/i.test(name)) return 55;
    if (/truck|suv|van/i.test(name)) return 20;
    return SEDAN_MPG;
}
function gasTrip(mpg, price, miles = COMMUTE_MILES_OLD) {
    const gallons = miles / mpg;
    return { gallons: Math.round(gallons * 1000) / 1000, cost: round2(gallons * price),
             math: `${miles} miles ÷ ${mpg} mpg = ${gallons.toFixed(2)} gal × $${price.toFixed(3)}/gal` };
}

let gasCheckedAt = 0;
async function getGasPrice(connection) {
    if (Date.now() - gasCheckedAt > GAS_RECHECK_MS) {
        gasCheckedAt = Date.now();   // set first, so a clock-in rush checks once
        try {
            const r = await fetch(GAS_SOURCE_URL, { signal: AbortSignal.timeout(5000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const weeks = (await r.text()).trim().split(/\r?\n/).slice(1).map(l => l.split(','))
                .filter(([d, p]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number(p) > 0);
            for (const [d, p] of weeks.slice(-8)) {
                await connection.execute(
                    'INSERT INTO budget_game_gas_prices (week_of, price) VALUES (?, ?) ON DUPLICATE KEY UPDATE price = VALUES(price)',
                    [d, Number(p)]);
            }
        } catch (e) { console.error('[budget-game] gas price check failed:', e.message); }
    }
    const [[row]] = await connection.execute('SELECT week_of, price FROM budget_game_gas_prices ORDER BY week_of DESC LIMIT 1');
    if (!row) return { price: GAS_FALLBACK, week: null };
    return { price: Number(row.price), week: row.week_of instanceof Date ? localYmd(row.week_of) : String(row.week_of).slice(0, 10) };
}

// The school year's bus fare: half a sedan's gas at the price the week school started. Worked out once
// per school year (it only changes when regular_start does) and kept in memory.
let busFareCache = null;
async function getBusFare(connection) {
    const [[cfg]] = await connection.execute("SELECT config_value FROM school_config WHERE config_key = 'regular_start'");
    const start = cfg && /^\d{4}-\d{2}-\d{2}/.test(String(cfg.config_value)) ? String(cfg.config_value).slice(0, 10) : null;
    if (busFareCache && busFareCache.start === start) return busFareCache;
    if (!start) return { start: null, fare: round2(gasTrip(SEDAN_MPG, GAS_FALLBACK).cost / 2), price: GAS_FALLBACK, week: null };
    const weekBefore = localYmd(new Date(new Date(`${start}T12:00:00`).getTime() - 7 * 86400000));
    const findWeek = async () => (await connection.execute(
        'SELECT week_of, price FROM budget_game_gas_prices WHERE week_of <= ? AND week_of > ? ORDER BY week_of DESC LIMIT 1', [start, weekBefore]))[0][0];
    let row = await findWeek();
    if (!row) {
        try {
            const from = localYmd(new Date(new Date(`${start}T12:00:00`).getTime() - 14 * 86400000));
            const r = await fetch(`${GAS_SOURCE_URL}&cosd=${from}&coed=${start}`, { signal: AbortSignal.timeout(5000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const weeks = (await r.text()).trim().split(/\r?\n/).slice(1).map(l => l.split(','))
                .filter(([d, p]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number(p) > 0);
            for (const [d, p] of weeks) {
                await connection.execute(
                    'INSERT INTO budget_game_gas_prices (week_of, price) VALUES (?, ?) ON DUPLICATE KEY UPDATE price = VALUES(price)', [d, Number(p)]);
            }
        } catch (e) { console.error('[budget-game] start-of-year gas price check failed:', e.message); }
        row = await findWeek();
    }
    // Not found (the price source was down): use today's price for now, and try again next time
    const price = row ? Number(row.price) : (await getGasPrice(connection)).price;
    const fare = { start, price, week: row ? (row.week_of instanceof Date ? localYmd(row.week_of) : String(row.week_of).slice(0, 10)) : null,
                   fare: round2(gasTrip(SEDAN_MPG, price).cost / 2) };
    if (row) busFareCache = fare;
    return fare;
}

async function commuteOptions(connection, studentId, period) {
    const gas = await getGasPrice(connection);
    const real = commuteIsReal();
    const plan = real ? await workWeek.dayPlan(connection, period, localYmd()) : null;
    const trips = plan ? plan.days : 1, miles = real ? COMMUTE_MILES : COMMUTE_MILES_OLD;
    const xTrips = trips > 1 ? ` × ${trips} workdays` : '';
    // One day's cost: each workday is a round trip
    const day = t => ({ ...t, cost: round2(t.cost * trips), math: `${t.math}${xTrips}` });
    const busFare = real ? { fare: round2(BUS_FARE * trips), math: `The JAC bus: $1 each way, $${BUS_FARE.toFixed(2)} a workday${xTrips}` } : null;
    const bus = real ? { ...busFare, real: true } : await getBusFare(connection);
    const [vehicles] = await connection.execute(
        'SELECT id, item_key, label FROM budget_game_vehicles WHERE student_id = ? ORDER BY id', [studentId]);
    const sedan = day(gasTrip(SEDAN_MPG, gas.price, miles));
    // Behind on bills: canceled insurance means no driving; a shut-off phone means no calling for a ride
    const [cut] = await connection.execute(
        "SELECT bill_key FROM budget_game_bill_status WHERE student_id = ? AND ((bill_key = 'auto_insurance' AND status = 'canceled') OR (bill_key = 'phone' AND status = 'off'))",
        [studentId]);
    const uninsured = cut.some(r => r.bill_key === 'auto_insurance'), noPhone = cut.some(r => r.bill_key === 'phone');
    const options = vehicles.map(v => {
        const trip = day(gasTrip(mpgFor(v), gas.price, miles));
        return uninsured
            ? { mode: 'drive', vehicle_id: v.id, label: `Drove my ${v.label}`, cost: trip.cost, disabled: true,
                math: 'Your auto insurance was canceled, and driving without it is against the law. Get it back on The Paycheck page.' }
            : { mode: 'drive', vehicle_id: v.id, label: `Drove my ${v.label}`, cost: trip.cost, math: trip.math };
    });
    options.push({ mode: 'bus', label: real ? 'Bus (JAC)' : 'Bus pass', cost: bus.fare,
                   math: real ? bus.math : `Same price all school year: half a car's gas the week school started ($${bus.price.toFixed(3)}/gal)` });
    options.push({ mode: 'taxi', label: 'Taxi', cost: round2(sedan.cost * 2), math: `Double the gas for a car ($${sedan.cost.toFixed(2)} × 2)` });
    options.push(noPhone
        ? { mode: 'ride', label: 'Got a ride (friend or family)', cost: null, disabled: true,
            math: "Your phone is shut off, so you can't call anyone for a ride. Turn it back on in The Paycheck." }
        : { mode: 'ride', label: 'Got a ride (friend or family)', cost: null,
            math: `Could be free, $${sedan.cost.toFixed(2)} to chip in for gas, or $${round2(sedan.cost * 2).toFixed(2)} if it falls through and you take a taxi` });
    return { gas, options, sedan, bus, trips };
}

// GET /student/budget-game/commute?student_id=&period= -- what the clock-in step shows.
router.get('/student/budget-game/commute', requireSelfOrStaff(), async (req, res) => {
    const { student_id, period } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    if (!commuteCourse(period)) return res.json({ show: false });
    try {
        const out = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[done]] = await connection.execute(
                'SELECT mode, detail, cost FROM budget_game_commutes WHERE student_id = ? AND commute_date = ?', [student_id, localYmd()]);
            if (done) return { show: false, done: { mode: done.mode, detail: done.detail, cost: Number(done.cost) } };
            await syncRealPay(connection, student_id);
            const [[state]] = await connection.execute('SELECT checking_balance FROM budget_game_state WHERE student_id = ?', [student_id]);
            const { gas, options } = await commuteOptions(connection, student_id, period);
            return { show: true, gas, options, checking: state ? Number(state.checking_balance) : 0 };
        });
        res.json(out);
    } catch (err) {
        console.error('[budget-game] commute options error:', err);
        res.status(500).json({ error: 'Failed to load the commute options' });
    }
});

// POST /student/budget-game/commute { student_id, period, mode, vehicle_id } -- once per day.
router.post('/student/budget-game/commute', requireSelfOrStaff(), async (req, res) => {
    const { student_id, period, mode, vehicle_id } = req.body || {};
    if (!student_id || !['drive', 'bus', 'taxi', 'ride'].includes(mode)) return res.status(400).json({ error: 'student_id and a commute choice are required' });
    if (!commuteCourse(period)) return res.status(400).json({ error: 'The commute is only part of the Web Design classes.' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            await syncRealPay(connection, student_id);
            const { gas, options, sedan, bus } = await commuteOptions(connection, student_id, period);
            const blocked = options.find(o => o.mode === mode && o.disabled && (mode !== 'drive' || Number(o.vehicle_id) === Number(vehicle_id)));
            if (blocked) return { status: 400, body: { error: blocked.math } };
            let cost, detail, message;
            if (mode === 'drive') {
                const opt = options.find(o => o.mode === 'drive' && Number(o.vehicle_id) === Number(vehicle_id));
                if (!opt) return { status: 400, body: { error: "That isn't one of your vehicles. Buy one at the Mall first." } };
                cost = opt.cost;
                detail = `Commute: ${opt.label.replace(/^Drove my /, 'drove my ')}, gas ${opt.math} = $${cost.toFixed(2)}`;
                message = `Gas for today: ${opt.math} = $${cost.toFixed(2)}.`;
            } else if (mode === 'bus') {
                cost = bus.fare;
                detail = bus.real ? `Commute: JAC bus, $${cost.toFixed(2)} (${bus.math.replace(/^The JAC bus: /, '')})` : `Commute: bus pass, $${cost.toFixed(2)} (same fare all school year)`;
                message = bus.real ? `Bus: $${cost.toFixed(2)}. ${bus.math}.` : `Bus pass: $${cost.toFixed(2)}, the same fare all school year.`;
            } else if (mode === 'taxi') {
                cost = round2(sedan.cost * 2);
                detail = `Commute: taxi, $${cost.toFixed(2)} (double the gas for a car)`;
                message = `Taxi: $${cost.toFixed(2)}, double what the gas would have cost.`;
            } else {
                const who = RIDE_DRIVERS[Math.floor(Math.random() * RIDE_DRIVERS.length)];
                const roll = Math.floor(Math.random() * 3);
                if (roll === 0) {
                    cost = 0;
                    detail = `Commute: ${who.toLowerCase()} gave you a ride, free`;
                    message = `${who} gave you a ride. Free!`;
                } else if (roll === 1) {
                    cost = sedan.cost;
                    detail = `Commute: ${who.toLowerCase()} gave you a ride, you chipped in $${cost.toFixed(2)} for gas`;
                    message = `${who} gave you a ride, and you chipped in for gas: ${sedan.math} = $${cost.toFixed(2)}.`;
                } else {
                    cost = round2(sedan.cost * 2);
                    detail = `Commute: your ride fell through, taxi $${cost.toFixed(2)}`;
                    message = `Your ride fell through, so you took a taxi: $${cost.toFixed(2)}.`;
                }
            }
            // The unique (student, day) key makes a double click or a second class period a no-op, not a second charge
            const [ins] = await connection.execute(
                `INSERT IGNORE INTO budget_game_commutes (student_id, commute_date, mode, detail, gas_price, cost) VALUES (?, ?, ?, ?, ?, ?)`,
                [student_id, localYmd(), mode, detail.slice(0, 200), gas.price, cost]);
            if (!ins.affectedRows) return { status: 409, body: { error: 'You already picked how you got to work today.' } };
            await connection.execute('UPDATE budget_game_state SET checking_balance = checking_balance - ? WHERE student_id = ?', [cost, student_id]);
            const [[state]] = await connection.execute('SELECT checking_balance FROM budget_game_state WHERE student_id = ?', [student_id]);
            const checking = Number(state.checking_balance);
            await logTxn(connection, student_id, 'commute', detail.slice(0, 200), -cost, checking);
            return { status: 200, body: { success: true, cost, message, checking } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] commute error:', err);
        res.status(500).json({ error: 'Failed to save the commute' });
    }
});

router.get('/student/budget-game/state', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    try {
        const result = await withConnection(async (connection) => {
            await ensureTables(connection);
            await syncRealPay(connection, student_id);

            const [[state]] = await connection.execute(
                'SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]
            );
            const [txns] = await connection.execute(
                'SELECT type, description, amount, balance_after, created_at FROM budget_game_transactions WHERE student_id = ? ORDER BY id DESC LIMIT 25',
                [student_id]
            );

            const store = await getStoreCatalog(connection);
            const book = await computeBillsForStudent(connection, student_id);
            const { bills, rentAmount, housing: h } = book;
            const billsPaidThisPeriod = book.period !== null && bills.every(b => b.state === 'off' || b.state === 'canceled'
                || (b.state !== 'ended' && (b.paid || b.amount === 0) && b.past_due === 0));
            const [loanRows] = await connection.execute(
                "SELECT * FROM budget_game_loans WHERE student_id = ? AND status = 'active' ORDER BY id", [student_id]);
            const [collections] = await connection.execute(
                'SELECT id, kind, label, amount, created_at FROM budget_game_collections WHERE student_id = ? AND paid_at IS NULL ORDER BY id', [student_id]);
            const score = Number(state.credit_score ?? CREDIT_START);

            return {
                checking: Number(state.checking_balance),
                savings: Number(state.savings_balance),
                invested: Number(state.invested_balance),
                net_worth: round2(Number(state.checking_balance) + Number(state.savings_balance) + Number(state.invested_balance)),
                boss_trust: state.boss_trust == null ? 50 : Number(state.boss_trust),
                bills: bills.map(b => ({
                    key: b.key, kind: b.kind, label: b.label, amount: b.amount, past_due: b.past_due, missed: b.missed,
                    state: b.state, paid: b.paid, due_now: b.due_now, fix_fee: b.fix_fee, first_payment_next: !!b.first_payment_next,
                    act_at: (BILL_RULES[b.kind] || {}).act || null, action: (BILL_RULES[b.kind] || {}).action || null
                })),
                bills_total: book.due_total,
                bills_paid_this_period: billsPaidThisPeriod,
                credit: { score, band: creditBand(score), start: CREDIT_START, changes: CREDIT },
                loans: loanRows.map(l => {
                    const b = bills.find(x => x.loan_id === l.id);
                    return {
                        id: l.id, kind: l.kind, label: l.label, apr: Number(l.apr), payment: Number(l.payment),
                        payments_made: l.payments_made, n_payments: l.n_payments, past_due: b ? b.past_due : 0,
                        payoff: round2((b ? b.due_now : 0) + payoffOf(Number(l.payment), l.apr, futurePayments(l, b), l.pays_per_year))
                    };
                }),
                collections: collections.map(c => ({ id: c.id, kind: c.kind, label: c.label, amount: Number(c.amount), created_at: c.created_at })),
                rules: {
                    late_fee_pct: LATE_FEE_RATE * 100, late_fee_min: book.prices.lateMin, reconnect_fee: book.prices.reconnect,
                    reinstate_fee: book.prices.reinstate, court_costs: book.prices.court, repo_fee: book.prices.repo, foreclosure_fee: book.prices.foreclosure,
                    shutoff_costs: { utilities: book.prices.shutoff.utilities, phone: book.prices.shutoff.phone }
                },
                housing: {
                    home: h.home ? { id: h.home.id, label: h.home.label } : null,
                    rent: rentAmount, rooms: h.rooms, room_rent: book.prices.room, tax_hoa: taxFor(book.prices, h.home ? h.home.item_key : null),
                    roommates: h.roommates.map(m => ({ id: m.id, name: m.name, pending: !m.active })),
                    properties: h.props.map(p => ({
                        id: p.id, label: p.label, status: p.status, tenant: p.tenant_name,
                        tenant_rent: tenantRentFor(p.item_key, book.prices), tax_hoa: taxFor(book.prices, p.item_key), rooms: ROOMS[p.item_key] ?? 1
                    }))
                },
                store,
                transactions: txns
            };
        });
        res.json(result);
    } catch (err) {
        console.error('[budget-game] state error:', err);
        res.status(500).json({ error: 'Failed to load budget game state' });
    }
});

router.post('/student/budget-game/pay-bills', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.body || {};
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[state]] = await connection.execute(
                'SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]
            );
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };

            const book = await computeBillsForStudent(connection, student_id);
            if (book.period === null) return { status: 400, body: { error: 'Your first bills come with your first paycheck.' } };
            // Everything due now except shut-off services (each has its own Turn Back On button)
            const payable = book.bills.filter(b => (b.state === 'ok' || b.state === 'ended') && b.due_now > 0);
            if (!payable.length) {
                return { status: 400, body: { error: book.bills.some(b => b.fix_fee)
                    ? 'Everything else is paid. A shut-off service has its own Turn Back On button.'
                    : 'Bills for this period are already paid.' } };
            }
            const total = round2(payable.reduce((sum, b) => sum + b.due_now, 0));
            const checking = Number(state.checking_balance);
            if (checking < total) {
                return { status: 400, body: { error: `You need $${total.toFixed(2)} to pay everything you owe right now, but you only have $${checking.toFixed(2)}. Pay the most important bills one at a time (a roof over your head comes first).` } };
            }

            const newChecking = round2(checking - total);
            await connection.execute(
                `UPDATE budget_game_state SET checking_balance = ?, bills_paid_through_paystub_id = ? WHERE student_id = ?`,
                [newChecking, book.period, student_id]
            );
            const notes = [];
            for (const b of payable) { const n = await settleBill(connection, student_id, b, book.period); if (n) notes.push(n); }
            await logTxn(connection, student_id, 'bill', `Paid bills (${payable.map(b => b.label).join(', ')})`, -total, newChecking);
            for (const n of notes) await notice(connection, student_id, n, newChecking);
            return { status: 200, body: { success: true, checking: newChecking, message: notes.join(' ') || null } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] pay-bills error:', err);
        res.status(500).json({ error: 'Failed to pay bills' });
    }
});

// POST /student/budget-game/pay-bill { student_id, bill_key } -- one bill in full: this period's
// charge plus anything past due, or, for a shut-off service, what's owed plus the fee to turn it
// back on. So a student who can't cover everything can choose what to pay first.
router.post('/student/budget-game/pay-bill', requireSelfOrStaff(), async (req, res) => {
    const { student_id, bill_key } = req.body || {};
    if (!student_id || !bill_key) return res.status(400).json({ error: 'student_id and bill_key required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[state]] = await connection.execute('SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]);
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };
            const book = await computeBillsForStudent(connection, student_id);
            if (book.period === null) return { status: 400, body: { error: 'Your first bills come with your first paycheck.' } };
            const b = book.bills.find(x => x.key === bill_key);
            if (!b) return { status: 400, body: { error: "That bill isn't on your list anymore." } };
            const cost = round2(b.due_now + b.fix_fee);
            if (!(cost > 0)) return { status: 400, body: { error: `Nothing is due on ${b.label} right now.` } };
            const checking = Number(state.checking_balance);
            if (checking < cost) return { status: 400, body: { error: `${b.label}: you need $${cost.toFixed(2)}, but you only have $${checking.toFixed(2)}.` } };

            const newChecking = round2(checking - cost);
            await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newChecking, student_id]);
            const note = await settleBill(connection, student_id, b, book.period);
            // The payment that finishes this period's bills counts as "paid bills" (the leaderboard counts those)
            const after = await computeBillsForStudent(connection, student_id);
            const allPaid = after.bills.every(x => x.state === 'off' || x.state === 'canceled'
                || (x.state !== 'ended' && (x.paid || x.amount === 0) && x.past_due === 0));
            const firstTime = allPaid && state.bills_paid_through_paystub_id !== book.period;
            if (firstTime) await connection.execute('UPDATE budget_game_state SET bills_paid_through_paystub_id = ? WHERE student_id = ?', [book.period, student_id]);
            const fixed = b.state === 'off' || b.state === 'canceled';
            await logTxn(connection, student_id, firstTime ? 'bill' : 'bill_part',
                fixed ? `Turned back on: ${b.label} ($${b.fix_fee.toFixed(2)} ${b.state === 'canceled' ? 'reinstatement' : 'reconnect'} fee included)` : `Paid ${b.label}`,
                -cost, newChecking);
            if (note) await notice(connection, student_id, note, newChecking);
            const message = (b.state === 'canceled' ? 'Your auto insurance is back, so you can drive to work again.'
                : b.state === 'off' ? (b.kind === 'phone' ? 'Your phone is back on.' : 'Your power and water are back on.')
                : `Paid ${b.label}: $${cost.toFixed(2)}.`) + (note ? ` ${note}` : '');
            return { status: 200, body: { success: true, checking: newChecking, message } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] pay-bill error:', err);
        res.status(500).json({ error: 'Failed to pay that bill' });
    }
});

// POST /student/budget-game/pay-collection { student_id, collection_id } -- pay off a debt in collections
router.post('/student/budget-game/pay-collection', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.body || {};
    const id = parseInt(req.body?.collection_id, 10);
    if (!student_id || !id) return res.status(400).json({ error: 'student_id and collection_id required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[state]] = await connection.execute('SELECT checking_balance FROM budget_game_state WHERE student_id = ?', [student_id]);
            const [[c]] = await connection.execute(
                'SELECT * FROM budget_game_collections WHERE id = ? AND student_id = ? AND paid_at IS NULL', [id, student_id]);
            if (!state || !c) return { status: 400, body: { error: "That debt isn't in collections anymore." } };
            const amount = Number(c.amount), checking = Number(state.checking_balance);
            if (checking < amount) return { status: 400, body: { error: `It takes $${amount.toFixed(2)} to pay this off, but you only have $${checking.toFixed(2)}.` } };
            const newChecking = round2(checking - amount);
            await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newChecking, student_id]);
            await connection.execute('UPDATE budget_game_collections SET paid_at = NOW() WHERE id = ?', [id]);
            await adjustCredit(connection, student_id, CREDIT.collection_paid);
            await logTxn(connection, student_id, 'collection', `Paid off a debt in collections: ${c.label}`, -amount, newChecking);
            const note = c.kind === 'eviction' ? await leaveFamilyIfClear(connection, student_id) : null;
            if (note) await notice(connection, student_id, note, newChecking);
            return { status: 200, body: { success: true, checking: newChecking, message: `Paid off: ${c.label}. Your credit score goes up ${CREDIT.collection_paid} points.${note ? ` ${note}` : ''}` } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] pay-collection error:', err);
        res.status(500).json({ error: 'Failed to pay that debt' });
    }
});

// POST /student/budget-game/loan-payoff { student_id, loan_id } -- pay a loan off early. It costs
// what's past due plus what the payments still to come are worth today, so paying early saves
// the interest on them.
router.post('/student/budget-game/loan-payoff', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.body || {};
    const loanId = parseInt(req.body?.loan_id, 10);
    if (!student_id || !loanId) return res.status(400).json({ error: 'student_id and loan_id required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[state]] = await connection.execute('SELECT checking_balance FROM budget_game_state WHERE student_id = ?', [student_id]);
            const [[l]] = await connection.execute(
                "SELECT * FROM budget_game_loans WHERE id = ? AND student_id = ? AND status = 'active'", [loanId, student_id]);
            if (!state || !l) return { status: 400, body: { error: "That loan isn't open anymore." } };
            const book = await computeBillsForStudent(connection, student_id);
            const b = book.bills.find(x => x.loan_id === l.id);
            const left = futurePayments(l, b);
            const cost = round2((b ? b.due_now : 0) + payoffOf(Number(l.payment), l.apr, left, l.pays_per_year));
            const saved = round2(Math.max(0, Number(l.payment) * left - payoffOf(Number(l.payment), l.apr, left, l.pays_per_year)));
            const checking = Number(state.checking_balance);
            if (checking < cost) return { status: 400, body: { error: `Paying it off takes $${cost.toFixed(2)}, but you only have $${checking.toFixed(2)}.` } };
            const newChecking = round2(checking - cost);
            await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newChecking, student_id]);
            await connection.execute("UPDATE budget_game_loans SET payments_made = n_payments, status = 'paid' WHERE id = ?", [l.id]);
            await dropBillRow(connection, student_id, `loan_${l.id}`);
            await adjustCredit(connection, student_id, CREDIT.loan_paid);
            const what = l.kind === 'car' ? 'car loan' : 'mortgage';
            await logTxn(connection, student_id, 'loan', `Paid off your ${what} on the ${l.label} early${saved > 0 ? `, saving $${saved.toFixed(2)} in interest` : ''}`, -cost, newChecking);
            return { status: 200, body: { success: true, checking: newChecking,
                message: `Paid off! The ${l.label} is yours free and clear${saved > 0 ? `, and paying early saved $${saved.toFixed(2)} in interest` : ''}. Credit score +${CREDIT.loan_paid}.` } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] loan-payoff error:', err);
        res.status(500).json({ error: 'Failed to pay off the loan' });
    }
});

// GET /student/budget-game/loan-offer?student_id=&item_key= -- what a lender would offer on a car or home
router.get('/student/budget-game/loan-offer', requireSelfOrStaff(), async (req, res) => {
    const { student_id, item_key } = req.query;
    if (!student_id || !item_key) return res.status(400).json({ error: 'student_id and item_key required' });
    try {
        const offer = await withConnection(async (connection) => {
            await ensureTables(connection);
            const item = await getActiveItemByKey(connection, item_key);
            if (!item) return null;
            const [[state]] = await connection.execute('SELECT checking_balance FROM budget_game_state WHERE student_id = ?', [student_id]);
            return { ...(await loanOffer(connection, student_id, item)), checking: state ? Number(state.checking_balance) : 0 };
        });
        if (!offer) return res.status(400).json({ error: 'Unknown item' });
        res.json(offer);
    } catch (err) {
        console.error('[budget-game] loan-offer error:', err);
        res.status(500).json({ error: 'Failed to check for a loan' });
    }
});

// POST /student/budget-game/finance { student_id, item_key } -- buy a car or home with a loan:
// the down payment comes out of checking now, and the payments start next payday.
router.post('/student/budget-game/finance', requireSelfOrStaff(), async (req, res) => {
    const { student_id, item_key } = req.body || {};
    if (!student_id || !item_key) return res.status(400).json({ error: 'student_id and item_key required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const item = await getActiveItemByKey(connection, item_key);
            if (!item) return { status: 400, body: { error: 'Unknown item' } };
            const [[state]] = await connection.execute('SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]);
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };
            const offer = await loanOffer(connection, student_id, item);
            if (!offer.approved) return { status: 400, body: { error: offer.reason } };
            const checking = Number(state.checking_balance);
            if (checking < offer.down) return { status: 400, body: { error: `The down payment is $${offer.down.toFixed(2)}, but you only have $${checking.toFixed(2)} in checking.` } };
            const assetId = await addOwned(connection, student_id, item);
            await connection.execute(
                `INSERT INTO budget_game_loans (student_id, kind, item_key, label, asset_id, price, down_payment, principal, apr, n_payments, payment, starts_after, pays_per_year)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [student_id, offer.kind, item.key, item.label, assetId, item.price, offer.down, offer.principal, offer.apr, offer.n, offer.payment, state.last_synced_paystub_id, offer.pays_per_year]);
            const newChecking = round2(checking - offer.down);
            await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newChecking, student_id]);
            const what = offer.kind === 'car' ? 'a car loan' : 'a mortgage';
            await logTxn(connection, student_id, 'purchase',
                `Bought a ${item.label} with ${what}: $${offer.down.toFixed(2)} down, then $${offer.payment.toFixed(2)} a payday for ${offer.n} paydays (${offer.apr}% APR)`, -offer.down, newChecking);
            return { status: 200, body: { success: true, checking: newChecking,
                message: `You bought a ${item.label}! $${offer.down.toFixed(2)} down today. Your first $${offer.payment.toFixed(2)} payment is due next payday, and it's on your bills from then on.` } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] finance error:', err);
        res.status(500).json({ error: 'Failed to set up the loan' });
    }
});

router.post('/student/budget-game/buy', requireSelfOrStaff(), async (req, res) => {
    const { student_id, item_key } = req.body || {};
    if (!student_id || !item_key) return res.status(400).json({ error: 'student_id and item_key required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);

            const item = await getActiveItemByKey(connection, item_key);
            if (!item) return { status: 400, body: { error: 'Unknown item' } };

            const [[state]] = await connection.execute(
                'SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]
            );
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };

            const checking = Number(state.checking_balance);
            if (checking < item.price) {
                return { status: 400, body: { error: `${item.label} costs $${item.price.toFixed(2)}, but you only have $${checking.toFixed(2)} in checking.` } };
            }
            const newChecking = round2(checking - item.price);
            await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newChecking, student_id]);
            await logTxn(connection, student_id, 'purchase', `Bought ${item.label}`, -item.price, newChecking);
            return { status: 200, body: { success: true, checking: newChecking } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] buy error:', err);
        res.status(500).json({ error: 'Failed to complete purchase' });
    }
});

// direction: 'to_savings' | 'from_savings' | 'to_invest' | 'from_invest'
router.post('/student/budget-game/transfer', requireSelfOrStaff(), async (req, res) => {
    const { student_id, direction, amount } = req.body || {};
    const amt = round2(Number(amount));
    if (!student_id || !direction || !(amt > 0)) return res.status(400).json({ error: 'student_id, direction, and a positive amount are required' });
    const validDirections = ['to_savings', 'from_savings', 'to_invest', 'from_invest'];
    if (!validDirections.includes(direction)) return res.status(400).json({ error: 'Invalid direction' });

    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[state]] = await connection.execute(
                'SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]
            );
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };

            let checking = Number(state.checking_balance);
            let savings = Number(state.savings_balance);
            let invested = Number(state.invested_balance);
            let txnLabel, txnAmount, txnBalanceAfter;

            if (direction === 'to_savings') {
                if (checking < amt) return { status: 400, body: { error: `You only have $${checking.toFixed(2)} in checking.` } };
                checking = round2(checking - amt); savings = round2(savings + amt);
                txnLabel = 'Moved to savings'; txnAmount = -amt; txnBalanceAfter = checking;
            } else if (direction === 'from_savings') {
                if (savings < amt) return { status: 400, body: { error: `You only have $${savings.toFixed(2)} in savings.` } };
                savings = round2(savings - amt); checking = round2(checking + amt);
                txnLabel = 'Moved from savings'; txnAmount = amt; txnBalanceAfter = checking;
            } else if (direction === 'to_invest') {
                if (checking < amt) return { status: 400, body: { error: `You only have $${checking.toFixed(2)} in checking.` } };
                checking = round2(checking - amt); invested = round2(invested + amt);
                txnLabel = 'Invested'; txnAmount = -amt; txnBalanceAfter = checking;
            } else {
                if (invested < amt) return { status: 400, body: { error: `You only have $${invested.toFixed(2)} invested.` } };
                invested = round2(invested - amt); checking = round2(checking + amt);
                txnLabel = 'Cashed out investment'; txnAmount = amt; txnBalanceAfter = checking;
            }

            await connection.execute(
                'UPDATE budget_game_state SET checking_balance = ?, savings_balance = ?, invested_balance = ? WHERE student_id = ?',
                [checking, savings, invested, student_id]
            );
            await logTxn(connection, student_id, direction, `${txnLabel} ($${amt.toFixed(2)})`, txnAmount, txnBalanceAfter);
            return { status: 200, body: { success: true, checking, savings, invested } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] transfer error:', err);
        res.status(500).json({ error: 'Failed to complete transfer' });
    }
});

// POST /student/budget-game/housing -- { student_id, action, property_id?, roommate_id? }
//   rent_out      a home you own gets a tenant, who pays you every payday from
//                 the next one on (renting out the home you live in moves you
//                 into an apartment, so Rent is back)
//   stop_renting  the tenant moves out; the home sits empty
//   move_in       live in a home you own (its tenant, and the roommates where
//                 you lived before, move out)
//   add_roommate / remove_roommate  where you live now; a new roommate moves
//                 in at the next payday
// Nothing here moves money: rent, room rent and bills follow at payday.
router.post('/student/budget-game/housing', requireSelfOrStaff(), async (req, res) => {
    const { student_id, action } = req.body || {};
    const propertyId = parseInt(req.body?.property_id, 10), roommateId = parseInt(req.body?.roommate_id, 10);
    if (!student_id || !['rent_out', 'stop_renting', 'move_in', 'add_roommate', 'remove_roommate'].includes(action)) {
        return res.status(400).json({ error: 'student_id and a valid action are required' });
    }
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[state]] = await connection.execute('SELECT checking_balance FROM budget_game_state WHERE student_id = ?', [student_id]);
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };
            const h = await housingFor(connection, student_id);
            const note = async text => logTxn(connection, student_id, 'housing', text, 0, Number(state.checking_balance));
            const leaveBehind = async place => {
                const [r] = await connection.execute('DELETE FROM budget_game_roommates WHERE student_id = ? AND place = ?', [student_id, place]);
                return r.affectedRows || 0;
            };
            const p = h.props.find(x => x.id === propertyId);
            if (['rent_out', 'stop_renting', 'move_in'].includes(action) && !p) return { status: 400, body: { error: 'That home isn\'t yours.' } };
            const PN = priceSet(await nextPayIsNew(connection));   // "starting next payday": that paycheck's prices

            if (action === 'rent_out') {
                if (p.status === 'rented') return { status: 400, body: { error: `Your ${p.label} is already rented out.` } };
                const tenant = fakeName();
                const left = p.status === 'live' ? await leaveBehind(String(p.id)) : 0;
                await connection.execute("UPDATE budget_game_properties SET status = 'rented', tenant_name = ? WHERE id = ?", [tenant, p.id]);
                await note(`Rented out your ${p.label} to ${tenant}`);
                return { status: 200, body: { success: true, message:
                    `${tenant} is renting your ${p.label} and pays you $${tenantRentFor(p.item_key, PN).toFixed(2)} every payday, starting next payday.`
                    + (p.status === 'live' ? ' You moved into an apartment, so Rent is back on your bills.' : '')
                    + (left ? ` Your roommate${left === 1 ? '' : 's'} moved out too.` : '') } };
            }
            if (action === 'stop_renting') {
                if (p.status !== 'rented') return { status: 400, body: { error: `Your ${p.label} isn't rented out.` } };
                await connection.execute("UPDATE budget_game_properties SET status = 'empty', tenant_name = NULL WHERE id = ?", [p.id]);
                await note(`${p.tenant_name || 'Your tenant'} moved out of your ${p.label}`);
                return { status: 200, body: { success: true, message: `${p.tenant_name || 'Your tenant'} moved out. Your ${p.label} is empty now, and you still pay its Property Tax & HOA.` } };
            }
            if (action === 'move_in') {
                if (p.status === 'live') return { status: 400, body: { error: `You already live in your ${p.label}.` } };
                const left = await leaveBehind(h.place);
                if (h.home) await connection.execute("UPDATE budget_game_properties SET status = 'empty' WHERE id = ?", [h.home.id]);
                await connection.execute("UPDATE budget_game_properties SET status = 'live', tenant_name = NULL WHERE id = ?", [p.id]);
                await note(`Moved into your ${p.label}`);
                return { status: 200, body: { success: true, message: `You moved into your ${p.label}.`
                    + (p.status === 'rented' ? ` ${p.tenant_name || 'Your tenant'} moved out, so no more rent from them.` : '')
                    + (h.home ? ` Your ${h.home.label} is empty now.` : ' No more Rent: you pay Property Tax & HOA instead.')
                    + (left ? ` Your roommate${left === 1 ? '' : 's'} stayed at your old place.` : '') } };
            }
            if (action === 'add_roommate') {
                if (!h.home) {
                    const [[fam]] = await connection.execute(
                        "SELECT 1 FROM budget_game_bill_status WHERE student_id = ? AND bill_key = 'rent' AND status = 'family'", [student_id]);
                    if (fam) return { status: 400, body: { error: "You're staying with family after the eviction, so there's no place for a roommate. Pay off the eviction debt to rent again." } };
                }
                if (h.roommates.length >= h.rooms) {
                    return { status: 400, body: { error: `There's no room for another roommate ${h.home ? `in your ${h.home.label}` : 'in your apartment'} (${h.rooms} room${h.rooms === 1 ? '' : 's'}).` } };
                }
                const name = fakeName(h.roommates.map(m => m.name));
                await connection.execute('INSERT INTO budget_game_roommates (student_id, place, name) VALUES (?, ?, ?)', [student_id, h.place, name]);
                await note(`${name} is moving in as your roommate`);
                return { status: 200, body: { success: true, message: h.home
                    ? `${name} moves into your ${h.home.label} next payday and pays you $${PN.room.toFixed(2)} room rent every payday. You'll split the utilities.`
                    : `${name} moves in next payday. After that, you split the rent and utilities.` } };
            }
            // remove_roommate
            const m = h.roommates.find(x => x.id === roommateId);
            if (!m) return { status: 400, body: { error: 'That roommate doesn\'t live with you.' } };
            await connection.execute('DELETE FROM budget_game_roommates WHERE id = ?', [m.id]);
            await note(`${m.name} moved out`);
            return { status: 200, body: { success: true, message: `${m.name} moved out.` + (h.home ? ' No more room rent from them.' : ' You pay your rent and utilities without them now.') } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] housing error:', err);
        res.status(500).json({ error: 'Failed to update your housing' });
    }
});

// GET /student/budget-game/card?student_id=X -- auto-issues on first call
router.get('/student/budget-game/card', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    try {
        const card = await withConnection(async (connection) => {
            await ensureTables(connection);
            return ensureCard(connection, student_id);
        });
        res.json({
            card_number: card.card_number, card_name: card.card_name,
            expiry: card.expiry, cvv: card.cvv
        });
    } catch (err) {
        console.error('[budget-game] card error:', err);
        res.status(500).json({ error: 'Failed to load card' });
    }
});

// GET /student/budget-game/cart?student_id=X&store=groceries|mall
router.get('/student/budget-game/cart', requireSelfOrStaff(), async (req, res) => {
    const { student_id, store } = req.query;
    if (!student_id || !['groceries', 'mall'].includes(store)) {
        return res.status(400).json({ error: 'student_id and a valid store (groceries or mall) are required' });
    }
    try {
        const result = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [rows] = await connection.execute(
                `SELECT c.item_key, c.quantity, i.label, i.price, i.image_url, i.category, i.active
                 FROM budget_game_cart_items c
                 JOIN budget_game_store_items i ON i.item_key = c.item_key
                 WHERE c.student_id = ?`,
                [student_id]
            );
            const items = rows
                .filter(r => storeForCategory(r.category) === store)
                .map(r => ({ key: r.item_key, label: r.label, price: Number(r.price), image: r.image_url, category: r.category, quantity: r.quantity, active: !!r.active }));
            const subtotal = round2(items.reduce((sum, it) => sum + (it.active ? it.price * it.quantity : 0), 0));
            return { items, subtotal };
        });
        res.json(result);
    } catch (err) {
        console.error('[budget-game] cart error:', err);
        res.status(500).json({ error: 'Failed to load cart' });
    }
});

// POST /student/budget-game/cart/add -- { student_id, item_key, quantity? }
router.post('/student/budget-game/cart/add', requireSelfOrStaff(), async (req, res) => {
    const { student_id, item_key } = req.body || {};
    const quantity = Math.max(1, Math.floor(Number(req.body?.quantity) || 1));
    if (!student_id || !item_key) return res.status(400).json({ error: 'student_id and item_key required' });
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const item = await getActiveItemByKey(connection, item_key);
            if (!item) return { status: 400, body: { error: 'Unknown item' } };
            await connection.execute(
                `INSERT INTO budget_game_cart_items (student_id, item_key, quantity) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)`,
                [student_id, item_key, quantity]
            );
            return { status: 200, body: { success: true } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] cart add error:', err);
        res.status(500).json({ error: 'Failed to add to cart' });
    }
});

// POST /student/budget-game/cart/update -- { student_id, item_key, quantity }
// quantity 0 removes the line entirely.
router.post('/student/budget-game/cart/update', requireSelfOrStaff(), async (req, res) => {
    const { student_id, item_key } = req.body || {};
    const quantity = Math.floor(Number(req.body?.quantity));
    if (!student_id || !item_key || Number.isNaN(quantity) || quantity < 0) {
        return res.status(400).json({ error: 'student_id, item_key, and a non-negative quantity are required' });
    }
    try {
        await withConnection(async (connection) => {
            await ensureTables(connection);
            if (quantity === 0) {
                await connection.execute('DELETE FROM budget_game_cart_items WHERE student_id = ? AND item_key = ?', [student_id, item_key]);
            } else {
                await connection.execute(
                    `UPDATE budget_game_cart_items SET quantity = ? WHERE student_id = ? AND item_key = ?`,
                    [quantity, student_id, item_key]
                );
            }
        });
        res.json({ success: true });
    } catch (err) {
        console.error('[budget-game] cart update error:', err);
        res.status(500).json({ error: 'Failed to update cart' });
    }
});

// POST /student/budget-game/checkout -- { student_id, store }. One-click
// "pay with my CHS Card" -- no card re-entry since the card was already
// auto-issued and is tied to the student's own real checking balance here,
// not a separately-tracked card balance.
router.post('/student/budget-game/checkout', requireSelfOrStaff(), async (req, res) => {
    const { student_id, store } = req.body || {};
    if (!student_id || !['groceries', 'mall'].includes(store)) {
        return res.status(400).json({ error: 'student_id and a valid store (groceries or mall) are required' });
    }
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const card = await ensureCard(connection, student_id);

            const [cartRows] = await connection.execute(
                `SELECT c.item_key, c.quantity, i.label, i.price, i.category, i.active
                 FROM budget_game_cart_items c
                 JOIN budget_game_store_items i ON i.item_key = c.item_key
                 WHERE c.student_id = ?`,
                [student_id]
            );
            const items = cartRows.filter(r => storeForCategory(r.category) === store);
            if (items.length === 0) return { status: 400, body: { error: 'Your cart is empty.' } };
            const inactiveItem = items.find(r => !r.active);
            if (inactiveItem) return { status: 400, body: { error: `${inactiveItem.label} is no longer available -- remove it from your cart.` } };

            const total = round2(items.reduce((sum, it) => sum + Number(it.price) * it.quantity, 0));

            const [[state]] = await connection.execute('SELECT * FROM budget_game_state WHERE student_id = ?', [student_id]);
            if (!state) return { status: 400, body: { error: 'No game state yet -- open the game first.' } };
            const checking = Number(state.checking_balance);
            if (checking < total) {
                return { status: 400, body: { error: `Your card was declined -- insufficient funds. Total is $${total.toFixed(2)}, but you only have $${checking.toFixed(2)} in checking.`, declined: true } };
            }

            const newChecking = round2(checking - total);
            await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newChecking, student_id]);
            const storeName = store === 'groceries' ? 'Grocery Store' : 'The Mall';
            const itemCount = items.reduce((sum, it) => sum + it.quantity, 0);
            await logTxn(connection, student_id, 'purchase', `${storeName} -- ${itemCount} item${itemCount === 1 ? '' : 's'} (card ending in ${card.card_number.slice(-4)})`, -total, newChecking);

            const itemKeys = items.map(it => it.item_key);
            await connection.execute(
                `DELETE FROM budget_game_cart_items WHERE student_id = ? AND item_key IN (${itemKeys.map(() => '?').join(',')})`,
                [student_id, ...itemKeys]
            );

            // Buying a vehicle starts an Auto Insurance bill from the next pay
            // period on -- one ownership row per unit bought (quantity > 1 on a
            // car is an edge case nobody needs to be blocked on; the insurance
            // bill itself stays flat regardless of how many are owned).
            // Same pattern for buying a place (category 'housing') -- starts
            // Property Tax & HOA and drops Rent from the very next bills cycle.
            // The first home is where they live (an apartment roommate doesn't
            // come along); any more start empty, ready to rent out (addOwned).
            for (const it of items.filter(x => x.category === 'vehicles' || x.category === 'housing')) {
                for (let i = 0; i < it.quantity; i++) {
                    await addOwned(connection, student_id, { key: it.item_key, label: it.label, category: it.category, price: Number(it.price) });
                }
            }

            return {
                status: 200,
                body: {
                    success: true, checking: newChecking, total,
                    card_last4: card.card_number.slice(-4),
                    receipt: items.map(it => ({ label: it.label, price: Number(it.price), quantity: it.quantity }))
                }
            };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] checkout error:', err);
        res.status(500).json({ error: 'Checkout failed' });
    }
});

// GET /admin/budget-game/leaderboard?start=YYYY-MM-DD&end=YYYY-MM-DD -- a
// quarterly "winner" score, deliberately NOT just whoever has the highest
// net worth (that would mostly just reward whoever has the highest-paying
// role or the most hours, neither of which is a budgeting decision). Scores
// three things a student actually controls, each worth up to 40/40/20:
//   - Bills Rate: paid bills every period they got paid, not just some.
//   - Savings Rate: how much of what they earned actually got moved into
//     savings/invest instead of sitting in checking or going to the store.
//   - No Overdrafts: checking never went negative (-5/incident, floor 0).
// All three come straight out of budget_game_transactions for the date
// range -- no point-in-time net-worth snapshot needed (transfers only log
// the checking side of the move, so savings/invested balances can't be
// reliably reconstructed as of a past date from this log alone; current
// net_worth is included on each row for context only, never scored).
router.get('/admin/budget-game/leaderboard', requireStaff, async (req, res) => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const start = req.query.start || QUARTER_BOUNDARIES.find(q => todayStr >= q.start && todayStr <= q.end)?.start || QUARTER_BOUNDARIES[0].start;
    const end = req.query.end || QUARTER_BOUNDARIES.find(q => todayStr >= q.start && todayStr <= q.end)?.end || QUARTER_BOUNDARIES[QUARTER_BOUNDARIES.length - 1].end;
    try {
        const rows = await withConnection(async (connection) => {
            await ensureTables(connection);
            await ensureWorkTable(connection);

            const [rows] = await connection.execute(
                `SELECT s.student_id, s.first_name, s.last_name, s.section_id,
                        COALESCE(gs.checking_balance, 0) + COALESCE(gs.savings_balance, 0) + COALESCE(gs.invested_balance, 0) AS net_worth,
                        MAX(COALESCE(gs.boss_trust, 50)) AS boss_trust,
                        SUM(CASE WHEN t.type = 'paycheck' THEN 1 ELSE 0 END) AS paychecks,
                        SUM(CASE WHEN t.type = 'paycheck' THEN t.amount ELSE 0 END) AS income_total,
                        SUM(CASE WHEN t.type = 'zelle_in' THEN t.amount ELSE 0 END) AS zelle_in,
                        SUM(CASE WHEN t.type = 'bill' THEN 1 ELSE 0 END) AS bills_paid,
                        SUM(CASE WHEN t.type IN ('to_savings', 'to_invest') THEN ABS(t.amount) ELSE 0 END) AS saved_in,
                        SUM(CASE WHEN t.type IN ('from_savings', 'from_invest') THEN ABS(t.amount) ELSE 0 END) AS saved_out,
                        SUM(CASE WHEN t.type NOT IN ('interest', 'invest_return', 'housing', 'rent_income', 'room_rent', 'notice', 'auction') AND t.balance_after < 0 THEN 1 ELSE 0 END) AS overdrafts,
                        SUM(CASE WHEN t.type = 'life_event' THEN 1 ELSE 0 END) AS life_events,
                        SUM(CASE WHEN t.type = 'life_event' AND t.amount < 0 THEN 1 ELSE 0 END) AS life_events_negative
                 FROM budget_game_transactions t
                 JOIN students s ON s.student_id = t.student_id
                 LEFT JOIN budget_game_state gs ON gs.student_id = t.student_id
                 WHERE t.created_at >= ? AND t.created_at < DATE_ADD(?, INTERVAL 1 DAY)
                   AND COALESCE(s.section_id, '') NOT LIKE 'DEMO-%' -- the Demo Web Design 1/2 logins for visitors (teacher 12/3)
                 GROUP BY s.student_id, s.first_name, s.last_name, s.section_id, gs.checking_balance, gs.savings_balance, gs.invested_balance`,
                [start, end]
            );
            return rows;
        });

        const leaderboard = rows.map(r => {
            const paychecks = Number(r.paychecks);
            const billsRate = paychecks > 0 ? Math.min(1, Number(r.bills_paid) / paychecks) : 0;
            const income = Number(r.income_total);
            const netSaved = Number(r.saved_in) - Number(r.saved_out);
            // Money a friend sent (Send & Request) counts as money in, so it can't push someone's savings rate up.
            const moneyIn = income + Number(r.zelle_in || 0);
            const savingsRate = moneyIn > 0 ? Math.min(1, Math.max(0, netSaved / moneyIn)) : 0;
            const overdraftPenalty = Math.min(20, Number(r.overdrafts) * 5);
            const score = Math.round(billsRate * 40 + savingsRate * 40 + (20 - overdraftPenalty));
            return {
                student_id: r.student_id, first_name: r.first_name, last_name: r.last_name, section_id: r.section_id,
                net_worth: round2(Number(r.net_worth)),
                boss_trust: Number(r.boss_trust),
                paychecks, bills_paid: Number(r.bills_paid), bills_rate: round2(billsRate),
                income_total: round2(income), net_saved: round2(netSaved), savings_rate: round2(savingsRate),
                overdrafts: Number(r.overdrafts), life_events: Number(r.life_events), life_events_negative: Number(r.life_events_negative),
                score
            };
        }).sort((a, b) => b.score - a.score || b.net_worth - a.net_worth);

        res.json({
            start, end,
            quarters: QUARTER_BOUNDARIES.map((q, i) => ({ label: `Q${i + 1}`, start: q.start, end: q.end })),
            rows: leaderboard
        });
    } catch (err) {
        console.error('[budget-game] leaderboard error:', err);
        res.status(500).json({ error: 'Failed to compute leaderboard' });
    }
});

// ============================================================================
// STORE ITEM MANAGEMENT (staff -- lets a teacher add real student-submitted
// photos / new items without a code deploy)
// ============================================================================

// GET /admin/budget-game/store-items -- every item, active or not, for the
// management page's own list (a deactivated item still needs to show up
// there so it can be reactivated or re-edited).
router.get('/admin/budget-game/store-items', requireStaff, async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [rows] = await connection.execute(
                `SELECT id, item_key, category, label, price, image_url, sort_order, active FROM budget_game_store_items ORDER BY category, sort_order, label`
            );
            return rows;
        });
        res.json({ items: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load store items.' }); }
});

// POST /admin/budget-game/store-items -- multipart form: category, label,
// price, image (optional file)
router.post('/admin/budget-game/store-items', requireStaff, upload.single('image'), async (req, res) => {
    const { category, label } = req.body || {};
    const price = Number(req.body?.price);
    if (!category || !label || !(price > 0)) {
        return res.status(400).json({ error: 'category, label, and a positive price are required' });
    }
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);

            let itemKey = slugify(label);
            const [[existing]] = await connection.execute('SELECT id FROM budget_game_store_items WHERE item_key = ?', [itemKey]);
            if (existing) itemKey = `${itemKey}_${Date.now().toString().slice(-5)}`;

            let imageUrl = null;
            if (req.file) {
                imageUrl = saveStoreImage(category, itemKey, req.file);
                if (!imageUrl) return { status: 400, body: { error: 'That image file type is not allowed. Use JPG, PNG, WEBP, or GIF.' } };
            }

            const [[{ maxSort }]] = await connection.execute(
                'SELECT COALESCE(MAX(sort_order), 0) AS maxSort FROM budget_game_store_items WHERE category = ?', [category]
            );

            await connection.execute(
                `INSERT INTO budget_game_store_items (item_key, category, label, price, image_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)`,
                [itemKey, category, label.trim().slice(0, 100), round2(price), imageUrl, maxSort + 1]
            );
            return { status: 200, body: { success: true, item_key: itemKey, image_url: imageUrl } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] create store item error:', err);
        res.status(500).json({ error: 'Failed to add item.' });
    }
});

// PATCH /admin/budget-game/store-items/:id -- multipart or JSON: label,
// price, active, image (optional replacement file)
router.patch('/admin/budget-game/store-items/:id', requireStaff, upload.single('image'), async (req, res) => {
    const { id } = req.params;
    try {
        const outcome = await withConnection(async (connection) => {
            await ensureTables(connection);
            const [[item]] = await connection.execute('SELECT * FROM budget_game_store_items WHERE id = ?', [id]);
            if (!item) return { status: 404, body: { error: 'Item not found.' } };

            const updates = [];
            const values = [];
            if (req.body?.label) { updates.push('label = ?'); values.push(String(req.body.label).trim().slice(0, 100)); }
            if (req.body?.price) { updates.push('price = ?'); values.push(round2(Number(req.body.price))); }
            if (req.body?.active !== undefined) { updates.push('active = ?'); values.push(req.body.active === 'true' || req.body.active === true || req.body.active === '1' ? 1 : 0); }
            if (req.file) {
                const imageUrl = saveStoreImage(item.category, item.item_key, req.file);
                if (!imageUrl) return { status: 400, body: { error: 'That image file type is not allowed. Use JPG, PNG, WEBP, or GIF.' } };
                updates.push('image_url = ?'); values.push(imageUrl);
            }
            if (updates.length === 0) return { status: 400, body: { error: 'Nothing to update.' } };

            values.push(id);
            await connection.execute(`UPDATE budget_game_store_items SET ${updates.join(', ')} WHERE id = ?`, values);
            return { status: 200, body: { success: true } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error('[budget-game] update store item error:', err);
        res.status(500).json({ error: 'Failed to update item.' });
    }
});

// ============================================================================
// SEND & REQUEST MONEY (teacher 12/16/2026: "web design students want to be
// able to Zell each other money in the game")
//   * Any Web Design student (WD1, WD2, Advanced Studies), any period. Demo
//     logins only with demo logins. Checking to checking only.
//   * The payer types their own password for every payment (a direct send,
//     or paying a request). Asking for money needs no password.
//   * $50 a day sent per student (paid requests count), so nobody empties
//     their account to one friend in a click. A request can't be over $50.
//   * Every payment and its note shows in both transaction logs and on the
//     teacher's leaderboard page (Send & Request log).
// ============================================================================
const ZELLE_DAILY_LIMIT = 500;   // was $50 until the real prices (12/31/2026)
const ZELLE_MAX_OPEN_REQUESTS = 5;
const WD_COURSES = ['05254G1S', '05254G2S', '05254EF-201'];
let zelleTableReady = false;
async function ensureZelleTable(connection) {
    if (zelleTableReady) return;
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS budget_game_zelle (
        id INT AUTO_INCREMENT PRIMARY KEY,
        from_id VARCHAR(50) NOT NULL,
        to_id VARCHAR(50) NOT NULL,
        amount DECIMAL(10,2) NOT NULL,
        memo VARCHAR(100) NOT NULL,
        kind VARCHAR(10) NOT NULL,
        status VARCHAR(10) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        resolved_at TIMESTAMP NULL DEFAULT NULL,
        KEY idx_from (from_id, status),
        KEY idx_to (to_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    zelleTableReady = true;
}
// from_id always pays, to_id always gets the money. kind 'send' rows are born
// 'paid'; kind 'request' rows start 'pending' (to_id asked from_id) and end
// 'paid', 'declined' or 'canceled'.

// Wrong passwords: 5 per 15 minutes per payer, like the peer review screen.
const zelleFailures = new Map();
const ZELLE_FAIL_WINDOW = 15 * 60 * 1000;
const zelleRecentFails = id => (zelleFailures.get(id) || []).filter(t => Date.now() - t < ZELLE_FAIL_WINDOW);

async function zellePerson(connection, column, value) {
    const [[p]] = await connection.execute(
        `SELECT s.student_id, s.username, s.first_name, s.last_name, s.section_id, s.archived, cs.course_id
           FROM students s LEFT JOIN class_sections cs ON cs.section_id = s.section_id
          WHERE s.${column === 'username' ? 'username' : 'student_id'} = ? LIMIT 1`, [String(value || '').trim()]);
    if (!p) return null;
    const last = String(p.last_name || '').trim();
    return {
        id: p.student_id, username: p.username,
        name: `${String(p.first_name || '').trim()}${last ? ' ' + last[0].toUpperCase() + '.' : ''}`,
        wd: WD_COURSES.includes(p.course_id) && !Number(p.archived),
        demo: String(p.section_id || '').startsWith('DEMO-')
    };
}

// The other person, typed by username: an error message, or { other }.
async function zelleOther(connection, me, username) {
    if (!String(username || '').trim()) return { error: "Type your friend's username." };
    const other = await zellePerson(connection, 'username', username);
    if (!other || !other.wd || other.demo !== me.demo) return { error: `No Web Design student has the username "${String(username).trim()}". Check the spelling.` };
    if (other.id === me.id) return { error: "That's your own username." };
    return { other };
}

function zelleAmount(raw) {
    const amt = round2(Number(raw));
    if (!(amt > 0)) return { error: 'Enter an amount greater than $0.' };
    if (amt > ZELLE_DAILY_LIMIT) return { error: `The most you can send or ask for at once is $${ZELLE_DAILY_LIMIT.toFixed(2)}.` };
    return { amt };
}
function zelleMemo(raw) {
    const memo = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return memo ? { memo } : { error: "Say what it's for (for example: pizza, half the movie tickets)." };
}

async function zellePasswordOk(connection, payerId, password) {
    if (zelleRecentFails(payerId).length >= 5) return { status: 429, error: 'Too many wrong passwords. Wait 15 minutes and try again.' };
    if (!password) return { status: 403, error: 'Type your own password to send money.' };
    const [[row]] = await connection.execute('SELECT password, password_hash FROM students WHERE student_id = ? LIMIT 1', [payerId]);
    const hash = row && (row.password || row.password_hash);
    const typed = String(password);
    if (hash && (await bcrypt.compare(typed, hash) || (typed.trim() !== typed && await bcrypt.compare(typed.trim(), hash)))) return null;
    zelleFailures.set(payerId, [...zelleRecentFails(payerId), Date.now()]);
    return { status: 403, error: "That password isn't right. Check Caps Lock and try again." };
}

async function zelleSentToday(connection, payerId) {
    const [[r]] = await connection.execute(
        "SELECT COALESCE(SUM(amount), 0) AS sent FROM budget_game_zelle WHERE from_id = ? AND status = 'paid' AND resolved_at >= CURDATE()", [payerId]);
    return round2(Number(r.sent));
}

// Moves the money in one database transaction, with both checking accounts
// locked, so two payments at once (or a double-click) can't make or lose money.
// requestId: the pending request this pays, or null for a direct send.
async function zelleMove(connection, payer, payee, amt, memo, requestId) {
    await connection.beginTransaction();
    try {
        const [rows] = await connection.execute(
            'SELECT student_id, checking_balance FROM budget_game_state WHERE student_id IN (?, ?) FOR UPDATE', [payer.id, payee.id]);
        const from = rows.find(r => r.student_id === payer.id), to = rows.find(r => r.student_id === payee.id);
        const stop = async (error) => { await connection.rollback(); return { status: 400, error }; };
        if (!from) return await stop('Open The Paycheck first.');
        if (!to) return await stop(`${payee.name} hasn't opened The Paycheck yet. Ask them to open it once, then try again.`);
        if (requestId) {
            const [[req]] = await connection.execute(
                "SELECT status FROM budget_game_zelle WHERE id = ? AND from_id = ? AND to_id = ? FOR UPDATE", [requestId, payer.id, payee.id]);
            if (!req || req.status !== 'pending') return await stop('That request was already paid, declined or canceled.');
        }
        const sent = await zelleSentToday(connection, payer.id);
        const left = round2(ZELLE_DAILY_LIMIT - sent);
        if (amt > left) return await stop(left > 0
            ? `You can send $${left.toFixed(2)} more today (the limit is $${ZELLE_DAILY_LIMIT.toFixed(2)} a day).`
            : `You've already sent $${ZELLE_DAILY_LIMIT.toFixed(2)} today, the daily limit. Try again tomorrow.`);
        const fromChecking = Number(from.checking_balance);
        if (fromChecking < amt) return await stop(`You only have $${fromChecking.toFixed(2)} in checking.`);
        const newFrom = round2(fromChecking - amt), newTo = round2(Number(to.checking_balance) + amt);
        await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newFrom, payer.id]);
        await connection.execute('UPDATE budget_game_state SET checking_balance = ? WHERE student_id = ?', [newTo, payee.id]);
        if (requestId) {
            await connection.execute("UPDATE budget_game_zelle SET status = 'paid', resolved_at = NOW() WHERE id = ?", [requestId]);
        } else {
            await connection.execute(
                "INSERT INTO budget_game_zelle (from_id, to_id, amount, memo, kind, status, resolved_at) VALUES (?, ?, ?, ?, 'send', 'paid', NOW())",
                [payer.id, payee.id, amt, memo]);
        }
        await logTxn(connection, payer.id, 'zelle_out', `${requestId ? 'Paid' : 'Sent'} ${payee.name} $${amt.toFixed(2)} · "${memo}"`, -amt, newFrom);
        await logTxn(connection, payee.id, 'zelle_in', `${payer.name} ${requestId ? 'paid your request for' : 'sent you'} $${amt.toFixed(2)} · "${memo}"`, amt, newTo);
        await connection.commit();
        return { status: 200, checking: newFrom, left: round2(left - amt) };
    } catch (e) {
        await connection.rollback().catch(() => {});
        throw e;
    }
}

// Shared start for the student's own Send & Request actions: the signed-in
// student (staff preview is read-only), as a Web Design student.
async function zelleMe(req, connection) {
    if (isStaffSession(req)) return { status: 403, error: 'Staff preview is read-only.' };
    const me = await zellePerson(connection, 'student_id', req.body?.student_id);
    if (!me || !me.wd) return { status: 403, error: 'Send & Request is for Web Design students.' };
    return { me };
}

const zelleRoute = (handler) => async (req, res) => {
    try {
        const out = await withConnection(async (connection) => {
            await ensureTables(connection);
            await ensureZelleTable(connection);
            return handler(req, connection);
        });
        if (out.error) return res.status(out.status || 400).json({ error: out.error });
        res.json({ success: true, ...out.body });
    } catch (err) {
        console.error('[budget-game] send & request error:', err);
        res.status(500).json({ error: 'Something went wrong. Nothing was sent. Try again.' });
    }
};

// GET /student/budget-game/zelle?student_id= -- limit left today, requests
// waiting on me, my own requests, and recent payments both ways.
router.get('/student/budget-game/zelle', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    try {
        const out = await withConnection(async (connection) => {
            await ensureZelleTable(connection);
            const me = await zellePerson(connection, 'student_id', student_id);
            if (!me || !me.wd) return { eligible: false };
            const sent = await zelleSentToday(connection, me.id);
            const [rows] = await connection.execute(
                `SELECT z.id, z.from_id, z.to_id, z.amount, z.memo, z.kind, z.status, z.created_at, z.resolved_at,
                        CONCAT(f.first_name, ' ', LEFT(f.last_name, 1), '.') AS from_name,
                        CONCAT(t.first_name, ' ', LEFT(t.last_name, 1), '.') AS to_name
                   FROM budget_game_zelle z
                   LEFT JOIN students f ON f.student_id = z.from_id COLLATE utf8mb4_general_ci
                   LEFT JOIN students t ON t.student_id = z.to_id COLLATE utf8mb4_general_ci
                  WHERE (z.from_id = ? OR z.to_id = ?)
                    AND (z.status = 'pending' OR z.created_at >= NOW() - INTERVAL 30 DAY)
                  ORDER BY z.id DESC LIMIT 40`, [me.id, me.id]);
            const pick = r => ({ id: r.id, amount: Number(r.amount), memo: r.memo, status: r.status, created_at: r.created_at });
            return {
                eligible: true, limit: ZELLE_DAILY_LIMIT, sent_today: sent, left_today: round2(Math.max(0, ZELLE_DAILY_LIMIT - sent)),
                // someone asked ME for money
                asked_of_me: rows.filter(r => r.kind === 'request' && r.status === 'pending' && r.from_id === me.id).map(r => ({ ...pick(r), name: r.to_name })),
                // I asked someone for money (pending, and recent answers)
                my_requests: rows.filter(r => r.kind === 'request' && r.to_id === me.id).slice(0, 10).map(r => ({ ...pick(r), name: r.from_name })),
                recent: rows.filter(r => r.status === 'paid').slice(0, 10).map(r => ({ ...pick(r), direction: r.from_id === me.id ? 'out' : 'in', name: r.from_id === me.id ? r.to_name : r.from_name }))
            };
        });
        res.json(out);
    } catch (err) {
        console.error('[budget-game] send & request status error:', err);
        res.status(500).json({ error: 'Could not load Send & Request.' });
    }
});

// GET /student/budget-game/zelle/lookup?student_id=&username= -- the name to
// check before sending ("Jade M."), like Zelle showing who you're paying.
router.get('/student/budget-game/zelle/lookup', requireSelfOrStaff(), async (req, res) => {
    try {
        const out = await withConnection(async (connection) => {
            const me = await zellePerson(connection, 'student_id', req.query.student_id);
            if (!me || !me.wd) return { status: 403, error: 'Send & Request is for Web Design students.' };
            const r = await zelleOther(connection, me, req.query.username);
            return r.error ? { status: 404, error: r.error } : { name: r.other.name };
        });
        if (out.error) return res.status(out.status).json({ error: out.error });
        res.json(out);
    } catch (err) {
        console.error('[budget-game] lookup error:', err);
        res.status(500).json({ error: 'Could not look that up.' });
    }
});

// POST /student/budget-game/zelle/send -- { student_id, to_username, amount, memo, password }
router.post('/student/budget-game/zelle/send', requireSelfOrStaff(), zelleRoute(async (req, connection) => {
    const m = await zelleMe(req, connection); if (m.error) return m;
    const o = await zelleOther(connection, m.me, req.body.to_username); if (o.error) return { error: o.error };
    const a = zelleAmount(req.body.amount); if (a.error) return { error: a.error };
    const n = zelleMemo(req.body.memo); if (n.error) return { error: n.error };
    const pw = await zellePasswordOk(connection, m.me.id, req.body.password); if (pw) return pw;
    const moved = await zelleMove(connection, m.me, o.other, a.amt, n.memo, null);
    if (moved.error) return moved;
    return { body: { message: `Sent $${a.amt.toFixed(2)} to ${o.other.name}`, checking: moved.checking, left_today: moved.left } };
}));

// POST /student/budget-game/zelle/request -- { student_id, from_username, amount, memo }
router.post('/student/budget-game/zelle/request', requireSelfOrStaff(), zelleRoute(async (req, connection) => {
    const m = await zelleMe(req, connection); if (m.error) return m;
    const o = await zelleOther(connection, m.me, req.body.from_username); if (o.error) return { error: o.error };
    const a = zelleAmount(req.body.amount); if (a.error) return { error: a.error };
    const n = zelleMemo(req.body.memo); if (n.error) return { error: n.error };
    const [[open]] = await connection.execute(
        "SELECT COUNT(*) AS n FROM budget_game_zelle WHERE to_id = ? AND kind = 'request' AND status = 'pending'", [m.me.id]);
    if (Number(open.n) >= ZELLE_MAX_OPEN_REQUESTS) return { error: `You already have ${ZELLE_MAX_OPEN_REQUESTS} requests waiting. Cancel one, or wait for an answer.` };
    await connection.execute(
        "INSERT INTO budget_game_zelle (from_id, to_id, amount, memo, kind, status) VALUES (?, ?, ?, ?, 'request', 'pending')",
        [o.other.id, m.me.id, a.amt, n.memo]);
    return { body: { message: `Asked ${o.other.name} for $${a.amt.toFixed(2)}. They'll see it on their Paycheck page.` } };
}));

// POST /student/budget-game/zelle/pay -- { student_id, request_id, password }: pay a request someone sent me
router.post('/student/budget-game/zelle/pay', requireSelfOrStaff(), zelleRoute(async (req, connection) => {
    const m = await zelleMe(req, connection); if (m.error) return m;
    const [[r]] = await connection.execute(
        "SELECT * FROM budget_game_zelle WHERE id = ? AND from_id = ? AND kind = 'request'", [Number(req.body.request_id) || 0, m.me.id]);
    if (!r || r.status !== 'pending') return { error: 'That request was already paid, declined or canceled.' };
    const payee = await zellePerson(connection, 'student_id', r.to_id);
    if (!payee || !payee.wd) return { error: "That student isn't in Web Design anymore." };
    const pw = await zellePasswordOk(connection, m.me.id, req.body.password); if (pw) return pw;
    const moved = await zelleMove(connection, m.me, payee, Number(r.amount), r.memo, r.id);
    if (moved.error) return moved;
    return { body: { message: `Paid ${payee.name} $${Number(r.amount).toFixed(2)}`, checking: moved.checking, left_today: moved.left } };
}));

// POST /student/budget-game/zelle/decline -- { student_id, request_id }: say no to a request
// POST /student/budget-game/zelle/cancel  -- { student_id, request_id }: take back my own request
for (const [action, whoCol, status] of [['decline', 'from_id', 'declined'], ['cancel', 'to_id', 'canceled']]) {
    router.post(`/student/budget-game/zelle/${action}`, requireSelfOrStaff(), zelleRoute(async (req, connection) => {
        const m = await zelleMe(req, connection); if (m.error) return m;
        const [result] = await connection.execute(
            `UPDATE budget_game_zelle SET status = ?, resolved_at = NOW() WHERE id = ? AND ${whoCol} = ? AND kind = 'request' AND status = 'pending'`,
            [status, Number(req.body.request_id) || 0, m.me.id]);
        if (!result.affectedRows) return { error: 'That request was already paid, declined or canceled.' };
        return { body: { message: action === 'decline' ? 'Request declined.' : 'Request canceled.' } };
    }));
}

// GET /admin/budget-game/zelle -- every payment and request (teacher), newest first.
router.get('/admin/budget-game/zelle', requireStaff, async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await ensureZelleTable(connection);
            const [rows] = await connection.execute(
                `SELECT z.id, z.amount, z.memo, z.kind, z.status, z.created_at, z.resolved_at,
                        CONCAT(f.first_name, ' ', f.last_name) AS payer, f.section_id AS payer_section,
                        CONCAT(t.first_name, ' ', t.last_name) AS payee, t.section_id AS payee_section
                   FROM budget_game_zelle z
                   LEFT JOIN students f ON f.student_id = z.from_id COLLATE utf8mb4_general_ci
                   LEFT JOIN students t ON t.student_id = z.to_id COLLATE utf8mb4_general_ci
                  ORDER BY z.id DESC LIMIT 300`);
            return rows;
        });
        res.json({ rows, limit: ZELLE_DAILY_LIMIT });
    } catch (err) {
        console.error('[budget-game] admin send & request error:', err);
        res.status(500).json({ error: 'Could not load the Send & Request log.' });
    }
});

// ============================================================================
// WORKPLACE SCENARIOS (teacher 12/16/2026). Scenario text and outcomes:
// server/lib/workScenarios.js. About 1 in 3 visits to The Paycheck, a message
// pops up from a boss, coworker or customer. The student types what they'd
// say (not judged: they see how a professional might say it afterwards) and
// picks what they decide to do; the decision changes checking and their Boss
// Trust meter (0-100, everyone starts at 50). Closing it without answering
// keeps it waiting: it pops up again every visit until it's answered.
// ============================================================================
const WORK_CHANCE = 1 / 3;
// Money in the scenarios is play money x 15 since the real prices (12/31/2026: staying 2 extra hours =
// $105, time-and-a-half for a Web Developer), except a decision marked fixed: its story names the amount.
const WORK_MONEY_SCALE = 15;
const workMoney = d => (d.fixed ? d.money : d.money * WORK_MONEY_SCALE);
const WORK_MIN_WORDS = 12;
const WORK_BY_KEY = Object.fromEntries(WORK_SCENARIOS.map(w => [w.key, w]));
let workTableReady = false;
async function ensureWorkTable(connection) {
    if (workTableReady) return;
    await connection.execute('ALTER TABLE budget_game_state ADD COLUMN IF NOT EXISTS boss_trust INT NOT NULL DEFAULT 50');
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS budget_game_work_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        student_id VARCHAR(50) NOT NULL,
        scenario_key VARCHAR(40) NOT NULL,
        status VARCHAR(10) NOT NULL DEFAULT 'pending',
        response TEXT NULL,
        decision_key VARCHAR(40) NULL,
        money DECIMAL(10,2) NULL,
        trust_change INT NULL,
        trust_after INT NULL,
        shown_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        answered_at TIMESTAMP NULL DEFAULT NULL,
        KEY idx_student (student_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    workTableReady = true;
}

const workForStudent = (row) => {
    const w = WORK_BY_KEY[row.scenario_key];
    return w && { log_id: row.id, from: w.from, message: w.message, ask: w.ask, skill: w.skill, min_words: WORK_MIN_WORDS,
        decisions: w.decisions.map(d => ({ key: d.key, label: d.label })) };
};

// GET /student/budget-game/work-scenario?student_id=&visit=1 -- the waiting
// scenario, or (visit=1, about 1 in 3 page opens) a new one. Staff never get one.
router.get('/student/budget-game/work-scenario', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (isStaffSession(req)) return res.json({ scenario: null });
    try {
        const out = await withConnection(async (connection) => {
            await ensureTables(connection);
            await ensureWorkTable(connection);
            const [[state]] = await connection.execute('SELECT boss_trust FROM budget_game_state WHERE student_id = ?', [student_id]);
            if (!state) return { scenario: null };
            const [[waiting]] = await connection.execute(
                "SELECT id, scenario_key FROM budget_game_work_events WHERE student_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", [student_id]);
            if (waiting && WORK_BY_KEY[waiting.scenario_key]) return { scenario: workForStudent(waiting), boss_trust: Number(state.boss_trust) };
            if (req.query.visit !== '1' || Math.random() >= WORK_CHANCE) return { scenario: null, boss_trust: Number(state.boss_trust) };
            // A scenario they haven't answered yet; once they've seen them all, anything but their last 5.
            const [done] = await connection.execute(
                "SELECT scenario_key FROM budget_game_work_events WHERE student_id = ? AND status = 'answered' ORDER BY id DESC", [student_id]);
            const doneKeys = done.map(r => r.scenario_key);
            let pool = WORK_SCENARIOS.filter(w => !doneKeys.includes(w.key));
            if (!pool.length) pool = WORK_SCENARIOS.filter(w => !doneKeys.slice(0, 5).includes(w.key));
            const pick = pool[Math.floor(Math.random() * pool.length)];
            const [ins] = await connection.execute(
                'INSERT INTO budget_game_work_events (student_id, scenario_key) VALUES (?, ?)', [student_id, pick.key]);
            return { scenario: workForStudent({ id: ins.insertId, scenario_key: pick.key }), boss_trust: Number(state.boss_trust) };
        });
        res.json(out);
    } catch (err) {
        console.error('[budget-game] work scenario error:', err);
        res.json({ scenario: null });
    }
});

// POST /student/budget-game/work-scenario/answer -- { student_id, log_id, response, decision }
router.post('/student/budget-game/work-scenario/answer', requireSelfOrStaff(), async (req, res) => {
    const { student_id, log_id, decision } = req.body || {};
    if (isStaffSession(req)) return res.status(403).json({ error: 'Staff preview is read-only.' });
    const response = String(req.body?.response || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    const words = response ? response.split(' ').filter(w => /[a-z0-9]/i.test(w)).length : 0;
    if (words < WORK_MIN_WORDS) return res.status(400).json({ error: `Type at least ${WORK_MIN_WORDS} words: exactly what you would say. (You have ${words}.)` });
    try {
        const out = await withConnection(async (connection) => {
            await ensureWorkTable(connection);
            const [[row]] = await connection.execute(
                "SELECT * FROM budget_game_work_events WHERE id = ? AND student_id = ?", [Number(log_id) || 0, student_id]);
            if (!row || row.status !== 'pending') return { status: 400, body: { error: 'That message was already answered.' } };
            const w = WORK_BY_KEY[row.scenario_key];
            const d = w && w.decisions.find(x => x.key === decision);
            if (!d) return { status: 400, body: { error: 'Pick what you decide to do.' } };
            const money = workMoney(d);
            await connection.beginTransaction();
            try {
                const [[state]] = await connection.execute(
                    'SELECT checking_balance, boss_trust FROM budget_game_state WHERE student_id = ? FOR UPDATE', [student_id]);
                const [claim] = await connection.execute(
                    "UPDATE budget_game_work_events SET status = 'answered' WHERE id = ? AND status = 'pending'", [row.id]);
                if (!claim.affectedRows) { await connection.rollback(); return { status: 400, body: { error: 'That message was already answered.' } }; }
                const checking = round2(Number(state.checking_balance) + money);
                const trust = Math.max(0, Math.min(100, Number(state.boss_trust) + d.trust));
                await connection.execute('UPDATE budget_game_state SET checking_balance = ?, boss_trust = ? WHERE student_id = ?', [checking, trust, student_id]);
                await connection.execute(
                    'UPDATE budget_game_work_events SET response = ?, decision_key = ?, money = ?, trust_change = ?, trust_after = ?, answered_at = NOW() WHERE id = ?',
                    [response, d.key, money, trust - Number(state.boss_trust), trust, row.id]);
                await logTxn(connection, student_id, 'work_event', `At work (${w.from}): ${d.outcome}`, money, checking);
                await connection.commit();
                return { status: 200, body: { success: true, outcome: d.outcome, money, trust_change: trust - Number(state.boss_trust), boss_trust: trust,
                    said: response, pro: w.pro, tip: w.tip, skill: w.skill } };
            } catch (e) { await connection.rollback().catch(() => {}); throw e; }
        });
        res.status(out.status).json(out.body);
    } catch (err) {
        console.error('[budget-game] work answer error:', err);
        res.status(500).json({ error: 'Could not save your answer. Try again.' });
    }
});

// GET /admin/budget-game/work-scenarios -- what students said and decided (teacher), newest first.
router.get('/admin/budget-game/work-scenarios', requireStaff, async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await ensureWorkTable(connection);
            const [rows] = await connection.execute(
                `SELECT e.id, e.scenario_key, e.response, e.decision_key, e.money, e.trust_change, e.trust_after, e.answered_at,
                        CONCAT(s.first_name, ' ', s.last_name) AS student, s.section_id
                   FROM budget_game_work_events e
                   LEFT JOIN students s ON s.student_id = e.student_id
                  WHERE e.status = 'answered'
                  ORDER BY e.answered_at DESC LIMIT 300`);
            return rows.map(r => {
                const w = WORK_BY_KEY[r.scenario_key];
                return { ...r, skill: w?.skill || '', message: w?.message || r.scenario_key,
                    decision: w?.decisions.find(d => d.key === r.decision_key)?.label || r.decision_key };
            });
        });
        res.json({ rows });
    } catch (err) {
        console.error('[budget-game] admin work scenarios error:', err);
        res.status(500).json({ error: 'Could not load the workplace scenario answers.' });
    }
});

module.exports = router;
