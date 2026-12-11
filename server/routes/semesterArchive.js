// server/routes/semesterArchive.js
// Teacher views of the Semester Archive (server/lib/semesterArchive.js): admin/tools/semester-archive.html.
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireStaff } = require('../helpers');
const archive = require('../lib/semesterArchive');

const parse = s => { try { return JSON.parse(s || 'null'); } catch (e) { return null; } };

// Semesters on file, and one semester's grades (no assignment lists)
router.get('/admin/semester-archive', requireStaff, async (req, res) => {
    try {
        const out = await withConnection(async c => {
            await archive.ensureTable(c);
            const [sems] = await c.execute(
                `SELECT semester_id, semester_label, COUNT(*) AS students, MAX(built_at) AS built_at
                 FROM semester_grade_archive GROUP BY semester_id, semester_label ORDER BY semester_id DESC`);
            const pick = String(req.query.semester || (sems[0] && sems[0].semester_id) || '');
            const [rows] = !pick ? [[]] : await c.execute(
                `SELECT student_id, first_name, last_name, section_id, course_key, course_label, percent, letter, categories_json
                 FROM semester_grade_archive WHERE semester_id = ? ORDER BY section_id, last_name, first_name`, [pick]);
            return { semesters: sems, semester: pick,
                rows: rows.map(r => ({ ...r, categories: parse(r.categories_json), categories_json: undefined })) };
        });
        res.json(out);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load the semester archive' }); }
});

// One student's archived assignments
router.get('/admin/semester-archive/student', requireStaff, async (req, res) => {
    try {
        const row = await withConnection(async c => {
            await archive.ensureTable(c);
            const [[r]] = await c.execute(
                'SELECT * FROM semester_grade_archive WHERE semester_id = ? AND student_id = ? AND section_id = ?',
                [String(req.query.semester || ''), String(req.query.student_id || ''), String(req.query.section_id || '')]);
            return r || null;
        });
        if (!row) return res.status(404).json({ error: 'Not in the archive' });
        res.json({ ...row, categories: parse(row.categories_json), items: parse(row.items_json) || [], categories_json: undefined, items_json: undefined });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load the archived grade' }); }
});

// CSV of one semester: one row per student per class
router.get('/admin/semester-archive/csv', requireStaff, async (req, res) => {
    try {
        const semesterId = String(req.query.semester || '');
        const rows = await withConnection(async c => {
            await archive.ensureTable(c);
            const [r] = await c.execute(
                `SELECT semester_label, section_id, course_label, last_name, first_name, student_id, percent, letter, categories_json
                 FROM semester_grade_archive WHERE semester_id = ? ORDER BY section_id, last_name, first_name`, [semesterId]);
            return r;
        });
        const cats = ['assignment', 'project_quiz', 'final', 'career'];
        const NAMES = { assignment: 'Classwork %', project_quiz: 'Projects & Tests %', final: 'Final %', career: 'Career Readiness %' };
        const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [['Semester', 'Period', 'Class', 'Last name', 'First name', 'Student ID', 'Grade %', 'Letter', ...cats.map(k => NAMES[k])].map(q).join(',')];
        rows.forEach(r => {
            const c = parse(r.categories_json) || {};
            lines.push([r.semester_label, r.section_id, r.course_label, r.last_name, r.first_name, r.student_id, r.percent, r.letter,
                ...cats.map(k => (c[k] && c[k].possible ? Math.round(c[k].earned / c[k].possible * 1000) / 10 : ''))].map(q).join(','));
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="semester-grades-${semesterId.replace(/[^a-z0-9-]/gi, '')}.csv"`);
        res.send(lines.join('\r\n'));
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to build the CSV' }); }
});

// Rebuild one semester from the current scores (after a late fix to an old grade)
router.post('/admin/semester-archive/rebuild', requireStaff, async (req, res) => {
    try {
        const out = await withConnection(c => archive.build(c, String((req.body && req.body.semester) || '')));
        res.json(out);
    } catch (err) { console.error(err); res.status(500).json({ error: err.message || 'Rebuild failed' }); }
});

module.exports = router;
