// server/lib/payRate.js
// A student's pay: their title is students.role_id, and their hourly rate is
// that title's pay_roles rate UNLESS a raise gave them their own
// (student_role_history.hourly_rate). Raises come from the finals-week
// Performance Review (teacher 2026-12-04: an overall 3 or 4 = +15%, 2 = same,
// 0 or 1 = back to Intern), so two Web Developers can earn different rates.
//
// student_role_history stays payroll's date-aware source of truth: each row
// is "from this date on, this title at this rate" (rate NULL = the title's
// normal rate). Payroll prices every shift from the row in effect that day
// (server/routes/paystubs.js), so a raise never reprices earlier shifts.
let ready = false;
async function ensureRateColumn(connection) {
    if (ready) return;
    const [cols] = await connection.execute(`SHOW COLUMNS FROM student_role_history LIKE 'hourly_rate'`);
    if (cols.length === 0) {
        await connection.execute(`ALTER TABLE student_role_history ADD COLUMN hourly_rate DECIMAL(8,2) NULL DEFAULT NULL`);
    }
    ready = true;
}

// SQL for a student's rate today, for queries that join students AS <s> to
// pay_roles AS <r> on s.role_id: the latest history row for their current
// title that's already in effect, else the title's rate.
function currentRateSql(s = 's', r = 'r') {
    return `COALESCE((SELECT h.hourly_rate FROM student_role_history h
                      WHERE h.student_id = ${s}.student_id AND h.role_id = ${s}.role_id AND h.effective_date <= CURDATE()
                      ORDER BY h.effective_date DESC, h.id DESC LIMIT 1), ${r}.hourly_rate)`;
}

// { role_id, title, role_rate, rate, raised } for one student today.
async function currentPay(connection, studentId) {
    await ensureRateColumn(connection);
    const [[row]] = await connection.execute(
        `SELECT s.role_id, r.title, r.hourly_rate AS role_rate, ${currentRateSql('s', 'r')} AS rate
         FROM students s LEFT JOIN pay_roles r ON r.id = s.role_id WHERE s.student_id = ?`, [String(studentId)]);
    if (!row || !row.role_id) return null;
    const rate = Number(row.rate), roleRate = Number(row.role_rate);
    return { role_id: row.role_id, title: row.title, role_rate: roleRate, rate, raised: Math.abs(rate - roleRate) >= 0.005 };
}

// Change a student's title and/or rate from a date on. rate null = the
// title's normal rate. Returns the new history row's id.
// A student with no history row before that date first gets one for the title
// they have now (as payroll's one-time backfill did), or payroll would price
// their earlier shifts at the new rate (resolveRoleForDate falls back to the
// first row).
const HISTORY_BASELINE_DATE = '2026-07-01';
async function setPay(connection, studentId, roleId, effectiveDate, rate = null) {
    await ensureRateColumn(connection);
    const [[before]] = await connection.execute(
        'SELECT COUNT(*) AS n FROM student_role_history WHERE student_id = ? AND effective_date < ?', [String(studentId), effectiveDate]);
    if (Number(before.n) === 0) {
        const [[st]] = await connection.execute('SELECT role_id FROM students WHERE student_id = ?', [String(studentId)]);
        if (st && st.role_id) {
            await connection.execute('INSERT INTO student_role_history (student_id, role_id, effective_date) VALUES (?, ?, ?)',
                [String(studentId), st.role_id, HISTORY_BASELINE_DATE]);
        }
    }
    await connection.execute('UPDATE students SET role_id = ? WHERE student_id = ?', [roleId, String(studentId)]);
    const [res] = await connection.execute(
        'INSERT INTO student_role_history (student_id, role_id, effective_date, hourly_rate) VALUES (?, ?, ?, ?)',
        [String(studentId), roleId, effectiveDate, rate === null || rate === undefined ? null : Number(rate).toFixed(2)]);
    return res.insertId;
}

const money = n => `$${Number(n).toFixed(2)}`;

module.exports = { ensureRateColumn, currentRateSql, currentPay, setPay, money };
