// js/code-window.js
// Code students type themselves (teacher 2026-12-02): each block on a chapter
// page is shown the way it will look when they type it. Code (HTML, CSS,
// JavaScript, Apps Script, JSON, SQL) gets a VS Code editor window: file tab,
// line numbers, Dark+ colors, blue status bar. Terminal commands get a Git
// Bash window like the practice Git Terminal (year2/git-terminal.html): the
// student@CHS-LAPTOP MINGW64 prompt and a "$" before each command.
//
// Only the look changes. Each block stays the same <pre class="no-copy"> with
// the same text: the prompt, "$" and line numbers are outside the text (CSS
// ::before or aria-hidden elements), so nothing that reads a block's text
// changes. Blocks that aren't code (citations, pseudocode, diagrams, tables)
// are left as they are. A block can opt out with data-window="none", or set
// its file name with data-file="about.html" and its language with data-lang.
// A terminal block can name the folder it runs in: data-path="~/Desktop/portfolio-repo".
// Colors: css/code-window.css. Nothing is downloaded from outside the site.
(function () {
  'use strict';
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const span = (cls, s) => (s ? `<span class="t-${cls}">${esc(s)}</span>` : '');

  // ---------- highlighters (VS Code Dark+ token names) ----------
  const JS_CONTROL = new Set('if else for while do return break continue switch case default try catch finally throw await yield import export from'.split(' '));
  const JS_KEYWORD = new Set('const let var function class new this typeof instanceof in of async null undefined true false void delete extends super static get set NaN Infinity'.split(' '));
  function hlJS(src) {
    const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)|(\s+|[\s\S])/g;
    let out = '', m;
    while ((m = re.exec(src))) {
      if (m[1]) out += span('com', m[1]);
      else if (m[2]) out += span('str', m[2]);
      else if (m[3]) out += span('num', m[3]);
      else if (m[4]) {
        const w = m[4], after = src.slice(re.lastIndex);
        if (JS_CONTROL.has(w)) out += span('kw2', w);
        else if (JS_KEYWORD.has(w)) out += span('kw', w);
        else if (/^\s*\(/.test(after)) out += span('fn', w);
        else if (/^[A-Z0-9_]+$/.test(w) && w.length > 1) out += span('const', w);
        else if (/^[A-Z]/.test(w)) out += span('cls', w);
        else out += span('var', w);
      } else out += esc(m[5]);
    }
    return out;
  }

  function hlCSSValue(v) {
    const re = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(#[0-9a-fA-F]{3,8}\b)|(-?\d*\.?\d+(?:%|[a-zA-Z]+)?)|(!important)|(--[\w-]+)|([\w-]+)(?=\()|([\w-]+)|(\s+|[\s\S])/g;
    let out = '', m;
    while ((m = re.exec(v))) {
      if (m[1]) out += span('com', m[1]);
      else if (m[2] || m[3]) out += span('str', m[2] || m[3]);
      else if (m[4]) out += span('num', m[4]);
      else if (m[5]) out += span('kw', m[5]);
      else if (m[6]) out += span('var', m[6]);
      else if (m[7]) out += span('fn', m[7]);
      else if (m[8]) out += span('val', m[8]);
      else out += esc(m[9]);
    }
    return out;
  }
  function hlCSS(src) {
    let out = '', i = 0, m;
    const stack = []; // 'decl' (inside a rule) or 'rules' (inside @media)
    const inDecl = () => (stack.length ? stack[stack.length - 1] === 'decl' : !src.includes('{'));
    while (i < src.length) {
      const rest = src.slice(i);
      if ((m = /^\/\*[\s\S]*?\*\//.exec(rest)) || (m = /^\s+/.exec(rest))) {
        out += m[0].startsWith('/*') ? span('com', m[0]) : esc(m[0]); i += m[0].length; continue;
      }
      if (rest[0] === '}') { out += '}'; stack.pop(); i++; continue; }
      if (inDecl() && (m = /^([\w-]+)(\s*)(:)/.exec(rest))) {
        out += span('prop', m[1]) + esc(m[2]) + ':'; i += m[0].length;
        const v = /^[^;}]*/.exec(src.slice(i))[0];
        out += hlCSSValue(v); i += v.length;
        if (src[i] === ';') { out += ';'; i++; }
        continue;
      }
      if ((m = /^@[\w-]+/.exec(rest))) {
        const head = /^[^{;]*/.exec(rest)[0];
        out += span('at', m[0]) + hlCSSValue(head.slice(m[0].length)); i += head.length;
        if (src[i] === '{') { out += '{'; stack.push(/^@(font-face|page)$/.test(m[0]) ? 'decl' : 'rules'); i++; }
        else if (src[i] === ';') { out += ';'; i++; }
        continue;
      }
      const sel = /^[^{};]*/.exec(rest)[0];
      if (sel) { const t = sel.replace(/\s+$/, ''); out += span('sel', t) + esc(sel.slice(t.length)); i += sel.length; }
      if (src[i] === '{') { out += '{'; stack.push('decl'); i++; }
      else if (!sel) { out += esc(src[i]); i++; }
    }
    return out;
  }

  function hlTag(t) {
    const m = /^(<\/?)([a-zA-Z][\w:-]*)([\s\S]*?)(\/?>)$/.exec(t);
    if (!m) return esc(t);
    let out = span('punct', m[1]) + span('tag', m[2]);
    const re = /(\s+)|([^\s=]+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s"']+)?/g;
    let a;
    while ((a = re.exec(m[3])) && a[0]) {
      if (a[1]) out += esc(a[1]);
      else out += span('attr', a[2]) + (a[3] ? esc(a[3]) : '') + (a[4] ? span('str', a[4]) : '');
    }
    return out + span('punct', m[4]);
  }
  function hlHTML(src) {
    const re = /(<!--[\s\S]*?-->)|(<!DOCTYPE[^>]*>)|(<style\b[^>]*>)([\s\S]*?)(<\/style>)|(<script\b[^>]*>)([\s\S]*?)(<\/script>)|(<\/?[a-zA-Z][\w:-]*(?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>)|(&#?\w+;)|([^<&]+|[\s\S])/gi;
    let out = '', m;
    while ((m = re.exec(src))) {
      if (m[1]) out += span('com', m[1]);
      else if (m[2]) out += span('punct', '<!') + span('kw', m[2].slice(2, 9)) + span('attr', m[2].slice(9, -1)) + span('punct', '>');
      else if (m[3]) out += hlTag(m[3]) + hlCSS(m[4]) + hlTag(m[5]);
      else if (m[6]) out += hlTag(m[6]) + hlJS(m[7]) + hlTag(m[8]);
      else if (m[9]) out += hlTag(m[9]);
      else if (m[10]) out += span('kw', m[10]);
      else out += esc(m[11]);
    }
    return out;
  }

  function hlJSON(src) {
    const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|(\s+|[\s\S])/g;
    let out = '', m;
    while ((m = re.exec(src))) {
      if (m[1]) out += m[2] ? span('prop', m[1]) + esc(m[2]) : span('str', m[1]);
      else if (m[3]) out += span('num', m[3]);
      else if (m[4]) out += span('kw', m[4]);
      else out += esc(m[5]);
    }
    return out;
  }

  const SQL_KW = /^(select|from|where|and|or|not|null|is|in|like|between|join|inner|left|right|outer|full|on|as|order|by|group|having|limit|offset|asc|desc|insert|into|values|update|set|delete|create|table|database|primary|key|foreign|references|unique|default|auto_increment|drop|alter|add|column|index|distinct|union|all|case|when|then|else|end|exists|if|int|integer|varchar|text|date|datetime|boolean|decimal|float|char|timestamp|true|false)$/i;
  function hlSQL(src) {
    const re = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:''|[^'])*'|"[^"]*")|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)|(\s+|[\s\S])/g;
    let out = '', m;
    while ((m = re.exec(src))) {
      if (m[1]) out += span('com', m[1]);
      else if (m[2]) out += span('str', m[2]);
      else if (m[3]) out += span('num', m[3]);
      else if (m[4]) out += /^\s*\(/.test(src.slice(re.lastIndex)) ? span('fn', m[4]) : SQL_KW.test(m[4]) ? span('kw', m[4]) : esc(m[4]);
      else out += esc(m[5]);
    }
    return out;
  }

  // Markdown (README.md): headings, list markers, `code`.
  function hlMD(src) {
    let fence = false;
    return src.split('\n').map(l => {
      if (/^\s*```/.test(l)) { fence = !fence; return span('str', l); }
      if (fence) return span('str', l);
      let m;
      if ((m = /^(#{1,6}\s.*)$/.exec(l))) return `<span class="t-kw t-bold">${esc(m[1])}</span>`;
      const lead = (m = /^(\s*(?:[-*+]|\d+\.)\s)(.*)$/.exec(l)) ? span('list', m[1]) : '';
      const body = m ? m[2] : l;
      return lead + body.split(/(`[^`]+`)/).map(part => /^`/.test(part) ? span('str', part) : esc(part)).join('');
    }).join('\n');
  }

  // ---------- which window ----------
  const SHELL = /^\s*(?:\$\s+)?(?:git|cd|ls|pwd|mkdir|touch|npm|npx|node|ssh|curl|cp|mv|rm|cat|echo|code|python3?|pip3?|scp|sudo|nano|notepad|clear|exit|history|chmod|winget|brew|start|open)(?:\s|$)/;
  const isCmd = l => SHELL.test(l) && !/\s:\s/.test(l); // "git init : Turns ..." is a description, not a command
  function detect(text) {
    const s = text.trim();
    if (!s) return null;
    const lines = s.split('\n').filter(l => l.trim());
    const cmds = lines.filter(l => !/^\s*#/.test(l));
    if (cmds.length && isCmd(cmds[0]) && cmds.filter(isCmd).length >= Math.ceil(cmds.length / 2)) return 'terminal';
    if (/^\s*(?:--[^\n]*\n\s*)*(?:SELECT|INSERT|CREATE|UPDATE|DELETE|DROP|ALTER|WITH)\b/.test(s) || lines.every(l => /^\s*--\s/.test(l))) return 'sql';
    if (/^(?:\s*\/\*[\s\S]*?\*\/\s*)+$/.test(s)) return 'css'; // an outline of /* sections */
    if (/^#{1,6}\s+\S/.test(s)) return 'md';
    if (/^[[{]/.test(s) && /"[^"\n]+"\s*:/.test(s) && !/;\s*$/m.test(s) && !/\bfunction\b|=>/.test(s)) return 'json';
    if (/^(?:<!--[\s\S]*?-->\s*)*<[!a-zA-Z/]/.test(s) || /^<<<<<<< /.test(s)) return 'html';
    const bare = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/[^\n]*/g, '$1');
    const js = /\b(?:function|return)\b|\b(?:if|for|while|switch)\s*\(|\}\s*else\b|(?<![=!])[!=]==(?!=)|\b(?:const|let)\s|\bvar\s+[\w$]|=>|\b(?:document|console|window|Logger|SpreadsheetApp|localStorage|Math|JSON)\.|addEventListener|\basync\s|\bawait\s/.test(bare);
    if (js) return /\b(?:SpreadsheetApp|Logger\.|DriveApp|DocumentApp|GmailApp|onEdit\(|onOpen\()/.test(s) ? 'gs' : 'js';
    const blines = bare.split('\n').filter(l => l.trim());
    if (/\{[^{}]*[\w-]+\s*:[^{}]*\}/.test(bare) || /^\s*@(?:media|import|charset|keyframes|font-face|supports)\b/m.test(bare) || /^\s*:root\b/m.test(bare)
      || (blines.length && blines.every(l => /^\s*[\w-]+\s*:\s*[^;]+;\s*$/.test(l)))) return 'css';
    if (/[\w$]\s*\([^)]*\)\s*;\s*$/m.test(bare) || /^\s*[\w$.]+\s*=\s*[^=\s]/m.test(bare)) return 'js';
    return null;
  }

  const LANG = {
    html: { file: 'index.html', ext: 'html?', label: 'HTML', icon: '&lt;/&gt;', hl: hlHTML },
    css: { file: 'style.css', ext: 'css', label: 'CSS', icon: '#', hl: hlCSS },
    js: { file: 'script.js', ext: 'js', label: 'JavaScript', icon: 'JS', hl: hlJS },
    gs: { file: 'Code.gs', ext: 'gs', label: 'Apps Script', icon: 'GS', hl: hlJS },
    json: { file: 'data.json', ext: 'json', label: 'JSON', icon: '{ }', hl: hlJSON },
    sql: { file: 'query.sql', ext: 'sql', label: 'SQL', icon: 'SQL', hl: hlSQL },
    md: { file: 'README.md', ext: 'md', label: 'Markdown', icon: 'M&#8595;', hl: hlMD },
  };

  // The instruction right before a block often names the file ("Open
  // style.css and add:"); so does a comment at its top.
  function fileFor(lang, el, text) {
    if (el.dataset.file) return el.dataset.file;
    const re = new RegExp(`(?:[\\w.-]+/)*[\\w-]+\\.(?:${LANG[lang].ext})\\b`, 'gi');
    let prev = el.previousElementSibling || (el.parentElement && el.parentElement.previousElementSibling);
    for (let hops = 0; prev && hops < 2; hops++, prev = prev.previousElementSibling) {
      const found = prev.textContent.match(re);
      if (found) return found[found.length - 1].split('/').pop();
    }
    const first = text.split('\n')[0];
    if (/^\s*(\/\*|\/\/|<!--)/.test(first)) { const f = first.match(re); if (f) return f[0].split('/').pop(); }
    return LANG[lang].file;
  }

  function dedent(text) {
    const lines = text.split('\n');
    const ind = Math.min(...lines.filter(l => l.trim()).map(l => /^ */.exec(l)[0].length));
    return ind > 0 && isFinite(ind) ? lines.map(l => l.slice(ind)).join('\n') : text;
  }

  // Move the block's own margin classes (mb-2, mt-3...) onto the window.
  function makeWindow(pre, kind) {
    const w = document.createElement('div');
    w.className = `cw cw-${kind}`;
    [...pre.classList].filter(c => /^m[tbsexy]?-\d$/.test(c)).forEach(c => w.classList.add(c));
    pre.parentNode.insertBefore(w, pre);
    return w;
  }

  function codeOf(pre) {
    let code = pre.querySelector(':scope > code');
    if (!code || pre.children.length !== 1) code = null;
    return code;
  }

  function build(pre) {
    if (pre.closest('.cw') || pre.dataset.window === 'none' || pre.closest('[data-window="none"]')) return;
    const code = codeOf(pre);
    const holder = code || pre;
    const rich = !!holder.querySelector('*:not(br)'); // already colored by hand (spans, <mark>): keep it
    const raw = holder.querySelector('br') ? holder.innerText : holder.textContent;
    const text = dedent(raw.replace(/^\n/, '').replace(/\s+$/, ''));
    let lang = pre.dataset.lang || detect(text);
    if (lang === 'js' && /^\/compsci\//.test(location.pathname)) lang = 'gs'; // CS types it in Google Apps Script
    if (!lang || (lang !== 'terminal' && !LANG[lang])) return;

    if (lang === 'terminal') {
      const w = makeWindow(pre, 'term');
      // data-path="~/Desktop/portfolio-repo": the folder Git Bash was opened in (Ch 11, teacher 12/9)
      const path = /^~(\/[\w./-]*)?$/.test(pre.dataset.path || '') ? pre.dataset.path : '~';
      w.innerHTML = `<div class="cw-titlebar" aria-hidden="true"><span class="cw-gitico"></span>MINGW64:/c/Users/student${esc(path.slice(1))}<span class="cw-winbtns"><span>&#8212;</span><span>&#9744;</span><span>&#10005;</span></span></div>`
        + `<div class="cw-prompt" aria-hidden="true"><span class="t-user">student@CHS-LAPTOP</span> <span class="t-mingw">MINGW64</span> <span class="t-path">${esc(path)}</span></div>`;
      w.appendChild(pre);
      if (rich) return;
      const html = text.split('\n').map(l => {
        if (/^\s*#/.test(l)) return span('com', l);
        const c = l.replace(/^\s*\$\s+/, '');
        if (isCmd(c)) return `<span class="t-cmdline">${esc(c)}</span>`;
        return l.trim() ? span('out', l) : '';
      }).join('\n');
      if (code) code.innerHTML = html; else pre.innerHTML = `<code>${html}</code>`;
      return;
    }

    const L = LANG[lang];
    const file = fileFor(lang, pre, text);
    const w = makeWindow(pre, 'vscode');
    const lines = (rich ? raw.replace(/^\n/, '').replace(/\s+$/, '') : text).split('\n').length;
    w.innerHTML = `<div class="cw-tabs" aria-hidden="true"><div class="cw-tab"><span class="cw-ico cw-ico-${lang}">${L.icon}</span>${esc(file)}</div></div>`
      + `<div class="cw-body"><div class="cw-gutter" aria-hidden="true">${Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</div></div>`
      + `<div class="cw-status" aria-hidden="true"><span>Spaces: ${lang === 'gs' || lang === 'json' ? 2 : 4}</span><span>UTF-8</span><span>${L.label}</span></div>`;
    w.querySelector('.cw-body').appendChild(pre);
    if (rich) {
      const first = holder.firstChild, last = holder.lastChild;
      if (first && first.nodeType === 3) first.nodeValue = first.nodeValue.replace(/^\n/, '');
      if (last && last.nodeType === 3) last.nodeValue = last.nodeValue.replace(/\s+$/, '');
      return;
    }
    const html = L.hl(text);
    if (code) code.innerHTML = html; else pre.innerHTML = `<code>${html}</code>`;
  }

  // Code written as a dark monospace panel instead of a <pre> (a few WD1
  // examples): HTML/CSS/JS ones become a <pre class="no-copy"> first.
  function fromPanel(div) {
    const text = div.innerText.replace(/\s+$/, '');
    const lang = detect(text);
    if (!['html', 'css', 'js'].includes(lang)) return;
    const pre = document.createElement('pre');
    pre.className = 'no-copy ' + [...div.classList].filter(c => /^m[tbsexy]?-\d$/.test(c)).join(' ');
    pre.textContent = text;
    div.replaceWith(pre);
    build(pre);
  }

  function run() {
    document.querySelectorAll('.bg-dark.font-monospace:not(pre)').forEach(d => { try { fromPanel(d); } catch (e) { /* leave it */ } });
    document.querySelectorAll('pre').forEach(p => { try { build(p); } catch (e) { /* leave it as it was */ } });
  }
  window.__codeWindow = { detect, hlHTML, hlCSS, hlJS, run };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
