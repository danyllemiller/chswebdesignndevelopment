// js/break-countdown.js
// The ONE list of break countdown dates, shared by the site navbar (js/loader.js, #summer-countdown)
// and the Daily Agenda slides (admin/daily-agenda.html, #breakCountdown). Change a date here and both
// update. Each target is end-of-school-day on the last attendance day before that break (bell times
// from the live schedule: 14:07 on a regular day, 12:50 on the Jun 3 minimum day). Once a target
// passes, the countdown moves on to the next one.
window.CHS_BREAKS = [
    { label: 'Thanksgiving Break', date: '2026-11-20T14:07:00' },
    { label: 'Winter Break',       date: '2026-12-17T14:07:00' },
    { label: 'Spring Break',       date: '2027-03-26T14:07:00' },
    { label: 'Summer Break',       date: '2027-06-03T12:50:00' }
];

// Weekdays with no school for students, 12/7/2026 through 6/3/2027 (teacher 12/7: students want a
// school-day countdown too). Taken from the school calendar the agenda follows: breaks, holidays,
// staff PD days (1/4, 2/11, 4/5), Teacher Work Day 12/18, non-school days 2/12 and 5/28.
// Add a date here if a day is called off (a snow day, say) and the school-day count drops by one.
window.CHS_NO_SCHOOL = [
    '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25',
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-04',
    '2027-01-18', '2027-02-11', '2027-02-12', '2027-02-15', '2027-02-23',
    '2027-03-29', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02', '2027-04-05',
    '2027-05-28', '2027-05-31'
];

// School days left before the break: every weekday from today through the target's day that isn't in
// CHS_NO_SCHOOL. Today counts until its last bell (the target's own time on the break's last day).
// (Helpers live inside the function: the agenda page can load this file twice, and a repeated top-level
// const would throw.)
window.chsSchoolDaysLeft = function (targetDate, now = Date.now()) {
    const CHS_DAY_ENDS = '14:07'; // a regular day's last bell: today stops counting as a school day after it
    const chsDateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const target = new Date(targetDate);
    const lastKey = chsDateKey(target);
    const off = new Set(window.CHS_NO_SCHOOL);
    const day = new Date(now);
    const todayKey = chsDateKey(day);
    const [h, m] = (todayKey === lastKey ? `${target.getHours()}:${target.getMinutes()}` : CHS_DAY_ENDS).split(':').map(Number);
    const todayEnds = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
    let n = 0;
    for (let d = new Date(day.getFullYear(), day.getMonth(), day.getDate()); chsDateKey(d) <= lastKey; d.setDate(d.getDate() + 1)) {
        const key = chsDateKey(d);
        if (d.getDay() === 0 || d.getDay() === 6 || off.has(key)) continue;
        if (key === todayKey && now >= todayEnds) continue;
        n++;
    }
    return n;
};

// { label, days, hours, minutes, schoolDays } for the next break, or null once summer has started.
window.chsNextBreak = function (now = Date.now()) {
    const target = window.CHS_BREAKS.find(t => new Date(t.date).getTime() > now);
    if (!target) return null;
    const ms = new Date(target.date).getTime() - now;
    const days = Math.floor(ms / 86400000);
    return {
        label: target.label,
        days,
        hours: Math.floor((ms % 86400000) / 3600000),
        minutes: Math.floor((ms % 3600000) / 60000),
        // Never more school days than calendar days (teacher 12/14: "3d 0h 54m" next to "4 school
        // days" isn't possible). Counting today's last few hours as a whole school day did that.
        schoolDays: Math.min(window.chsSchoolDaysLeft(target.date, now), days)
    };
};

// "9 school days" / "1 school day"
window.chsSchoolDaysText = function (n) {
    return `${n} school day${n === 1 ? '' : 's'}`;
};
