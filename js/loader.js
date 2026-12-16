// js/loader.js
/**
 * Global Resource Loader
 * Handles asynchronous injection of common components (Navbar, Footer Nav, and Site Footer)
 * Also auto-injects common head resources to reduce redundancy across pages.
 * Receives auth state from auth-guard.js via Event Listener to style navigation.
 */

// ==========================================
// LIVE CLASS POLLS (sitewide, self-guards to students only)
// ==========================================
(function injectPollListener() {
  if (document.getElementById('poll-listener-script')) return;
  const script = document.createElement('script');
  script.id = 'poll-listener-script';
  script.src = '/js/poll-listener.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// LIVE WORD CLOUDS (sitewide, self-guards to students only)
// ==========================================
(function injectWordCloudListener() {
  if (document.getElementById('wordcloud-listener-script')) return;
  const script = document.createElement('script');
  script.id = 'wordcloud-listener-script';
  script.src = '/js/wordcloud-listener.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// "THE SITE WAS JUST UPDATED -- REFRESH" BAR (sitewide; never on tests)
// ==========================================
(function injectUpdateNotice() {
  if (document.getElementById('update-notice-script')) return;
  const script = document.createElement('script');
  script.id = 'update-notice-script';
  script.src = '/js/update-notice.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// CS "SAVE YOUR WORK" REMINDER (sitewide, self-guards to CS students and the
// teacher during each class's last 5 meetings of the semester). Injected here,
// not from includes/site-footer.html, because the CS chapter and project pages
// have no footer.
// ==========================================
(function injectCsSemesterReminder() {
  if (document.getElementById('cs-semester-reminder-script')) return;
  const script = document.createElement('script');
  script.id = 'cs-semester-reminder-script';
  script.src = '/js/cs-semester-reminder.js?v=2';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// SEARCH DURING A TEST (sitewide, every test): while window.examIsActive is
// set (here or on the test page this notebook sits inside), a site search
// only searches the student's own notes, in a panel on the same page, so
// nobody leaves the test or their notebook. See js/test-notes-search.js.
// ==========================================
(function injectTestNotesSearch() {
  if (document.getElementById('test-notes-search-script')) return;
  const script = document.createElement('script');
  script.id = 'test-notes-search-script';
  script.src = '/js/test-notes-search.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// MESSAGES BADGE (sitewide, self-guards per role -- students and teacher alike)
// ==========================================
(function injectMessagesBadge() {
  if (document.getElementById('messages-badge-script')) return;
  const script = document.createElement('script');
  script.id = 'messages-badge-script';
  script.src = '/js/messages-badge.js?v=2';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// "I'M STUCK" HELP BUTTON (sitewide: a private button for students, an alert for the teacher)
// ==========================================
(function injectHelpButton() {
  if (document.getElementById('help-button-script')) return;
  const script = document.createElement('script');
  script.id = 'help-button-script';
  script.src = '/js/help-button.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// INFINITE CAMPUS SYNC REMINDER (sitewide, self-guards to the teacher)
// ==========================================
(function injectIcReminderBadge() {
  if (document.getElementById('ic-reminder-badge-script')) return;
  const script = document.createElement('script');
  script.id = 'ic-reminder-badge-script';
  script.src = '/js/ic-reminder-badge.js?v=2';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// PAYROLL "READY TO PRINT" ALERT (sitewide, self-guards to the teacher)
// ==========================================
(function injectPayrollPrintAlert() {
  if (document.getElementById('payroll-print-alert-script')) return;
  const script = document.createElement('script');
  script.id = 'payroll-print-alert-script';
  script.src = '/js/payroll-print-alert.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// NO-CALL/NO-SHOW ALERT (self-guards to the teacher on /admin/ pages)
// ==========================================
(function injectJobAlert() {
  if (document.getElementById('job-alert-script') || !/^\/admin\//.test(location.pathname)) return;
  const script = document.createElement('script');
  script.id = 'job-alert-script';
  script.src = '/js/job-alert.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// READ ALOUD (sitewide, self-guards to curriculum content pages by URL path)
// ==========================================
(function injectReadAloud() {
  if (document.getElementById('read-aloud-script')) return;
  const script = document.createElement('script');
  script.id = 'read-aloud-script';
  script.src = '/js/read-aloud.js?v=5';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// PAGE ZOOM (sitewide; self-guards to teacher/admin accounts): Ctrl/Cmd +/- zooms only the
// current page instead of every page on the site. See js/page-zoom.js.
// ==========================================
(function injectPageZoom() {
  if (document.getElementById('page-zoom-script')) return;
  const script = document.createElement('script');
  script.id = 'page-zoom-script';
  script.src = '/js/page-zoom.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// STEP READ-ALOUD (sitewide helper -- defines window.createStepReadAloud,
// used by js/examLogicWD.js and js/examLogicCS.js's exam question
// rendering). Cheap no-op on every page that never calls it; injected
// here instead of per-exam-page <script> tags so a new exam page never
// has to remember to include it.
// ==========================================
(function injectStepReadAloud() {
  if (document.getElementById('step-read-aloud-script')) return;
  const script = document.createElement('script');
  script.id = 'step-read-aloud-script';
  script.src = '/js/modules/step-read-aloud.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// DICTATE TEXTAREA (sitewide helper -- defines window.attachDictateToTextarea
// but only does anything on a page that actually calls it, e.g. timeclock.js's
// clock-out journal reflection). Loaded before timeclock.js below since that's
// its first real caller.
// ==========================================
(function injectDictateTextarea() {
  if (document.getElementById('dictate-textarea-script')) return;
  const script = document.createElement('script');
  script.id = 'dictate-textarea-script';
  script.src = '/js/dictate-textarea.js?v=1';
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// TIMECLOCK (sitewide, self-guards to students only)
// Was previously only <script>-included on 4 pages, so the auto-popup
// silently never fired for a student whose current page wasn't one of
// those 4 -- which in practice is most of class time, since students are
// on chapter/lesson pages, not grades/notes/files/calendar.
// ==========================================
(function injectTimeclock() {
  // Skip entirely inside an iframe (e.g. cs-notebook.html embedded in the
  // interactive workspace) -- loader.js runs there too, so without this
  // check the widget/modal gets injected a second time inside the frame,
  // showing two timeclock buttons on the same page. The outer top-level
  // page's own copy is the only one that should ever render.
  if (window.self !== window.top) return;
  if (document.getElementById('timeclock-script')) return;
  const script = document.createElement('script');
  script.id = 'timeclock-script';
  script.type = 'module';
  script.src = '/js/student/timeclock.js?v=40';
  // Repeated fixes aimed at guessed causes (stale cache, modal races, load
  // ordering) each failed for some students with zero visible symptom --
  // this catches the case none of those could see at all: the module
  // script itself failing to load or parse (404, network failure, a syntax
  // error), which means initTimeclock() never runs and the button is
  // either missing or wired to nothing. Reported with plain XHR, not
  // fetch/apiFetch, since if the module never loaded, nothing this file
  // imports can be trusted to exist either.
  script.onerror = function (ev) {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/client-error-log', true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.send(JSON.stringify({
        message: 'timeclock.js script failed to load',
        stack: null,
        url: window.location.href,
        student_id: (function () { try { return JSON.parse(localStorage.getItem('user') || '{}').student_id || null; } catch (e) { return null; } })(),
        context: 'loader.js script.onerror',
        userAgent: navigator.userAgent,
        timestamp: new Date().toISOString()
      }));
    } catch (e) { /* nothing more we can do without the module */ }
  };
  document.body ? document.body.appendChild(script) : document.head.appendChild(script);
})();

// ==========================================
// AUTO-INJECT COMMON HEAD RESOURCES
// ==========================================
(function initGlobalHeadResources() {
  const head = document.head;
  const resourceExists = (selector) => document.querySelector(selector) !== null;

  if (!resourceExists('link[rel="shortcut icon"]')) {
    [
      { rel: 'shortcut icon', href: '/images/favicon/favicon.ico' },
      { rel: 'apple-touch-icon', href: '/images/favicon/apple-touch-icon.png' },
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/images/favicon/favicon-32x32.png' },
      { rel: 'icon', type: 'image/png', sizes: '16x16', href: '/images/favicon/favicon-16x16.png' }
    ].forEach(attrs => {
      const link = document.createElement('link');
      Object.assign(link, attrs);
      head.appendChild(link);
    });
  }

  // Any version counts: adding a second, older copy would undo newer rules.
  if (!resourceExists('link[href*="/css/dacStyleSheets.css"]')) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/css/dacStyleSheets.css?v=2.3';
    head.appendChild(css);
  }

  if (!resourceExists('link[href*="/css/dacPrint.css"]')) {
    const printCss = document.createElement('link');
    printCss.rel = 'stylesheet';
    printCss.media = 'print';
    printCss.href = '/css/dacPrint.css';
    printCss.type = 'text/css';
    head.appendChild(printCss);
  }
})();

// ==========================================
// GLOBAL BOOTSTRAP BUG FIX
// ==========================================
(function() {
    const patch = function(original) {
        return function(selector) {
            if (typeof selector === 'string' && selector.includes(',')) {
                const cleaned = selector.split(',').map(s => s.trim()).filter(s => s.length > 0).join(', ');
                if (cleaned !== selector) selector = cleaned === '' ? 'nothing_to_select' : cleaned;
            }
            try { return original.call(this, selector); } 
            catch (e) { return document.createDocumentFragment().querySelectorAll('*'); }
        };
    };
    Document.prototype.querySelectorAll = patch(Document.prototype.querySelectorAll);
    Element.prototype.querySelectorAll = patch(Element.prototype.querySelectorAll);
})();

console.log("1. Loader.js is active and running!");

// ==========================================
// SUMMER COUNTDOWN LOGIC (STACKED VERSION)
// ==========================================
function initSummerCountdown() {
    // The break dates live in ONE place, js/break-countdown.js (shared with the Daily Agenda
    // slides). It's injected below; until it arrives, the countdown just waits a tick.
    if (!document.getElementById('break-countdown-script')) {
        const s = document.createElement('script');
        s.id = 'break-countdown-script';
        s.src = '/js/break-countdown.js?v=3';
        document.head.appendChild(s);
    }

    const updateTimer = () => {
        const countdownEl = document.getElementById('summer-countdown');
        if (!countdownEl || typeof window.chsNextBreak !== 'function') return;

        const next = window.chsNextBreak();
        if (!next) {
            countdownEl.innerHTML = "Enjoy your Summer! 🏖️";
            return;
        }

        // Stacked HTML format for better spacing. Calendar time, then school days left (teacher 12/7:
        // students want both); schoolDays is missing only if an older cached break-countdown.js loaded.
        countdownEl.innerHTML = `
            <div style="font-size: 0.75rem; line-height: 1; margin-bottom: 2px; opacity: 0.9;">${next.label} In:</div>
            <div style="font-size: 0.9rem; line-height: 1; letter-spacing: 0.5px;">${next.days}d ${next.hours}h ${next.minutes}m</div>
            ${next.schoolDays !== undefined ? `<div style="font-size: 0.7rem; line-height: 1; margin-top: 2px; opacity: 0.9;">${window.chsSchoolDaysText(next.schoolDays)}</div>` : ''}
        `;
    };

    updateTimer();

    if(window.dacSummerTimer) clearInterval(window.dacSummerTimer);
    window.dacSummerTimer = setInterval(updateTimer, 1000);
}

// ==========================================
// DESKTOP TOP BAR FITS THE WINDOW (Ms. Miller 12/7)
// ==========================================
// The link text is 1.25rem (includes/navbar.html). When a narrow window can't hold every menu
// on one row (the teacher's bar has 11), this lowers --nav-fs just enough to fit, so the page
// never scrolls sideways. It re-fits when the window resizes, when the menus for the logged-in
// role appear, and when a badge shows. Phones (< 992px) keep the collapsed menu untouched.
const NAV_FS_MAX = 1.25, NAV_FS_MIN = 0.45;
function fitNavToWindow() {
    const holder = document.getElementById('nav-placeholder');
    const nav = holder && holder.querySelector('nav.navbar');
    if (!nav) return;
    if (window.innerWidth < 992) { holder.style.removeProperty('--nav-fs'); return; }
    const bar = nav.querySelector('.container-fluid') || nav;
    const lists = [...nav.querySelectorAll('.navbar-nav')];
    const fits = () => bar.scrollWidth <= bar.clientWidth && lists.every(ul => ul.scrollWidth <= ul.clientWidth);
    const set = rem => holder.style.setProperty('--nav-fs', rem.toFixed(3) + 'rem');
    set(NAV_FS_MAX);
    if (fits()) return;
    let lo = NAV_FS_MIN, hi = NAV_FS_MAX;
    for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        set(mid);
        if (fits()) lo = mid; else hi = mid;
    }
    set(Math.max(NAV_FS_MIN, lo - 0.01)); // a hair under, so sub-pixel rounding can't leave a 1px sideways scroll
}
function initNavFit(navEl) {
    let queued = false;
    const refit = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; fitNavToWindow(); });
    };
    refit();
    window.addEventListener('resize', refit);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);
    // Role menus (filterNavigation) and badges show/hide by class or style. --nav-fs is set on
    // #nav-placeholder itself, outside what's watched, so a fit never re-triggers itself.
    const nav = navEl.querySelector('nav.navbar');
    if (nav && window.MutationObserver) {
        new MutationObserver(refit).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    }
}

// ==========================================
// ASYNC INJECTION
// ==========================================
async function loadIncludes() {
    console.log("2. Function loadIncludes() has started.");

    const navEl = document.getElementById('nav-placeholder');
    if (navEl) {
        try {
            const resp = await fetch('/includes/navbar.html?v=' + new Date().getTime());
            if (resp.ok) {
                const html = await resp.text();
                navEl.innerHTML = html;

                // The desktop search row (includes/navbar.html) goes just below the pinned header,
                // so it scrolls with the page instead of making the header taller (12/8). Most pages
                // pin a wrapper (<div class="container-fluid sticky-top">) around the placeholder, so
                // the row goes after that wrapper.
                const searchRow = navEl.querySelector('#nav-search-row');
                if (searchRow) {
                    document.querySelectorAll('#nav-search-row').forEach(el => { if (el !== searchRow) el.remove(); });
                    const wrap = navEl.parentElement;
                    const pinned = wrap && wrap !== document.body && wrap.classList.contains('sticky-top') && wrap.children.length === 1;
                    (pinned ? wrap : navEl).after(searchRow);
                }

                initSummerCountdown();
                initNavFit(navEl);

                if (window.dacAuthData) {
                    filterNavigation(window.dacAuthData);
                } else {
                    const authTimeout = setTimeout(() => {
                        if (!window.dacAuthData) {
                            filterNavigation({ isAuthenticated: false });
                        }
                    }, 800);

                    document.addEventListener('authComplete', () => {
                        clearTimeout(authTimeout);
                        filterNavigation(window.dacAuthData);
                    });
                }
            }
        } catch (e) { console.error("CRITICAL ERROR loading navbar:", e); }
    }

    const footerNavEl = document.getElementById('footer-nav');
    if (footerNavEl) {
        try {
            const url = "/includes/footer.html?v=" + new Date().getTime();
            const resp = await fetch(url);
            if (resp.ok) {
                const html = await resp.text();
                footerNavEl.innerHTML = html;
                const scripts = footerNavEl.querySelectorAll('script');
                scripts.forEach(oldScript => {
                    const newScript = document.createElement('script');
                    Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
                    if (oldScript.innerText) newScript.textContent = oldScript.innerText;
                    document.body.appendChild(newScript);
                });
            }
        } catch (e) { console.error("ERROR loading footer-nav:", e); }
    }

    const NO_SITE_FOOTER = /^\/(admin|student|exams|pre-assessments|survey)\/|^\/(admin|admin-files|admin-notebooks|go-admin|cs-interactive|cs-notebook)\.html$/;
    const footEl = document.getElementById('footer-placeholder');
    if (footEl) {
        try {
            const url = "/includes/site-footer.html?v=" + new Date().getTime();
            const resp = await fetch(url);
            if (resp.ok) {
                const html = await resp.text();
                footEl.innerHTML = html;
                // The big blue footer is only for public pages (teacher 12/16): admin,
                // student, test, pre-test and survey pages drop it for more room, but
                // still run its scripts (Sprint reminder, activity time, Answer Key, rocket).
                if (NO_SITE_FOOTER.test(location.pathname)) footEl.querySelector('footer')?.remove();
                const scripts = footEl.querySelectorAll('script');
                scripts.forEach(oldScript => {
                    const newScript = document.createElement('script');
                    Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
                    if (oldScript.innerText) newScript.textContent = oldScript.innerText;
                    document.body.appendChild(newScript);
                });
            }
        } catch (e) { console.error("CRITICAL ERROR loading global footer:", e); }
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadIncludes);
} else {
    loadIncludes();
}

/**
 * --- NAVIGATION FORMATTER ---
 */
// Site-maintenance practicum built for one specific WD student aide --
// server/routes/practicum.js gates the API the same way (student_id match
// or staff), this just keeps the nav link itself from showing to everyone
// else in the WD dropdown. Explicitly hidden in the logged-out/default
// case below so a previous student's session on a shared lab computer
// can never leave it visible for whoever logs in next.
const MONIQUE_STUDENT_ID = '8009627';

function filterNavigation(authData) {
    console.log('[filterNavigation] ENTRY authData:', authData);
    const loginMenu = document.getElementById('login-menu-item');
    const adminMenu = document.getElementById('admin-menu-item');
    const studentMenuWD = document.getElementById('student-menu-wd');
    const studentMenuCS = document.getElementById('student-menu-cs');
    const studentMenuINTV = document.getElementById('student-menu-intv');
    const webDesignNav = document.getElementById('nav-web-design');
    const compSciNav = document.getElementById('nav-computer-science');
    const moniquePracticumItem = document.getElementById('wd-monique-practicum-item');
    console.log('[filterNavigation] DOM elements found:', { loginMenu: !!loginMenu, adminMenu: !!adminMenu, studentMenuWD: !!studentMenuWD, studentMenuCS: !!studentMenuCS, webDesignNav: !!webDesignNav, compSciNav: !!compSciNav });

    if (!authData || !authData.isAuthenticated) {
        if (loginMenu) loginMenu.style.display = '';
        if (studentMenuWD) studentMenuWD.style.setProperty('display', 'none', 'important');
        if (studentMenuCS) studentMenuCS.style.setProperty('display', 'none', 'important');
        if (studentMenuINTV) studentMenuINTV.style.setProperty('display', 'none', 'important');
        if (adminMenu) adminMenu.style.setProperty('display', 'none', 'important');
        if (webDesignNav) webDesignNav.style.display = '';
        if (compSciNav) compSciNav.style.display = '';
        if (moniquePracticumItem) moniquePracticumItem.classList.add('d-none');
        return;
    }

    if (loginMenu) loginMenu.style.setProperty('display', 'none', 'important');

    if (moniquePracticumItem) {
        // Teachers/admins see it too (same "demonstrate without logging in
        // as a student" reasoning as the rest of this branch) -- every
        // other WD student never does.
        const showPracticum = authData.isTeacher || authData.user?.student_id === MONIQUE_STUDENT_ID;
        moniquePracticumItem.classList.toggle('d-none', !showPracticum);
    }

    if (authData.isTeacher) {
        // --- TEACHER: SHOW ADMIN, PLUS ALL STUDENT TOOL MENUS SO THE TEACHER CAN
        // DEMONSTRATE THEM LIVE WITHOUT LOGGING IN AS A STUDENT ---
        if (adminMenu) {
            adminMenu.classList.remove('d-none');
            adminMenu.style.setProperty('display', 'block', 'important');
        }
        if (studentMenuWD) {
            studentMenuWD.classList.remove('d-none');
            studentMenuWD.style.setProperty('display', 'block', 'important');
        }
        if (studentMenuCS) {
            studentMenuCS.classList.remove('d-none');
            studentMenuCS.style.setProperty('display', 'block', 'important');
        }
        if (studentMenuINTV) {
            studentMenuINTV.classList.remove('d-none');
            studentMenuINTV.style.setProperty('display', 'block', 'important');
        }
        if (webDesignNav) webDesignNav.style.display = '';
        if (compSciNav) compSciNav.style.display = '';
        ['wd-wrs-sprint-item', 'wd-wpr-practice-item'].forEach(id => document.getElementById(id)?.classList.remove('d-none'));
    } else {
        // --- STUDENT LOGIC ---
        if (adminMenu) adminMenu.style.setProperty('display', 'none', 'important');
        
const studentClass = String(
            authData.studentClass ||
            authData.section_id ||
            authData.section ||
            authData.period ||
            authData.user?.section_id ||
            authData.user?.section ||
            authData.user?.studentClass ||
            ''
        ).trim().toUpperCase();

        // FIX: Check explicit course setting FIRST - this is set at login and is most reliable
        // The auth-guard sets authData.course to 'CS' or 'WD' based on student's section_id
        const explicitCourse = authData.course ? String(authData.course).toUpperCase() : null;

        // Fall back to inferring from section_id if no explicit course set
        const courseFromClass = studentClass.startsWith('CS') || studentClass.startsWith('COMP') || studentClass.includes('COMP') ? 'CS' :
                    (studentClass.startsWith('WD') || studentClass.startsWith('AS') || studentClass.includes('WEB')) ? 'WD' :
                    null;

        // auth-guard now resolves a student's FULL set of enrolled courses (primary
        // section + any additional sections) into authData.enrolledCourses. Prefer
        // that -- it's what lets a student in both CS and WD see both menus -- and
        // only fall back to the old single-course inference if it's missing.
        const enrolledCourses = Array.isArray(authData.enrolledCourses) && authData.enrolledCourses.length
            ? authData.enrolledCourses
            : null;

        const isCS = enrolledCourses ? enrolledCourses.includes('CS') :
            (explicitCourse === 'CS' || authData.isCSStudent === true || courseFromClass === 'CS' || /^(CS|COMP)/.test(studentClass) || studentClass.includes('CS') || studentClass.includes('COMP'));
        const isWD = enrolledCourses ? enrolledCourses.includes('WD') :
            (explicitCourse === 'WD' || authData.isWDStudent === true || courseFromClass === 'WD' || /^(WD|AS)/.test(studentClass) || studentClass.includes('WD') || studentClass.includes('WEB'));
        const isINTV = enrolledCourses ? enrolledCourses.includes('INTV') :
            (!isCS && !isWD && (studentClass === 'INTV' || studentClass === 'INTERVENTION' || studentClass.startsWith('INTV')));

        console.log('[filterNavigation STUDENT] studentClass=', studentClass, 'enrolledCourses=', enrolledCourses, 'isCS=', isCS, 'isWD=', isWD, 'isINTV=', isINTV);

        // Each course's nav is shown/hidden independently -- a student enrolled in
        // more than one course (e.g. CS + Web Design) sees every menu that applies.
        if (webDesignNav) webDesignNav.style.setProperty('display', isWD ? '' : 'none', isWD ? '' : 'important');
        if (compSciNav) compSciNav.style.setProperty('display', isCS ? 'block' : 'none', isCS ? '' : 'important');

        if (studentMenuWD) {
            if (isWD) { studentMenuWD.classList.remove('d-none'); studentMenuWD.style.setProperty('display', 'block', 'important'); }
            else studentMenuWD.style.setProperty('display', 'none', 'important');
        }
        if (studentMenuCS) {
            if (isCS) { studentMenuCS.classList.remove('d-none'); studentMenuCS.style.setProperty('display', 'block', 'important'); }
            else studentMenuCS.style.setProperty('display', 'none', 'important');
        }
        if (studentMenuINTV) {
            if (isINTV) { studentMenuINTV.classList.remove('d-none'); studentMenuINTV.style.setProperty('display', 'block', 'important'); }
            else studentMenuINTV.style.setProperty('display', 'none', 'important');
        }
        // Monday WRS Sprint: Web Design 1 and 2 + AS-B2. WPR Practice Tests
        // (wprpracticepro.com, class code from the teacher) stay Web Design 2
        // (B2) and AS-B2 only (the teacher branch above shows both).
        const isWd2 = studentClass === 'B2' || studentClass === 'AS-B2' || studentClass.startsWith('WD2');
        const isWd1 = studentClass === 'A1' || studentClass.startsWith('WD1');
        // Spring 2027: Web Design 1 takes the Monday Sprint too (graded, server/lib/wprGraded.js).
        const wrsSprintItem = document.getElementById('wd-wrs-sprint-item');
        if (wrsSprintItem) wrsSprintItem.classList.toggle('d-none', !(isWd2 || isWd1));
        const wprPracticeItem = document.getElementById('wd-wpr-practice-item');
        if (wprPracticeItem) wprPracticeItem.classList.toggle('d-none', !isWd2);
    }

    // DEFENSIVE: Wait 50ms and verify styles were applied correctly
    setTimeout(() => {
        const loginMenu = document.getElementById('login-menu-item');
        const adminMenu = document.getElementById('admin-menu-item');
        const studentMenuWD = document.getElementById('student-menu-wd');
        const studentMenuCS = document.getElementById('student-menu-cs');
        const studentMenuINTV = document.getElementById('student-menu-intv');
        const webDesignNav = document.getElementById('nav-web-design');
        const compSciNav = document.getElementById('nav-computer-science');

        if (!authData || !authData.isAuthenticated) return;

        const studentClass = String(
            authData.studentClass ||
            authData.section_id ||
            authData.section ||
            authData.period ||
            authData.user?.section_id ||
            authData.user?.section ||
            authData.user?.studentClass ||
            ''
        ).trim().toUpperCase();
        const courseFromClass = studentClass.startsWith('CS') || studentClass.startsWith('COMP') || studentClass.includes('COMP') ? 'CS' :
                    (studentClass.startsWith('WD') || studentClass.startsWith('AS') || studentClass.includes('WEB')) ? 'WD' :
                    null;
        const enrolledCourses = Array.isArray(authData.enrolledCourses) && authData.enrolledCourses.length
            ? authData.enrolledCourses
            : null;
        const isCS = enrolledCourses ? enrolledCourses.includes('CS') :
            (authData.course === 'CS' || authData.isCSStudent === true || courseFromClass === 'CS' || /^(CS|COMP)/.test(studentClass) || studentClass.includes('CS') || studentClass.includes('COMP'));
        const isWD = enrolledCourses ? enrolledCourses.includes('WD') :
            (authData.course === 'WD' || authData.isWDStudent === true || courseFromClass === 'WD' || /^(WD|AS)/.test(studentClass) || studentClass.includes('WD') || studentClass.includes('WEB'));
        const isINTV = enrolledCourses ? enrolledCourses.includes('INTV') :
            (!isCS && !isWD && (studentClass === 'INTV' || studentClass === 'INTERVENTION' || studentClass.startsWith('INTV')));

        if (authData.isTeacher) return;

        // Re-apply the same independent per-course visibility as the initial pass,
        // in case something else on the page mutated these elements in the meantime.
        if (webDesignNav) webDesignNav.style.setProperty('display', isWD ? '' : 'none', isWD ? '' : 'important');
        if (compSciNav) compSciNav.style.setProperty('display', isCS ? 'block' : 'none', isCS ? '' : 'important');
        if (studentMenuWD) studentMenuWD.style.setProperty('display', isWD ? 'block' : 'none', 'important');
        if (studentMenuCS) studentMenuCS.style.setProperty('display', isCS ? 'block' : 'none', 'important');
        if (studentMenuINTV) studentMenuINTV.style.setProperty('display', isINTV ? 'block' : 'none', 'important');
        if (isWD && studentMenuWD) studentMenuWD.classList.remove('d-none');
        if (isCS && studentMenuCS) studentMenuCS.classList.remove('d-none');
        if (isINTV && studentMenuINTV) studentMenuINTV.classList.remove('d-none');
    }, 50);
}