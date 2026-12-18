/*
 * Web Design chapter map: the ONE place chapter numbers and titles come from.
 *
 * New structure (teacher 12/15/2026): 8 chapters a year.
 *   Year 1: 1-4, then HTML Intro (5), CSS Intro (6), Media (7), JS Intro (8)
 *   Year 2: Advanced HTML (9), Advanced CSS (10), Advanced JS (11), then 12-16
 *
 * `num` is what students see. `old` is the chapter's number before 12/2026.
 * Internal ids NEVER change (page slugs, ChN-Exam / ChN-Pre ids, chN.json,
 * wd_questions.chapter_number), so grades and history keep working: `id` is
 * that internal chapter number (Advanced HTML is internal chapter 20).
 *
 * Works as a classic <script>, as a side-effect ES import
 * (import '/js/wd-chapters.js'; then globalThis.WD_CHAPTERS), and in Node
 * (require('../../js/wd-chapters.js')).
 */
(function (root) {
  var CHAPTERS = [
    { num: 1,  id: 1,  year: 1, folder: 'year1', slug: 'join-the-developers-guild',              short: "The Developer's World",        title: "The Developer's World" },
    { num: 2,  id: 2,  year: 1, folder: 'year1', slug: 'the-rules-how-not-to-get-sued',          short: 'The "Rules"',                  title: 'The "Rules" (Law, Ethics & Accessibility)' },
    { num: 3,  id: 3,  year: 1, folder: 'year1', slug: 'the-blueprint',                          short: 'The Blueprint',                title: 'The Blueprint (Research & Architecture)' },
    { num: 4,  id: 4,  year: 1, folder: 'year1', slug: 'the-why-intro-to-uiux',                  short: 'The Artist (UI/UX)',           title: 'The Artist (Intro to UI/UX)' },
    { num: 5,  id: 5,  year: 1, folder: 'year1', slug: 'the-bones-intro-to-html',                short: 'The "Bones" (HTML Intro)',     title: 'The "Bones" (Intro to HTML)' },
    { num: 6,  id: 6,  year: 1, folder: 'year1', slug: 'the-clothes-intro-to-css',               short: 'The "Clothes" (CSS Intro)',    title: 'The "Clothes" (Intro to CSS)' },
    { num: 7,  id: 8,  year: 1, folder: 'year1', slug: 'sights-sounds-making-it-pop-html-media', short: 'Sights & Sounds (Media)',      title: 'Sights & Sounds (HTML Media)' },
    { num: 8,  id: 9,  year: 1, folder: 'year2', slug: 'the-brains-intro-to-javascript',         short: 'The "Brains" (JS Intro)',      title: 'The "Brains" (Intro to JavaScript)' },
    { num: 9,  id: 20, year: 2, folder: 'year2', slug: 'the-muscles-advanced-html',              short: 'The "Muscles" (Adv HTML)',     title: 'The "Muscles" (Advanced HTML)' },
    { num: 10, id: 7,  year: 2, folder: 'year1', slug: 'the-style-advanced-css-layout',          short: 'The "Style" (Adv CSS)',        title: 'The "Style" (Advanced CSS & Layout)' },
    { num: 11, id: 10, year: 2, folder: 'year2', slug: 'the-game-dev-advanced-js-game-logic',    short: 'The Game Developer (Adv JS)',  title: 'The Game Developer (Advanced JavaScript)' },
    { num: 12, id: 11, year: 2, folder: 'year2', slug: 'the-cloud-collaboration-hosting',        short: 'The "Cloud"',                  title: 'The "Cloud" (Collaboration & Hosting)' },
    { num: 13, id: 12, year: 2, folder: 'year2', slug: 'the-manager-cms-platforms',              short: 'The "Manager" (CMS)',          title: 'The "Manager" (CMS Platforms)' },
    { num: 14, id: 13, year: 2, folder: 'year2', slug: 'the-network-intro-to-apis',              short: 'The "Network" (APIs)',         title: 'The "Network" (Intro to APIs)' },
    { num: 15, id: 16, year: 2, folder: 'year2', slug: 'the-final-boss-going-live',              short: 'The "Launch"',                 title: 'The "Launch" (Deployment)' },
    // Chapter 16 = old 14 (Databases) + old 15 (Emerging Tech), taught after the NOCTI test. ONE chapter (teacher
    // 12/18/2026): one page, one notebook, one Pre-Scale/Pre-Assessment/test (ids Ch14-...), drawing from both
    // question banks (wd_questions 14 + 15). Internal id 15 is only an alias of it (see ALIASES below).
    { num: 16, id: 14, year: 2, folder: 'year2', slug: 'the-brain-databases',                    short: 'The "Brain" & the "Future"',   title: 'The "Brain" & the "Future" (Databases & Emerging Tech)', banks: [14, 15] }
  ];
  // Old ids/slugs that now belong to another chapter: the Emerging Tech half (internal 15) is part of Chapter 16.
  var ALIASES = [{ id: 15, slug: 'the-game-never-ends', to: 14 }];

  var byId = {}, bySlug = {}, byNum = {};
  CHAPTERS.forEach(function (c, i) {
    c.order = i;
    byId[c.id] = c;
    bySlug[c.slug] = c;
    if (!byNum[c.num]) byNum[c.num] = c;
  });
  ALIASES.forEach(function (a) { byId[a.id] = byId[a.to]; bySlug[a.slug] = byId[a.to]; });

  var api = {
    list: CHAPTERS,
    /** Chapter info from the internal id (old number; Advanced HTML = 20). */
    fromId: function (id) { return byId[Number(id)] || null; },
    /** Chapter info from a page slug or path, e.g. "/exams/the-blueprint.html". */
    fromSlug: function (s) {
      if (!s) return null;
      var m = String(s).split('?')[0].split('#')[0].split('/').pop().replace(/\.(html|pdf|js|json)$/, '');
      return bySlug[m] || null;
    },
    /** First chapter entry with this display number. */
    fromNum: function (n) { return byNum[Number(n)] || null; },
    /** Display number for an internal id (returns the id unchanged if unknown). */
    num: function (id) { var c = byId[Number(id)]; return c ? c.num : Number(id); },
    /** Internal ids taught BEFORE this one in the new order (for test review questions). */
    priorIds: function (id) {
      var c = byId[Number(id)]; if (!c) return [];
      return CHAPTERS.filter(function (x) { return x.order < c.order && x.num < c.num; }).map(function (x) { return x.id; });
    },
    /**
     * The chapter an agenda or lesson label means, old numbers or new:
     * "Chapter 9: The Brains" (before 12/2026) -> JS Intro, "Chapter 9: The "Muscles"" -> Advanced HTML,
     * "Chapter 16, Part 2: Emerging Tech" -> Chapter 16 (one chapter since 12/18/2026). The words after the number decide between the
     * chapter shown with that number now and the one that had it before; with no telling words, an
     * exact "Part" or the old numbering wins (labels saved before the switch say nothing new).
     */
    fromLabel: function (label) {
      var m = String(label || '').split(' \u00b7 ')[0].match(/^\s*Chapter\s+(\d+)\s*(?:,?\s*\(?Part\s*(\d)\)?)?\s*:?\s*(.*)$/i);
      if (!m) return null;
      var n = Number(m[1]), part = m[2] ? Number(m[2]) : null;
      var STOP = { the: 1, and: 1, of: 1, to: 1, intro: 1, advanced: 1, adv: 1, part: 1, chapter: 1, a: 1, it: 1 };
      var words = function (t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (w) { return w && !STOP[w] && !/^\d+$/.test(w); }); };
      var said = words(m[3]);
      if (part && /part\s*2|emerging|future/i.test(m[3] + ' part ' + part) && part === 2) said.push('emerging');
      var cands = CHAPTERS.filter(function (c) { return c.num === n || c.id === n; });
      if (!cands.length) return null;
      var score = function (c) {
        var mine = words(c.short + ' ' + c.title + ' ' + (c.partTitle || '') + ' ' + c.slug.replace(/-/g, ' '));
        var hit = 0; said.forEach(function (w) { if (mine.indexOf(w) >= 0) hit++; });
        if (part && c.num === n && c.part === part) hit += 5;
        return hit;
      };
      var best = null, bestScore = -1;
      cands.forEach(function (c) {
        var sc = score(c);
        // ties: an exact Part match, then the old numbering (c.id === n)
        if (sc > bestScore || (sc === bestScore && best && c.id === n && best.id !== n && !part)) { best = c; bestScore = sc; }
      });
      return best;
    },
    /** The agenda's label for a chapter: "Chapter 9: The "Muscles" (Adv HTML)", "Chapter 16: The "Brain" & the "Future"". */
    agendaLabel: function (id) {
      var c = byId[Number(id)]; if (!c) return 'Chapter ' + id;
      return c.part ? 'Chapter ' + c.num + ', ' + c.partTitle : 'Chapter ' + c.num + ': ' + c.short;
    },
    /** "Chapter 10: The "Style" (Advanced CSS & Layout)" */
    label: function (id) { var c = byId[Number(id)]; return c ? 'Chapter ' + c.num + ': ' + c.title : 'Chapter ' + id; }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WD_CHAPTERS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
