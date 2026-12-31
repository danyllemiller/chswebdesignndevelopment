// /js/student/student-payroll.js
/**
 * Student Payroll & Timesheet Viewer (Modular/MariaDB Version)
 * - Organizes timesheets into bi-weekly pay periods.
 * - Applies realistic Carson City, NV pay scales based on role.
 * - Generates an authentic Earnings Statement (Paystub) with tax withholdings.
 * - FULLY MODULARIZED: Uses user-session.js and api-client.js.
 */

import { getLoggedInUser } from '../modules/user-session.js';
import { apiFetch } from '../modules/api-client.js';

// ==============================================================================
// 💼 TEACHER CONFIGURATION: ADJUSTABLE PAY SCALES & SCHEDULE
// Rates are based on median wages for the Carson City, NV area.
// ==============================================================================
const PAY_SCALES = {
    "Intern": 15.00,
    "Junior Developer": 20.00,
    "Web Developer": 35.00,
    "Senior Developer": 45.00,
    "Project Manager": 50.00,
    "UI/UX Designer": 38.52,
    "Brand Strategist": 38.00,
    "Motion Graphics Designer": 42.00,
    "Content Creator": 22.00,
    "Social Media Manager": 24.00,
    "Client Relations Manager": 35.00,
    "IT Support Specialist": 27.00,
    "Office Manager": 28.00,
    "Accountant": 32.00
};
const DEFAULT_ROLE = "Web Developer";
// On-time bonus a punch: $5, $10 from the 1/1/2027 paycheck on (server/lib/workWeek.js onTimeBonusFor)
const onTimeBonusFor = d => (String(d || '').slice(0, 10) >= '2027-01-01' ? 10 : 5);

// Global State
let currentRole = DEFAULT_ROLE;
let currentRate = PAY_SCALES[DEFAULT_ROLE];
let overtimeMultiplier = 1.5;   // overtime (server/lib/overtime.js); the server sends its own
let currentStudentName = 'Student';
let payPeriods = [];
let currentPeriodIndex = 0;
let isCSStudent = false;

// ==============================================================================
// 🛠️ UTILITIES
// ==============================================================================
function _pad(n) {
    return n < 10 ? '0' + n : String(n);
}

function getPayPeriodForDate(dateStr) {
    // dateStr is expected as a plain YYYY-MM-DD (server/routes/payroll.js
    // normalizes it), but stripping any time portion defensively means a
    // stray full ISO string here can't silently produce Invalid Date again.
    // Semi-monthly pay periods, matching real payroll runs: the 1st-15th
    // and the 16th-last day of the month.
    const [y, m, day] = String(dateStr).split('T')[0].split('-').map(Number);
    const firstHalf = day <= 15;
    const ppStart = new Date(y, m - 1, firstHalf ? 1 : 16, 12);
    const ppEnd = new Date(y, m - 1, firstHalf ? 15 : new Date(y, m, 0).getDate(), 12);

    const startStr = `${ppStart.getFullYear()}-${_pad(ppStart.getMonth() + 1)}-${_pad(ppStart.getDate())}`;
    const endStr = `${ppEnd.getFullYear()}-${_pad(ppEnd.getMonth() + 1)}-${_pad(ppEnd.getDate())}`;
    const id = Number(`${ppStart.getFullYear()}${_pad(ppStart.getMonth() + 1)}${_pad(ppStart.getDate())}`);

    return {
        startStr,
        endStr,
        id,
        friendly: `${ppStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${ppEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    };
}

// ==============================================================================
// 🚀 INITIALIZATION & UI
// ==============================================================================

async function initPayroll() {
    const user = getLoggedInUser();
    if (!user) return;
    
    try {
        // Fetch User Data from MariaDB via API
        const userData = await apiFetch(`/api/payroll/roster?username=${user.username}`);
        
        currentStudentName = `${userData.first_name || ''} ${userData.last_name || ''}`.trim() || 'Student';
        if (userData.title && PAY_SCALES[userData.title]) {
            currentRole = userData.title;
            currentRate = parseFloat(userData.hourly_rate);
        }
        
        // Resolved server-side (server/routes/payroll.js) against the real
        // class_sections course mapping, checking every section this
        // student is enrolled in -- not a section_id string pattern, which
        // never matched any real section_id (real CS periods are A3/A5/
        // B4/B6/B8, not anything starting with "CS") and so never actually
        // hid this page from anyone, CS students included.
        isCSStudent = !userData.has_paid_role;

        if (!isCSStudent) {
            buildPayrollUI(user.student_id);
        } else {
            const container = document.getElementById('student-payroll-container');
            if (container) {
                container.innerHTML = `
                    <div class="alert alert-info mt-5 shadow-sm border-info">
                        <h5 class="fw-bold">Computer Science Students</h5>
                        <p class="mb-0">Payroll and timesheet summaries are not available for CS accounts. Use the CS Interactive Workspace for clock in/out and point tracking.</p>
                    </div>
                `;
            }
        }
    } catch (e) {
        console.error("Payroll init error:", e);
    }
}

async function buildPayrollUI(student_id) {
    const container = document.getElementById('student-payroll-container');
    if (!container) return; 

    // UI Layout
    container.innerHTML = `
        <div class="card shadow-sm border-success mt-5 mb-5">
            <div class="card-header bg-success text-white py-3 d-flex justify-content-between align-items-center flex-wrap gap-2">
                <h4 class="mb-0 fw-bold"><i class="fas fa-money-check-alt me-2"></i>My Employee Portal</h4>
                <div class="badge bg-light text-success fs-6 border border-light shadow-sm">
                    <i class="fas fa-id-badge me-1"></i> ${currentRole} | $${currentRate.toFixed(2)}/hr
                </div>
            </div>
            <div class="card-body bg-light p-4">
                
                <div class="d-flex justify-content-between align-items-center bg-white p-3 border rounded shadow-sm mb-4">
                    <button id="btnPrevPeriod" class="btn btn-outline-success fw-bold px-3"><i class="fas fa-chevron-left"></i> Previous</button>
                    <div class="text-center">
                        <span class="text-muted small fw-bold text-uppercase d-block" style="letter-spacing:1px;">Pay Period</span>
                        <h5 class="fw-bold text-dark mb-0" id="currentPeriodLabel">Loading...</h5>
                    </div>
                    <button id="btnNextPeriod" class="btn btn-outline-success fw-bold px-3" disabled>Next <i class="fas fa-chevron-right"></i></button>
                </div>

                <div class="row text-center mb-4 g-3">
                    <div class="col-md-6">
                        <div class="p-3 bg-white border border-success rounded shadow-sm h-100 d-flex flex-column justify-content-center">
                            <h6 class="text-muted fw-bold text-uppercase mb-1" style="letter-spacing: 1px;">Period Hours</h6>
                            <h2 class="display-6 text-success fw-bold mb-0" id="totalHoursDisplay">0h 0m</h2>
                            <div class="small text-muted" id="totalHoursOtNote"></div>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="p-3 bg-white border border-success rounded shadow-sm h-100 d-flex flex-column justify-content-center">
                            <h6 class="text-muted fw-bold text-uppercase mb-1" style="letter-spacing: 1px;">Period Gross Pay</h6>
                            <h2 class="display-6 text-success fw-bold mb-0" id="totalPayDisplay">$0.00</h2>
                        </div>
                    </div>
                </div>
                
                <div id="overtimeInfo"></div>
                <div class="d-flex justify-content-between align-items-end border-bottom pb-2 mb-3">
                    <h5 class="fw-bold text-dark mb-0">Shift Logs</h5>
                    <button id="btnViewPaystub" class="btn btn-sm btn-primary fw-bold shadow-sm" disabled>
                        <i class="fas fa-file-invoice-dollar me-1"></i> Generate Paystub
                    </button>
                </div>
                
                <div class="table-responsive">
                    <table class="table table-hover table-bordered bg-white shadow-sm align-middle small">
                        <thead class="bg-secondary text-white text-center">
                            <tr>
                                <th>Date</th>
                                <th>Clock In</th>
                                <th>In Status</th>
                                <th>Clock Out</th>
                                <th>Out Status</th>
                                <th>Time Logged</th>
                                <th>Est. Gross Earnings</th>
                            </tr>
                        </thead>
                        <tbody id="studentTimesheetBody">
                            <tr><td colspan="7" class="text-center p-4"><div class="spinner-border spinner-border-sm text-success me-2"></div> Fetching HR records...</td></tr>
                        </tbody>
                    </table>
                </div>
            </div>
        </div>

        <div class="modal fade" id="paystubModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-dialog-centered modal-lg">
                <div class="modal-content shadow-lg border-0">
                    <div class="modal-body p-0">
                        <div class="bg-white p-4 p-md-5" style="font-family: 'Courier New', Courier, monospace; border: 1px solid #ccc; border-radius: 8px;">
                            <div class="row border-bottom border-2 border-dark pb-3 mb-4">
                                <div class="col-sm-6 mb-3 mb-sm-0">
                                    <h4 class="fw-bold mb-0 text-uppercase" style="letter-spacing: -1px;">CHS Web Design Studio</h4>
                                    <div class="small fw-bold">250 Hatchery Way<br>Carson City, NV 89701</div>
                                </div>
                                <div class="col-sm-6 text-sm-end">
                                    <h3 class="fw-bold mb-0 text-success">EARNINGS STATEMENT</h3>
                                    <div class="fw-bold">Pay Period: <span id="stubPeriodDates"></span></div>
                                    <div class="fw-bold">Pay Date: <span id="stubPayDate"></span></div>
                                </div>
                            </div>
                            
                            <div class="row mb-4">
                                <div class="col-12">
                                    <div class="border border-dark p-2">
                                        <div class="row fw-bold small">
                                            <div class="col-6 border-end border-dark">EMPLOYEE: <span class="text-primary">${currentStudentName}</span></div>
                                            <div class="col-6">TITLE: <span class="text-primary">${currentRole}</span></div>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <div class="row mb-4">
                                <div class="col-md-7 mb-4 mb-md-0">
                                    <h6 class="fw-bold text-decoration-underline mb-2">EARNINGS</h6>
                                    <table class="table table-sm table-borderless small fw-bold">
                                        <thead class="border-bottom border-dark">
                                            <tr>
                                                <th>Description</th>
                                                <th class="text-center">Rate</th>
                                                <th class="text-center">Hours/Qty</th>
                                                <th class="text-end">Total</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            <tr>
                                                <td>Regular Pay</td>
                                                <td class="text-center">$${currentRate.toFixed(2)}</td>
                                                <td class="text-center" id="stubRegHours">0.00</td>
                                                <td class="text-end" id="stubRegTotal">$0.00</td>
                                            </tr>
                                            <tr id="stubHolRow" class="d-none">
                                                <td>Holiday Pay</td>
                                                <td class="text-center" id="stubHolRate">$0.00</td>
                                                <td class="text-center" id="stubHolHours">0.00</td>
                                                <td class="text-end" id="stubHolTotal">$0.00</td>
                                            </tr>
                                            <tr id="stubHwRow" class="d-none">
                                                <td>Holiday Work <span class="fw-normal text-muted">(2×)</span></td>
                                                <td class="text-center" id="stubHwRate">$0.00</td>
                                                <td class="text-center" id="stubHwHours">0.00</td>
                                                <td class="text-end" id="stubHwTotal">$0.00</td>
                                            </tr>
                                            <tr id="stubHomeRow" class="d-none">
                                                <td>Home Hours <span class="fw-normal text-muted">(classwork at home)</span></td>
                                                <td class="text-center" id="stubHomeRate">$0.00</td>
                                                <td class="text-center" id="stubHomeHours">0.00</td>
                                                <td class="text-end" id="stubHomeTotal">$0.00</td>
                                            </tr>
                                            <tr id="stubOtRow" class="d-none">
                                                <td>Overtime <span class="fw-normal text-muted" id="stubOtNote"></span></td>
                                                <td class="text-center" id="stubOtRate">$0.00</td>
                                                <td class="text-center" id="stubOtHours">0.00</td>
                                                <td class="text-end" id="stubOtTotal">$0.00</td>
                                            </tr>
                                            <tr>
                                                <td>Performance Bonus</td>
                                                <td class="text-center" id="stubBonusRate">$5.00</td>
                                                <td class="text-center" id="stubBonusQty">0</td>
                                                <td class="text-end" id="stubBonusTotal">$0.00</td>
                                            </tr>
                                        </tbody>
                                        <tfoot class="border-top border-dark">
                                            <tr>
                                                <td colspan="3"><strong>GROSS PAY</strong></td>
                                                <td class="text-end text-success fs-6" id="stubGrossPay">$0.00</td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>

                                <div class="col-md-5">
                                    <h6 class="fw-bold text-decoration-underline mb-2">TAXES & WITHHOLDINGS</h6>
                                    <table class="table table-sm table-borderless small fw-bold text-danger">
                                        <thead class="border-bottom border-dark">
                                            <tr>
                                                <th>Description</th>
                                                <th class="text-end">Amount</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            <tr>
                                                <td>Federal Income Tax</td>
                                                <td class="text-end" id="stubFedTax">$0.00</td>
                                            </tr>
                                            <tr>
                                                <td>Social Security (FICA)</td>
                                                <td class="text-end" id="stubSSTax">$0.00</td>
                                            </tr>
                                            <tr>
                                                <td>Medicare (FICA)</td>
                                                <td class="text-end" id="stubMedTax">$0.00</td>
                                            </tr>
                                        </tbody>
                                        <tfoot class="border-top border-dark">
                                            <tr>
                                                <td><strong>TOTAL DEDUCTIONS</strong></td>
                                                <td class="text-end" id="stubTotalDeductions">$0.00</td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                            </div>

                            <div class="row bg-light border border-2 border-dark p-3 align-items-center">
                                <div class="col-6">
                                    <div class="fw-bold text-muted small">YEAR TO DATE (YTD) GROSS: <span id="stubYTDGross">$0.00</span></div>
                                </div>
                                <div class="col-6 text-end">
                                    <h5 class="fw-bold mb-0">NET PAY: <span class="text-success fs-3" id="stubNetPay">$0.00</span></h5>
                                </div>
                            </div>
                            
                            <div class="text-center mt-3 text-muted" style="font-size: 0.65rem;">
                                THIS IS A SIMULATED EARNINGS STATEMENT FOR EDUCATIONAL PURPOSES ONLY. NO REAL CURRENCY IS EXCHANGED.
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer bg-light py-2">
                        <button type="button" class="btn btn-secondary fw-bold px-4" data-bs-dismiss="modal">Close</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.getElementById('btnPrevPeriod').addEventListener('click', () => changePeriod(1));
    document.getElementById('btnNextPeriod').addEventListener('click', () => changePeriod(-1));
    document.getElementById('btnViewPaystub').addEventListener('click', showPaystubModal);

    // Fetch Timesheets from MariaDB
    try {
        const result = await apiFetch(`/api/payroll/timesheets?student_id=${student_id}`);
        let periodsMap = {};
        
        // Only shifts payroll actually pays (Web Design / AS classes). A
        // dual-enrolled student's CS shifts used to count here at their Web
        // Design rate, so the estimate came out about double the real paycheck
        // (site report #2, 2026-11-16). student/paystubs.html had this fix
        // since 11/3; this page didn't.
        const paidShifts = (result.timesheets || []).filter(t => t.paid !== false);
        if (paidShifts.length < (result.timesheets || []).length) {
            document.getElementById('totalPayDisplay')?.insertAdjacentHTML('afterend',
                '<div class="small text-muted mt-1">Web Design class time only. Computer Science shifts aren\'t paid.</div>');
        }
        paidShifts.forEach(data => {
            const pp = getPayPeriodForDate(data.date);
            if (!periodsMap[pp.id]) {
                periodsMap[pp.id] = { info: pp, shifts: [], totals: { mins: 0, gross: 0, bonusCount: 0, otMins: 0, otGross: 0, homeMins: 0, homeRegMins: 0, homeGross: 0 } };
            }

            // duration_minutes/clock_in_display/clock_out_display come
            // pre-computed from the server (server/routes/payroll.js) --
            // TIME columns arrive from mysql2 as Date objects, and
            // re-parsing them here via `date + 'T' + clock_out` produced
            // Invalid Date/NaN every time once that changed, which is why
            // this page was showing "Null"/"NaN" instead of real hours. A
            // shift with no duration yet (still clocked in, or a data gap)
            // stays null rather than being coerced into a fake 0.
            // paid_minutes: what payroll pays, from the server's own rule. From 1/5/2027 (the 40-hour week) a
            // class counts as 8-hour workdays, so it's far more than the real minutes; before, the same.
            const dur = data.paid_minutes ?? data.duration_minutes;
            // Counted by the server with the paycheck's own rule (in by 5 min
            // after the bell, out no earlier than 5 min before the end, not an
            // auto clock-out). in_answer/out_answer hold question answers now.
            const bonus = Number(data.bonus) || 0;
            const gross = (dur !== null ? dur / 60 * currentRate : 0) + (bonus * onTimeBonusFor(data.date));

            data.calcMins = dur;
            data.calcGross = gross;

            periodsMap[pp.id].shifts.push(data);
            if (dur !== null) periodsMap[pp.id].totals.mins += dur;
            periodsMap[pp.id].totals.gross += gross;
            periodsMap[pp.id].totals.bonusCount += bonus;
        });

        // Home hours: Web Design classwork at home, outside school hours (server/lib/overtime.js). Every
        // 6 minutes of active classwork = 1 hour. Each workweek (Mon-Sun), class + home hours fill 40 at the
        // regular rate; home hours past 40 are overtime at 1.5x. A week is paid on the paycheck that holds
        // its Sunday, so its home days are listed under that pay period.
        const otMult = Number(result.ot_multiplier) || 1.5;
        const hwMult = Number(result.holiday_work_multiplier) || 2;
        const weekHours = Number(result.week_hours) || 40;
        const shortDay = d => new Date(String(d) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
        (result.home_weeks || []).forEach(w => {
            const pp = getPayPeriodForDate(w.end);
            w.days.forEach(d => {
                if (!(d.home_minutes > 0) && !(d.unpaid_minutes > 0)) return;
                if (!periodsMap[pp.id]) {
                    periodsMap[pp.id] = { info: pp, shifts: [], totals: { mins: 0, gross: 0, bonusCount: 0, otMins: 0, otGross: 0, homeMins: 0, homeRegMins: 0, homeGross: 0 } };
                }
                const t = periodsMap[pp.id].totals;
                const hw = Number(d.holiday_work_hours) || 0;
                const regGross = d.regular_hours * currentRate, otGross = d.ot_hours * currentRate * otMult, hwGross = hw * currentRate * hwMult;
                periodsMap[pp.id].shifts.push({ date: d.day, home: true, week: w, home_minutes: d.home_minutes, unpaid_minutes: d.unpaid_minutes,
                    regular_hours: d.regular_hours, ot_hours: d.ot_hours, holiday: d.holiday, holiday_work_hours: hw,
                    calcMins: (d.regular_hours + d.ot_hours + hw) * 60, calcGross: regGross + otGross + hwGross });
                t.homeRegMins = (t.homeRegMins || 0) + d.regular_hours * 60; t.homeGross = (t.homeGross || 0) + regGross;
                t.hwMins = (t.hwMins || 0) + hw * 60; t.hwGross = (t.hwGross || 0) + hwGross;
                t.otMins += d.ot_hours * 60; t.otGross += otGross; t.homeMins += d.home_minutes; t.gross += regGross + otGross + hwGross;
            });
        });
        // Holiday pay: 8 hours for each school holiday (MLK Day, Presidents' Day, Memorial Day), paid by its date
        (result.holidays || []).forEach(h => {
            const pp = getPayPeriodForDate(h.date);
            if (!periodsMap[pp.id]) {
                periodsMap[pp.id] = { info: pp, shifts: [], totals: { mins: 0, gross: 0, bonusCount: 0, otMins: 0, otGross: 0, homeMins: 0, homeRegMins: 0, homeGross: 0 } };
            }
            const t = periodsMap[pp.id].totals, gross = h.hours * currentRate;
            periodsMap[pp.id].shifts.push({ date: h.date, holidayPay: true, name: h.name, calcMins: h.hours * 60, calcGross: gross });
            t.holMins = (t.holMins || 0) + h.hours * 60; t.holGross = (t.holGross || 0) + gross; t.gross += gross;
        });
        overtimeMultiplier = otMult;
        if (result.overtime_eligible) {
            const per = Number(result.minutes_per_ot_hour) || 6;
            const now = (result.home_weeks || []).find(w => w.in_progress);
            const weekLine = now ? `<div class="mt-1"><strong>This week</strong> (${shortDay(now.start)}–${shortDay(now.end)}):
                 ${now.class_hours.toFixed(1)} h at work${now.holiday_hours > 0 ? ` + ${now.holiday_hours} h holiday pay` : ''} + ${(now.regular_hours + now.ot_hours).toFixed(1)} h at home
                 = <strong>${(now.class_hours + (now.holiday_hours || 0) + now.regular_hours + now.ot_hours).toFixed(1)} of ${weekHours} hours</strong>${now.ot_hours > 0 ? `, ${now.ot_hours.toFixed(1)} h overtime` : ''}${now.holiday_work_hours > 0 ? `, plus ${now.holiday_work_hours.toFixed(1)} h holiday work (2&times;)` : ''}.</div>` : '';
            document.getElementById('overtimeInfo')?.insertAdjacentHTML('beforeend',
                `<div class="alert alert-warning small mb-3"><strong><i class="fas fa-house-laptop me-1"></i>Home hours &amp; overtime:</strong>
                 every ${per} minutes of classwork you do on this site at home (before school, after school, weekends and days off)
                 = 1 work hour. Your week is Monday to Sunday: home hours first fill up to ${weekHours} hours at your regular rate
                 (so you can make up a day you missed), and every home hour past ${weekHours} is <strong>overtime at 1.5&times;</strong>.
                 Only active time counts: you have to be reading, typing or scrolling. Work in VS Code, Figma or on paper doesn't count.
                 A week is paid on the paycheck for the pay period its Sunday is in.
                 <strong>Holidays</strong> (MLK Day, Presidents' Day, Memorial Day): you get 8 hours of holiday pay without doing anything,
                 and they count toward your ${weekHours}. Classwork at home on a holiday pays <strong>double (2&times;)</strong> on top of that.${weekLine}</div>`);
        }

        payPeriods = Object.values(periodsMap).sort((a, b) => b.info.id - a.info.id);
        payPeriods.forEach(p => p.shifts.sort((a, b) => new Date(b.date) - new Date(a.date)));

        if (payPeriods.length === 0) {
            document.getElementById('currentPeriodLabel').innerText = 'No shifts logged yet';
            document.getElementById('studentTimesheetBody').innerHTML = `
                <tr><td colspan="7" class="text-center p-5 text-muted">
                    <i class="fas fa-clock fa-2x mb-3 d-block opacity-50"></i>
                    No shifts have been recorded yet.<br>
                    <span class="small">Use the <strong>Timeclock</strong> below to clock in when the school year begins.</span>
                </td></tr>`;
        } else {
            renderCurrentPeriod();
        }
    } catch (e) {
        console.error("Timesheet fetch error:", e);
    }
}

function renderCurrentPeriod() {
    const period = payPeriods[currentPeriodIndex];
    if (!period) return;
    document.getElementById('currentPeriodLabel').innerText = `${period.info.startStr} - ${period.info.endStr}`;
    const homeAll = (period.totals.homeRegMins || 0) + period.totals.otMins + (period.totals.hwMins || 0) + (period.totals.holMins || 0);
    const tm = Math.round(period.totals.mins + homeAll);
    document.getElementById('totalHoursDisplay').innerText = `${Math.floor(tm / 60)}h ${tm % 60}m`;
    const otNote = document.getElementById('totalHoursOtNote');
    if (otNote) otNote.textContent = homeAll > 0 ? `includes ${(homeAll / 60).toFixed(2)} h at home or holiday${period.totals.otMins > 0 ? ` (${(period.totals.otMins / 60).toFixed(2)} h overtime)` : ''}` : '';
    document.getElementById('totalPayDisplay').innerText = `$${period.totals.gross.toFixed(2)}`;
    
    let tableHtml = '';
    period.shifts.forEach(data => {
        const friendlyDate = new Date(String(data.date).split('T')[0] + "T12:00:00").toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        if (data.holidayPay) {
            tableHtml += `<tr class="text-center table-info">
                <td class="fw-bold text-start">${friendlyDate}</td>
                <td colspan="4" class="text-start"><strong>Holiday pay</strong> · ${data.name}: 8 hours at your regular rate</td>
                <td class="fw-bold text-dark">8h 0m</td>
                <td class="text-success fw-bold">$${data.calcGross.toFixed(2)}</td>
            </tr>`;
            return;
        }
        if (data.home && data.holiday_work_hours > 0) {
            const om = Math.round(data.calcMins);
            tableHtml += `<tr class="text-center table-info">
                <td class="fw-bold text-start">${friendlyDate}</td>
                <td colspan="4" class="text-start"><strong>Holiday work</strong> · ${data.home_minutes} min of classwork at home on ${data.holiday} → ${data.holiday_work_hours.toFixed(2)} h at <strong>2&times;</strong>
                  ${data.unpaid_minutes > 0 ? `<div class="small text-danger">${data.unpaid_minutes} min not paid (ask Ms. Miller)</div>` : ''}</td>
                <td class="fw-bold text-dark">${Math.floor(om / 60)}h ${om % 60}m</td>
                <td class="text-success fw-bold">$${data.calcGross.toFixed(2)}</td>
            </tr>`;
            return;
        }
        if (data.home) {
            const om = Math.round(data.calcMins);
            const split = data.ot_hours > 0
                ? `${data.regular_hours.toFixed(2)} h regular + <strong>${data.ot_hours.toFixed(2)} h overtime (1.5×)</strong>`
                : `${data.regular_hours.toFixed(2)} h at your regular rate`;
            const wk = new Date(data.week.start + 'T12:00:00').toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' });
            tableHtml += `<tr class="text-center table-warning">
                <td class="fw-bold text-start">${friendlyDate}</td>
                <td colspan="4" class="text-start"><strong>Home hours</strong> · ${data.home_minutes} min of classwork at home → ${split}
                  <div class="small text-muted">Week of ${wk}${data.week.in_progress ? ' (not over yet, so this can still change)' : ''}${data.unpaid_minutes > 0 ? ` · <span class="text-danger">${data.unpaid_minutes} min not paid (ask Ms. Miller)</span>` : ''}</div></td>
                <td class="fw-bold text-dark">${Math.floor(om / 60)}h ${om % 60}m</td>
                <td class="text-success fw-bold">$${data.calcGross.toFixed(2)}</td>
            </tr>`;
            return;
        }
        const cm = data.calcMins !== null ? Math.round(data.calcMins) : null;
        // 40-hour week (from 1/5/2027): say how many 8-hour workdays the shift counts as
        const wd = data.workdays && cm !== null ? Math.round(cm / 480 * 10) / 10 : null;
        const timeLogged = cm !== null ? `${Math.floor(cm / 60)}h ${cm % 60}m${wd ? `<div class="small text-muted fw-normal">${wd} workday${wd === 1 ? '' : 's'}</div>` : ''}` : '--';
        tableHtml += `<tr class="text-center">
            <td class="fw-bold text-start">${friendlyDate}</td>
            <td>${data.clock_in_display || '--'}</td>
            <td>${data.in_answer || '--'}</td>
            <td>${data.clock_out_display || '--'}</td>
            <td>${data.out_answer || '--'}</td>
            <td class="fw-bold text-dark">${timeLogged}</td>
            <td class="text-success fw-bold">$${data.calcGross.toFixed(2)}</td>
        </tr>`;
    });
    document.getElementById('studentTimesheetBody').innerHTML = tableHtml;
    document.getElementById('btnViewPaystub').disabled = false;
}

function changePeriod(direction) {
    currentPeriodIndex += direction;
    if (currentPeriodIndex < 0) currentPeriodIndex = 0;
    if (currentPeriodIndex >= payPeriods.length) currentPeriodIndex = payPeriods.length - 1;
    renderCurrentPeriod();
}

function showPaystubModal() {
    const period = payPeriods[currentPeriodIndex];
    if (!period) return;

    let ytdGross = 0;
    payPeriods.forEach(p => { if (p.info.id <= period.info.id) ytdGross += p.totals.gross; });

    const gross = period.totals.gross;
    const fedTax = gross * 0.10;
    const ssTax = gross * 0.062;
    const medTax = gross * 0.0145;
    const totalDed = fedTax + ssTax + medTax;
    const netPay = gross - totalDed;

    document.getElementById('stubPeriodDates').innerText = `${period.info.startStr} to ${period.info.endStr}`;
    document.getElementById('stubPayDate').innerText = period.info.endStr;
    document.getElementById('stubRegHours').innerText = (period.totals.mins / 60).toFixed(2);
    document.getElementById('stubRegTotal').innerText = `$${(period.totals.mins / 60 * currentRate).toFixed(2)}`;
    document.getElementById('stubHolRow').classList.toggle('d-none', !((period.totals.holMins || 0) > 0));
    document.getElementById('stubHolRate').innerText = `$${currentRate.toFixed(2)}`;
    document.getElementById('stubHolHours').innerText = ((period.totals.holMins || 0) / 60).toFixed(2);
    document.getElementById('stubHolTotal').innerText = `$${(period.totals.holGross || 0).toFixed(2)}`;
    document.getElementById('stubHwRow').classList.toggle('d-none', !((period.totals.hwMins || 0) > 0));
    document.getElementById('stubHwRate').innerText = `$${(currentRate * 2).toFixed(2)}`;
    document.getElementById('stubHwHours').innerText = ((period.totals.hwMins || 0) / 60).toFixed(2);
    document.getElementById('stubHwTotal').innerText = `$${(period.totals.hwGross || 0).toFixed(2)}`;
    document.getElementById('stubHomeRow').classList.toggle('d-none', !((period.totals.homeRegMins || 0) > 0));
    document.getElementById('stubHomeRate').innerText = `$${currentRate.toFixed(2)}`;
    document.getElementById('stubHomeHours').innerText = ((period.totals.homeRegMins || 0) / 60).toFixed(2);
    document.getElementById('stubHomeTotal').innerText = `$${(period.totals.homeGross || 0).toFixed(2)}`;
    document.getElementById('stubOtRow').classList.toggle('d-none', !(period.totals.otMins > 0));
    document.getElementById('stubOtNote').innerText = '(1.5×, past 40 hrs/week)';
    document.getElementById('stubOtRate').innerText = `$${(currentRate * overtimeMultiplier).toFixed(2)}`;
    document.getElementById('stubOtHours').innerText = (period.totals.otMins / 60).toFixed(2);
    document.getElementById('stubOtTotal').innerText = `$${period.totals.otGross.toFixed(2)}`;
    document.getElementById('stubBonusQty').innerText = period.totals.bonusCount;
    document.getElementById('stubBonusRate').innerText = `$${onTimeBonusFor(period.info.startStr).toFixed(2)}`;
    document.getElementById('stubBonusTotal').innerText = `$${(period.totals.bonusCount * onTimeBonusFor(period.info.startStr)).toFixed(2)}`;
    document.getElementById('stubGrossPay').innerText = `$${gross.toFixed(2)}`;
    document.getElementById('stubFedTax').innerText = `-$${fedTax.toFixed(2)}`;
    document.getElementById('stubSSTax').innerText = `-$${ssTax.toFixed(2)}`;
    document.getElementById('stubMedTax').innerText = `-$${medTax.toFixed(2)}`;
    document.getElementById('stubTotalDeductions').innerText = `-$${totalDed.toFixed(2)}`;
    document.getElementById('stubYTDGross').innerText = `$${ytdGross.toFixed(2)}`;
    document.getElementById('stubNetPay').innerText = `$${netPay.toFixed(2)}`;

    new bootstrap.Modal(document.getElementById('paystubModal')).show();
}

document.addEventListener('DOMContentLoaded', initPayroll);