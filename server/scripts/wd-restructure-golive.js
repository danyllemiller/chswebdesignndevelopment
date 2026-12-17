#!/usr/bin/env node
// One-time go-live step for the Web Design 8 + 8 restructure (teacher 12/15/2026).
// Shown chapter numbers come from js/wd-chapters.js; internal ids (Ch7-Exam, ch7_lab1, ch7.json,
// wd_questions.chapter_number) never change. This moves the database and notebook files to match:
//   1. Gradebook titles: "Ch7 Exam" -> "Ch10 Exam", "Chapter 9: ..." -> "Chapter 8: ..." (WD courses only)
//   2. Courses: JS Intro (internal 9) -> Web Design I; Advanced CSS (internal 7) -> Web Design II
//      (exams + chapter_projects rows), so each class's gradebook shows the chapters it now takes.
//   3. Review games: the-brains-intro-to-javascript -> Web Design 1, the-style-advanced-css-layout -> Web Design 2
//   4. Guided Notebook files (/var/lib/chs-guided-notebook/chN.json): `course` field and "Chapter N" text
//   5. Agenda chapter labels (agenda_content, wd1 + wd2): "Chapter 9: The Brains · Day 2 of 8" ->
//      "Chapter 8: The "Brains" (JS Intro) · Day 2 of 8". Jotability keeps a unit's existing label on
//      later sends, so this is what the daily agenda shows from now on.
//
// RUN ONLY AFTER the fall Semester Archive is built (spring-semester go-live), so fall grades are saved
// under the course they were earned in.
//
// Dry run (default) prints every change. Back up first, then apply:
//   sudo mysqldump chs_gradebook exams chapter_projects review_questions agenda_content > ~/restructure_bak_$(date +%Y%m%d).sql
//   sudo cp -a /var/lib/chs-guided-notebook /var/lib/chs-guided-notebook.bak-restructure
//   sudo node server/scripts/wd-restructure-golive.js            # dry run
//   sudo node server/scripts/wd-restructure-golive.js --apply    # write
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const fs = require('fs');
const { withConnection } = require('../db');
const W = require('../lib/wdChapters');

const APPLY = process.argv.includes('--apply');
const WD1 = '05254G1S', WD2 = '05254G2S';
const WD_COURSES = [WD1, WD2, '05254ES'];
const NB_DIR = '/var/lib/chs-guided-notebook';

// Internal id of an exam row, from its id: Ch7-Exam, Ch7 Pre-Scale, ch7_lab1, AS-NB-ch20-d3, AS-ch7_milestone
function internalId(examId) {
    const m = /^(?:AS-NB-)?ch(\d+)[-_ ]/i.exec(examId) || /^AS-ch(\d+)_/i.exec(examId) || /^Ch(\d+)[-_ ]/.exec(examId);
    return m ? Number(m[1]) : null;
}
// Renumber only mentions of THIS chapter (titles like "Milestones 7-9" keep their numbers).
// Old 14 and 15 are the two parts of Chapter 16 until they share one test: "Ch16a" / "Ch16b".
function renumberTitle(title, id) {
    const c = W.fromId(id);
    const n = c ? `${c.num}${c.part ? (c.part === 1 ? 'a' : 'b') : ''}` : id;
    if (String(n) === String(id)) return title;
    return String(title)
        .replace(new RegExp(`\\b(Ch\\.?\\s?|Chapter\\s)${id}\\b`, 'g'), (m, p) => p + n);
}
// Notebook day text: every WD "Chapter N" / "Ch N" mention, old number -> new number.
function renumberText(s) {
    return String(s).replace(/(?<![\w/#-])(Chapters?|Ch\.?)(\s+)(\d{1,2})(?![\w-])/g, (m, w, sp, k) => {
        const c = W.fromId(Number(k)); return c ? w + sp + c.num : m;
    });
}
function walk(v) {
    if (typeof v === 'string') return renumberText(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = walk(v[k]); return o; }
    return v;
}

(async () => {
    const log = [];
    await withConnection(async (conn) => {
        // 1 + 2: exams
        const [exams] = await conn.query(`SELECT exam_id, title, course_id FROM exams WHERE course_id IN (?)`, [WD_COURSES]);
        for (const e of exams) {
            const id = internalId(e.exam_id);
            if (id === null || !W.fromId(id)) continue;
            const newTitle = renumberTitle(e.title || '', id);
            let newCourse = e.course_id;
            if (e.course_id !== '05254ES') newCourse = W.fromId(id).year === 1 ? WD1 : WD2;
            if (newTitle !== e.title || newCourse !== e.course_id) {
                log.push(`exams ${e.exam_id}: "${e.title}" -> "${newTitle}"${newCourse !== e.course_id ? `, course ${e.course_id} -> ${newCourse}` : ''}`);
                if (APPLY) await conn.execute('UPDATE exams SET title = ?, course_id = ? WHERE exam_id = ?', [newTitle, newCourse, e.exam_id]);
            }
        }
        // 2: chapter_projects
        const [cps] = await conn.query(`SELECT id, chapter_id, chapter_title, course_id FROM chapter_projects WHERE course_id IN (?, ?)`, [WD1, WD2]);
        for (const r of cps) {
            const m = /^CH0*(\d+)$/i.exec(r.chapter_id || ''); if (!m) continue;
            const id = Number(m[1]); const c = W.fromId(id); if (!c) continue;
            const t = renumberTitle(r.chapter_title || '', id);
            const course = c.year === 1 ? WD1 : WD2;
            if (t !== r.chapter_title || course !== r.course_id) {
                log.push(`chapter_projects ${r.chapter_id}: "${r.chapter_title}" -> "${t}"${course !== r.course_id ? `, course ${r.course_id} -> ${course}` : ''}`);
                if (APPLY) await conn.execute('UPDATE chapter_projects SET chapter_title = ?, course_id = ? WHERE id = ?', [t, course, r.id]);
            }
        }
        // 3: review games
        for (const [slug, grade] of [['the-brains-intro-to-javascript', 'Web Design 1'], ['the-style-advanced-css-layout', 'Web Design 2']]) {
            const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM review_questions WHERE chapter = ? AND grade <> ?', [slug, grade]);
            if (n) {
                log.push(`review_questions ${slug}: ${n} rows -> ${grade}`);
                if (APPLY) await conn.execute('UPDATE review_questions SET grade = ? WHERE chapter = ?', [grade, slug]);
            }
        }
        // 5: agenda chapter labels (only the part before " · ")
        const [ags] = await conn.query("SELECT course, block_num, content FROM agenda_content WHERE course IN ('wd1', 'wd2')");
        for (const r of ags) {
            let c; try { c = typeof r.content === 'string' ? JSON.parse(r.content) : r.content; } catch (e) { continue; }
            const label = String((c && c.chapterLabel) || '');
            const parts = label.split(' · '), head = parts[0].trim();
            const ch = W.fromLabel(head);
            if (!ch) continue;
            const shown = Number((/^Chapter\s+(\d+)/i.exec(head) || [])[1]);
            const sameNum = shown === ch.num && !(ch.part && !/part/i.test(head));   // same number: keep the head as written
            if (!sameNum) parts[0] = W.agendaLabel(ch.id);
            // The day part ("Ch 13 class 1 · part 1 of 2") comes from the Jotability lesson label, and those
            // were renumbered to the new chapters on 12/17, so it is left exactly as Jotability sent it.
            if (parts.join(' · ') === label) continue;
            c.chapterLabel = parts.join(' · ');
            log.push(`agenda ${r.course} block ${r.block_num}: "${label}" -> "${c.chapterLabel}"`);
            if (APPLY) await conn.execute('UPDATE agenda_content SET content = ? WHERE course = ? AND block_num = ?', [JSON.stringify(c), r.course, r.block_num]);
        }
    });
    // 4: guided notebook files
    let files = [];
    try { files = fs.readdirSync(NB_DIR).filter(f => /^ch\d+\.json$/.test(f)); } catch (e) { log.push(`(no ${NB_DIR} here: skipped notebook files)`); }
    for (const f of files) {
        const p = path.join(NB_DIR, f);
        const d = JSON.parse(fs.readFileSync(p, 'utf8'));
        const c = W.fromId(Number(d.chapter));
        if (!c) continue;
        const out = walk(d);
        out.chapter = d.chapter;                       // internal id stays
        if (d.course === 'WD1' || d.course === 'WD2') out.course = c.year === 1 ? 'WD1' : 'WD2';
        const before = JSON.stringify(d), after = JSON.stringify(out);
        if (before !== after) {
            const textChanges = (before.match(/(Chapters?|Ch\.?)\s+\d{1,2}/g) || []).length;
            log.push(`notebook ${f}: course ${d.course} -> ${out.course}; ${textChanges} chapter mentions checked`);
            if (APPLY) fs.writeFileSync(p, JSON.stringify(out, null, 2));
        }
    }
    console.log(log.join('\n') || 'Nothing to change.');
    console.log(APPLY ? `\nAPPLIED ${log.length} changes.` : `\nDRY RUN: ${log.length} changes. Re-run with --apply to write.`);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
