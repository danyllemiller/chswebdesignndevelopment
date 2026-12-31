// server/routes/agenda.js
// Replaces api/agenda/get.php and api/admin/save-agenda-content.php --
// neither had any auth. get.php only reads lesson-plan text (not student
// PII), but save-agenda-content.php let anyone silently overwrite any
// day's lesson plan/warm-up content with no check at all.
const express = require('express');
const router = express.Router();
const { withConnection } = require('../db');
const { requireStaff, requireLogin, isStaffSession } = require('../helpers');
const semester = require('../lib/semester');

const AGENDA_CONTENT_DDL = `CREATE TABLE IF NOT EXISTS agenda_content (
    course     VARCHAR(20) NOT NULL,
    block_num  INT         NOT NULL,
    content    LONGTEXT    NOT NULL,
    updated_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (course, block_num)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const AGENDA_SCHEDULE_DDL = `CREATE TABLE IF NOT EXISTS agenda_schedule (
    course     VARCHAR(20) NOT NULL,
    track      VARCHAR(10) NOT NULL DEFAULT 'main',
    block_num  INT         NOT NULL,
    event_date DATE        NOT NULL,
    PRIMARY KEY (course, track, block_num),
    KEY idx_lookup (course, track, event_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const AGENDA_DAYS_DDL = `CREATE TABLE IF NOT EXISTS agenda_days (
    course     VARCHAR(20) NOT NULL,
    track      VARCHAR(10) NOT NULL DEFAULT 'main',
    event_date DATE        NOT NULL,
    block_num  INT         NOT NULL,
    PRIMARY KEY (course, track, event_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// Every slide a Jotability send replaces, as it was (POST /agenda/sync/lessons).
const AGENDA_HISTORY_DDL = `CREATE TABLE IF NOT EXISTS agenda_content_history (
    id          INT         NOT NULL AUTO_INCREMENT PRIMARY KEY,
    course      VARCHAR(20) NOT NULL,
    block_num   INT         NOT NULL,
    content     LONGTEXT    NOT NULL,
    source      VARCHAR(40) NOT NULL,
    replaced_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_block (course, block_num)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// A combined day: when Jotability's pacing gives a chapter fewer class days
// than it has lessons, two lessons share one day instead of one being
// skipped (2026-10-23). block_num stays the day's first lesson; the others
// are listed here, in order, as comma-separated block numbers.
let alsoColumnReady = false;
async function ensureAlsoColumn(connection) {
    if (alsoColumnReady) return;
    await connection.execute(AGENDA_DAYS_DDL);
    await connection.execute('ALTER TABLE agenda_days ADD COLUMN IF NOT EXISTS also_blocks VARCHAR(255) NULL');
    alsoColumnReady = true;
}
const parseAlso = v => String(v || '').split(',').map(n => parseInt(n, 10)).filter(n => n > 0);

// Slides made from Jotability lesson plans (2026-10-29): seq is the lesson's
// place in Jotability's teaching order, retired = its lesson was deleted
// (kept for the past days that showed it), jot_lesson = the Jotability lesson
// the slide comes from, so the slide editor sends the teacher there.
let jotColumnsReady = false;
async function ensureJotColumns(connection) {
    if (jotColumnsReady) return;
    await connection.execute(AGENDA_CONTENT_DDL);
    await connection.execute('ALTER TABLE agenda_content ADD COLUMN IF NOT EXISTS seq INT NULL, ADD COLUMN IF NOT EXISTS retired TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS jot_lesson INT NULL');
    await connection.execute(AGENDA_HISTORY_DDL);
    jotColumnsReady = true;
}

// mysql2 hands DATE columns back as local-midnight Date objects; toISOString()
// would shift them a day early west of UTC, so format the local parts.
const ymd = d => (d instanceof Date)
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : String(d).slice(0, 10);

// This is the teacher's own daily-planning tool (admin/daily-agenda.html),
// not student-facing, so staff-only rather than merely requireLogin.
router.get('/agenda/get', requireStaff, async (req, res) => {
    const course = String(req.query.course || '').trim();
    if (!course) return res.status(400).json({ error: 'course is required' });
    try {
        const result = await withConnection(async (connection) => {
            await connection.execute(AGENDA_CONTENT_DDL);
            await connection.execute(AGENDA_SCHEDULE_DDL);

            const [contentRows] = await connection.execute(
                'SELECT block_num, content FROM agenda_content WHERE course = ? ORDER BY block_num', [course]
            );
            const content = {};
            contentRows.forEach(r => { content[r.block_num] = JSON.parse(r.content); });

            const [scheduleRows] = await connection.execute(
                'SELECT track, block_num, event_date FROM agenda_schedule WHERE course = ? ORDER BY track, block_num', [course]
            );
            const schedule = {};
            scheduleRows.forEach(r => {
                if (!schedule[r.track]) schedule[r.track] = {};
                schedule[r.track][r.block_num] = r.event_date.toISOString().split('T')[0];
            });

            // Date -> block, written by Jotability. A block can land on more
            // than one date here (a "didn't finish" day repeats the same
            // slide), which agenda_schedule's one-date-per-block key can't hold.
            await ensureAlsoColumn(connection);
            const [dayRows] = await connection.execute(
                'SELECT track, event_date, block_num, also_blocks FROM agenda_days WHERE course = ?', [course]
            );
            const days = {}, also = {};
            dayRows.forEach(r => {
                (days[r.track] = days[r.track] || {})[ymd(r.event_date)] = r.block_num;
                const extra = parseAlso(r.also_blocks);
                if (extra.length) (also[r.track] = also[r.track] || {})[ymd(r.event_date)] = extra;
            });

            // Slides that come from a Jotability lesson: the editor sends the teacher there
            await ensureJotColumns(connection);
            const [jotRows] = await connection.execute('SELECT block_num, jot_lesson FROM agenda_content WHERE course = ? AND jot_lesson IS NOT NULL', [course]);
            const jot = {};
            jotRows.forEach(r => { jot[r.block_num] = r.jot_lesson; });

            return { content, schedule, days, also, jot };
        });
        res.json({ course, content: result.content, schedule: result.schedule, days: result.days, also: result.also, jot: result.jot });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch agenda' }); }
});

// ── Student agenda (student/agenda.html) ─────────────────────────────────
// Read-only view of a student's own class agenda for any class day (past or
// future). Only student-facing fields of the slide are sent. The course and
// track come from the student's enrolled sections (primary + additional):
// a WD1 section -> wd1, WD2 and AS sections -> wd2, CS -> cs_s1 on the A- or
// B-day track by the period's letter. Staff can view any course.
const COURSE_BY_ID = { '05254G1S': 'wd1', '05254G2S': 'wd2', '05254EF-201': 'wd2', '05254ES': 'wd2', '10003GS': 'cs_s1' };
const COURSE_LABELS = { wd1: 'Web Design 1', wd2: 'Web Design 2', cs_s1: 'Computer Science' };
const STUDENT_FIELDS = ['chapterLabel', 'minimumDay', 'objective', 'doNowType', 'doNowPrompt', 'tasksTitle', 'tasksList', 'exitTicket', 'milestone', 'hook', 'hookLine', 'hookSinker'];
const HOOK_FIELDS = ['hook', 'hookLine', 'hookSinker'];

async function studentAgendaOptions(connection, req) {
    if (isStaffSession(req)) {
        return [
            { course: 'wd1', track: 'main', label: 'Web Design 1' }, { course: 'wd2', track: 'main', label: 'Web Design 2' },
            { course: 'cs_s1', track: 'A', label: 'Computer Science (A days)' }, { course: 'cs_s1', track: 'B', label: 'Computer Science (B days)' }
        ];
    }
    const sid = String(req.session.user.student_id);
    const [rows] = await connection.execute(
        `SELECT cs.section_id, cs.course_id FROM class_sections cs
         WHERE cs.archived = 0 AND (cs.section_id = (SELECT section_id FROM students WHERE student_id = ? LIMIT 1)
            OR cs.section_id IN (SELECT section_id FROM student_additional_sections WHERE student_id = ?))`, [sid, sid]);
    const seen = new Set(), out = [];
    rows.forEach(r => {
        const course = COURSE_BY_ID[r.course_id];
        if (!course) return;
        const track = course === 'cs_s1' ? (String(r.section_id).charAt(0).toUpperCase() === 'B' ? 'B' : 'A') : 'main';
        const key = course + track;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ course, track, label: `${COURSE_LABELS[course]} (${r.section_id})` });
    });
    return out;
}

// GET /agenda/student?course=&track=&date=YYYY-MM-DD
router.get('/agenda/student', requireLogin, async (req, res) => {
    try {
        const out = await withConnection(async (connection) => {
            await connection.execute(AGENDA_CONTENT_DDL);
            await connection.execute(AGENDA_SCHEDULE_DDL);
            await connection.execute(AGENDA_DAYS_DDL);
            const options = await studentAgendaOptions(connection, req);
            if (!options.length) return { options, error: 'No class agenda found for your schedule.' };
            const pick = options.find(o => o.course === req.query.course && o.track === (req.query.track || o.track)) || options[0];
            // Class days: Jotability's dates when it has sent them, else the original schedule.
            await ensureAlsoColumn(connection);
            let [dayRows] = await connection.execute(
                'SELECT event_date, block_num, also_blocks FROM agenda_days WHERE course = ? AND track = ? ORDER BY event_date', [pick.course, pick.track]);
            if (!dayRows.length) {
                [dayRows] = await connection.execute(
                    'SELECT event_date, block_num FROM agenda_schedule WHERE course = ? AND track = ? ORDER BY event_date', [pick.course, pick.track]);
            }
            const days = dayRows.map(r => ({ date: ymd(r.event_date), block: r.block_num, also: parseAlso(r.also_blocks) }));
            const today = ymd(new Date());
            const want = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today;
            const hit = days.find(d => d.date === want);
            // Whether the school calendar says this class meets that day, so a day
            // with nothing posted doesn't tell students there's no class.
            const meetsOn = MEETING_DAY_TYPES[pick.course] && MEETING_DAY_TYPES[pick.course][pick.track];
            const schoolDay = meetsOn ? meetsOn.includes(loadDayTypes()[want]) : null;
            const prev = [...days].reverse().find(d => d.date < want) || null;
            const next = days.find(d => d.date > want) || null;
            let content = null;
            if (hit) {
                const [[row]] = await connection.execute('SELECT content FROM agenda_content WHERE course = ? AND block_num = ?', [pick.course, hit.block]);
                const pickFields = (raw) => {
                    const c = typeof raw === 'string' ? JSON.parse(raw) : raw, out = {};
                    STUDENT_FIELDS.forEach(f => { if (c[f] !== undefined) out[f] = c[f]; });
                    return out;
                };
                if (row) {
                    content = pickFields(row.content);
                    // A combined day: the other lesson(s) taught in the same class.
                    for (const b of hit.also || []) {
                        const [[extra]] = await connection.execute('SELECT content FROM agenda_content WHERE course = ? AND block_num = ?', [pick.course, b]);
                        if (extra) (content.also = content.also || []).push(pickFields(extra.content));
                    }
                }
            }
            // A lesson's Hook, Line & Sinker opens class: students see it on the day, not ahead of time
            if (content && want > today) [content, ...(content.also || [])].forEach(x => HOOK_FIELDS.forEach(f => { delete x[f]; }));
            // Every Monday, Web Design 2 does the 10-minute WRS Sprint (wrsSprint.js; teacher, 2026-10-26).
            const sprint = pick.course === 'wd2' && !!schoolDay && new Date(`${want}T12:00:00`).getDay() === 1;
            return { options, course: pick.course, track: pick.track, label: pick.label, date: want, today,
                     isClassDay: !!hit, schoolDay, sprint, content, prevDate: prev && prev.date, nextDate: next && next.date };
        });
        res.json(out);
    } catch (err) { console.error('[agenda] student view error:', err); res.status(500).json({ error: 'Failed to load the agenda.' }); }
});

// Under /admin/ -- already covered by the blanket admin gate in server/api.js.
router.post('/admin/save-agenda-content', async (req, res) => {
    const course = String(req.body?.course || '').trim();
    const blockNum = parseInt(req.body?.block_num, 10) || 0;
    const content = req.body?.content;
    if (!course || !blockNum || typeof content !== 'object' || content === null || Array.isArray(content)) {
        return res.status(400).json({ error: 'course, block_num, and content are required' });
    }
    try {
        const saved = await withConnection(async (connection) => {
            await ensureJotColumns(connection);
            // Jotability is the master copy of these (teacher, 2026-10-29): an edit
            // here would be replaced by the lesson the next time it's sent.
            const [[row]] = await connection.execute('SELECT jot_lesson FROM agenda_content WHERE course = ? AND block_num = ?', [course, blockNum]);
            if (row && row.jot_lesson != null) return false;
            await connection.execute(
                `INSERT INTO agenda_content (course, block_num, content) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE content = VALUES(content)`,
                [course, blockNum, JSON.stringify(content)]
            );
            return true;
        });
        if (!saved) return res.status(409).json({ error: 'This slide comes from your Jotability lesson plan. Change the lesson in Jotability and this slide updates by itself.' });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save agenda content' }); }
});

// ── Jotability sync ─────────────────────────────────────────────────────
// Jotability (the teacher's planner app) is the master pacing calendar: it
// decides which date each agenda block is taught on, including repeats for
// "didn't finish" days and shifts for snow days. It runs on a different
// origin (an iPad home-screen app), so these routes use a shared secret
// (AGENDA_SYNC_KEY in .env) instead of the session cookie, plus CORS.
const crypto = require('crypto');
const { syncDueDates, AUTO_ENABLED: DUE_DATE_SYNC_ON } = require('../jobs/dueDateSync');
const SYNC_COURSES = new Set(['wd1', 'wd2', 'cs_s1']);
// The school-calendar day types (special-dates.csv) each course/track meets on.
// WD2 and Comp Sci joined WD1 on 2026-10-23, after Jotability put WD2 on A days.
const MEETING_DAY_TYPES = {
    wd1: { main: ['A', 'A_MIN', 'C'] },
    wd2: { main: ['B', 'B_MIN', 'C'] },
    cs_s1: { A: ['A', 'A_MIN', 'C'], B: ['B', 'B_MIN', 'C'] },
};
const SPECIAL_DATES_CSV = require('path').join(__dirname, '../../special-dates.csv');
function loadDayTypes() {
    const types = {};
    try {
        require('fs').readFileSync(SPECIAL_DATES_CSV, 'utf8').split(/\r?\n/).slice(1).forEach(line => {
            const [date, type] = line.split(',');
            if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) types[date] = (type || '').trim();
        });
    } catch (e) { console.error('[agenda sync] special-dates.csv:', e.message); }
    return types;
}

function syncCors(req, res, next) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
}
function requireSyncKey(req, res, next) {
    const expected = process.env.AGENDA_SYNC_KEY || '';
    if (expected.length < 24) return res.status(503).json({ error: 'Sync is not set up on the server yet (AGENDA_SYNC_KEY in .env).' });
    const given = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(expected).digest();
    if (!given || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'That sync key isn’t right.' });
    next();
}
router.use('/agenda/sync', syncCors);

// Chapter outline of a course's agenda, so Jotability can match each of its
// pacing units to a chapter's agenda blocks. A group is every block sharing
// the same chapterLabel prefix (the part before " · Day N of M"), in block
// order -- even when a re-teach day interrupts the chapter partway through.
// Slides sent from Jotability's lesson plans go in Jotability's order (seq)
// instead, and a retired one (its lesson was deleted) is left out.
router.get('/agenda/sync/outline', requireSyncKey, async (req, res) => {
    const course = String(req.query.course || '').trim();
    if (!SYNC_COURSES.has(course)) return res.status(400).json({ error: 'Unknown course' });
    try {
        const rows = await withConnection(async (connection) => {
            await ensureJotColumns(connection);
            const [r] = await connection.execute('SELECT block_num, content FROM agenda_content WHERE course = ? AND retired = 0 ORDER BY seq IS NULL, seq, block_num', [course]);
            return r;
        });
        const groups = [], byName = new Map();
        rows.forEach(r => {
            let c = {}; try { c = JSON.parse(r.content); } catch (e) { }
            const name = String(c.chapterLabel || `Block ${r.block_num}`).split(' · ')[0].trim();
            let g = byName.get(name);
            if (!g) { g = { name, full: [], short: [] }; groups.push(g); byName.set(name, g); }
            (c.minimumDay ? g.short : g.full).push(r.block_num);
        });
        res.json({ course, blocks: rows.length, groups });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to read the agenda outline' }); }
});

// What Jotability needs before it builds a course/track's send:
//   meeting / not_meeting -- the dates it does and doesn't meet on the school
//     calendar (special-dates.csv), so it leaves out the rest before it spreads
//     lessons over the days (2026-10-23: three B-day Mondays in Jotability's
//     calendar made the whole WD1 send fail the check below);
//   shown -- the lessons on each day before today. A re-send keeps those days,
//     so Jotability picks up after them instead of re-spreading the whole
//     chapter (2026-10-23: WD1 never got Ch3 Day 4 that way).
router.get('/agenda/sync/meeting-days', requireSyncKey, async (req, res) => {
    const course = String(req.query.course || '').trim();
    const track = String(req.query.track || 'main').trim();
    if (!SYNC_COURSES.has(course) || !/^(main|A|B)$/.test(track)) return res.status(400).json({ error: 'course and track are required' });
    const today = ymd(new Date());
    try {
        const shown = await withConnection(async (connection) => {
            await connection.execute(AGENDA_DAYS_DDL);
            await ensureAlsoColumn(connection);
            const [r] = await connection.execute('SELECT event_date, block_num, also_blocks FROM agenda_days WHERE course = ? AND track = ? AND event_date < ? ORDER BY event_date', [course, track, today]);
            return r.map(x => ({ date: ymd(x.event_date), blocks: [x.block_num, ...parseAlso(x.also_blocks)] }));
        });
        const allowed = MEETING_DAY_TYPES[course] && MEETING_DAY_TYPES[course][track];
        if (!allowed) return res.json({ course, track, today, shown, meets_on: null, meeting: null, not_meeting: [] });
        const types = loadDayTypes(), dates = Object.keys(types).sort();
        res.json({ course, track, today, shown, meets_on: allowed,
                   meeting: dates.filter(d => allowed.includes(types[d])), not_meeting: dates.filter(d => !allowed.includes(types[d])) });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to read the class days' }); }
});

// Replace one course/track's dates. Body: { course, track, days: [{ date: 'YYYY-MM-DD', block: N, also: [N, ...] }] }
// (also = more lessons taught the same day, in order; optional)
router.post('/agenda/sync/schedule', requireSyncKey, async (req, res) => {
    const course = String(req.body?.course || '').trim();
    const track = String(req.body?.track || 'main').trim();
    const days = Array.isArray(req.body?.days) ? req.body.days : null;
    if (!SYNC_COURSES.has(course) || !/^(main|A|B)$/.test(track) || !days) return res.status(400).json({ error: 'course, track and days are required' });
    const clean = [];
    for (const d of days) {
        const date = String(d?.date || ''), block = parseInt(d?.block, 10);
        const also = Array.isArray(d?.also) ? d.also.map(n => parseInt(n, 10)) : [];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(block > 0) || block > 1000 || also.length > 6 || also.some(n => !(n > 0) || n > 1000)) return res.status(400).json({ error: `Bad day entry: ${JSON.stringify(d)}` });
        clean.push([date, block, also]);
    }
    if (clean.length > 1000) return res.status(400).json({ error: 'Too many days' });
    // Each class meets only on its day types (MEETING_DAY_TYPES; WD1 is A1, so
    // A, A_MIN and C). A sync that puts it on another day is a calendar mismatch
    // on the sending side -- refuse the whole send and name the dates, rather
    // than save wrong slides.
    const allowed = MEETING_DAY_TYPES[course] && MEETING_DAY_TYPES[course][track];
    if (allowed) {
        const types = loadDayTypes();
        const bad = clean.filter(([date]) => !allowed.includes(types[date])).map(([date]) => `${date} (${types[date] || 'not in special-dates.csv'})`);
        if (bad.length) return res.status(400).json({ error: `${course} ${track} only meets on ${allowed.join('/')} days. These dates are not: ${bad.join(', ')}. Use special-dates.csv for A/B days.`, bad_dates: bad });
    }
    try {
        await withConnection(async (connection) => {
            await connection.execute(AGENDA_SCHEDULE_DDL);
            await ensureAlsoColumn(connection);
            // Keep the hand-made dates from before the first sync, once.
            await connection.execute('CREATE TABLE IF NOT EXISTS agenda_schedule_backup LIKE agenda_schedule');
            await connection.execute('INSERT IGNORE INTO agenda_schedule_backup SELECT * FROM agenda_schedule WHERE course = ? AND track = ?', [course, track]);
            await connection.beginTransaction();
            try {
                // Days already taught keep the slides they had: a re-send only
                // replaces today onward (2026-10-23 -- re-sending after the
                // Jotability lesson-order fix would otherwise rewrite what
                // every past class "did"). A course with no days on file yet
                // takes the whole send.
                const today = ymd(new Date());
                const [[{ n: pastRows }]] = await connection.execute('SELECT COUNT(*) AS n FROM agenda_days WHERE course = ? AND track = ? AND event_date < ?', [course, track, today]);
                const keepPast = Number(pastRows) > 0;
                // A send covers the semester its last day is in, never a later one. Jotability sends
                // Computer Science for the fall only (sem1), and that send must not wipe the spring
                // CS days (2026-12-31). upTo is exclusive; null = no later semester on the calendar.
                const lastSent = clean.reduce((m, [date]) => (date > m ? date : m), '');
                const upTo = lastSent ? semester.semesterFor(lastSent).end : null;
                const where = ['course = ?', 'track = ?'], args = [course, track];
                if (keepPast) { where.push('event_date >= ?'); args.push(today); }
                if (upTo) { where.push('event_date < ?'); args.push(upTo); }
                await connection.execute(`DELETE FROM agenda_days WHERE ${where.join(' AND ')}`, args);
                await connection.execute('DELETE FROM agenda_schedule WHERE course = ? AND track = ?', [course, track]);
                for (const [date, block, also] of clean) {
                    if (keepPast && date < today) continue;
                    await connection.execute('INSERT INTO agenda_days (course, track, event_date, block_num, also_blocks) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE block_num = VALUES(block_num), also_blocks = VALUES(also_blocks)', [course, track, date, block, also.length ? also.join(',') : null]);
                }
                const firstDate = new Map();
                const [allDays] = await connection.execute('SELECT event_date, block_num, also_blocks FROM agenda_days WHERE course = ? AND track = ?', [course, track]);
                for (const r of allDays) {
                    const date = ymd(r.event_date);
                    for (const b of [r.block_num, ...parseAlso(r.also_blocks)]) if (!firstDate.has(b) || date < firstDate.get(b)) firstDate.set(b, date);
                }
                // agenda_schedule keeps one date per block (the first) so the jump list still labels each slide.
                for (const [block, date] of firstDate) {
                    await connection.execute('INSERT INTO agenda_schedule (course, track, block_num, event_date) VALUES (?, ?, ?, ?)', [course, track, block, date]);
                }
                await connection.commit();
            } catch (e) { await connection.rollback(); throw e; }
        });
        // Gradebook due dates and the student calendar follow the new pacing
        // too (server/jobs/dueDateSync.js). A failure there never fails the
        // schedule save itself -- the slides are already updated.
        let dueDatesMoved = null;
        try {
            const r = DUE_DATE_SYNC_ON ? await syncDueDates(course) : null;
            dueDatesMoved = r ? r.applied : null;
        } catch (e) { console.error('[agenda sync] due-date sync failed:', e); }
        res.json({ success: true, course, track, days: clean.length, due_dates_moved: dueDatesMoved });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save the schedule' }); }
});

// Jotability's lesson plans -> the slides. Jotability's server sends a
// course's whole lesson list whenever a lesson changes (the teacher's edits
// and Claude's alike), in teaching order, and each slide is rebuilt from its
// lesson; server/lib/jotabilitySlides.js has the rules. Body:
//   { course, lessons: [{ id, block, unitId, unit, title, label, short, objectives,
//     standards, doNow, activities, exitTicket, due }], dryRun?, allowRetire? }
// Answers the block numbers given to new lessons (assigned), which Jotability
// saves as their ref, and what changed.
const { planLessonSync } = require('../lib/jotabilitySlides');
const syncText = (v, n) => String(v ?? '').slice(0, n);
const syncList = v => (Array.isArray(v) ? v : []).slice(0, 80).map(x => syncText(x, 2000));
function incomingLesson(x) {
    const id = parseInt(x?.id, 10), block = parseInt(x?.block, 10);
    if (!(id > 0)) return null;
    return {
        id, block: block > 0 ? block : null, unitId: syncText(x.unitId, 40), unit: syncText(x.unit, 200),
        title: syncText(x.title, 300), label: syncText(x.label, 200), short: !!x.short,
        objectives: syncList(x.objectives), standards: syncText(x.standards, 4000), doNow: syncText(x.doNow, 4000),
        activities: syncList(x.activities), exitTicket: syncText(x.exitTicket, 4000), due: syncText(x.due, 400),
        hook: syncText(x.hook, 1000), line: syncText(x.line, 1000), sinker: syncText(x.sinker, 1000)
    };
}
router.post('/agenda/sync/lessons', requireSyncKey, async (req, res) => {
    const course = String(req.body?.course || '').trim();
    const list = Array.isArray(req.body?.lessons) ? req.body.lessons : null;
    if (!SYNC_COURSES.has(course) || !list) return res.status(400).json({ error: 'course and lessons are required' });
    const lessons = list.slice(0, 1001).map(incomingLesson);
    if (!lessons.length || lessons.length > 1000 || lessons.some(l => !l) || new Set(lessons.map(l => l.id)).size !== lessons.length) {
        return res.status(400).json({ error: 'Send 1 to 1000 lessons, each with its own id.' });
    }
    const dryRun = !!req.body.dryRun;
    try {
        const out = await withConnection(async (connection) => {
            await ensureJotColumns(connection);
            await connection.beginTransaction();
            try {
                const [rows] = await connection.execute('SELECT block_num, content, seq, retired, jot_lesson FROM agenda_content WHERE course = ? FOR UPDATE', [course]);
                const existing = rows.map(r => {
                    let c = null; try { c = JSON.parse(r.content); } catch (e) { /* rebuilt from the lesson */ }
                    return { block: r.block_num, raw: r.content, content: c, seq: r.seq, retired: !!r.retired, jot: r.jot_lesson };
                });
                const plan = planLessonSync(existing, lessons);
                // Taking a big share of a course off the website at once is far more
                // likely a mix-up (the wrong notebook on this class) than real deletions.
                const active = existing.filter(r => !r.retired).length;
                if (plan.retire.length > Math.max(5, Math.ceil(active / 4)) && !req.body.allowRetire) {
                    await connection.rollback();
                    return { status: 409, body: { error: `This would take ${plan.retire.length} of the ${active} ${course} slides off the class website. Check that the right notebook is attached to this class, then send again and confirm.`, retire: plan.retire } };
                }
                if (dryRun) await connection.rollback();
                else {
                    for (const w of plan.writes) {
                        if (w.changed) {
                            if (w.raw != null) await connection.execute('INSERT INTO agenda_content_history (course, block_num, content, source) VALUES (?, ?, ?, ?)', [course, w.block, w.raw, 'jotability']);
                            await connection.execute(
                                `INSERT INTO agenda_content (course, block_num, content, seq, retired, jot_lesson) VALUES (?, ?, ?, ?, 0, ?)
                                 ON DUPLICATE KEY UPDATE content = VALUES(content), seq = VALUES(seq), retired = 0, jot_lesson = VALUES(jot_lesson)`,
                                [course, w.block, JSON.stringify(w.content), w.seq, w.lessonId]);
                        } else if (w.meta) {
                            await connection.execute('UPDATE agenda_content SET seq = ?, retired = 0, jot_lesson = ? WHERE course = ? AND block_num = ?', [w.seq, w.lessonId, course, w.block]);
                        }
                    }
                    for (const b of plan.retire) await connection.execute('UPDATE agenda_content SET retired = 1 WHERE course = ? AND block_num = ?', [course, b]);
                    await connection.commit();
                }
                return {
                    status: 200, body: {
                        success: true, dryRun, course, lessons: lessons.length, assigned: plan.assigned, retired: plan.retire,
                        changed: plan.writes.filter(w => w.changed).map(w => ({ block: w.block, lesson: w.lessonId, new: w.isNew, fields: w.fields }))
                    }
                };
            } catch (e) { await connection.rollback(); throw e; }
        });
        res.status(out.status).json(out.body);
    } catch (err) { console.error('[agenda sync] lessons:', err); res.status(500).json({ error: 'Failed to save the lesson plans' }); }
});

router.studentAgendaOptions = studentAgendaOptions; // reused by guidedNotebook.js (My Notebook tabs)
module.exports = router;
