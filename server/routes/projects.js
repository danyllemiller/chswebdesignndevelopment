const express = require('express');
const router = express.Router();
const { isProjectExempt, isProjectAfterTest } = require('../lib/projectExemptions');
const fs = require('fs');
const path = require('path');
const { withConnection } = require('../db');
const bcrypt = require('bcrypt');
const { resolveCourseId, clampScore, requireSelfOrStaff, requireLogin } = require('../helpers');
const { isValidDailyCode } = require('../lib/dailyCode');
const { isGatedProject, isCsUnitProject, projectUnitLabel, hasProjectUpload, syncCsProjectGrade, csPeerSections } = require('../lib/csProjectGate');

// Same students.section_id -> uploads/<student_id>/ layout roster.js already
// creates on account setup (server/routes/uploads.js writes there).
const UPLOADS_ROOT = path.join(__dirname, '..', '..', 'uploads');

router.get('/student/section-classmates', requireLogin, async (req, res) => {
    // uploaded_for (a CS unit project exam_id): only classmates who have
    // uploaded that project -- only students who completed the unit may
    // peer review it (teacher decision 2026-10-23).
    const { section_id, exclude_student_id, uploaded_for } = req.query;
    if (!section_id) return res.status(400).json({ error: 'section_id is required' });
    // requireSelfOrStaff('exclude_student_id') used to be the guard here --
    // it checked the caller's identity against exclude_student_id (a value
    // that only exists to filter the caller's own name out of the results),
    // never against section_id itself. That let any logged-in student pull
    // the full name+ID roster of a section they aren't in by passing any
    // section_id with their own real ID as exclude_student_id. The real
    // check is whether the caller actually belongs to (or aides) the
    // requested section.
    const sessionUser = req.session?.user;
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    // An "AS-<section>" aide section (e.g. AS-B2) sits alongside the
    // section it aides -- those aides can review that section's students'
    // projects, and that section's students can be reviewed by those
    // aides, so pull both rosters no matter which side is asking.
    const withAides = (sec) => sec.startsWith('AS-') ? [sec, sec.slice(3)] : [sec, `AS-${sec}`];
    const uploadedOnly = isGatedProject(uploaded_for);
    try {
        const rows = await withConnection(async (connection) => {
            const requested = String(section_id).toUpperCase();
            let sections = withAides(requested);
            if (!isStaff) {
                // Every class the caller is in: their main section AND any additional one. The page sends the
                // main section, but a dual-enrolled student's Comp Sci class is usually the additional one
                // (Triston Hopper: main A1 Web Design, CS in B4), so the CS peer list came back empty --
                // "no one has turned in" -- while his B4 classmates had (teacher 2026-11-13). Same rule the
                // evaluation save already used (project-evaluation below).
                const callerId = String(sessionUser?.student_id || '');
                const [mine] = await connection.execute(
                    `SELECT section_id FROM students WHERE student_id = ?
                     UNION SELECT section_id FROM student_additional_sections WHERE student_id = ?`, [callerId, callerId]);
                const myOwn = mine.map(r => String(r.section_id || '').toUpperCase()).filter(Boolean);
                if (sessionUser?.section_id) myOwn.push(String(sessionUser.section_id).toUpperCase());
                const mySections = [...new Set(myOwn.flatMap(withAides))];
                if (!mySections.includes(requested)) return null;
                // A CS unit project's reviewers come from every class the caller shares with them.
                if (uploadedOnly) sections = mySections;
            }
            // CS unit projects: any CS student from any period can review (and be reviewed),
            // so reviews can happen at lunch or in tutoring (teacher 2026-12-11).
            if (isCsUnitProject(uploaded_for)) {
                const csAll = await csPeerSections(connection);
                if (isStaff || sections.some(s => csAll.includes(s))) sections = csAll;
            }
            const placeholders = sections.map(() => '?').join(', ');
            // Students enrolled through an additional section count too.
            return connection.execute(
                `SELECT s.student_id, s.first_name, s.last_name FROM students s
                 WHERE (s.section_id IN (${placeholders})
                        OR s.student_id IN (SELECT student_id FROM student_additional_sections WHERE section_id IN (${placeholders})))
                   AND (s.archived IS NULL OR s.archived = 0) AND s.student_id != ?
                   ${uploadedOnly ? 'AND EXISTS (SELECT 1 FROM exam_attempts ea WHERE ea.student_id = s.student_id AND ea.exam_id = ?)' : ''}
                 ORDER BY s.last_name ASC, s.first_name ASC`,
                [...sections, ...sections, exclude_student_id || '', ...(uploadedOnly ? [uploaded_for] : [])]
            ).then(([rows]) => rows);
        });
        if (rows === null) return res.status(401).json({ error: 'Not authorized.' });
        res.json(rows);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch classmates' }); }
});

// Shared by the manual (self/peer) evaluation route and the auto-grader --
// both need the exact same insert-then-recompute-aggregate-then-writeback
// behavior, so it only lives in one place.
async function saveEvaluationAndAggregate(connection, { chapter_project_id, exam_id, student_id, evaluator_student_id, evaluator_type, score, max_score, rubric_json, feedback }) {
    const normalizedScore = clampScore(score, Number(max_score || 100));
    const normalizedMax = Number(max_score || 100);
    const rubricStr = rubric_json ? JSON.stringify(rubric_json) : null;

    // evaluator_student_id is part of the unique key as '' (not NULL --
    // MySQL treats every NULL as distinct, which would let duplicate
    // self/auto rows pile up instead of updating in place) so each peer
    // reviewer gets their own row for the same student's project, while a
    // reviewer -- or self/auto -- resubmitting updates their existing row.
    await connection.execute(
        `INSERT INTO project_evaluations
         (chapter_project_id, exam_id, student_id, evaluator_student_id, evaluator_type, score, max_score, rubric_json, feedback)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE score = VALUES(score), max_score = VALUES(max_score),
           rubric_json = VALUES(rubric_json), feedback = VALUES(feedback), updated_at = CURRENT_TIMESTAMP`,
        [chapter_project_id, exam_id, student_id, evaluator_student_id || '', evaluator_type, normalizedScore, normalizedMax, rubricStr, feedback || null]
    );

    const [[selfRows], [autoRows], [peerRows]] = await Promise.all([
        connection.execute(`SELECT score, max_score FROM project_evaluations WHERE chapter_project_id = ? AND exam_id = ? AND student_id = ? AND evaluator_type = 'self' ORDER BY id DESC LIMIT 1`, [chapter_project_id, exam_id, student_id]),
        connection.execute(`SELECT score, max_score FROM project_evaluations WHERE chapter_project_id = ? AND exam_id = ? AND student_id = ? AND evaluator_type = 'auto' ORDER BY id DESC LIMIT 1`, [chapter_project_id, exam_id, student_id]),
        connection.execute(`SELECT AVG(score) AS avg_score, AVG(max_score) AS avg_max FROM project_evaluations WHERE chapter_project_id = ? AND exam_id = ? AND student_id = ? AND evaluator_type = 'peer'`, [chapter_project_id, exam_id, student_id])
    ]);

    const selfScore = selfRows.length ? Number(selfRows[0].score) : null;
    const peerScore = peerRows.length && peerRows[0].avg_score !== null ? Number(peerRows[0].avg_score) : null;
    const autoScore = autoRows.length ? Number(autoRows[0].score) : null;
    const components = [selfScore, peerScore, autoScore].filter(v => v !== null);
    // Every individual self/peer/auto evaluation is scored on its own
    // 0-100 rubric-percentage scale (see the auto-grader above, and the
    // self/peer rubric UI) -- that's the right scale for an evaluator
    // judging "how much of the rubric did this hit," and stays untouched
    // here. But the assignment itself can be configured for any real point
    // value (e.g. 50, matching this chapter's actual milestone weight),
    // and the FINAL aggregate written to the gradebook has to be prorated
    // to that real value, not left hardcoded at 100 -- otherwise a 90%
    // aggregate on a 50-point assignment silently recorded as "90 out of
    // 50," more than doubling that category's weight in the real grade.
    const aggregatePercent = components.length ? Number((components.reduce((a, b) => a + b, 0) / components.length).toFixed(2)) : 0;
    // Only a project with a real auto-check (AUTO_GRADE_CONFIGS, defined
    // further down this file but already fully loaded by the time any
    // request handler actually calls this) ever expects 3 components --
    // CS's projects are self+peer only by design, so "complete" for them
    // means 2, not perpetually stuck at "partial" waiting on an auto-check
    // that will never come.
    const expectedComponents = AUTO_GRADE_CONFIGS[exam_id] ? 3 : 2;
    const status = components.length >= expectedComponents ? 'complete' : 'partial';

    const [[examRow]] = await connection.execute(
        'SELECT total_points FROM exams WHERE exam_id = ? LIMIT 1', [exam_id]
    );
    const realMaxPoints = examRow && examRow.total_points ? Number(examRow.total_points) : 100;
    const aggregateScaled = Number(((aggregatePercent / 100) * realMaxPoints).toFixed(2));

    await connection.execute(
        `INSERT INTO project_grade_aggregates
         (chapter_project_id, exam_id, student_id, self_score, peer_score, auto_score, aggregate_score, max_score, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE self_score = VALUES(self_score), peer_score = VALUES(peer_score),
           auto_score = VALUES(auto_score), aggregate_score = VALUES(aggregate_score),
           max_score = VALUES(max_score), status = VALUES(status), computed_at = CURRENT_TIMESTAMP`,
        [chapter_project_id, exam_id, student_id, selfScore, peerScore, autoScore, aggregateScaled, realMaxPoints, status]
    );
    // A CS unit project (or WD chapter project) only reaches the gradebook
    // once it has an uploaded file AND a peer review -- a self-review alone
    // used to post a full score here (server/lib/csProjectGate.js).
    if (isGatedProject(exam_id)) {
        const gate = await syncCsProjectGrade(connection, student_id, exam_id);
        return { self_score: selfScore, peer_score: peerScore, auto_score: autoScore, aggregate_score: aggregateScaled, max_score: realMaxPoints, status,
            grade_posted: gate.posted, pending_reason: gate.reason };
    }
    await connection.execute(
        `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp) VALUES (?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW()`,
        [student_id, exam_id, aggregateScaled, realMaxPoints]
    );

    return { self_score: selfScore, peer_score: peerScore, auto_score: autoScore, aggregate_score: aggregateScaled, max_score: realMaxPoints, status, grade_posted: true };
}

// Recursively collects readable-as-text source files (HTML/JS/CSS) from a
// student's upload folder for a static code-pattern check. Caps both file
// count and total bytes read so a student who uploads something huge or
// unexpected (a video, a zipped folder, etc.) can't make this scan hang or
// blow up memory -- it's a best-effort heuristic, not a build step.
function collectSourceFiles(dir, extensions, depth = 0) {
    const results = [];
    if (depth > 4 || results.length > 200) return results;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return results; }
    const extPattern = new RegExp(`\\.(${extensions.join('|')})$`, 'i');
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectSourceFiles(full, extensions, depth + 1));
        } else if (extPattern.test(entry.name)) {
            results.push(full);
        }
        if (results.length > 200) break;
    }
    return results;
}

// extensions defaults to code files (Ch9-style projects); a written-
// document project (e.g. Ch1's business plan) passes its own list --
// .docx/.pdf are binary and can't be read as text at all, so a project
// that's only ever turned in that way will always report 0 files found,
// which the caller surfaces as "can't auto-check this format" rather than
// silently scoring it.
function readCombinedSource(studentId, extensions = ['js', 'html', 'htm', 'css']) {
    const dir = path.join(UPLOADS_ROOT, String(studentId));
    const files = collectSourceFiles(dir, extensions);
    let combined = '';
    let bytesRead = 0;
    const MAX_BYTES = 2_000_000; // 2MB combined cap
    for (const file of files) {
        if (bytesRead >= MAX_BYTES) break;
        try {
            const content = fs.readFileSync(file, 'utf8');
            combined += '\n' + content;
            bytesRead += content.length;
        } catch (e) { /* unreadable file (binary, permissions) -- skip it */ }
    }
    return { combined, fileCount: files.length };
}

// Ch9 "Profile App Assembly" auto-grade criteria -- static presence checks
// against the student's own uploaded source, mirroring the 5 rubric
// criteria used for self/peer review. This is a heuristic (does the
// required pattern appear at all?), not real execution -- feedback spells
// out exactly what was and wasn't found so it's never a black box.
// level4_challenge is a stretch goal beyond the assignment's core 3-step
// requirement (assemble, logic, QA), not something every student needs to
// attempt to fully meet the standard -- it's scored separately as bonus
// points on top of the core score, not as a 5th equal-weight criterion,
// so skipping it can't cap a student who nailed the actual requirements
// below 100%.
const BONUS_MAX_POINTS = 10;

// Auto-grade config per project, keyed by exam_id (the same stable id the
// client already sends). Each entry names its own readable file types --
// Ch9 is real JS/HTML/CSS source; Ch1's Founder's Blueprint is a written
// business document, so it only makes sense to check for the required
// section names actually appearing in whatever plain-text-readable file
// the student turned in (a student writing it as an actual HTML page --
// plausible in this class -- or a .txt draft). A Word doc or PDF is
// binary and can't be read as text at all; that's a real, disclosed
// limit of this check, not a bug, and the response says so rather than
// silently scoring it as if nothing was found for a normal reason.
const AUTO_GRADE_CONFIGS = {
    'Ch9-Profile App Assembly': {
        extensions: ['js', 'html', 'htm', 'css'],
        criteria: [
            { key: 'event_listener', label: 'Event Listener Setup', checks: ['addEventListener', 'click'] },
            { key: 'prevent_default_inputs', label: 'Prevent Default & Input Capture', checks: ['preventDefault', '.value'] },
            { key: 'render_output', label: 'renderProfile Function & Output', checks: ['renderProfile', 'innerText'] },
            { key: 'qa_case', label: 'QA: Case-Insensitive Logic', checks: ['toLowerCase'] }
        ],
        bonus: { key: 'level4_challenge', label: 'Level 4.0 Challenge: Dynamic Elements (Bonus)', checks: ['createElement', 'appendChild'] }
    },
    'ch1_milestone_setup': {
        extensions: ['html', 'htm', 'txt', 'md'],
        criteria: [
            { key: 'business_plan', label: 'Part 1: Agency Business Plan sections present', checks: ['Executive Summary', 'Target Market', 'Digital Real Estate'] },
            { key: 'employee_handbook', label: 'Part 2: Employee Handbook sections present', checks: ['Job Description', 'Code of Conduct', 'Conflict Resolution'] },
            { key: 'agency_application', label: 'Part 3: Agency Application sections present', checks: ['cover letter'] }
        ],
        bonus: null
    }
};

router.post('/student/project-auto-grade', requireSelfOrStaff(), async (req, res) => {
    const { chapter_project_id, exam_id, student_id } = req.body;
    if (!chapter_project_id || !exam_id || !student_id)
        return res.status(400).json({ error: 'chapter_project_id, exam_id, student_id required' });
    const config = AUTO_GRADE_CONFIGS[exam_id];
    if (!config) return res.status(400).json({ error: 'Auto-check isn\'t set up for this project yet.' });
    try {
        const { combined, fileCount } = readCombinedSource(student_id, config.extensions);
        if (fileCount === 0) {
            return res.status(404).json({
                error: `No auto-checkable files found yet. This check can only read ${config.extensions.join('/')} files -- ` +
                       `a Word doc or PDF can't be scanned as text, so ask your teacher to grade a document upload directly instead.`
            });
        }
        const combinedLower = combined.toLowerCase();
        const caseInsensitiveIncludes = (haystackLower, needle) => haystackLower.includes(needle.toLowerCase());

        const rubric = config.criteria.map(c => {
            const found = c.checks.filter(pattern => caseInsensitiveIncludes(combinedLower, pattern));
            const pct = found.length / c.checks.length;
            return { key: c.key, label: c.label, checksLookedFor: c.checks, checksFound: found, score4: Math.round(pct * 4), bonus: false };
        });

        let bonusEntry = null;
        if (config.bonus) {
            const bonusFound = config.bonus.checks.filter(pattern => caseInsensitiveIncludes(combinedLower, pattern));
            bonusEntry = {
                key: config.bonus.key, label: config.bonus.label,
                checksLookedFor: config.bonus.checks, checksFound: bonusFound, bonus: true,
                bonusPoints: Math.round((bonusFound.length / config.bonus.checks.length) * BONUS_MAX_POINTS)
            };
            rubric.push(bonusEntry);
        }

        const baseScore = Math.round((rubric.filter(c => !c.bonus).reduce((sum, c) => sum + c.score4, 0) / (config.criteria.length * 4)) * 100);
        const scoreOutOf100 = Math.min(100, baseScore + (bonusEntry ? bonusEntry.bonusPoints : 0));
        const feedback = [
            ...rubric.filter(c => !c.bonus).map(c => `${c.label}: ${c.checksFound.length}/${c.checksLookedFor.length} expected pattern(s) found (${c.checksFound.join(', ') || 'none'})`),
            ...(bonusEntry ? [`${bonusEntry.label}: ${bonusEntry.checksFound.length}/${bonusEntry.checksLookedFor.length} found, +${bonusEntry.bonusPoints} bonus pts`] : [])
        ].join(' | ');

        const result = await withConnection((connection) => saveEvaluationAndAggregate(connection, {
            chapter_project_id, exam_id, student_id, evaluator_student_id: null, evaluator_type: 'auto',
            score: scoreOutOf100, max_score: 100, rubric_json: rubric, feedback
        }));
        res.json({ success: true, rubric, score: scoreOutOf100, aggregate: result });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to run auto-grade check' }); }
});

router.get('/student/assignments-visible', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    try {
        const outcome = await withConnection(async (connection) => {
            const [students] = await connection.execute(
                'SELECT student_id, section_id FROM students WHERE student_id = ? LIMIT 1',
                [student_id]
            );
            if (students.length === 0) return { status: 404, body: { error: 'Student not found' } };
            const courseCode = await resolveCourseId(connection, students[0].section_id);
            if (!courseCode) return { status: 400, body: { error: 'Unable to resolve course for student section' } };
            const [assignments] = await connection.execute(
                'SELECT exam_id, title, total_points, course_id FROM exams WHERE course_id = ? ORDER BY title ASC, exam_id ASC',
                [courseCode]
            );
            return { status: 200, body: { student_id, course_id: courseCode, assignments } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch visible assignments' }); }
});

router.post('/admin/project-spec', async (req, res) => {
    const {
        chapter_id, chapter_title, course_id, exam_id, project_title, project_spec_html,
        self_reflection_weight, peer_review_weight, auto_grade_weight, is_active
    } = req.body;
    if (!chapter_id || !course_id || !exam_id || !project_title)
        return res.status(400).json({ error: 'chapter_id, course_id, exam_id, and project_title are required' });
    try {
        await withConnection((connection) => connection.execute(
            `INSERT INTO chapter_projects
             (chapter_id, chapter_title, course_id, exam_id, project_title, project_spec_html,
              self_reflection_weight, peer_review_weight, auto_grade_weight, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               chapter_title = VALUES(chapter_title), project_title = VALUES(project_title),
               project_spec_html = VALUES(project_spec_html),
               self_reflection_weight = VALUES(self_reflection_weight),
               peer_review_weight = VALUES(peer_review_weight),
               auto_grade_weight = VALUES(auto_grade_weight),
               is_active = VALUES(is_active)`,
            [
                chapter_id, chapter_title || chapter_id, course_id, exam_id, project_title,
                project_spec_html || '', Number(self_reflection_weight ?? 33.33),
                Number(peer_review_weight ?? 33.33), Number(auto_grade_weight ?? 33.34),
                Number(is_active ?? 1)
            ]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save project spec' }); }
});

router.get('/projects/specs', requireLogin, async (req, res) => {
    const { course_id } = req.query;
    if (!course_id) return res.status(400).json({ error: 'course_id is required' });
    try {
        const rows = await withConnection((connection) => connection.execute(
            `SELECT id, chapter_id, chapter_title, course_id, exam_id, project_title, project_spec_html,
                    self_reflection_weight, peer_review_weight, auto_grade_weight, is_active, updated_at
             FROM chapter_projects
             WHERE course_id = ? AND is_active = 1
             ORDER BY chapter_id ASC`,
            [course_id]
        ).then(([rows]) => rows));
        res.json({ specs: rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch project specs' }); }
});

router.post('/student/project-submission', requireSelfOrStaff(), async (req, res) => {
    const { student_id, chapter_project_id, exam_id, original_filename, stored_path, file_hash, submission_mode, overwrite_of_submission_id } = req.body;
    if (!student_id || !chapter_project_id || !exam_id || !original_filename || !stored_path)
        return res.status(400).json({ error: 'Missing required submission fields' });
    const mode = ['new', 'overwrite', 'new_version'].includes(submission_mode) ? submission_mode : 'new';
    try {
        const nextVersion = await withConnection(async (connection) => {
            const [versionRows] = await connection.execute(
                'SELECT COALESCE(MAX(version_no), 0) AS max_version FROM project_submissions WHERE student_id = ? AND chapter_project_id = ?',
                [student_id, chapter_project_id]
            );
            const nextVersion = Number(versionRows[0]?.max_version || 0) + 1;
            await connection.execute(
                `INSERT INTO project_submissions
                 (student_id, chapter_project_id, exam_id, original_filename, stored_path, file_hash, submission_mode, version_no, overwrite_of_submission_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [student_id, chapter_project_id, exam_id, original_filename, stored_path, file_hash || null, mode, nextVersion, overwrite_of_submission_id || null]
            );
            return nextVersion;
        });
        res.json({ success: true, version_no: nextVersion });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save project submission metadata' }); }
});

// Failed peer-review confirmations (wrong password or code), per reviewee
// session: 5 tries per 15 minutes, so a reviewer's password can't be guessed
// from a classmate's screen.
const confirmFailures = new Map(); // student_id -> [timestamps]
const CONFIRM_WINDOW_MS = 15 * 60 * 1000;
const tooManyConfirmFailures = (id) => (confirmFailures.get(id) || []).filter(t => Date.now() - t < CONFIRM_WINDOW_MS).length >= 5;
const noteConfirmFailure = (id) => confirmFailures.set(id, [...(confirmFailures.get(id) || []).filter(t => Date.now() - t < CONFIRM_WINDOW_MS), Date.now()]);

let confirmedByColumnReady = false;
async function ensureConfirmedByColumn(connection) {
    if (confirmedByColumnReady) return;
    await connection.execute('ALTER TABLE project_evaluations ADD COLUMN IF NOT EXISTS confirmed_by VARCHAR(20) NULL');
    confirmedByColumnReady = true;
}

// A signature typed on the peer review screen: the person's own password,
// or the teacher's daily code. null = signed; otherwise the refusal to send.
async function checkPeerSignature(connection, signerId, password, code, sessionId, who) {
    code = String(code || '').trim();
    if (code) {
        if (tooManyConfirmFailures(`${sessionId}:code`)) return { status: 429, body: { error: 'Too many wrong codes. Wait 15 minutes and try again.' } };
        if (isValidDailyCode(code)) return null;
        noteConfirmFailure(`${sessionId}:code`);
        return { status: 403, body: { error: 'That daily code is not right.' } };
    }
    if (!password) return { status: 403, body: { error: `${who} must type their own password (or your teacher enters today's code).` } };
    if (tooManyConfirmFailures(`${sessionId}:pw`)) return { status: 429, body: { error: "Too many wrong passwords. Have your teacher enter today's code instead, or wait 15 minutes." } };
    const [[row]] = await connection.execute('SELECT password, password_hash FROM students WHERE student_id = ? LIMIT 1', [signerId]);
    const hash = row && (row.password || row.password_hash);
    const typed = String(password);
    if (hash && (await bcrypt.compare(typed, hash) || (typed.trim() !== typed && await bcrypt.compare(typed.trim(), hash)))) return null;
    noteConfirmFailure(`${sessionId}:pw`);
    return { status: 403, body: { error: "That username and password don't match. Check the spelling and Caps Lock, and make sure the box was empty before typing." } };
}

router.post('/student/project-evaluation', async (req, res) => {
    const { chapter_project_id, exam_id, evaluator_type, score, max_score, rubric_json, feedback, confirm_password, confirm_code } = req.body;
    let { student_id, evaluator_student_id } = req.body;
    // Since 2026-12-11 the peer review screen has no name list: the person who
    // isn't signed in types their own username (and password). Turn it into
    // their student ID here; an unknown username counts as a wrong password.
    const typedEvaluator = String(req.body.evaluator_username || '').trim();
    const typedReviewee = String(req.body.student_username || '').trim();
    if (evaluator_type === 'peer' && (typedEvaluator || typedReviewee)) {
        const sid = String(req.session?.user?.student_id || '');
        if (tooManyConfirmFailures(`${sid}:pw`)) return res.status(429).json({ error: "Too many wrong tries. Have your teacher enter today's code instead, or wait 15 minutes." });
        try {
            const found = await withConnection(async (c) => {
                const [rows] = await c.execute(
                    'SELECT student_id FROM students WHERE username = ? AND (archived IS NULL OR archived = 0) LIMIT 1', [typedEvaluator || typedReviewee]);
                return rows[0] || null;
            });
            if (!found) {
                noteConfirmFailure(`${sid}:pw`);
                return res.status(403).json({ error: "That username and password don't match. Check the spelling and Caps Lock." });
            }
            if (typedEvaluator) evaluator_student_id = found.student_id; else student_id = found.student_id;
        } catch (err) { console.error(err); return res.status(500).json({ error: 'Failed to save evaluation/aggregate' }); }
    }
    if (!chapter_project_id || !exam_id || !student_id || !evaluator_type)
        return res.status(400).json({ error: 'chapter_project_id, exam_id, student_id, evaluator_type are required' });
    if (!['self', 'peer', 'auto'].includes(evaluator_type))
        return res.status(400).json({ error: 'evaluator_type must be one of self|peer|auto' });

    // Allowed callers: the reviewee (student_id) themselves, staff, or -- for
    // a peer review only -- the reviewer (evaluator_student_id) signed in on
    // their own account.
    //
    // Checking only that student_id matched the session (the old
    // requireSelfOrStaff()) never checked WHICH evaluator_type a caller may
    // submit, so the reviewee's own session could write a fabricated 'auto'
    // 100% or a 'peer' score naming any student_id as the reviewer. Both
    // wrote straight into the real gradebook.
    const sessionUser = req.session?.user;
    const sessionId = String(sessionUser?.student_id || '');
    const isStaff = sessionUser && (sessionUser.role === 'admin' || sessionUser.section_id === 'Teacher');
    const isReviewee = !!sessionId && sessionId === String(student_id);
    const isReviewer = evaluator_type === 'peer' && !!sessionId && sessionId === String(evaluator_student_id || '');
    if (!isStaff && !isReviewee && !isReviewer) return res.status(401).json({ error: 'Not authorized.' });
    try {
        const outcome = await withConnection(async (connection) => {
            // Auto-grade scores only ever come from the real check
            // (/student/project-auto-grade, which reads the student's actual
            // uploaded source and calls saveEvaluationAndAggregate directly) --
            // never accepted from this public endpoint for a non-staff caller.
            if (evaluator_type === 'auto' && !isStaff) {
                return { status: 403, body: { error: 'Auto-grade scores can only come from the auto-check.' } };
            }

            if (evaluator_type === 'peer' && !isStaff) {
                if (!evaluator_student_id) {
                    return { status: 400, body: { error: 'evaluator_student_id is required for a peer review.' } };
                }
                if (String(evaluator_student_id) === String(student_id)) {
                    return { status: 403, body: { error: "You can't peer-review your own project." } };
                }
                // Confirm the named peer is a real, active classmate (or an
                // AS-aide covering this section) -- not just any ID the client
                // happens to send.
                // Every class the student is in counts (a dual-enrolled student's CS class is an
                // additional one: Web Design is their main class).
                const [revieweeRows] = await connection.execute(
                    `SELECT section_id FROM students WHERE student_id = ?
                     UNION SELECT section_id FROM student_additional_sections WHERE student_id = ?`, [student_id, student_id]);
                const validSections = [...new Set(revieweeRows.flatMap((r) => {
                    const sec = String(r.section_id || '').toUpperCase();
                    return sec.startsWith('AS-') ? [sec, sec.slice(3)] : [sec, `AS-${sec}`];
                }).filter((x) => x && x !== 'AS-'))];
                // CS unit projects: a reviewer from any CS period counts (teacher 2026-12-11).
                if (isCsUnitProject(exam_id)) {
                    const csAll = await csPeerSections(connection);
                    if (validSections.some(s => csAll.includes(s))) validSections.splice(0, validSections.length, ...csAll);
                }
                const marks = validSections.map(() => '?').join(',') || "''";
                const [peerRows] = await connection.execute(
                    `SELECT s.student_id FROM students s
                     WHERE s.student_id = ? AND (s.archived IS NULL OR s.archived = 0)
                       AND (s.section_id IN (${marks})
                            OR s.student_id IN (SELECT student_id FROM student_additional_sections WHERE section_id IN (${marks})))`,
                    [evaluator_student_id, ...validSections, ...validSections]
                );
                if (peerRows.length === 0) {
                    return { status: 403, body: { error: isCsUnitProject(exam_id) ? 'The reviewer must be an active Computer Science student.' : 'evaluator_student_id must be an active classmate in the same section.' } };
                }
                // CS unit projects and WD chapter projects: only someone who
                // has completed the unit/chapter (uploaded their own project)
                // can review, and only an uploaded project can be reviewed
                // (teacher decision 2026-10-23; WD 2026-11-19).
                if (isGatedProject(exam_id)) {
                    const unit = projectUnitLabel(exam_id);
                    if (!(await hasProjectUpload(connection, student_id, exam_id))) {
                        return { status: 403, body: { error: `This ${unit} project hasn't been uploaded yet. Upload it in the Dropbox before anyone reviews it.` } };
                    }
                    if (!(await hasProjectUpload(connection, evaluator_student_id, exam_id))) {
                        return { status: 403, body: { error: `The reviewer hasn't turned in their own ${unit} project yet. Only students who have completed ${unit} can review it.` } };
                    }
                }
            }

            // Reviewing a classmate's project from the reviewer's own login: the
            // classmate typed their username, so they sign with their password
            // (or the daily code) too -- both people are there (2026-12-11).
            if (evaluator_type === 'peer' && !isStaff && typedReviewee) {
                const refused = await checkPeerSignature(connection, student_id, confirm_password, confirm_code, sessionId, 'Your classmate');
                if (refused) return refused;
            }

            // A peer review typed on the reviewee's own screen has to be
            // signed by the classmate who did it -- their own password -- or
            // witnessed by the teacher with the daily code. Before
            // 2026-10-23 a student could pick any classmate's name and
            // submit a "peer review" alone.
            let confirmedBy = null;
            if (evaluator_type === 'peer') {
                if (isStaff) confirmedBy = 'staff';
                else if (isReviewer) confirmedBy = 'reviewer-login';
                else {
                    // Separate try limits: a reviewer's wrong passwords must
                    // never lock out the teacher's daily code (they did at
                    // first: Liam/Isaac, 2026-10-23), and the 6-digit code
                    // gets its own limit so it can't be guessed.
                    const code = String(confirm_code || '').trim();
                    if (code) {
                        if (tooManyConfirmFailures(`${sessionId}:code`)) {
                            return { status: 429, body: { error: 'Too many wrong codes. Wait 15 minutes and try again.' } };
                        }
                        if (isValidDailyCode(code)) confirmedBy = 'daily-code';
                        else {
                            noteConfirmFailure(`${sessionId}:code`);
                            return { status: 403, body: { error: 'That daily code is not right.' } };
                        }
                    } else if (confirm_password) {
                        if (tooManyConfirmFailures(`${sessionId}:pw`)) {
                            return { status: 429, body: { error: 'Too many wrong passwords. Have your teacher enter today\'s code instead, or wait 15 minutes.' } };
                        }
                        const [[reviewer]] = await connection.execute(
                            'SELECT password, password_hash FROM students WHERE student_id = ? LIMIT 1', [evaluator_student_id]);
                        const hash = reviewer && (reviewer.password || reviewer.password_hash);
                        // A stray space a touch keyboard adds after the last character doesn't count against them.
                        const typed = String(confirm_password);
                        if (hash && (await bcrypt.compare(typed, hash) || (typed.trim() !== typed && await bcrypt.compare(typed.trim(), hash)))) confirmedBy = 'reviewer-login';
                        else {
                            noteConfirmFailure(`${sessionId}:pw`);
                            return { status: 403, body: { error: "That password doesn't match the reviewer's account. Make sure the box was empty before they typed (the browser may have filled in a saved password), or have your teacher enter today's code." } };
                        }
                    } else {
                        return { status: 403, body: { error: 'Your reviewer must confirm this review with their own password, or your teacher with the daily code.' } };
                    }
                }
            }

            const result = await saveEvaluationAndAggregate(connection, { chapter_project_id, exam_id, student_id, evaluator_student_id, evaluator_type, score, max_score, rubric_json, feedback });
            if (confirmedBy) {
                await ensureConfirmedByColumn(connection);
                await connection.execute(
                    `UPDATE project_evaluations SET confirmed_by = ?
                     WHERE chapter_project_id = ? AND exam_id = ? AND student_id = ? AND evaluator_student_id = ? AND evaluator_type = 'peer'`,
                    [confirmedBy, chapter_project_id, exam_id, student_id, evaluator_student_id || '']);
            }
            return { status: 200, body: { success: true, aggregate: result } };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save evaluation/aggregate' }); }
});

router.get('/student/project-aggregate', requireSelfOrStaff(), async (req, res) => {
    const { chapter_project_id, exam_id, student_id } = req.query;
    if (!chapter_project_id || !exam_id || !student_id)
        return res.status(400).json({ error: 'chapter_project_id, exam_id, student_id required' });
    try {
        const result = await withConnection(async (connection) => {
            const [aggregateRows] = await connection.execute(
                'SELECT * FROM project_grade_aggregates WHERE chapter_project_id = ? AND exam_id = ? AND student_id = ? LIMIT 1',
                [chapter_project_id, exam_id, student_id]
            );
            const [evalRows] = await connection.execute(
                `SELECT pe.id, pe.evaluator_type, pe.evaluator_student_id, s.first_name AS evaluator_first_name,
                        s.last_name AS evaluator_last_name, pe.score, pe.max_score, pe.feedback, pe.created_at, pe.updated_at
                 FROM project_evaluations pe
                 LEFT JOIN students s ON s.student_id = pe.evaluator_student_id
                 WHERE pe.chapter_project_id = ? AND pe.exam_id = ? AND pe.student_id = ?
                 ORDER BY pe.created_at DESC`,
                [chapter_project_id, exam_id, student_id]
            );
            // CS unit / WD chapter projects: what's still needed before the grade posts.
            let gate = null;
            if (isGatedProject(exam_id)) {
                const [[posted]] = await connection.execute('SELECT COUNT(*) AS n FROM responses WHERE student_id = ? AND exam_id = ?', [student_id, exam_id]);
                gate = {
                    uploaded: await hasProjectUpload(connection, student_id, exam_id),
                    peer_reviewed: !!aggregateRows[0] && aggregateRows[0].peer_score !== null,
                    posted: Number(posted.n) > 0
                };
            }
            // Excused from this one project (EX, e.g. a late enrollee's from before they joined) counts as excused too
            const [[ex]] = await connection.execute("SELECT COUNT(*) AS n FROM responses WHERE student_id = ? AND exam_id = ? AND score = 'EX'", [student_id, exam_id]);
            return { aggregate: aggregateRows[0] || null, evaluations: evalRows, projectExempt: isProjectExempt(student_id) || !!ex.n, projectAfterTest: isProjectAfterTest(student_id), gate };
        });
        res.json(result);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch project aggregate' }); }
});

module.exports = router;
