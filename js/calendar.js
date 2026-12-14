// /js/calendar.js

const MONTHS = ['January','February','March','April','May','June',
                'July','August','September','October','November','December'];
const DAY_LABELS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

// Each type maps to a background color, text color, and short label.
// 'none' = observance only — just show the name, no colored background.
const TYPE_CONFIG = {
    A:     { bg: '#c9f0ea', text: '#0a4a44', border: '#7fd4c7', label: 'A Day' },       // teal
    A_MIN: { bg: '#fbd9e6', text: '#7a1f42', border: '#f2a8c4', label: 'A Min Day' },   // pink
    B:     { bg: '#e5d9f7', text: '#3d1a6e', border: '#c4a8ed', label: 'B Day' },       // purple
    B_MIN: { bg: '#ece2fa', text: '#3d1a6e', border: '#d3bdf2', label: 'B Min Day' },   // lighter purple
    C:     { bg: '#e2e2e2', text: '#333333', border: '#b8b8b8', label: 'All Periods' }, // gray
    OFF:   { bg: '#fef9d0', text: '#5c4800', border: '#e6d000', label: 'No School' },   // yellow
    S:     { bg: '#ffe8cc', text: '#7a3800', border: '#ff9944', label: 'Summer School' },
    none:  { bg: null,      text: null,      border: null,      label: ''          },
};

let specialDates = new Map(); // 'YYYY-MM-DD' → { type, description }
let rawEvents    = new Map(); // 'YYYY-MM-DD' → [{ id, title, type, description, ... }]
let currentYear, currentMonth;
let selectedDate = null;
let currentView = 'view-monthly';
let bellScheduleCache = null;
let bellDelayDays = new Set(); // 2-hour delay dates (same day type, `<type>_DELAY` bell times)
let schoolConfig = { regular_start:'', regular_end:'', summer_start:'', summer_end:'' };

const PERIOD_COLORS = [
    '#4e79a7','#59a14f','#f28e2b','#e15759',
    '#76b7b2','#b07aa1','#9c755f','#edc948',
];

async function getBellSchedule() {
    if (bellScheduleCache) return bellScheduleCache;
    try {
        const res = await fetch('/api/bell-schedule');
        if (!res.ok) return (bellScheduleCache = []);
        const data = await res.json();
        bellScheduleCache = data.schedule || [];
        bellDelayDays = new Set(data.delays || []);
    } catch { bellScheduleCache = []; }
    return bellScheduleCache;
}

// Returns the schedule_type key to look up in bell_schedule, or null.
// The calendar event type IS the key: S → 'summer', A/A_MIN/B/B_MIN/C → direct match.
function getBellScheduleKey(dateStr) {
    if (specialDates.get(dateStr)?.type === 'OFF') return null;
    const jsDay = new Date(dateStr + 'T00:00:00').getDay();
    if (jsDay === 0 || jsDay === 6) return null;
    const calType = specialDates.get(dateStr)?.type;
    if (!calType || calType === 'none') return null;
    if (calType === 'S') return 'summer';
    if (bellDelayDays.has(dateStr) && (bellScheduleCache || []).some(r => r.schedule_type === `${calType}_DELAY`)) return `${calType}_DELAY`; // 2-hour delay day
    return calType; // 'A', 'A_MIN', 'B', 'B_MIN', 'C'
}

// ─── Bootstrap ──────────────────────────────────────────────────────────────

function saveViewState() {
    try {
        localStorage.setItem('cal_view',  currentView);
        localStorage.setItem('cal_date',  selectedDate || '');
        localStorage.setItem('cal_year',  currentYear);
        localStorage.setItem('cal_month', currentMonth);
    } catch {}
}

// Derives which course's due dates this logged-in user should see on the
// calendar, from the same localStorage 'user' object auth-guard.js reads.
// Returns null for teachers/admins (see everything) and for any student
// whose section_id doesn't clearly match a known course prefix (fail open --
// show everything rather than risk hiding a real assignment).
function getStudentCalendarBucket() {
    try {
        const stored = localStorage.getItem('user');
        if (!stored || stored === 'undefined') return null;
        const user = JSON.parse(stored);

        const isTeacher = user.role === 'admin'
            || user.section_id === 'Teacher'
            || (user.username && user.username.includes('damiller'));
        if (isTeacher) return null;

        const section = String(
            user.section_id || user.section || user.period || user.studentClass || user.class || ''
        ).trim().toUpperCase();

        if (section.startsWith('WD1')) return 'WD1';
        if (section.startsWith('WD2')) return 'WD2';
        if (section.startsWith('CS') || section.startsWith('COMP')) return 'CS';
        return null;
    } catch {
        return null;
    }
}

// Loads the static base calendar (special-dates.csv) then layers every DB
// event on top of it (CSV imports + manually-added events). Re-running this
// after a CSV import reflects the merged result instead of just that file's
// rows, since the server-side import now only touches the dates in that file.
async function loadCalendarData() {
    try {
        const csvRes = await fetch('/special-dates.csv', { cache: 'no-cache' });
        if (csvRes.ok) parseCSV(await csvRes.text());
    } catch {}

    try {
        const res = await fetch('/api/school-config');
        if (res.ok) schoolConfig = await res.json();
    } catch {}

    try {
        const bucket = getStudentCalendarBucket();
        const url = bucket ? `/api/events?bucket=${encodeURIComponent(bucket)}` : '/api/events';
        const res = await fetch(url);
        if (res.ok) {
            const data = await res.json();
            rawEvents = new Map();
            (data.events || []).forEach(ev => {
                const arr = rawEvents.get(ev.event_date) || [];
                arr.push(ev);
                rawEvents.set(ev.event_date, arr);
                mergeEventIntoSpecialDates(ev);
            });
        }
    } catch {}
}

async function initCalendar() {
    const now = new Date();
    currentYear  = now.getFullYear();
    currentMonth = now.getMonth();

    // Restore last view/date from previous session
    try {
        const v = localStorage.getItem('cal_view');
        const d = localStorage.getItem('cal_date');
        const y = localStorage.getItem('cal_year');
        const m = localStorage.getItem('cal_month');
        if (v) { currentView = v; const r = document.getElementById(v); if (r) r.checked = true; }
        if (d) selectedDate = d;
        if (y) currentYear  = parseInt(y);
        if (m) currentMonth = parseInt(m);
    } catch {}

    document.getElementById('prev-month')?.addEventListener('click', () => navigateCalendar(-1));
    document.getElementById('next-month')?.addEventListener('click', () => navigateCalendar(1));
    document.getElementById('today-btn')?.addEventListener('click', goToToday);

    document.querySelectorAll('[name="calendar-view"]').forEach(radio => {
        radio.addEventListener('change', () => {
            currentView = radio.id;
            if (!selectedDate) {
                const t = new Date();
                selectedDate = isoDate(t.getFullYear(), t.getMonth() + 1, t.getDate());
            }
            saveViewState();
            renderCurrentView();
        });
    });

    document.getElementById('btn-import-csv')?.addEventListener('click', () => {
        const file = document.getElementById('csv-file')?.files[0];
        if (!file) { showCsvStatus('Select a CSV file first.', 'danger'); return; }
        const reader = new FileReader();
        reader.onload = async e => {
            const text = e.target.result;
            showCsvStatus('Saving to server…', 'success');
            try {
                const res = await fetch('/api/save-csv', {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain' },
                    body: text,
                });
                const data = await res.json();
                if (data.success) {
                    // Reload everything (static file + all DB events, merged) rather
                    // than replacing the in-memory calendar with just this file's rows —
                    // the server only touched the dates in this import, so the on-screen
                    // calendar should reflect that too, not look like it got wiped.
                    await loadCalendarData();
                    renderCurrentView();
                    showCsvStatus(`✓ ${data.count} dates from this file saved — added to your existing calendar.`, 'success');
                } else {
                    showCsvStatus(`Server save failed: ${data.error}`, 'danger');
                }
            } catch {
                showCsvStatus('Could not reach the server — nothing was saved.', 'danger');
            }
        };
        reader.readAsText(file);
    });

    document.getElementById('btn-dedupe-calendar')?.addEventListener('click', async () => {
        if (!confirm('Remove duplicate calendar events? This only deletes exact duplicates (same date, title, type, and description) — events that just happen to share a date are left alone.')) return;
        showDedupeStatus('Checking for duplicates…', 'success');
        try {
            const res = await fetch('/api/dedupe-calendar', { method: 'POST' });
            const data = await res.json();
            if (data.success) {
                await loadCalendarData();
                renderCurrentView();
                showDedupeStatus(data.deleted > 0 ? `✓ Removed ${data.deleted} duplicate event(s).` : '✓ No duplicates found.', 'success');
            } else {
                showDedupeStatus(`Failed: ${data.error}`, 'danger');
            }
        } catch {
            showDedupeStatus('Could not reach the server.', 'danger');
        }
    });

    await loadCalendarData();

    renderCurrentView();
    initAppointments();
}

// ─── CSV Parser ──────────────────────────────────────────────────────────────

function parseCSV(text) {
    specialDates.clear();
    const lines = text.split(/\r?\n/);

    // Detect delimiter from first non-empty line (tab-separated or comma-separated)
    const firstLine = lines.find(l => l.trim());
    const delim = firstLine && firstLine.includes('\t') ? '\t' : ',';

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        if (i === 0 && /^date/i.test(raw.split(delim)[0].trim())) continue; // skip header

        const cols = raw.split(delim);
        const date = cols[0]?.trim();
        const type = cols[1]?.trim();
        // For comma-delimited files description may itself contain commas; for TSV just use col 2
        const description = delim === '\t'
            ? (cols[2]?.trim() || '')
            : cols.slice(2).join(',').trim();

        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && type) {
            specialDates.set(date, { type, description });
        }
    }
    return specialDates.size;
}

// ─── Month Renderer ───────────────────────────────────────────────────────────

function renderMonth() {
    const monthLabel = document.getElementById('month-label');
    if (monthLabel) monthLabel.textContent = `${MONTHS[currentMonth]} ${currentYear}`;

    const grid = document.getElementById('calendar');
    if (!grid) return;
    grid.innerHTML = '';

    // Weekday header row
    DAY_LABELS.forEach(d => {
        const el = document.createElement('div');
        el.className = 'calendar-weekday';
        el.textContent = d;
        grid.appendChild(el);
    });

    const today = new Date();
    const todayStr = isoDate(today.getFullYear(), today.getMonth() + 1, today.getDate());
    const firstWeekday = new Date(currentYear, currentMonth, 1).getDay();
    const daysInMonth  = new Date(currentYear, currentMonth + 1, 0).getDate();

    // Empty cells before day 1
    for (let i = 0; i < firstWeekday; i++) {
        const el = document.createElement('div');
        el.className = 'calendar-day-empty';
        grid.appendChild(el);
    }

    for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = isoDate(currentYear, currentMonth + 1, d);
        const info    = specialDates.get(dateStr) || null;
        const cfg     = info ? (TYPE_CONFIG[info.type] || TYPE_CONFIG.none) : null;

        const cell = document.createElement('div');
        cell.className = 'calendar-day';
        cell.dataset.date = dateStr;

        if (dateStr === todayStr)    cell.classList.add('today');
        if (dateStr === selectedDate) cell.classList.add('selected');

        // Background color from type (skip 'none')
        if (cfg?.bg) {
            cell.style.setProperty('--day-bg',     cfg.bg);
            cell.style.setProperty('--day-text',   cfg.text);
            cell.style.setProperty('--day-border',  cfg.border);
            cell.classList.add('typed-day');
        }

        // Day number
        const numEl = document.createElement('div');
        numEl.className = 'day-number';
        numEl.textContent = d;
        cell.appendChild(numEl);

        // Type chip (skip for 'none')
        if (cfg?.label) {
            const chip = document.createElement('div');
            chip.className = 'day-type-chip';
            chip.textContent = cfg.label;
            cell.appendChild(chip);
        }

        // Event / observance text
        if (info?.description) {
            const evt = document.createElement('div');
            evt.className = info.type === 'none' ? 'day-event-text day-event-text--observance' : 'day-event-text';
            evt.textContent = info.description;
            cell.appendChild(evt);
        }

        cell.addEventListener('click', () => selectDay(dateStr, cell));
        grid.appendChild(cell);
    }
}

// ─── Sidebar Detail ───────────────────────────────────────────────────────────

const EVENT_TYPE_PRI = { A:6, B:5, C:4, A_MIN:3, B_MIN:2, S:2, OFF:1, none:0 };

function mergeEventIntoSpecialDates(ev) {
    const isLabel = ev.title === (TYPE_CONFIG[ev.type]?.label ?? '') && !ev.description;
    const desc = isLabel ? '' : ev.title + (ev.description ? ': ' + ev.description : '');
    const existing = specialDates.get(ev.event_date);
    if (existing) {
        if ((EVENT_TYPE_PRI[ev.type] ?? 0) > (EVENT_TYPE_PRI[existing.type] ?? 0)) existing.type = ev.type;
        if (desc) existing.description = existing.description ? existing.description + ' | ' + desc : desc;
    } else {
        specialDates.set(ev.event_date, { type: ev.type, description: desc });
    }
}

function rebuildSpecialDatesForDate(dateStr) {
    specialDates.delete(dateStr);
    (rawEvents.get(dateStr) || []).forEach(ev => mergeEventIntoSpecialDates(ev));
}

function updateDaySidebar(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const label = document.getElementById('selected-date-label');
    if (label) {
        label.textContent = new Date(y, m - 1, d).toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });
    }

    const list = document.getElementById('day-events');
    if (!list) return;
    list.innerHTML = '';

    const events = (rawEvents.get(dateStr) || [])
        .filter(ev => !(ev.title === (TYPE_CONFIG[ev.type]?.label ?? '') && !ev.description));

    if (!events.length) {
        const li = document.createElement('li');
        li.className = 'text-muted small fst-italic';
        li.textContent = 'No events scheduled.';
        list.appendChild(li);
        return;
    }

    events.forEach(ev => {
        const cfg = TYPE_CONFIG[ev.type] || TYPE_CONFIG.none;
        const li  = document.createElement('li');
        li.className = 'mb-2';
        li.innerHTML = `
            <div class="d-flex align-items-start gap-2 p-2 rounded"
                 style="border:2px solid ${cfg?.border || '#dee2e6'};background:${cfg?.bg || '#fff'}">
                <div class="flex-grow-1 overflow-hidden">
                    ${cfg?.bg ? `<div class="fw-bold" style="font-size:.78rem;color:${cfg.text}">${cfg.label}</div>` : ''}
                    <div style="font-size:.82rem;color:${cfg?.text || '#333'}">${ev.title}</div>
                    ${ev.description ? `<div style="font-size:.75rem;opacity:.8;color:${cfg?.text || '#555'}">${ev.description}</div>` : ''}
                    ${!ev.all_day && ev.start_time ? `<div style="font-size:.72rem;opacity:.7;color:${cfg?.text || '#666'}">${formatTime12(ev.start_time)}${ev.end_time ? '–' + formatTime12(ev.end_time) : ''}</div>` : ''}
                </div>
                <div class="d-flex flex-column gap-1 flex-shrink-0">
                    <button class="btn btn-sm btn-outline-secondary btn-edit-ev py-0 px-1" style="font-size:.65rem">Edit</button>
                    <button class="btn btn-sm btn-outline-danger btn-del-ev py-0 px-1" style="font-size:.65rem">Del</button>
                </div>
            </div>`;
        li.querySelector('.btn-edit-ev').addEventListener('click', () => openEditEvent(ev));
        li.querySelector('.btn-del-ev').addEventListener('click',  () => deleteEvent(ev.id, ev.event_date));
        list.appendChild(li);
    });
}

async function deleteEvent(id, dateStr) {
    if (!confirm('Delete this event?')) return;
    try {
        const res  = await fetch(`/api/events?id=${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            rawEvents.set(dateStr, (rawEvents.get(dateStr) || []).filter(e => e.id !== id));
            rebuildSpecialDatesForDate(dateStr);
            renderCurrentView();
            updateDaySidebar(dateStr);
        } else {
            alert(data.error || 'Could not delete event.');
        }
    } catch { alert('Network error.'); }
}

function openEditEvent(ev) {
    document.getElementById('se-id').value    = ev.id;
    document.getElementById('se-title').value = ev.title;
    document.getElementById('se-date').value  = ev.event_date;
    document.getElementById('se-type').value  = ev.type;
    document.getElementById('se-description').value = ev.description || '';
    const allDay = +ev.all_day === 1;
    document.getElementById('se-all-day').checked = allDay;
    document.getElementById('se-time-section').style.display = allDay ? 'none' : '';
    if (!allDay) {
        document.getElementById('se-start-time').value = ev.start_time || '';
        document.getElementById('se-end-time').value   = ev.end_time   || '';
    }
    const modal = document.getElementById('modalSingleEvent');
    const titleEl = modal?.querySelector('.modal-title');
    if (titleEl) titleEl.textContent = 'Edit Event';
    bootstrap.Modal.getOrCreateInstance(modal).show();
}

function selectDay(dateStr, cellEl) {
    document.querySelectorAll('.calendar-day.selected').forEach(c => c.classList.remove('selected'));
    cellEl.classList.add('selected');
    selectedDate = dateStr;
    const [y, mo] = dateStr.split('-').map(Number);
    currentYear = y; currentMonth = mo - 1;
    currentView = 'view-daily';
    const radio = document.getElementById('view-daily');
    if (radio) radio.checked = true;
    saveViewState();
    renderCurrentView();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isoDate(y, m, d) {
    return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}

function showCsvStatus(msg, type) {
    const el = document.getElementById('csv-status');
    if (el) { el.className = `mt-2 small text-${type} fw-bold`; el.textContent = msg; }
}

function showDedupeStatus(msg, type) {
    const el = document.getElementById('dedupe-status');
    if (el) { el.className = `mt-2 small text-${type} fw-bold`; el.textContent = msg; }
}

// ─── View Switcher ────────────────────────────────────────────────────────────

function renderCurrentView() {
    const grid     = document.getElementById('calendar');
    const listView = document.getElementById('events-list-view');
    if (grid)     grid.style.display     = currentView === 'view-monthly' ? '' : 'none';
    if (listView) listView.style.display = currentView === 'view-monthly' ? 'none' : 'block';

    switch (currentView) {
        case 'view-monthly': renderMonth(); break;
        case 'view-weekly':  renderWeekView(); break;
        case 'view-daily':   renderDayView(); break;
        case 'view-events':  renderEventsListView(); break;
    }
}

function navigateCalendar(dir) {
    if (currentView === 'view-daily') {
        const d = new Date((selectedDate || isoDate(currentYear, currentMonth + 1, 1)) + 'T00:00:00');
        d.setDate(d.getDate() + dir);
        selectedDate = isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
        currentYear = d.getFullYear(); currentMonth = d.getMonth();
    } else if (currentView === 'view-weekly') {
        const d = new Date((selectedDate || isoDate(currentYear, currentMonth + 1, 1)) + 'T00:00:00');
        d.setDate(d.getDate() + dir * 7);
        selectedDate = isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
        currentYear = d.getFullYear(); currentMonth = d.getMonth();
    } else {
        currentMonth += dir;
        if (currentMonth < 0)  { currentMonth = 11; currentYear--; }
        if (currentMonth > 11) { currentMonth = 0;  currentYear++; }
    }
    saveViewState();
    renderCurrentView();
}

// Jumps to today's date in whichever view (Month/Week/Day/Events) is currently active.
function goToToday() {
    const t = new Date();
    selectedDate = isoDate(t.getFullYear(), t.getMonth() + 1, t.getDate());
    currentYear  = t.getFullYear();
    currentMonth = t.getMonth();
    saveViewState();
    renderCurrentView();

    if (currentView === 'view-events') {
        document.querySelector(`.event-list-row[data-date="${selectedDate}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

// ─── Time Grid Helpers ────────────────────────────────────────────────────────

const HOUR_PX    = 56;
const GRID_START = 7;   // 7 AM
const GRID_END   = 18;  // 6 PM

function tgTimeToTop(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return ((h * 60 + m) - GRID_START * 60) * (HOUR_PX / 60);
}
function tgDuration(startHhmm, endHhmm) {
    const [hs, ms] = startHhmm.split(':').map(Number);
    const [he, me] = endHhmm.split(':').map(Number);
    return ((he * 60 + me) - (hs * 60 + ms)) * (HOUR_PX / 60);
}
function tgHourRows() {
    let s = '';
    for (let h = GRID_START; h < GRID_END; h++) {
        s += `<div class="tg-hour-cell">${formatTime12(String(h).padStart(2,'0') + ':00')}</div>`;
    }
    return s;
}
function tgHourLines() {
    let s = '';
    for (let h = GRID_START; h < GRID_END; h++) {
        s += `<div class="tg-hour-line" style="top:${(h - GRID_START) * HOUR_PX}px"></div>`;
    }
    return s;
}
function tgEventBlocks(periods, labelColors) {
    const totalPx = (GRID_END - GRID_START) * HOUR_PX;
    return periods.map(p => {
        const top    = Math.max(0, tgTimeToTop(p.start_time));
        const height = Math.max(18, tgDuration(p.start_time, p.end_time));
        if (top >= totalPx) return '';
        return `<div class="tg-event" style="top:${top}px;height:${height}px;background:${labelColors[p.period_label] || '#888'}">
            <div class="tg-event-label">${p.period_label}${p.course_name ? ' · ' + p.course_name : ''}</div>
            <div class="tg-event-time">${formatTime12(p.start_time)}–${formatTime12(p.end_time)}</div>
        </div>`;
    }).join('');
}
function tgLabelColors(periods) {
    const map = {}; let i = 0;
    periods.forEach(p => { if (!map[p.period_label]) map[p.period_label] = PERIOD_COLORS[i++ % PERIOD_COLORS.length]; });
    return map;
}

function tgCurrentTimeLine(dateStr) {
    const now = new Date();
    const todayStr = isoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
    if (dateStr !== todayStr) return '';
    const h = now.getHours(), m = now.getMinutes();
    if (h < GRID_START || h >= GRID_END) return '';
    const top = (h - GRID_START) * HOUR_PX + (m / 60) * HOUR_PX;
    return `<div class="tg-now-line" style="top:${top}px"></div>`;
}

// ─── Week View ────────────────────────────────────────────────────────────────

async function renderWeekView() {
    const listView = document.getElementById('events-list-view');
    if (!listView) return;

    listView.innerHTML = '<p class="small text-muted p-3">Loading…</p>';

    // Find Sunday of the selected week
    const anchor = new Date((selectedDate || isoDate(currentYear, currentMonth + 1, 1)) + 'T00:00:00');
    const sunday = new Date(anchor);
    sunday.setDate(anchor.getDate() - anchor.getDay());
    const saturday = new Date(sunday); saturday.setDate(sunday.getDate() + 6);

    const monthLabel = document.getElementById('month-label');
    if (monthLabel) {
        const fmt = { month: 'short', day: 'numeric' };
        const s = sunday.toLocaleDateString('en-US', fmt);
        const e = saturday.toLocaleDateString('en-US', { ...fmt, year: 'numeric' });
        monthLabel.textContent = `${s} – ${e}`;
    }

    const todayStr = isoDate(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate());
    const schedule = await getBellSchedule();

    const days = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(sunday); d.setDate(sunday.getDate() + i);
        const dateStr = isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
        const info    = specialDates.get(dateStr);
        const cfg     = info ? (TYPE_CONFIG[info.type] || TYPE_CONFIG.none) : null;
        const schedKey = getBellScheduleKey(dateStr);
        const periods  = schedKey ? schedule.filter(r => r.schedule_type === schedKey).sort((a,b) => a.start_time.localeCompare(b.start_time)) : [];
        const colors  = tgLabelColors(periods);
        return { d, dateStr, info, cfg, periods, colors };
    });

    // Header: clean — day name + number only, no type info (goes in all-day row)
    const headerCols = days.map(({ d, dateStr }) => {
        const isToday = dateStr === todayStr;
        const isSel   = dateStr === selectedDate;
        const name    = d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase();
        const num     = d.getDate();
        return `<div class="tg-day-header${isToday ? ' tg-today' : ''}${isSel ? ' tg-selected' : ''}"
                     data-date="${dateStr}">
            <div class="tg-day-name">${name}</div>
            <div class="tg-day-num-wrap"><span class="tg-day-num${isToday ? ' tg-today-circle' : ''}">${num}</span></div>
        </div>`;
    }).join('');

    // All-day row: shows schedule-type chip per day using school colors
    const alldayCols = days.map(({ dateStr, info, cfg }) => {
        const chip = cfg?.bg
            ? `<div class="tg-allday-chip" style="background:${cfg.bg};color:${cfg.text};border:1px solid ${cfg.border}">${cfg.label}</div>`
            : (info?.description ? `<div class="tg-allday-chip tg-allday-none">${info.description}</div>` : '');
        return `<div class="tg-allday-col" data-date="${dateStr}">${chip}</div>`;
    }).join('');

    const todayIso = isoDate(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate());
    const dayCols = days.map(({ dateStr, periods, colors }) =>
        `<div class="tg-day-col${dateStr === todayIso ? ' tg-col-today' : ''}" data-date="${dateStr}">
            ${tgHourLines()}
            ${tgCurrentTimeLine(dateStr)}
            ${tgEventBlocks(periods, colors)}
        </div>`
    ).join('');

    const bodyH = (GRID_END - GRID_START) * HOUR_PX;

    listView.innerHTML = `
    <div class="tg-view">
        <div class="tg-header">
            <div class="tg-header-gutter"></div>
            ${headerCols}
        </div>
        <div class="tg-allday-row">
            <div class="tg-allday-label">All day</div>
            <div class="tg-allday-area" style="grid-template-columns:repeat(7,1fr)">${alldayCols}</div>
        </div>
        <div class="tg-body" style="height:${bodyH}px">
            <div class="tg-time-col">${tgHourRows()}</div>
            <div class="tg-days-area" style="grid-template-columns:repeat(7,1fr)">${dayCols}</div>
        </div>
    </div>`;

    listView.querySelectorAll('[data-date]').forEach(el => {
        el.addEventListener('click', () => {
            selectedDate = el.dataset.date;
            const [y, mo] = selectedDate.split('-').map(Number);
            currentYear = y; currentMonth = mo - 1;
            updateDaySidebar(selectedDate);
            renderWeekView();
        });
    });
}

// ─── Day View ─────────────────────────────────────────────────────────────────

async function renderDayView() {
    const listView = document.getElementById('events-list-view');
    if (!listView) return;

    const dateStr = selectedDate || isoDate(currentYear, currentMonth + 1, 1);
    const [y, m, d] = dateStr.split('-').map(Number);
    const dateObj   = new Date(y, m - 1, d);

    const monthLabel = document.getElementById('month-label');
    if (monthLabel) {
        monthLabel.textContent = dateObj.toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });
    }

    updateDaySidebar(dateStr);
    listView.innerHTML = '<p class="small text-muted p-3">Loading…</p>';

    const info     = specialDates.get(dateStr);
    const cfg      = info ? (TYPE_CONFIG[info.type] || TYPE_CONFIG.none) : null;
    const schedule = await getBellSchedule();
    const schedKey = getBellScheduleKey(dateStr);
    const periods  = schedKey ? schedule.filter(r => r.schedule_type === schedKey).sort((a,b) => a.start_time.localeCompare(b.start_time)) : [];
    const colors   = tgLabelColors(periods);

    const todayStr = isoDate(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate());
    const isToday  = dateStr === todayStr;

    // All-day chip: shows schedule type and any description
    let alldayContent = '';
    if (cfg?.bg) {
        const extra = info?.description ? ` — ${info.description}` : '';
        alldayContent = `<div class="tg-allday-chip" style="background:${cfg.bg};color:${cfg.text};border:1px solid ${cfg.border}">${cfg.label}${extra}</div>`;
    } else if (info?.description) {
        alldayContent = `<div class="tg-allday-chip tg-allday-none">${info.description}</div>`;
    }

    const bodyH = (GRID_END - GRID_START) * HOUR_PX;
    const periodBlocks = periods.length ? tgEventBlocks(periods, colors)
        : `<div class="tg-no-schedule">No bell schedule configured for this day.</div>`;

    listView.innerHTML = `
    <div class="tg-view">
        <div class="tg-header">
            <div class="tg-header-gutter"></div>
            <div class="tg-day-header tg-day-header--single${isToday ? ' tg-today' : ''}">
                <div class="tg-day-name">${dateObj.toLocaleDateString('en-US',{weekday:'long'}).toUpperCase()}</div>
                <div class="tg-day-num-wrap">
                    <span class="tg-day-num${isToday ? ' tg-today-circle' : ''}">${d}</span>
                </div>
            </div>
        </div>
        <div class="tg-allday-row">
            <div class="tg-allday-label">All day</div>
            <div class="tg-allday-area" style="grid-template-columns:1fr">
                <div class="tg-allday-col">${alldayContent}</div>
            </div>
        </div>
        <div class="tg-body" style="height:${bodyH}px">
            <div class="tg-time-col">${tgHourRows()}</div>
            <div class="tg-days-area" style="grid-template-columns:1fr">
                <div class="tg-day-col">${tgHourLines()}${tgCurrentTimeLine(dateStr)}${periodBlocks}</div>
            </div>
        </div>
    </div>`;
}

// ─── Events List View ─────────────────────────────────────────────────────────

function renderEventsListView() {
    const listView = document.getElementById('events-list-view');
    if (!listView) return;

    const monthLabel = document.getElementById('month-label');
    if (monthLabel) monthLabel.textContent = 'Upcoming Events';

    const todayStr = isoDate(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate());

    const withDesc = [...specialDates.entries()]
        .filter(([, info]) => info.description)
        .sort(([a], [b]) => a.localeCompare(b));

    if (!withDesc.length) {
        listView.innerHTML = '<p class="text-muted fst-italic mt-3">No events in the calendar yet.</p>';
        return;
    }

    // Group by month
    const byMonth = {};
    withDesc.forEach(([dateStr, info]) => {
        const key = dateStr.slice(0, 7);
        (byMonth[key] = byMonth[key] || []).push([dateStr, info]);
    });

    let html = '<div class="events-list">';
    Object.entries(byMonth).forEach(([key, entries]) => {
        const [yr, mo] = key.split('-');
        html += `<h6 class="events-list-month">${MONTHS[+mo - 1]} ${yr}</h6>`;
        entries.forEach(([dateStr, info]) => {
            const cfg = TYPE_CONFIG[info.type] || TYPE_CONFIG.none;
            const d = new Date(dateStr + 'T00:00:00');
            const dayLabel = d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' });
            const isPast = dateStr < todayStr;
            html += `<div class="event-list-row${isPast ? ' event-past' : ''}" data-date="${dateStr}"
                          style="border-left:4px solid ${cfg.border || '#dee2e6'}">
                <span class="event-list-date">${dayLabel}</span>
                ${cfg.label ? `<span class="day-type-chip">${cfg.label}</span>` : ''}
                ${info.description ? `<span class="event-list-desc">${info.description}</span>` : ''}
            </div>`;
        });
    });
    html += '</div>';
    listView.innerHTML = html;

    listView.querySelectorAll('.event-list-row').forEach(row => {
        row.addEventListener('click', () => {
            selectedDate = row.dataset.date;
            const [yr, mo] = selectedDate.split('-').map(Number);
            currentYear = yr; currentMonth = mo - 1;
            document.getElementById('view-daily').checked = true;
            currentView = 'view-daily';
            renderCurrentView();
        });
    });
}

document.addEventListener('DOMContentLoaded', initCalendar);

// ─── Appointment Booking ──────────────────────────────────────────────────────

let selectedSlot = null;

function initAppointments() {
    // Reveal the correct sidebar section once auth resolves
    function applyAuthUI() {
        const isTeacher = window.dacAuthData?.isTeacher ?? false;

        document.getElementById('btn-teacher-dashboard')?.style.setProperty('display', isTeacher ? '' : 'none');

        document.querySelectorAll('.sidebar-teacher-tools').forEach(el => {
            el.style.display = isTeacher ? '' : 'none';
        });
        document.querySelectorAll('.sidebar-student-tools').forEach(el => {
            el.style.display = isTeacher ? 'none' : '';
        });
    }
    if (window.dacAuthData) applyAuthUI();
    document.addEventListener('authComplete', applyAuthUI);

    // Student: open booking modal
    document.getElementById('btn-book-appointment')?.addEventListener('click', () => {
        selectedSlot = null;
        const dateInput = document.getElementById('ap-date');
        if (dateInput && selectedDate) dateInput.value = selectedDate;
        const form = document.getElementById('appointment-request-form');
        const reqBtn = document.getElementById('btn-request-appointment');
        if (form) form.style.display = 'none';
        if (reqBtn) reqBtn.style.display = 'none';
        document.getElementById('appointment-slots').innerHTML =
            '<p class="small text-muted">Select a date to see available times.</p>';
        if (dateInput?.value) loadSlots(dateInput.value);
        bootstrap.Modal.getOrCreateInstance(document.getElementById('modalBookAppointment')).show();
    });

    document.getElementById('ap-date')?.addEventListener('change', e => loadSlots(e.target.value));
    document.getElementById('btn-request-appointment')?.addEventListener('click', submitBooking);

    // Teacher: open dashboard
    document.getElementById('btn-teacher-dashboard')?.addEventListener('click', () => {
        loadTeacherDashboard();
        renderOfficeHoursForm();
        bootstrap.Modal.getOrCreateInstance(document.getElementById('modalAppointmentDashboard')).show();
    });

    // Tab switches reload data
    document.querySelector('a[href="#tab-pending"]')?.addEventListener('shown.bs.tab', loadTeacherDashboard);
    document.querySelector('a[href="#tab-approved"]')?.addEventListener('shown.bs.tab', loadTeacherDashboard);
    document.querySelector('a[href="#tab-manage-hours"]')?.addEventListener('shown.bs.tab', renderOfficeHoursForm);

    document.getElementById('btn-save-office-hours')?.addEventListener('click', saveOfficeHours);

    // Load office hours form when sidebar collapse opens
    document.getElementById('sidebar-office-hours')?.addEventListener('show.bs.collapse', renderOfficeHoursForm);

    // Bell schedule modal
    document.getElementById('btn-bell-schedule')?.addEventListener('click', openBellScheduleModal);
    document.getElementById('btn-save-bell-schedule')?.addEventListener('click', saveBellSchedule);


    // Add Single Event modal
    document.getElementById('btn-add-single-event')?.addEventListener('click', () => {
        document.getElementById('single-event-form')?.reset();
        document.getElementById('se-id').value = '';
        document.getElementById('se-time-section').style.display = 'none';
        const modal = document.getElementById('modalSingleEvent');
        const titleEl = modal?.querySelector('.modal-title');
        if (titleEl) titleEl.textContent = 'Add Single Event';
        bootstrap.Modal.getOrCreateInstance(modal).show();
    });
    document.getElementById('btn-save-single-event')?.addEventListener('click', saveSingleEvent);
    document.getElementById('se-all-day')?.addEventListener('change', e => {
        document.getElementById('se-time-section').style.display = e.target.checked ? 'none' : '';
    });
}

async function saveSingleEvent() {
    const id     = parseInt(document.getElementById('se-id')?.value || '0');
    const title  = document.getElementById('se-title')?.value.trim();
    const date   = document.getElementById('se-date')?.value;
    const type   = document.getElementById('se-type')?.value;
    const allDay = document.getElementById('se-all-day')?.checked ?? true;
    const desc   = document.getElementById('se-description')?.value.trim() || '';
    const start  = allDay ? null : (document.getElementById('se-start-time')?.value || null);
    const end    = allDay ? null : (document.getElementById('se-end-time')?.value   || null);

    if (!title || !date || !type) {
        alert('Please fill in the title, date, and schedule type.');
        return;
    }

    const btn  = document.getElementById('btn-save-single-event');
    const orig = btn?.innerHTML;
    if (btn) { btn.disabled = true; btn.innerHTML = 'Saving…'; }

    try {
        const body = { event_date: date, title, type, description: desc, all_day: allDay, start_time: start, end_time: end };
        if (id) body.id = id;
        const res  = await fetch('/api/events', {
            method:  id ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify(body),
        });
        const data = await res.json();
        if (data.success) {
            const evObj = { id: id || data.id, event_date: date, title, type,
                            description: desc, all_day: allDay ? 1 : 0,
                            start_time: start, end_time: end, source: 'manual' };
            if (id) {
                const arr = rawEvents.get(date) || [];
                const idx = arr.findIndex(e => e.id === id);
                if (idx >= 0) arr[idx] = evObj; else arr.push(evObj);
                rawEvents.set(date, arr);
            } else {
                const arr = rawEvents.get(date) || [];
                arr.push(evObj);
                rawEvents.set(date, arr);
            }
            rebuildSpecialDatesForDate(date);
            renderCurrentView();
            updateDaySidebar(date);
            bootstrap.Modal.getOrCreateInstance(document.getElementById('modalSingleEvent')).hide();
        } else {
            alert(data.error || 'Could not save event.');
        }
    } catch {
        alert('Network error. Please try again.');
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
}

// ─── Slot Loader ──────────────────────────────────────────────────────────────

async function loadSlots(date) {
    const container = document.getElementById('appointment-slots');
    const form      = document.getElementById('appointment-request-form');
    const reqBtn    = document.getElementById('btn-request-appointment');
    if (!container) return;

    selectedSlot = null;
    if (form) form.style.display = 'none';
    if (reqBtn) reqBtn.style.display = 'none';
    container.innerHTML = '<p class="small text-muted">Loading...</p>';

    try {
        const res  = await fetch(`/api/appointments/slots?date=${date}`);
        const data = await res.json();

        if (!data.slots?.length) {
            container.innerHTML = `<p class="small text-muted fst-italic">${data.message || 'No available slots on this day.'}</p>`;
            return;
        }

        container.innerHTML = '<div class="appointment-slot-grid"></div>';
        const grid = container.querySelector('.appointment-slot-grid');

        data.slots.forEach(slot => {
            const b = document.createElement('button');
            b.type = 'button';
            b.dataset.time = slot.time;

            if (!slot.available) {
                b.className = 'btn btn-secondary btn-sm appointment-slot-btn';
                b.textContent = formatTime12(slot.time);
                b.disabled = true;
                b.title = 'Already booked';
            } else {
                b.className = 'btn btn-outline-info btn-sm appointment-slot-btn';
                b.textContent = formatTime12(slot.time);
                b.addEventListener('click', () => selectSlot(slot.time, b));
            }
            grid.appendChild(b);
        });
    } catch {
        container.innerHTML = '<p class="small text-danger">Could not load available times.</p>';
    }
}

function selectSlot(time, btnEl) {
    selectedSlot = time;
    document.querySelectorAll('.appointment-slot-btn').forEach(b => b.classList.remove('active'));
    btnEl.classList.add('active');
    const selectedEl = document.getElementById('ap-selected-slot');
    if (selectedEl) selectedEl.textContent = formatTime12(time);
    const form   = document.getElementById('appointment-request-form');
    const reqBtn = document.getElementById('btn-request-appointment');
    if (form) form.style.display = '';
    if (reqBtn) reqBtn.style.display = '';
}

async function submitBooking() {
    const studentId = window.dacAuthData?.user?.student_id;
    const date      = document.getElementById('ap-date')?.value;
    const reason    = document.getElementById('ap-reason')?.value?.trim() || '';
    const btn       = document.getElementById('btn-request-appointment');

    if (!studentId || !date || !selectedSlot) return;

    btn.disabled = true;
    btn.textContent = 'Sending…';

    try {
        const res  = await fetch('/api/appointments/book', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ student_id: studentId, date, time: selectedSlot, reason }),
        });
        const data = await res.json();

        if (data.success) {
            bootstrap.Modal.getOrCreateInstance(document.getElementById('modalBookAppointment')).hide();
            alert(`Request sent for ${date} at ${formatTime12(selectedSlot)}. Your teacher will confirm it.`);
        } else {
            alert(data.error || 'Could not book that slot — please try another time.');
        }
    } catch {
        alert('Network error. Please try again.');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Request Appointment';
    }
}

// ─── Teacher Dashboard ────────────────────────────────────────────────────────

async function loadTeacherDashboard() {
    const pendingEl  = document.getElementById('pending-requests');
    const approvedEl = document.getElementById('approved-appointments');

    try {
        const res  = await fetch('/api/appointments/requests?role=teacher');
        const data = await res.json();
        const all  = data.appointments || [];

        const pending  = all.filter(a => a.status === 'pending');
        const resolved = all.filter(a => a.status !== 'pending');

        if (pendingEl) {
            pendingEl.innerHTML = pending.length
                ? pending.map(a => apptCard(a, true)).join('')
                : '<p class="text-muted small">No pending requests.</p>';
        }
        if (approvedEl) {
            approvedEl.innerHTML = resolved.length
                ? resolved.map(a => apptCard(a, false)).join('')
                : '<p class="text-muted small">No approved or denied appointments yet.</p>';
        }

        document.querySelectorAll('.btn-approve-appt').forEach(b =>
            b.addEventListener('click', () => updateApptStatus(+b.dataset.id, 'approved')));
        document.querySelectorAll('.btn-deny-appt').forEach(b =>
            b.addEventListener('click', () => updateApptStatus(+b.dataset.id, 'denied')));
    } catch {
        if (pendingEl) pendingEl.innerHTML = '<p class="text-danger small">Could not load appointments.</p>';
    }
}

function apptCard(a, showActions) {
    const name   = a.student_name || a.student_id;
    const colors = { pending: 'warning', approved: 'success', denied: 'secondary' };
    const color  = colors[a.status] || 'secondary';

    return `
    <div class="card mb-2 border-${color}">
      <div class="card-body p-3">
        <div class="d-flex justify-content-between align-items-start gap-2">
          <div>
            <strong>${name}</strong>
            <span class="badge bg-${color} ms-1">${a.status}</span><br>
            <span class="small">${a.date} at ${formatTime12(a.time)}</span>
            ${a.section_id ? `<span class="small text-muted"> · ${a.section_id}</span>` : ''}<br>
            ${a.reason ? `<span class="small">${a.reason}</span>` : ''}
          </div>
          ${showActions ? `
          <div class="d-flex flex-column gap-1 flex-shrink-0">
            <button class="btn btn-success btn-sm btn-approve-appt" data-id="${a.id}">Approve</button>
            <button class="btn btn-outline-secondary btn-sm btn-deny-appt" data-id="${a.id}">Deny</button>
          </div>` : ''}
        </div>
        ${a.teacher_note ? `<div class="mt-1 small text-muted fst-italic">Note: ${a.teacher_note}</div>` : ''}
      </div>
    </div>`;
}

async function updateApptStatus(id, status) {
    const teacherId = window.dacAuthData?.user?.student_id;
    try {
        const res  = await fetch('/api/appointments/update-status', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ id, status, teacher_id: teacherId }),
        });
        const data = await res.json();
        if (data.success) loadTeacherDashboard();
    } catch {
        alert('Could not update appointment status.');
    }
}

// ─── Office Hours Form ────────────────────────────────────────────────────────

async function renderOfficeHoursForm() {
    const container = document.getElementById('office-hours-schedule-sidebar')
                   || document.getElementById('office-hours-schedule');
    if (!container) return;

    // Group saved windows by day_of_week
    let byDay = {};
    try {
        const res  = await fetch('/api/appointments/office-hours');
        const data = await res.json();
        (data.hours || []).forEach(h => {
            const d = +h.day_of_week;
            if (!byDay[d]) byDay[d] = [];
            byDay[d].push(h);
        });
    } catch { /* no hours yet */ }

    const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

    container.innerHTML = days.map((day, dow) => `
        <div class="card mb-2 p-2 oh-day" data-dow="${dow}">
          <div class="fw-bold mb-2">${day}</div>
          <div class="oh-windows mb-2"></div>
          <button type="button" class="btn btn-outline-secondary btn-sm oh-add-window">
            + Add time window
          </button>
        </div>`).join('');

    // Populate saved windows (or one blank row if none saved)
    days.forEach((_, dow) => {
        const dayEl  = container.querySelector(`.oh-day[data-dow="${dow}"]`);
        const saved  = byDay[dow] || [];
        if (saved.length === 0 && [1,2,3,4,5].includes(dow)) {
            // Weekdays start with one blank row
            addWindowRow(dayEl);
        } else {
            saved.forEach(h => addWindowRow(dayEl,
                h.start_time.substring(0,5),
                h.end_time.substring(0,5),
                +h.slot_duration));
        }

        dayEl.querySelector('.oh-add-window').addEventListener('click', () => addWindowRow(dayEl));
    });
}

function addWindowRow(dayEl, start = '07:30', end = '08:15', dur = 15) {
    const windows = dayEl.querySelector('.oh-windows');
    const row = document.createElement('div');
    row.className = 'oh-window d-flex align-items-center gap-2 mb-2 flex-wrap';
    row.innerHTML = `
        <input type="time" class="form-control form-control-sm oh-start" value="${start}" style="width:108px">
        <span class="text-muted small">to</span>
        <input type="time" class="form-control form-control-sm oh-end" value="${end}" style="width:108px">
        <select class="form-select form-select-sm oh-duration" style="width:130px">
          <option value="15" ${dur===15?'selected':''}>15 min slots</option>
          <option value="20" ${dur===20?'selected':''}>20 min slots</option>
          <option value="30" ${dur===30?'selected':''}>30 min slots</option>
        </select>
        <button type="button" class="btn btn-outline-danger btn-sm oh-remove px-2">×</button>`;
    row.querySelector('.oh-remove').addEventListener('click', () => row.remove());
    windows.appendChild(row);
}

async function saveOfficeHours() {
    const teacherId = window.dacAuthData?.user?.student_id;
    const hours     = [];

    document.querySelectorAll('.oh-day').forEach(dayEl => {
        const dow = +dayEl.dataset.dow;
        dayEl.querySelectorAll('.oh-window').forEach(winEl => {
            const start = winEl.querySelector('.oh-start')?.value;
            const end   = winEl.querySelector('.oh-end')?.value;
            const dur   = +(winEl.querySelector('.oh-duration')?.value || 15);
            if (start && end && start < end) {
                hours.push({ day_of_week: dow, start_time: start, end_time: end, slot_duration: dur });
            }
        });
    });

    const btn = document.getElementById('btn-save-office-hours');
    try {
        const res  = await fetch('/api/appointments/office-hours', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ teacher_id: teacherId, hours }),
        });
        const data = await res.json();
        if (data.success && btn) {
            const orig = btn.innerHTML;
            btn.innerHTML = '<i class="fas fa-check me-1"></i>Saved!';
            setTimeout(() => { btn.innerHTML = orig; }, 2000);
        } else {
            alert('Could not save office hours.');
        }
    } catch {
        alert('Network error.');
    }
}

// ─── Bell Schedule ────────────────────────────────────────────────────────────

const BELL_SCHEDULES = {
    A:     { label: 'A Day',     group: 'regular' },
    A_MIN: { label: 'A Min Day', group: 'regular' },
    B:     { label: 'B Day',     group: 'regular' },
    B_MIN: { label: 'B Min Day', group: 'regular' },
    C:     { label: 'C Day',     group: 'regular' },
    A_DELAY: { label: 'A 2-Hr Delay', group: 'regular' },
    B_DELAY: { label: 'B 2-Hr Delay', group: 'regular' },
    A_MIN_DELAY: { label: 'A Min 2-Hr Delay', group: 'regular' },
    C_DELAY: { label: 'C 2-Hr Delay', group: 'regular' },
    summer:{ label: 'Summer',    group: 'summer'  },
};
let activeBellSched = 'A';

async function openBellScheduleModal() {
    const modal = document.getElementById('modalBellSchedule');

    // Inject schedule-type switcher once
    if (!document.getElementById('bell-sched-switcher')) {
        const container = document.getElementById('bell-sections-container');
        const sw = document.createElement('div');
        sw.id = 'bell-sched-switcher';
        sw.className = 'd-flex flex-wrap gap-1 mb-3';
        sw.innerHTML = Object.entries(BELL_SCHEDULES).map(([key, s]) =>
            `<button type="button" class="btn btn-sm btn-outline-primary" data-sched="${key}">${s.label}</button>`
        ).join('');
        container.parentNode.insertBefore(sw, container);
        sw.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('click', async () => {
                activeBellSched = btn.dataset.sched;
                sw.querySelectorAll('button').forEach(b =>
                    b.className = `btn btn-sm ${b.dataset.sched === activeBellSched ? 'btn-primary' : 'btn-outline-primary'}`
                );
                fillBellDateRange();
                await loadBellSchedule();
            });
        });
    }
    // Reflect active schedule in switcher buttons
    document.querySelectorAll('#bell-sched-switcher button').forEach(b =>
        b.className = `btn btn-sm ${b.dataset.sched === activeBellSched ? 'btn-primary' : 'btn-outline-primary'}`
    );

    // Inject date-range pickers if not already present
    if (!document.getElementById('bell-date-range')) {
        const sw = document.getElementById('bell-sched-switcher');
        const dr = document.createElement('div');
        dr.id = 'bell-date-range';
        dr.className = 'mb-3 p-2 border rounded bg-light';
        dr.innerHTML = `
            <div class="small fw-bold text-muted mb-2" style="font-size:.7rem;letter-spacing:.06em">SCHEDULE APPLIES (dates)</div>
            <div class="d-flex align-items-center gap-2 flex-wrap">
                <label class="small mb-0">From</label>
                <input type="date" id="bell-range-start" class="form-control form-control-sm" style="width:160px">
                <label class="small mb-0">to</label>
                <input type="date" id="bell-range-end" class="form-control form-control-sm" style="width:160px">
            </div>`;
        sw.parentNode.insertBefore(dr, sw.nextSibling);
    }
    fillBellDateRange();

    bootstrap.Modal.getOrCreateInstance(modal).show();
    await loadBellSchedule();
}

function fillBellDateRange() {
    const startEl = document.getElementById('bell-range-start');
    const endEl   = document.getElementById('bell-range-end');
    if (!startEl || !endEl) return;
    const isSummer = BELL_SCHEDULES[activeBellSched]?.group === 'summer';
    startEl.value = isSummer ? (schoolConfig.summer_start || '') : (schoolConfig.regular_start || '');
    endEl.value   = isSummer ? (schoolConfig.summer_end   || '') : (schoolConfig.regular_end   || '');
}

async function loadBellSchedule() {
    const container = document.getElementById('bell-sections-container');
    if (!container) return;

    // Wire the Add button immediately — before the fetch — so it always works
    const addBtn = document.getElementById('btn-add-bell-section');
    if (addBtn) {
        const fresh = addBtn.cloneNode(true);
        addBtn.parentNode.replaceChild(fresh, addBtn);
        fresh.addEventListener('click', () => addBellSection(container));
    }

    container.innerHTML = '<p class="small text-muted">Loading…</p>';

    let rows = [];
    try {
        const res  = await fetch('/api/bell-schedule');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        rows = (data.schedule || []).filter(r => r.schedule_type === activeBellSched);
    } catch (e) {
        container.innerHTML = `<p class="small text-warning mb-2">
            <strong>Could not reach the API</strong> (${e.message}) —
            you can still build your schedule here and it will save once the server file is in place.
        </p>`;
        addBellSection(container);
        return;
    }

    container.innerHTML = '';
    if (rows.length === 0) {
        addBellSection(container);
    } else {
        rows.forEach(r => addBellSection(container, {
            label:      r.period_label,
            course:     r.course_name || '',
            start_time: r.start_time,
            end_time:   r.end_time,
        }));
    }
}

function addBellSection(container, sec = {}) {
    const card  = document.createElement('div');
    card.className = 'card mb-2 bell-section-card';
    const start = sec.start_time || '07:35';
    const end   = sec.end_time   || '09:00';
    card.innerHTML = `
    <div class="card-body p-2">
      <div class="d-flex gap-2 align-items-center">
        <input type="text" class="form-control form-control-sm bell-sec-label fw-bold"
               value="${sec.label || ''}" placeholder="e.g. A1" style="width:90px"
               title="Use A-prefix for A-day periods, B-prefix for B-day, any label for C-day">
        <input type="text" class="form-control form-control-sm bell-sec-course flex-fill"
               value="${sec.course || ''}" placeholder="Course name (optional)">
        <input type="time" class="form-control form-control-sm bell-start" value="${start}" style="width:108px">
        <span class="text-muted small">→</span>
        <input type="time" class="form-control form-control-sm bell-end"   value="${end}"   style="width:108px">
        <button type="button" class="btn btn-outline-danger btn-sm px-2 bell-remove-section">×</button>
      </div>
    </div>`;
    card.querySelector('.bell-remove-section').addEventListener('click', () => card.remove());
    container.appendChild(card);
}

async function saveBellSchedule() {
    const periods = [];
    document.querySelectorAll('.bell-section-card').forEach(card => {
        const label  = card.querySelector('.bell-sec-label')?.value.trim();
        const course = card.querySelector('.bell-sec-course')?.value.trim() || null;
        const start  = card.querySelector('.bell-start')?.value;
        const end    = card.querySelector('.bell-end')?.value;
        if (label && start && end && start < end) {
            periods.push({ schedule_type: activeBellSched, period_label: label,
                           section_id: label, course_name: course,
                           start_time: start, end_time: end });
        }
    });

    const btn  = document.getElementById('btn-save-bell-schedule');
    const orig = btn?.innerHTML;
    if (btn) { btn.disabled = true; btn.innerHTML = 'Saving…'; }

    try {
        // Save bell periods and school date range in parallel
        const startVal = document.getElementById('bell-range-start')?.value || '';
        const endVal   = document.getElementById('bell-range-end')?.value   || '';
        const isSummer = BELL_SCHEDULES[activeBellSched]?.group === 'summer';
        const configPayload = isSummer
            ? { summer_start: startVal, summer_end: endVal }
            : { regular_start: startVal, regular_end: endVal };

        const [schedRes] = await Promise.all([
            fetch('/api/bell-schedule', {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ teacher_id: window.dacAuthData?.user?.student_id, schedule_types: [activeBellSched], periods }),
            }),
            fetch('/api/school-config', {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify(configPayload),
            }),
        ]);

        const data = await schedRes.json();
        if (data.success) {
            Object.assign(schoolConfig, configPayload); // update in-memory config
            bellScheduleCache = null;                   // force re-fetch next render
            if (btn) btn.innerHTML = '<i class="fas fa-check me-1"></i>Saved!';
            setTimeout(() => { if (btn) { btn.disabled = false; btn.innerHTML = orig; } }, 2000);
        } else {
            alert('Could not save schedule.');
            if (btn) { btn.disabled = false; btn.innerHTML = orig; }
        }
    } catch {
        alert('Network error.');
        if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
}

// ─── Shared Helpers ───────────────────────────────────────────────────────────

function formatTime12(hhmm) {
    const [h, m] = (hhmm || '').split(':').map(Number);
    if (isNaN(h)) return hhmm;
    const ampm = h >= 12 ? 'PM' : 'AM';
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${ampm}`;
}
