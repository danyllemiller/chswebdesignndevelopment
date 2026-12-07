// server/routes/jobStatus.js
// The no-call/no-show rule (server/lib/jobStatus.js) and My Grades' labels on
// missed clock-ins (teacher 2026-12-02, after site report #5: the Turn In
// button on a missing clock-in went nowhere, so My Grades has no Turn In button).
//   GET  /admin/job/flags          promoted students who hit 3 in a row / 5 a quarter (js/job-alert.js)
//   POST /admin/job/fire           teacher confirms: drop to Intern, message the student
//   POST /admin/job/keep           teacher keeps them: those absences stop counting
//   POST /admin/attendance/excuse  "Called in (excused)" on the Attendance Report
//   GET  /student/grade-notes      My Grades: which missed clock-ins were absences
//                                  (no-call/no-show) and which were called in
// /admin/ routes are staff-only (server/api.js).
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireSelfOrStaff } = require('../helpers');
const job = require('../lib/jobStatus');

const who = req => (req.session && req.session.user && (req.session.user.username || req.session.user.first_name)) || 'teacher';

router.get('/admin/job/flags', async (req, res) => {
    try {
        const flags = await withConnection(c => job.findFlags(c));
        res.json({ flags });
    } catch (e) { console.error('[job] flags', e); res.status(500).json({ error: 'Could not check no-call/no-shows.' }); }
});

router.post('/admin/job/fire', async (req, res) => {
    const id = String(req.body?.student_id || '');
    if (!id) return res.status(400).json({ error: 'student_id is required.' });
    try {
        const out = await withConnection(c => job.fire(c, id, who(req)));
        if (!out.ok) return res.status(409).json({ error: out.error });
        res.json(out);
    } catch (e) { console.error('[job] fire', e); res.status(500).json({ error: 'Could not change the job title.' }); }
});

router.post('/admin/job/keep', async (req, res) => {
    const id = String(req.body?.student_id || '');
    if (!id) return res.status(400).json({ error: 'student_id is required.' });
    try {
        res.json(await withConnection(c => job.keep(c, id, who(req))));
    } catch (e) { console.error('[job] keep', e); res.status(500).json({ error: 'Could not save that.' }); }
});

router.post('/admin/attendance/excuse', async (req, res) => {
    const { student_id, section_id, date } = req.body || {};
    if (!student_id || !section_id || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
        return res.status(400).json({ error: 'student_id, section_id and a date are required.' });
    }
    try {
        const out = await withConnection(async (c) => {
            await job.ensureJobTables(c);
            return job.setExcused(c, { student_id, section_id, date, excused: req.body.excused !== false });
        });
        if (!out.ok) return res.status(400).json({ error: out.error });
        res.json(out);
    } catch (e) { console.error('[job] excuse', e); res.status(500).json({ error: 'Could not excuse that absence.' }); }
});

router.get('/student/grade-notes', requireSelfOrStaff(), async (req, res) => {
    const id = String(req.query.student_id || '');
    try {
        const out = await withConnection(async (c) => {
            await job.ensureJobTables(c);
            return { absentClockins: await job.absentClockins(c, id) };
        });
        res.json(out);
    } catch (e) { console.error('[job] grade-notes', e); res.status(500).json({ error: 'Could not load.' }); }
});

module.exports = router;
