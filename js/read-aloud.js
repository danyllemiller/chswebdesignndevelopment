// js/read-aloud.js
// "Read Aloud" for WD curriculum content pages, using the browser's built-in Web Speech API -- no
// external libraries. Injected sitewide by loader.js; self-guards to curriculum pages only
// (year1/year2 chapters, computerscience.html) via the URL path, since the shared
// .container-ultrawide wrapper it reads from is also used on ~150 other pages.
//
// How students control it (reworked 2026-12-01; the teacher asked for a better way to start and stop):
//   - Start: the "Read Aloud" button next to the chapter title.
//   - While it's going, a small player stays pinned to the bottom-right corner of the screen, so a
//     student never has to scroll back to the top to stop: Back a sentence, Play/Pause, Skip a
//     sentence, speed, and Stop (or the Esc key).
//   - The sentence being read is highlighted, and the page follows it unless the student is
//     scrolling on their own.
//   - Clicking a paragraph jumps the reading there ONLY while the player is open. Before, any click
//     on the lesson text started reading, which kept going off by accident.
//
// Reads sentence-by-sentence, so stopping partway has a stable position to remember. Progress is
// saved to localStorage per page (Resume Reading survives a reload or another day). Speed and voice
// are sitewide preferences (shared with js/modules/step-read-aloud.js on exams). Voices are limited
// to English: the API can change accent, not translate.
//
// The CS side has its own button in cs-interactive.html's header (js/cs-interactive.js).

(function () {
  if (!('speechSynthesis' in window)) return; // unsupported browser -- silent no-op

  const CURRICULUM_PATH_PATTERNS = ['/year1/', '/year2/', '/computerscience.html'];
  const path = window.location.pathname.toLowerCase();
  if (!CURRICULUM_PATH_PATTERNS.some(p => path.includes(p))) return;

  const container = document.querySelector('.container-ultrawide');
  if (!container) return;

  const PROGRESS_KEY = 'readAloudProgress:' + window.location.pathname;
  const RATE_KEY = 'readAloudRate';
  const VOICE_KEY = 'readAloudVoiceName';
  const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const BLOCK_SEL = 'p, li, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt, summary';

  function getSavedRate() { const r = Number(localStorage.getItem(RATE_KEY)); return RATES.includes(r) ? r : 1; }
  function saveRate(r) { localStorage.setItem(RATE_KEY, String(r)); }
  function getSavedVoiceName() { return localStorage.getItem(VOICE_KEY) || ''; }
  function saveVoiceName(name) { if (name) localStorage.setItem(VOICE_KEY, name); else localStorage.removeItem(VOICE_KEY); }

  let availableVoices = [];
  function getSelectedVoice() {
    const savedName = getSavedVoiceName();
    return savedName ? (availableVoices.find(v => v.name === savedName) || null) : null;
  }

  function getReadableText() {
    // Skip the prev/next chapter nav bar and anything marked no-print -- read just the lesson content.
    const clone = container.cloneNode(true);
    clone.querySelectorAll('nav, .no-print, script, style, iframe').forEach(el => el.remove());
    return (clone.innerText || clone.textContent || '').trim();
  }
  // Split on sentence-ending punctuation so a resume always lands on a clean break.
  function splitIntoChunks(text) {
    const matches = text.match(/[^.!?]+[.!?]+(?:\s+|$)/g);
    if (matches && matches.length > 0) return matches.map(s => s.trim()).filter(Boolean);
    return text.trim() ? [text.trim()] : [];
  }

  const chunks = splitIntoChunks(getReadableText());
  if (chunks.length === 0) return;
  function normalize(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
  const normalizedChunks = chunks.map(normalize);

  let chunkIndex = (() => {
    const saved = Number(localStorage.getItem(PROGRESS_KEY));
    return Number.isInteger(saved) && saved > 0 && saved < chunks.length ? saved : 0;
  })();
  let speaking = false;   // a sentence is being read right now
  let playerOpen = false; // the corner player is showing (reading or paused)
  // Bumped every time a NEW utterance starts, so a cancelled utterance's late onend/onerror
  // can't stomp the state of the one that replaced it.
  let speechGen = 0;

  // ---------- Sentence <-> page element (for click-to-jump and the highlight) ----------
  const blocks = [...container.querySelectorAll(BLOCK_SEL)]
    .filter(el => !el.closest('nav, .no-print') && !el.querySelector(BLOCK_SEL));
  const blockText = blocks.map(el => normalize(el.innerText || el.textContent));
  let blockCursor = 0;
  function elementForChunk(i) {
    const c = normalizedChunks[i]; if (!c) return null;
    const pre = c.slice(0, 30);
    const fits = k => blockText[k] && (blockText[k].includes(pre) || (blockText[k].length >= 3 && c.startsWith(blockText[k].slice(0, 40))));
    for (let k = blockCursor; k < blocks.length; k++) if (fits(k)) { blockCursor = k; return blocks[k]; }
    for (let k = 0; k < blockCursor; k++) if (fits(k)) { blockCursor = k; return blocks[k]; }
    return null;
  }
  // Maps a clicked element back to the sentence it starts in (approximate on purpose: within a
  // sentence or two of the click, without wrapping every sentence in a span).
  function findChunkIndexForElement(el) {
    const text = normalize(el.innerText || el.textContent || '');
    const fingerprint = text.slice(0, 40);
    if (!fingerprint) return -1;
    for (let i = 0; i < normalizedChunks.length; i++) {
      if (normalizedChunks[i].includes(fingerprint) || fingerprint.includes(normalizedChunks[i])) return i;
    }
    return -1;
  }

  let highlighted = null;
  let lastUserScroll = 0;
  ['wheel', 'touchmove'].forEach(t => window.addEventListener(t, () => { lastUserScroll = Date.now(); }, { passive: true }));
  window.addEventListener('keydown', e => { if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(e.key)) lastUserScroll = Date.now(); });
  function highlight(i) {
    const el = i == null ? null : elementForChunk(i);
    if (highlighted && highlighted !== el) highlighted.classList.remove('ra-current');
    highlighted = el;
    if (!el) return;
    el.classList.add('ra-current');
    // Follow along, unless the student scrolled on their own in the last few seconds.
    const r = el.getBoundingClientRect();
    const offScreen = r.bottom < 70 || r.top > window.innerHeight - 90;
    if (offScreen && Date.now() - lastUserScroll > 5000) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function saveProgress() {
    if (chunkIndex > 0 && chunkIndex < chunks.length) localStorage.setItem(PROGRESS_KEY, String(chunkIndex));
    else localStorage.removeItem(PROGRESS_KEY);
  }

  // ---------- Reading ----------
  function speakNext() {
    if (!speaking) return;
    if (chunkIndex >= chunks.length) { finish(); return; }
    const myGen = ++speechGen;
    const utterance = new SpeechSynthesisUtterance(chunks[chunkIndex]);
    utterance.rate = getSavedRate();
    const voice = getSelectedVoice();
    if (voice) utterance.voice = voice;
    utterance.onend = () => {
      if (myGen !== speechGen || !speaking) return;
      chunkIndex++;
      saveProgress();
      speakNext();
    };
    utterance.onerror = () => {
      if (myGen !== speechGen) return;
      speaking = false; saveProgress(); updateUi();
    };
    highlight(chunkIndex);
    window.speechSynthesis.speak(utterance);
    updateUi();
  }
  function play() {
    playerOpen = true;
    speaking = true;
    window.speechSynthesis.cancel();
    speakNext();
  }
  function pause() {
    speaking = false;
    speechGen++;
    window.speechSynthesis.cancel(); // the paused sentence is read again from its start on Play
    saveProgress();
    updateUi();
  }
  function stop() { // close the player; Resume Reading picks up here later
    pause();
    playerOpen = false;
    highlight(null);
    updateUi();
  }
  function finish() {
    speaking = false; playerOpen = false; chunkIndex = 0;
    saveProgress(); highlight(null); updateUi();
  }
  function moveTo(i) {
    chunkIndex = Math.max(0, Math.min(chunks.length - 1, i));
    saveProgress();
    if (speaking) play(); else { highlight(chunkIndex); updateUi(); }
  }
  function startOver() { stop(); chunkIndex = 0; saveProgress(); updateUi(); }

  // ---------- Controls ----------
  let btn = null, progressLabel = null, startOverBtn = null, voiceSelect = null;
  let player = null, pToggle = null, pPos = null, pRate = null;

  function rateOptions(sel) {
    RATES.forEach(r => { const o = document.createElement('option'); o.value = r; o.textContent = r + 'x'; if (r === getSavedRate()) o.selected = true; sel.appendChild(o); });
  }

  function updateUi() {
    if (btn) {
      btn.textContent = playerOpen ? '⏹ Stop Reading' : (chunkIndex > 0 ? '▶ Resume Reading' : '🔊 Read Aloud');
      btn.classList.toggle('btn-danger', playerOpen);
      btn.classList.toggle('btn-outline-primary', !playerOpen);
    }
    if (progressLabel) {
      const show = chunks.length > 1 && !playerOpen && chunkIndex > 0;
      progressLabel.textContent = show ? `Sentence ${chunkIndex + 1} of ${chunks.length}` : '';
      progressLabel.classList.toggle('d-none', !show);
    }
    if (startOverBtn) startOverBtn.classList.toggle('d-none', chunkIndex === 0 || playerOpen);
    if (player) {
      player.hidden = !playerOpen;
      pToggle.textContent = speaking ? '⏸' : '▶';
      pToggle.title = speaking ? 'Pause' : 'Play';
      pToggle.setAttribute('aria-label', pToggle.title);
      pPos.textContent = `${Math.min(chunkIndex + 1, chunks.length)} / ${chunks.length}`;
      if (pRate && Number(pRate.value) !== getSavedRate()) pRate.value = String(getSavedRate());
    }
  }

  function populateVoiceSelect() {
    if (!voiceSelect) return;
    availableVoices = window.speechSynthesis.getVoices();
    const savedName = getSavedVoiceName();
    voiceSelect.innerHTML = '<option value="">Default voice</option>';
    availableVoices.filter(v => v.lang.toLowerCase().startsWith('en')).forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.name; opt.textContent = `${v.name} (${v.lang})`;
      if (v.name === savedName) opt.selected = true;
      voiceSelect.appendChild(opt);
    });
  }

  function injectStyles() {
    const s = document.createElement('style');
    s.textContent = `
      .ra-current { background: #fff3bf !important; box-shadow: 0 0 0 3px #fff3bf; border-radius: 3px; transition: background .2s; }
      #ra-player { position: fixed; right: 16px; bottom: 16px; z-index: 1060; display: flex; align-items: center; gap: 6px;
        background: #1f2a44; color: #fff; padding: 8px 10px; border-radius: 999px; box-shadow: 0 6px 20px rgba(0,0,0,.25); font: 600 14px system-ui, sans-serif; }
      #ra-player[hidden] { display: none; }
      #ra-player button { border: 0; background: rgba(255,255,255,.12); color: #fff; width: 38px; height: 38px; border-radius: 50%; font-size: 16px; line-height: 1; cursor: pointer; }
      #ra-player button:hover, #ra-player button:focus-visible { background: rgba(255,255,255,.28); outline: none; }
      #ra-player .ra-main { width: 46px; height: 46px; font-size: 20px; background: #ffb703; color: #111; }
      #ra-player .ra-main:hover { background: #ffc933; }
      #ra-player .ra-pos { min-width: 64px; text-align: center; font-size: 12px; opacity: .85; }
      #ra-player select { background: rgba(255,255,255,.12); color: #fff; border: 0; border-radius: 6px; padding: 4px; font: inherit; font-size: 12px; }
      #ra-player select option { color: #111; }
      @media print { #ra-player { display: none !important; } .ra-current { background: none !important; box-shadow: none; } }`;
    document.head.appendChild(s);
  }

  function makeBtn(label, title, onClick, cls) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
    if (cls) b.className = cls;
    b.addEventListener('click', onClick);
    return b;
  }

  function createPlayer() {
    player = document.createElement('div');
    player.id = 'ra-player';
    player.className = 'no-print';
    player.setAttribute('role', 'region');
    player.setAttribute('aria-label', 'Read aloud controls');
    player.hidden = true;
    pToggle = makeBtn('⏸', 'Pause', () => (speaking ? pause() : play()), 'ra-main');
    pPos = document.createElement('span'); pPos.className = 'ra-pos';
    pRate = document.createElement('select'); pRate.title = 'Reading speed'; pRate.setAttribute('aria-label', 'Reading speed');
    rateOptions(pRate);
    pRate.addEventListener('change', () => { saveRate(Number(pRate.value)); if (speaking) play(); });
    player.append(
      makeBtn('⏮', 'Back one sentence', () => moveTo(chunkIndex - 1)),
      pToggle,
      makeBtn('⏭', 'Skip to the next sentence', () => moveTo(chunkIndex + 1)),
      pPos, pRate,
      makeBtn('✕', 'Stop reading (Esc)', stop));
    document.body.appendChild(player);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && playerOpen) stop(); });
  }

  function createButton() {
    const wrapper = document.createElement('span');
    wrapper.className = 'no-print d-inline-flex align-items-center gap-2 ms-3 position-relative';

    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-outline-primary btn-sm fw-bold align-middle';
    btn.setAttribute('aria-label', 'Read this page aloud');
    btn.title = 'Starts reading. While it reads, controls stay in the bottom-right corner, and you can click any paragraph to jump there.';
    btn.addEventListener('click', () => { playerOpen ? stop() : play(); });

    progressLabel = document.createElement('span');
    progressLabel.className = 'text-muted small d-none';

    startOverBtn = document.createElement('button');
    startOverBtn.type = 'button';
    startOverBtn.className = 'btn btn-link btn-sm p-0 d-none';
    startOverBtn.textContent = 'Start over';
    startOverBtn.addEventListener('click', startOver);

    // Speed & voice settings behind a small gear so the title area stays uncluttered.
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'btn btn-outline-secondary btn-sm';
    settingsBtn.textContent = '⚙';
    settingsBtn.title = 'Reading speed & voice';
    settingsBtn.setAttribute('aria-label', 'Reading speed and voice settings');

    const settingsPanel = document.createElement('div');
    settingsPanel.className = 'card shadow-sm p-2 d-none text-start';
    settingsPanel.style.cssText = 'position:absolute; top:100%; left:0; z-index:1000; min-width:220px; background:#fff; font-weight:normal;';
    const rateLabel = document.createElement('label');
    rateLabel.className = 'form-label small fw-bold mb-1';
    rateLabel.textContent = 'Speed';
    const rateSelect = document.createElement('select');
    rateSelect.className = 'form-select form-select-sm mb-2';
    rateOptions(rateSelect);
    rateSelect.addEventListener('change', () => { saveRate(Number(rateSelect.value)); updateUi(); });
    const voiceLabel = document.createElement('label');
    voiceLabel.className = 'form-label small fw-bold mb-1';
    voiceLabel.textContent = 'Voice';
    voiceSelect = document.createElement('select');
    voiceSelect.className = 'form-select form-select-sm';
    voiceSelect.addEventListener('change', () => saveVoiceName(voiceSelect.value));
    settingsPanel.append(rateLabel, rateSelect, voiceLabel, voiceSelect);
    settingsBtn.addEventListener('click', () => settingsPanel.classList.toggle('d-none'));
    document.addEventListener('click', (e) => { if (!wrapper.contains(e.target)) settingsPanel.classList.add('d-none'); });

    wrapper.append(btn, progressLabel, startOverBtn, settingsBtn, settingsPanel);

    // On WD1/WD2 chapter pages the <h1> is followed by a <p> subheading; the control sits there.
    const h1 = container.querySelector('h1');
    const isWDChapterPage = path.includes('/year1/') || path.includes('/year2/');
    const subheading = isWDChapterPage && h1 && h1.nextElementSibling && h1.nextElementSibling.tagName === 'P' ? h1.nextElementSibling : null;
    const anchor = subheading || h1;
    if (anchor) anchor.appendChild(wrapper); else container.insertBefore(wrapper, container.firstChild);

    populateVoiceSelect();
    window.speechSynthesis.addEventListener('voiceschanged', populateVoiceSelect);
  }

  // Speech doesn't stop on its own when a student leaves the page; save where they got to.
  window.addEventListener('pagehide', () => { window.speechSynthesis.cancel(); saveProgress(); });

  // Click a paragraph to jump the reading there -- only while the player is open, so ordinary
  // clicks on the lesson (selecting text, answering a Quick Check) never start reading by accident.
  container.addEventListener('click', (e) => {
    if (!playerOpen) return;
    if (e.target.closest('.no-print, a, button, input, select, textarea, label')) return;
    const el = e.target.closest(BLOCK_SEL);
    if (!el) return;
    const idx = findChunkIndexForElement(el);
    if (idx < 0) return;
    blockCursor = Math.max(0, blocks.indexOf(el));
    chunkIndex = idx;
    saveProgress();
    play();
  });

  injectStyles();
  createPlayer();
  createButton();
  updateUi();

  // Test hook (headless checks only): read-only view of the state.
  window.__readAloud = { get state() { return { speaking, playerOpen, chunkIndex, chunks: chunks.length, highlighted: highlighted && highlighted.textContent.slice(0, 40) }; } };
})();
