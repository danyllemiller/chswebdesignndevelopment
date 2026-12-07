// server/lib/retakeStudy.js
// Retake Study Worksheet grades (teacher 2026-12-07). The worksheet sits at the end of the WD1
// Ch 4 Day 6 Guided Notebook page (/var/lib/chs-guided-notebook/ch4.json: blocks rs2_* are the
// Chapter 2 part, rs3_* the Chapter 3 part; rs_wrap isn't graded). Each part is its own 10-point
// gradebook column, scored on completion after every notebook save:
//   - a short answer counts only with at least 3 words ("idk" or a single letter doesn't);
//   - each drag-and-drop item counts once it's placed, right or wrong; the ADDIE order once it's moved.
// Only students under 80% on that chapter's test (or who haven't taken it) are graded. A blank part
// is never written as 0, and the columns have no due date, so nobody shows as missing. A score that's
// already there keeps updating as the student works, even after a retake brings the test to 80%+.
const { resolveCourseId } = require('../helpers');
const { blockParts } = require('./asStudentPlan');

const WD1_COURSE = '05254G1S';
const PAGE = { course: 'WD1', chapter: 4, day: 6 };
const PARTS = [
    { prefix: 'rs2_', examId: 'Ch2-Retake-Study', title: 'Ch2 Retake Study Worksheet', testId: 'Ch2-Exam' },
    { prefix: 'rs3_', examId: 'Ch3-Retake-Study', title: 'Ch3 Retake Study Worksheet', testId: 'Ch3-Exam' }
];
const POINTS = 10, PASS = 0.8, MIN_WORDS = 3;

const wordCount = v => typeof v === 'string' ? v.trim().split(/\s+/).filter(w => /[a-z0-9]/i.test(w)).length : 0;

// [done, total] for one block: short answers need MIN_WORDS words; everything else as the notebook counts it.
function partsOf(b, d) {
    d = d || {};
    if (b.type === 'fields') {
        const n = (b.fields || []).length;
        let k = 0;
        for (let i = 0; i < n; i++) if (wordCount(d['f' + i]) >= MIN_WORDS) k++;
        return [k, n];
    }
    return blockParts(b, d);
}

function partScore(day, data, prefix) {
    const blocks = (data && data.blocks) || {};
    let done = 0, total = 0;
    (day.blocks || []).filter(b => String(b.id).startsWith(prefix)).forEach(b => {
        const [x, n] = partsOf(b, blocks[b.id]);
        done += x; total += n;
    });
    return total ? Math.round((done / total) * POINTS * 10) / 10 : 0;
}

// Under 80% on the chapter test in the gradebook, or hasn't taken it. Excused (EX) is not.
async function needsRetake(connection, studentId, testId) {
    const [[r]] = await connection.execute(
        'SELECT score, total_points FROM responses WHERE student_id = ? AND exam_id = ? LIMIT 1', [String(studentId), testId]);
    if (!r || r.score === null || r.score === '') return true;
    if (String(r.score).toUpperCase() === 'EX') return false;
    const s = Number(r.score), t = Number(r.total_points);
    if (!Number.isFinite(s) || !t) return true;
    return s / t < PASS;
}

async function writeScore(connection, studentId, part, score) {
    const [[mine]] = await connection.execute(
        'SELECT score FROM responses WHERE student_id = ? AND exam_id = ? LIMIT 1', [String(studentId), part.examId]);
    if (mine && (String(mine.score).toUpperCase() === 'EX' || Number(mine.score) === Number(score))) return false;
    if (!mine && !(await needsRetake(connection, studentId, part.testId))) return false;
    await connection.execute(
        'INSERT IGNORE INTO exams (exam_id, title, total_points, course_id, category, due_date) VALUES (?, ?, ?, ?, ?, NULL)',
        [part.examId, part.title, POINTS, WD1_COURSE, 'assignment']);
    await connection.execute(
        `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0)
         ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0`,
        [String(studentId), part.examId, score, POINTS]);
    return true;
}

// After a Guided Notebook save (server/routes/guidedNotebook.js). chapter is the loaded chapter
// content ({chapter, course, days}). Returns the parts whose grade changed, e.g. ['Ch2-Retake-Study'].
async function syncRetakeStudy(connection, studentId, chapter, dayNum, data) {
    if (!chapter || chapter.course !== PAGE.course || Number(chapter.chapter) !== PAGE.chapter || Number(dayNum) !== PAGE.day) return [];
    const day = (chapter.days || []).find(d => d.day === PAGE.day);
    if (!day) return [];
    const [[s]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ? LIMIT 1', [String(studentId)]);
    if (!s || (await resolveCourseId(connection, s.section_id)) !== WD1_COURSE) return [];
    const changed = [];
    for (const part of PARTS) {
        const score = partScore(day, data, part.prefix);
        if (score > 0 && (await writeScore(connection, studentId, part, score))) changed.push(part.examId);
    }
    return changed;
}

module.exports = { syncRetakeStudy, partScore, needsRetake, PARTS, PAGE };
