// /srv/chswebdesignndevelopment/server/api.js
// Route aggregator — each domain lives in its own routes/ file.
const express = require('express');
const router = express.Router();
const { isStaffSession } = require('./helpers');

// Every /admin/* route previously trusted the caller unconditionally --
// the only "admin gate" was a client-side localStorage check
// (js/auth-guard.js, js/admin/gradebook.js), so anyone who found an admin
// API URL could call it directly. express-session is already configured
// app-wide (server/server.js) and already populated correctly at login
// (server/auth.js sets req.session.user on success) -- it was just never
// checked again afterward. apiFetch() makes plain same-origin fetch()
// calls with no credentials override, so the session cookie is already
// sent on every request today; this is a server-only fix, no client
// change needed. Mirrors the exact three-way check every admin page
// already uses client-side, so behavior stays consistent -- it just
// becomes real instead of advisory, for every existing and future
// /admin/* route in one place.
// A handful of GET endpoints live under /admin/ by naming accident, not by
// intent -- they're actually called by every regular student session, not
// just the teacher admin pages (auth-guard.js itself calls the first one
// for every logged-in user). None of them had any auth check of their own
// before today; the blanket gate above broke real, live student features
// (a dual-enrolled student's extra periods disappearing, the login flow
// misbehaving) within hours of shipping. Exempted by exact path, GET only
// -- their POST/write counterparts (daily-questions, calendar-settings)
// stay admin-only, and this list should stay short and explicit rather
// than guessing at a broader pattern.
const ADMIN_PATH_STUDENT_EXEMPT_GET = new Set([
    '/admin/student-sections',
    '/admin/daily-questions',
    '/admin/calendar-settings'
]);

router.use((req, res, next) => {
    if (!req.path.startsWith('/admin/')) return next();
    if (req.method === 'GET' && ADMIN_PATH_STUDENT_EXEMPT_GET.has(req.path)) return next();
    // The `username.includes('damiller')` fallback that used to sit here was
    // a real backdoor: registration only checks /^[a-z0-9]+$/ (server/auth.js),
    // so a student could self-register a username like 'xdamillerx' and get
    // it. The teacher's own account already has section_id === 'Teacher', so
    // removing this substring check costs nothing legitimate. Now shares
    // isStaffSession with every other staff check instead of its own
    // separate copy (which was also missing the role==='teacher' case
    // isStaffSession itself just gained).
    if (!isStaffSession(req)) return res.status(401).json({ error: 'Not authorized.' });
    next();
});

router.use('/', require('./routes/timeclock'));
router.use('/', require('./routes/gradebook'));
router.use('/', require('./routes/roster'));
router.use('/', require('./routes/payroll'));
router.use('/', require('./routes/notebooks'));
router.use('/', require('./routes/guidedNotebook'));
router.use('/', require('./routes/answerKeys'));
router.use('/', require('./routes/siteReports'));
router.use('/', require('./routes/siteVersion'));
router.use('/', require('./routes/projects'));
router.use('/', require('./routes/assessments'));
router.use('/', require('./routes/calendar'));
router.use('/', require('./routes/files'));
router.use('/', require('./routes/intervention'));
router.use('/', require('./routes/gallery'));
router.use('/', require('./routes/rank'));
router.use('/', require('./routes/paystubs'));
router.use('/', require('./routes/stickers'));
router.use('/', require('./routes/polls'));
router.use('/', require('./routes/wordcloud'));
router.use('/', require('./routes/tardy'));
router.use('/', require('./routes/attendance'));
router.use('/', require('./routes/songRequests'));
router.use('/', require('./routes/daily-activity'));
router.use('/', require('./routes/messages'));
router.use('/', require('./routes/newsletter'));
router.use('/', require('./routes/budgetGame'));
router.use('/', require('./routes/survey'));
router.use('/', require('./routes/interviews'));
router.use('/', require('./routes/perfReviews'));
router.use('/', require('./routes/helpRequests'));
router.use('/', require('./routes/needsGrading'));
router.use('/', require('./routes/jobStatus'));
router.use('/', require('./routes/practicum'));
router.use('/', require('./routes/gitLab'));
router.use('/', require('./routes/fixCode'));
router.use('/', require('./routes/gameRooms'));
router.use('/', require('./routes/gameChat'));
router.use('/', require('./routes/wrsSprint'));
router.use('/', require('./routes/wprFull'));
router.use('/', require('./routes/noctiPractice'));
router.use('/', require('./routes/semesterArchive'));
router.use('/', require('./routes/noctiPractical'));
router.use('/', require('./routes/activityTime'));
router.use('/', require('./routes/wprPractice'));
router.use('/', require('./routes/wprBanks'));
router.use('/', require('./routes/wprFeedback'));
router.use('/', require('./routes/wprCfa'));
router.use('/', require('./routes/missed-questions'));
router.use('/', require('./routes/uploads'));
router.use('/', require('./routes/agenda'));
router.use('/', require('./routes/appointments'));
router.use('/', require('./routes/headphones'));
router.use('/', require('./routes/search'));
router.use('/', require('./routes/accommodations'));

module.exports = router;
