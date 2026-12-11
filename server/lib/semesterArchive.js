// server/lib/semesterArchive.js
// The Semester Archive (teacher 2026-12-11): when a semester ends, every student's final grade in every class
// (overall %, letter, each category, and every assignment with how it counted) is saved here, so the live site
// can start the next semester fresh (server/lib/semester.js) and the old one can still be looked up.
//
// freeze() copies the exams table (all its due dates) when the semester's testing is over, because next
// semester reuses CS assignments with new due dates; build() then computes each grade with server/gradeCalc.js
// from that frozen copy, the semester's dates only, and the scores as they are when it runs. build() can be
// run again (admin "Rebuild" button) after a late score fix: it replaces that semester's rows.
const { computeStudentGrade, periodToCourseKey } = require('../gradeCalc');
const { semesterStarts } = require('./lateEnrollment');
const { semesterFor } = require('./semester');

async function ensureTable(c) {
    await c.execute(`
        CREATE TABLE IF NOT EXISTS semester_grade_archive (
            semester_id    VARCHAR(20)  NOT NULL,
            semester_label VARCHAR(40)  NOT NULL,
            student_id     VARCHAR(50)  NOT NULL,
            first_name     VARCHAR(100) NULL,
            last_name      VARCHAR(100) NULL,
            section_id     VARCHAR(30)  NOT NULL,
            course_key     VARCHAR(10)  NULL,
            course_label   VARCHAR(40)  NULL,
            percent        INT          NULL,
            letter         VARCHAR(2)   NULL,
            categories_json MEDIUMTEXT  NULL,
            items_json     MEDIUMTEXT   NULL,
            built_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (semester_id, student_id, section_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

// '2026-fall' -> { id, label, start, end } from the school calendar
function window(semesterId) {
    const start = semesterStarts().find(s => semesterFor(s).id === semesterId);
    if (!start) throw new Error(`No semester ${semesterId} in the school calendar`);
    return semesterFor(start);
}
const frozenTable = semesterId => `exams_${String(semesterId).replace(/[^a-z0-9]/gi, '_').toLowerCase()}`;

async function tableExists(c, name) {
    const [[row]] = await c.execute(
        'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?', [name]);
    return row.n > 0;
}

// Copies exams once (never overwrites an earlier copy). Returns the table name.
async function freeze(c, semesterId) {
    window(semesterId);
    const name = frozenTable(semesterId);
    if (!(await tableExists(c, name))) await c.query(`CREATE TABLE \`${name}\` AS SELECT * FROM exams`);
    return name;
}

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Computes and saves every student's grade for the semester. Students: everyone in a class section now, plus
// anyone with a score dated in that semester (a CS student archived after the semester ended still counts).
async function build(c, semesterId) {
    await ensureTable(c);
    const sem = window(semesterId);
    const examsTable = (await tableExists(c, frozenTable(semesterId))) ? frozenTable(semesterId) : 'exams';
    // "Past due" is judged as of the semester's last day: everything due in it is past due
    const endDay = sem.end ? new Date(`${sem.end}T00:00:00`) : new Date();
    const opts = { sem: { start: sem.start, end: sem.end, prev: sem.prev }, today: endDay, examsTable, detail: true };

    const [students] = await c.execute(
        `SELECT s.student_id, s.first_name, s.last_name, s.section_id FROM students s
         WHERE COALESCE(s.role, 'student') = 'student'
           AND (COALESCE(s.archived, 0) = 0 OR EXISTS (SELECT 1 FROM responses r WHERE r.student_id = s.student_id AND r.timestamp >= ? AND r.timestamp < ?))`,
        [sem.start, sem.end || '9999-12-31']);
    const [extra] = await c.execute('SELECT student_id, section_id FROM student_additional_sections');
    const extraBy = new Map();
    extra.forEach(r => { const k = String(r.student_id); (extraBy.get(k) || extraBy.set(k, []).get(k)).push(r.section_id); });

    const rows = [];
    for (const s of students) {
        const sections = [...new Set([s.section_id, ...(extraBy.get(String(s.student_id)) || [])].filter(Boolean))]
            .filter(sec => !/^DEMO-/i.test(sec) && periodToCourseKey(sec));
        for (const sec of sections) {
            const g = await computeStudentGrade(c, s.student_id, sec, opts);
            if (g.percent === null) continue;
            const counted = (g.items || []).filter(i => i.how === 'counted' || i.how === 'missing (0)').length;
            if (!counted) continue;   // nothing that semester in this class
            rows.push([semesterId, sem.label, String(s.student_id), s.first_name, s.last_name, sec, g.courseKey, g.courseLabel,
                g.percent, g.letterGrade, JSON.stringify(g.categories || {}), JSON.stringify(g.items || [])]);
        }
    }
    await c.beginTransaction();
    try {
        await c.execute('DELETE FROM semester_grade_archive WHERE semester_id = ?', [semesterId]);
        for (const r of rows) {
            await c.execute(
                `INSERT INTO semester_grade_archive (semester_id, semester_label, student_id, first_name, last_name, section_id,
                    course_key, course_label, percent, letter, categories_json, items_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, r);
        }
        await c.commit();
    } catch (e) { await c.rollback(); throw e; }
    return { semester: semesterId, label: sem.label, examsTable, students: rows.length, builtAt: ymd(new Date()) };
}

module.exports = { ensureTable, window, freeze, build, frozenTable };
