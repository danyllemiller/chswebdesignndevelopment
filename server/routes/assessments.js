const express = require('express');
const WD_CH = require('../lib/wdChapters');
const router = express.Router();
const { withConnection } = require('../db');
const { sanitizeNotebookHtml } = require('../sanitizeNotebookHtml');
const { resolveCourseId, isStaffSession, requireSelfOrStaff, requireLogin } = require('../helpers');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const EXAM_PROGRESS_DDL = `CREATE TABLE IF NOT EXISTS exam_progress (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(100) NOT NULL,
    exam_id VARCHAR(200) NOT NULL,
    progress_json MEDIUMTEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_progress (student_id, exam_id)
)`;

const RUBRICS_DDL = `CREATE TABLE IF NOT EXISTS rubrics (
    id VARCHAR(100) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    course VARCHAR(100),
    enable_self_grade TINYINT(1) DEFAULT 0,
    enable_peer_grade TINYINT(1) DEFAULT 0,
    criteria_json TEXT,
    total_points INT DEFAULT 0,
    last_updated BIGINT
)`;

const REVIEW_QUESTIONS_DDL = `CREATE TABLE IF NOT EXISTS review_questions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    chapter VARCHAR(200),
    grade VARCHAR(100),
    cat VARCHAR(100),
    val INT,
    q TEXT NOT NULL,
    a VARCHAR(1000),
    d JSON,
    INDEX idx_chapter (chapter),
    INDEX idx_grade (grade)
)`;

// --- SELF-ASSESSMENTS ---
router.get('/student/self-assessments', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    try {
        const rows = await withConnection((connection) => connection.execute(
            'SELECT * FROM self_assessments WHERE student_id = ?', [student_id]
        ).then(([rows]) => rows));
        res.json({ assessments: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch assessments' }); }
});

router.post('/student/save-self-assessment', requireSelfOrStaff(), async (req, res) => {
    const { student_id, chapter_id, level } = req.body;
    try {
        await withConnection((connection) => connection.execute(
            'INSERT INTO self_assessments (student_id, chapter_id, level) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE level = VALUES(level)',
            [student_id, chapter_id, level]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save assessment' }); }
});

// --- TURN-INS ---
router.post('/student/submit-turnin', requireSelfOrStaff(), async (req, res) => {
    const { student_id, assignment_name, note } = req.body;
    try {
        await withConnection((connection) => connection.execute(
            'INSERT INTO turnins (student_id, assignment_name, note, timestamp) VALUES (?, ?, ?, NOW())',
            [student_id, assignment_name, note]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save turn-in' }); }
});

// --- STUDENT PROFILE ---
// course_id/course_name are included alongside the rest of the profile so
// js/auth-guard.js can use this same route to refresh a stale cached
// session after an admin moves a student to a different period -- without
// these two fields, a refresh would lose the one piece getCourseGroup()
// actually prefers (course_name), making a "fix" here worse than the stale
// cache it's replacing. Mirrors the exact join /api/login uses at sign-in.
router.get('/student/profile', async (req, res) => {
    const { username } = req.query;
    if (!username) return res.status(400).json({ error: 'username is required' });
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.username && sessionUser.username.toLowerCase() === String(username).toLowerCase();
    if (!isSelf && !isStaffSession(req)) return res.status(401).json({ error: 'Not authorized.' });
    try {
        const rows = await withConnection((connection) => connection.execute(
            `SELECT s.student_id, s.first_name, s.last_name, s.section_id, s.username, s.role,
                    cs.course_id, c.course_name
             FROM students s
             LEFT JOIN class_sections cs ON cs.section_id = s.section_id
             LEFT JOIN courses c ON c.course_id = cs.course_id
             WHERE s.username = ?`,
            [username.toLowerCase()]
        ).then(([rows]) => rows));
        if (rows.length === 0) return res.status(404).json({ error: 'Student not found' });
        res.json(rows[0]);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch student profile' }); }
});

// --- HELP REQUEST ---
router.post('/student/help-request', requireSelfOrStaff(), async (req, res) => {
    const { student_id, requested } = req.body;
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    try {
        await withConnection(async (connection) => {
            await connection.execute(
                'ALTER TABLE students ADD COLUMN IF NOT EXISTS help_requested TINYINT(1) DEFAULT 0'
            );
            await connection.execute(
                'UPDATE students SET help_requested = ? WHERE student_id = ?',
                [requested ? 1 : 0, student_id]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to update help request' }); }
});

// --- CS EXAM QUESTIONS ---
router.get('/cs-exam-questions', requireLogin, async (req, res) => {
    const { unit } = req.query;
    let unitNum = 0;
    let examIds = [];

    if (unit === 'a' || unit === 'A') {
        examIds = ['cs-unit-a', 'cs-u-a-exam', 'cs-unit-0', 'cs-u0-exam', 'unit-0', 'unit-a', 'Unit0-Exam'];
        unitNum = 0;
    } else if (unit === 'final') {
        // The shared CS Final (CFA given with the other CS teacher): one fixed
        // 100-question bank, tagged with each question's real chapter so the
        // study guide still works. exams/cs-final-exam.html shuffles it.
        examIds = ['Final-Exam'];
        unitNum = 9;
    } else {
        const parsed = parseInt(unit, 10);
        if (isNaN(parsed) || parsed < 0 || parsed > 8)
            return res.status(400).json({ error: 'Valid unit number (0-8) or "a" required' });
        unitNum = parsed;
        // `Unit{N}-Exam` is the real, live exam_id every other part of the
        // gradebook (prerequisite gate, retake clearance, the exams table
        // itself) already uses for this unit's graded test -- the question
        // bank has to be tagged with that same id, not a separate
        // never-actually-used naming scheme, or a real unit exam can have
        // its grading row exist while still returning zero questions.
        examIds = [`Unit${unitNum}-Exam`, `cs-unit-${unitNum}`, `cs-u${unitNum}-exam`, `unit-${unitNum}`];
    }

    try {
        const questions = await withConnection(async (connection) => {
        let questions = [];

        if (examIds.length > 0) {
            const placeholders = examIds.map(() => '?').join(', ');
            const [rows] = await connection.execute(
                `SELECT question_id AS id, question_text AS question,
                        option_a, option_b, option_c, option_d,
                        correct_answer AS answer, study_hint AS hint, chapter_number AS chapter
                 FROM questions WHERE exam_id IN (${placeholders})
                 ORDER BY chapter_number, RAND()`,
                examIds
            );
            questions = rows.map(row => ({
                id: row.id, question: row.question,
                options: [row.option_a, row.option_b, row.option_c, row.option_d].filter(o => o !== null && o !== ''),
                answer: row.answer, hint: row.hint || '',
                chapter: row.chapter !== null ? row.chapter : unitNum
            }));
        }

        if (questions.length === 0 && unit !== 'final') {
            const [fallbackRows] = await connection.execute(
                `SELECT question_id AS id, question_text AS question,
                        option_a, option_b, option_c, option_d,
                        correct_answer AS answer, study_hint AS hint, chapter_number AS chapter
                 FROM questions WHERE chapter_number = ? AND (exam_id IS NULL OR exam_id <> 'Final-Exam')
                 ORDER BY RAND()`,
                [unitNum]
            );
            questions = fallbackRows.map(row => ({
                id: row.id, question: row.question,
                options: [row.option_a, row.option_b, row.option_c, row.option_d].filter(o => o !== null && o !== ''),
                answer: row.answer, hint: row.hint || '',
                chapter: row.chapter !== null ? row.chapter : unitNum
            }));
        }

        return questions;
        });
        res.json({ unit: unitNum, count: questions.length, questions });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch exam questions' }); }
});

// --- CS STUDY GUIDE (unit tests + cumulative Final) ---
// A student who fails a unit test OR the cumulative final (<80%) gets a
// personalized list of which real chapters to review, grounded in the
// actual course map/worksheet bank -- not a generic "study more" message.
// chapter_tally comes from the client's own grading loop (examLogicCS.js
// already knows which questions each student got wrong, and each question
// already carries its real chapter_number via /cs-exam-questions' `chapter`
// field), so this only has to turn "which chapters were weak"
// into "here's what to actually go do about it."
const STUDY_GUIDE_DDL = `CREATE TABLE IF NOT EXISTS study_guides (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    overall_pct DECIMAL(5,2) NOT NULL,
    guide_json LONGTEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_student_guide (student_id, created_at)
)`;

let csCourseMapCache = null;
let csWorksheetsCache = null;
function loadCsReferenceData() {
    if (!csCourseMapCache) {
        const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'cs-course-map.json'), 'utf8'));
        csCourseMapCache = {};
        raw.courseMap.forEach(unit => {
            unit.chapters.forEach(ch => {
                csCourseMapCache[ch.ch] = { unitNum: unit.unitNum, unitName: unit.name, title: ch.title, file: ch.file };
            });
        });
    }
    if (!csWorksheetsCache) {
        csWorksheetsCache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'cs-worksheets.json'), 'utf8'));
    }
    return { courseMap: csCourseMapCache, worksheets: csWorksheetsCache };
}

// Builds the guide payload from a {chapter: {correct, total}} tally --
// shared by the generate route and anything that might regenerate one later.
// restrictUnit (optional): a unit exam's tally also carries 1-2 review
// questions from EVERY prior unit (the weighted-mix pool in examLogicCS.js),
// each far too small a sample to fairly call a prior chapter "weak" off one
// missed question -- a student retaking Unit 5 doesn't need to be told to
// re-read a Unit 2 chapter over a single mixed-in review question. Passing
// the unit number here restricts the guide to that unit's own chapters. The
// cumulative Final has no such restriction (omit/null) since every chapter
// is a real, equally-weighted part of that exam.
function buildStudyGuide(chapterTally, restrictUnit) {
    const { courseMap, worksheets } = loadCsReferenceData();
    const chapterResults = Object.entries(chapterTally)
        .map(([ch, t]) => ({ ch: Number(ch), correct: t.correct, total: t.total, pct: t.total > 0 ? (t.correct / t.total) * 100 : 100 }))
        .filter(r => r.total > 0 && courseMap[r.ch])
        .filter(r => !restrictUnit || courseMap[r.ch].unitNum === restrictUnit);

    // Weak = missed at least half of what was asked from that chapter on
    // this attempt. Falls back to the single worst chapter if nothing hits
    // that bar but the overall score still failed (a handful of chapters
    // just barely missing 70% each, none alone looking "weak").
    let weak = chapterResults.filter(r => r.pct < 70).sort((a, b) => a.pct - b.pct);
    if (weak.length === 0 && chapterResults.length > 0) {
        weak = [...chapterResults].sort((a, b) => a.pct - b.pct).slice(0, 1);
    }

    const chapters = weak.map(r => {
        const info = courseMap[r.ch];
        const ws = worksheets[String(r.ch)];
        return {
            chapter: r.ch,
            title: info.title,
            file: `/compsci/${info.file}`,
            unitNum: info.unitNum,
            unitName: info.unitName,
            accuracyPct: Math.round(r.pct),
            missed: `${r.total - r.correct} of ${r.total}`,
            worksheetTitle: ws ? ws.title : null,
            flashcardsUrl: `/cs-flashcards.html?unit=${info.unitNum}`
        };
    });

    const unitNums = [...new Set(chapters.map(c => c.unitNum))];
    return { chapters, unitsToReview: unitNums };
}

router.post('/student/study-guide/generate', async (req, res) => {
    const { student_id, chapter_tally, overall_pct, unit } = req.body;
    if (!student_id || !chapter_tally || typeof chapter_tally !== 'object') {
        return res.status(400).json({ error: 'student_id and chapter_tally are required' });
    }
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.student_id && String(sessionUser.student_id) === String(student_id);
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    if (!isSelf && !isStaff) return res.status(401).json({ error: 'Not authorized.' });

    try {
        const restrictUnit = unit ? Number(unit) : null;
        const guide = buildStudyGuide(chapter_tally, restrictUnit);
        await withConnection(async (connection) => {
            await connection.execute(STUDY_GUIDE_DDL);
            await connection.execute(
                'INSERT INTO study_guides (student_id, overall_pct, guide_json) VALUES (?, ?, ?)',
                [student_id, Number(overall_pct) || 0, JSON.stringify(guide)]
            );
        });
        res.json({ success: true, guide });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to generate study guide' }); }
});

router.get('/student/study-guide/latest', async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.student_id && String(sessionUser.student_id) === String(student_id);
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    if (!isSelf && !isStaff) return res.status(401).json({ error: 'Not authorized.' });

    try {
        const rows = await withConnection(async (connection) => {
            await connection.execute(STUDY_GUIDE_DDL);
            const [rows] = await connection.execute(
                'SELECT overall_pct, guide_json, created_at FROM study_guides WHERE student_id = ? ORDER BY created_at DESC LIMIT 1',
                [student_id]
            );
            return rows;
        });
        if (rows.length === 0) return res.json({ guide: null });
        res.json({ overall_pct: rows[0].overall_pct, created_at: rows[0].created_at, guide: JSON.parse(rows[0].guide_json) });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load study guide' }); }
});

// --- WD EXAM QUESTIONS ---
router.get('/wd-exam-questions', requireLogin, async (req, res) => {
    const { chapter } = req.query;
    const chapterNum = parseInt(chapter, 10);
    if (isNaN(chapterNum) || !WD_CH.fromId(chapterNum)) {
        return res.status(400).json({ error: 'Valid chapter number (1-16, or 20 for Advanced HTML) required' });
    }
    // Every call re-shuffles/re-samples server-side -- never let a browser
    // (or an intermediate cache) serve back a stale, previously-seen order.
    res.set('Cache-Control', 'no-store');
    try {
        const questions = await withConnection(async (connection) => {
            const [rows] = await connection.execute(
                `SELECT question_id AS id, question_text AS question,
                        option_a, option_b, option_c, option_d,
                        correct_answer AS answer, chapter_number AS chapter, question_type, section
                 FROM wd_questions WHERE chapter_number = ? ORDER BY RAND()`,
                [chapterNum]
            );
            // T/F rows only ever populate option_a/option_b ('True'/'False') --
            // option_c/d are empty strings (NOT NULL column), not a real 3rd/4th
            // choice, so they're dropped from the options array for that type.
            // `section` is NULL for chapters not yet tagged (see
            // ch1-ch2-question-sections.sql) -- examLogicWD.js falls back to
            // plain random sampling whenever every question in a chapter comes
            // back with section === null, so untagged chapters are unaffected.
            return rows.map(row => ({
                id: row.id, question: row.question,
                options: row.question_type === 'tf' ? [row.option_a, row.option_b] : [row.option_a, row.option_b, row.option_c, row.option_d],
                answer: row.answer, chapter: row.chapter, type: row.question_type, section: row.section
            }));
        });
        res.json({ chapter: chapterNum, count: questions.length, questions });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch WD exam questions' }); }
});

// --- WD MATCHING/LABELING QUESTIONS ---
router.get('/wd-exam-matching', requireLogin, async (req, res) => {
    const { chapter } = req.query;
    const chapterNum = parseInt(chapter, 10);
    if (isNaN(chapterNum) || !WD_CH.fromId(chapterNum)) {
        return res.status(400).json({ error: 'Valid chapter number (1-16, or 20 for Advanced HTML) required' });
    }
    res.set('Cache-Control', 'no-store');
    try {
        const rows = await withConnection((connection) => connection.execute(
            `SELECT question_id AS id, prompt, pairs_json FROM wd_matching_questions
             WHERE chapter_number = ? ORDER BY RAND()`,
            [chapterNum]
        ).then(([rows]) => rows));
        const questions = rows.map(row => {
            const pairs = JSON.parse(row.pairs_json);
            const items = pairs.map(p => p.item);
            const targets = pairs.map(p => p.target);
            // Shuffle both lists independently server-side so the same
            // exercise doesn't always show items/targets in the same order.
            for (let i = items.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [items[i], items[j]] = [items[j], items[i]];
            }
            for (let i = targets.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [targets[i], targets[j]] = [targets[j], targets[i]];
            }
            return { id: row.id, type: 'matching', question: row.prompt, items, targets, pairs };
        });
        res.json({ chapter: chapterNum, count: questions.length, questions });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch WD matching questions' }); }
});

// --- WD IMAGE LABELING QUESTIONS ---
// Zones are percentage-based (left/top/width/height, 0-100) so they line up
// with the image at any rendered size -- same technique the page's own
// click-to-explore hotspots already use (e.g. join-the-developers-guild.html's
// WDLC diagram), which is where these zone coordinates were pulled from.
router.get('/wd-exam-image-labeling', requireLogin, async (req, res) => {
    const { chapter } = req.query;
    const chapterNum = parseInt(chapter, 10);
    if (isNaN(chapterNum) || !WD_CH.fromId(chapterNum)) {
        return res.status(400).json({ error: 'Valid chapter number (1-16, or 20 for Advanced HTML) required' });
    }
    res.set('Cache-Control', 'no-store');
    try {
        const rows = await withConnection((connection) => connection.execute(
            `SELECT question_id AS id, prompt, image_url, zones_json FROM wd_image_labeling_questions
             WHERE chapter_number = ? ORDER BY RAND()`,
            [chapterNum]
        ).then(([rows]) => rows));
        const questions = rows.map(row => {
            const zones = JSON.parse(row.zones_json);
            const labels = zones.map(z => z.label);
            for (let i = labels.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [labels[i], labels[j]] = [labels[j], labels[i]];
            }
            // Zones sent back WITHOUT their label attached (just key +
            // position) so the client can't cheat by reading the answer
            // out of the zone data -- labels are a separately shuffled list.
            const zonesForClient = zones.map(({ key, left, top, width, height }) => ({ key, left, top, width, height }));
            return { id: row.id, type: 'image_label', question: row.prompt, imageUrl: row.image_url, zones: zonesForClient, labels, answerZones: zones };
        });
        res.json({ chapter: chapterNum, count: questions.length, questions });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch WD image labeling questions' }); }
});

// --- CS NOTEBOOK (turnins table) ---
router.get('/student/cs-notebook', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id required' });
    try {
        const rows = await withConnection((connection) => connection.execute(
            'SELECT id, chapter, title, category, content, is_submitted, timestamp FROM turnins WHERE student_id = ? ORDER BY timestamp DESC',
            [student_id]
        ).then(([rows]) => rows));
        res.json({ notes: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load notebook entries' }); }
});

router.post('/student/cs-notebook', requireSelfOrStaff(), async (req, res) => {
    const { id, student_id, chapter, title, category, content, is_submitted } = req.body;
    if (!student_id || !chapter) return res.status(400).json({ error: 'student_id and chapter required' });
    const cleanContent = sanitizeNotebookHtml(content);
    try {
        const resultId = await withConnection(async (connection) => {
            // turnins has no unique constraint tying a chapter to one row per
            // student, so the old INSERT ... ON DUPLICATE KEY never actually
            // triggered -- every autosave (every 1.5s while editing) created a
            // brand-new row instead of updating the one already in progress,
            // which is why some students had 50+ "notes" that were really just
            // repeated autosaves of the same session. Update by id once a row
            // exists, same pattern as /student/notebook/save.
            if (id) {
                await connection.execute(
                    `UPDATE turnins SET chapter = ?, title = ?, category = ?, content = ?, is_submitted = ?, timestamp = NOW()
                     WHERE id = ? AND student_id = ?`,
                    [chapter, title || '', category || 'Reflection', cleanContent, is_submitted ? 1 : 0, id, student_id]
                );
                try {
                    await tryAutoGradeNotebookActivity(connection, { student_id, title, is_submitted });
                } catch (gradeErr) { console.error('[cs-notebook] auto-grade check failed', gradeErr); }
                return Number(id);
            }

            const [result] = await connection.execute(
                `INSERT INTO turnins (student_id, chapter, title, category, content, is_submitted, timestamp)
                 VALUES (?, ?, ?, ?, ?, ?, NOW())`,
                [student_id, chapter, title || '', category || 'Reflection', cleanContent, is_submitted ? 1 : 0]
            );
            try {
                await tryAutoGradeNotebookActivity(connection, { student_id, title, is_submitted });
            } catch (gradeErr) { console.error('[cs-notebook] auto-grade check failed', gradeErr); }
            return result.insertId;
        });
        res.json({ success: true, id: resultId });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save notebook entry' }); }
});

// Students can delete their own notes. Scoped by student_id (not just id)
// so a student can never delete another student's row by guessing/editing
// the id client-side. Deleting a submitted Activity note does NOT touch
// the gradebook -- the grade already posted via submit-exam stays as-is,
// the client warns about this before calling here.
router.delete('/student/cs-notebook', requireSelfOrStaff(), async (req, res) => {
    const { id, student_id } = req.body || {};
    if (!id || !student_id) return res.status(400).json({ error: 'id and student_id required' });
    try {
        const affectedRows = await withConnection((connection) => connection.execute(
            'DELETE FROM turnins WHERE id = ? AND student_id = ?',
            [id, student_id]
        ).then(([result]) => result.affectedRows));
        if (affectedRows === 0) return res.status(404).json({ error: 'Note not found' });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to delete notebook entry' }); }
});

// The real, already-dated, already-graded cs_ch#_* assignments for one
// chapter -- the single source of truth the Activities dropdown pulls
// from, so what a student sees always matches what's actually seeded in
// the gradebook via the Due Date Manager. No separate activity list to
// keep in sync.
//
// Retired: activities that don't map to one of the 3 official Nevada
// 9-12 Computing Systems standards for this chapter (CS.D.1, CS.HS.1,
// CS.T.1) and were dropped to keep the chapter at 3. Excluded here
// rather than deleted from `exams` -- the 4 students who already
// submitted this before it was retired keep their recorded grade
// untouched in `responses`; this list only stops it from being offered
// as a pickable option going forward.
//
// cs_ch19_security_brief: seeded in `exams` and referenced in
// unit7-project.html's standards blurb, but no "Activity: The Security
// Brief" content was ever actually written into compsci/defending_systems.html
// (confirmed by reading the chapter page -- it only has The Tradeoff Matrix
// activity and The Network Audit project). Retired rather than deleted for
// the same reason as above, though confirmed live that zero students had
// a response recorded for it, so nothing is lost either way.
//
// cs_ch12_cross_discipline_brief: "The Cross-Discipline Brief" was an
// activity in both Ch12 and Ch13; the teacher had one removed (2026-10-23).
// Ch13 keeps it because its Impact Section activity builds on it. The 3
// students who already turned in the Ch12 one keep that grade.
//
// Every retired row also has its due date cleared, so it never shows as
// missing for a student who didn't do it (admin/due-dates.html keeps the
// same list so a Save can't date it again).
const RETIRED_CS_ACTIVITY_IDS = ['cs_ch3_file_system_audit', 'cs_ch19_security_brief', 'cs_ch12_cross_discipline_brief'];

// Safety net for a real gap: a student can open the Digital Notebook
// directly in plain notes mode (not via the Activities dropdown) and type
// their activity response under the exact real activity title -- the note
// saves fine but, outside the dropdown flow, is never bound to that
// activity's exam_id, so cs-notebook.html's own submit-exam call never
// fires and the "turned in" work never reaches the gradebook (confirmed
// live: several students' turnins rows showed is_submitted=1 under titles
// that exactly matched real cs_ch#_* activity titles, with zero matching
// exam_attempts/responses rows). This runs on every submitted note and, if
// the title is an exact (case/whitespace-insensitive) match for one real
// activity, grades it the same way submit-exam would -- full credit, same
// as every other completion-based CS activity (these aren't quality-
// scored). Matched against every chapter's activities, not just the note's
// own recorded chapter -- confirmed live that the chapter field isn't
// reliable either (it reflects whichever curriculum tab happened to be
// open, not necessarily the chapter the activity actually belongs to; one
// student's Chapter 2 activity was saved under a Chapter 1 label). Activity
// titles are confirmed globally unique across the whole bank, so this
// can't cross-match the wrong chapter's activity. Never throws into the
// caller: a note that doesn't match stays just a note, and any lookup
// error here must not cost the student their already-saved note.
async function tryAutoGradeNotebookActivity(connection, { student_id, title, is_submitted }) {
    if (!is_submitted || !title) return;

    const [[student]] = await connection.execute(
        'SELECT section_id FROM students WHERE student_id = ? LIMIT 1',
        [student_id]
    );
    if (!student) return;
    const courseId = (await resolveCourseId(connection, student.section_id)) || '10003GS';

    const excludePlaceholders = RETIRED_CS_ACTIVITY_IDS.map(() => '?').join(', ');
    const query = (course) => connection.execute(
        `SELECT exam_id, title, total_points FROM exams
         WHERE exam_id REGEXP '^cs_ch[0-9]+_' AND course_id = ? AND exam_id NOT IN (${excludePlaceholders})`,
        [course, ...RETIRED_CS_ACTIVITY_IDS]
    ).then(([r]) => r);
    // A student whose CS class is an additional one (Web Design is their main class) resolves to the
    // Web Design course, and the CS activities only exist under the CS course.
    let activities = await query(courseId);
    if (activities.length === 0 && courseId !== '10003GS') activities = await query('10003GS');
    // Activity titles gained a leading "CH10 "-style tag (admin/due-dates.html
    // TITLE_MAP) -- strip it from both sides so a note started under the old,
    // untagged title still auto-grades against the renamed activity.
    const normalize = (t) => String(t || '').trim().toLowerCase().replace(/^ch\d+\s+/, '');
    const normalizedTitle = normalize(title);
    // A note's own "CH13 ..." prefix decides which chapter it belongs to, so
    // a note for a retired activity (say, an old "CH12 The Cross-Discipline
    // Brief") never credits a different chapter's activity of the same name.
    // With no prefix and more than one same-named activity it's ambiguous,
    // so it stays just a note rather than crediting the wrong chapter.
    const candidates = activities.filter(a => normalize(a.title) === normalizedTitle);
    const chPrefix = (String(title).trim().match(/^ch\s*(\d+)\b/i) || [])[1];
    const match = chPrefix ? candidates.find(a => a.exam_id.startsWith(`cs_ch${chPrefix}_`))
        : candidates.length === 1 ? candidates[0] : null;
    if (!match) return;

    const [existing] = await connection.execute(
        'SELECT score FROM responses WHERE student_id = ? AND exam_id = ?',
        [student_id, match.exam_id]
    );
    if (existing.length > 0 && Number(existing[0].score) >= Number(match.total_points)) return;

    const [attemptCountRows] = await connection.execute(
        'SELECT COUNT(*) AS n FROM exam_attempts WHERE student_id = ? AND exam_id = ?',
        [student_id, match.exam_id]
    );
    await connection.execute(
        'INSERT INTO exam_attempts (student_id, exam_id, attempt_number, score, total_points, timestamp) VALUES (?, ?, ?, ?, ?, NOW())',
        [student_id, match.exam_id, attemptCountRows[0].n + 1, match.total_points, match.total_points]
    );
    await connection.execute(
        'INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0) ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0',
        [student_id, match.exam_id, match.total_points, match.total_points]
    );
}

router.get('/student/cs-chapter-activities', requireSelfOrStaff(), async (req, res) => {
    const { chapter, student_id } = req.query;
    if (!chapter || !student_id) return res.status(400).json({ error: 'chapter and student_id required' });
    const chapterNum = parseInt(chapter, 10);
    if (isNaN(chapterNum)) return res.status(400).json({ error: 'chapter must be a number' });
    try {
        const rows = await withConnection(async (connection) => {
            const [[student]] = await connection.execute(
                'SELECT section_id FROM students WHERE student_id = ? LIMIT 1',
                [student_id]
            );
            const courseId = (student && await resolveCourseId(connection, student.section_id)) || '10003GS';
            // LIKE's "_" is a single-character wildcard, not a literal underscore --
            // 'cs_ch1_%' silently matched cs_ch10_/cs_ch11_/.../cs_ch19_ too (any
            // chapter number starting with "1"), turning a 3-activity chapter into
            // a ~20-item list. REGEXP with "_" as a literal character and an
            // anchored chapter-number boundary avoids that (same pattern
            // server/routes/timeclock.js's getCurrentChapter() already uses for
            // due-date resolution).
            const excludePlaceholders = RETIRED_CS_ACTIVITY_IDS.map(() => '?').join(', ');
            const query = (course) => connection.execute(
                `SELECT exam_id, title, total_points, due_date FROM exams
                 WHERE exam_id REGEXP ? AND course_id = ? AND exam_id NOT IN (${excludePlaceholders}) ORDER BY exam_id`,
                [`^cs_ch${chapterNum}_`, course, ...RETIRED_CS_ACTIVITY_IDS]
            ).then(([r]) => r);
            let rows = await query(courseId);
            // The teacher's own account (section "Teacher", course 99999999)
            // and anyone else outside a CS section got an empty list on every
            // chapter -- the activities only exist under the CS course.
            if (rows.length === 0 && courseId !== '10003GS') rows = await query('10003GS');
            return rows;
        });
        res.json({ activities: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load chapter activities' }); }
});

// --- EXAM PROGRESS ---
router.get('/student/exam-progress', requireSelfOrStaff(), async (req, res) => {
    const { student_id, exam_id } = req.query;
    if (!student_id || !exam_id) return res.status(400).json({ error: 'student_id and exam_id required' });
    try {
        const rows = await withConnection(async (connection) => {
            await connection.execute(EXAM_PROGRESS_DDL);
            const [rows] = await connection.execute(
                'SELECT progress_json FROM exam_progress WHERE student_id = ? AND exam_id = ?',
                [student_id, exam_id]
            );
            return rows;
        });
        if (rows.length === 0) return res.json({ found: false });
        res.json({ found: true, ...JSON.parse(rows[0].progress_json || '{}') });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load progress' }); }
});

router.post('/student/exam-progress', requireSelfOrStaff(), async (req, res) => {
    const { student_id, exam_id, ...progressData } = req.body;
    if (!student_id || !exam_id) return res.status(400).json({ error: 'student_id and exam_id required' });
    try {
        await withConnection(async (connection) => {
            await connection.execute(EXAM_PROGRESS_DDL);
            await connection.execute(
                `INSERT INTO exam_progress (student_id, exam_id, progress_json) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE progress_json = VALUES(progress_json)`,
                [student_id, exam_id, JSON.stringify(progressData)]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save progress' }); }
});

router.delete('/student/exam-progress', requireSelfOrStaff(), async (req, res) => {
    const { student_id, exam_id } = req.query;
    if (!student_id || !exam_id) return res.status(400).json({ error: 'student_id and exam_id required' });
    try {
        await withConnection((connection) => connection.execute(
            'DELETE FROM exam_progress WHERE student_id = ? AND exam_id = ?',
            [student_id, exam_id]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to delete progress' }); }
});

// --- QUICK CHECKS (graded, 2026-09-30) ---
// A chapter's individual quick-check widgets (ch2_lab_ip, ch2_lab_https,
// ch2_lab_a11y, ...) don't each get their own gradebook column -- per
// Danylle's existing rule against per-lab clutter, they roll up into ONE
// combined "Chapter N Quick Checks" grade instead. This table remembers
// each widget's own best score so the aggregate can be recomputed anytime
// without losing progress on the others when just one gets retaken.
const QUICK_CHECK_PROGRESS_DDL = `CREATE TABLE IF NOT EXISTS quick_check_progress (
    student_id VARCHAR(100) NOT NULL,
    chapter_exam_id VARCHAR(100) NOT NULL,
    widget_id VARCHAR(100) NOT NULL,
    points_earned DECIMAL(6,2) NOT NULL,
    max_points DECIMAL(6,2) NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (student_id, chapter_exam_id, widget_id)
)`;

router.post('/student/quick-check-submit', requireSelfOrStaff(), async (req, res) => {
    const { student_id, widget_id, chapter_exam_id, score, max_score } = req.body;
    if (!student_id || !widget_id || !chapter_exam_id || score == null || max_score == null) {
        return res.status(400).json({ error: 'student_id, widget_id, chapter_exam_id, score, and max_score are required' });
    }
    try {
        const { scaledScore, realMax } = await withConnection(async (connection) => {
            await connection.execute(QUICK_CHECK_PROGRESS_DDL);

            // Keep the best attempt per widget -- a retry can only help the
            // combined grade, never accidentally lower it.
            await connection.execute(
                `INSERT INTO quick_check_progress (student_id, chapter_exam_id, widget_id, points_earned, max_points)
                 VALUES (?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                   points_earned = GREATEST(points_earned, VALUES(points_earned)),
                   max_points = VALUES(max_points),
                   updated_at = NOW()`,
                [student_id, chapter_exam_id, widget_id, score, max_score]
            );

            const [[agg]] = await connection.execute(
                `SELECT SUM(points_earned) AS total_earned, SUM(max_points) AS total_max
                 FROM quick_check_progress WHERE student_id = ? AND chapter_exam_id = ?`,
                [student_id, chapter_exam_id]
            );
            const [[examRow]] = await connection.execute(
                'SELECT total_points FROM exams WHERE exam_id = ? LIMIT 1', [chapter_exam_id]
            );
            // Scale to the exams row's real total_points so the aggregate stays
            // correct even if more quick-checks get added to this chapter later
            // without the exams row being manually updated to match.
            const realMax = examRow ? Number(examRow.total_points) : Number(agg.total_max);
            const totalEarned = Number(agg.total_earned) || 0;
            const totalMax = Number(agg.total_max) || 0;
            const scaledScore = (realMax && totalMax) ? Number(((totalEarned / totalMax) * realMax).toFixed(2)) : totalEarned;

            await connection.execute(
                `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp) VALUES (?, ?, ?, ?, NOW())
                 ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW()`,
                [student_id, chapter_exam_id, scaledScore, realMax]
            );

            return { scaledScore, realMax };
        });
        res.json({ success: true, chapter_score: scaledScore, chapter_max: realMax });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save quick-check score' }); }
});

// --- RUBRICS ---
router.get('/admin/rubrics', async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await connection.execute(RUBRICS_DDL);
            const [rows] = await connection.execute('SELECT * FROM rubrics ORDER BY title ASC');
            return rows;
        });
        const rubrics = rows.map(r => ({
            id: r.id, title: r.title, course: r.course,
            enableSelfGrade: !!r.enable_self_grade, enablePeerGrade: !!r.enable_peer_grade,
            criteria: JSON.parse(r.criteria_json || '[]'),
            totalPoints: r.total_points, lastUpdated: r.last_updated
        }));
        res.json({ rubrics });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load rubrics' }); }
});

router.post('/admin/rubrics/save', async (req, res) => {
    const { id, title, course, enableSelfGrade, enablePeerGrade, criteria, totalPoints, lastUpdated } = req.body;
    if (!id || !title) return res.status(400).json({ error: 'id and title are required' });
    try {
        await withConnection(async (connection) => {
            await connection.execute(RUBRICS_DDL);
            await connection.execute(
                `INSERT INTO rubrics (id, title, course, enable_self_grade, enable_peer_grade, criteria_json, total_points, last_updated)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE title = VALUES(title), course = VALUES(course),
                   enable_self_grade = VALUES(enable_self_grade), enable_peer_grade = VALUES(enable_peer_grade),
                   criteria_json = VALUES(criteria_json), total_points = VALUES(total_points), last_updated = VALUES(last_updated)`,
                [id, title, course || '', enableSelfGrade ? 1 : 0, enablePeerGrade ? 1 : 0,
                 JSON.stringify(criteria || []), totalPoints || 0, lastUpdated || Date.now()]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save rubric' }); }
});

router.delete('/admin/rubrics/:id', async (req, res) => {
    const { id } = req.params;
    if (!id) return res.status(400).json({ error: 'id is required' });
    try {
        await withConnection((connection) => connection.execute('DELETE FROM rubrics WHERE id = ?', [id]));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to delete rubric' }); }
});

// --- REVIEW GAME QUESTIONS ---
// CS is tested per unit (Unit1-Exam ... Unit7-Exam), not per chapter -- a
// student studies for "Unit 3," not for "Chapter 6" in isolation. Mirrors
// CS_UNIT_CHAPTERS in js/student/dashboard.js and server/gradeCalc.js,
// translated to the review_questions.chapter slugs the CS content was
// seeded under (see the migration this was converted with).
const CS_UNIT_CHAPTER_SLUGS = {
    1: ['essential_computer_skills', 'ethics_privacy_law'],
    2: ['how_computers_work', 'intro_to_office_software'],
    3: ['language_of_computers', 'storing_data', 'mastering_spreadsheets', 'computational_modeling'],
    4: ['problem_solving_algorithms', 'control_structures_events'],
    5: ['culture_equity_bias', 'ethics_societal_impact', 'ai_cross_disciplinary'],
    6: ['advanced_data_structures', 'modularity_procedures', 'software_development_lifecycle'],
    7: ['how_the_internet_works', 'cybersecurity_threats', 'defending_systems']
};

router.get('/review-questions', requireLogin, async (req, res) => {
    const { chapter } = req.query;
    try {
        const rows = await withConnection(async (connection) => {
            await connection.execute(REVIEW_QUESTIONS_DDL);
            let sql = 'SELECT id, chapter, grade, cat, val, q, a, d FROM review_questions';
            const params = [];
            const unitMatch = /^CS Unit ([1-7])$/.exec(chapter || '');
            // "Ultimate Review" used to mean "no WHERE clause at all" -- harmless
            // while every row in this table was Web Design content, but the CS
            // review bank now lives in the same table, so an unfiltered query
            // would mix CS trivia into the WD launcher's "Full Course Review".
            // Scoped explicitly to both WD grades instead of left open.
            if (chapter === 'Ultimate Review')    { sql += ' WHERE grade IN (?, ?)'; params.push('Web Design 1', 'Web Design 2'); }
            else if (chapter === 'Year 1 Review') { sql += ' WHERE grade = ?'; params.push('Web Design 1'); }
            else if (chapter === 'Year 2 Review') { sql += ' WHERE grade = ?'; params.push('Web Design 2'); }
            else if (chapter === 'CS Review')     { sql += ' WHERE grade = ?'; params.push('Computer Science'); }
            else if (unitMatch) {
                const slugs = CS_UNIT_CHAPTER_SLUGS[Number(unitMatch[1])];
                sql += ` WHERE grade = ? AND chapter IN (${slugs.map(() => '?').join(', ')})`;
                params.push('Computer Science', ...slugs);
            }
            else if (chapter)                     { sql += ' WHERE chapter = ?'; params.push(chapter); }
            const [rows] = await connection.execute(sql, params);
            return rows;
        });
        const questions = rows.map(r => ({ ...r, d: typeof r.d === 'string' ? JSON.parse(r.d) : (r.d || []) }));
        res.json({ questions });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch review questions' }); }
});

const VOCAB_TERMS_DDL = `CREATE TABLE IF NOT EXISTS vocab_terms (
    id INT AUTO_INCREMENT PRIMARY KEY,
    chapter VARCHAR(200),
    grade VARCHAR(100),
    term VARCHAR(200) NOT NULL,
    clue TEXT NOT NULL,
    INDEX idx_chapter (chapter),
    INDEX idx_grade (grade)
)`;

// Dedicated vocabulary bank for word search/crossword, separate from
// review_questions -- a question-bank answer ("What is 256?") makes a
// nonsense word-search entry once stripped to letters, so these games need
// real single/short terms with a real definition as the clue, authored on
// their own rather than derived from quiz content.
router.get('/vocab-terms', requireLogin, async (req, res) => {
    const { chapter } = req.query;
    try {
        const rows = await withConnection(async (connection) => {
            await connection.execute(VOCAB_TERMS_DDL);
            let sql = 'SELECT term, clue FROM vocab_terms';
            const params = [];
            const unitMatch = /^CS Unit ([1-7])$/.exec(chapter || '');
            if (chapter === 'Ultimate Review')    { sql += ' WHERE grade IN (?, ?)'; params.push('Web Design 1', 'Web Design 2'); }
            else if (chapter === 'Year 1 Review') { sql += ' WHERE grade = ?'; params.push('Web Design 1'); }
            else if (chapter === 'Year 2 Review') { sql += ' WHERE grade = ?'; params.push('Web Design 2'); }
            else if (chapter === 'CS Review')     { sql += ' WHERE grade = ?'; params.push('Computer Science'); }
            else if (unitMatch) {
                const slugs = CS_UNIT_CHAPTER_SLUGS[Number(unitMatch[1])];
                sql += ` WHERE grade = ? AND chapter IN (${slugs.map(() => '?').join(', ')})`;
                params.push('Computer Science', ...slugs);
            }
            else if (chapter)                     { sql += ' WHERE chapter = ?'; params.push(chapter); }
            const [rows] = await connection.execute(sql, params);
            return rows;
        });
        res.json({ terms: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch vocab terms' }); }
});

router.post('/admin/review-questions/seed', async (req, res) => {
    const { questions, truncate = false } = req.body;
    if (!Array.isArray(questions) || questions.length === 0)
        return res.status(400).json({ error: 'questions array required' });
    try {
        await withConnection(async (connection) => {
            await connection.execute(REVIEW_QUESTIONS_DDL);
            if (truncate) await connection.execute('TRUNCATE TABLE review_questions');
            const placeholders = questions.map(() => '(?,?,?,?,?,?,?)').join(',');
            const values = [];
            questions.forEach(q => {
                values.push(q.chapter || null, q.grade || null, q.cat || null,
                    q.val != null ? Number(q.val) : null, q.q, q.a || null,
                    JSON.stringify(Array.isArray(q.d) ? q.d : []));
            });
            await connection.execute(
                `INSERT INTO review_questions (chapter, grade, cat, val, q, a, d) VALUES ${placeholders}`, values
            );
        });
        res.json({ success: true, count: questions.length });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to seed review questions' }); }
});

router.delete('/admin/review-questions', async (req, res) => {
    try {
        await withConnection(async (connection) => {
            await connection.execute(REVIEW_QUESTIONS_DDL);
            await connection.execute('TRUNCATE TABLE review_questions');
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to clear review questions' }); }
});

const JOB_APPLICATIONS_DDL = `CREATE TABLE IF NOT EXISTS job_applications (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(50) NOT NULL,
    role VARCHAR(50),
    role_label VARCHAR(100),
    full_name VARCHAR(150),
    class_period VARCHAR(50),
    app_date VARCHAR(20),
    year_track VARCHAR(150),
    prev_experience VARCHAR(150),
    answers JSON,
    sig_name VARCHAR(150),
    sig_date VARCHAR(20),
    submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX (student_id)
)`;

// job_applications predates the resume upload below -- CREATE TABLE IF NOT
// EXISTS above is a no-op against the already-live table, so the two resume
// columns need their own existence check/ALTER, same pattern as
// ensureEnteredIcColumn in server/routes/gradebook.js.
async function ensureResumeColumns(connection) {
    const [cols] = await connection.execute(`SHOW COLUMNS FROM job_applications LIKE 'resume_path'`);
    if (cols.length === 0) {
        await connection.execute(`ALTER TABLE job_applications ADD COLUMN resume_filename VARCHAR(255), ADD COLUMN resume_path VARCHAR(500)`);
    }
}

// Resumes are stored on disk, one folder per student, same shape as the
// sticker uploads in server/routes/intervention.js. Filed under uploads/ at
// the repo root, which server.js's catch-all express.static('/', ...)
// already serves -- no new static mount needed.
const RESUMES_ROOT = path.join(__dirname, '../../uploads/resumes');
// student_id rides in a path segment via path.join, which normalizes ".."
// segments -- an unvalidated sid could write outside RESUMES_ROOT entirely.
const isSafeStudentId = (sid) => typeof sid === 'string' && /^[a-zA-Z0-9_-]+$/.test(sid);
const resumeStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        const sid = req.query.student_id;
        if (!isSafeStudentId(sid)) return cb(new Error('Invalid student_id'));
        const dir = path.join(RESUMES_ROOT, `user_${sid}`);
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const base = path.basename(file.originalname, '.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${Date.now()}_${base}.pdf`);
    }
});
const resumeUpload = multer({
    storage: resumeStorage,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => cb(null, /\.pdf$/i.test(file.originalname))
});

// POST /api/upload-resume?student_id=xxx -- called before submit-job-application
// so the returned path can ride along in that JSON payload, same two-step
// shape as the sticker upload flow.
router.post('/upload-resume', requireSelfOrStaff(), (req, res) => {
    resumeUpload.single('resume')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message });
        if (!req.file) return res.status(400).json({ error: 'A PDF resume file is required.' });
        const sid = req.query.student_id;
        if (!sid) return res.status(400).json({ error: 'student_id required' });
        res.json({ success: true, filename: req.file.filename, url: `/uploads/resumes/user_${sid}/${req.file.filename}` });
    });
});

// The application form (interactives/job-application.html) previously had no
// server-side save at all -- its only action was window.print(), so a
// student's actual answers existed nowhere unless they separately printed a
// PDF AND remembered to upload it through the unrelated assignment dropbox.
// This is the real save: the student's typed answers land here directly,
// and the Agency Application milestone (ch1_lab_job_app, matching the exam_id
// already used by the Chapter 1 turn-in dropdown) gets credited the same
// simple way save-grade does -- full completion credit, no retake/testing-
// window gating, since this is a one-time application, not a timed exam.
router.post('/submit-job-application', requireSelfOrStaff(), async (req, res) => {
    const { student_id, role, role_label, fields, answers, resumeFilename, resumePath } = req.body || {};
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    if (!answers || typeof answers !== 'object') return res.status(400).json({ error: 'answers are required' });
    try {
        await withConnection(async (connection) => {
            await connection.execute(JOB_APPLICATIONS_DDL);
            await ensureResumeColumns(connection);

            await connection.execute(
                `INSERT INTO job_applications
                    (student_id, role, role_label, full_name, class_period, app_date, year_track, prev_experience, answers, sig_name, sig_date, resume_filename, resume_path)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    student_id, role || null, role_label || null,
                    fields?.fullName || null, fields?.classPeriod || null, fields?.appDate || null,
                    fields?.yearTrack || null, fields?.prevExperience || null,
                    JSON.stringify(answers),
                    fields?.sigName || null, fields?.sigDate || null,
                    resumeFilename || null, resumePath || null
                ]
            );

            const [[student]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ?', [student_id]);
            const courseId = (student && await resolveCourseId(connection, student.section_id)) || '05254G1S';

            await connection.execute(
                'INSERT IGNORE INTO exams (exam_id, title, total_points, course_id) VALUES (?, ?, ?, ?)',
                ['ch1_lab_job_app', 'Milestone: Part 3 — Agency Application', 25, courseId]
            );
            await connection.execute(
                `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic)
                 VALUES (?, 'ch1_lab_job_app', 25, 25, NOW(), 0)
                 ON DUPLICATE KEY UPDATE score = 25, total_points = 25, timestamp = NOW(), entered_in_ic = 0`,
                [student_id]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to submit application' }); }
});

// Admin viewer (admin/job-applications.html) -- returns every submission in
// full, newest first. Volume here is small (one class's worth of
// applications, not a high-traffic table), so a single list call returning
// full answer text is simpler and plenty fast, rather than a separate
// list-then-detail round trip.
router.get('/admin/job-applications', async (req, res) => {
    try {
        const rows = await withConnection(async (connection) => {
            await connection.execute(JOB_APPLICATIONS_DDL);
            await ensureResumeColumns(connection);
            const [rows] = await connection.execute(
                `SELECT ja.*, s.first_name, s.last_name, s.section_id
                 FROM job_applications ja
                 LEFT JOIN students s ON s.student_id = ja.student_id
                 ORDER BY ja.submitted_at DESC`
            );
            return rows;
        });
        res.json({ applications: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load applications' }); }
});

module.exports = router;
