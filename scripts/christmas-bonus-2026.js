// Christmas Bonus (teacher 12/4): pay back every on-time bonus the Aug-Nov paychecks never paid,
// as one "Christmas Bonus" line on the 12/1-12/15 paycheck (pay date 12/15).
//   node scripts/christmas-bonus-2026.js <appDir> plan    -> show who gets what, change nothing
//   node scripts/christmas-bonus-2026.js <appDir> apply   -> add the pay_extras rows (skips anyone who already has one)
// Counts only Web Design shifts (A1/B2, AS- included) that a past paycheck actually paid
// (timesheets.paid_run_id), so nothing is paid twice and CS shifts never count.
const [appDir, mode = 'plan'] = process.argv.slice(2);
process.chdir(appDir);
const { withConnection } = require(`${appDir}/server/db`);
const paystubs = require(`${appDir}/server/routes/paystubs`);
const LABEL = 'Christmas Bonus', PAY_ON = '2026-12-15', RATE = 5;

(async () => {
  await new Promise(r => setTimeout(r, 1500));   // let ensurePaystubTables finish (pay_extras)
  await withConnection(async c => {
    const [[{ db }]] = await c.query('SELECT DATABASE() AS db');
    console.log(`database: ${db} | mode: ${mode}`);

    const [runs] = await c.query("SELECT id, DATE_FORMAT(period_end, '%Y-%m-%d') AS pe FROM payroll_runs WHERE period_end < '2026-12-01' ORDER BY id");
    const [shifts] = await c.query(
      `SELECT t.* FROM timesheets t JOIN students s ON s.student_id = t.student_id
       WHERE t.paid_run_id IN (${runs.map(() => '?').join(',')})
         AND REPLACE(UPPER(t.section_id), 'AS-', '') IN ('A1', 'B2')
         AND COALESCE(s.section_id, '') NOT LIKE 'DEMO-%'`, runs.map(r => r.id));
    const bonusFor = await paystubs.makeBonusCounter(c, shifts);
    const earned = new Map();
    for (const t of shifts) earned.set(t.student_id, (earned.get(t.student_id) || 0) + bonusFor(t));
    const [paidRows] = await c.query(
      `SELECT student_id, SUM(bonus_count) AS n FROM student_paystubs WHERE payroll_run_id IN (${runs.map(() => '?').join(',')}) GROUP BY student_id`, runs.map(r => r.id));
    const paid = new Map(paidRows.map(r => [r.student_id, Number(r.n)]));

    // Who will be on the 12/1-12/15 paycheck: same courses the automatic payroll uses.
    const [courses] = await c.query("SELECT course_id FROM courses WHERE course_name LIKE 'WEB DESIGN%' AND course_id NOT LIKE 'TEST-%'");
    const onCheck = await paystubs.computePayrollForPeriod(c, { period_start: '2026-12-01', period_end: '2026-12-15', course_ids: courses.map(x => x.course_id) });
    const names = new Map(onCheck.map(s => [s.student_id, `${s.first_name} ${s.last_name} (${s.section_id})`]));

    const [have] = await c.query('SELECT student_id FROM pay_extras WHERE label = ?', [LABEL]);
    const already = new Set(have.map(r => r.student_id));

    const list = [], notOnCheck = [];
    for (const [sid, n] of earned) {
      const owed = n - (paid.get(sid) || 0);
      if (owed <= 0) continue;
      if (!names.has(sid)) { notOnCheck.push({ sid, owed }); continue; }
      list.push({ sid, name: names.get(sid), owed, amount: owed * RATE });
    }
    list.sort((a, b) => b.amount - a.amount);
    let total = 0;
    for (const s of list) { total += s.amount; console.log(`${s.name.padEnd(36)} ${String(s.owed).padStart(4)} bonuses  $${s.amount.toFixed(2)}${already.has(s.sid) ? '  (already added)' : ''}`); }
    console.log(`\n${list.length} students, ${list.reduce((a, s) => a + s.owed, 0)} bonuses, $${total.toFixed(2)} gross (about $${(total * (1 - 0.1765)).toFixed(2)} net)`);
    if (notOnCheck.length) {
      const [rows] = await c.query(`SELECT student_id, first_name, last_name, section_id, archived FROM students WHERE student_id IN (${notOnCheck.map(() => '?').join(',')})`, notOnCheck.map(s => s.sid));
      const by = new Map(rows.map(r => [r.student_id, r]));
      console.log(`not on the 12/15 paycheck (not paid): ${notOnCheck.map(s => { const r = by.get(s.sid) || {}; return `${r.first_name} ${r.last_name} (${r.section_id}${r.archived ? ', archived' : ''}) ${s.owed}`; }).join('; ')}`);
    }

    if (mode === 'apply') {
      let added = 0;
      for (const s of list) {
        if (already.has(s.sid)) continue;
        await c.execute(
          'INSERT INTO pay_extras (student_id, label, amount, pay_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?)',
          [s.sid, LABEL, s.amount.toFixed(2), PAY_ON,
           `Back pay: ${s.owed} on-time bonuses ($5 each) the Aug-Nov paychecks never paid (bonus fixed 12/4, 6242b7d3). Teacher 12/4: pay it, labeled a Christmas bonus.`,
           'teacher 12/4']);
        added++;
      }
      console.log(`added ${added} Christmas Bonus rows (pay on the paycheck for the period ending ${PAY_ON})`);
    }
  });
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
