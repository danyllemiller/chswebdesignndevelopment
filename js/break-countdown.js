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

// { label, days, hours, minutes } for the next break, or null once summer has started.
window.chsNextBreak = function (now = Date.now()) {
    const target = window.CHS_BREAKS.find(t => new Date(t.date).getTime() > now);
    if (!target) return null;
    const ms = new Date(target.date).getTime() - now;
    return {
        label: target.label,
        days: Math.floor(ms / 86400000),
        hours: Math.floor((ms % 86400000) / 3600000),
        minutes: Math.floor((ms % 3600000) / 60000)
    };
};
