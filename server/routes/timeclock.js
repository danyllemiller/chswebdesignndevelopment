const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { withConnection } = require('../db');
const { getCurrentSchoolYear, requireLogin, requireSelfOrStaff, isStaffSession } = require('../helpers');
const { loadClockinDays } = require('../lib/clockinDays');
const { isCfaQuestion } = require('../lib/wprCfaQuestions');
const { markDelayDays } = require('../tardyLogic');
const workWeek = require('../lib/workWeek');
// A clock-in question that's on the WPR Baseline CFA stays hidden in a student's history and journal, so
// they can't study it (or its answer) before the CFA (teacher 2026-11-05). Their points still show.
const CFA_HIDDEN = 'Hidden: this question is on the WPR Baseline CFA.';
const { pickWprQuestion, pickWprMcQuestion, WPR_MC_QUESTIONS } = require('../wprQuestionBank');

// Client-side JS errors on the timeclock widget were failing completely
// silently for some students with no way to see why -- multiple fixes
// aimed at guessed causes (stale cache, Bootstrap modal races, load
// ordering) each failed to resolve it for everyone, because guessing
// blind at a client-only failure with no console access just repeats the
// same cycle. This gives the client a place to report its own errors
// (message, stack, and where in the flow it happened) straight into the
// server logs, so the actual failure can be read directly instead of
// guessed at again.
// No login required (12/11): the reports that matter most are the ones sent
// AFTER a student's login ended mid-test -- requiring a login silently threw
// those away. Fields are clipped so this can't flood the log.
router.post('/client-error-log', async (req, res) => {
    const clip = (v, n) => (v == null ? v : String(v).slice(0, n));
    const { message, stack, url, student_id, context, userAgent, timestamp } = req.body || {};
    const loggedInAs = req.session?.user?.student_id || (req.session?.user ? 'staff' : null);
    console.error('[CLIENT ERROR]', JSON.stringify({ message: clip(message, 500), stack: clip(stack, 2000), url: clip(url, 300), student_id: clip(student_id, 20), context: clip(context, 200), userAgent: clip(userAgent, 200), timestamp: clip(timestamp, 40), loggedInAs }));
    res.json({ ok: true });
});

// new Date().toISOString().split('T')[0] gives the UTC calendar date, which
// for any Pacific evening between ~5pm and midnight is already "tomorrow" --
// causing every "today" lookup in this file to miss same-day rows that
// MySQL's NOW()/CURTIME() (server-local time) actually stored under the
// real local date. Use the server's own local date fields instead.
function getLocalDateStr(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// ==============================================================================
// DAY-TYPE / BELL-SCHEDULE RESOLUTION (server-side)
// Mirrors the identical merge logic already used client-side in
// js/student/timeclock.js, admin/tools/tardy-tracker.html, and
// student/intervention.html (special-dates.csv as the base layer,
// calendar_events overriding it when its type outranks the CSV's) so
// grading decisions here never disagree with what those pages show.
// ==============================================================================

const EVENT_TYPE_PRI = { A: 6, B: 5, C: 4, A_MIN: 3, B_MIN: 2, S: 2, OFF: 1, none: 0 };

function parseSpecialDatesCSV(text) {
    const map = new Map();
    const lines = text.split(/\r?\n/);
    const firstLine = lines.find(l => l.trim());
    const delim = firstLine && firstLine.includes('\t') ? '\t' : ',';
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        if (i === 0 && /^date/i.test(raw.split(delim)[0].trim())) continue;
        const cols = raw.split(delim);
        const date = cols[0]?.trim();
        const type = cols[1]?.trim();
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && type) map.set(date, { type });
    }
    return map;
}

// Briefly cached (60s) -- this runs on every clock-in/clock-out check, and
// the underlying data (a static CSV + a rarely-changing events table)
// doesn't need to be re-read on every single request.
let dayTypesCache = null;
let dayTypesCacheAt = 0;

async function getDayTypes(connection) {
    if (dayTypesCache && Date.now() - dayTypesCacheAt < 60000) return dayTypesCache;
    let csvText = '';
    try { csvText = fs.readFileSync(path.join(__dirname, '../../special-dates.csv'), 'utf8'); } catch (e) { /* fall through with an empty CSV layer */ }
    const dayTypes = parseSpecialDatesCSV(csvText);
    const [events] = await connection.execute('SELECT event_date, type FROM calendar_events');
    events.forEach(ev => {
        const dateStr = getLocalDateStr(new Date(ev.event_date));
        const existing = dayTypes.get(dateStr);
        if (existing) {
            if ((EVENT_TYPE_PRI[ev.type] ?? 0) > (EVENT_TYPE_PRI[existing.type] ?? 0)) existing.type = ev.type;
        } else {
            dayTypes.set(dateStr, { type: ev.type });
        }
    });
    // 2-hour delay days: same day type, `<type>_DELAY` bell times (see server/tardyLogic.js).
    await markDelayDays(connection, dayTypes);
    dayTypesCache = dayTypes;
    dayTypesCacheAt = Date.now();
    return dayTypes;
}

function getBellScheduleKeyForDate(dayTypes, dateStr) {
    const info = dayTypes.get(dateStr);
    if (!info || info.type === 'OFF' || info.type === 'none') return null;
    const jsDay = new Date(dateStr + 'T00:00:00').getDay();
    if (jsDay === 0 || jsDay === 6) return null;
    return info.type === 'S' ? 'summer' : (info.delayKey || info.type);
}

function isSchoolDay(dayTypes, dateStr) {
    return getBellScheduleKeyForDate(dayTypes, dateStr) !== null;
}

function mondayOf(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    const day = d.getDay();
    d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day));
    return d;
}

// Which "pair group" a date belongs to for question-rotation purposes:
// within each Monday-based week, count real school days in order -- the
// 1st is solo, the 2nd+3rd pair up, the 4th+5th pair up, and so on. Built
// on the ACTUAL school-day sequence (skipping weekends/holidays/off days
// via the real calendar), not fixed weekday names, so a Monday holiday
// correctly shifts the whole week's pairing instead of breaking it.
function pairGroupKey(dayTypes, dateStr) {
    const monday = mondayOf(dateStr);
    const mondayStr = getLocalDateStr(monday);
    let idx = 0;
    const cursor = new Date(monday);
    for (let i = 0; i < 14; i++) {
        const cStr = getLocalDateStr(cursor);
        if (isSchoolDay(dayTypes, cStr)) idx++;
        if (cStr === dateStr) {
            const group = idx > 0 ? Math.floor(idx / 2) + 1 : 0;
            return `${mondayStr}-g${group}`;
        }
        cursor.setDate(cursor.getDate() + 1);
    }
    return dateStr; // defensive fallback -- shouldn't normally be reached
}

async function getBellStartTime(connection, dayTypes, dateStr, period) {
    const scheduleKey = getBellScheduleKeyForDate(dayTypes, dateStr);
    if (!scheduleKey) return null;
    const p = String(period || '').trim().toUpperCase();
    const [rows] = await connection.execute(
        'SELECT start_time FROM bell_schedule WHERE schedule_type = ? AND period_label = ?',
        [scheduleKey, p]
    );
    let row = rows[0];
    if (!row) {
        const [allRows] = await connection.execute('SELECT period_label, start_time FROM bell_schedule WHERE schedule_type = ?', [scheduleKey]);
        row = allRows.find(r => p.includes(r.period_label));
    }
    return row ? row.start_time : null;
}

// On time = clocked in anywhere from the window opening (5 min before the
// bell) through 5 minutes after it. Arriving later than that is late;
// arriving early is always fine since the clock-in window itself doesn't
// open any earlier than 5 minutes before the bell.
function isOnTime(startTimeStr, now = new Date()) {
    if (!startTimeStr) return null; // no schedule resolved -- can't judge, don't penalize
    const [sh, sm] = String(startTimeStr).split(':').map(Number);
    const startMinutes = sh * 60 + sm;
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    return (nowMinutes - startMinutes) <= 5;
}

// When a period's class ends on a date. A minimum day with no bell rows of
// its own (B_MIN) uses its full day's, which only ever ends later.
async function getBellEndTime(connection, dayTypes, dateStr, period) {
    const key = getBellScheduleKeyForDate(dayTypes, dateStr);
    if (!key) return null;
    const full = key.replace(/_MIN$/, '');
    const p = String(period || '').trim().toUpperCase();
    const [rows] = await connection.execute('SELECT schedule_type, period_label, end_time FROM bell_schedule WHERE schedule_type IN (?, ?)', [key, full]);
    const pick = k => rows.find(r => r.schedule_type === k && r.period_label === p) || rows.find(r => r.schedule_type === k && p.includes(r.period_label));
    const row = pick(key) || pick(full);
    return row ? row.end_time : null;
}

// The clock-in happens in class, on a day the class meets, and a missed one
// can't be made up (teacher 2026-11-04): not after the period has ended, and
// not on a day that period doesn't meet. The auto-popup and status check in
// js/student/timeclock.js already closed clock-in at the end of class, but
// the manual Clock In button never checked, so this is the real gate.
// Walking in late is still fine (it loses the on-time point). A period with
// no course (aides) isn't graded, so it isn't held to this. Returns the
// message to show, or null when clock-in is open.
async function clockinClosed(connection, period, now = new Date()) {
    if (!periodToCourseKeyServer(period)) return null;
    const p = String(period || '').trim().toUpperCase();
    const today = getLocalDateStr(now);
    const days = await loadClockinDays(connection);
    if (!days.meets(p, today)) return `Your class (${p}) doesn't meet today, so there's no clock-in. A missed clock-in can't be made up.`;
    const end = await getBellEndTime(connection, await getDayTypes(connection), today, p);
    if (!end) return null;
    const [eh, em] = String(end).split(':').map(Number);
    if (now.getHours() * 60 + now.getMinutes() <= eh * 60 + em) return null;
    const at = `${((eh + 11) % 12) + 1}:${String(em).padStart(2, '0')} ${eh < 12 ? 'AM' : 'PM'}`;
    return `Clock-in for ${p} closed when class ended at ${at}. A missed clock-in can't be made up.`;
}

// Deterministic hash so every student in the same course sees the exact
// same question for the whole pair-group window, without needing to
// coordinate or store which question was "already picked" anywhere.
function hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    return Math.abs(hash);
}

// INTV was missing from both maps -- periodToCourseKeyServer('INTV') fell
// through to null, so TC_COURSE_ID_MAP[null] was always undefined and the
// whole grading block below silently skipped writing anything to
// exams/responses. The clock-in itself (clockins/timesheets rows) still
// recorded fine, so this was invisible unless you went looking for the
// missing gradebook entry specifically -- confirmed against a real
// Intervention student's clock-in history before fixing.
const PERIOD_COURSE_MAP = { A1: 'WD1', B2: 'WD2', AS: 'AS', A3: 'CS', A5: 'CS', B4: 'CS', B6: 'CS', B8: 'CS', INTV: 'INTV' };
const TC_COURSE_ID_MAP = { CS: '10003GS', WD1: '05254G1S', WD2: '05254G2S', AS: '05254EF-201', INTV: '34009GF-8' };

function periodToCourseKeyServer(period) {
    const p = String(period || '').trim().toUpperCase();
    if (PERIOD_COURSE_MAP[p]) return PERIOD_COURSE_MAP[p];
    const prefix = p.match(/^[A-Z]+/)?.[0];
    return (prefix && PERIOD_COURSE_MAP[prefix]) || null;
}

// Legacy clock-in endpoint (kept for backward compatibility)
router.post('/clockin', requireSelfOrStaff(), async (req, res) => {
    const { student_id, section_id, type, answer } = req.body;
    try {
        await withConnection((connection) => connection.execute(
            'INSERT INTO clockins (student_id, section_id, type, answer, timestamp) VALUES (?, ?, ?, ?, NOW())',
            [student_id, section_id, type, answer]
        ));
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Clock in failed.' }); }
});

// Scoped by period when provided: a dual-enrolled student who already
// clocked in for their morning period shouldn't be told they need to
// "clock out" the moment their afternoon period's page loads -- that's a
// separate class with its own separate clock-in. Falls back to the old
// student+date-only behavior if no period is given (backward compatible).
router.get('/timeclock/status', requireSelfOrStaff(), async (req, res) => {
    const { student_id, period } = req.query;
    try {
        const result = await withConnection(async (connection) => {
            const today = getLocalDateStr();
            const sql = period
                ? 'SELECT * FROM clockins WHERE student_id = ? AND section_id = ? AND DATE(timestamp) = ? ORDER BY timestamp DESC LIMIT 1'
                : 'SELECT * FROM clockins WHERE student_id = ? AND DATE(timestamp) = ? ORDER BY timestamp DESC LIMIT 1';
            const params = period ? [student_id, period, today] : [student_id, today];
            const [rows] = await connection.execute(sql, params);
            // 40-hour week (server/lib/workWeek.js): an 85-minute class is two workdays, with a clock-out at
            // the halfway point and a clock-back-in. workday tells the page the times; half is which half.
            const plan = period && today >= workWeek.WORK_WEEK_START ? await workWeek.dayPlan(connection, period, today) : null;
            const workday = workWeek.describe(plan);
            if (rows.length === 0) {
                const closed = period ? await clockinClosed(connection, period) : null;
                return closed ? { mode: 'in', closed, workday } : { mode: 'in', half: 1, workday };
            }
            const type = rows[0].type;
            let half = 1;
            if (plan && plan.days === 2) {
                const [shifts] = await connection.execute(
                    'SELECT clock_in FROM timesheets WHERE student_id = ? AND date = ? AND section_id = ? ORDER BY id', [student_id, today, period]);
                // Two rows = the second half. So is one that started at the halfway point (came in late).
                const firstIn = shifts.length ? workWeek.toMin(shifts[0].clock_in) : null;
                half = shifts.length >= 2 || (firstIn !== null && firstIn >= plan.halfway - workWeek.SECOND_HALF_OPENS) ? 2 : 1;
                // A clock-out in the last 5 minutes of class ends the day (no halfway clock-out happened)
                const now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes();
                if (type === 'out' && half === 1 && nowMin < plan.end - 5) {
                    const closed = await clockinClosed(connection, period);
                    return closed ? { ...rows[0], mode: 'done', workday, half } : { ...rows[0], mode: 'in', half: 2, workday };
                }
            }
            return { ...rows[0], mode: type === 'out' ? 'done' : 'out', half, workday };
        });
        res.json(result);
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch status' }); }
});

// ==============================================================================
// CURRENT-CHAPTER RESOLUTION
// "Current chapter" = the lowest-numbered chapter whose lab/milestone exam_id
// (cs_chN_... for CS, chN_... for WD) has the earliest due date that hasn't
// passed yet -- i.e. the chapter students are actively working on right now.
// Falls back to Chapter 1 if no due dates are set at all yet.
// ==============================================================================

const CS_COURSE_ID = '10003GS';

const CS_CHAPTER_TITLES = {
    1: 'Essential Computer Skills', 2: 'Ethics, Privacy & Law', 3: 'How Computers Work',
    4: 'Intro to Office Software', 5: 'The Language of Computers', 6: 'Storing Data',
    7: 'Mastering Spreadsheets', 8: 'Computational Modeling', 9: 'Problem Solving & Algorithms',
    10: 'Control Structures & Events', 11: 'Culture, Equity & Bias', 12: 'Ethics & Societal Impact',
    13: 'AI & Cross-Disciplinary Tech', 14: 'Advanced Data Structures', 15: 'Modularity & Procedures',
    16: 'The Software Development Lifecycle', 17: 'How the Internet Works', 18: 'Cybersecurity Threats',
    19: 'Defending Systems'
};

async function getCurrentChapter(connection, courseId, examIdRegex, chapterRegex) {
    const today = getLocalDateStr();
    const [rows] = await connection.execute(
        `SELECT exam_id, due_date FROM exams WHERE course_id = ? AND exam_id REGEXP ? AND due_date IS NOT NULL ORDER BY due_date ASC`,
        [courseId, examIdRegex]
    );
    const parsed = rows
        .map(r => {
            const m = r.exam_id.match(chapterRegex);
            return m ? { chapter: parseInt(m[1], 10), dueDate: r.due_date } : null;
        })
        .filter(Boolean)
        .sort((a, b) => a.chapter - b.chapter);

    const upcoming = parsed.find(r => getLocalDateStr(new Date(r.dueDate)) >= today);
    if (upcoming) return { chapter: upcoming.chapter, isFallback: false };
    if (parsed.length > 0) return { chapter: parsed[parsed.length - 1].chapter, isFallback: false }; // all past — stick with the last one
    return { chapter: 1, isFallback: true }; // no due dates set anywhere yet
}

function getCurrentCSChapter(connection) {
    return getCurrentChapter(connection, CS_COURSE_ID, '^cs_ch[0-9]+_', /^cs_ch(\d+)_/);
}

// Deterministic, not random -- every student in the same course must see
// the identical question for the whole pair-group window (see
// pairGroupKey above), so the pool is fetched in a stable order and
// indexed via a hash of (groupKey, table, chapter) instead of RAND().
async function getDeterministicQuestion(connection, table, chapter, groupKey) {
    const [rows] = await connection.execute(
        `SELECT question_text AS question, option_a, option_b, option_c, option_d, correct_answer AS answer, study_hint
         FROM ${table} WHERE chapter_number = ? ORDER BY question_id ASC`,
        [chapter]
    );
    if (rows.length === 0) return null;
    const idx = hashString(`${groupKey}|${table}|${chapter}`) % rows.length;
    const r = rows[idx];
    return { question: r.question, options: [r.option_a, r.option_b, r.option_c, r.option_d], answer: r.answer, hint: r.study_hint || null };
}

// type is one of CS_IN / WD1_IN / WD2_IN — the clock-in question is always a
// real test-bank question pulled from the chapter the student is currently
// working on, never a manually-typed or generic question.
// Both question banks store the correct answer in a fixed slot -- the CS
// bank has it in option_a on literally every row (confirmed: 420/420), and
// the WPR bank clusters it in options[1]/[2] almost exclusively. Neither
// was ever shuffled before reaching the student, so the position itself
// was a giveaway. Shuffled fresh on every request (not tied to the
// deterministic-by-day question, so two students can't just compare
// letters) -- comparisons are by the answer's text, not its index, so this
// changes nothing about how correctness is checked.
function shuffleOptions(options) {
    const arr = options.slice();
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

router.get('/timeclock/question', requireLogin, async (req, res) => {
    const { type } = req.query;
    const kind = String(type || '').replace(/_IN$/, ''); // CS, WD1, WD2, AS

    // WD1/WD2/AS clock-in asks a real multiple-choice Nevada Workplace
    // Readiness Skills question (right/wrong, gradable, one per calendar
    // day) instead of a chapter content quiz -- CS keeps its own chapter
    // test-bank quiz below, since WPR wasn't asked for there. Intervention
    // (INTV) has no chapter bank of its own and gets the same WPR question;
    // until 2026-10-23 it got "Unrecognized type", so no Intervention
    // clock-in had ever saved.
    if (kind === 'WD1' || kind === 'WD2' || kind === 'AS' || kind === 'INTV') {
        const picked = pickWprMcQuestion(getLocalDateStr());
        return res.json({
            question_text: picked.q,
            options: shuffleOptions(picked.options),
            correct_answer: picked.answer,
            explanation: picked.hint || null,
            chapterLabel: 'Workplace Readiness Check-In'
        });
    }

    try {
        const outcome = await withConnection(async (connection) => {
            const dayTypes = await getDayTypes(connection);
            const groupKey = pairGroupKey(dayTypes, getLocalDateStr());

            let chapter, isFallback, title, q;
            if (kind === 'CS') {
                ({ chapter, isFallback } = await getCurrentCSChapter(connection));
                title = CS_CHAPTER_TITLES[chapter] || `Chapter ${chapter}`;
                q = await getDeterministicQuestion(connection, 'questions', chapter, groupKey);
            } else {
                return { status: 400, body: { error: 'Unrecognized type' } };
            }

            if (!q) {
                return {
                    status: 200,
                    body: {
                        question_text: `No test-bank questions found yet for Chapter ${chapter}: ${title}.`,
                        options: [], correct_answer: null, chapterLabel: `Chapter ${chapter}: ${title}`, unavailable: true
                    }
                };
            }

            return {
                status: 200,
                body: {
                    question_text: q.question,
                    options: shuffleOptions(q.options),
                    correct_answer: q.answer,
                    explanation: q.hint || null,
                    chapterLabel: `Chapter ${chapter}: ${title}${isFallback ? ' (no due dates set yet — defaulting to Ch. 1)' : ''}`
                }
            };
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch clock-in question' });
    }
});

// The six groups a clock-out question can be scoped to. WD2 vs WD_AS share
// the same physical period (B2) but are different courses -- distinguished
// by the student's own course_id, not section_id. CS is split into two
// pacing clusters that don't share a period, except on Mondays when both
// clusters intentionally collapse into one shared question.
const QUESTION_GROUPS = [
    { key: 'WD1', label: 'Web Design I (A1)' },
    { key: 'WD2', label: 'Web Design II (B2)' },
    { key: 'WD_AS', label: 'Web Design AS (B2, AS track)' },
    { key: 'CS_A', label: 'Comp Sci — A3 & A5' },
    { key: 'CS_B', label: 'Comp Sci — B4, B6 & B8' },
    { key: 'CS_MON', label: 'Comp Sci — Mondays (all periods share one)' }
];
const WD_AS_COURSE_ID = '05254EF-201';

async function ensureDailyQuestionsGroupTable(connection) {
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS teacher_daily_questions_v2 (
            date DATE NOT NULL,
            group_key VARCHAR(20) NOT NULL,
            question_text TEXT,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (date, group_key)
        )
    `);
}

// Mirrors intervention_journal's shape exactly (server/routes/intervention.js)
// -- one entry per student per session (clock-in and clock-out each get
// their own row) per calendar day, storing both the prompt asked and what
// they wrote, so a WD1/WD2/AS student can look back through both their
// morning Workplace Readiness question and their end-of-class reflection
// over time. Kept separate from the rich-text notebook (student/notes.html)
// on purpose -- this is the daily question-and-answer record, not their
// class notes.
async function ensureWdJournalTable(connection) {
    await connection.execute(`
        CREATE TABLE IF NOT EXISTS wd_journal (
            id         INT AUTO_INCREMENT PRIMARY KEY,
            student_id VARCHAR(50) NOT NULL,
            entry_date DATE NOT NULL,
            session    VARCHAR(10) NOT NULL DEFAULT 'out',
            prompt     TEXT,
            content    TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_wd_journal (student_id, entry_date, session)
        )
    `);
    // Migration for tables created before clock-in started journaling too --
    // back then there was only ever one row per day (from clock-out), so the
    // old unique key has to be widened to (student_id, entry_date, session)
    // before clock-in's row for the same day can coexist with it.
    const [sessionCols] = await connection.execute(`SHOW COLUMNS FROM wd_journal LIKE 'session'`);
    if (sessionCols.length === 0) {
        await connection.execute(`ALTER TABLE wd_journal ADD COLUMN session VARCHAR(10) NOT NULL DEFAULT 'out' AFTER entry_date`);
        await connection.execute(`ALTER TABLE wd_journal DROP INDEX uq_wd_journal`);
        await connection.execute(`ALTER TABLE wd_journal ADD UNIQUE KEY uq_wd_journal (student_id, entry_date, session)`);
    }
}

async function resolveQuestionGroupKey(connection, studentId) {
    const [[student]] = await connection.execute(
        'SELECT section_id, course_id FROM students WHERE student_id = ?', [studentId]
    );
    if (!student) return null;
    const sectionId = student.section_id;
    if (sectionId === 'A1') return 'WD1';
    if (sectionId === 'B2') return student.course_id === WD_AS_COURSE_ID ? 'WD_AS' : 'WD2';
    if (['A3', 'A5', 'B4', 'B6', 'B8'].includes(sectionId)) {
        if (new Date().getDay() === 1) return 'CS_MON'; // Monday: both CS clusters share one question
        return (sectionId === 'A3' || sectionId === 'A5') ? 'CS_A' : 'CS_B';
    }
    return null;
}

// Clock-out prompt: a teacher's manually-set exit ticket for today takes
// priority (admin/payroll.html's "Set Clock Out Prompts" modal), scoped to
// the student's specific group so everyone in the same group sees the
// identical question. WD1/WD2/AS fall back to a real Nevada Workplace
// Readiness Skills reflection question (free response, one per calendar
// day) instead of a generic filler -- this is the journal-worthy half of
// the WPR pair: clock-in asks a graded multiple-choice WPR question (see
// /timeclock/question), clock-out asks an open-ended one and that answer
// is what actually gets saved into the WD daily journal. CS keeps the
// original chapter-based fallback since WPR wasn't asked for there.
router.get('/timeclock/reflection-prompt', requireLogin, async (req, res) => {
    const { type, student_id } = req.query; // CS, WD1, WD2, AS
    const kind = String(type || '');
    const today = getLocalDateStr();
    try {
        const result = await withConnection(async (connection) => {
            await ensureDailyQuestionsGroupTable(connection);

            const groupKey = student_id ? await resolveQuestionGroupKey(connection, student_id) : null;
            if (groupKey) {
                const [rows] = await connection.execute(
                    'SELECT question_text FROM teacher_daily_questions_v2 WHERE date = ? AND group_key = ?',
                    [today, groupKey]
                );
                const custom = rows[0]?.question_text;
                if (custom && custom.trim()) {
                    return { prompt_text: custom.trim(), isCustom: true, groupKey };
                }
            }

            if (kind === 'WD1' || kind === 'WD2' || kind === 'AS' || kind === 'INTV') {
                const picked = pickWprQuestion(today);
                return {
                    prompt_text: `[WPR ${picked.std}] ${picked.q}`,
                    isCustom: false,
                    wprStandard: picked.std
                };
            }

            let chapter, title;
            if (kind === 'CS') {
                ({ chapter } = await getCurrentCSChapter(connection));
                title = CS_CHAPTER_TITLES[chapter] || `Chapter ${chapter}`;
            } else {
                return { error: 'Unrecognized type' };
            }

            return {
                prompt_text: `In 2-3 sentences, reflect on what you learned today in Chapter ${chapter}: ${title}. What's one thing that made sense, and one thing you're still working through?`,
                isCustom: false
            };
        });
        if (result.error) return res.status(400).json({ error: result.error });
        res.json(result);
    } catch (err) {
        console.error(err);
        res.json({
            prompt_text: 'In 2-3 sentences, reflect on what you learned today.',
            isCustom: false
        });
    }
});

// Re-derives whatever clock-in question would actually have been served
// for this course today, independently of the client, and checks the
// submitted answer against it -- pickWprMcQuestion/getDeterministicQuestion
// are deterministic by date/chapter/groupKey, so this needs no client-side
// state to recompute. Used instead of trusting the client's own is_correct
// flag, which a student could otherwise just always send as true for a
// free point on every clock-in regardless of the real answer picked.
// The day had no question to answer (the CS bank had none for the current chapter), so the
// "right answer" point is given rather than lost (teacher 2026-10-26: on Oct 19 every CS student
// saw "no question bank available" and lost that point).
const NO_QUESTION = 'no-question';
async function verifyClockinAnswer(connection, courseKey, submittedAnswer) {
    try {
        if (courseKey === 'WD1' || courseKey === 'WD2' || courseKey === 'AS' || courseKey === 'INTV') {
            if (!submittedAnswer) return null;
            const picked = pickWprMcQuestion(getLocalDateStr());
            return String(submittedAnswer).trim().toLowerCase() === String(picked.answer).trim().toLowerCase() ? 1 : 0;
        }
        if (courseKey === 'CS') {
            const dayTypes = await getDayTypes(connection);
            const groupKey = pairGroupKey(dayTypes, getLocalDateStr());
            const { chapter } = await getCurrentCSChapter(connection);
            const q = await getDeterministicQuestion(connection, 'questions', chapter, groupKey);
            if (!q) return NO_QUESTION;
            if (!submittedAnswer) return null;
            return String(submittedAnswer).trim().toLowerCase() === String(q.answer).trim().toLowerCase() ? 1 : 0;
        }
    } catch (e) {
        console.error('[timeclock] Failed to verify clock-in answer:', e);
    }
    return null;
}

// The question each answer was given for, saved next to the answer so the
// teacher's Timeclock Answers page can show both (until 2026-10-21 only the
// answer was stored; WD's daily journal kept the prompt, CS kept nothing).
let timesheetQuestionColsReady = false;
async function ensureTimesheetQuestionCols(connection) {
    if (timesheetQuestionColsReady) return;
    await connection.execute('ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS in_question TEXT NULL');
    await connection.execute('ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS out_question TEXT NULL');
    timesheetQuestionColsReady = true;
}

router.post('/timeclock/save', requireSelfOrStaff(), async (req, res) => {
    const { student_id, section_id, mode, answer, prompt } = req.body;
    if (!student_id || !mode) return res.status(400).json({ error: 'student_id and mode are required' });
    const today = getLocalDateStr();
    const period = section_id || '';
    try {
        if (mode === 'in' && !isStaffSession(req)) {
            const closed = await withConnection(connection => clockinClosed(connection, period));
            if (closed) return res.status(403).json({ error: closed });
        }
        await withConnection(async (connection) => {
            const question = prompt ? String(prompt).slice(0, 2000) : null;
            try { await ensureTimesheetQuestionCols(connection); } catch (e) { console.error('[timeclock] question columns:', e.message); }
            // 40-hour week: clocking back in after the halfway clock-out of an 85-minute class starts the
            // second workday -- its own timesheet row, no question, no second clock-in grade (teacher 12/4).
            let secondHalf = false;
            if (mode === 'in' && today >= workWeek.WORK_WEEK_START) {
                const plan = await workWeek.dayPlan(connection, period, today);
                if (plan && plan.days === 2) {
                    const [rowsToday] = await connection.execute(
                        'SELECT id, clock_out FROM timesheets WHERE student_id = ? AND date = ? AND section_id = ? ORDER BY id', [student_id, today, period]);
                    secondHalf = rowsToday.length === 1 && rowsToday[0].clock_out !== null;
                }
            }
            if (secondHalf) {
                await connection.execute(
                    'INSERT INTO clockins (student_id, section_id, type, answer, is_correct, timestamp) VALUES (?, ?, ?, ?, NULL, NOW())',
                    [student_id, period, 'in', 'Second half']);
                await connection.execute(
                    "INSERT INTO timesheets (student_id, date, section_id, clock_in, in_answer, in_question) VALUES (?, ?, ?, CURTIME(), 'Second half', 'Clocked back in after the halfway break (40-hour week)')",
                    [student_id, today, period]);
            } else if (mode === 'in') {
                const courseKey = periodToCourseKeyServer(period);
                const verdict = await verifyClockinAnswer(connection, courseKey, answer);
                const isCorrectVal = verdict === NO_QUESTION ? null : verdict;
                await connection.execute(
                    'INSERT INTO clockins (student_id, section_id, type, answer, is_correct, timestamp) VALUES (?, ?, ?, ?, ?, NOW())',
                    [student_id, period, 'in', answer || '', isCorrectVal]
                );
                // timesheets has no unique constraint to make "ON DUPLICATE KEY
                // UPDATE" actually trigger (it never has -- every prior clock-in
                // silently INSERTed a brand-new row instead of updating, which is
                // why some students have dozens of rows for a single day).
                // Explicit check-then-write instead, scoped by period so a
                // dual-enrolled student's two classes each get their own row for
                // the same day rather than colliding or overwriting each other.
                const [existing] = await connection.execute(
                    'SELECT id FROM timesheets WHERE student_id = ? AND date = ? AND section_id = ? LIMIT 1',
                    [student_id, today, period]
                );
                if (existing.length > 0) {
                    await connection.execute(
                        'UPDATE timesheets SET clock_in = CURTIME(), in_answer = ?, in_question = ? WHERE id = ?',
                        [answer || '', question, existing[0].id]
                    );
                } else {
                    await connection.execute(
                        'INSERT INTO timesheets (student_id, date, section_id, clock_in, in_answer, in_question) VALUES (?, ?, ?, CURTIME(), ?, ?)',
                        [student_id, today, period, answer || '', question]
                    );
                }

                // Grade the clock-in: 1 pt for doing it, 1 pt for being on time
                // (within 5 min of the bell), 1 pt for a correct answer -- every
                // course's clock-in is a real multiple-choice question (WD1/WD2/AS
                // pull from the Workplace Readiness MC bank, CS from its chapter
                // test bank), so "correct" is meaningful everywhere now. Written
                // straight into the real gradebook (exams/responses) so it shows
                // up in the normal admin/student views like any other assignment
                // -- one shared entry per course per day, matching how exams and
                // pretests already work. Best-effort: a failure here shouldn't
                // block the clock-in itself from succeeding.
                try {
                    const courseId = TC_COURSE_ID_MAP[courseKey];
                    if (courseId) {
                        const dayTypes = await getDayTypes(connection);
                        const startTime = await getBellStartTime(connection, dayTypes, today, period);
                        const onTime = isOnTime(startTime);
                        let points = 1; // attempted
                        if (onTime) points += 1;
                        if (isCorrectVal === 1 || verdict === NO_QUESTION) points += 1;

                        const examId = `TC-${courseKey}-${today}`;
                        // due_date = the check-in's own day -- a missed day never
                        // had this set before, which meant the normal past-due
                        // "counts as 0 once overdue" gradebook rule could never
                        // fire and a skipped clock-in just stayed invisible
                        // forever instead of showing as missing. Each day is its
                        // own exam_id, so a later real clock-in always creates
                        // its own new row (see `today` above) and can never
                        // retroactively fill in an earlier missed day's row.
                        await connection.execute(
                            `INSERT INTO exams (exam_id, title, total_points, course_id, due_date) VALUES (?, ?, ?, ?, ?)
                             ON DUPLICATE KEY UPDATE title = VALUES(title), total_points = VALUES(total_points), course_id = VALUES(course_id), due_date = COALESCE(due_date, VALUES(due_date))`,
                            [examId, `Timeclock Check-In — ${today}`, 3, courseId, today]
                        );
                        const [icCols] = await connection.execute(`SHOW COLUMNS FROM responses LIKE 'entered_in_ic'`);
                        if (icCols.length === 0) {
                            await connection.execute(`ALTER TABLE responses ADD COLUMN entered_in_ic TINYINT(1) DEFAULT 0`);
                        }
                        // on_time is stored separately from the rolled-up point
                        // total -- a raw score of 2/3 is ambiguous (on-time-but-
                        // wrong and late-but-correct both land on 2), which is
                        // exactly why the gradebook couldn't tell those apart.
                        // NULL for every non-timeclock row.
                        const [onTimeCols] = await connection.execute(`SHOW COLUMNS FROM responses LIKE 'on_time'`);
                        if (onTimeCols.length === 0) {
                            await connection.execute(`ALTER TABLE responses ADD COLUMN on_time TINYINT(1) DEFAULT NULL`);
                        }
                        await connection.execute(
                            `INSERT INTO responses (student_id, exam_id, score, total_points, timestamp, entered_in_ic, on_time) VALUES (?, ?, ?, ?, NOW(), 0, ?)
                             ON DUPLICATE KEY UPDATE score = VALUES(score), total_points = VALUES(total_points), timestamp = NOW(), entered_in_ic = 0, on_time = VALUES(on_time)`,
                            [student_id, examId, points, 3, onTime === null ? null : (onTime ? 1 : 0)]
                        );
                    }
                } catch (gradeErr) { console.error('[timeclock] Failed to grade clock-in:', gradeErr); }

                // WD1/WD2/AS daily journal -- clock-in's graded MC question is
                // still worth keeping a record of alongside clock-out's
                // reflection, one row per session per day (see
                // ensureWdJournalTable), browsable later (My Daily Journal) the
                // same way Intervention's journal already works. Best-effort:
                // never block the clock-in itself if this fails.
                try {
                    const courseKey = periodToCourseKeyServer(period);
                    if (courseKey === 'WD1' || courseKey === 'WD2' || courseKey === 'AS') {
                        await ensureWdJournalTable(connection);
                        await connection.execute(
                            `INSERT INTO wd_journal (student_id, entry_date, session, prompt, content)
                             VALUES (?, ?, 'in', ?, ?)
                             ON DUPLICATE KEY UPDATE content = VALUES(content), prompt = COALESCE(VALUES(prompt), prompt), updated_at = NOW()`,
                            [student_id, today, prompt || null, answer || '']
                        );
                    }
                } catch (journalErr) { console.error('[timeclock] Failed to save WD journal entry (clock-in):', journalErr); }
            } else if (mode === 'out') {
                await connection.execute(
                    'INSERT INTO clockins (student_id, section_id, type, answer, timestamp) VALUES (?, ?, ?, ?, NOW())',
                    [student_id, period, 'out', answer || '']
                );
                // Scoped by section_id and limited to one row so clocking out of
                // one period can never stamp the same clock-out time onto a
                // different period's still-open record for the same day.
                await connection.execute(
                    `UPDATE timesheets SET clock_out = CURTIME(), out_answer = ?, out_question = ?
                     WHERE student_id = ? AND date = ? AND section_id = ? AND clock_out IS NULL
                     ORDER BY id DESC LIMIT 1`,
                    [answer || '', question, student_id, today, period]
                );

                // WD1/WD2/AS daily journal -- clock-out's open-ended reflection
                // gets its own row, alongside clock-in's (see above). Best-effort:
                // never block the clock-out itself if this fails.
                try {
                    const courseKey = periodToCourseKeyServer(period);
                    const halfway = String(answer || '').trim() === 'Halfway';   // the 40-hour week's halfway clock-out: no reflection
                    if (!halfway && (courseKey === 'WD1' || courseKey === 'WD2' || courseKey === 'AS')) {
                        await ensureWdJournalTable(connection);
                        await connection.execute(
                            `INSERT INTO wd_journal (student_id, entry_date, session, prompt, content)
                             VALUES (?, ?, 'out', ?, ?)
                             ON DUPLICATE KEY UPDATE content = VALUES(content), prompt = COALESCE(VALUES(prompt), prompt), updated_at = NOW()`,
                            [student_id, today, prompt || null, answer || '']
                        );
                    }
                } catch (journalErr) { console.error('[timeclock] Failed to save WD journal entry (clock-out):', journalErr); }
            }
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Timeclock save failed.' }); }
});

// Student's own journal -- both the clock-in Workplace Readiness question
// and the clock-out reflection they've written, newest first (and clock-in
// shown before clock-out within the same day), so they can look back on it
// (see ensureWdJournalTable above).
router.get('/student/wd-journal', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    try {
        const entries = await withConnection(async (connection) => {
            await ensureWdJournalTable(connection);
            const [rows] = await connection.execute(
                `SELECT entry_date, session, prompt, content, updated_at FROM wd_journal
                 WHERE student_id = ? ORDER BY entry_date DESC, session = 'out' ASC`,
                [student_id]
            );
            return rows.map(r => r.session === 'in' && isCfaQuestion(r.prompt) ? { ...r, prompt: CFA_HIDDEN, content: '' } : r);
        });
        res.json({ entries });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch journal' }); }
});

// A student's own clock-ins and clock-outs: the clock-in question, their
// answer, the right answer, the points the gradebook gave, and the clock-out
// question with their reflection (teacher 2026-10-23: CS students couldn't
// see any of it, so "all my clock-ins were on time and correct" couldn't be
// checked). The question text was only saved from 2026-10-21 on
// (ensureTimesheetQuestionCols); for older days it's found by matching the
// saved answer to the one bank question that offered it. Today's right
// answer stays hidden until tomorrow: everyone in a class gets the same
// question that day, so it could be passed to someone who hasn't clocked in.
const normText = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
router.get('/student/clockin-history', requireSelfOrStaff(), async (req, res) => {
    const { student_id } = req.query;
    if (!student_id) return res.status(400).json({ error: 'student_id is required' });
    try {
        const days = await withConnection(async (connection) => {
            await ensureTimesheetQuestionCols(connection);
            await ensureWdJournalTable(connection);
            const [sheets] = await connection.execute(
                `SELECT t.id, DATE_FORMAT(t.date, '%Y-%m-%d') AS date, t.section_id, DATE_FORMAT(t.clock_in, '%H:%i') AS clock_in,
                        COALESCE(t.in_question, ji.prompt) AS question, t.in_answer AS answer,
                        DATE_FORMAT(t.clock_out, '%H:%i') AS clock_out, COALESCE(t.out_question, jo.prompt) AS out_question, t.out_answer
                 FROM timesheets t
                 LEFT JOIN wd_journal ji ON ji.student_id = t.student_id AND ji.entry_date = t.date AND ji.session = 'in'
                 LEFT JOIN wd_journal jo ON jo.student_id = t.student_id AND jo.entry_date = t.date AND jo.session = 'out'
                 WHERE t.student_id = ? AND t.clock_in IS NOT NULL
                   AND COALESCE(t.in_answer, '') <> 'Second half'   -- the 40-hour week's halfway clock-back-in: no question
                 ORDER BY t.date DESC, t.id DESC LIMIT 250`,
                [student_id]
            );
            const [tcRows] = await connection.execute(
                `SELECT exam_id, score, on_time FROM responses WHERE student_id = ? AND exam_id LIKE 'TC-%'`, [student_id]);
            const tc = new Map(tcRows.map(r => [r.exam_id, r]));
            const [bank] = await connection.execute(
                'SELECT question_text, option_a, option_b, option_c, option_d, correct_answer, study_hint FROM questions');
            const csBank = bank.map(r => ({ q: r.question_text, options: [r.option_a, r.option_b, r.option_c, r.option_d], answer: r.correct_answer, hint: r.study_hint }));
            const findIn = (list, question, answer) => {
                if (question) {
                    const hit = list.find(b => normText(b.q) === normText(question));
                    if (hit) return hit;
                }
                if (!answer) return null;
                const hits = list.filter(b => (b.options || []).some(o => normText(o) === normText(answer)));
                return hits.length === 1 ? hits[0] : null;
            };

            const today = getLocalDateStr();
            const seen = new Set();
            const out = [];
            for (const s of sheets) {
                const courseKey = periodToCourseKeyServer(s.section_id);
                if (!courseKey || seen.has(`${s.date}|${s.section_id}`)) continue;
                seen.add(`${s.date}|${s.section_id}`);
                // Old rows saved the chapter label after the answer ("Binary | Chapter 5: ...").
                const answer = String(s.answer || '').replace(/\s\|\s(Chapter|Workplace).*$/s, '').trim();
                const match = courseKey === 'CS' ? findIn(csBank, s.question, answer)
                    : findIn(WPR_MC_QUESTIONS, s.question, answer);
                const g = tc.get(`TC-${courseKey}-${s.date}`);
                const isToday = s.date === today;
                const hidden = courseKey !== 'CS' && isCfaQuestion(match ? match.q : s.question);
                const show = match && !isToday && !hidden;
                out.push({
                    date: s.date,
                    clock_in: s.clock_in,
                    course: courseKey,
                    question: hidden ? CFA_HIDDEN : match ? match.q : (s.question || null),
                    your_answer: hidden ? null : answer || null,
                    right_answer: show ? match.answer : null,
                    right_answer_tomorrow: !!(match && isToday && !hidden),
                    is_right: show ? normText(answer) === normText(match.answer) : null,
                    explanation: show ? (match.hint || null) : null,
                    on_time: g && g.on_time !== null && g.on_time !== undefined ? Number(g.on_time) === 1 : null,
                    points: g ? g.score : null,
                    max_points: 3,
                    clock_out: s.clock_out || null,
                    out_question: s.out_question || null,
                    out_answer: s.out_answer || null
                });
            }
            return out;
        });
        res.json({ days });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load clock-in history' }); }
});

// Teacher view of one student's journal (admin/tools/daily-activity.html or
// similar can link into this by student_id).
router.get('/admin/wd-journal/:student_id', async (req, res) => {
    const { student_id } = req.params;
    try {
        const entries = await withConnection(async (connection) => {
            await ensureWdJournalTable(connection);
            const [rows] = await connection.execute(
                `SELECT entry_date, session, prompt, content, updated_at FROM wd_journal
                 WHERE student_id = ? ORDER BY entry_date DESC, session = 'out' ASC`,
                [student_id]
            );
            return rows;
        });
        res.json({ entries });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch journal' }); }
});

// One of api.js's three GET-only /admin/* exemptions (called by every
// logged-in student session, not just teachers) -- had no auth of its own
// at all before this, so a fully anonymous request could read it too.
router.get('/admin/daily-questions', requireLogin, async (req, res) => {
    const { date } = req.query;
    if (!date) return res.status(400).json({ error: 'date is required' });
    try {
        const questions = await withConnection(async (connection) => {
            await ensureDailyQuestionsGroupTable(connection);
            const [rows] = await connection.execute(
                'SELECT group_key, question_text FROM teacher_daily_questions_v2 WHERE date = ?',
                [date]
            );
            const questions = {};
            rows.forEach(r => { questions[r.group_key] = r.question_text || ''; });
            return questions;
        });
        res.json({ groups: QUESTION_GROUPS, questions });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to fetch daily questions' }); }
});

router.post('/admin/daily-questions', async (req, res) => {
    const { date, questions } = req.body; // { WD1: "...", WD2: "...", WD_AS: "...", CS_A: "...", CS_B: "...", CS_MON: "..." }
    if (!date) return res.status(400).json({ error: 'date is required' });
    try {
        await withConnection(async (connection) => {
            await ensureDailyQuestionsGroupTable(connection);
            for (const g of QUESTION_GROUPS) {
                await connection.execute(
                    `INSERT INTO teacher_daily_questions_v2 (date, group_key, question_text) VALUES (?, ?, ?)
                     ON DUPLICATE KEY UPDATE question_text = VALUES(question_text)`,
                    [date, g.key, (questions && questions[g.key]) || '']
                );
            }
        });
        res.json({ success: true });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to save daily questions' }); }
});

// GET /admin/timeclock-answers?date=YYYY-MM-DD[&section=A1]
// Every student's clock-in/clock-out question and answer for one day, so
// the teacher can review what was actually written -- until now this data
// existed only in the timesheets table with no admin page to read it back.
router.get('/admin/timeclock-answers', async (req, res) => {
    const date = req.query.date || getLocalDateStr();
    const section = (req.query.section || '').trim();
    try {
        const rows = await withConnection(async (connection) => {
            const currentYear = getCurrentSchoolYear();
            const params = [date, currentYear];
            let sectionClause = '';
            if (section) { sectionClause = 'AND t.section_id = ?'; params.push(section); }
            await ensureTimesheetQuestionCols(connection);
            await ensureWdJournalTable(connection);
            const [rows] = await connection.execute(
                `SELECT t.id, t.student_id, t.section_id, t.clock_in, t.clock_out, t.in_answer, t.out_answer,
                        COALESCE(t.in_question, ji.prompt) AS in_question,
                        COALESCE(t.out_question, jo.prompt) AS out_question,
                        s.first_name, s.last_name
                 FROM timesheets t
                 JOIN students s ON s.student_id = t.student_id
                 LEFT JOIN wd_journal ji ON ji.student_id = t.student_id AND ji.entry_date = t.date AND ji.session = 'in'
                 LEFT JOIN wd_journal jo ON jo.student_id = t.student_id AND jo.entry_date = t.date AND jo.session = 'out'
                 WHERE t.date = ? AND (s.archived IS NULL OR s.archived = 0) AND s.school_year = ? ${sectionClause}
                 ORDER BY t.section_id, s.last_name, s.first_name`,
                params
            );
            return rows;
        });
        res.json({ date, rows });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to load timeclock answers' }); }
});

router.post('/admin/inject-timesheets', async (req, res) => {
    const { student_id, timesheets } = req.body;
    if (!student_id || !Array.isArray(timesheets)) {
        return res.status(400).json({ error: 'student_id and timesheets array are required' });
    }
    try {
        const count = await withConnection(async (connection) => {
            let count = 0;
            for (const ts of timesheets) {
                await connection.execute(
                    'DELETE FROM timesheets WHERE student_id = ? AND date = ?',
                    [student_id, ts.date]
                );
                await connection.execute(
                    `INSERT INTO timesheets (student_id, date, clock_in, clock_out, in_answer, out_answer)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [student_id, ts.date, ts.clock_in, ts.clock_out, ts.in_answer || 'Simulated Answer', ts.out_answer || 'Simulated Reflection']
                );
                count++;
            }
            return count;
        });
        res.json({ success: true, count });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to inject timesheets' }); }
});

// Lets the 2-Hour Delay button (server/routes/calendar.js) apply right away
// instead of waiting out the 60-second day-type cache.
router.clearDayTypesCache = () => { dayTypesCache = null; };

module.exports = router;
module.exports.periodToCourseKeyServer = periodToCourseKeyServer;
// Payroll's on-time bonus judges each shift against the same bell times
// (server/routes/paystubs.js computePayrollForPeriod).
module.exports.getDayTypes = getDayTypes;
module.exports.getBellStartTime = getBellStartTime;
module.exports.getBellEndTime = getBellEndTime;
module.exports.getBellScheduleKeyForDate = getBellScheduleKeyForDate;
