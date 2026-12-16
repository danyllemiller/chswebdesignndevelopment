// server/lib/wprGraded.js
// Graded WPR work, spring 2027 (Ms. Miller 12/16/2026): the Monday WRS Sprint
// (server/routes/wrsSprint.js) and the WPR Full Practice Test
// (server/routes/wprFull.js) go in the gradebook for Web Design 1 (A1) and
// Web Design 2 (B2), in the Career category. AS-B2 sits in the B2 room and
// takes both on Web Design 2's days, ungraded (progress only), as before.
//
// Sprint: 1 point per correct answer, up to 10 points (10 right in 10 minutes
// = full credit). One try per week. Given in class on the Monday; a student
// who misses Monday can make it up on any later school day that week.
// Full Practice Test: 100 questions, 1 hour, unanswered = wrong (like the
// state test). Score = correct ÷ 4, out of 25 points. One try; open on the
// test day and for make-ups until makeupUntil.
const COURSES = {
    WD1: { courseId: '05254G1S', label: 'Web Design 1' },
    WD2: { courseId: '05254G2S', label: 'Web Design 2' }
};

// Mondays the Sprint is given (and graded) -- only Mondays that class meets,
// starting the Monday after each class's Full Practice Test. Web Design 2
// skips its Monday test days (2/8 Adv HTML CFA, 3/1 Ch 16 CFA, 3/15 NOCTI
// make-ups, 4/19 Ch 15 CFA); 5/24 is a B day, so only Web Design 2 meets.
// The lesson plans have the same Sprints (WD2: wd2-repace-drafts/make_sprints.py;
// WD1: make_wd1_spring.py for Jan-Mar -- the April-May WD1 lessons get theirs
// when Year 1's last chapters are rebuilt).
const SPRINT_MONDAYS = {
    WD1: ['2027-01-25', '2027-02-01', '2027-02-08', '2027-02-22', '2027-03-01', '2027-03-08', '2027-03-15', '2027-03-22',
          '2027-04-12', '2027-04-19', '2027-04-26', '2027-05-03', '2027-05-10', '2027-05-17'],
    WD2: ['2027-01-25', '2027-02-01', '2027-02-22', '2027-03-08', '2027-03-22',
          '2027-04-12', '2027-04-26', '2027-05-03', '2027-05-10', '2027-05-17', '2027-05-24']
};
const SPRINT_POINTS = 10;

const FULL_TESTS = [
    { course: 'WD2', date: '2027-01-13', makeupUntil: '2027-01-22' },
    { course: 'WD1', date: '2027-01-14', makeupUntil: '2027-01-22' }
];
const FULL_POINTS = 25;
const FULL_QUESTIONS = 100;
const FULL_SECONDS = 3600;

const fmt = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const sprintExamId = (course, monday) => `WPR-Sprint-${course}-${monday}`;
const fullExamId = (course, date) => `WPR-Full-${course}-${date}`;

// WD1 / WD2 / AS (B2-room, ungraded) / null, from the student's own section first.
async function courseOf(connection, studentId) {
    const [[s]] = await connection.execute('SELECT section_id FROM students WHERE student_id = ? LIMIT 1', [studentId]);
    const [extra] = await connection.execute('SELECT section_id FROM student_additional_sections WHERE student_id = ?', [studentId]);
    const secs = [s && s.section_id, ...extra.map(x => x.section_id)].filter(Boolean);
    for (const raw of secs) {
        const sec = String(raw).replace(/^DEMO-/, '');   // demo logins (DEMO-A1 / DEMO-B2) act like their class, for testing
        if (sec === 'A1') return 'WD1';
        if (sec === 'B2') return 'WD2';
        if (sec === 'AS-B2') return 'AS';
    }
    return null;
}
const scheduleCourse = c => (c === 'AS' ? 'WD2' : c);   // AS-B2 follows Web Design 2's days
const isGraded = c => c === 'WD1' || c === 'WD2';

// The gradebook columns, made once per server start (INSERT IGNORE never
// changes a row the teacher has edited).
let ensured = false;
async function ensureExams(connection) {
    if (ensured) return;
    const rows = [];
    for (const c of Object.keys(COURSES)) {
        for (const m of SPRINT_MONDAYS[c]) rows.push([sprintExamId(c, m), `WPR Sprint (${fmt(m)})`, SPRINT_POINTS, COURSES[c].courseId, 'career', m]);
    }
    for (const t of FULL_TESTS) rows.push([fullExamId(t.course, t.date), 'WPR Full Practice Test', FULL_POINTS, COURSES[t.course].courseId, 'career', t.date]);
    for (const r of rows) {
        await connection.execute(
            'INSERT IGNORE INTO exams (exam_id, title, total_points, course_id, category, due_date) VALUES (?, ?, ?, ?, ?, ?)', r);
    }
    ensured = true;
}

async function postScore(connection, studentId, examId, score, total) {
    await ensureExams(connection);
    await connection.execute(
        'INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic) VALUES (?, ?, ?, ?, NOW(), 0) ' +
        'ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0',
        [studentId, examId, score, total]);
}

const sprintPoints = correct => Math.min(SPRINT_POINTS, Math.max(0, Number(correct) || 0));
const fullPoints = correct => Math.round((Math.max(0, Number(correct) || 0) / (FULL_QUESTIONS / FULL_POINTS)) * 100) / 100;

module.exports = {
    COURSES, SPRINT_MONDAYS, SPRINT_POINTS, FULL_TESTS, FULL_POINTS, FULL_QUESTIONS, FULL_SECONDS,
    sprintExamId, fullExamId, courseOf, scheduleCourse, isGraded, ensureExams, postScore, sprintPoints, fullPoints
};
