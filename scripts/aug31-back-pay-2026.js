// Aug 31 back pay (teacher 12/6): payroll run 9 (8/16-8/31) ran at 8:19 AM on 8/31, before B2
// clocked out, so that day's B2 shifts were never claimed or paid. Pay them as one
// "Aug 31 Back Pay" line on the 12/1-12/15 paycheck (pay date 12/15), through pay_extras.
//   node aug31-back-pay-2026.js <appDir> plan    -> show who gets what, change nothing
//   node aug31-back-pay-2026.js <appDir> apply   -> add the pay_extras rows (skips anyone who already has one)
// Uses the payroll's own math (computePayrollForPeriod on 8/31 alone, no ownRunId, so only
// unclaimed shifts count): the rate each student had on 8/31 and the normal on-time bonus rule.
// Web Design courses only; archived students aren't on the 12/15 paycheck, so they're listed, not paid.
const [appDir, mode = 'plan'] = process.argv.slice(2);
process.chdir(appDir);
const { withConnection } = require(`${appDir}/server/db`);
const paystubs = require(`${appDir}/server/routes/paystubs`);
const LABEL = 'Aug 31 Back Pay', PAY_ON = '2026-12-15', DAY = '2026-08-31', BONUS = 5;

(async () => {
  await new Promise(r => setTimeout(r, 1500));   // let ensurePaystubTables finish
  await withConnection(async c => {
    const [[{ db }]] = await c.query('SELECT DATABASE() AS db');
    console.log(`database: ${db} | mode: ${mode}`);
    const [courses] = await c.query("SELECT course_id FROM courses WHERE course_name LIKE 'WEB DESIGN%' AND course_id NOT LIKE 'TEST-%'");
    const rows = (await paystubs.computePayrollForPeriod(c, { period_start: DAY, period_end: DAY, course_ids: courses.map(x => x.course_id) }))
      .filter(r => r.shifts > 0);
    const [have] = await c.query('SELECT student_id FROM pay_extras WHERE label = ?', [LABEL]);
    const already = new Set(have.map(r => r.student_id));

    const list = rows.map(r => {
      const pay = r.earnings_lines.reduce((s, l) => s + l.hours * l.rate, 0);
      const mins = Math.round(r.earnings_lines.reduce((s, l) => s + l.hours, 0) * 60);
      const rate = r.earnings_lines.map(l => `$${Number(l.rate).toFixed(2)}`).join('/');
      return { r, mins, rate, amount: Number((pay + r.bonus_count * BONUS).toFixed(2)) };
    }).filter(x => x.amount > 0);
    let total = 0;
    for (const x of list) {
      total += x.amount;
      console.log(`${(x.r.first_name + ' ' + x.r.last_name + ' (' + x.r.section_id + ')').padEnd(34)} ${x.mins} min at ${x.rate}/hr + ${x.r.bonus_count} on-time bonus  = $${x.amount.toFixed(2)}  shifts ${x.r.timesheet_ids.join(',')}${already.has(x.r.student_id) ? '  (already added)' : ''}`);
    }
    console.log(`\n${list.length} students, $${total.toFixed(2)} gross`);

    const [left] = await c.query(
      `SELECT t.id, s.first_name, s.last_name, s.section_id, s.archived FROM timesheets t JOIN students s ON s.student_id = t.student_id
       WHERE t.date = ? AND t.paid_run_id IS NULL AND t.clock_out IS NOT NULL AND REPLACE(UPPER(t.section_id), 'AS-', '') IN ('A1', 'B2')
         AND t.student_id NOT IN (${list.length ? list.map(() => '?').join(',') : "''"})`, [DAY, ...list.map(x => x.r.student_id)]);
    if (left.length) console.log('not paid (not on the 12/15 paycheck):', left.map(t => `${t.first_name} ${t.last_name} (${t.section_id}${t.archived ? ', archived' : ''}) shift ${t.id}`).join('; '));

    if (mode === 'apply') {
      let added = 0;
      for (const x of list) {
        if (already.has(x.r.student_id)) continue;
        await c.execute(
          'INSERT INTO pay_extras (student_id, label, amount, pay_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?)',
          [x.r.student_id, LABEL, x.amount.toFixed(2), PAY_ON,
           `Back pay: 8/31 shift ${x.r.timesheet_ids.join(',')} (${x.mins} min + ${x.r.bonus_count} on-time bonus) was never paid; run 9 ran at 8:19 AM 8/31, before B2 clocked out. Teacher 12/6: add it to the 12/15 check. The shift itself stays unclaimed (paid_run_id NULL): never re-run run 9.`,
           'teacher 12/6']);
        added++;
      }
      console.log(`added ${added} ${LABEL} rows (pay on the paycheck for the period ending ${PAY_ON})`);
    }
  });
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
