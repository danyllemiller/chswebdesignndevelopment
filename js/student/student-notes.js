/**
 * CHS Web Design - Digital Notebook Controller (MariaDB)
 * ---------------------------------------------------------------------
 * Dedicated controller for the student-notes.html page.
 * Handles the rich text editor and note sidebar.
 * Uses MariaDB API endpoints only.
 */

// A student reported notes she'd written no longer being there, with zero
// trace of a save attempt (successful or failed) anywhere in the server
// logs -- meaning whatever went wrong happened entirely client-side,
// invisible to the server. Same diagnostic pattern already used in
// js/student/timeclock.js: report any error, caught or not, straight to
// the server logs so a real failure is actually visible next time instead
// of requiring guesswork.
function logNotesError(context, err) {
    try {
        fetch('/api/client-error-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: err && err.message ? err.message : String(err),
                stack: err && err.stack ? err.stack : null,
                url: window.location.href,
                student_id: (typeof getActiveUserId === 'function' ? getActiveUserId() : null),
                context,
                userAgent: navigator.userAgent,
                timestamp: new Date().toISOString()
            })
        }).catch(() => {});
    } catch (e) { /* logging must never itself break the notebook */ }
}

window.addEventListener('error', (ev) => {
    logNotesError('window.onerror', ev.error || { message: ev.message });
});
window.addEventListener('unhandledrejection', (ev) => {
    logNotesError('window.onunhandledrejection', ev.reason);
});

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

let currentChapterTab = "1: Developer's World";
let currentStudentData = null;
let allNotes = [];
let activeNoteId = null;
let autoSaveTimer = null;
// Autosave state (see the Autosave section below).
const AUTOSAVE_MS = 2000;
let editorSeq = 0;            // bumps whenever the editor shows a different entry
let dirty = false;            // the editor has changes the server doesn't have
let saveQueue = Promise.resolve();
const idForSeq = new Map();   // editorSeq -> the id the server gave that entry

const LAST_CHAPTER_KEY = 'notebookLastChapter';

const dom = {
    list: document.getElementById('note-list'),
    form: document.getElementById('note-form'),
    title: document.getElementById('note-title'),
    content: document.getElementById('note-content'),
    preview: document.getElementById('preview-frame'),
    count: document.getElementById('note-count')
};

function getLocalSessionUser() {
    try { return JSON.parse(localStorage.getItem('user') || 'null'); } catch { return null; }
}

function getActiveUserId() {
    const localUser = getLocalSessionUser();
    return (
        localUser?.student_id ||
        localUser?.studentId ||
        currentStudentData?.student_id ||
        currentStudentData?.studentId ||
        currentStudentData?.userId ||
        null
    );
}

function getCurrentChapterSelection() {
    const activeBtn = document.querySelector('.chapter-tab-btn.active');
    return activeBtn?.dataset?.chapter || activeBtn?.textContent?.trim() || currentChapterTab || "1: Developer's World";
}

function chapterLabelFromId(chapterId) {
    const units = getUnitLabels();
    const idx = Number(chapterId) - 1;
    return units[idx] || `Chapter ${chapterId}`;
}

function chapterIdFromLabel(label) {
    const n = Number(String(label || '').split(':')[0]);
    return Number.isInteger(n) && n > 0 ? n : 1;
}

function getUnitLabels() {
    return [
        "1: Developer's World", "2: The \"Rules\"", "3: The Blueprint", "4: UI/UX Design",
        "5: The \"Bones\"", "6: The \"Clothes\"", "7: Advanced Layout", "8: Sights & Sounds",
        "9: The \"Brains\"", "10: Advanced JavaScript", "11: The Cloud", "12: The \"Manager\"",
        "13: The \"Network\"", "14: The \"Brain\"", "15: The Future", "16: The \"Launch\"",
        // WD2's non-chapter units -- stored as chapter_id 17-20, shown without the number (20 = Advanced HTML, spring 2027)
        "17: Boot Camp", "18: EOP Review & Exam", "19: Agency Studio", "20: Advanced HTML"
    ];
}

// Ensure chapter tabs render immediately on page load
function ensureNotebookUIBootstrapped() {
    const tabsContainer = document.getElementById('chapterTabsContainer');
    if (!tabsContainer) return;
    const hasPlaceholder = /Syncing course roadmap/i.test(tabsContainer.textContent || "");
    if (hasPlaceholder || tabsContainer.children.length <= 1) {
        initNotebookUI();
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(ensureNotebookUIBootstrapped, 0));
} else {
    setTimeout(ensureNotebookUIBootstrapped, 0);
}

// Stop form refresh on Save
if (dom.form) {
    dom.form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            const didSave = await saveNoteData();
            if (!didSave) return;

            const saveBtn = document.getElementById('btn-save');
            if (saveBtn) {
                const originalHtml = saveBtn.innerHTML;
                saveBtn.innerHTML = '<i class="fas fa-check me-2"></i>Saved!';
                saveBtn.classList.replace('btn-success', 'btn-primary');
                setTimeout(() => {
                    saveBtn.innerHTML = originalHtml;
                    saveBtn.classList.replace('btn-primary', 'btn-success');
                }, 2000);
            }
        } catch (err) {
            console.error("Save failed:", err);
            logNotesError('note-form submit', err);
            // A 401 means the server no longer recognizes this login (e.g. a
            // session from before a server switch) -- retrying will never
            // work, so say exactly what fixes it instead of "try again".
            if (err?.status === 401) {
                alert("Your login has expired, so this note was NOT saved.\n\n1. Select all your note text and copy it (Ctrl+A, then Ctrl+C).\n2. Log out and log back in.\n3. Paste your note back in and click Save.");
            } else {
                alert("Unable to save right now. Please try again.");
            }
        }
    });
}

if (dom.title) dom.title.addEventListener('input', triggerAutoSave);
const categorySelect = document.getElementById('note-category');
if (categorySelect) categorySelect.addEventListener('change', triggerAutoSave);

function extractAutoTitle(htmlString, titleElement, defaultTitleString) {
    if (!titleElement) return;
    const current = titleElement.value.trim();
    const isDefault = current === '' || current === defaultTitleString || current === 'New Entry Title' || current.startsWith('Note: ');
    if (isDefault) {
        const parser = new DOMParser();
        const parsed = parser.parseFromString(htmlString, 'text/html');
        const heading = parsed.querySelector('h1, h2, h3, h4');
        if (heading && heading.textContent.trim()) {
            titleElement.value = heading.textContent.trim().substring(0, 80);
        } else if (current === '' || current === defaultTitleString || current === 'New Entry Title') {
            const now = new Date();
            titleElement.value = "Note: " + now.toLocaleDateString() + " " + now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }
    }
}

// Initialization (MariaDB/session based)
async function initializeNotebook() {
    try {
        const localUser = getLocalSessionUser();
        currentStudentData = localUser || {};
            if (typeof setupToolbars !== 'undefined' && typeof setupTemplatesAndHTML !== 'undefined') {
                initNotebookUI();
            } else {
                console.warn('Notebook helpers unavailable; delaying setup until toolbar functions are initialized.');
                setTimeout(initNotebookUI, 50);
            }
        await fetchNotes(true);
    } catch (e) {
        console.error("Notebook Init Error:", e);
        showEmptyState();
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeNotebook);
} else {
    initializeNotebook();
}

function initNotebookUI() {
    const tabsContainer = document.getElementById('chapterTabsContainer');
    const units = getUnitLabels();

    // Restore whatever chapter the student was last viewing -- without this, every
    // refresh silently reset the tab back to Chapter 1, so notes saved under any
    // other chapter looked like they'd vanished (they were just on a hidden tab).
    const savedChapter = localStorage.getItem(LAST_CHAPTER_KEY);
    const restoredChapter = units.includes(savedChapter) ? savedChapter : units[0];

    if (tabsContainer) {
        const ordered = TAB_ORDER.map(id => units[id - 1]).filter(Boolean);
        tabsContainer.innerHTML = ordered.map((ch) =>
            `<button class="chapter-tab-btn ${ch === restoredChapter ? 'active' : ''}" data-chapter="${ch.replace(/"/g, '&quot;')}">${tabText(ch)}</button>`
        ).join('');
    }

    currentChapterTab = restoredChapter;
    const activeBtn = document.querySelector(`.chapter-tab-btn[data-chapter="${restoredChapter.replace(/"/g, '\\"')}"]`) || document.querySelector('.chapter-tab-btn[data-chapter]');
    if (activeBtn) {
        document.querySelectorAll('.chapter-tab-btn').forEach(b => b.classList.remove('active'));
        activeBtn.classList.add('active');
        currentChapterTab = activeBtn.dataset.chapter || restoredChapter;
    }

    const listTitle = document.getElementById('list-chapter-title');
    if (listTitle) listTitle.innerText = tabText(currentChapterTab);

    setupToolbars();
    setupTemplatesAndHTML();
    applyCourseTabs();
}

// What a tab SAYS. The label's leading number is the internal chapter id (it is how notes are saved),
// so the display number comes from js/wd-chapters.js (new 8 + 8 order, 12/2026; 20 = Advanced HTML = Ch 9).
function tabText(label) {
    const id = chapterIdFromLabel(label);
    if (id >= 17 && id <= 19) return String(label).replace(/^\d+: /, '');
    const c = globalThis.WD_CHAPTERS && globalThis.WD_CHAPTERS.fromId(id);
    if (!c) return String(label).replace(/^20: /, '');
    return `${c.num}: ${c.short}${c.part ? ` (${c.partTitle.split(': ')[1]})` : ''}`;
}
// Tab order = the new chapter order (internal ids), with WD2's Boot Camp first and EOP/Agency Studio last.
const TAB_ORDER = [1, 2, 3, 4, 5, 6, 8, 9, 17, 20, 7, 10, 11, 12, 13, 16, 14, 15, 18, 19];

// Only the student's own course's tabs: Web Design 1 = Chapters 1-8 (internal 1-6, 8, 9); Web
// Design 2 = Boot Camp, 9-16 (internal 20, 7, 10-13, 16, 14, 15), EOP, Agency Studio. Any tab that already
// holds the student's notes or guided-notebook work stays visible, so
// nothing a student wrote is ever hidden. Staff see everything.
const COURSE_TABS = { wd1: [1, 2, 3, 4, 5, 6, 8, 9], wd2: [17, 20, 7, 10, 11, 12, 13, 16, 14, 15, 18, 19] };
async function applyCourseTabs() {
    const userId = getActiveUserId();
    const tabsContainer = document.getElementById('chapterTabsContainer');
    if (!userId || !tabsContainer) return;
    let info;
    try {
        const res = await fetch(`/api/student/notebook-tabs?student_id=${encodeURIComponent(userId)}`);
        if (!res.ok) return;
        info = await res.json();
    } catch (e) { return; }
    if (info.staff || !info.courses || !info.courses.length) return;
    const order = [];
    info.courses.forEach(c => (COURSE_TABS[c] || []).forEach(n => { if (!order.includes(n)) order.push(n); }));
    if (!order.length) return;
    (info.used || []).forEach(n => { if (!order.includes(n)) order.push(n); });
    const buttons = [...tabsContainer.querySelectorAll('.chapter-tab-btn')];
    const byId = new Map(buttons.map(b => [chapterIdFromLabel(b.dataset.chapter), b]));
    buttons.forEach(b => { if (!order.includes(chapterIdFromLabel(b.dataset.chapter))) b.remove(); });
    order.forEach(n => { const b = byId.get(n); if (b) tabsContainer.appendChild(b); });
    if (!tabsContainer.querySelector('.chapter-tab-btn.active')) {
        const first = tabsContainer.querySelector('.chapter-tab-btn');
        if (first) first.click();
    }
}

function showEmptyState() {
    if (dom.form) dom.form.classList.add('d-none');
    let empty = document.getElementById('notebook-empty-state');
    if (!empty) {
        empty = document.createElement('div');
        empty.id = 'notebook-empty-state';
        empty.className = 'text-center p-5 text-muted bg-white mt-5 shadow-sm border rounded';
        empty.innerHTML = `
            <i class="fas fa-edit fa-3x mb-3 opacity-25 text-primary"></i>
            <h5 class="fw-bold text-dark mt-2">No note selected yet</h5>
            <p class="small text-muted mb-1">Click <span class="text-primary fw-bold" style="cursor: pointer; text-decoration: underline;" id="empty-state-new-btn">Create New Entry</span> to begin.</p>
            <p class="small text-muted mb-0">Then enter a real title in <strong>Entry Title</strong> (example: <em>What are we learning today?</em>).</p>
        `;
        if (dom.form && dom.form.parentNode) dom.form.parentNode.appendChild(empty);

        const btn = document.getElementById('empty-state-new-btn');
        if (btn) btn.onclick = () => window.prepareNewNote();
    }
    if (empty) empty.classList.remove('d-none');
}

function hideEmptyState() {
    if (dom.form) dom.form.classList.remove('d-none');
    const empty = document.getElementById('notebook-empty-state');
    if (empty) empty.classList.add('d-none');
}

window.prepareNewNote = function() {
    if (!leaveEditorOk()) return;
    editorSeq++;
    setSaveStatus('Type a title, then your notes. It saves on its own.');
    activeNoteId = null;
    if (dom.form) dom.form.reset();
    if (dom.content) dom.content.value = `<h2></h2><p>Start writing your notes here...</p>`;
    if (dom.title) dom.title.value = ``;

    hideEmptyState();
    updatePreview();
    renderNoteList();

    setTimeout(() => {
        if (dom.title) {
            dom.title.focus();
            dom.title.setSelectionRange(dom.title.value.length, dom.title.value.length);
            return;
        }
        if (dom.preview?.contentWindow) {
            dom.preview.contentWindow.document.body.focus();
        }
    }, 150);
};
window.addEventListener('prepareNewNote', window.prepareNewNote);

function renderNoteList() {
    // Match on chapter number, not the full label -- labels with quotes in
    // them ('2: The "Rules"') have been mangled in data-chapter before, which
    // made every saved note in those chapters vanish from this list.
    const currentChapterId = chapterIdFromLabel(currentChapterTab);
    const filtered = allNotes.filter(n => chapterIdFromLabel(n.chapter) === currentChapterId);
    if (dom.count) dom.count.innerText = filtered.length;
    if (filtered.length === 0) {
        if (dom.list) dom.list.innerHTML = `<li class="list-group-item p-4 text-center text-muted"><i class="fas fa-book-open mb-2 fs-3 opacity-50"></i><p class="small fw-bold mb-0">No notes in this unit.</p></li>`;
        return;
    }

    if (dom.list) {
        dom.list.innerHTML = filtered.map(note => {
            const badge = note.category === 'Worksheet' ? 'bg-success' : (note.category === 'Do Now' ? 'bg-danger' : 'bg-primary');
            return `
            <li class="list-group-item note-list-item ${note.id === activeNoteId ? 'active shadow-sm' : ''} p-3 border-start-0 border-end-0" data-id="${note.id}" style="cursor:pointer; transition: background-color 0.2s;">
                <div class="d-flex justify-content-between align-items-start mb-2">
                    <strong class="text-truncate d-block text-dark pe-2" style="max-width: 85%; font-size: 1.05rem;">${note.title}</strong>
                    <button type="button" class="btn btn-sm text-danger p-0 delete-note-btn opacity-75 hover-opacity-100" data-id="${note.id}" title="Permanently Delete">
                        <i class="fas fa-trash-alt"></i>
                    </button>
                </div>
                <div class="d-flex justify-content-between align-items-center">
                    <span class="badge ${badge}">${note.category}</span>
                    <small class="text-muted fw-bold" style="font-size: 0.75rem;">${new Date(note.timestamp).toLocaleDateString()}</small>
                </div>
            </li>`;
        }).join('');
    }
}

async function fetchNotes(autoOpenMostRecent = false) {
    const userId = getActiveUserId();
    if (!userId) {
        console.warn("fetchNotes skipped: student id not available yet.");
        showEmptyState();
        return;
    }

    try {
        const chapterNumber = chapterIdFromLabel(currentChapterTab);
        const response = await fetch(`/api/student/notebook?student_id=${encodeURIComponent(userId)}&chapter_id=${chapterNumber}`);
        if (!response.ok) throw new Error(`Fetch notes failed with status ${response.status}`);
        const payload = await response.json();

        allNotes = (payload.entries || []).map((n) => ({
            id: String(n.id),
            title: n.title || 'Untitled Note',
            chapter: chapterLabelFromId(n.chapter_id || chapterNumber),
            category: n.category || 'Notes',
            content: n.content || '',
            timestamp: n.timestamp || Date.now()
        })).sort((a, b) => b.timestamp - a.timestamp);

        renderNoteList();

        const currentNote = allNotes.find(n => n.id === activeNoteId && chapterIdFromLabel(n.chapter) === chapterIdFromLabel(currentChapterTab));
        if (!currentNote && activeNoteId !== null) {
            activeNoteId = null;
            showEmptyState();
        } else if (activeNoteId === null) {
            // On a fresh page load, reopen the most recently edited note in the
            // restored chapter instead of showing "no note selected" -- that blank
            // state is exactly what made saved notes look like they'd disappeared.
            if (autoOpenMostRecent && allNotes.length > 0) {
                openNote(allNotes[0]);
            } else {
                showEmptyState();
            }
        }
    } catch (err) {
        console.warn("Notebook read unavailable, showing empty state.", err);
        allNotes = [];
        renderNoteList();
        showEmptyState();
    }
}

window.syncFromIframe = function(htmlContent) {
    if (dom.content) {
        if (htmlContent === dom.content.value) return;
        dom.content.value = htmlContent;
        extractAutoTitle(htmlContent, dom.title, 'New Entry Title');
        triggerAutoSave();
    }
};

function updatePreview() {
    if (!dom.preview || !dom.content) return;
    // Pasted screenshots: native contentEditable paste already inserts them
    // as a bare <img>, so no custom paste handling is needed for that part.
    // Resizing does NOT work reliably with CSS `resize` applied directly to
    // an <img> -- it's a replaced element and support for a drag handle on
    // it is inconsistent across browsers (confirmed live: handle rendered,
    // dragging did nothing). The standard, reliable fix is to resize a
    // plain wrapper element instead and stretch the image to fill it, so
    // every bare <img> (freshly pasted, or already-saved from before this
    // fix) gets auto-wrapped in a <span class="nb-img-wrap"> on load. The
    // wrap-text toggle and the ResizeObserver (which calls sync() after a
    // drag-resize, since the native handle doesn't fire an input event on
    // its own) both act on that wrapper, not the image.
    const imgCss = `.nb-img-wrap{display:inline-block;resize:both;overflow:hidden;cursor:pointer;vertical-align:top;max-width:100%;}.nb-img-wrap img{width:100%;height:100%;display:block;}.nb-img-wrap.nb-img-selected{outline:2px solid #3b82f6;outline-offset:2px;}#nb-img-toolbar{position:absolute;display:none;gap:2px;background:#1f2937;border-radius:6px;padding:4px;box-shadow:0 4px 12px rgba(0,0,0,.25);z-index:9999;font-family:sans-serif;}#nb-img-toolbar button{background:none;border:none;color:#fff;font-size:11px;padding:4px 8px;cursor:pointer;border-radius:4px;white-space:nowrap;}#nb-img-toolbar button:hover,#nb-img-toolbar button.active{background:#3b82f6;}`;
    const imgJs = `var nbRO=window.ResizeObserver?new ResizeObserver(function(){sync();}):null;function nbWrapImg(img){if(img.parentElement&&img.parentElement.classList&&img.parentElement.classList.contains('nb-img-wrap'))return;var rect=img.getBoundingClientRect();var w=img.style.width||(rect.width?Math.round(rect.width)+'px':'300px');var h=img.style.height||(rect.height?Math.round(rect.height)+'px':'225px');var wrap=document.createElement('span');wrap.className='nb-img-wrap';wrap.style.width=w;wrap.style.height=h;if(img.style.float==='left'||img.style.float==='right'){wrap.style.float=img.style.float;if(img.style.margin)wrap.style.margin=img.style.margin;}img.parentNode.insertBefore(wrap,img);wrap.appendChild(img);img.removeAttribute('style');}function nbProcessImages(){document.querySelectorAll('img').forEach(nbWrapImg);if(nbRO)document.querySelectorAll('.nb-img-wrap').forEach(function(w){nbRO.observe(w);});}nbProcessImages();new MutationObserver(nbProcessImages).observe(document.body,{childList:true,subtree:true});var nbToolbar,nbSelectedWrap=null;function nbEnsureToolbar(){if(nbToolbar)return nbToolbar;nbToolbar=document.createElement('div');nbToolbar.id='nb-img-toolbar';nbToolbar.innerHTML='<button data-wrap="none">No Wrap</button><button data-wrap="left">Wrap Left</button><button data-wrap="right">Wrap Right</button>';document.body.appendChild(nbToolbar);nbToolbar.addEventListener('mousedown',function(e){e.preventDefault();});nbToolbar.addEventListener('click',function(e){var btn=e.target.closest('button');if(!btn||!nbSelectedWrap)return;var mode=btn.dataset.wrap;if(mode==='left'){nbSelectedWrap.style.float='left';nbSelectedWrap.style.margin='4px 16px 8px 0';}else if(mode==='right'){nbSelectedWrap.style.float='right';nbSelectedWrap.style.margin='4px 0 8px 16px';}else{nbSelectedWrap.style.float='none';nbSelectedWrap.style.margin='8px 0';}nbHighlightToolbar();sync();});return nbToolbar;}function nbHighlightToolbar(){if(!nbToolbar||!nbSelectedWrap)return;var mode=nbSelectedWrap.style.float==='left'?'left':(nbSelectedWrap.style.float==='right'?'right':'none');Array.prototype.forEach.call(nbToolbar.querySelectorAll('button'),function(b){b.classList.toggle('active',b.dataset.wrap===mode);});}function nbPositionToolbar(wrap){var t=nbEnsureToolbar();var r=wrap.getBoundingClientRect();t.style.left=(r.left+window.scrollX)+'px';t.style.top=(r.top+window.scrollY-34)+'px';t.style.display='flex';nbHighlightToolbar();}document.addEventListener('click',function(e){var wrap=e.target.closest('.nb-img-wrap');if(wrap){if(nbSelectedWrap)nbSelectedWrap.classList.remove('nb-img-selected');nbSelectedWrap=wrap;wrap.classList.add('nb-img-selected');nbPositionToolbar(wrap);}else if(!e.target.closest('#nb-img-toolbar')){if(nbSelectedWrap)nbSelectedWrap.classList.remove('nb-img-selected');nbSelectedWrap=null;if(nbToolbar)nbToolbar.style.display='none';}});`;
    const src = `<!DOCTYPE html><html><head><style>:root{--primary:#000099;--secondary:#cfe1f0;--accent:var(--tertiary-color,#E07A5F);}body{font-family:sans-serif;padding:25px;color:#333;line-height:1.6;}h2,h3,h4{color:var(--primary);border-bottom:2px solid var(--secondary);padding-bottom:5px;margin-top:0;}.donow{background:#fffcf0;border-left:5px solid #ffc107;padding:15px;margin:15px 0;border-radius:4px;}.worksheet{font-family:monospace;background:#f8f9fa;padding:15px;border:1px solid #ddd;}.notebook-table{border-collapse:collapse;width:100%;margin:12px 0;}.notebook-table th,.notebook-table td{border:1px solid #b9c2cc;padding:8px 10px;text-align:left;}.notebook-table th{background:var(--secondary);color:#1a1a1a;}.notebook-table tr:nth-child(even) td{background:#f7f9fb;}${imgCss}</style><script>function sync(){if(window.parent && window.parent.syncFromIframe){window.parent.syncFromIframe(document.body.innerHTML);}}document.addEventListener('keydown',function(e){if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();document.execCommand('undo');sync();}});${imgJs}</script></head><body contenteditable="true" oninput="sync()">${dom.content.value}</body></html>`;
    dom.preview.srcdoc = src;
}

let titleTooltipInstance = null;
function showTitleTooltip(message) {
    if (!dom.title) return;
    if (typeof bootstrap === 'undefined') {
        alert(message);
        return;
    }
    if (titleTooltipInstance) {
        titleTooltipInstance.dispose();
        titleTooltipInstance = null;
    }
    titleTooltipInstance = new bootstrap.Tooltip(dom.title, { title: message, trigger: 'manual', placement: 'top' });
    titleTooltipInstance.show();
    dom.title.classList.add('is-invalid');
    dom.title.focus();
    setTimeout(() => {
        if (titleTooltipInstance) titleTooltipInstance.hide();
        dom.title?.classList.remove('is-invalid');
    }, 3000);
}
if (dom.title) {
    dom.title.addEventListener('input', () => {
        dom.title.classList.remove('is-invalid');
        if (titleTooltipInstance) titleTooltipInstance.hide();
    });
}

// ---------- Autosave ----------
// Entries save on their own about 2 seconds after typing stops (site report
// #6, 2026-12-01: the page said "Autosave status: Ready" and "saved
// automatically", but autosave had been switched off since the start, so an
// entry typed without clicking Save was gone after a refresh). Saves run one
// at a time and a new entry's later saves reuse the id its first save got, so
// typing never makes duplicate rows (the old "write storm" worry). A brand-new
// entry still needs its own title first, the same rule as the Save button.
// (Its state lives up top with autoSaveTimer: the page's start-up code runs
// before this point, so it must already exist.)

function setSaveStatus(text, cls) {
    const el = document.getElementById('notes-save-status');
    if (el) { el.textContent = text; el.className = 'fw-bold ' + (cls || 'text-muted'); }
}
function isPlaceholderTitle(t) { return t === 'New Entry Title' || t.startsWith('Note: '); }
function savedAt() { return `Saved ✓ ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; }

function snapshotEditor() {
    return {
        seq: editorSeq,
        id: activeNoteId || null,
        student_id: getActiveUserId(),
        chapter_id: chapterIdFromLabel(getCurrentChapterSelection()),
        title: (dom.title?.value || '').trim(),
        category: document.getElementById('note-category')?.value || 'Notes',
        content: dom.content ? dom.content.value : ''
    };
}
function snapshotProblem(snap) {
    if (!snap.student_id) return 'Still connecting your account…';
    if (!snap.title) return 'Not saved yet: type a title above.';
    if (!snap.id && !idForSeq.get(snap.seq) && isPlaceholderTitle(snap.title)) return 'Not saved yet: give this entry its own title above.';
    return null;
}
function payloadOf(snap) {
    return {
        id: snap.id || idForSeq.get(snap.seq) || null, student_id: snap.student_id, chapter_id: snap.chapter_id,
        title: snap.title, category: snap.category, content: snap.content
    };
}

// The sidebar list, updated in place (no reload, which could blank the editor).
function upsertLocalNote(snap, id) {
    const fields = { title: snap.title, category: snap.category, content: snap.content, timestamp: Date.now(), chapter: chapterLabelFromId(snap.chapter_id) };
    const note = allNotes.find(n => n.id === id);
    if (note) Object.assign(note, fields);
    else if (snap.chapter_id === chapterIdFromLabel(currentChapterTab)) allNotes.unshift({ id, ...fields });
    else return;
    allNotes.sort((a, b) => b.timestamp - a.timestamp);
    renderNoteList();
}

function queueSave(snap) {
    const run = saveQueue.then(async () => {
        const body = payloadOf(snap);
        const response = await fetch('/api/student/notebook/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!response.ok) {
            const err = new Error(`Save failed with status ${response.status}`);
            err.status = response.status;
            throw err;
        }
        const result = await response.json();
        const id = String(result?.id || body.id || '');
        if (!id) return null;
        idForSeq.set(snap.seq, id);
        if (snap.seq === editorSeq && !activeNoteId) activeNoteId = id;
        upsertLocalNote(snap, id);
        return id;
    });
    saveQueue = run.catch(() => {}); // one failed save doesn't block the next
    return run;
}

function saveErrorText(err) {
    return err?.status === 401
        ? 'NOT saved: your login expired. Copy your note (Ctrl+A, Ctrl+C), log out and back in, then paste it back.'
        : 'NOT saved: check your connection. It tries again when you type, or click Save.';
}

async function autoSaveNow() {
    if (!dirty) return;
    const snap = snapshotEditor();
    const problem = snapshotProblem(snap);
    if (problem) { setSaveStatus(problem, 'text-danger'); return; }
    dirty = false;
    setSaveStatus('Saving…');
    try {
        await queueSave(snap);
        if (snap.seq === editorSeq && !dirty) setSaveStatus(savedAt(), 'text-success');
    } catch (err) {
        if (snap.seq === editorSeq) { dirty = true; setSaveStatus(saveErrorText(err), 'text-danger'); }
        logNotesError('autosave', err);
    }
}

function triggerAutoSave() {
    dirty = true;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    const problem = snapshotProblem(snapshotEditor());
    setSaveStatus(problem || 'Saving…', problem ? 'text-danger' : 'text-muted');
    autoSaveTimer = setTimeout(() => { autoSaveTimer = null; autoSaveNow(); }, AUTOSAVE_MS);
}

// Before the editor shows something else (another entry, a new one, another
// chapter): save what's there now. Returns false if the student would lose an
// entry that can't be saved (no title) and chose to keep it open.
function leaveEditorOk() {
    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    if (!dirty) return true;
    const snap = snapshotEditor();
    if (snapshotProblem(snap)) {
        if (!confirm('This entry has no title yet, so it isn\'t saved.\n\nOK = throw it away\nCancel = stay and give it a title')) return false;
        dirty = false;
        return true;
    }
    dirty = false;
    queueSave(snap).catch(err => { logNotesError('save before switching', err); alert('Your last changes could not be saved. Check your connection.'); });
    return true;
}

// Closing the tab or refreshing: send the last changes on the way out, or ask
// first when they can't be saved (no title yet).
window.addEventListener('beforeunload', (e) => {
    if (!dirty) return;
    const snap = snapshotEditor();
    if (!snapshotProblem(snap) && navigator.sendBeacon) {
        navigator.sendBeacon('/api/student/notebook/save', new Blob([JSON.stringify(payloadOf(snap))], { type: 'application/json' }));
        return;
    }
    e.preventDefault();
    e.returnValue = '';
});
// A Chromebook lid closing or switching tabs: save right away.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && dirty) {
        if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
        autoSaveNow();
    }
});

// The Save button: same path as autosave, with the title rules spelled out.
async function saveNoteData() {
    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    const snap = snapshotEditor();
    if (!snap.student_id) {
        alert("Still connecting your account. Please wait a moment and try Save again.");
        return false;
    }
    if (!snap.title) {
        showTitleTooltip("Please enter a title before saving.");
        return false;
    }
    if (!snap.id && !idForSeq.get(snap.seq) && isPlaceholderTitle(snap.title)) {
        showTitleTooltip("Give this note an original title before saving.");
        return false;
    }
    currentChapterTab = getCurrentChapterSelection();
    dirty = false;
    setSaveStatus('Saving…');
    try {
        await queueSave(snap);
    } catch (err) {
        dirty = true;
        setSaveStatus(saveErrorText(err), 'text-danger');
        throw err;
    }
    hideEmptyState();
    if (snap.seq === editorSeq && !dirty) setSaveStatus(savedAt(), 'text-success');
    return true;
}

function setupToolbars() {
    if (document.getElementById('rich-text-toolbar')) return;
    const rt = document.createElement('div');
    rt.id = 'rich-text-toolbar';
    rt.className = 'd-flex flex-wrap p-2 bg-light border border-bottom-0 rounded-top align-items-center';
    rt.innerHTML = `
        <div class="btn-group me-2 shadow-sm"><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="undo"><i class="fas fa-undo"></i></button><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="redo"><i class="fas fa-redo"></i></button></div>
        <div class="btn-group me-2 shadow-sm"><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="bold"><i class="fas fa-bold"></i></button><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="italic"><i class="fas fa-italic"></i></button><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="underline"><i class="fas fa-underline"></i></button></div>
        <div class="btn-group me-2 shadow-sm"><button type="button" class="btn btn-sm btn-light border-secondary rt-btn fw-bold" data-command="formatBlock" data-val="H2">H1</button><button type="button" class="btn btn-sm btn-light border-secondary rt-btn fw-bold" data-command="formatBlock" data-val="H3">H2</button></div>
        <div class="btn-group me-2 shadow-sm"><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="insertUnorderedList"><i class="fas fa-list-ul"></i></button><button type="button" class="btn btn-sm btn-light border-secondary rt-btn" data-command="insertOrderedList"><i class="fas fa-list-ol"></i></button></div>
        <div class="btn-group me-2 shadow-sm">
            <button type="button" class="btn btn-sm btn-light border-secondary rt-table-btn" data-action="insertTable" title="Insert Table"><i class="fas fa-table"></i></button>
            <button type="button" class="btn btn-sm btn-light border-secondary rt-table-btn" data-action="addRow" title="Add Row Below">+Row</button>
            <button type="button" class="btn btn-sm btn-light border-secondary rt-table-btn" data-action="addCol" title="Add Column">+Col</button>
            <button type="button" class="btn btn-sm btn-light border-secondary rt-table-btn text-danger" data-action="delRow" title="Delete Current Row">−Row</button>
            <button type="button" class="btn btn-sm btn-light border-secondary rt-table-btn text-danger" data-action="delCol" title="Delete Current Column">−Col</button>
        </div>
        <div class="btn-group shadow-sm"><button type="button" class="btn btn-sm btn-light border-secondary rt-btn text-warning" data-command="hiliteColor" data-val="#fff200"><i class="fas fa-highlighter"></i></button><button type="button" class="btn btn-sm btn-light border-secondary rt-btn text-danger" data-command="removeFormat"><i class="fas fa-eraser"></i></button></div>
        <div class="btn-group ms-2 shadow-sm"><button type="button" class="btn btn-sm btn-light border-secondary" id="notes-dictate-btn" title="Speak your notes instead of typing"><i class="fas fa-microphone"></i> <span id="notes-dictate-btn-label">Dictate</span></button></div>`;

    dom.preview.parentElement.insertBefore(rt, dom.preview);
    rt.querySelectorAll('.rt-btn').forEach(btn => btn.onclick = () => {
        if (!dom.preview?.contentWindow) return;
        dom.preview.contentWindow.document.execCommand(btn.dataset.command, false, btn.dataset.val || null);
        dom.preview.contentWindow.focus();
        if (dom.content) {
            dom.content.value = dom.preview.contentWindow.document.body.innerHTML;
            extractAutoTitle(dom.content.value, dom.title, 'New Entry Title');
            triggerAutoSave();
        }
    });
    rt.querySelectorAll('.rt-table-btn').forEach(btn => btn.onclick = () => handleTableToolbarAction(btn.dataset.action));
    setupDictateButton(rt);

    const saveBtn = document.getElementById('btn-save');
    if (saveBtn && !document.getElementById('btn-delete-bottom')) {
        const wrap = document.createElement('div');
        wrap.className = 'd-flex gap-3 mt-4 w-100 pt-3 border-top';
        saveBtn.replaceWith(wrap);
        const del = document.createElement('button');
        del.type = 'button';
        del.id = 'btn-delete-bottom';
        del.className = 'btn text-white fw-bold shadow-sm px-4';
        del.style.backgroundColor = 'var(--tertiary-color, #e07a5f)';
        del.innerHTML = '<i class="fas fa-trash-alt me-2"></i> Delete Note';
        wrap.appendChild(del);
        wrap.appendChild(saveBtn);
        saveBtn.className += " flex-grow-1";

        del.onclick = async () => {
            const userId = getActiveUserId();
            if (!userId) {
                alert("Your account is still connecting. Please try again in a moment.");
                return;
            }

            if (activeNoteId) {
                if (confirm("Are you sure you want to permanently delete this note from the database?")) {
                    const response = await fetch('/api/student/notebook/delete', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id: activeNoteId, student_id: userId })
                    });
                    if (!response.ok) throw new Error(`Delete failed with status ${response.status}`);
                    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
                    dirty = false;
                    editorSeq++;
                    activeNoteId = null;
                    await fetchNotes();
                    showEmptyState();
                }
            } else if (confirm("Discard this new unsaved note?")) {
                if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
                dirty = false;
                editorSeq++;
                activeNoteId = null;
                showEmptyState();
            }
        };
    }
};

// Speech-to-text for the notebook, e.g. for a student whose IEP allows
// speaking notes instead of typing them. Same Web Speech API
// (SpeechRecognition) approach as js/read-aloud.js's text-to-speech,
// reversed direction, inserted through the same execCommand path the
// rt-btn handlers above already use so it shares undo history and
// (would share) autosave with normal typing.
function setupDictateButton(rt) {
    const btn = rt.querySelector('#notes-dictate-btn');
    const label = rt.querySelector('#notes-dictate-btn-label');
    if (!btn) return;

    const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionImpl) {
        btn.disabled = true;
        btn.title = "Speech-to-text isn't supported in this browser -- try Chrome.";
        return;
    }

    let recognition = null;
    let listening = false;
    let userStopped = false;

    function ensureCursorInBody(win, doc) {
        const sel = win.getSelection();
        if (sel.rangeCount > 0 && doc.body.contains(sel.getRangeAt(0).startContainer)) return;
        const range = doc.createRange();
        range.selectNodeContents(doc.body);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function insertTranscript(text) {
        if (!dom.preview?.contentWindow || !text) return;
        const doc = dom.preview.contentWindow.document;
        dom.preview.contentWindow.focus();
        ensureCursorInBody(dom.preview.contentWindow, doc);
        try { doc.execCommand('insertText', false, text); }
        catch (err) { console.error('Dictation insert error:', err); }
        if (dom.content) {
            dom.content.value = doc.body.innerHTML;
            extractAutoTitle(dom.content.value, dom.title, 'New Entry Title');
            triggerAutoSave();
        }
    }

    function setListeningUI(isListening) {
        listening = isListening;
        btn.classList.toggle('notes-dictating', isListening);
        label.textContent = isListening ? 'Listening…' : 'Dictate';
        btn.querySelector('i').className = isListening ? 'fas fa-stop' : 'fas fa-microphone';
    }

    function startRecognition() {
        recognition = new SpeechRecognitionImpl();
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.lang = 'en-US';

        recognition.onresult = (ev) => {
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
                if (ev.results[i].isFinal) {
                    const transcript = ev.results[i][0].transcript.trim();
                    if (transcript) insertTranscript(transcript + ' ');
                }
            }
        };
        recognition.onerror = (ev) => {
            console.error('Dictation error:', ev.error);
            if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
                userStopped = true;
                setListeningUI(false);
                alert('Microphone access was blocked. Allow microphone access for this site to use Dictate.');
            }
        };
        recognition.onend = () => {
            if (!userStopped) { try { recognition.start(); } catch (err) { /* already starting */ } }
            else setListeningUI(false);
        };

        userStopped = false;
        setListeningUI(true);
        recognition.start();
    }

    function stopRecognition() {
        userStopped = true;
        if (recognition) recognition.stop();
        setListeningUI(false);
    }

    btn.addEventListener('click', (e) => {
        e.preventDefault();
        if (listening) stopRecognition(); else startRecognition();
    });
}

// Where the cursor currently sits, if inside a table -- addRow/addCol/
// delRow/delCol all act on this rather than a fixed target, so a student can
// click into whichever table (a note can have more than one) and edit it.
function getFocusedTableNode() {
    const win = dom.preview?.contentWindow;
    const sel = win?.getSelection?.();
    if (!sel || sel.rangeCount === 0) return null;
    let node = sel.getRangeAt(0).startContainer;
    if (node.nodeType === 3) node = node.parentElement;
    return node;
}
function getFocusedTable() {
    const node = getFocusedTableNode();
    return node ? node.closest('table') : null;
}
function getFocusedCell() {
    const node = getFocusedTableNode();
    return node ? node.closest('td, th') : null;
}

function syncAfterTableEdit() {
    dom.preview.contentWindow.focus();
    if (dom.content) {
        dom.content.value = dom.preview.contentWindow.document.body.innerHTML;
        extractAutoTitle(dom.content.value, dom.title, 'New Entry Title');
        triggerAutoSave();
    }
}

function handleTableToolbarAction(action) {
    if (!dom.preview?.contentWindow) return;
    const doc = dom.preview.contentWindow.document;

    if (action === 'insertTable') {
        const tableHtml = `<table class="notebook-table"><tbody>
            <tr><th>Header 1</th><th>Header 2</th><th>Header 3</th></tr>
            <tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
            <tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
        </tbody></table><p>&nbsp;</p>`;
        doc.execCommand('insertHTML', false, tableHtml);
        syncAfterTableEdit();
        return;
    }

    const table = getFocusedTable();
    if (!table) {
        alert('Click inside a table first, then use this button to add or remove a row/column.');
        return;
    }

    if (action === 'addRow') {
        const templateRow = table.rows[table.rows.length - 1];
        const newRow = table.insertRow(-1);
        for (let i = 0; i < templateRow.cells.length; i++) {
            const cell = newRow.insertCell(-1);
            cell.innerHTML = '&nbsp;';
        }
    } else if (action === 'addCol') {
        Array.from(table.rows).forEach((row, i) => {
            const cell = doc.createElement(i === 0 ? 'th' : 'td');
            cell.innerHTML = i === 0 ? 'Header' : '&nbsp;';
            row.appendChild(cell);
        });
    } else if (action === 'delRow') {
        if (table.rows.length <= 1) { table.remove(); syncAfterTableEdit(); return; }
        const cell = getFocusedCell();
        const row = cell ? cell.closest('tr') : table.rows[table.rows.length - 1];
        row.remove();
    } else if (action === 'delCol') {
        if (table.rows[0].cells.length <= 1) { table.remove(); syncAfterTableEdit(); return; }
        const cell = getFocusedCell();
        const colIndex = cell ? cell.cellIndex : table.rows[0].cells.length - 1;
        Array.from(table.rows).forEach(row => { if (row.cells[colIndex]) row.deleteCell(colIndex); });
    }

    syncAfterTableEdit();
}

function setupTemplatesAndHTML() {
    const btnHtmlTemplate = document.getElementById('tpl-html');
    if (btnHtmlTemplate && btnHtmlTemplate.parentNode && !document.getElementById('btn-toggle-code')) {
        const toggleBtn = document.createElement('button');
        toggleBtn.id = 'btn-toggle-code';
        toggleBtn.type = 'button';
        toggleBtn.className = 'btn btn-outline-dark fw-bold';
        toggleBtn.innerHTML = '<i class="fas fa-code"></i> HTML';
        btnHtmlTemplate.parentNode.appendChild(toggleBtn);
        toggleBtn.onclick = () => {
            const rtToolbar = document.getElementById('rich-text-toolbar');
            if (dom.content && dom.content.classList.contains('d-none')) {
                dom.content.classList.remove('d-none', 'form-control');
                dom.content.classList.add('notebook-textarea', 'w-100', 'd-block', 'mb-3');
                toggleBtn.classList.replace('btn-outline-dark', 'btn-dark');
                if (rtToolbar) rtToolbar.classList.add('d-none');
                if (dom.preview) dom.preview.style.height = '300px';
            } else if (dom.content) {
                dom.content.classList.add('d-none', 'form-control');
                dom.content.classList.remove('notebook-textarea', 'w-100', 'd-block', 'mb-3');
                toggleBtn.classList.replace('btn-dark', 'btn-outline-dark');
                if (rtToolbar) rtToolbar.classList.remove('d-none');
                if (dom.preview) dom.preview.style.height = '500px';
            }
        };
    }

    const worksheetBtn = document.getElementById('tpl-worksheet');
    if (worksheetBtn) {
        worksheetBtn.onclick = () => {
            if (dom.content) dom.content.value = `<div class="worksheet"><h3>Worksheet</h3><p>Paste or type content here.</p></div>`;
            updatePreview();
            triggerAutoSave();
        };
    }

    if (dom.content) {
        const syncHtmlToPreview = () => {
            extractAutoTitle(dom.content.value, dom.title, 'New Entry Title');
            try {
                if (dom.preview && dom.preview.contentWindow && dom.preview.contentWindow.document && dom.preview.contentWindow.document.body) {
                    dom.preview.contentWindow.document.body.innerHTML = dom.content.value;
                }
            } catch (e) {
                console.warn("Iframe sync issue:", e);
            }
            triggerAutoSave();
        };

        dom.content.addEventListener('input', syncHtmlToPreview);
        dom.content.addEventListener('change', syncHtmlToPreview);
        dom.content.addEventListener('paste', () => setTimeout(syncHtmlToPreview, 50));
    }
};

function openNote(note) {
    if (note.id !== activeNoteId && !leaveEditorOk()) return;
    if (note.id !== activeNoteId) { editorSeq++; setSaveStatus('Saved ✓', 'text-success'); }
    activeNoteId = note.id;
    if (dom.title) dom.title.value = note.title;
    if (dom.content) dom.content.value = note.content;

    const category = document.getElementById('note-category');
    if (category && note.category) category.value = note.category;

    hideEmptyState();
    updatePreview();
    renderNoteList();
}

document.body.addEventListener('click', async (e) => {
    if (e.target.classList.contains('chapter-tab-btn')) {
        if (!leaveEditorOk()) { e.stopImmediatePropagation(); return; }
        editorSeq++;
        document.querySelectorAll('.chapter-tab-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        currentChapterTab = e.target.dataset.chapter || e.target.textContent.trim();
        localStorage.setItem(LAST_CHAPTER_KEY, currentChapterTab);
        const listTitle = document.getElementById('list-chapter-title');
        if (listTitle) listTitle.innerText = tabText(currentChapterTab);
        activeNoteId = null;
        await fetchNotes();
        return;
    }

    const deleteBtn = e.target.closest('.delete-note-btn');
    if (deleteBtn) {
        e.stopPropagation();
        const userId = getActiveUserId();
        if (!userId) {
            alert("Your account is still connecting. Please try again in a moment.");
            return;
        }

        if (confirm("Are you sure you want to permanently delete this note?")) {
            const noteId = deleteBtn.dataset.id;
            const response = await fetch('/api/student/notebook/delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: noteId, student_id: userId })
            });
            if (!response.ok) throw new Error(`Delete failed with status ${response.status}`);

            if (activeNoteId === noteId) {
                if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
                dirty = false;
                editorSeq++;
                activeNoteId = null;
                showEmptyState();
            }
            await fetchNotes();
        }
        return;
    }

    const item = e.target.closest('.note-list-item');
    if (item) {
        const note = allNotes.find(x => x.id === item.dataset.id);
        if (!note) return;
        openNote(note);
    }
});
