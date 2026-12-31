const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { resolveCourseId, getCurrentSchoolYear, isTestingWindowOpen, requireSelfOrStaff, requireLogin } = require('../helpers');
const { insertQuestionDetails } = require('../lib/missedQuestionsStore');
const { dailyOverrideCode, isValidDailyCode } = require('../lib/dailyCode');
const { isCsUnitProject, isGatedProject, WD_PROJECT_SQL, GATED_PROJECT_SQL, syncCsProjectGrade } = require('../lib/csProjectGate');
const { syncAsChapterTest } = require('../lib/asChapterTests');
const { clockinDate, loadClockinDays } = require('../lib/clockinDays');
const accommodations = require('../lib/accommodations');
const lateEnrollment = require('../lib/lateEnrollment');
const semester = require('../lib/semester');

// mysql2 returns DATE columns as JS Date objects (local-timezone fields set to
// match the stored date exactly), not strings. Reading those fields directly
// avoids the UTC-conversion day-shift .toISOString() can introduce.
function formatDbDate(d) {
    if (!d) return '';
    if (typeof d === 'string') return d.split('T')[0].split(' ')[0];
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// Any INSERT...ON DUPLICATE KEY UPDATE into responses (admin edit, student
// submission, timeclock, etc.) resets entered_in_ic = 0 -- a score that
// changes needs re-entering in IC even if the old value was already
// entered. New rows get 0 for free via the column default.
async function ensureEnteredIcColumn(connection) {
    const [cols] = await connection.execute(`SHOW COLUMNS FROM responses LIKE 'entered_in_ic'`);
    if (cols.length === 0) {
        await connection.execute(`ALTER TABLE responses ADD COLUMN entered_in_ic TINYINT(1) DEFAULT 0`);
    }
}

// Whether a timeclock check-in (responses.exam_id LIKE 'TC-%') was clocked
// in on time -- see server/routes/timeclock.js's /timeclock/save, which is
// what actually writes it. NULL for every non-timeclock row.
async function ensureOnTimeColumn(connection) {
    const [cols] = await connection.execute(`SHOW COLUMNS FROM responses LIKE 'on_time'`);
    if (cols.length === 0) {
        await connection.execute(`ALTER TABLE responses ADD COLUMN on_time TINYINT(1) DEFAULT NULL`);
    }
}

router.get('/student/course-gradebook', requireSelfOrStaff(), async (req, res) => {
    const { student_id, section_id: sectionOverride } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    try {
        const outcome = await withConnection(async (connection) => {
            const [students] = await connection.execute(
                'SELECT student_id, section_id FROM students WHERE student_id = ? LIMIT 1',
                [student_id]
            );
            if (students.length === 0) {
                return { status: 404, body: { error: 'Student not found' } };
            }
            // Lets a student pull their grades scoped to an additional (non-primary)
            // section they're also enrolled in — e.g. a CS-primary student who's
            // also in WD1 viewing their WD1-weighted grades specifically.
            const sectionId = (sectionOverride && String(sectionOverride).trim()) || students[0].section_id || '';
            const courseCode = await resolveCourseId(connection, sectionId);
            if (!courseCode) {
                return { status: 400, body: { error: 'Unable to resolve course for student section' } };
            }
            await ensureOnTimeColumn(connection);
            // project_pending: a CS unit project or WD chapter project the
            // student has started (uploaded or reviewed) that has no grade
            // yet -- it shows as PENDING on their grades page instead of
            // "missing" (server/lib/csProjectGate.js). A WD project is not
            // an is_project_milestone: with nothing turned in it is still
            // missing once past due (teacher 2026-11-19).
            const [rows] = await connection.execute(
                `SELECT e.exam_id, TRIM(e.title) AS title, e.total_points, e.course_id, e.category,
                        e.due_date, e.instructions, e.period_due_dates,
                        r.score, r.timestamp, r.on_time,
                        (cp.exam_id IS NOT NULL AND e.exam_id NOT REGEXP ?) AS is_project_milestone,
                        (e.exam_id REGEXP ? AND r.score IS NULL AND (
                            EXISTS (SELECT 1 FROM exam_attempts ea WHERE ea.student_id = ? AND ea.exam_id = e.exam_id)
                            OR EXISTS (SELECT 1 FROM project_grade_aggregates pga WHERE pga.student_id = ? AND pga.exam_id = e.exam_id)
                        )) AS project_pending
                 FROM exams e
                 LEFT JOIN responses r ON e.exam_id = r.exam_id AND r.student_id = ?
                 LEFT JOIN chapter_projects cp ON cp.exam_id = e.exam_id AND cp.course_id = e.course_id
                 WHERE e.course_id = ?
                 ORDER BY e.title ASC, e.exam_id ASC`,
                [WD_PROJECT_SQL, GATED_PROJECT_SQL, student_id, student_id, student_id, courseCode]
            );
            rows.forEach(r => { r.due_date = formatDbDate(r.due_date); });
            // Only this semester's work (server/lib/semester.js), judged on the real due dates, before an
            // accommodation or a late join moves them
            const sem = semester.live();
            const stale = await semester.lastSemestersUndated(connection, rows.filter(r => !semester.dueFor(r, sectionId)).map(r => r.exam_id), sem);
            const inSemester = new Set(rows.filter(r => !stale.has(r.exam_id) && semester.counts(sem, semester.dueFor(r, sectionId), r.score, r.timestamp)).map(r => r.exam_id));
            // Extra school days on assignments from the student's accommodation plan: their own due dates,
            // so their grades page counts an assignment missing only after their real deadline
            const { extraDays } = await accommodations.settingsFor(connection, student_id);
            if (extraDays) rows.forEach(r => {
                if (!accommodations.isShiftable(r.exam_id) || clockinDate(r.exam_id)) return;
                r.due_date = accommodations.shiftDue(r.due_date, extraDays);
                if (r.period_due_dates) {
                    try {
                        const pd = typeof r.period_due_dates === 'string' ? JSON.parse(r.period_due_dates) : r.period_due_dates;
                        Object.keys(pd).forEach(k => { pd[k] = accommodations.shiftDue(formatDbDate(pd[k]), extraDays); });
                        r.period_due_dates = JSON.stringify(pd);
                    } catch (e) { /* malformed override: leave it */ }
                }
            });
            // A late enrollee: nothing that came due before they joined this course has a due date for them, so
            // their grades page never shows it missing (server/lib/lateEnrollment.js)
            const joined = ((await lateEnrollment.lateMap(connection)).get(String(student_id)) || {})[courseCode];
            if (joined) rows.forEach(r => {
                r.due_date = lateEnrollment.dueAfterJoin(r.due_date, joined) || null;
                if (r.period_due_dates) {
                    try {
                        const pd = typeof r.period_due_dates === 'string' ? JSON.parse(r.period_due_dates) : r.period_due_dates;
                        Object.keys(pd).forEach(k => { if (!lateEnrollment.dueAfterJoin(formatDbDate(pd[k]), joined)) delete pd[k]; });
                        r.period_due_dates = JSON.stringify(pd);
                    } catch (e) { /* malformed override: leave it */ }
                }
            });
            // A clock-in day this student's period didn't meet isn't theirs
            // to miss (server/lib/clockinDays.js); one they clocked in on anyway still counts.
            const days = await loadClockinDays(connection);
            const assignments = rows.filter(r => {
                if (!inSemester.has(r.exam_id)) return false;
                const day = clockinDate(r.exam_id);
                return !day || (r.score !== null && r.score !== '') || days.meets(sectionId, day);
            });
            return { status: 200, body: { student_id, section_id: sectionId, course_id: courseCode, assignments } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch student course gradebook.' }); }
});

// Manual escape hatch for a student stuck below 60% on a unit exam after
// 3+ real attempts -- the teacher unlocks the NEXT unit directly (same
// shape/spirit as retake_clearances below: a row here means "let them
// through," never deleted/consumed, just checked first). Surfaced in
// admin/tools/daily-activity.html next to the existing "Mark Cleared"
// retake-clearance list.
async function ensureUnitPrereqOverridesTable(connection) {
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS unit_prereq_overrides (
            id INT AUTO_INCREMENT PRIMARY KEY,
            student_id VARCHAR(50) NOT NULL,
            unit_exam_id VARCHAR(100) NOT NULL,
            cleared_by VARCHAR(100),
            cleared_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_override (student_id, unit_exam_id)
        )
    `);
}

// Units 1-7 are the real sequential CS curriculum (CS_MAP in
// admin/due-dates.html); Unit 0 is a standalone intro with no prerequisite
// and Unit 8 is an orphaned, unlinked page, so neither is gated here.
// Pre-work first: this unit's Pre-Scale AND Pre-Test (Diagnostic) must both
// be done (added 2026-10-22). Then two more requirements -- all covered by the SAME override row (a
// teacher clearing a student clears everything blocking that exam, not one
// reason at a time): (1) 60%+ on the PREVIOUS unit's exam -- skipped for
// Unit 1, which has no previous unit -- and (2) THIS unit's own Project
// (chapter_projects/project_grade_aggregates) showing status 'complete',
// i.e. both a self review AND a peer review submitted. See
// js/cs-interactive.js's matching client-side gate on the Unit Project tab
// for the same self+peer requirement, kept in sync with this one.
// Fall 2026 only (most Unit 1-2 project files were on the server that died). From spring 2027 on, every
// unit's project locks its test, Unit 1 included (teacher 2026-12-11). js/cs-interactive.js matches.
const projectExemptUnits = () => (semester.current().id === '2026-fall' ? new Set([1, 2]) : new Set());
const { isProjectExempt, isProjectAfterTest } = require('../lib/projectExemptions');

// WD chapter exams ("Ch3-Exam") get the same pre-work lock (teacher
// 2026-10-23): the chapter's Pre-Scale AND Pre-Assessment first. WD has no
// previous-exam score or project requirement, so that's all it checks, and
// the same override row (daily code / admin tool) clears it. Grades already
// earned without the pre-work stay as they are.
async function checkWdChapterPrework(connection, studentId, examId, chNum) {
    if (!WD_CH.fromId(chNum)) return { ok: true };   // 1-16, and 20 (Advanced HTML, shown as Chapter 9)

    await ensureUnitPrereqOverridesTable(connection);
    const [overrideRows] = await connection.execute(
        'SELECT id FROM unit_prereq_overrides WHERE student_id = ? AND unit_exam_id = ?',
        [studentId, examId]
    );
    if (overrideRows.length > 0) return { ok: true, scoreOk: true, projectOk: true, projectRequired: false, preScaleOk: true, preTestOk: true };

    // Pre-Scale = its gradebook row or the self_assessments level the
    // Proficiency Scale page writes; Pre-Assessment = js/quizLogic.js's
    // completion row or its "-Score" row (the "[15 pts]" is only a leftover
    // in the id -- it's worth 10).
    const [[preScaleRow]] = await connection.execute(
        `SELECT (EXISTS(SELECT 1 FROM responses WHERE student_id = ? AND exam_id = ?)
              OR EXISTS(SELECT 1 FROM self_assessments WHERE student_id = ? AND chapter_id = ? AND level > 0)) AS done`,
        [studentId, `Ch${chNum} Pre-Scale`, studentId, `ch${chNum}`]
    );
    const preAssessmentId = `Ch${chNum} Pre-Assessment [15 pts]`;
    const [[preTestRow]] = await connection.execute(
        'SELECT EXISTS(SELECT 1 FROM responses WHERE student_id = ? AND exam_id IN (?, ?)) AS done',
        [studentId, preAssessmentId, `${preAssessmentId}-Score`]
    );
    const preScaleOk = Number(preScaleRow.done) === 1;
    const preTestOk = Number(preTestRow.done) === 1;
    return { ok: preScaleOk && preTestOk, scoreOk: true, projectOk: true, projectRequired: false, preScaleOk, preTestOk };
}

// CS chapter tabs in the CS workspace (js/cs-interactive.js), "Unit{n}-Chapters" (teacher 2026-12-11, live
// spring 2027): a unit's chapters open after that unit's Pre-Scale AND Diagnostic Pre-Test, the same pre-work
// the unit test needs (same queries as checkUnitPrerequisite below, so EX rows count). Its own override row
// (daily code on the lock card) opens only the chapters; a unit-test override opens them too.
async function checkCsChapterPrework(connection, studentId, unitNum) {
    if (unitNum < 1 || unitNum > 7) return { ok: true, preScaleOk: true, preTestOk: true };
    await ensureUnitPrereqOverridesTable(connection);
    const [overrideRows] = await connection.execute(
        'SELECT id FROM unit_prereq_overrides WHERE student_id = ? AND unit_exam_id IN (?, ?)',
        [studentId, `Unit${unitNum}-Chapters`, `Unit${unitNum}-Exam`]
    );
    if (overrideRows.length > 0) return { ok: true, preScaleOk: true, preTestOk: true, override: true };
    const [[preScaleRow]] = await connection.execute(
        `SELECT (EXISTS(SELECT 1 FROM responses WHERE student_id = ? AND exam_id = ?)
              OR EXISTS(SELECT 1 FROM self_assessments WHERE student_id = ? AND chapter_id = ? AND level > 0)) AS done`,
        [studentId, `Unit${unitNum} Pre-Scale`, studentId, `unit${unitNum}`]
    );
    const [[preTestRow]] = await connection.execute(
        'SELECT EXISTS(SELECT 1 FROM responses WHERE student_id = ? AND exam_id IN (?, ?)) AS done',
        [studentId, `Unit${unitNum}-Pre`, `Unit${unitNum}-Pre-Score`]
    );
    const preScaleOk = Number(preScaleRow.done) === 1;
    const preTestOk = Number(preTestRow.done) === 1;
    return { ok: preScaleOk && preTestOk, preScaleOk, preTestOk };
}

// The CS Final ("Final-Exam", exams/cs-final-exam.html, the shared CFA) is locked until either
// (teacher 2026-11-20):
//   1. the student's own final day (CS_FINAL_DAYS_BY_SEMESTER, by section) has come -- from then on it is open
//      to everyone in that section, nothing else required, so absent students can make it up; or
//   2. an early unlock: 80% or better on EVERY Unit 1-7 test (the gradebook's best score) AND the
//      Unit 3-7 Projects finished (fall 2026; every unit's from spring 2027). Units 1-2 stayed out in fall, the same as projectExemptUnits() for
//      the unit tests, since most of those files were on the server that died. "Finished" counts
//      the way the unit-test lock above does -- a self review AND a peer review in -- or a project
//      grade that has posted (for a project under the upload + peer review gate in
//      server/lib/csProjectGate.js, or EX). Students excused from projects (projectExemptions) skip
//      that half.
// The same override row (daily code / admin tool) still opens it any day.
const CS_UNITS = [1, 2, 3, 4, 5, 6, 7];
// Each semester's final days, by section. A semester not listed yet has none: its Final stays locked except for
// the early unlock (or an override) until its days are added here.
const CS_FINAL_DAYS_BY_SEMESTER = {
    '2026-fall': { A3: '2026-12-14', B6: '2026-12-15', A5: '2026-12-16', B4: '2026-12-17', B8: '2026-12-17' },
    // Spring finals week 5/31-6/3/2027 (teacher 12/17; 5/31 is Memorial Day): A days Tue 6/1 + Thu 6/3, B day Wed 6/2.
    // A period's final opens on its first finals day and stays open after it.
    '2027-spring': { A3: '2027-06-01', A5: '2027-06-01', B4: '2027-06-02', B6: '2027-06-02', B8: '2027-06-02' }
};
const csFinalDays = () => CS_FINAL_DAYS_BY_SEMESTER[semester.current().id] || {};
const CS_FINAL_EARLY_PCT = 80;
const localIsoDate = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function checkCsFinalPrereq(connection, studentId) {
    const open = { ok: true, final: true, missingExams: [], lowExams: [], missingProjects: [] };
    await ensureUnitPrereqOverridesTable(connection);
    const [overrideRows] = await connection.execute(
        'SELECT id FROM unit_prereq_overrides WHERE student_id = ? AND unit_exam_id = ?', [studentId, 'Final-Exam']);
    if (overrideRows.length > 0) return open;
    const [[student]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ? LIMIT 1', [studentId]);
    // A demo section (DEMO-A3, teacher 12/3) follows its real period's day.
    const finalDay = (student && csFinalDays()[String(student.section_id || '').replace(/^DEMO-/, '')]) || null;
    if (finalDay && localIsoDate() >= finalDay) return { ...open, finalDay, finalDayOpen: true };

    const marks = CS_UNITS.map(() => '?').join(',');
    const [examRows] = await connection.execute(
        `SELECT exam_id, score, total_points FROM responses WHERE student_id = ? AND exam_id IN (${marks})`,
        [studentId, ...CS_UNITS.map(n => `Unit${n}-Exam`)]);
    const byExam = new Map(examRows.map(r => [r.exam_id, r]));
    const missingExams = [], lowExams = [];
    CS_UNITS.forEach(n => {
        const r = byExam.get(`Unit${n}-Exam`);
        if (!r || r.score === null || r.score === '') { missingExams.push(n); return; }
        if (r.score === 'EX') return;
        const pct = Number(r.total_points) > 0 ? (Number(r.score) / Number(r.total_points)) * 100 : 0;
        if (!(pct >= CS_FINAL_EARLY_PCT)) lowExams.push({ unit: n, pct: Math.round(pct) });
    });
    let missingProjects = [];
    if (!isProjectExempt(studentId)) {
        const [projectRows] = await connection.execute(
            `SELECT cp.chapter_id, cp.exam_id, pga.status, r.score
             FROM chapter_projects cp
             LEFT JOIN project_grade_aggregates pga
               ON pga.chapter_project_id = cp.id AND pga.exam_id = cp.exam_id AND pga.student_id = ?
             LEFT JOIN responses r ON r.exam_id = cp.exam_id AND r.student_id = ?
             WHERE cp.course_id = '10003GS' AND cp.is_active = 1 AND cp.chapter_id IN (${marks})`,
            [studentId, studentId, ...CS_UNITS.map(n => `UNIT${n}`)]);
        const finished = p => p.status === 'complete' || p.score === 'EX' || (isCsUnitProject(p.exam_id) && Number(p.score) > 0);
        // A unit whose project was never seeded can't be required (same as the unit-test lock)
        missingProjects = CS_UNITS.filter(n => !projectExemptUnits().has(n)).filter(n => {
            const rows = projectRows.filter(p => p.chapter_id === `UNIT${n}`);
            return rows.length > 0 && !rows.some(finished);
        });
    }
    return { ok: !missingExams.length && !lowExams.length && !missingProjects.length, final: true,
        missingExams, lowExams, missingProjects, finalDay, earlyPct: CS_FINAL_EARLY_PCT };
}

// "Mon 12/14" for lock messages.
function finalDayLabel(iso) {
    if (!iso) return '';
    const d = new Date(`${iso}T12:00:00`);
    return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}`;
}

async function checkUnitPrerequisite(connection, studentId, examId) {
    // The teacher's own account previews every exam exactly as students see
    // it, so none of these locks apply to it (it never has the pre-work).
    const [[viewer]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ? LIMIT 1', [studentId]);
    if (viewer && viewer.section_id === 'Teacher') return { ok: true };
    if (examId === 'Final-Exam') return checkCsFinalPrereq(connection, studentId);
    const csCh = /^Unit(\d+)-Chapters$/.exec(examId || '');
    if (csCh) return checkCsChapterPrework(connection, studentId, parseInt(csCh[1], 10));
    const wd = /^Ch(\d+)-Exam$/.exec(examId || '');
    if (wd) return checkWdChapterPrework(connection, studentId, examId, parseInt(wd[1], 10));
    const m = /^Unit(\d+)-Exam$/i.exec(examId || '');
    if (!m) return { ok: true };
    const unitNum = parseInt(m[1], 10);
    if (unitNum < 1 || unitNum > 7) return { ok: true };

    await ensureUnitPrereqOverridesTable(connection);
    const [overrideRows] = await connection.execute(
        'SELECT id FROM unit_prereq_overrides WHERE student_id = ? AND unit_exam_id = ?',
        [studentId, examId]
    );
    if (overrideRows.length > 0) return { ok: true, scoreOk: true, projectOk: true, projectRequired: false, preScaleOk: true, preTestOk: true };

    // This unit's own pre-work, checked first because it's the most common
    // gap (2026-10-22: dozens of unit exam grades had no Pre-Test at all --
    // the only gate was cs-interactive.js's warning overlay, which a Pre-Scale
    // grade alone satisfied). Pre-Scale = its gradebook row or the
    // self_assessments level the Pre-Scale page writes; Pre-Test = the
    // Diagnostic's "Unit{n}-Pre"/"Unit{n}-Pre-Score" row, any score.
    const [[preScaleRow]] = await connection.execute(
        `SELECT (EXISTS(SELECT 1 FROM responses WHERE student_id = ? AND exam_id = ?)
              OR EXISTS(SELECT 1 FROM self_assessments WHERE student_id = ? AND chapter_id = ? AND level > 0)) AS done`,
        [studentId, `Unit${unitNum} Pre-Scale`, studentId, `unit${unitNum}`]
    );
    const [[preTestRow]] = await connection.execute(
        'SELECT EXISTS(SELECT 1 FROM responses WHERE student_id = ? AND exam_id IN (?, ?)) AS done',
        [studentId, `Unit${unitNum}-Pre`, `Unit${unitNum}-Pre-Score`]
    );
    const preScaleOk = Number(preScaleRow.done) === 1;
    const preTestOk = Number(preTestRow.done) === 1;

    let scoreOk = true, prevExamId = null, pct = null;
    if (unitNum >= 2) {
        prevExamId = `Unit${unitNum - 1}-Exam`;
        const [rows] = await connection.execute(
            'SELECT score, total_points FROM responses WHERE student_id = ? AND exam_id = ?',
            [studentId, prevExamId]
        );
        if (rows.length === 0) {
            scoreOk = false;
            pct = 0;
        } else {
            pct = Number(rows[0].total_points) > 0 ? (Number(rows[0].score) / Number(rows[0].total_points)) * 100 : 0;
            scoreOk = pct >= 60;
        }
    }

    // LEFT JOIN so a student with zero evaluations still gets one row back
    // (status NULL, not 'complete') instead of the query returning nothing
    // and this failing open -- only an actually-missing chapter_projects row
    // (a unit that was never seeded, or the CS course_id itself) fails open.
    const [projectRows] = await connection.execute(
        `SELECT pga.status FROM chapter_projects cp
         LEFT JOIN project_grade_aggregates pga
           ON pga.chapter_project_id = cp.id AND pga.exam_id = cp.exam_id AND pga.student_id = ?
         WHERE cp.chapter_id = ? AND cp.course_id = '10003GS' AND cp.is_active = 1
         LIMIT 1`,
        [studentId, `UNIT${unitNum}`]
    );
    // Per the teacher (2026-10-16): Units 1 and 2 never lock the exam over the
    // Unit Project -- only Unit 3+ require the project's self + peer review.
    // Students on the project-after-test list take the test first and still
    // owe the project (the Final checks it).
    // A project the student is excused from (EX, e.g. a late enrollee's from before they joined) isn't required either.
    const [[excused]] = await connection.execute(
        "SELECT COUNT(*) AS n FROM responses WHERE student_id = ? AND exam_id = ? AND score = 'EX'", [studentId, `Unit${unitNum}-Project`]);
    const projectRequired = projectRows.length > 0 && !projectExemptUnits().has(unitNum) && !isProjectExempt(studentId) && !isProjectAfterTest(studentId) && !excused.n;
    const projectOk = !projectRequired || projectRows[0].status === 'complete';

    return { ok: preScaleOk && preTestOk && scoreOk && projectOk, prevExamId, pct, scoreOk, projectOk, projectRequired, preScaleOk, preTestOk };
}

// CS-only remediation gate (WD is direct instruction and tests differently,
// so this deliberately only ever matches "Unit{n}-Exam"). After a first
// failed attempt (<80%) the student must show notes before a retake; after
// a second failed attempt they must finish every activity/worksheet in the
// chapter first. Modeled purely off attempt COUNT + the most recent
// attempt's score, not per-attempt bookkeeping -- a clearance row is never
// deleted/consumed, it just stops being the one that matters once the
// attempt count moves past it (e.g. a 'notes' clearance from after attempt
// 1 is irrelevant once attempt 2 also fails and 'worksheets' is required).
async function ensureRetakeClearanceTable(connection) {
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS retake_clearances (
            id INT AUTO_INCREMENT PRIMARY KEY,
            student_id VARCHAR(50) NOT NULL,
            exam_id VARCHAR(100) NOT NULL,
            requirement ENUM('notes','worksheets') NOT NULL,
            cleared_by VARCHAR(100),
            cleared_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_clearance_lookup (student_id, exam_id, requirement)
        )
    `);
}

// preloadedAttempts lets a caller that already has every candidate's full
// attempt history in memory (the daily-activity retake-clearance list,
// which loads it in one bulk query for everyone up front) skip re-querying
// exam_attempts once per student -- avoids turning an 18-student admin list
// into 18+ extra round trips on top of the ones this function already makes.
async function checkRetakeClearance(connection, studentId, examId, preloadedAttempts) {
    const m = /^Unit\d+-Exam$/i.exec(examId || '');
    if (!m) return { ok: true };

    const attempts = preloadedAttempts || (await connection.execute(
        'SELECT score, total_points, timestamp FROM exam_attempts WHERE student_id = ? AND exam_id = ? ORDER BY attempt_number ASC',
        [studentId, examId]
    ))[0];
    if (attempts.length === 0) return { ok: true };

    const last = attempts[attempts.length - 1];
    const pct = Number(last.total_points) > 0 ? (Number(last.score) / Number(last.total_points)) * 100 : 0;
    if (pct >= 80) return { ok: true };

    const requirement = attempts.length === 1 ? 'notes' : (attempts.length === 2 ? 'worksheets' : null);
    if (!requirement) return { ok: true }; // 3+ failed attempts -- outside this two-step policy

    await ensureRetakeClearanceTable(connection);
    const [cleared] = await connection.execute(
        'SELECT id FROM retake_clearances WHERE student_id = ? AND exam_id = ? AND requirement = ? ORDER BY id DESC LIMIT 1',
        [studentId, examId, requirement]
    );
    if (cleared.length > 0) return { ok: true };

    // Auto-verify from real saved work before falling back to the manual
    // "Mark Cleared" gate -- a note, worksheet, reflection, or Do Now from
    // ANY chapter in this unit counts (chapter labels are always built as
    // "Unit N - <chapter title>", so a single LIKE match already covers
    // every chapter in the unit without needing CS_UNIT_CHAPTERS here).
    // 'Activity' was never a real category value in this table (confirmed
    // live: the actual categories students save under are Notes, Worksheet,
    // Reflection, and Do Now) -- it silently never matched anything, and
    // Reflection/Do Now (two of the most common real submission types) were
    // missing entirely, so this almost never auto-cleared anyone and the
    // teacher was stuck manually clearing every blocked student by hand
    // every day. Per direction: any of the four real categories satisfies
    // the "notes" requirement; "worksheets" (the stricter, 2nd-failure
    // tier) still excludes bare "Notes" so a repeat failure needs more than
    // just notes again. A LENGTH floor screens out empty/near-empty draft
    // saves (confirmed live: submitted worksheets run 1900-21000 chars,
    // unsubmitted drafts run 0-113).
    const unitMatch = /^Unit(\d+)-Exam$/i.exec(examId);
    if (unitMatch) {
        const categories = requirement === 'notes'
            ? ['Notes', 'Worksheet', 'Reflection', 'Do Now']
            : ['Worksheet', 'Reflection', 'Do Now'];
        const placeholders = categories.map(() => '?').join(',');
        // js/cs-interactive.js builds three different chapter labels for the
        // same unit depending on which tab was open when notes were saved:
        // "Unit N - <chapter title>" from a chapter tab, but "Unit N Exam
        // Scratchpad" or "Unit N General" from the exam tab or no tab -- the
        // exact tab a student is sitting on right after failing an exam is
        // the EXAM tab, so a `LIKE 'Unit N - %'`-only match silently missed
        // the single most common real case (confirmed live: a student's
        // real post-fail notes saved under "Unit 2 Exam Scratchpad" never
        // satisfied this check). All three label shapes are equally real
        // work on this unit, so all three count.
        // Notes are SAVED, almost never "submitted" (confirmed live: 837 of
        // 934 unit-chapter Notes rows have is_submitted = 0), so requiring
        // is_submitted = 1 meant real post-fail notes (7,000+ chars) never
        // auto-cleared and the teacher still had to unlock by hand. For the
        // 'notes' tier, a saved entry with real content counts too -- the
        // 300-char floor stays well above empty/near-empty drafts (0-113
        // chars). Per direction, saved work counts for the 'worksheets' tier
        // too (only 73 of ~1,300 unit Worksheet rows are ever submitted); that
        // tier stays stricter only by excluding bare 'Notes' (see categories).
        const savedCounts = 'OR LENGTH(content) >= 300';
        // The test tab's scratchpad also saves as plain "Unit Exam Scratchpad", with no unit number (teacher
        // 2026-10-29: students' real post-fail notes were sitting there unseen, and every one of them landed on
        // the teacher's "approve notes" list). Those count when they were saved after the failed try.
        const lastAt = last.timestamp ? new Date(last.timestamp) : new Date('9999-12-31');
        const [qualifying] = await connection.execute(
            `SELECT id FROM turnins WHERE student_id = ?
             AND (chapter LIKE ? OR chapter = ? OR chapter = ? OR (chapter = 'Unit Exam Scratchpad' AND timestamp > ?))
             AND category IN (${placeholders})
             AND ((is_submitted = 1 AND LENGTH(content) > 100) ${savedCounts}) LIMIT 1`,
            [studentId, `Unit ${unitMatch[1]} - %`, `Unit ${unitMatch[1]} Exam Scratchpad`, `Unit ${unitMatch[1]} General`, lastAt, ...categories]
        );
        if (qualifying.length > 0) {
            await connection.execute(
                'INSERT INTO retake_clearances (student_id, exam_id, requirement, cleared_by) VALUES (?, ?, ?, ?)',
                [studentId, examId, requirement, 'auto-verified']
            );
            return { ok: true };
        }
    }

    // The student does it on their own: the next time they open the test, the check above finds the work and the
    // test unlocks by itself (teacher 2026-10-29: no teacher approval step).
    const message = requirement === 'notes'
        ? 'Before you retake this test, write your notes for this unit in your Comp Sci workspace (a full paragraph or more) and save them. Then come back here: the test unlocks by itself.'
        : 'Before you retake this test a second time, finish and save a worksheet or reflection for this unit in your Comp Sci workspace. Then come back here: the test unlocks by itself.';
    return { ok: false, requirement, message };
}

// Matches unit-test/exam and pre-test exam_ids specifically (CS: "Unit3-Exam",
// "Unit3-Pre", "Unit3-Pre-Score"; WD: "Ch5-Exam", "Ch5 Pre-Assessment [15
// pts]", "...-Score") -- deliberately narrow so regular assignments,
// projects, timeclock grading, etc. (which never match this) keep working
// even while this is on. Used by the outage kill-switch below, where
// pausing everything (including pre-tests) during a real DB-sync
// emergency is the intended behavior.
const TEST_EXAM_ID_PATTERN = /-Exam$|-Pre$|-Pre-Score$|Pre-Assessment/i;

// The 7am-4pm school-hours window applies to real unit exams ONLY, not
// pre-tests/pre-assessments -- those are meant to be assigned as prep
// work due before class (e.g. "Ch10 Pre-Scale and Pre-Assessment due
// Friday before you come to class"), which requires students to actually
// be able to take them from home. Kept separate from the broader
// TEST_EXAM_ID_PATTERN above on purpose.
const SCHOOL_HOURS_ONLY_PATTERN = /-Exam$/i;

router.post('/submit-exam', async (req, res) => {
    const { student_id, exam_id, score, total_points, question_details, chapter_title, report_type } = req.body;

    // This endpoint had no identity check at all -- any request naming any
    // student_id could write any score for any exam, no login required.
    // The real exam engines (examLogicWD.js/examLogicCS.js) only ever submit
    // the logged-in student's own id, so requiring the session to match
    // costs nothing legitimate; teacher-entered grades go through the
    // separate /admin/save-grade endpoint, not this one, so an admin/teacher
    // session is also allowed through for any student_id.
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.student_id && String(sessionUser.student_id) === String(student_id);
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    if (!isSelf && !isStaff) {
        return res.status(401).json({ error: 'Not authorized.' });
    }

    // Env-var gated so this can be flipped on/off per-server (e.g. only on
    // the droplet while it's standing in during a home-server outage)
    // without a code change or redeploy -- see OUTAGE-RUNBOOK.md.
    if (process.env.BLOCK_EXAM_SUBMISSIONS === 'true' && TEST_EXAM_ID_PATTERN.test(exam_id || '')) {
        return res.status(503).json({
            error: 'Unit tests and pre-tests are temporarily paused while the class database is being kept in sync. Please wait for your teacher to say it\'s okay to test, then try again.',
            testingPaused: true
        });
    }

    try {
        const outcome = await withConnection(async (connection) => {
        await ensureEnteredIcColumn(connection);

        if (SCHOOL_HOURS_ONLY_PATTERN.test(exam_id || '')) {
            const windowStatus = await isTestingWindowOpen(connection);
            if (!windowStatus.ok) {
                const message = windowStatus.reason === 'holiday'
                    ? `Testing is closed today (${windowStatus.label}). Please wait until the next school day.`
                    : 'Testing is only open 7am-4pm on school days. Please try again during school hours.';
                return { status: 503, body: { error: message, testingPaused: true } };
            }
        }

        const prereq = await checkUnitPrerequisite(connection, student_id, exam_id);
        if (!prereq.ok && prereq.final) {
            const reasons = [...prereq.missingExams.map(n => `take the Unit ${n} Test`),
                ...prereq.lowExams.map(x => `get ${prereq.earlyPct}% on the Unit ${x.unit} Test (now ${x.pct}%)`),
                ...prereq.missingProjects.map(n => `finish the Unit ${n} Project`)];
            const day = prereq.finalDay ? `It opens for your class on ${finalDayLabel(prereq.finalDay)}. ` : '';
            return { status: 403, body: { error: `The CS Final is locked. ${day}To take it early: ${reasons.join(', ')}.` } };
        }
        if (!prereq.ok) {
            const isWdChapter = /^Ch\d+-Exam$/.test(exam_id);
            const reasons = [];
            if (!prereq.preScaleOk) reasons.push(isWdChapter ? `this chapter's Pre-Scale` : `this unit's Pre-Scale`);
            if (!prereq.preTestOk) reasons.push(isWdChapter ? `this chapter's Pre-Assessment` : `this unit's Pre-Test (Diagnostic)`);
            if (!prereq.scoreOk) reasons.push(`a score of at least 60% on ${prereq.prevExamId}`);
            if (!prereq.projectOk) reasons.push(`this unit's Project (self AND peer review both submitted)`);
            return { status: 403, body: {
                error: `${exam_id} is locked — ${reasons.join(' and ')} required first.`
            } };
        }

        const retakeGate = await checkRetakeClearance(connection, student_id, exam_id);
        if (!retakeGate.ok) {
            return { status: 403, body: { error: retakeGate.message, retakeBlocked: true, requirement: retakeGate.requirement } };
        }

        // Every real assignment is already pre-seeded into `exams` (with a
        // real due date) via the admin Due Date Manager, so this endpoint
        // no longer auto-creates a catalog row for whatever exam_id/title
        // the client happens to send. That auto-create used to fire on
        // every not-yet-seeded submission -- fine when it just meant a
        // slightly-early assignment, but it's also exactly how a client-
        // side bug becomes a permanent, due-date-less gradebook column with
        // no validation at all: a browser translation extension corrupting
        // a lab title into Chinese, or assignment-uploader.js building a
        // slightly different exam_id string than the one already catalogued
        // (ch9_lab1 vs. the real Ch9-The Data Vault Lab), both silently
        // spawned their own permanent junk column instead of erroring.
        // The score itself is still recorded below either way -- this only
        // stops a phantom column from being created for it. If it's a
        // genuinely new assignment the catalog hasn't caught up to yet,
        // it'll have no title/due date in the gradebook until added there,
        // which is the visible signal that it needs to be.
        // The catalog's own total_points wins whenever the exam_id already
        // exists there -- a corrupted/mismatched client submission can, at
        // worst, get logged and skipped (see the warning below); it can no
        // longer silently overwrite a real assignment's point value the
        // way blindly trusting the client-supplied total_points would.
        const [existingExam] = await connection.execute(
            'SELECT total_points FROM exams WHERE exam_id = ? LIMIT 1', [exam_id]
        );
        let effectiveTotalPoints = total_points || 100;
        if (existingExam.length === 0) {
            console.warn(`[submit-exam] No catalog entry for exam_id "${exam_id}" (student ${student_id}) -- score recorded, but it won't show as a gradebook column until this assignment is added via the Due Date Manager.`);
        } else {
            effectiveTotalPoints = existingExam[0].total_points;
        }
        // Log every submission as its own attempt, in addition to the
        // keep-highest "current best" logic below — responses only ever
        // keeps one row per (student, exam_id), so this is the only place
        // attempt-by-attempt history (1st vs 2nd vs 3rd attempt) survives.
        const [attemptCountRows] = await connection.execute(
            'SELECT COUNT(*) AS n FROM exam_attempts WHERE student_id = ? AND exam_id = ?',
            [student_id, exam_id]
        );
        await connection.execute(
            'INSERT INTO exam_attempts (student_id, exam_id, attempt_number, score, total_points, timestamp) VALUES (?, ?, ?, ?, ?, NOW())',
            [student_id, exam_id, attemptCountRows[0].n + 1, score, effectiveTotalPoints]
        );

        // A CS unit project upload (assignment-uploader.js) never writes its
        // 0 placeholder to the gradebook: the attempt logged above is the
        // record that a file exists, and the grade itself only posts once
        // there's also a confirmed peer review (server/lib/csProjectGate.js).
        if (isGatedProject(exam_id)) {
            const gate = await syncCsProjectGrade(connection, student_id, exam_id);
            return { status: 200, body: { success: true, gradePosted: gate.posted, pending: gate.reason } };
        }

        const [existingRows] = await connection.execute(
            'SELECT score FROM responses WHERE student_id = ? AND exam_id = ?',
            [student_id, exam_id]
        );
        let shouldUpdate = true;
        if (existingRows.length > 0) {
            const existingScore = Number(existingRows[0].score) || 0;
            const newScore = Number(score) || 0;
            if (newScore <= existingScore) {
                shouldUpdate = false;
                console.log('[submit-exam] Keeping higher existing score:', existingScore, 'vs new:', newScore);
            }
        }
        if (shouldUpdate) {
            await connection.execute(
                'INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0) ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0',
                [student_id, exam_id, score, effectiveTotalPoints]
            );
        }
        // An AS student's WD2 chapter test also counts in their own AS
        // gradebook (server/lib/asChapterTests.js). Like the detail capture
        // below, it must never fail the real grade save.
        try {
            await syncAsChapterTest(connection, student_id, exam_id);
        } catch (asErr) {
            console.error('[submit-exam] failed to copy the score into the AS gradebook', asErr);
        }
        // Captures the same per-question detail the PDF report used to be
        // the only record of (server/routes/missed-questions.js), directly
        // off every real submission -- recorded regardless of shouldUpdate
        // above, since a retake attempt that didn't beat the existing score
        // is still real signal about which questions gave this student
        // trouble. Never allowed to fail the actual grade save: this is an
        // analytics side-effect, not the thing a student is waiting on.
        if (Array.isArray(question_details) && question_details.length > 0) {
            try {
                await insertQuestionDetails(connection, {
                    studentId: student_id, chapterTitle: chapter_title, reportType: report_type,
                    sourceFile: `live:${exam_id}:${student_id}:${Date.now()}`
                }, question_details);
            } catch (detailErr) {
                console.error('[submit-exam] failed to record question details', detailErr);
            }
        }

        return { status: 200, body: { success: true, keptHigher: !shouldUpdate } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save exam' }); }
});

router.get('/student/grades', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    try {
        const rows = await withConnection((connection) => connection.execute(
            `SELECT r.exam_id, r.score, r.timestamp, TRIM(e.title) AS title, e.total_points,
                    (SELECT COUNT(*) FROM exam_attempts ea
                      WHERE ea.student_id = r.student_id AND ea.exam_id = r.exam_id) AS attempts
             FROM responses r
             LEFT JOIN exams e ON r.exam_id = e.exam_id
             WHERE r.student_id = ?`,
            [student_id]
        ).then(([rows]) => rows));
        res.json({ responses: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch grades.' }); }
});

router.post('/admin/clear-all-assignments', async (req, res) => {
    try {
        await withConnection(async (connection) => {
            await connection.execute('DELETE FROM responses');
            await connection.execute('DELETE FROM exams');
        });
        res.json({ success: true, message: 'All assignments and grades cleared.' });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to clear assignments.' }); }
});

router.post('/admin/save-assignment', async (req, res) => {
    // due_date and instructions were accepted from the client and silently
    // dropped -- neither was ever written to the exams table, so a due date
    // set on a brand-new assignment column never actually saved in the
    // first place, with no error surfaced anywhere.
    const { exam_id, title, total_points, course_id, due_date, instructions } = req.body;
    try {
        await withConnection((connection) => connection.execute(
            'INSERT INTO exams (exam_id, title, total_points, course_id, due_date, instructions) VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE title=VALUES(title), total_points=VALUES(total_points), course_id=VALUES(course_id), due_date=VALUES(due_date), instructions=VALUES(instructions)',
            [exam_id, title, total_points, course_id, due_date || null, instructions || null]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save assignment' }); }
});

router.post('/admin/edit-assignment', async (req, res) => {
    // Same gap as save-assignment above -- due_date and instructions were
    // sent by the client on every edit (including edits that only touched
    // the due date) but never appeared in either UPDATE statement below, so
    // the change silently never persisted no matter how many times it was
    // re-entered through the gradebook's edit-column modal.
    const { old_exam_id, exam_id, title, total_points, course_id, due_date, instructions } = req.body;
    if (!old_exam_id || !exam_id) return res.status(400).json({ error: 'old_exam_id and exam_id are required' });
    try {
        await withConnection(async (connection) => {
            if (old_exam_id !== exam_id) {
                await connection.execute('UPDATE responses SET exam_id = ? WHERE exam_id = ?', [exam_id, old_exam_id]);
                await connection.execute('UPDATE exams SET exam_id = ?, title = ?, total_points = ?, course_id = ?, due_date = ?, instructions = ? WHERE exam_id = ?',
                    [exam_id, title, total_points, course_id, due_date || null, instructions || null, old_exam_id]);
            } else {
                await connection.execute('UPDATE exams SET title = ?, total_points = ?, course_id = ?, due_date = ?, instructions = ? WHERE exam_id = ?',
                    [title, total_points, course_id, due_date || null, instructions || null, exam_id]);
            }
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to edit assignment' }); }
});

router.post('/admin/delete-assignment', async (req, res) => {
    const { exam_id } = req.body;
    if (!exam_id || !String(exam_id).trim()) return res.status(400).json({ error: 'exam_id is required' });
    try {
        const examKey = String(exam_id).trim();
        await withConnection(async (connection) => {
            await connection.execute('DELETE FROM exams WHERE exam_id = ?', [examKey]);
            await connection.execute('DELETE FROM responses WHERE exam_id = ?', [examKey]);
        });
        res.json({ success: true, exam_id: examKey });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to delete assignment' }); }
});

// Mirrors gradeCalc.js's own PERIOD_COURSE_MAP -- used only to resolve a
// "group" scope value (e.g. "All-WD1") down to the course key its members
// share, so the heavy responses query below can be scoped to just the
// matching students instead of the whole school. Kept as a plain object
// here (not imported) since gradeCalc.js doesn't export it.
const PERIOD_COURSE_MAP = { A1: 'WD1', B2: 'WD2', A3: 'CS', A5: 'CS', B4: 'CS', B6: 'CS', B8: 'CS', INTV: 'INTV' };
function sectionCourseKey(sectionId) {
    const p = String(sectionId || '').trim().toUpperCase();
    if (PERIOD_COURSE_MAP[p]) return PERIOD_COURSE_MAP[p];
    const prefix = p.split('-')[0];
    return PERIOD_COURSE_MAP[prefix] || prefix;
}

// Lightweight -- just the distinct periods/groups a teacher can choose
// from, so the gradebook page can populate its period selector and let
// the teacher pick a scope BEFORE the (much heavier) full data pull below
// ever runs, instead of loading every student's entire grade history
// first and only filtering after the fact.
router.get('/admin/gradebook-periods', async (req, res) => {
    try {
        const periods = await withConnection(async (connection) => {
            const [students] = await connection.execute(
                `SELECT DISTINCT section_id FROM students WHERE (archived IS NULL OR archived = 0) AND school_year = ?`,
                [getCurrentSchoolYear()]
            );
            const [extra] = await connection.execute(`SELECT DISTINCT section_id FROM student_additional_sections`);
            return [...new Set([...students, ...extra].map(r => r.section_id))]
                .filter(p => p && p !== 'Teacher' && p !== 'Unassigned')
                .sort();
        });
        res.json({ periods });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch periods' }); }
});

router.get('/admin/master-gradebook-data', async (req, res) => {
    try {
        const result = await withConnection(async (connection) => {
        await ensureEnteredIcColumn(connection);
        await ensureOnTimeColumn(connection);
        const [students] = await connection.execute(
            `SELECT student_id, first_name, last_name, username, section_id
             FROM students
             WHERE (archived IS NULL OR archived = 0) AND school_year = ?
             ORDER BY last_name ASC, first_name ASC`,
            [getCurrentSchoolYear()]
        );

        // Attach each student's additional (non-primary) sections — e.g. a
        // student whose primary period is CS but who's also enrolled in
        // Intervention or a second real class — so the gradebook can show
        // and correctly weight them under each course they're actually in,
        // not just their primary one.
        const [extra] = await connection.execute(`
            SELECT sas.student_id, sas.section_id, COALESCE(c.course_name, '') AS course_name
            FROM student_additional_sections sas
            LEFT JOIN class_sections cs ON sas.section_id = cs.section_id
            LEFT JOIN courses c ON cs.course_id = c.course_id
        `);
        const extraByStudent = {};
        extra.forEach(r => {
            if (!extraByStudent[r.student_id]) extraByStudent[r.student_id] = [];
            extraByStudent[r.student_id].push({ section_id: r.section_id, course_name: r.course_name });
        });
        students.forEach(s => { s.additional_sections = extraByStudent[s.student_id] || []; });

        // Optional ?period= scope (a specific section like "A1", or a group
        // like "All-WD1") -- restricts which students' grade history the
        // expensive responses query below has to pull. Absent or "All"
        // keeps the original whole-school behavior so any other caller of
        // this endpoint is unaffected.
        //
        // Matches on EITHER the student's primary section_id or an
        // additional (non-primary) section -- a dual-enrolled student (e.g.
        // CS-primary, also rostered into a WD1 period) shows up, correctly
        // weighted with real scores, in every course's period view and
        // aggregate stats they're actually enrolled in. (A same-day attempt
        // to scope this to primary-section-only was reverted per the
        // teacher: dual-enrolled students must keep showing up in both.)
        const periodScope = String(req.query.period || 'All').trim();
        let scopedStudents = students;
        if (periodScope && periodScope !== 'All') {
            const isGroup = periodScope.startsWith('All-');
            const groupKey = isGroup ? periodScope.slice(4) : null;
            scopedStudents = students.filter(s => {
                const sections = [s.section_id, ...(s.additional_sections || []).map(a => a.section_id)];
                return isGroup
                    ? sections.some(sec => sectionCourseKey(sec) === groupKey)
                    : sections.includes(periodScope);
            });
        }

        const [exams] = await connection.execute(
            `SELECT e.exam_id, TRIM(e.title) AS title, e.total_points, e.course_id, e.category,
                    e.due_date, e.instructions, e.period_due_dates,
                    (cp.exam_id IS NOT NULL AND e.exam_id NOT REGEXP ?) AS is_project_milestone
             FROM exams e
             LEFT JOIN chapter_projects cp ON cp.exam_id = e.exam_id AND cp.course_id = e.course_id`,
            [WD_PROJECT_SQL]
        );
        const scopedIds = scopedStudents.map(s => s.student_id);
        const [grades] = scopedIds.length === 0 ? [[]] : await connection.execute(
            periodScope !== 'All'
                ? `SELECT student_id, exam_id, score, total_points, timestamp, entered_in_ic, on_time FROM responses WHERE student_id IN (${scopedIds.map(() => '?').join(',')})`
                : `SELECT student_id, exam_id, score, total_points, timestamp, entered_in_ic, on_time FROM responses`,
            periodScope !== 'All' ? scopedIds : []
        );
        const registry = {};
        // A clock-in day lists only the periods that met that day, so the
        // gradebook's period exemption shows EX for the rest instead of a
        // missing zero; a day no period met has no due date at all
        // (server/lib/clockinDays.js).
        const days = await loadClockinDays(connection);
        const sectionIds = [...new Set(students.flatMap(s => [s.section_id, ...(s.additional_sections || []).map(a => a.section_id)]).filter(Boolean))];
        // Only this semester's work (server/lib/semester.js): an exam with any due date in it, or none at all.
        // ?semester=all shows every semester.
        const sem = String(req.query.semester || '') === 'all' ? null : semester.live();
        const undated = new Set(), otherSemester = new Set();
        const staleUndated = !sem ? new Set() : await semester.lastSemestersUndated(connection,
            exams.filter(e => !clockinDate(e.exam_id) && !semester.allDues(e).length).map(e => e.exam_id), sem);
        exams.forEach(e => {
            if (sem) {
                const dues = clockinDate(e.exam_id) ? [clockinDate(e.exam_id)] : semester.allDues(e);
                if (staleUndated.has(e.exam_id)) { otherSemester.add(e.exam_id); return; }
                if (!dues.length) undated.add(e.exam_id);
                else if (!dues.some(d => semester.counts(sem, d))) { otherSemester.add(e.exam_id); return; }
            }
            let periodDueDates = {};
            if (e.period_due_dates) {
                try {
                    periodDueDates = typeof e.period_due_dates === 'string'
                        ? JSON.parse(e.period_due_dates) : e.period_due_dates;
                } catch (_) { periodDueDates = {}; }
            }
            let dueDate = formatDbDate(e.due_date);
            const day = clockinDate(e.exam_id);
            if (day) {
                const met = days.periodsOn(day) ? sectionIds.filter(s => days.meets(s, day)) : [];
                if (met.length) periodDueDates = Object.fromEntries(met.map(s => [s, day]));
                else dueDate = '';
            }
            registry[e.exam_id] = {
                title: e.title, maxPoints: e.total_points,
                dueDate, instructions: e.instructions || '',
                targetCourse: e.course_id || 'All', category: e.category,
                isProjectMilestone: !!e.is_project_milestone, periodDueDates
            };
        });
        // CS unit projects and WD chapter projects a student has started
        // (uploaded a file or submitted a review) that have no gradebook
        // score yet: shown as PENDING instead of blank (server/lib/csProjectGate.js).
        const [pendingRows] = await connection.execute(
            `SELECT DISTINCT p.student_id, p.exam_id FROM (
                 SELECT student_id, exam_id FROM exam_attempts WHERE exam_id REGEXP ?
                 UNION SELECT student_id, exam_id FROM project_grade_aggregates WHERE exam_id REGEXP ?
             ) p
             LEFT JOIN responses r ON r.student_id = p.student_id AND r.exam_id = p.exam_id
             WHERE r.id IS NULL`, [GATED_PROJECT_SQL, GATED_PROJECT_SQL]);
        const scopedSet = new Set(scopedIds.map(String));
        const pending = pendingRows.filter(r => scopedSet.has(String(r.student_id)));
        // Extra school days on assignments, per student (accommodation plans), for the gradebook's due dates
        const ext = await accommodations.settingsMap(connection);
        const extensions = {};
        scopedStudents.forEach(s => { const e = ext.get(String(s.student_id)); if (e && e.extraDays) extensions[s.student_id] = e.extraDays; });
        // Late enrollees: the day each joined each course; the gradebook counts nothing before it as missing
        const late = await lateEnrollment.lateMap(connection);
        const joined = {};
        scopedStudents.forEach(s => { const j = late.get(String(s.student_id)); if (j) joined[s.student_id] = j; });
        // Every attempt at a unit/chapter test or final, for the gradebook's
        // test history (first date taken, each retake's date and score, last
        // date). responses keeps only the best score; exam_attempts logs each
        // student submission (teacher-typed scores never add a row).
        // { studentId: { examId: [[score, total, 'YYYY-MM-DD HH:MM'], ...] } }, oldest first.
        const [attemptRows] = scopedIds.length === 0 ? [[]] : await connection.execute(
            `SELECT student_id, exam_id, score, total_points, DATE_FORMAT(timestamp, '%Y-%m-%d %H:%i') AS taken
             FROM exam_attempts WHERE exam_id LIKE '%Exam%'
             ORDER BY timestamp ASC, attempt_number ASC, id ASC`);
        const testAttempts = {};
        attemptRows.forEach(r => {
            if (!scopedSet.has(String(r.student_id))) return;
            const byExam = testAttempts[r.student_id] || (testAttempts[r.student_id] = {});
            (byExam[r.exam_id] || (byExam[r.exam_id] = [])).push([
                r.score === null ? null : Number(r.score), r.total_points === null ? null : Number(r.total_points), r.taken]);
        });
        // This semester's scores only: an exam left out above takes its scores with it, and an undated one
        // keeps only what was turned in this semester
        const semGrades = !sem ? grades : grades.filter(g => !otherSemester.has(g.exam_id)
            && (!undated.has(g.exam_id) || semester.counts(sem, '', g.score, g.timestamp)));
        return { students: scopedStudents, assignments: registry, grades: semGrades, pending, extensions, joined, testAttempts,
            offDays: Object.keys(extensions).length ? [...accommodations.offDays()] : [] };
        });
        res.json(result);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch gradebook' }); }
});

router.post('/admin/save-grade', async (req, res) => {
    const { student_id, exam_id, score, total_points } = req.body;
    if (!student_id || !exam_id) return res.status(400).json({ error: 'student_id and exam_id are required' });
    try {
        await withConnection(async (connection) => {
            await ensureEnteredIcColumn(connection);
            await connection.execute(
                'INSERT IGNORE INTO exams (exam_id, title, total_points, course_id) VALUES (?, ?, ?, ?)',
                [exam_id, exam_id, Number(total_points) || 100, 'All']
            );
            await connection.execute(
                `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic)
                 VALUES (?, ?, ?, ?, NOW(), 0)
                 ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0`,
                [student_id, exam_id, score !== undefined ? String(score) : '', Number(total_points) || 100]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save grade' }); }
});

router.post('/admin/batch-update-grades', async (req, res) => {
    const { batch } = req.body;
    if (!Array.isArray(batch) || batch.length === 0) {
        return res.status(400).json({ error: 'batch array is required' });
    }
    try {
        const saved = await withConnection(async (connection) => {
            await ensureEnteredIcColumn(connection);
            await connection.beginTransaction();
            try {
                let saved = 0;
                for (const entry of batch) {
                    const studentId = String(entry.studentId || '').trim();
                    const updates = entry.updates || {};
                    if (!studentId) continue;
                    for (const [examId, gradeData] of Object.entries(updates)) {
                        const score = gradeData.score !== undefined ? String(gradeData.score) : '';
                        const maxPts = Number(gradeData.max) || 100;
                        await connection.execute(
                            'INSERT IGNORE INTO exams (exam_id, title, total_points, course_id) VALUES (?, ?, ?, ?)',
                            [examId, examId, maxPts, 'All']
                        );
                        await connection.execute(
                            `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic)
                             VALUES (?, ?, ?, ?, NOW(), 0)
                             ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0`,
                            [studentId, examId, score, maxPts]
                        );
                        saved++;
                    }
                }
                await connection.commit();
                return saved;
            } catch (txErr) {
                await connection.rollback();
                throw txErr;
            }
        });
        res.json({ result: 'success', saved });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to batch update grades' });
    }
});

// The client sends the exact (student_id, exam_id) pairs it currently has
// highlighted yellow in whatever view is on screen -- scoped to a single
// period filter, or every yellow cell if the filter is "All" -- rather than
// this endpoint trying to re-derive "current view" itself.
// Called client-side (examLogicCS.js) before a unit exam even starts, so a
// blocked student sees a locked screen instead of retaking the test and
// only finding out at submit time that the score won't be accepted.
router.get('/exam/retake-status', requireSelfOrStaff(), async (req, res) => {
    const { student_id, exam_id } = req.query;
    if (!student_id || !exam_id) return res.status(400).json({ error: 'student_id and exam_id are required' });
    try {
        const status = await withConnection((connection) => checkRetakeClearance(connection, student_id, exam_id));
        res.json(status);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to check retake status' }); }
});

// Called client-side (examLogicCS.js, examLogicWD.js) before a test starts,
// so a student outside the testing window sees a locked screen up front
// rather than finishing the whole test and only finding out at submit time.
router.get('/exam/testing-window-status', requireLogin, async (req, res) => {
    try {
        const status = await withConnection((connection) => isTestingWindowOpen(connection));
        res.json(status);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to check testing window' }); }
});

router.post('/admin/retake-clearance', async (req, res) => {
    const { student_id, exam_id, requirement, cleared_by } = req.body;
    if (!student_id || !exam_id || !['notes', 'worksheets'].includes(requirement)) {
        return res.status(400).json({ error: 'student_id, exam_id, and a valid requirement are required' });
    }
    try {
        await withConnection(async (connection) => {
            await ensureRetakeClearanceTable(connection);
            await connection.execute(
                'INSERT INTO retake_clearances (student_id, exam_id, requirement, cleared_by) VALUES (?, ?, ?, ?)',
                [student_id, exam_id, requirement, cleared_by || null]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save clearance' }); }
});

// Unlocks the NEXT unit exam for a student stuck below 60% after 3+ real
// attempts on the current one -- see ensureUnitPrereqOverridesTable/
// checkUnitPrerequisite above. unit_exam_id is the exam being unlocked
// (e.g. a student stuck on Unit2 gets 'Unit3-Exam' unlocked).
router.post('/admin/unit-prereq-override', async (req, res) => {
    const { student_id, unit_exam_id, cleared_by } = req.body;
    if (!student_id || !unit_exam_id) {
        return res.status(400).json({ error: 'student_id and unit_exam_id are required' });
    }
    try {
        await withConnection(async (connection) => {
            await ensureUnitPrereqOverridesTable(connection);
            await connection.execute(
                `INSERT INTO unit_prereq_overrides (student_id, unit_exam_id, cleared_by) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE cleared_by = VALUES(cleared_by), cleared_at = NOW()`,
                [student_id, unit_exam_id, cleared_by || null]
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save override' }); }
});

// Today's daily code for the teacher's agenda page corner stamp. Under
// /admin/, so server/api.js only answers it for a staff session.
router.get('/admin/daily-code', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ code: dailyOverrideCode() });
});

// The exam pages' cooldown/attempt-limit "Override" box sends the typed code
// here instead of checking it in the browser (the formula used to ship in
// examLogicCS.js/examLogicWD.js, so any student could compute it). Wrong
// guesses are limited per student so a 6-digit code can't be guessed.
const codeFailures = new Map(); // student_id -> [timestamps]
router.post('/exam/verify-daily-code', requireLogin, (req, res) => {
    const who = String(req.session.user.student_id || req.session.user.username || '');
    const recent = (codeFailures.get(who) || []).filter(t => Date.now() - t < 15 * 60 * 1000);
    if (recent.length >= 10) return res.status(429).json({ ok: false, error: 'Too many tries. Wait 15 minutes.' });
    if (isValidDailyCode(req.body?.code)) { codeFailures.delete(who); return res.json({ ok: true }); }
    codeFailures.set(who, [...recent, Date.now()]);
    res.json({ ok: false });
});

// Student-reachable (unlike /admin/unit-prereq-override): the exam page's
// own pre-check needs the real answer, overrides included, not just the
// raw previous-exam score -- otherwise a student stays stuck on "This Unit
// Is Locked" forever even after a teacher clears them from the admin tool,
// since this is the gate that runs before the exam ever loads.
router.get('/exam/check-prerequisite', async (req, res) => {
    const { student_id, exam_id } = req.query;
    if (!student_id || !exam_id) return res.status(400).json({ error: 'student_id and exam_id are required' });
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.student_id && String(sessionUser.student_id) === String(student_id);
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    if (!isSelf && !isStaff) return res.status(401).json({ error: 'Not authorized.' });
    try {
        const result = await withConnection((connection) => checkUnitPrerequisite(connection, student_id, exam_id));
        res.json(result);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to check prerequisite' }); }
});

// The exam-page equivalent of /admin/unit-prereq-override -- reachable by
// the student's own session (the code itself is the real authorization,
// same trust model as the existing cooldown override), so a teacher can
// clear this from the student's own screen instead of a separate admin
// page, exactly like the cooldown override already works.
router.post('/exam/unlock-prereq', async (req, res) => {
    const { student_id, unit_exam_id, code } = req.body;
    if (!student_id || !unit_exam_id || !code) {
        return res.status(400).json({ error: 'student_id, unit_exam_id, and code are required' });
    }
    const sessionUser = req.session?.user;
    const isSelf = sessionUser?.student_id && String(sessionUser.student_id) === String(student_id);
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    if (!isSelf && !isStaff) return res.status(401).json({ error: 'Not authorized.' });
    if (!isValidDailyCode(code)) {
        return res.status(403).json({ error: 'Incorrect code.' });
    }
    try {
        await withConnection(async (connection) => {
            await ensureUnitPrereqOverridesTable(connection);
            await connection.execute(
                `INSERT INTO unit_prereq_overrides (student_id, unit_exam_id, cleared_by) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE cleared_by = VALUES(cleared_by), cleared_at = NOW()`,
                [student_id, unit_exam_id, 'daily-code']
            );
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save override' }); }
});

router.post('/admin/mark-grades-entered-ic', async (req, res) => {
    const { pairs } = req.body;
    if (!Array.isArray(pairs) || pairs.length === 0) {
        return res.status(400).json({ error: 'pairs array is required' });
    }
    try {
        await withConnection(async (connection) => {
            await ensureEnteredIcColumn(connection);
            await connection.beginTransaction();
            try {
                for (const { student_id, exam_id } of pairs) {
                    if (!student_id || !exam_id) continue;
                    await connection.execute(
                        'UPDATE responses SET entered_in_ic = 1 WHERE student_id = ? AND exam_id = ?',
                        [student_id, exam_id]
                    );
                }
                await connection.commit();
            } catch (txErr) {
                await connection.rollback();
                throw txErr;
            }
        });
        res.json({ success: true, marked: pairs.length });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to mark grades entered' });
    }
});

// ========================================================
// PRE-TEST / EXAM ATTEMPT ANALYTICS
// ========================================================
// Web Design chapters in the new 8 + 8 order (js/wd-chapters.js); ids stay internal, labels show the new number.
const WD_CH = require('../lib/wdChapters');
const ATTEMPT_ANALYTICS_CONFIG = {
    CS: {
        courseId: '10003GS',
        chapters: [1, 2, 3, 4, 5, 6, 7],
        label: (n) => `Unit ${n}`,
        preExamId: (n) => `Unit${n}-Pre-Score`,
        examExamId: (n) => `Unit${n}-Exam`,
        periods: ['A3', 'A5', 'B4', 'B6', 'B8']
    },
    WD1: {
        courseId: '05254G1S',
        chapters: WD_CH.list.filter(c => c.year === 1).map(c => c.id),
        label: (n) => `Chapter ${WD_CH.num(n)}`,
        preExamId: (n) => `Ch${n} Pre-Assessment [15 pts]-Score`,
        examExamId: (n) => `Ch${n}-Exam`,
        periods: ['A1']
    },
    WD2: {
        courseId: '05254G2S',
        // 9 (JS Intro) stays listed for this year's Web Design 2, who took it in fall 2026.
        chapters: [9, ...WD_CH.list.filter(c => c.year === 2).map(c => c.id)],
        label: (n) => `Chapter ${WD_CH.num(n)}${WD_CH.fromId(n) && WD_CH.fromId(n).part ? (WD_CH.fromId(n).part === 1 ? 'a' : 'b') : ''}`,
        preExamId: (n) => `Ch${n} Pre-Assessment [15 pts]-Score`,
        examExamId: (n) => `Ch${n}-Exam`,
        periods: ['B2']
    }
};

function summarizeAttempts(rows) {
    const pcts = rows.filter(r => Number(r.total_points) > 0).map(r => (Number(r.score) / Number(r.total_points)) * 100);
    if (pcts.length === 0) return { count: 0, avgPercent: null, masteryPercent: null };
    const avg = pcts.reduce((a, b) => a + b, 0) / pcts.length;
    const masteryCount = pcts.filter(p => p >= 80).length;
    return {
        count: pcts.length,
        avgPercent: Math.round(avg * 10) / 10,
        masteryPercent: Math.round((masteryCount / pcts.length) * 1000) / 10
    };
}

router.get('/admin/attempt-analytics', async (req, res) => {
    const courseKey = String(req.query.course || '').toUpperCase();
    const config = ATTEMPT_ANALYTICS_CONFIG[courseKey];
    if (!config) return res.status(400).json({ error: 'course must be CS, WD1, or WD2' });

    try {
        const resultUnits = await withConnection(async (connection) => {

        // Active, current-year students in this course, with their period --
        // every row below is scoped to only these students, "All Periods"
        // included, so stray/other-course/other-year data never leaks in.
        const [students] = await connection.execute(
            `SELECT student_id, section_id FROM students
             WHERE (archived IS NULL OR archived = 0) AND school_year = ? AND section_id IN (${config.periods.map(() => '?').join(',')})`,
            [getCurrentSchoolYear(), ...config.periods]
        );
        const periodByStudent = {};
        students.forEach(s => { periodByStudent[s.student_id] = s.section_id; });
        const showAllRow = config.periods.length > 1;

        const units = [];
        for (const n of config.chapters) {
            const preExamId = config.preExamId(n);
            const examExamId = config.examExamId(n);

            const [preAttemptRows] = await connection.execute(
                'SELECT student_id, attempt_number, score, total_points FROM exam_attempts WHERE exam_id = ?',
                [preExamId]
            );
            const [preResponseRows] = await connection.execute(
                'SELECT student_id, score, total_points FROM responses WHERE exam_id = ?',
                [preExamId]
            );
            const [examAttemptRows] = await connection.execute(
                'SELECT student_id, attempt_number, score, total_points FROM exam_attempts WHERE exam_id = ?',
                [examExamId]
            );
            const [examResponseRows] = await connection.execute(
                'SELECT student_id, score, total_points FROM responses WHERE exam_id = ?',
                [examExamId]
            );

            // Pretest attempt 1: use the logged attempt when one exists;
            // otherwise backfill from the student's current gradebook score
            // (everything taken before attempt logging went live has no
            // logged attempt at all, so this is the only data available).
            const preAttempt1 = {};
            preAttemptRows.filter(r => r.attempt_number === 1).forEach(r => { preAttempt1[r.student_id] = r; });
            preResponseRows.forEach(r => { if (!preAttempt1[r.student_id]) preAttempt1[r.student_id] = r; });

            // Cumulative, not siloed: only students who scored low enough to
            // need a retake show up in a raw "2nd attempt" bucket, so
            // comparing that group's average against everyone's 1st-attempt
            // average makes retaking look like it hurts, when it's really
            // just measuring a different (weaker) subgroup. Instead, track
            // each student's BEST score so far through attempt 1, through
            // attempt 2, and through attempt 3+ -- the same population every
            // time, carried forward when they didn't retake, so the number
            // can only hold steady or improve as more attempts are allowed.
            const attemptsByStudent = {};
            examAttemptRows.forEach(r => {
                if (!attemptsByStudent[r.student_id]) attemptsByStudent[r.student_id] = [];
                attemptsByStudent[r.student_id].push(r);
            });
            examResponseRows.forEach(r => {
                if (!attemptsByStudent[r.student_id]) attemptsByStudent[r.student_id] = [{ attempt_number: 1, score: r.score, total_points: r.total_points }];
            });

            const cumulativeByStudent = {};
            Object.entries(attemptsByStudent).forEach(([sid, attempts]) => {
                let through1 = null, through2 = null, through3 = null;
                attempts.forEach(a => {
                    if (!(Number(a.total_points) > 0)) return;
                    const p = (Number(a.score) / Number(a.total_points)) * 100;
                    if (a.attempt_number <= 1) through1 = through1 === null ? p : Math.max(through1, p);
                    if (a.attempt_number <= 2) through2 = through2 === null ? p : Math.max(through2, p);
                    through3 = through3 === null ? p : Math.max(through3, p);
                });
                // Whether this student actually sat a 2nd/3rd attempt --
                // distinct from through2/through3 above, which carry a
                // non-retaker's best score forward so the cumulative
                // average/mastery stay a whole-class number. This tracks
                // real retake participation instead, so "how many students
                // needed a retake" doesn't get diluted into the same
                // whole-class count reported for every tier.
                const took2 = attempts.some(a => a.attempt_number >= 2);
                const took3 = attempts.some(a => a.attempt_number >= 3);
                if (through2 === null) through2 = through1;
                if (through3 === null) through3 = through2;
                cumulativeByStudent[sid] = { through1, through2, through3, took2, took3 };
            });

            function summarizeCumulative(vals) {
                const pcts = vals.filter(v => v !== null);
                if (pcts.length === 0) return { count: 0, avgPercent: null, masteryPercent: null };
                const avg = pcts.reduce((a, b) => a + b, 0) / pcts.length;
                const masteryCount = pcts.filter(p => p >= 80).length;
                return {
                    count: pcts.length,
                    avgPercent: Math.round(avg * 10) / 10,
                    masteryPercent: Math.round((masteryCount / pcts.length) * 1000) / 10
                };
            }

            const periodsToShow = showAllRow ? [...config.periods, 'All'] : [...config.periods];
            const periodRows = periodsToShow.map(period => {
                const inScope = (studentId) => periodByStudent[studentId] !== undefined && (period === 'All' || periodByStudent[studentId] === period);

                const preRowsForPeriod = Object.entries(preAttempt1).filter(([sid]) => inScope(sid)).map(([, r]) => r);
                const pretest = summarizeAttempts(preRowsForPeriod);

                const relevantCumulative = Object.entries(cumulativeByStudent).filter(([sid]) => inScope(sid)).map(([, v]) => v);
                // avgPercent/masteryPercent stay fully cumulative (computed
                // over the whole scoped population's best score so far) --
                // only `count` is overridden on the retake tiers, to mean
                // "how many students actually sat this attempt" instead of
                // "how many are included in the cumulative average" (which
                // is the same whole-class number on every tier and isn't
                // what "how many need a retake" is asking).
                const examAttemptsForPeriod = {
                    '1': summarizeCumulative(relevantCumulative.map(v => v.through1)),
                    '2': { ...summarizeCumulative(relevantCumulative.map(v => v.through2)), count: relevantCumulative.filter(v => v.took2).length },
                    '3+': { ...summarizeCumulative(relevantCumulative.map(v => v.through3)), count: relevantCumulative.filter(v => v.took3).length }
                };

                return { period, pretest: { count: pretest.count, avgPercent: pretest.avgPercent }, examAttempts: examAttemptsForPeriod };
            });

            units.push({ unit: n, label: config.label(n), periods: periodRows });
        }

        return units;
        });
        res.json({ course: courseKey, units: resultUnits });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to compute attempt analytics' }); }
});

// Public, no-login-required aggregate for the shareable Curriculum
// Documentation page (admin/tools/curriculum-documentation.html) -- this
// path deliberately does NOT start with /admin/, so the blanket staff-only
// gate in server/api.js never applies to it. Everything it returns is a
// whole-class number (no per-period breakdown, no student_id, no names).
// Pre/Post-Assessment averages show regardless of class size (an average
// alone never discloses any one student's score, even at n=1 -- explicit
// call, since some periods here run well under 5 students). Retake counts
// and metacognition quotes are the pieces that DO get withheld below
// MIN_PUBLIC_N -- a "2 of 4 retook" count or a named reflection is a much
// smaller crowd to hide inside than an average is. This intentionally does
// NOT reuse the exact rows the staff-only /admin/attempt-analytics above
// returns -- that one keeps full per-period precision for the teacher's
// own use; this one is a separate, deliberately coarser view meant for an
// external audience.
const MIN_PUBLIC_N = 5;

router.get('/public/curriculum-analytics', async (req, res) => {
    const courseKey = String(req.query.course || '').toUpperCase();
    const config = ATTEMPT_ANALYTICS_CONFIG[courseKey];
    if (!config) return res.status(400).json({ error: 'course must be CS, WD1, or WD2' });

    try {
        const resultUnits = await withConnection(async (connection) => {

        const [students] = await connection.execute(
            `SELECT student_id FROM students
             WHERE (archived IS NULL OR archived = 0) AND school_year = ? AND section_id IN (${config.periods.map(() => '?').join(',')})`,
            [getCurrentSchoolYear(), ...config.periods]
        );
        const activeIds = new Set(students.map(s => String(s.student_id)));
        const inScope = (sid) => activeIds.has(String(sid));

        // Which chapters in this course actually have the end-of-chapter
        // self/peer project-grading system turned on (admin/rubrics.html /
        // js/student/project-grading.js) -- that flow, not the proficiency
        // scale's pre-test gateway, is what carries the real open-ended
        // reflection ("hardest part & strategy", "what I'd do differently")
        // and the peer Critique Sandwich. Matched by the leading digits in
        // chapter_projects.chapter_id (stored like "CH01", "CH09") against
        // this course's chapter/unit numbers, so a chapter with nothing
        // configured yet just reports as unavailable instead of a fabricated 0.
        const [projectRows] = await connection.execute(
            'SELECT chapter_id, exam_id, project_title FROM chapter_projects WHERE course_id = ? AND is_active = 1',
            [config.courseId]
        );
        const projectByNum = {};
        projectRows.forEach(p => {
            const m = String(p.chapter_id).match(/(\d+)/);
            if (m) projectByNum[Number(m[1])] = p;
        });

        function summarize(vals) {
            const pcts = vals.filter(v => v !== null && v !== undefined);
            if (pcts.length === 0) return { count: 0, avgPercent: null, masteryPercent: null };
            const avg = pcts.reduce((a, b) => a + b, 0) / pcts.length;
            const masteryCount = pcts.filter(p => p >= 80).length;
            return {
                count: pcts.length,
                avgPercent: Math.round(avg * 10) / 10,
                masteryPercent: Math.round((masteryCount / pcts.length) * 1000) / 10
            };
        }
        const suppress = (s) => (s.count < MIN_PUBLIC_N ? { count: s.count, avgPercent: null, masteryPercent: null } : s);

        const units = [];
        for (const n of config.chapters) {
            const preExamId = config.preExamId(n);
            const examExamId = config.examExamId(n);

            const [preAttemptRows] = await connection.execute(
                'SELECT student_id, attempt_number, score, total_points FROM exam_attempts WHERE exam_id = ?', [preExamId]);
            const [preResponseRows] = await connection.execute(
                'SELECT student_id, score, total_points FROM responses WHERE exam_id = ?', [preExamId]);
            const [examAttemptRows] = await connection.execute(
                'SELECT student_id, attempt_number, score, total_points FROM exam_attempts WHERE exam_id = ?', [examExamId]);
            const [examResponseRows] = await connection.execute(
                'SELECT student_id, score, total_points FROM responses WHERE exam_id = ?', [examExamId]);

            const preAttempt1 = {};
            preAttemptRows.filter(r => r.attempt_number === 1 && inScope(r.student_id)).forEach(r => { preAttempt1[r.student_id] = r; });
            preResponseRows.filter(r => inScope(r.student_id)).forEach(r => { if (!preAttempt1[r.student_id]) preAttempt1[r.student_id] = r; });
            const pretest = summarizeAttempts(Object.values(preAttempt1));

            const attemptsByStudent = {};
            examAttemptRows.filter(r => inScope(r.student_id)).forEach(r => {
                if (!attemptsByStudent[r.student_id]) attemptsByStudent[r.student_id] = [];
                attemptsByStudent[r.student_id].push(r);
            });
            examResponseRows.filter(r => inScope(r.student_id)).forEach(r => {
                if (!attemptsByStudent[r.student_id]) attemptsByStudent[r.student_id] = [{ attempt_number: 1, score: r.score, total_points: r.total_points }];
            });

            const through1Vals = [], through2Vals = [], through3Vals = [];
            let took2 = 0, took3 = 0;
            Object.values(attemptsByStudent).forEach(attempts => {
                let through1 = null, through2 = null, through3 = null;
                attempts.forEach(a => {
                    if (!(Number(a.total_points) > 0)) return;
                    const p = (Number(a.score) / Number(a.total_points)) * 100;
                    if (a.attempt_number <= 1) through1 = through1 === null ? p : Math.max(through1, p);
                    if (a.attempt_number <= 2) through2 = through2 === null ? p : Math.max(through2, p);
                    through3 = through3 === null ? p : Math.max(through3, p);
                });
                if (through1 !== null) through1Vals.push(through1);
                if (attempts.some(a => a.attempt_number >= 2)) took2++;
                if (attempts.some(a => a.attempt_number >= 3)) took3++;
                through2Vals.push(through2 !== null ? through2 : through1);
                through3Vals.push(through3 !== null ? through3 : (through2 !== null ? through2 : through1));
            });

            // Metacognition = real completion of the end-of-chapter project's
            // self-assessment (with its two required reflection prompts) and
            // peer review (with its required Critique Sandwich) -- both now
            // block submission with an empty feedback field client-side
            // (js/student/project-grading.js), so a non-empty `feedback` row
            // here means the reflection genuinely happened, not just a
            // rubric click. Participation counts aren't suppressed like the
            // score/mastery figures above -- a count of who reflected
            // doesn't reveal anyone's performance, only that they did it.
            let metacognition = null;
            const proj = projectByNum[n];
            if (proj) {
                // Only first_name is ever selected here -- never student_id or
                // last_name -- because this whole route is unauthenticated and
                // public. Stripping it server-side is the actual control; a
                // frontend that simply doesn't display a field is not one,
                // since the raw JSON response is visible to anyone regardless
                // of what the page renders.
                const [selfRows] = await connection.execute(
                    `SELECT pe.student_id, pe.feedback, s.first_name FROM project_evaluations pe
                     JOIN students s ON s.student_id = pe.student_id
                     WHERE pe.exam_id = ? AND pe.evaluator_type = 'self' AND pe.feedback IS NOT NULL AND TRIM(pe.feedback) <> ''
                     ORDER BY pe.updated_at ASC`,
                    [proj.exam_id]
                );
                const [peerRows2] = await connection.execute(
                    `SELECT DISTINCT student_id FROM project_evaluations
                     WHERE exam_id = ? AND evaluator_type = 'peer' AND feedback IS NOT NULL AND TRIM(feedback) <> ''`,
                    [proj.exam_id]
                );
                const scopedSelf = selfRows.filter(r => inScope(r.student_id));
                metacognition = {
                    projectTitle: proj.project_title,
                    selfReflectedCount: scopedSelf.length,
                    peerReviewedCount: peerRows2.filter(r => inScope(r.student_id)).length,
                    rosterCount: activeIds.size,
                    quotes: scopedSelf.map(r => ({ firstName: r.first_name || 'A student', feedback: r.feedback }))
                };
            }

            units.push({
                unit: n,
                label: config.label(n),
                // Pre/Post averages are shown regardless of class size --
                // an average alone doesn't disclose any one student's score,
                // unlike the retake counts/quotes below, which do get
                // suppressed since a tiny class can make those identifying.
                pretest: pretest,
                exam1: summarize(through1Vals),
                retake2: { count: took2, ...suppress(summarize(through2Vals)) },
                retake3: { count: took3, ...suppress(summarize(through3Vals)) },
                metacognition
            });
        }

        return units;
        });
        res.json({ course: courseKey, units: resultUnits });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to compute public curriculum analytics' }); }
});

// Replaces api/admin/get-due-dates.php and api/admin/save-due-dates.php --
// both had zero server-side auth (anyone could rewrite every assignment's
// due date and points, and silently wipe/rebuild the due-date entries on
// the shared calendar). Kept at the exact .php-suffixed path admin/due-
// dates.html already calls; both sit under /admin/ so the blanket admin
// gate in server/api.js already covers them like every other route here.
router.get('/admin/get-due-dates', async (req, res) => {
    try {
        const result = await withConnection(async (connection) => {
            const [examRows] = await connection.execute(
                'SELECT exam_id, title, total_points, course_id, due_date, period_due_dates FROM exams ORDER BY exam_id'
            );
            const exams = {};
            examRows.forEach(r => {
                exams[r.exam_id] = {
                    ...r,
                    due_date: formatDbDate(r.due_date),
                    period_due_dates: r.period_due_dates ? JSON.parse(r.period_due_dates) : {}
                };
            });
            const [sectionRows] = await connection.execute(`
                SELECT section_id FROM class_sections WHERE section_id IS NOT NULL AND section_id != ''
                UNION
                SELECT DISTINCT section_id FROM students WHERE section_id IS NOT NULL AND section_id != '' AND section_id != 'Teacher'
                ORDER BY section_id
            `);
            return { exams, sections: sectionRows.map(r => r.section_id) };
        });
        res.json(result);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch due dates' }); }
});

const DUE_DATE_COURSE_BUCKETS = { '05254G1S': 'WD1', '05254G2S': 'WD2', '10003GS': 'CS' };

router.post('/admin/save-due-dates', async (req, res) => {
    const assignments = req.body?.assignments;
    const doCalSync = req.body?.sync_calendar !== undefined ? !!req.body.sync_calendar : true;
    if (!Array.isArray(assignments)) return res.status(400).json({ error: 'assignments must be an array' });
    if (assignments.length === 0) return res.json({ success: true, exams_saved: 0, calendar_synced: 0 });

    try {
        const { saved, calSynced } = await withConnection(async (connection) => {
        let saved = 0;
        for (const a of assignments) {
            const examId = String(a.exam_id || '').trim();
            if (!examId) continue;
            const title = String(a.title || examId).trim();
            const pts = parseInt(a.total_points, 10) || 100;
            const dueDate = a.due_date || null;
            const courseId = String(a.course_id || 'cs').trim();
            const pdd = a.period_due_dates && Object.keys(a.period_due_dates).length ? JSON.stringify(a.period_due_dates) : null;
            await connection.execute(
                `INSERT INTO exams (exam_id, title, total_points, due_date, course_id, period_due_dates)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE title = VALUES(title), total_points = VALUES(total_points),
                   due_date = VALUES(due_date), course_id = VALUES(course_id), period_due_dates = VALUES(period_due_dates)`,
                [examId, title, pts, dueDate, courseId, pdd]
            );
            saved++;
        }

        let calSynced = 0;
        if (doCalSync) {
            await connection.execute(`
                CREATE TABLE IF NOT EXISTS calendar_events (
                    id INT AUTO_INCREMENT PRIMARY KEY, event_date DATE NOT NULL, title VARCHAR(255) NOT NULL,
                    type VARCHAR(20) NOT NULL DEFAULT 'none', description TEXT, all_day TINYINT(1) NOT NULL DEFAULT 1,
                    start_time TIME DEFAULT NULL, end_time TIME DEFAULT NULL, source VARCHAR(20) NOT NULL DEFAULT 'manual',
                    course_bucket VARCHAR(10) DEFAULT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    KEY idx_date (event_date)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);
            await connection.execute(`DELETE FROM calendar_events WHERE source = 'due_date'`);

            for (const a of assignments) {
                const courseId = String(a.course_id || '').trim();
                const bucket = DUE_DATE_COURSE_BUCKETS[courseId] || null;
                const course = (courseId || 'CS').toUpperCase();
                const title = String(a.title || a.exam_id || '').trim();
                const desc = `${course} – ${title}`;

                if (a.due_date) {
                    await connection.execute(
                        `INSERT INTO calendar_events (event_date, title, type, description, all_day, source, course_bucket)
                         VALUES (?, ?, 'none', ?, 1, 'due_date', ?)`,
                        [a.due_date, `${title} Due`, desc, bucket]
                    );
                    calSynced++;
                }
                if (a.period_due_dates && typeof a.period_due_dates === 'object') {
                    for (const [period, pDate] of Object.entries(a.period_due_dates)) {
                        if (!pDate) continue;
                        await connection.execute(
                            `INSERT INTO calendar_events (event_date, title, type, description, all_day, source, course_bucket)
                             VALUES (?, ?, 'none', ?, 1, 'due_date', ?)`,
                            [pDate, `${title} Due – Period ${period}`, `${course} – ${title} [Period ${period}]`, bucket]
                        );
                        calSynced++;
                    }
                }
            }
        }

        return { saved, calSynced };
        });
        res.json({ success: true, exams_saved: saved, calendar_synced: calSynced });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Save failed: ' + err.message }); }
});

module.exports = router;
module.exports.checkRetakeClearance = checkRetakeClearance;
module.exports.checkUnitPrerequisite = checkUnitPrerequisite;
