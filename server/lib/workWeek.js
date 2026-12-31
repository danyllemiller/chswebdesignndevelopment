// server/lib/workWeek.js
// The 40-hour work week (teacher 2026-12-04; starts 2027-01-05, the first day back, teacher 12/31).
// Each class meeting counts as real 8-hour workdays, so a week of Web Design pays about 40 hours:
//   - a 46-minute class (C day) is one workday,
//   - an 85-minute block (A/B days, A_MIN for A1) is two: students clock out at the halfway point and
//     back in, and each half is one workday.
// A delay day keeps the same number of workdays in fewer real minutes. Within a workday, pay is
// prorated by the minutes clocked inside class time. The graded clock-in question (and its 3 points)
// stays once per class: the halfway clock-back-in has no question (server/routes/timeclock.js).
// Shifts before WORK_WEEK_START keep the old rules: real minutes, a bonus for an on-time clock-in and
// an on-time clock-out.
const WORK_WEEK_START = '2027-01-05';
// Real money from the first 40-hour paycheck (pay periods from 1/1/2027): the Budget Game's real prices
// (server/routes/budgetGame.js) and a $10 on-time bonus a punch (was $5; teacher OK 12/31/2026).
const NEW_PAY_FROM = '2027-01-01';
const onTimeBonusFor = periodStart => (String(periodStart || '').slice(0, 10) >= NEW_PAY_FROM ? 10 : 5);
const WORKDAY_MINUTES = 480;
const ON_TIME_WINDOW = 5;        // minutes after the bell (in) or before it (out) that still count as on time
const SECOND_HALF_OPENS = 10;    // a clock-in this many minutes before the halfway point, or later, is the second half

const toMin = v => {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) return v.getHours() * 60 + v.getMinutes() + v.getSeconds() / 60;   // DATETIME columns
    const s = String(v);
    const t = s.includes(' ') ? s.split(' ')[1] : s;   // DATETIME values from the auto clock-out
    const [h, m, sec] = t.split(':').map(Number);
    return Number.isFinite(h) ? h * 60 + (m || 0) + (sec || 0) / 60 : null;
};
const ymd = d => d instanceof Date
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : String(d || '').split('T')[0].slice(0, 10);
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const periodOf = section => String(section || '').replace(/^(AS|DEMO)-/i, '').trim().toUpperCase();

// One class meeting's plan from its bell times: { start, end, len, days, halfway } (minutes after
// midnight), or null when there's no class (no school, no bell row).
function planFor(scheduleKey, startTime, endTime) {
    const start = toMin(startTime), end = toMin(endTime);
    if (!scheduleKey || start === null || end === null || end <= start) return null;
    const days = /^C(_|$)/.test(scheduleKey) ? 1 : 2;   // C and C_DELAY: one workday
    const len = end - start;
    return { scheduleKey, start, end, len, days, halfway: days === 2 ? start + Math.floor(len / 2) : null };
}

// The plan for one period on one date, from the school calendar and the bell schedule.
// Web Design only (A1, B2 and their AS-/DEMO- sections): CS and Intervention clock in and out as before.
const WORK_WEEK_PERIODS = new Set(['A1', 'B2']);
const inWorkWeek = period => WORK_WEEK_PERIODS.has(periodOf(period));

async function dayPlan(connection, period, dateStr, dayTypes = null) {
    if (!inWorkWeek(period)) return null;
    const tc = require('../routes/timeclock');
    const types = dayTypes || await tc.getDayTypes(connection);
    const key = tc.getBellScheduleKeyForDate(types, dateStr);
    if (!key) return null;
    const p = periodOf(period);
    const [start, end] = [await tc.getBellStartTime(connection, types, dateStr, p), await tc.getBellEndTime(connection, types, dateStr, p)];
    return planFor(key, start, end);
}
// What the student pages show: times as HH:MM
const describe = plan => plan && { days: plan.days, start: hhmm(plan.start), end: hhmm(plan.end), halfway: plan.halfway === null ? null : hhmm(plan.halfway) };

// Pay and on-time bonuses for a set of timesheet rows. Loads each date+period's bell times once.
// Returns { paidMinutes(row), bonus(row), plan(row) }.
async function makeShiftRules(connection, rows) {
    const tc = require('../routes/timeclock');
    const dayTypes = await tc.getDayTypes(connection);
    const plans = new Map();
    const keyOf = t => `${ymd(t.date)}|${periodOf(t.section_id)}`;
    for (const t of rows) {
        const k = keyOf(t);
        if (!plans.has(k)) plans.set(k, await dayPlan(connection, t.section_id, ymd(t.date), dayTypes));
    }
    const planOf = t => plans.get(keyOf(t)) || null;
    const isNew = t => ymd(t.date) >= WORK_WEEK_START;

    // Minutes payroll pays for the row: real minutes before the 40-hour week; from then on, the minutes
    // clocked inside class time, scaled so the whole class is its workdays' 8 hours each.
    function paidMinutes(t) {
        const inMin = toMin(t.clock_in), outMin = toMin(t.clock_out);
        if (inMin === null || outMin === null) return 0;
        const plan = planOf(t);
        if (!isNew(t) || !plan) return Math.max(0, outMin - inMin);
        const clocked = Math.max(0, Math.min(outMin, plan.end) - Math.max(inMin, plan.start));
        return clocked * plan.days * WORKDAY_MINUTES / plan.len;
    }
    // On-time punches (each earns the on-time bonus). Old rule: clock in by 5 minutes after the bell,
    // clock out (yourself, not the auto clock-out) in the last 5 minutes. An 85-minute class from the
    // 40-hour week on has four: in at the bell, out at halfway, back in by 5 minutes after halfway, out
    // at the end.
    function bonus(t) {
        const inMin = toMin(t.clock_in), outMin = toMin(t.clock_out);
        const plan = planOf(t);
        const start = plan ? plan.start : null, end = plan ? plan.end : null;
        const outOk = edge => outMin !== null && !t.auto_clocked_out && (edge === null || Math.floor(outMin) >= edge - ON_TIME_WINDOW);
        const inOk = edge => inMin !== null && (edge === null || Math.floor(inMin) <= edge + ON_TIME_WINDOW);
        if (!isNew(t) || !plan || plan.days === 1) return (inOk(start) ? 1 : 0) + (outOk(end) ? 1 : 0);
        const secondHalf = inMin !== null && inMin >= plan.halfway - SECOND_HALF_OPENS;
        return secondHalf
            ? (inOk(plan.halfway) ? 1 : 0) + (outOk(end) ? 1 : 0)
            : (inOk(start) ? 1 : 0) + (outOk(plan.halfway) ? 1 : 0);
    }
    return { paidMinutes, bonus, plan: planOf };
}

module.exports = { NEW_PAY_FROM, onTimeBonusFor, inWorkWeek, WORK_WEEK_START, WORKDAY_MINUTES, SECOND_HALF_OPENS, planFor, dayPlan, describe, makeShiftRules, toMin, hhmm };
