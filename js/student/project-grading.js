// Self / peer / auto grading widget for a chapter-end project. Reads its
// config (chapter_project_id, exam_id, rubric criteria) from data
// attributes on its container so the same script can serve other
// milestones later without rewriting -- built and tested against Ch9's
// "Profile App Assembly" first.
import { getLoggedInUser } from '../modules/user-session.js';

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function scoreLabel(v) {
    return ['0 - No attempt', '1 - Novice', '2 - Apprentice', '3 - Practitioner', '4 - Exemplary'][v] || v;
}

// Ch1 teaches feedback as a "Critique Sandwich": a genuine positive, then
// specific constructive criticism, then another genuine positive. Three
// separate fields (instead of one open textarea) keep reviewers honoring
// that structure instead of skipping straight to just the criticism.
function critiqueSandwichFields(prefix) {
    return `
        <div class="mb-3">
            <label class="form-label small fw-bold">Feedback: The Critique Sandwich</label>
            <p class="text-muted mb-2" style="font-size:.8rem;">From Chapter 1: open with a genuine positive, give specific and actionable criticism, then close with another genuine positive.</p>
            <label class="form-label small">👍 Positive</label>
            <textarea class="form-control form-control-sm mb-2" id="${prefix}-fb-positive1" rows="2" placeholder="What's genuinely working well?"></textarea>
            <label class="form-label small">🔧 Constructive criticism</label>
            <textarea class="form-control form-control-sm mb-2" id="${prefix}-fb-criticism" rows="2" placeholder="What's one specific, actionable thing to improve?"></textarea>
            <label class="form-label small">👍 Positive</label>
            <textarea class="form-control form-control-sm" id="${prefix}-fb-positive2" rows="2" placeholder="Close with another genuine positive."></textarea>
        </div>
    `;
}

function readCritiqueSandwich(pane, prefix) {
    const get = id => (pane.querySelector(`#${prefix}-${id}`)?.value || '').trim();
    const positive1 = get('fb-positive1');
    const criticism = get('fb-criticism');
    const positive2 = get('fb-positive2');
    if (!positive1 || !criticism || !positive2) return null;
    return `Positive: ${positive1}\n\nConstructive criticism: ${criticism}\n\nPositive: ${positive2}`;
}

// The Critique Sandwich (above) is feedback on someone ELSE's work -- it
// doesn't fit self-assessment, where the actual skill being built is
// metacognition: naming your own process and what you'd change about it,
// not just handing yourself a compliment/criticism/compliment. These two
// prompts are what the Metacognition column on the Curriculum
// Documentation page reads coverage from (see /api/public/curriculum-analytics),
// so they're required, not optional, before a self-assessment can submit.
function metacognitionFields(prefix) {
    return `
        <div class="mb-3">
            <label class="form-label small fw-bold">Reflect on your own process</label>
            <label class="form-label small">🧩 What was the hardest part of this project, and what specific strategy did you use to work through it?</label>
            <textarea class="form-control form-control-sm mb-2" id="${prefix}-meta-strategy" rows="2" placeholder="Name the actual sticking point and what you did about it -- not just 'it was hard.'"></textarea>
            <label class="form-label small">🔁 Looking back, what's one thing you'd do differently next time, and why?</label>
            <textarea class="form-control form-control-sm" id="${prefix}-meta-nextTime" rows="2" placeholder="Be specific enough that future-you could actually act on this."></textarea>
        </div>
    `;
}

function readMetacognition(pane, prefix) {
    const get = id => (pane.querySelector(`#${prefix}-${id}`)?.value || '').trim();
    const strategy = get('meta-strategy');
    const nextTime = get('meta-nextTime');
    if (!strategy || !nextTime) return null;
    return `What was hardest & how I worked through it: ${strategy}\n\nWhat I'd do differently next time: ${nextTime}`;
}

// WD chapter projects score each full-credit checklist item 0-4; this key
// sits above the rows so the numbers mean the same thing to everyone.
function scaleKey() {
    return `<div class="alert alert-light border small py-2 mb-3"><strong>Score each item:</strong>
        4 = Exemplary (done, and goes beyond) &middot; 3 = Practitioner (fully done) &middot;
        2 = Apprentice (partly done) &middot; 1 = Novice (tried, not working yet) &middot; 0 = missing.
        Use the project's Grading Rubric on this page as your guide.</div>`;
}

function criterionRow(name, crit, selectedVal) {
    const buttons = [0, 1, 2, 3, 4].map(v => `
        <button type="button" class="btn btn-sm ${Number(selectedVal) === v ? 'btn-primary' : 'btn-outline-primary'} rubric-score-btn"
                data-key="${crit.key}" data-value="${v}" title="${escapeHtml(scoreLabel(v))}">${v}</button>
    `).join('');
    const bonusBadge = crit.bonus ? `<span class="badge bg-warning text-dark ms-2">Bonus - not required</span>` : '';
    return `
        <div class="mb-3 pb-2 border-bottom" data-criterion-row="${crit.key}" data-bonus="${crit.bonus ? '1' : '0'}">
            <p class="mb-1 fw-bold small">${escapeHtml(crit.label)}${bonusBadge}</p>
            ${crit.description ? `<p class="mb-2 text-muted" style="font-size:.8rem;">${escapeHtml(crit.description)}</p>` : ''}
            <div class="btn-group" role="group" data-name="${name}">${buttons}</div>
        </div>
    `;
}

function readRubricValues(container, name) {
    const rows = container.querySelectorAll(`[data-criterion-row]`);
    const values = {};
    rows.forEach(row => {
        const active = row.querySelector(`.btn-primary[data-key]`);
        if (active) values[active.dataset.key] = Number(active.dataset.value);
    });
    return values;
}

function wireRubricButtons(container) {
    container.querySelectorAll('.rubric-score-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const row = btn.closest('[data-criterion-row]');
            row.querySelectorAll('.rubric-score-btn').forEach(b => {
                b.classList.remove('btn-primary');
                b.classList.add('btn-outline-primary');
            });
            btn.classList.remove('btn-outline-primary');
            btn.classList.add('btn-primary');
        });
    });
}

// Bonus criteria (e.g. an optional "challenge" step) are graded on top of
// the core score, not folded into the same 0-4 average -- so skipping an
// optional stretch goal can't cap a student who fully met the actual
// requirements below 100%.
const BONUS_MAX_POINTS = 10;

function averageToScore100(values, rubric) {
    const coreCriteria = rubric.filter(c => !c.bonus);
    const coreScores = coreCriteria.map(c => values[c.key]).filter(v => v !== undefined);
    if (coreScores.length === 0) return null;
    const avg = coreScores.reduce((a, b) => a + b, 0) / coreScores.length; // 0-4
    const base = Math.round((avg / 4) * 100);

    const bonusCriteria = rubric.filter(c => c.bonus);
    let bonusPoints = 0;
    bonusCriteria.forEach(c => {
        const v = values[c.key];
        if (v !== undefined) bonusPoints += (v / 4) * (BONUS_MAX_POINTS / bonusCriteria.length);
    });
    return Math.min(100, Math.round(base + bonusPoints));
}

// A failure anywhere below this point used to just return, leaving the
// page's own static "Loading grading tool..." placeholder on screen
// forever -- indistinguishable from it still being mid-load, and no
// student would ever think to reload over what looks like ordinary
// loading. Confirmed happening live 2026-09-24 (a student stuck on that
// spinner for 15+ minutes, unable to find the self/peer form at all).
// Every early-exit path now replaces it with a visible message instead.
async function initProjectGrading(container) {
    try {
        await initProjectGradingInner(container);
    } catch (e) {
        console.error('[project-grading] Failed to initialize', e);
        container.innerHTML = `<div class="card-body small p-4 text-center">
            <p class="text-danger fw-bold mb-2"><i class="fas fa-triangle-exclamation me-1"></i>This grading tool didn't load correctly.</p>
            <p class="text-muted mb-3">Try reloading the page. If it happens again, tell your teacher.</p>
            <button type="button" class="btn btn-sm btn-outline-primary" onclick="window.location.reload()">Reload Page</button>
        </div>`;
    }
}

async function initProjectGradingInner(container) {
    const chapterProjectId = container.dataset.chapterProjectId;
    const examId = container.dataset.examId;
    // CS's unit projects are self+peer only by design (Slides/Sheets
    // deliverables, no source code to scan) -- the Auto-Check tab is WD-only
    // now, not just quietly unconfigured for CS like it used to be.
    // CS unit projects and WD chapter projects (chN_milestone, 2026-11-19)
    // only post to the gradebook once there's an uploaded file AND a
    // confirmed peer review (server/lib/csProjectGate.js).
    const isWdProject = /^ch([2-8]|1[0-6])_milestone$/.test(container.dataset.examId || '');
    const isCsUnitProject = /^Unit\d+-Project$/.test(container.dataset.examId || '') || isWdProject;
    // The WD chapter projects have no auto-check (only Ch1 and Ch9 do).
    const hasAutoCheck = container.dataset.course !== 'CS' && !isWdProject;
    // "Unit4-Project" -> "Unit 4 Project", shown so a reviewer can't review
    // the wrong unit by mistake (it happened: a Unit 4 review landed on Unit 5).
    const projectLabel = container.dataset.projectLabel || (container.dataset.examId || 'project').replace(/^Unit(\d+)-Project$/, 'Unit $1 Project');
    // Where STEP 1's upload happens: the CS page's own Dropbox, or the WD
    // chapter's Guided Notebook turn-in.
    const dropboxHref = container.dataset.dropbox || '#submission-zone';
    const dropboxName = isWdProject ? 'Notebook Dropbox' : 'Dropbox above';
    const unitWord = isWdProject ? 'chapter' : 'unit';
    const PENDING_NOTE = 'Your project grade stays <strong>PENDING</strong> in the gradebook until you have <strong>uploaded your project file</strong> AND a classmate\'s <strong>peer review is confirmed</strong>. A self-assessment alone does not post a grade.';
    let rubric;
    try { rubric = JSON.parse(container.dataset.rubric); }
    catch (e) { throw new Error('Bad rubric JSON on this project page: ' + e.message); }

    const user = getLoggedInUser();
    if (!user || !user.student_id) {
        container.innerHTML = `<div class="card-body small p-4 text-center">
            <p class="text-muted mb-3">You need to be logged in to grade this project.</p>
            <button type="button" class="btn btn-sm btn-outline-primary" onclick="window.location.reload()">Reload Page</button>
        </div>`;
        return;
    }

    // CS unit projects are numbered to match the page's "do these IN ORDER"
    // box: STEP 1 is the Dropbox above this tool (teacher 2026-10-23 --
    // students kept trying to peer review before a file was turned in).
    // Until the file is uploaded, a STOP banner sends them back to Step 1.
    let uploaded = true;
    if (isCsUnitProject) {
        try {
            const g = await (await fetch(`/api/student/project-aggregate?chapter_project_id=${encodeURIComponent(chapterProjectId)}&exam_id=${encodeURIComponent(examId)}&student_id=${encodeURIComponent(user.student_id)}`)).json();
            uploaded = !!(g.gate && g.gate.uploaded);
        } catch (e) { /* the server still enforces the rule */ }
    }
    const stopBanner = isCsUnitProject && !uploaded
        ? `<div class="alert alert-danger fw-bold mb-3"><i class="fas fa-hand me-2"></i>STOP: do STEP 1 first. Upload your ${escapeHtml(projectLabel)} file in the <a href="${escapeHtml(dropboxHref)}" class="alert-link">${dropboxName}</a>. Nobody can peer review your project until it's turned in.</div>`
        : '';
    container.innerHTML = `
        <div class="card-header bg-info text-white fw-bold"><i class="fas fa-clipboard-check me-2"></i>${isCsUnitProject ? 'STEP 2: Grade the Project (only AFTER Step 1)' : `Grade the Project: Self${hasAutoCheck ? ', Peer, and Auto-Check' : ' and Peer'}`}</div>
        <div class="card-body small p-4">
            ${stopBanner}
            ${isWdProject && uploaded ? `<p class="small mb-3"><strong>STEP 1</strong> (turn in your project in the <a href="${escapeHtml(dropboxHref)}">Notebook Dropbox</a>) is done. <strong>STEP 2:</strong> grade it here, your Self-Assessment (2A) and an in-person Peer Review (2B). Your grade stays PENDING until both your file and a signed peer review are in.</p>` : ''}
            <ul class="nav nav-tabs mb-3" role="tablist">
                <li class="nav-item"><button class="nav-link active" data-tab="self" type="button">${isCsUnitProject ? 'STEP 2A: My Self-Assessment' : 'My Self-Assessment'}</button></li>
                <li class="nav-item"><button class="nav-link" data-tab="peer" type="button">${isCsUnitProject ? 'STEP 2B: Peer Review (In Person)' : 'Peer Review (In Person)'}</button></li>
                ${hasAutoCheck ? '<li class="nav-item"><button class="nav-link" data-tab="auto" type="button">Auto-Check My Code</button></li>' : ''}
                <li class="nav-item"><button class="nav-link" data-tab="results" type="button">My Results</button></li>
            </ul>
            <div data-pane="self"></div>
            <div data-pane="peer" class="d-none"></div>
            ${hasAutoCheck ? '<div data-pane="auto" class="d-none"></div>' : ''}
            <div data-pane="results" class="d-none"></div>
        </div>
    `;

    container.querySelectorAll('[data-tab]').forEach(tabBtn => {
        tabBtn.addEventListener('click', () => {
            container.querySelectorAll('[data-tab]').forEach(b => b.classList.remove('active'));
            tabBtn.classList.add('active');
            container.querySelectorAll('[data-pane]').forEach(p => p.classList.add('d-none'));
            const pane = container.querySelector(`[data-pane="${tabBtn.dataset.tab}"]`);
            pane.classList.remove('d-none');
            if (tabBtn.dataset.tab === 'results') loadResults();
        });
    });

    // --- SELF pane ---
    const selfPane = container.querySelector('[data-pane="self"]');
    selfPane.innerHTML = `
        <p class="text-muted mb-3">Rate your own work honestly against each part of the assignment. This is averaged with ${hasAutoCheck ? 'a classmate\'s review and an automatic code check' : 'a classmate\'s review'} to make your project grade.</p>
        ${isCsUnitProject ? `<div class="alert alert-warning small py-2">${PENDING_NOTE}</div>` : ''}
        ${isWdProject ? scaleKey() : ''}
        ${rubric.map(c => criterionRow('self', c)).join('')}
        ${metacognitionFields('self')}
        <button type="button" class="btn btn-primary fw-bold" id="btn-submit-self">Submit Self-Assessment</button>
        <div class="mt-2" id="self-status"></div>
    `;
    wireRubricButtons(selfPane);
    selfPane.querySelector('#btn-submit-self').addEventListener('click', async () => {
        const values = readRubricValues(selfPane, 'self');
        const score = averageToScore100(values, rubric);
        const feedback = readMetacognition(selfPane, 'self');
        const statusEl = selfPane.querySelector('#self-status');
        if (score === null) { statusEl.innerHTML = `<span class="text-danger">Rate every criterion before submitting.</span>`; return; }
        if (!feedback) { statusEl.innerHTML = `<span class="text-danger">Answer both reflection questions before submitting.</span>`; return; }
        try {
            const res = await fetch('/api/student/project-evaluation', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chapter_project_id: chapterProjectId, exam_id: examId, student_id: user.student_id, evaluator_type: 'self', score, max_score: 100, rubric_json: values, feedback })
            });
            if (!res.ok) throw new Error('Request failed');
            const out = await res.json().catch(() => ({}));
            const pending = out.aggregate && out.aggregate.grade_posted === false ? ` <span class="text-warning-emphasis">${escapeHtml(out.aggregate.pending_reason || 'Your grade is pending.')}</span>` : '';
            statusEl.innerHTML = `<span class="text-success fw-bold"><i class="fas fa-check-circle me-1"></i>Self-assessment submitted (${score}/100).</span>${pending}`;
        } catch (e) { statusEl.innerHTML = `<span class="text-danger">Couldn't save your self-assessment. Try again.</span>`; }
    });

    // --- PEER pane ---
    // In-person flow: the reviewed student stays logged in on their own
    // computer, and the reviewer (a classmate or an AS aide) sits down next
    // to them, looks at their code and live site, then identifies themselves
    // here and fills this out. So the target being graded is always the
    // logged-in student (user.student_id) -- the dropdown picks the reviewer,
    // not who to review.
    const peerPane = container.querySelector('[data-pane="peer"]');
    peerPane.innerHTML = `<p class="text-muted"><i class="fas fa-spinner fa-spin me-1"></i>Loading reviewers…</p>`;
    try {
        // CS unit projects: only classmates who have uploaded THIS project can
        // review it or be reviewed (teacher decision 2026-10-23; the server
        // enforces it too), so the list only shows them.
        const res = await fetch(`/api/student/section-classmates?section_id=${encodeURIComponent(user.section_id || '')}&exclude_student_id=${encodeURIComponent(user.student_id)}${isCsUnitProject ? `&uploaded_for=${encodeURIComponent(examId)}` : ''}`);
        let reviewers = res.ok ? await res.json() : [];
        let selfUploaded = uploaded;
        let noOneYet = isCsUnitProject && reviewers.length === 0;
        let blockedMe = isCsUnitProject && (!selfUploaded || noOneYet);
        let blockedThem = blockedMe;
        const meNotice = !isCsUnitProject ? '' : !selfUploaded
            ? `Upload your ${escapeHtml(projectLabel)} in the Dropbox first. Only a project that has been turned in can be reviewed.`
            : noOneYet ? `No classmate has turned in their ${escapeHtml(projectLabel)} yet. Only students who have completed this ${unitWord} can review it.` : '';
        const themNotice = !isCsUnitProject ? '' : !selfUploaded
            ? `You can review classmates' ${escapeHtml(projectLabel)}s after you've uploaded your own. Only students who have completed this ${unitWord} can review it.`
            : noOneYet ? `No classmate has turned in their ${escapeHtml(projectLabel)} yet, so there is nothing to review.` : '';
        const classmateOptions = reviewers.map(c => `<option value="${escapeHtml(c.student_id)}">${escapeHtml(c.first_name)} ${escapeHtml(c.last_name)}</option>`).join('');
        peerPane.innerHTML = `
            <div class="btn-group btn-group-sm mb-3 flex-wrap" role="group" aria-label="Who is being reviewed">
                <button type="button" class="btn btn-outline-primary active" data-peer-mode="me">A classmate is reviewing MY project</button>
                <button type="button" class="btn btn-outline-primary" data-peer-mode="them">I'm reviewing a CLASSMATE's project</button>
            </div>
            <p class="text-muted mb-3" data-peer-text="me">Stay logged in on your own computer. Have your reviewer sit with you, look at your work, and give you feedback out loud -- then they select their own name below and fill this out together with you. <strong>Your reviewer signs it at the bottom with their own password</strong> (or your teacher enters the daily code). You can't submit a peer review by yourself.</p>
            <p class="text-muted mb-3 d-none" data-peer-text="them">Use this on <strong>your own computer, signed in as yourself</strong>: your login confirms the review, so no password is needed. Pick whose project you're reviewing, look at their work with them, and fill this out.</p>
            <div class="alert alert-primary py-2 small d-none" data-peer-only="them"><i class="fas fa-folder-open me-1"></i>You are reviewing a classmate's <strong>${escapeHtml(projectLabel)}</strong> (the project on this page). Reviewing a different ${unitWord}? Open that ${unitWord}'s project page first.</div>
            ${meNotice ? `<div class="alert alert-warning py-2 small peer-gate-notice" data-peer-only="me">${meNotice}</div>` : ''}
            ${themNotice ? `<div class="alert alert-warning py-2 small d-none peer-gate-notice" data-peer-only="them">${themNotice}</div>` : ''}
            <div class="mb-3" data-peer-only="me">
                <label class="form-label small fw-bold" for="peer-select">Who is reviewing this project?${isCsUnitProject ? ' <span class="fw-normal text-muted">(only classmates who have turned in this project are listed)</span>' : ''}</label>
                <select class="form-select form-select-sm" id="peer-select">
                    <option value="">Select the reviewer's name…</option>
                    ${classmateOptions}
                </select>
            </div>
            <div class="mb-3 d-none" data-peer-only="them">
                <label class="form-label small fw-bold" for="peer-reviewee">Whose project are you reviewing?${isCsUnitProject ? ' <span class="fw-normal text-muted">(only classmates who have turned in this project are listed)</span>' : ''}</label>
                <select class="form-select form-select-sm" id="peer-reviewee">
                    <option value="">Select your classmate's name…</option>
                    ${classmateOptions}
                </select>
            </div>
            ${isWdProject ? scaleKey() : ''}
            ${rubric.map(c => criterionRow('peer', c)).join('')}
            ${critiqueSandwichFields('peer')}
            <div class="border rounded p-3 bg-light mb-3" data-peer-only="me">
                <label class="form-label small fw-bold mb-1" for="peer-confirm-pass" id="peer-pass-label"><i class="fas fa-signature me-1"></i>Reviewer: sign this review with YOUR password</label>
                <div class="input-group input-group-sm">
                    <input type="text" class="form-control" id="peer-confirm-pass" name="peer-sign-${Date.now()}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-lpignore="true" data-1p-ignore style="-webkit-text-security: disc;" placeholder="The reviewer types their own login password">
                    <button type="button" class="btn btn-outline-secondary" id="peer-show-pass">Show</button>
                </div>
                <div class="small text-muted mt-1">Make sure the box is empty before the reviewer types: the browser may try to fill in a saved password.</div>
                <div class="small text-muted mt-2">Reviewer can't sign in? <a href="#" id="peer-use-code">Have your teacher enter today's code instead</a>.</div>
                <input type="text" inputmode="numeric" class="form-control form-control-sm mt-2 d-none" id="peer-confirm-code" autocomplete="off" placeholder="Teacher's daily code">
            </div>
            <button type="button" class="btn btn-primary fw-bold" id="btn-submit-peer">Submit Peer Review</button>
            <div class="mt-2" id="peer-status"></div>
        `;
        wireRubricButtons(peerPane);
        let peerMode = 'me';
        peerPane.querySelectorAll('[data-peer-mode]').forEach(btn => btn.addEventListener('click', () => {
            peerMode = btn.dataset.peerMode;
            peerPane.querySelectorAll('[data-peer-mode]').forEach(b => b.classList.toggle('active', b === btn));
            peerPane.querySelectorAll('[data-peer-text]').forEach(el => el.classList.toggle('d-none', el.dataset.peerText !== peerMode));
            peerPane.querySelectorAll('[data-peer-only]').forEach(el => el.classList.toggle('d-none', el.dataset.peerOnly !== peerMode));
            peerPane.querySelector('#peer-status').innerHTML = '';
            updateSubmitLabel();
        }));
        const submitBtn = peerPane.querySelector('#btn-submit-peer');
        const revieweeSel = peerPane.querySelector('#peer-reviewee');
        function updateSubmitLabel() {
            const name = revieweeSel.selectedIndex > 0 ? revieweeSel.options[revieweeSel.selectedIndex].text.split(' ')[0] : 'your classmate';
            submitBtn.textContent = peerMode === 'them' ? `Submit review of ${name}'s ${projectLabel}` : 'Submit Peer Review';
        }
        revieweeSel.addEventListener('change', updateSubmitLabel);
        updateSubmitLabel();
        const passEl = peerPane.querySelector('#peer-confirm-pass');
        const codeEl = peerPane.querySelector('#peer-confirm-code');
        // Not a real password box: on the reviewee's computer the browser offered
        // the reviewee's saved password (or a "suggested strong password") the
        // moment the reviewer clicked it, and every signature then failed
        // (2026-10-26: a Unit 5 pair, eight refusals in a row). A plain text
        // box with masked characters is invisible to password managers.
        passEl.value = '';
        // Names the reviewer on the password box, so it's obvious whose
        // password goes there: the reviewer's, never the logged-in student's.
        const reviewerSel = peerPane.querySelector('#peer-select');
        const passLabel = peerPane.querySelector('#peer-pass-label');
        reviewerSel.addEventListener('change', () => {
            passEl.value = '';
            const who = reviewerSel.selectedIndex > 0 ? reviewerSel.options[reviewerSel.selectedIndex].text.split(' ')[0] : '';
            const me = user.first_name ? ` (not ${user.first_name}'s)` : '';
            passLabel.innerHTML = who
                ? `<i class="fas fa-signature me-1"></i>${escapeHtml(who)}: type YOUR OWN password here${escapeHtml(me)}`
                : '<i class="fas fa-signature me-1"></i>Reviewer: sign this review with YOUR password';
            passEl.placeholder = who ? `${who}'s password` : 'The reviewer types their own login password';
        });

        // The page can be opened BEFORE the project is uploaded (or before a
        // classmate uploads theirs), so a "not yet" decided at load time can be
        // stale by the time someone clicks Submit (2026-10-23: a reviewer's
        // Submit did nothing because the upload happened after the page
        // loaded). Re-check live before refusing, without wiping the form.
        async function recheckGate() {
            try {
                const g = await (await fetch(`/api/student/project-aggregate?chapter_project_id=${encodeURIComponent(chapterProjectId)}&exam_id=${encodeURIComponent(examId)}&student_id=${encodeURIComponent(user.student_id)}`)).json();
                selfUploaded = !!(g.gate && g.gate.uploaded);
                const r = await fetch(`/api/student/section-classmates?section_id=${encodeURIComponent(user.section_id || '')}&exclude_student_id=${encodeURIComponent(user.student_id)}&uploaded_for=${encodeURIComponent(examId)}`);
                if (r.ok) reviewers = await r.json();
            } catch (e) { return; }
            noOneYet = reviewers.length === 0;
            blockedMe = blockedThem = !selfUploaded || noOneYet;
            for (const sel of [reviewerSel, revieweeSel]) {
                const keep = sel.value;
                sel.innerHTML = `<option value="">${sel === reviewerSel ? "Select the reviewer's name…" : "Select your classmate's name…"}</option>`
                    + reviewers.map(c => `<option value="${escapeHtml(c.student_id)}">${escapeHtml(c.first_name)} ${escapeHtml(c.last_name)}</option>`).join('');
                if (reviewers.some(c => String(c.student_id) === keep)) sel.value = keep;
            }
            if (!blockedMe) peerPane.querySelectorAll('.peer-gate-notice').forEach(el => el.remove());
        }
        peerPane.querySelector('#peer-show-pass').addEventListener('click', (ev) => {
            const showing = passEl.style.webkitTextSecurity === 'none';
            passEl.style.webkitTextSecurity = showing ? 'disc' : 'none';
            ev.currentTarget.textContent = showing ? 'Show' : 'Hide';
        });
        peerPane.querySelector('#peer-use-code').addEventListener('click', (ev) => {
            ev.preventDefault();
            codeEl.classList.remove('d-none');
            codeEl.focus();
        });
        peerPane.querySelector('#btn-submit-peer').addEventListener('click', async () => {
            const statusEl = peerPane.querySelector('#peer-status');
            const reviewingOther = peerMode === 'them';
            if (reviewingOther ? blockedThem : blockedMe) {
                statusEl.innerHTML = `<span class="text-muted"><i class="fas fa-spinner fa-spin me-1"></i>Checking…</span>`;
                await recheckGate();
                if (reviewingOther ? blockedThem : blockedMe) {
                    statusEl.innerHTML = `<span class="text-danger fw-bold">${!selfUploaded
                        ? (reviewingOther ? `Upload your own ${escapeHtml(projectLabel)} first (STEP 1, the ${isWdProject ? 'Notebook Dropbox' : 'Dropbox'}), then you can review classmates.` : `This ${escapeHtml(projectLabel)} hasn't been uploaded yet. Do STEP 1 first: upload it in the ${dropboxName}.`)
                        : `No classmate has uploaded their ${escapeHtml(projectLabel)} yet. The reviewer has to turn in their own first.`}</span>`;
                    return;
                }
                statusEl.innerHTML = '';
            }
            const reviewerId = reviewingOther ? user.student_id : peerPane.querySelector('#peer-select').value;
            const revieweeId = reviewingOther ? peerPane.querySelector('#peer-reviewee').value : user.student_id;
            if (!reviewingOther && !reviewerId) { statusEl.innerHTML = `<span class="text-danger">Select the reviewer's name first.</span>`; return; }
            if (reviewingOther && !revieweeId) { statusEl.innerHTML = `<span class="text-danger">Select whose project you're reviewing first.</span>`; return; }
            const values = readRubricValues(peerPane, 'peer');
            const score = averageToScore100(values, rubric);
            const feedback = readCritiqueSandwich(peerPane, 'peer');
            if (score === null) { statusEl.innerHTML = `<span class="text-danger">Rate every criterion before submitting.</span>`; return; }
            if (!feedback) { statusEl.innerHTML = `<span class="text-danger">Fill in all three parts of the Critique Sandwich before submitting.</span>`; return; }
            const confirm_password = reviewingOther ? '' : passEl.value;
            const confirm_code = reviewingOther ? '' : codeEl.value.trim();
            if (!reviewingOther && !confirm_password && !confirm_code) { statusEl.innerHTML = `<span class="text-danger">Your reviewer has to sign this with their own password (or your teacher enters today's code).</span>`; return; }
            try {
                const res2 = await fetch('/api/student/project-evaluation', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ chapter_project_id: chapterProjectId, exam_id: examId, student_id: revieweeId, evaluator_student_id: reviewerId, evaluator_type: 'peer', score, max_score: 100, rubric_json: values, feedback, confirm_password, confirm_code })
                });
                const out = await res2.json().catch(() => ({}));
                passEl.value = ''; codeEl.value = '';
                if (!res2.ok) {
                    // A refused signature: say whose password it has to be, and the way that needs none.
                    const who = reviewerSel.selectedIndex > 0 ? reviewerSel.options[reviewerSel.selectedIndex].text.split(' ')[0] : 'The reviewer';
                    const otherWay = !reviewingOther && res2.status === 403 && /password/i.test(out.error || '')
                        ? `<div class="small mt-1">Check Caps Lock and try again, typing <strong>${escapeHtml(who)}'s</strong> own password. Or ${escapeHtml(who)} can submit this review from their own computer: open this page there, choose <strong>"I'm reviewing a CLASSMATE's project"</strong>, and no password is needed.</div>` : '';
                    statusEl.innerHTML = `<span class="text-danger">${escapeHtml(out.error || "Couldn't save the peer review. Try again.")}</span>${otherWay}`;
                    return;
                }
                if (reviewingOther) {
                    statusEl.innerHTML = `<span class="text-success fw-bold"><i class="fas fa-check-circle me-1"></i>Your review of your classmate's ${escapeHtml(projectLabel)} is submitted and confirmed by your login.</span>`;
                    return;
                }
                const pending = out.aggregate && out.aggregate.grade_posted === false ? ` <span class="text-warning-emphasis">${escapeHtml(out.aggregate.pending_reason || '')}</span>` : '';
                statusEl.innerHTML = `<span class="text-success fw-bold"><i class="fas fa-check-circle me-1"></i>Peer review submitted and confirmed.</span>${pending}`;
            } catch (e) { statusEl.innerHTML = `<span class="text-danger">Couldn't save the peer review. Try again.</span>`; }
        });
    } catch (e) {
        peerPane.innerHTML = `<p class="text-danger">Couldn't load the reviewer list. Try again later.</p>`;
    }

    // --- AUTO pane (WD only -- see hasAutoCheck above) ---
    if (hasAutoCheck) {
        const autoPane = container.querySelector('[data-pane="auto"]');
        autoPane.innerHTML = `
            <p class="text-muted mb-3">This scans the files you already uploaded to the Dropbox below and checks for the specific things this project requires. It's a quick sanity check, not a substitute for your teacher (or a classmate) actually reading/testing your work.</p>
            <button type="button" class="btn btn-primary fw-bold" id="btn-run-auto">Run Auto-Check</button>
            <div class="mt-3" id="auto-result"></div>
        `;
        autoPane.querySelector('#btn-run-auto').addEventListener('click', async () => {
            const resultEl = autoPane.querySelector('#auto-result');
            resultEl.innerHTML = `<i class="fas fa-spinner fa-spin me-1"></i>Scanning your uploaded files…`;
            try {
                const res = await fetch('/api/student/project-auto-grade', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ chapter_project_id: chapterProjectId, exam_id: examId, student_id: user.student_id })
                });
                const data = await res.json();
                if (!res.ok) { resultEl.innerHTML = `<span class="text-danger">${escapeHtml(data.error || 'Auto-check failed.')}</span>`; return; }
                resultEl.innerHTML = `
                    <p class="fw-bold">Auto-check score: ${data.score}/100</p>
                    <ul class="mb-0">
                        ${data.rubric.map(c => `<li>${escapeHtml(c.label)}: ${c.checksFound.length}/${c.checksLookedFor.length} found${c.checksFound.length ? ' (' + escapeHtml(c.checksFound.join(', ')) + ')' : ''}</li>`).join('')}
                    </ul>
                `;
            } catch (e) { resultEl.innerHTML = `<span class="text-danger">Couldn't run the auto-check. Try again.</span>`; }
        });
    }

    // --- RESULTS pane ---
    const resultsPane = container.querySelector('[data-pane="results"]');
    async function loadResults() {
        resultsPane.innerHTML = `<i class="fas fa-spinner fa-spin me-1"></i>Loading…`;
        try {
            const res = await fetch(`/api/student/project-aggregate?chapter_project_id=${encodeURIComponent(chapterProjectId)}&exam_id=${encodeURIComponent(examId)}&student_id=${encodeURIComponent(user.student_id)}`);
            const data = await res.json();
            const agg = data.aggregate;
            const evaluations = data.evaluations || [];
            const gate = data.gate;
            const gateHtml = gate ? (gate.posted
                ? `<div class="alert alert-success small py-2"><i class="fas fa-check-circle me-1"></i>Your project grade is posted in the gradebook.</div>`
                : `<div class="alert alert-warning small py-2"><strong>Gradebook: PENDING.</strong> Still needed: ${[!gate.uploaded && 'upload your project file in the Dropbox', !gate.peer_reviewed && 'a confirmed peer review'].filter(Boolean).join(' and ') || 'nothing; your teacher will check it'}.</div>`) : '';
            if (!agg) { resultsPane.innerHTML = `${gateHtml}<p class="text-muted">No self-assessment, peer review, or auto-check has been submitted for you yet.</p>`; return; }
            const fmt = v => (v === null || v === undefined) ? '<span class="text-muted">not yet submitted</span>' : `${Number(v).toFixed(0)}/100`;
            const peerReviews = evaluations.filter(e => e.evaluator_type === 'peer');
            const peerReviewsHtml = peerReviews.length ? `
                <p class="fw-bold mb-2 mt-3">Who reviewed your project</p>
                ${peerReviews.map(e => `
                    <div class="mb-2 pb-2 border-bottom">
                        <p class="mb-1"><strong>${escapeHtml(e.evaluator_first_name || '')} ${escapeHtml(e.evaluator_last_name || '')}</strong> &mdash; ${Number(e.score).toFixed(0)}/100</p>
                        ${e.feedback ? `<p class="text-muted mb-0" style="font-size:.8rem; white-space:pre-wrap;">${escapeHtml(e.feedback)}</p>` : ''}
                    </div>
                `).join('')}
            ` : '';
            resultsPane.innerHTML = `
                ${gateHtml}
                <table class="table table-sm">
                    <tbody>
                        <tr><th>Self-assessment</th><td>${fmt(agg.self_score)}</td></tr>
                        <tr><th>Peer review (avg)</th><td>${fmt(agg.peer_score)}</td></tr>
                        ${hasAutoCheck ? `<tr><th>Auto-check</th><td>${fmt(agg.auto_score)}</td></tr>` : ''}
                        <tr class="table-primary"><th>Current grade average</th><td class="fw-bold">${Number(agg.aggregate_score).toFixed(0)}/${agg.max_score != null ? Number(agg.max_score).toFixed(0) : 100}</td></tr>
                    </tbody>
                </table>
                <p class="text-muted mb-0" style="font-size:.8rem;">${agg.status === 'complete' ? `All ${hasAutoCheck ? 'three' : 'two'} components are in.` : 'Still averaging in whatever\'s submitted so far -- your grade updates automatically as more comes in.'} Your teacher can still adjust this grade manually at any time.</p>
                ${peerReviewsHtml}
            `;
        } catch (e) { resultsPane.innerHTML = `<p class="text-danger">Couldn't load your results.</p>`; }
    }
}

document.querySelectorAll('[data-chapter-project-id]').forEach(initProjectGrading);

// The Guided Notebook mounts this same panel under a chapter project's Turn In box
// (js/student/guided-notebook.js, teacher 2026-12-01), so it needs to call it directly.
export { initProjectGrading };

// A file just went in through this page's Dropbox (js/assignment-uploader.js):
// redraw the grading tool for that project so the STOP banner clears and the
// peer review opens up without a page reload.
window.addEventListener('assignment-uploaded', (e) => {
    document.querySelectorAll('[data-chapter-project-id]').forEach(c => {
        if (c.dataset.examId === e.detail?.examId) initProjectGrading(c);
    });
});
