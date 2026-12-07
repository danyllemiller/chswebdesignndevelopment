// Retake Study Worksheet grades, catch-up (teacher 2026-12-07). The notebook save route grades the
// worksheet on every save (server/lib/retakeStudy.js); this scores pages that were saved before that
// went live, using exactly the same rules (10 pts per chapter part, only students under 80% on that
// chapter's test or who haven't taken it, short answers need 3+ words, blank parts never written as 0).
//   node retake-study-sync.js <appDir> plan    -> show each student's scores, change nothing
//   node retake-study-sync.js <appDir> apply   -> write them to the gradebook
// Safe to re-run: unchanged scores and EX are left alone.
const fs = require('fs'), path = require('path');
const [appDir, mode = 'plan'] = process.argv.slice(2);
process.chdir(appDir);
const { withConnection } = require(`${appDir}/server/db`);
const { resolveCourseId } = require(`${appDir}/server/helpers`);
const rs = require(`${appDir}/server/lib/retakeStudy`);
const dir = process.env.GUIDED_NOTEBOOK_DIR || '/var/lib/chs-guided-notebook';
const chapter = JSON.parse(fs.readFileSync(path.join(dir, `ch${rs.PAGE.chapter}.json`), 'utf8'));
const day = chapter.days.find(d => d.day === rs.PAGE.day);

(async () => {
  await withConnection(async c => {
    const [[{ db }]] = await c.query('SELECT DATABASE() AS db');
    console.log(`database: ${db} | mode: ${mode}`);
    // (looked up one at a time: the two tables' student_id columns use different collations)
    const [saved] = await c.query('SELECT student_id, data_json FROM guided_notebook_responses WHERE chapter_id = ? AND day = ?',
      [rs.PAGE.chapter, rs.PAGE.day]);
    const rows = [];
    for (const g of saved) {
      const [[s]] = await c.execute('SELECT first_name, last_name, section_id FROM students WHERE student_id = ?', [String(g.student_id)]);
      if (s) rows.push({ ...g, ...s });
    }
    rows.sort((a, b) => String(a.section_id).localeCompare(b.section_id) || String(a.last_name).localeCompare(b.last_name));
    let wrote = 0;
    for (const r of rows) {
      if ((await resolveCourseId(c, r.section_id)) !== '05254G1S') continue;
      let data; try { data = JSON.parse(r.data_json); } catch (e) { continue; }
      const cells = [];
      for (const part of rs.PARTS) {
        const score = rs.partScore(day, data, part.prefix);
        const [[mine]] = await c.execute('SELECT score FROM responses WHERE student_id = ? AND exam_id = ?', [r.student_id, part.examId]);
        const eligible = mine ? true : await rs.needsRetake(c, r.student_id, part.testId);
        cells.push(`${part.examId.slice(0, 3)} ${!eligible ? '80%+ (not graded)' : score > 0 ? score + '/10' : 'blank'}${mine ? ' (has ' + mine.score + ')' : ''}`);
      }
      if (cells.every(x => /not graded|blank/.test(x) && !/has/.test(x))) continue;
      console.log(`${(r.first_name + ' ' + r.last_name + ' (' + r.section_id + ')').padEnd(36)} ${cells.join(' | ')}`);
      if (mode === 'apply') {
        const changed = await rs.syncRetakeStudy(c, r.student_id, chapter, rs.PAGE.day, data);
        if (changed.length) { wrote += changed.length; console.log(`    wrote ${changed.join(', ')}`); }
      }
    }
    console.log(`\n${rows.length} saved Day ${rs.PAGE.day} pages checked${mode === 'apply' ? `, ${wrote} grades written` : ' (plan only, nothing written)'}`);
  });
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
