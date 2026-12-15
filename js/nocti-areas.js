// Browser copy of server/lib/noctiAreas.js for the WD2 semester final (12/15), plus a Ch 10 rule.
// NOCTI 4750 (Web Design) written-test areas, and which of them each
// wd_questions row practices. Used by the NOCTI written practice test.
(function () {
'use strict';

// Blueprint weights → question counts out of 143.
const AREAS = [
  { key: 'ib', name: 'Internet Basics', count: 10 },
  { key: 'pd', name: 'Website Planning & Design', count: 24 },
  { key: 'mk', name: 'Markup', count: 24 },
  { key: 'st', name: 'Styling', count: 23 },
  { key: 'sc', name: 'Scripting', count: 19 },
  { key: 'mm', name: 'Multimedia Assets', count: 11 },
  { key: 'wm', name: 'Web Marketing & Business Management', count: 16 },
  { key: 'am', name: 'Administration & Maintenance', count: 16 },
];

// Ch 1 sections. null = not on the NOCTI test (CTSO, careers, etc.).
const CH1_SECTIONS = {
  dns: 'ib', url_https: 'ib', internet_web_intranet: 'ib', web_languages: 'ib',
  hosting_cdn: 'am', design_principles: 'pd', wdlc: 'pd',
  website_types_seo: 'wm', business_plan: 'wm',
  careers: null, ctso_perkins: null, parliamentary_procedure: null, professional_image: null,
  soft_skills_workflow: null, service_learning_wbl: null, career_pathway_pay: null,
};
const CH2_SECTIONS = { accessibility: 'pd', intellectual_property: 'wm', privacy_https_security: 'am', bias_inclusion: null };

const has = (t, re) => re.test(t);

function areaFor(q) {
  const ch = Number(q.chapter_number);
  const sec = q.section || '';
  const t = String(q.question_text || '') + ' ' + String(q.correct_answer || '');

  if (ch === 1) {
    if (sec && sec in CH1_SECTIONS) return CH1_SECTIONS[sec];
    if (sec === 'ethics_ip_security') {
      return has(t, /copyright|trademark|licen[cs]e|creative commons|fair use|plagiar|intellectual/i) ? 'wm'
        : has(t, /secur|phish|malware|password|hack|ssl|tls|encrypt|firewall/i) ? 'am' : null;
    }
    // no section
    if (has(t, /CTSO|SkillsUSA|FBLA|Perkins|completer|parliament|motion|gavel|career|resume|résumé|interview|job shadow|work-based/i)) return null;
    if (has(t, /\bDNS\b|\bURL\b|protocol|\bport\b|browser|search engine|server|client|internet|intranet|HTTP/i)) return 'ib';
    if (has(t, /SEO|search ranking|keyword|marketing|e-?commerce|copyright|trademark/i)) return 'wm';
    if (has(t, /host|domain|secur|backup/i)) return 'am';
    if (has(t, /design|layout|navigation|planning|wireframe|user/i)) return 'pd';
    return null;
  }
  if (ch === 2) {
    if (sec in CH2_SECTIONS) return CH2_SECTIONS[sec];
    if (has(t, /WCAG|ADA|508|accessib|screen reader|contrast|alt text/i)) return 'pd';
    if (has(t, /copyright|trademark|licen[cs]e|creative commons|fair use|public domain|CC0|intellectual/i)) return 'wm';
    if (has(t, /secur|privacy|HTTPS|SSL|TLS|cookie|phish|password|footprint/i)) return 'am';
    return null;
  }
  if (ch === 3 || ch === 4) return 'pd';
  if (ch === 5) return 'mk';
  if (ch === 6 || ch === 7) return 'st';
  if (ch === 8) {
    if (has(t, /\bCDN\b|content delivery/i)) return 'am';
    if (has(t, /POUR|caption|WCAG|locked out|screen reader/i)) return 'pd';
    return 'mm';
  }
  if (ch === 9) return 'sc';
  if (ch === 10) {
    // WD2 final (teacher 12/15): plain JavaScript from Ch 10 is on NOCTI (Scripting); canvas, physics
    // and game-loop questions are not.
    if (has(t, /time-on-page|nobody reads|gamif|game ideas like points/i)) return 'wm';
    if (has(t, /canvas|ctx|physics|gravity|velocity|collision|hitbox|sprite|radian|parallax|friction|frame|requestAnimationFrame|\barc\b|Y-axis|jump|bounce|haptic|STAR|game loop|origin point|top-left|smearing|depth|CTSO|SkillsUSA|QA Audit/i)) return null;
    if (has(t, /class|instance|constructor|\bthis\b|extends|inherit|array|Math\.|random|round|setInterval|fetch|variable|hard-coded|enemy1_x|DevTools|debug|\bbug\b|Console|steps to reproduce|\bkey\b|event|state/i)) return 'sc';
    return null;
  }
  if (ch === 11) {
    if (has(t, /\bDNS\b|\bURL\b|\bport\b|protocol/i)) return 'ib';
    return 'am';
  }
  if (ch === 12) {
    if (has(t, /e-?commerce|payment|cart|checkout|Stripe|PayPal|SEO|SEM|search engine|marketing|social|audience|conversion|brand|customer|sales|store|shop/i)) return 'wm';
    return 'am'; // CMS = "tools for web publishing, including content management tools"
  }
  if (ch === 13) {
    if (has(t, /status code|\b[2345]0[0-9]\b|request|response/i) && !has(t, /API|endpoint/i)) return 'ib';
    return 'sc';
  }
  if (ch === 14) {
    if (has(t, /injection|secur|hash|password|encrypt/i)) return 'am';
    if (has(t, /dynamic|static|server-side|client-side|local ?storage|session ?storage|JSON|cookie/i)) return 'sc';
    return null; // SQL syntax, keys, ORMs: not on NOCTI
  }
  if (ch === 15) {
    if (has(t, /\bAPI\b|JSON|XML|single page|SPA\b|JavaScript/i)) return 'sc';
    if (has(t, /secur|IoT|privacy/i)) return 'am';
    if (has(t, /wireframe|blueprint|prototype|mobile|responsive/i)) return 'pd';
    return null; // AI, AR/VR, voice, etc.
  }
  if (ch === 16) {
    if (has(t, /\bDNS\b|A record|CNAME|nameserver|\bURL\b|\bport\b/i)) return 'ib';
    return 'am';
  }
  if (ch === 20) { // Advanced HTML (forms, tables, semantic) from 2027 on
    if (/javascript/i.test(q.section || '') || has(t, /JavaScript|preventDefault|addEventListener|submit event|\.value\b|===|aria-live/i)) return 'sc';
    if (has(t, /CSS|style|selector|:hover|:focus/i)) return 'st';
    return 'mk';
  }
  return null;
}

window.NOCTI_AREAS = { AREAS, areaFor };
})();
