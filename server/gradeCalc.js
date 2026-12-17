// Server-side port of js/student/dashboard.js's calculateGradeStats +
// isAssignmentVisible, kept faithful on purpose so a number computed here
// always matches what the student sees on their own dashboard. Do NOT model
// this on js/admin/gradebook.js's row-summary builder instead -- that one
// diverges (period-specific due dates, an "EX" sentinel) and would produce
// a different number than the student-facing one this is meant to mirror.
const { resolveCourseId } = require('./helpers');
const { clockinDate, loadClockinDays } = require('./lib/clockinDays');
const accommodations = require('./lib/accommodations');
const lateEnrollment = require('./lib/lateEnrollment');
const semester = require('./lib/semester');
const WD_CH = require('./lib/wdChapters');
const { isWdProject, WD_PROJECT_SQL } = require('./lib/csProjectGate');

const COURSE_WEIGHTS = {
    WD1:  { assignment: 0.50, project_quiz: 0.20, final: 0.20, career: 0.10 },
    WD2:  { assignment: 0.35, project_quiz: 0.35, final: 0.20, career: 0.10 },
    AS:   { assignment: 0.35, project_quiz: 0.35, final: 0.20, career: 0.10 },
    CS:   { assignment: 0.60, project_quiz: 0.20, final: 0.20, career: 0.00 },
    INTV: { assignment: 1.00, project_quiz: 0.00, final: 0.00, career: 0.00 }
};

const COURSE_MAP = { '05254G1S': 'WD1', '05254G2S': 'WD2', '10003GS': 'CS', '05254ES': 'AS', '05254EF-201': 'AS', '99999999': 'Teacher' };
const COURSE_LABELS = { WD1: 'Web Design 1', WD2: 'Web Design 2', AS: 'Advanced Studies', CS: 'Computer Science', INTV: 'Intervention' };

// Matches data/cs-course-map.json -- which chapters' classwork
// (cs_chN_activity_name) belong to which unit's exam, for the mastery
// exemption below.
const CS_UNIT_CHAPTERS = {
    1: [1, 2], 2: [3, 4], 3: [5, 6, 7, 8], 4: [9, 10],
    5: [11, 12, 13], 6: [14, 15, 16], 7: [17, 18, 19]
};
function unitForCsChapter(ch) {
    for (const unit in CS_UNIT_CHAPTERS) {
        if (CS_UNIT_CHAPTERS[unit].includes(ch)) return Number(unit);
    }
    return null;
}

// Explicit exam_id overrides for real Career Readiness content (Nevada's
// Employability Skills for Career Readiness standards, 21 indicators
// across Personal Qualities/People Skills, Professional Knowledge/Skills,
// and Technology Knowledge/Skills -- curriculum/Employability_Skills_
// for_Career_Readiness_STDS_ADA.pdf). Confirmed by reading every WD1/WD2
// Chapter 1-16 lab/milestone's real content, not just its title -- only
// Chapter 1's agency-orientation unit and one standalone pre-assessment
// actually teach/assess a workplace-skill standard; everything from
// Chapter 2 on is a technical/design deliverable that merely uses
// "client"/"agency" as a project theme (e.g. "Client Infrastructure
// Proposal" is a Markdown README exercise, not client communication).
// This can't be a keyword rule -- none of these titles share a common
// substring with each other or with the technical labs they need to stay
// distinct from -- so it's a maintained exact-match list instead.
const CAREER_READINESS_EXAM_IDS = new Set([
    'Ch1-Know Your Guild',                 // 1.2.5 workplace org/mission
    'Ch1-Mock Chapter Meeting',            // 1.1.3 teamwork / meeting participation
    'Ch1-Part 2 — Employee Handbook',      // 1.1.2 workplace policies
    'Ch1-Part 3 — Agency Application',     // 1.2.7 job acquisition
    'ch1_lab_job_app',                     // 1.2.7 job acquisition
    'ch1_proj_m1',                         // 1.2.7 job acquisition (Job Application)
    'ch1_lab_client_neg',                  // 1.1.6 conflict resolution / negotiation
    'ch1_lab_code_conduct',                // 1.1.2 integrity / workplace policy
    'ch1_proj_m5',                         // 1.1.2 integrity / workplace policy (Code of Conduct)
    'ch1_lab_exec_sum',                    // 1.2.2 workplace document writing
    'ch1_proj_m2',                         // 1.2.5 workplace org (Business Plan)
    'ch1_proj_m4',                         // 1.2.1 communication (Client Expectations)
    'WRS-Practice-A'                       // stand-alone Workplace Readiness Skills pre-assessment
]);

// storedCategory is the exams.category column value, when the caller has it
// (e.g. from a query that selects e.category). It's the source of truth once
// present -- everything below it is only a fallback for exam_ids that predate
// being categorized, or that a caller doesn't have the row data for. INTV
// still overrides even a stored category: it's a statement about how THIS
// student's enrollment counts every grade, not a property of the exam itself.
function getAssignmentCategory(name, courseKey, storedCategory) {
    if (courseKey === 'INTV') return 'assignment';
    if (storedCategory) return storedCategory;
    if (CAREER_READINESS_EXAM_IDS.has(name)) return 'career';
    const lowerName = name.toLowerCase();
    if (lowerName.startsWith('tc-') || lowerName.includes('timeclock')) {
        return courseKey === 'CS' ? 'assignment' : 'career';
    }
    if (lowerName.includes('final')) return 'final';
    // Pre-tests and pre-scales are Assignments; every real test is
    // Projects/Tests/Quizzes (teacher 2026-11-20).
    if (/pre-?assessment|pre-?scale|pre-?test|diagnostic|^unit\d+-pre(-score)?$/.test(lowerName)) return 'assignment';
    if (lowerName.includes('project') || lowerName.includes('quiz') || lowerName.includes('exam') || lowerName.includes('summative') || lowerName.includes('assessment') || lowerName.includes('milestone')) return 'project_quiz';
    return 'assignment';
}

function parsePts(name) {
    const ptsMatch = name.match(/[\[\(](\d+)\s*pts?[\]\)]/i);
    if (ptsMatch) return parseInt(ptsMatch[1], 10);
    const lowerName = name.toLowerCase();
    if (lowerName.includes('pre-test') || lowerName.includes('pretest') || lowerName.includes('pre-assessment') || lowerName.includes('preassessment') || lowerName.includes('diagnostic')) return 10;
    if (lowerName.includes('post test') || lowerName.includes('post-test') || lowerName.includes('formative') || lowerName.includes('assessment') || lowerName.includes('exam') || lowerName.includes('summative')) return 20;
    if (lowerName.includes('lab') || lowerName.includes('worksheet') || lowerName.includes('ch ') || lowerName.match(/ch\d+/) || lowerName.includes('unit')) return 25;
    return 100;
}

function isAssignmentVisible(name, studentCourse, registryEntry) {
    if (registryEntry && registryEntry.targetCourse) {
        const target = COURSE_MAP[registryEntry.targetCourse] || registryEntry.targetCourse;
        if (target !== 'All' && target !== studentCourse) return false;
    }
    // A row with a course (exams.course_id) already passed the check above: that is the real rule.
    // The chapter number in the name is only a fallback for rows with no course yet. Web Design
    // chapters belong to the year js/wd-chapters.js gives them (WD1 takes internal 1-6, 8, 9; WD2
    // takes Advanced HTML (20), Advanced CSS (7) and 10-16) -- the old 1-8 / 9-16 ranges hid WD1's
    // ch5-ch8 milestones and AS tasks named after a chapter.
    if (registryEntry && registryEntry.targetCourse && registryEntry.targetCourse !== 'All') return true;
    const lowerName = String(name).toLowerCase();
    const match = lowerName.match(/(?:chapter|ch|unit|milestone)\s*(\d+)/i);
    const num = match ? parseInt(match[1], 10) : null;
    const wdc = num !== null && !lowerName.includes('unit') ? (WD_CH.fromId(num)) : null;

    if (studentCourse === 'WD1') {
        if (wdc) return wdc.year === 1;
        if (num !== null) return lowerName.includes('unit') ? num >= 1 && num <= 4 : num >= 1 && num <= 8;
        return true;
    }
    if (studentCourse === 'WD2' || studentCourse === 'AS') {
        // Milestone ids follow "ch{n}_milestone" just like every other WD2
        // assignment (ch9_milestone .. ch16_milestone) -- there's no separate
        // 1-4 milestone-only numbering scheme for WD2 the way this used to
        // assume, so it needs the same 9-16 range as everything else or
        // every WD2 milestone (including Chapter 9's) is silently invisible.
        if (wdc) return wdc.year === 2 || num === 9;
        if (num !== null) return num >= 9 && num <= 16;
        return true;
    }
    if (studentCourse === 'CS') {
        if (num !== null) return num >= 1 && num <= 19;
        return true;
    }
    return true;
}

function formatDbDate(d) {
    if (!d) return '';
    if (typeof d === 'string') return d.split('T')[0].split(' ')[0];
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// Mirrors js/modules/grade-weights.js's periodToCourseKey.
function periodToCourseKey(period) {
    const PERIOD_COURSE_MAP = { A1: 'WD1', B2: 'WD2', A3: 'CS', A5: 'CS', B4: 'CS', B6: 'CS', B8: 'CS', INTV: 'INTV' };
    const p = String(period || '').trim().toUpperCase();
    if (PERIOD_COURSE_MAP[p]) return PERIOD_COURSE_MAP[p];
    const prefix = p.split('-')[0];
    if (COURSE_WEIGHTS[prefix]) return prefix;
    if (p.includes('CS')) return 'CS';
    if (p.includes('WD2')) return 'WD2';
    if (p.includes('WD1')) return 'WD1';
    return null;
}

// Returns { percent, letterGrade, courseLabel } for one student, computed
// exactly the way js/student/dashboard.js computes it for their own
// dashboard -- same weighting, same CS mastery exemption, same due-date
// gating (global due_date only, not per-period overrides).
// Only the current semester's work counts (server/lib/semester.js). opts, for rebuilding a past semester
// (server/lib/semesterArchive.js): sem { start, end }, today (Date: what "past due" is judged against),
// examsTable (a frozen copy of exams), detail (also return every item and how it counted).
async function computeStudentGrade(connection, studentId, sectionId, opts = {}) {
    const sem = opts.sem || semester.live();
    const examsTable = opts.examsTable || 'exams';
    if (!/^exams(_[a-z0-9_]+)?$/.test(examsTable)) throw new Error('bad exams table');
    const courseKey = periodToCourseKey(sectionId);
    const courseCode = await resolveCourseId(connection, sectionId);
    if (!courseKey || !courseCode) return { percent: null, letterGrade: null, courseLabel: null };

    const [rows] = await connection.execute(
        `SELECT e.exam_id, TRIM(e.title) AS title, e.total_points, e.due_date, e.period_due_dates, e.category, r.score, r.timestamp
         FROM ${examsTable} e
         LEFT JOIN responses r ON e.exam_id = r.exam_id AND r.student_id = ?
         WHERE e.course_id = ?`,
        [studentId, courseCode]
    );

    // Self/peer/auto-graded project milestones (chapter_projects, e.g.
    // "Ch9-Profile App Assembly") only ever get a REAL score once
    // saveEvaluationAndAggregate actually runs (server/routes/projects.js) --
    // until a student's self/peer/auto evaluation genuinely happens, there
    // is no legitimate score to report. Confirmed live: a student who'd
    // aced every prerequisite lab had this milestone's due date pass with
    // zero project_evaluations rows on file, and it silently counted as an
    // earned 0/100 -- the single biggest weight on the exam, dragging an
    // otherwise-strong grade down to an F. Treat these exactly like the
    // CS-activity exemption below: missing until real evidence exists,
    // never a punishing zero just for a due date passing.
    // Every course's project ids, not only this course's: when a chapter moves to the other Web Design year
    // (12/17 restructure: JS Intro -> WD1, Advanced CSS -> WD2), a past semester rebuilt from its frozen exams
    // table still lists the project under the old course, and it must be treated the same way it was then.
    // Exam ids are unique across courses, so this changes nothing for the live gradebook.
    const [projectRows] = await connection.execute('SELECT exam_id FROM chapter_projects');
    // WD chapter projects are the exception (teacher 2026-11-19): with nothing
    // turned in they still count as missing (0) once past due. Only one the
    // student turned in (or was reviewed on) that has no grade yet is
    // PENDING and left out (server/lib/csProjectGate.js).
    const projectExamIds = new Set(projectRows.map(p => p.exam_id).filter(id => !isWdProject(id)));
    const [startedWdRows] = await connection.execute(
        `SELECT exam_id FROM exam_attempts WHERE student_id = ? AND exam_id REGEXP ?
         UNION SELECT exam_id FROM project_grade_aggregates WHERE student_id = ? AND exam_id REGEXP ?`,
        [studentId, WD_PROJECT_SQL, studentId, WD_PROJECT_SQL]
    );
    const pendingWdProjects = new Set(startedWdRows.map(r => r.exam_id));

    const today = opts.today ? new Date(opts.today) : new Date(); today.setHours(0, 0, 0, 0);
    const items = [];
    const note = (r, how) => { if (opts.detail) items.push({ exam_id: r.exam_id, title: r.title, category: r.category, due: semester.dueFor(r, sectionId), score: r.score, max: r.total_points, how }); };
    let totalEarned = 0, totalPossible = 0;
    const catEarned = { assignment: 0, project_quiz: 0, final: 0, career: 0 };
    const catPossible = { assignment: 0, project_quiz: 0, final: 0, career: 0 };

    const byKey = {};
    rows.forEach(r => { byKey[r.exam_id] = r; });
    const days = await loadClockinDays(connection);
    const { extraDays } = await accommodations.settingsFor(connection, studentId);   // accommodation plan
    // A late enrollee: nothing that came due before they joined this course is missing (lib/lateEnrollment.js)
    const joined = ((await lateEnrollment.lateMap(connection)).get(String(studentId)) || {})[courseCode];

    rows.forEach(r => {
        const key = r.exam_id;
        // A clock-in day this student's period didn't meet isn't theirs to
        // miss (server/lib/clockinDays.js).
        const day = clockinDate(key);
        if (day && (r.score === null || r.score === '') && !days.meets(sectionId, day)) return;
        // "-Score" rows hold the raw pre-test accuracy, kept for reporting
        // only. The grade counts the pre-test as done / not done (the
        // matching "-Pre" row), same as the teacher gradebook and My Grades.
        if (/-Score$/.test(key)) return;
        const registryEntry = { title: r.title, targetCourse: courseCode };
        if (!isAssignmentVisible(key, courseKey, registryEntry)) return;
        // Another semester's work doesn't count (server/lib/semester.js)
        if (!semester.counts(sem, semester.dueFor(r, sectionId), r.score, r.timestamp)) return;

        // Pre-Test, Pre-Scale, and timeclock entries are NEVER exempt --
        // only chapter classwork (cs_chN_*) is, once that chapter's unit
        // exam is scored 80% or better. Previously this exempted Unit#-Pre
        // and Unit# Pre-Scale instead, which is the opposite of what's
        // wanted: those diagnostic/reflection items should always count,
        // and it's the classwork that becomes redundant once the exam
        // itself proves mastery.
        // 12/11: the exam only excuses classwork that has NO score (missing).
        // Scored classwork always counts, so a better test score can never
        // lower a grade by wiping out classwork points already earned.
        const isCsActivity = courseKey === 'CS' && /^cs_ch\d+_/.test(key);
        const csNoScore = r.score === null || r.score === undefined || r.score === '';
        if (isCsActivity && csNoScore) {
            const chMatch = key.match(/^cs_ch(\d+)_/);
            const unit = chMatch ? unitForCsChapter(Number(chMatch[1])) : null;
            if (unit) {
                const examEntry = byKey[`Unit${unit}-Exam`];
                if (examEntry && examEntry.score !== null && examEntry.score !== undefined && examEntry.score !== '' && examEntry.total_points
                    && (Number(examEntry.score) / examEntry.total_points) >= 0.80) {
                    note(r, 'excused (unit test 80%+)');
                    return;
                }
            }
        }

        const max = r.total_points || parsePts(key);
        const score = r.score;
        if (score === 'Submitted') { note(r, 'not graded yet'); return; }
        // Excused work is fully excluded, regardless of due date. Previously
        // "EX" wasn't caught here at all, so it fell through to hasScore=true
        // and Number("EX") produced NaN, silently corrupting the running total
        // (and, downstream, the grade-based paystub calc in paystubs.js).
        if (score === 'EX') { note(r, 'excused'); return; }

        const hasScore = score !== undefined && score !== null && score !== '';
        if (!hasScore) {
            // A CS Activity is never counted as a punishing zero just for
            // being overdue -- it stays excluded (missing, not 0) until
            // either the student actually turns it in, or the unit exam
            // check above proves mastery some other way. Only real evidence
            // moves it out of "missing," in either direction.
            if (isCsActivity) { note(r, 'not turned in (not counted)'); return; }
            // Same treatment for a self/peer/auto project milestone: no
            // evaluation has actually happened yet, so there's nothing real
            // to score -- stays excluded until saveEvaluationAndAggregate
            // actually writes one.
            if (projectExamIds.has(key) || pendingWdProjects.has(key)) { note(r, pendingWdProjects.has(key) ? 'pending' : 'not turned in (not counted)'); return; }
            const dueDate = lateEnrollment.dueAfterJoin(accommodations.dueFor(formatDbDate(r.due_date), key, extraDays), joined);
            const isPastDue = !!dueDate && new Date(dueDate + 'T00:00:00') < today;
            if (!isPastDue) { note(r, 'not due yet'); return; }
        }

        const num = hasScore ? Number(score) : 0;
        totalPossible += max;
        totalEarned += num;

        const cat = getAssignmentCategory(key, courseKey, r.category);
        catEarned[cat] += num;
        catPossible[cat] += max;
        if (opts.detail) items.push({ exam_id: key, title: r.title, category: cat, due: semester.dueFor(r, sectionId), score: hasScore ? num : null, max, how: hasScore ? 'counted' : 'missing (0)' });
    });

    const weights = COURSE_WEIGHTS[courseKey] || COURSE_WEIGHTS.WD1;
    let weighted = 0, weightSum = 0;
    Object.keys(catPossible).forEach(cat => {
        if (catPossible[cat] > 0 && weights[cat] > 0) {
            weighted += (catEarned[cat] / catPossible[cat]) * weights[cat];
            weightSum += weights[cat];
        }
    });
    const percent = weightSum > 0 ? Math.round((weighted / weightSum) * 100) : (totalPossible > 0 ? Math.round((totalEarned / totalPossible) * 100) : 0);

    let letterGrade = 'F';
    if (percent >= 90) letterGrade = 'A';
    else if (percent >= 80) letterGrade = 'B';
    else if (percent >= 70) letterGrade = 'C';
    else if (percent >= 60) letterGrade = 'D';

    const out = { percent, letterGrade, courseLabel: COURSE_LABELS[courseKey] || courseKey };
    if (opts.detail) {
        out.courseKey = courseKey;
        out.categories = Object.fromEntries(Object.keys(catPossible).filter(c => catPossible[c] > 0)
            .map(c => [c, { earned: catEarned[c], possible: catPossible[c], weight: weights[c] || 0 }]));
        out.items = items;
    }
    return out;
}

module.exports = { computeStudentGrade, periodToCourseKey, COURSE_LABELS, CS_UNIT_CHAPTERS, unitForCsChapter };
