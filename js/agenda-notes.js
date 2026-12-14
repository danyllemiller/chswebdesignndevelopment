// Dated notes shown on the daily agenda (admin/daily-agenda.html, a pill under
// the date) and the student agenda (student/agenda.html, a strip above the
// lesson). Add a line to post one: from/to are YYYY-MM-DD (inclusive); course
// ('wd1' | 'wd2' | 'cs_s1') and track ('main' | 'A' | 'B') are optional and
// limit the note to that class. Bump ?v= on both pages' script tag after editing.
window.CHS_AGENDA_NOTES = [
    { from: '2026-12-14', to: '2026-12-14', course: 'wd1', text: 'First 20 minutes: how to export from Figma, then we go over the self review and the peer review' },
    { from: '2026-12-14', to: '2026-12-17', text: 'Lab open 7:00–7:30, at lunch, and after school until 2:30' },
];

window.chsAgendaNotesFor = function (dateStr, course, track) {
    if (!dateStr) return [];
    return (window.CHS_AGENDA_NOTES || []).filter(n =>
        dateStr >= n.from && dateStr <= n.to &&
        (!n.course || n.course === course) &&
        (!n.track || n.track === track)
    ).map(n => n.text);
};
