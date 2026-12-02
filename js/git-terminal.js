// js/git-terminal.js — Git Terminal practice page (year2/git-terminal.html)
// A pretend Git Bash and a pretend GitHub that run entirely in the browser, for Web Design 2
// Chapter 11. Student Chromebooks can't run Git Bash and the district blocks github.com
// (teacher, 2026-11-30), so this is how students finish the Chapter 11 milestones at home.
// The commands are the same ones the Ch 11 chapter page uses. State saves to the class
// server (server/routes/gitLab.js) and to localStorage as a backup.
import { getLoggedInUser } from '/js/modules/user-session.js';
import { STARTER } from '/js/git-terminal-starter.js';

const HOME = '/c/Users/student';
const MAX_STATE = 470 * 1024;
const BIN = '\u0000BIN:';            // binary file marker: BIN + mime + ':' + bytes
const GH_RE = /^https?:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
const USER_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const me = getLoggedInUser() || {};
const params = new URLSearchParams(location.search);
const isStaff = String(me.role || '').toLowerCase() === 'admin' || String(me.role || '').toLowerCase() === 'teacher' || me.section_id === 'Teacher';
const viewing = isStaff && params.get('student') ? params.get('student') : null;   // teacher: read-only view
const studentId = viewing || me.student_id || me.studentId || '';
const readOnly = !!viewing;
const LOCAL_KEY = 'gitTerminalState:' + studentId;

let S = null;

// ---------- file system ----------
const dir = (c = {}) => ({ t: 'd', c });
const fileNode = (s = '') => ({ t: 'f', s });
function freshState(keepUser) {
    return {
        v: 1, cwd: HOME + '/Desktop', global: {}, hist: [],
        fs: dir({ c: dir({ Users: dir({ student: dir({ Desktop: dir(), Documents: dir(), Downloads: dir() }) }) }) }),
        gh: { user: keepUser || '', repos: {} }
    };
}
const parts = p => p.split('/').filter(Boolean);
function absPath(p) {
    if (p == null || p === '') return S.cwd;
    p = String(p).replace(/\\/g, '/');
    if (p === '~' || p.startsWith('~/')) p = HOME + p.slice(1);
    else if (/^[A-Za-z]:\//.test(p)) p = '/' + p[0].toLowerCase() + p.slice(2);
    else if (!p.startsWith('/')) p = S.cwd + '/' + p;
    const out = [];
    for (const x of p.split('/')) { if (!x || x === '.') continue; if (x === '..') out.pop(); else out.push(x); }
    return '/' + out.join('/');
}
function getNode(abs) { let n = S.fs; for (const x of parts(abs)) { if (!n || n.t !== 'd') return null; n = n.c[x]; } return n || null; }
function splitParent(abs) { const p = parts(abs); const name = p.pop(); const parentPath = '/' + p.join('/'); return { parent: getNode(parentPath), parentPath, name }; }
const showPath = abs => abs === HOME ? '~' : abs.startsWith(HOME + '/') ? '~' + abs.slice(HOME.length) : abs;
function winPath(abs) { const p = parts(abs); return p.length && p[0].length === 1 ? p[0].toUpperCase() + ':/' + p.slice(1).join('/') : abs; }
const clone = o => JSON.parse(JSON.stringify(o));
const isBin = s => typeof s === 'string' && s.startsWith(BIN);
const binInfo = s => { const [mime, size] = s.slice(BIN.length).split(':'); return { mime, size: +size || 0 }; };
const kb = n => (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';

// ---------- repositories ----------
function findRepo(abs = S.cwd) {
    const p = parts(abs);
    for (;;) {
        const path = '/' + p.join('/'), n = getNode(path);
        if (n && n.t === 'd' && n.c['.git'] && n.c['.git'].repo) return { root: path, node: n, repo: n.c['.git'].repo };
        if (!p.length) return null; p.pop();
    }
}
function newRepo() { return { cfg: {}, index: {}, commits: {}, branches: {}, head: 'master', remotes: {}, upstream: {}, refs: {} }; }
function walkFiles(node, prefix, out) {
    for (const [name, ch] of Object.entries(node.c)) {
        if (name === '.git') continue;
        const p = prefix ? prefix + '/' + name : name;
        if (ch.t === 'd') walkFiles(ch, p, out); else out[p] = ch.s;
    }
    return out;
}
const workTree = r => walkFiles(r.node, '', {});
const headId = repo => repo.branches[repo.head] || null;
const treeOf = (repo, id) => id ? { ...repo.commits[id].tree } : {};
function relTo(root, abs) { if (abs === root) return ''; return abs.startsWith(root + '/') ? abs.slice(root.length + 1) : null; }
function newId() { const a = new Uint8Array(20); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); }
function gitDate(ms) {
    const d = new Date(ms), pad = n => String(n).padStart(2, '0');
    const off = -d.getTimezoneOffset(), oa = Math.abs(off);
    return `${'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[d.getDay()]} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[d.getMonth()]} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${d.getFullYear()} ${off >= 0 ? '+' : '-'}${pad(Math.floor(oa / 60))}${pad(oa % 60)}`;
}
function ancestors(commits, id) { const seen = new Set(); while (id && commits[id] && !seen.has(id)) { seen.add(id); id = commits[id].parent; } return seen; }
const ident = r => ({ name: r.repo.cfg.name || S.global.name || '', email: r.repo.cfg.email || S.global.email || '' });
function setWorkTree(r, from, to) {
    // remove files tracked in `from` but not in `to`, then write `to`
    for (const p of Object.keys(from)) if (!(p in to)) { const { parent, name } = splitParent(r.root + '/' + p); if (parent) delete parent.c[name]; }
    for (const [p, s] of Object.entries(to)) writeFile(r.root + '/' + p, s, true);
}
function writeFile(abs, s, mkParents) {
    const segs = parts(abs), name = segs.pop();
    let n = S.fs;
    for (const x of segs) { if (!n.c[x]) { if (!mkParents) return false; n.c[x] = dir(); } n = n.c[x]; if (n.t !== 'd') return false; }
    n.c[name] = fileNode(s); return true;
}

// ---------- terminal output ----------
const outEl = () => $('#gt-out');
function print(text = '', cls = '') {
    const d = document.createElement('div');
    d.className = 'gt-line' + (cls ? ' ' + cls : '');
    d.textContent = text;
    outEl().appendChild(d);
}
function printHTML(html) { const d = document.createElement('div'); d.className = 'gt-line'; d.innerHTML = html; outEl().appendChild(d); }
const err = t => print(t, 'gt-err');
function promptHTML() {
    const r = findRepo();
    return `<span class="gt-user">student@CHS-LAPTOP</span> <span class="gt-mingw">MINGW64</span> <span class="gt-path">${esc(showPath(S.cwd))}</span>${r ? ` <span class="gt-branch">(${esc(r.repo.head)})</span>` : ''}`;
}
function refreshPrompt() { $('#gt-prompt').innerHTML = promptHTML(); }
function scrollDown() { const t = $('#gt-term'); t.scrollTop = t.scrollHeight; }

// ---------- command line parsing ----------
function tokenize(line) {
    const toks = []; let cur = '', q = null, has = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (q) { if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) cur += line[++i]; else cur += c; continue; }
        if (c === '"' || c === "'") { q = c; has = true; continue; }
        if (c === '\\' && i + 1 < line.length) { cur += line[++i]; has = true; continue; }
        if (c === ' ' || c === '\t') { if (cur || has) toks.push(cur); cur = ''; has = false; continue; }
        if (c === '&' && line[i + 1] === '&') { if (cur || has) toks.push(cur); toks.push({ op: '&&' }); cur = ''; has = false; i++; continue; }
        if (c === '>') { if (cur || has) toks.push(cur); cur = ''; has = false; if (line[i + 1] === '>') { toks.push({ op: '>>' }); i++; } else toks.push({ op: '>' }); continue; }
        cur += c;
    }
    if (q) return { error: 'bash: unexpected EOF while looking for matching `' + q + "'" };
    if (cur || has) toks.push(cur);
    return { toks };
}

async function runLine(line) {
    const { toks, error } = tokenize(line);
    if (error) { err(error); return; }
    let cmd = [];
    const groups = [];
    for (const t of toks) { if (t && t.op === '&&') { groups.push(cmd); cmd = []; } else cmd.push(t); }
    groups.push(cmd);
    for (const g of groups) { if (!g.length) continue; const ok = await runCommand(g); if (ok === false) break; }
}

// ---------- commands ----------
const COMMANDS = {
    help() {
        print('Commands that work in this practice terminal:');
        print('  pwd  ls [-a] [-R]  cd  mkdir [-p]  touch  cat  echo  cp [-r]  mv  rm [-r]  clear  history');
        print('  notepad FILE   (opens a text editor; nano and code work too)');
        print('  start FILE.html   (opens a preview of the page)');
        print('  git: init  config  status  add  commit -m  log [--oneline]  branch  checkout  switch');
        print('       remote  push  pull  clone  --version');
        print('The Practice GitHub tab is your GitHub. github.com addresses here go to it.');
        return true;
    },
    clear() { outEl().innerHTML = ''; return true; },
    pwd() { print(S.cwd); return true; },
    whoami() { print('student'); return true; },
    date() { print(gitDate(Date.now()).replace(/ ([+-]\d{4})$/, '')); return true; },
    history() { S.hist.slice(-50).forEach((h, i) => print(String(i + 1).padStart(5) + '  ' + h)); return true; },
    exit() { print('This practice terminal stays open. Your work is saved. Close the tab when you\'re done.'); return true; },
    cls() { err('bash: cls: command not found'); print('(Tip: cls is a Command Prompt command. In Git Bash, type clear.)', 'gt-tip'); return false; },
    dir() { err('bash: dir: command not found'); print('(Tip: dir is a Command Prompt command. In Git Bash, type ls.)', 'gt-tip'); return false; },
    cd(a) {
        const target = a[0] === undefined ? HOME : a[0] === '-' ? (S.prev || S.cwd) : a[0];
        const abs = absPath(target), n = getNode(abs);
        if (!n) { err(`bash: cd: ${a[0]}: No such file or directory`); return false; }
        if (n.t !== 'd') { err(`bash: cd: ${a[0]}: Not a directory`); return false; }
        S.prev = S.cwd; S.cwd = abs; return true;
    },
    ls(a) {
        const flags = a.filter(x => x.startsWith('-') && x.length > 1).join('');
        const all = flags.includes('a'), rec = flags.includes('R');
        const targets = a.filter(x => !x.startsWith('-') || x === '-');
        const list = targets.length ? targets : ['.'];
        let ok = true;
        const names = n => Object.keys(n.c).filter(k => all || !k.startsWith('.')).sort();
        const fmt = (n, keys) => keys.map(k => n.c[k].t === 'd' ? `<span class="gt-dir">${esc(k)}</span>` : esc(k)).join('  ');
        const listDir = (abs, label, first) => {
            const n = getNode(abs);
            let keys = names(n);
            if (rec || list.length > 1) printHTML(`${first ? '' : '<br>'}${esc(label)}:`);
            const shown = all ? ['.', '..', ...keys] : keys;
            if (shown.length) printHTML(all ? ['<span class="gt-dir">.</span>', '<span class="gt-dir">..</span>', fmt(n, keys)].filter(Boolean).join('  ') : fmt(n, keys));
            if (rec) for (const k of keys) if (n.c[k].t === 'd' && k !== '.git') listDir(abs + '/' + k, (label === '.' ? '.' : label) + '/' + k, false);
        };
        list.forEach((t, i) => {
            const abs = absPath(t), n = getNode(abs);
            if (!n) { err(`ls: cannot access '${t}': No such file or directory`); ok = false; return; }
            if (n.t === 'f') { print(t); return; }
            listDir(abs, rec && t === '.' ? '.' : t, i === 0);
        });
        return ok;
    },
    mkdir(a) {
        const p = a.includes('-p'); let ok = true;
        for (const t of a.filter(x => !x.startsWith('-'))) {
            const abs = absPath(t);
            if (getNode(abs)) { if (!p) { err(`mkdir: cannot create directory '${t}': File exists`); ok = false; } continue; }
            const { parent, name } = splitParent(abs);
            if (!parent) {
                if (!p) { err(`mkdir: cannot create directory '${t}': No such file or directory`); ok = false; continue; }
                let n = S.fs;
                for (const x of parts(abs)) { if (!n.c[x]) n.c[x] = dir(); n = n.c[x]; if (n.t !== 'd') { err(`mkdir: cannot create directory '${t}': Not a directory`); ok = false; break; } }
                continue;
            }
            if (parent.t !== 'd') { err(`mkdir: cannot create directory '${t}': Not a directory`); ok = false; continue; }
            parent.c[name] = dir();
        }
        if (!a.filter(x => !x.startsWith('-')).length) { err('mkdir: missing operand'); return false; }
        return ok;
    },
    touch(a) {
        if (!a.length) { err('touch: missing file operand'); return false; }
        let ok = true;
        for (const t of a) {
            const abs = absPath(t);
            if (getNode(abs)) continue;
            const { parent, name } = splitParent(abs);
            if (!parent || parent.t !== 'd') { err(`touch: cannot touch '${t}': No such file or directory`); ok = false; continue; }
            parent.c[name] = fileNode('');
        }
        return ok;
    },
    cat(a) {
        if (!a.length) { err('cat: missing file operand'); return false; }
        let ok = true;
        for (const t of a) {
            const n = getNode(absPath(t));
            if (!n) { err(`cat: ${t}: No such file or directory`); ok = false; continue; }
            if (n.t === 'd') { err(`cat: ${t}: Is a directory`); ok = false; continue; }
            if (isBin(n.s)) { const b = binInfo(n.s); print(`(${t} is a binary file: ${b.mime}, ${kb(b.size)})`); continue; }
            n.s.split('\n').forEach((l, i, arr) => { if (i < arr.length - 1 || l !== '') print(l); });
        }
        return ok;
    },
    echo(a, redirect) {
        const text = a.join(' ');
        if (!redirect) { print(text); return true; }
        const abs = absPath(redirect.file), n = getNode(abs);
        if (n && n.t === 'd') { err(`bash: ${redirect.file}: Is a directory`); return false; }
        const { parent, name } = splitParent(abs);
        if (!parent || parent.t !== 'd') { err(`bash: ${redirect.file}: No such file or directory`); return false; }
        parent.c[name] = fileNode(redirect.append && n ? n.s + text + '\n' : text + '\n');
        return true;
    },
    cp(a) {
        const r = a.some(x => /^-[a-zA-Z]*[rR]/.test(x));
        const args = a.filter(x => !x.startsWith('-'));
        if (args.length < 2) { err(args.length ? `cp: missing destination file operand after '${args[0]}'` : 'cp: missing file operand'); return false; }
        const destArg = args.pop(); let ok = true;
        for (const src of args) {
            const sAbs = absPath(src), sn = getNode(sAbs);
            if (!sn) { err(`cp: cannot stat '${src}': No such file or directory`); ok = false; continue; }
            if (sn.t === 'd' && !r) { err(`cp: -r not specified; omitting directory '${src}'`); ok = false; continue; }
            let dAbs = absPath(destArg); const dn = getNode(dAbs);
            if (dn && dn.t === 'd') dAbs = dAbs + '/' + parts(sAbs).pop();
            if (dAbs === sAbs || dAbs.startsWith(sAbs + '/')) { err(`cp: cannot copy a directory, '${src}', into itself`); ok = false; continue; }
            const { parent, name } = splitParent(dAbs);
            if (!parent || parent.t !== 'd') { err(`cp: cannot create regular file '${destArg}': No such file or directory`); ok = false; continue; }
            parent.c[name] = clone(sn);
        }
        return ok;
    },
    mv(a) {
        const args = a.filter(x => !x.startsWith('-'));
        if (args.length < 2) { err(args.length ? `mv: missing destination file operand after '${args[0]}'` : 'mv: missing file operand'); return false; }
        const destArg = args.pop(); let ok = true;
        for (const src of args) {
            const sAbs = absPath(src), sn = getNode(sAbs);
            if (!sn) { err(`mv: cannot stat '${src}': No such file or directory`); ok = false; continue; }
            let dAbs = absPath(destArg); const dn = getNode(dAbs);
            if (dn && dn.t === 'd') dAbs = dAbs + '/' + parts(sAbs).pop();
            if (dAbs === sAbs) continue;
            if (dAbs.startsWith(sAbs + '/')) { err(`mv: cannot move '${src}' to a subdirectory of itself`); ok = false; continue; }
            const { parent, name } = splitParent(dAbs);
            if (!parent || parent.t !== 'd') { err(`mv: cannot move '${src}' to '${destArg}': No such file or directory`); ok = false; continue; }
            const from = splitParent(sAbs);
            delete from.parent.c[from.name];
            parent.c[name] = sn;
            if (S.cwd === sAbs || S.cwd.startsWith(sAbs + '/')) S.cwd = dAbs + S.cwd.slice(sAbs.length);
        }
        return ok;
    },
    rm(a) {
        const flags = a.filter(x => x.startsWith('-')).join(''), r = /[rR]/.test(flags), f = flags.includes('f');
        const args = a.filter(x => !x.startsWith('-'));
        if (!args.length) { err('rm: missing operand'); return false; }
        let ok = true;
        for (const t of args) {
            const abs = absPath(t);
            if (abs === '/' || abs === HOME || abs === '/c' || abs === '/c/Users' || abs === HOME + '/Desktop') { err(`rm: refusing to remove '${t}' in the practice terminal`); ok = false; continue; }
            const n = getNode(abs);
            if (!n) { if (!f) { err(`rm: cannot remove '${t}': No such file or directory`); ok = false; } continue; }
            if (n.t === 'd' && !r) { err(`rm: cannot remove '${t}': Is a directory`); ok = false; continue; }
            const { parent, name } = splitParent(abs); delete parent.c[name];
            if (S.cwd === abs || S.cwd.startsWith(abs + '/')) S.cwd = splitParent(abs).parentPath;
        }
        return ok;
    },
    notepad(a) {
        if (!a[0]) { err('Usage: notepad FILE   (for example: notepad index.html)'); return false; }
        const abs = absPath(a[0]), n = getNode(abs);
        if (n && n.t === 'd') { err(`${a[0]} is a folder, not a file.`); return false; }
        if (n && isBin(n.s)) { err(`${a[0]} is a binary file (like a picture). Notepad can't edit it.`); return false; }
        if (!n) { const { parent } = splitParent(abs); if (!parent || parent.t !== 'd') { err(`Notepad: can't find the folder for ${a[0]}.`); return false; } }
        openEditor(abs, a[0]);
        return true;
    },
    start(a) {
        if (!a[0]) { err('Usage: start FILE.html'); return false; }
        const abs = absPath(a[0]), n = getNode(abs);
        if (!n || n.t !== 'f') { err(`The system cannot find the file ${a[0]}.`); return false; }
        if (!/\.html?$/i.test(abs)) { err('The practice terminal can only open .html pages.'); return false; }
        openPreview(abs);
        return true;
    },
    async git(a) { return gitCommand(a); }
};
COMMANDS.nano = COMMANDS.notepad; COMMANDS.code = COMMANDS.notepad; COMMANDS.vim = COMMANDS.notepad; COMMANDS.vi = COMMANDS.notepad;
COMMANDS.open = COMMANDS.start; COMMANDS.explorer = COMMANDS.start;

async function runCommand(tokens) {
    // pull out > / >> redirection (echo only)
    let redirect = null; const args = [];
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t && (t.op === '>' || t.op === '>>')) { const f = tokens[i + 1]; if (typeof f !== 'string') { err("bash: syntax error near unexpected token `newline'"); return false; } redirect = { file: f, append: t.op === '>>' }; i++; continue; }
        args.push(t);
    }
    const [name, ...rest] = args;
    const fn = COMMANDS[name];
    if (!fn) { err(`bash: ${name}: command not found`); return false; }
    if (redirect && name !== 'echo') { err('The practice terminal only supports > with echo.'); return false; }
    return await fn(rest, redirect);
}

// ---------- git ----------
const GIT_VERSION = 'git version 2.47.1.windows.1';
function needRepo() {
    const r = findRepo();
    if (!r) { err('fatal: not a git repository (or any of the parent directories): .git'); return null; }
    return r;
}
async function gitCommand(a) {
    const [sub, ...rest] = a;
    if (!sub || sub === 'help' || sub === '--help') {
        print('usage: git <command> [<args>]');
        print('These git commands work here: init, config, status, add, commit, log, branch,');
        print('checkout, switch, remote, push, pull, clone, --version');
        return true;
    }
    if (sub === '--version' || sub === 'version') { print(GIT_VERSION); return true; }
    const g = GIT[sub];
    if (!g) { err(`git: '${sub}' is not a git command. See 'git --help'.`); if (sub === 'merge' || sub === 'rebase') print('(The practice terminal doesn\'t do merges. In class we practice merge conflicts on paper.)', 'gt-tip'); return false; }
    return await g(rest);
}

const GIT = {
    init(a) {
        const target = a.find(x => !x.startsWith('-'));
        if (target) { const ab = absPath(target); if (!getNode(ab)) { const { parent, name } = splitParent(ab); if (!parent) { err(`fatal: cannot mkdir ${target}: No such file or directory`); return false; } parent.c[name] = dir(); } }
        const abs = target ? absPath(target) : S.cwd, n = getNode(abs);
        if (!n || n.t !== 'd') { err(`fatal: cannot init in '${target || abs}': Not a directory`); return false; }
        if (n.c['.git'] && n.c['.git'].repo) { print(`Reinitialized existing Git repository in ${winPath(abs)}/.git/`); return true; }
        if (!S.global.defaultBranch) {
            print("hint: Using 'master' as the name for the initial branch. This default branch name", 'gt-hint');
            print("hint: is subject to change. To configure the initial branch name to use in all", 'gt-hint');
            print("hint: of your new repositories, which will suppress this warning, call:", 'gt-hint');
            print('hint:', 'gt-hint'); print('hint: \tgit config --global init.defaultBranch <name>', 'gt-hint');
        }
        const repo = newRepo(); if (S.global.defaultBranch) repo.head = S.global.defaultBranch;
        n.c['.git'] = { t: 'd', c: {}, repo };
        print(`Initialized empty Git repository in ${winPath(abs)}/.git/`);
        return true;
    },
    config(a) {
        const global = a.includes('--global'), list = a.includes('--list') || a.includes('-l');
        const args = a.filter(x => !x.startsWith('--') && x !== '-l');
        const r = findRepo();
        if (list) {
            const g = S.global, l = r ? r.repo.cfg : {};
            if (g.name) print('user.name=' + g.name); if (g.email) print('user.email=' + g.email);
            if (l.name) print('user.name=' + l.name); if (l.email) print('user.email=' + l.email);
            return true;
        }
        const key = args[0], val = args.slice(1).join(' ');
        const map = { 'user.name': 'name', 'user.email': 'email', 'init.defaultbranch': 'defaultBranch' };
        const k = map[String(key || '').toLowerCase()];
        if (!k) { err(key ? `error: key '${key}' isn't supported in the practice terminal` : 'usage: git config [--global] user.name "Your Name"'); return false; }
        if (!global && !r) { err('fatal: not in a git directory'); print('(Tip: run git config inside your repo after git init, or add --global.)', 'gt-tip'); return false; }
        const store = global ? S.global : r.repo.cfg;
        if (!val) { const v = store[k] || (global ? '' : S.global[k] || ''); if (v) print(v); return !!v; }
        store[k] = val;
        return true;
    },
    status() {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo, head = treeOf(repo, headId(repo)), idx = repo.index, work = workTree(r);
        print(`On branch ${repo.head}`);
        const up = repo.upstream[repo.head];
        if (up && headId(repo)) {
            const remoteId = repo.refs[up];
            if (remoteId === headId(repo)) print(`Your branch is up to date with '${up}'.`);
            else if (remoteId && ancestors(repo.commits, headId(repo)).has(remoteId)) { const n = countBetween(repo, remoteId, headId(repo)); print(`Your branch is ahead of '${up}' by ${n} commit${n === 1 ? '' : 's'}.`); print('  (use "git push" to publish your local commits)'); }
        }
        if (!headId(repo)) { print(''); print('No commits yet'); }
        const staged = [], unstaged = [], untracked = [];
        for (const p of new Set([...Object.keys(head), ...Object.keys(idx)])) {
            if (!(p in idx)) staged.push(['deleted', p]);
            else if (!(p in head)) staged.push(['new file', p]);
            else if (head[p] !== idx[p]) staged.push(['modified', p]);
        }
        for (const p of Object.keys(idx)) { if (!(p in work)) unstaged.push(['deleted', p]); else if (work[p] !== idx[p]) unstaged.push(['modified', p]); }
        const trackedDirs = new Set(); Object.keys(idx).forEach(p => { const s = p.split('/'); for (let i = 1; i < s.length; i++) trackedDirs.add(s.slice(0, i).join('/')); });
        const shown = new Set();
        for (const p of Object.keys(work).sort()) {
            if (p in idx) continue;
            const s = p.split('/'); let label = p;
            for (let i = 1; i < s.length; i++) { const d = s.slice(0, i).join('/'); if (!trackedDirs.has(d)) { label = d + '/'; break; } }
            if (!shown.has(label)) { shown.add(label); untracked.push(label); }
        }
        if (staged.length) { print(''); print('Changes to be committed:'); print('  (use "git restore --staged <file>..." to unstage)'); staged.sort((x, y) => x[1] < y[1] ? -1 : 1).forEach(([k, p]) => print(`\t${(k + ':').padEnd(12)}${p}`, 'gt-ok')); }
        if (unstaged.length) { print(''); print('Changes not staged for commit:'); print('  (use "git add <file>..." to update what will be committed)'); unstaged.forEach(([k, p]) => print(`\t${(k + ':').padEnd(12)}${p}`, 'gt-err')); }
        if (untracked.length) { print(''); print('Untracked files:'); print('  (use "git add <file>..." to include in what will be committed)'); untracked.forEach(p => print('\t' + p, 'gt-err')); }
        print('');
        if (!staged.length && !unstaged.length && !untracked.length) print(headId(repo) ? 'nothing to commit, working tree clean' : 'nothing to commit (create/copy files and use "git add" to track)');
        else if (!staged.length) print(unstaged.length ? 'no changes added to commit (use "git add" and/or "git commit -a")' : 'nothing added to commit but untracked files present (use "git add" to track)');
        return true;
    },
    add(a) {
        const r = needRepo(); if (!r) return false;
        const specs = a.filter(x => !x.startsWith('-') || x === '-');
        const allFlag = a.includes('-A') || a.includes('--all');
        if (!specs.length && !allFlag) { print('Nothing specified, nothing added.'); print("hint: Maybe you wanted to say 'git add .'?", 'gt-hint'); return true; }
        const work = workTree(r), idx = r.repo.index;
        const paths = allFlag && !specs.length ? [''] : [];
        for (const sp of specs) {
            const rel = relTo(r.root, absPath(sp));
            if (rel === null) { err(`fatal: ${sp}: '${sp}' is outside repository at '${winPath(r.root)}'`); return false; }
            paths.push(rel);
        }
        for (const rel of paths) {
            const match = p => rel === '' || p === rel || p.startsWith(rel + '/');
            const hits = [...Object.keys(work).filter(match), ...Object.keys(idx).filter(match)];
            if (!hits.length) { err(`fatal: pathspec '${specs[paths.indexOf(rel)] ?? rel}' did not match any files`); return false; }
            for (const p of Object.keys(work)) if (match(p)) idx[p] = work[p];
            for (const p of Object.keys(idx)) if (match(p) && !(p in work)) delete idx[p];
        }
        return true;
    },
    commit(a) {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo;
        let msg = null, all = false;
        for (let i = 0; i < a.length; i++) {
            const t = a[i];
            if (t === '-a' || t === '--all') all = true;
            else if (t === '-m' || t === '--message' || t === '-am' || t === '-ma') { if (t === '-am' || t === '-ma') all = true; msg = a[i + 1]; i++; }
            else if (/^-m./.test(t)) msg = t.slice(2);
            else if (t.startsWith('--message=')) msg = t.slice(10);
        }
        if (all) { const work = workTree(r); for (const p of Object.keys(repo.index)) { if (p in work) repo.index[p] = work[p]; else delete repo.index[p]; } }
        if (msg === undefined) { err("error: switch `m' requires a value"); return false; }
        const head = treeOf(repo, headId(repo));
        const changed = new Set([...Object.keys(head), ...Object.keys(repo.index)].filter(p => head[p] !== repo.index[p]));
        if (!changed.size) {
            print(`On branch ${repo.head}`);
            const work = workTree(r);
            const untracked = Object.keys(work).some(p => !(p in repo.index));
            const unstaged = Object.keys(repo.index).some(p => work[p] !== repo.index[p]);
            print(unstaged ? 'Changes not staged for commit. Run "git add" first.' : untracked ? 'nothing added to commit but untracked files present (use "git add" to track)' : 'nothing to commit, working tree clean');
            return false;
        }
        const id = ident(r);
        if (!id.name || !id.email) {
            err('Author identity unknown'); print('');
            print('*** Please tell me who you are.'); print(''); print('Run'); print('');
            print('  git config user.email "you@example.com"'); print('  git config user.name "Your Name"'); print('');
            print("to set your account's default identity.");
            err('fatal: unable to auto-detect email address');
            return false;
        }
        if (msg === null) { err('Aborting commit: the practice terminal needs your message on the same line.'); print('Type: git commit -m "say what changed"', 'gt-tip'); return false; }
        if (!msg.trim()) { err('Aborting commit due to empty commit message.'); return false; }
        const parent = headId(repo), cid = newId();
        repo.commits[cid] = { id: cid, parent, msg, author: id.name, email: id.email, date: Date.now(), tree: { ...repo.index } };
        repo.branches[repo.head] = cid;
        let ins = 0, del = 0; const created = [], deleted = [];
        for (const p of changed) {
            const before = head[p], after = repo.index[p];
            const bl = before === undefined || isBin(before) ? [] : before.split('\n'), al = after === undefined || isBin(after) ? [] : after.split('\n');
            if (before === undefined) created.push(p); if (after === undefined) deleted.push(p);
            const count = arr => arr.reduce((m, l) => m.set(l, (m.get(l) || 0) + 1), new Map());
            const bc = count(bl), ac = count(al);
            for (const [l, n] of ac) ins += Math.max(0, n - (bc.get(l) || 0));
            for (const [l, n] of bc) del += Math.max(0, n - (ac.get(l) || 0));
        }
        print(`[${repo.head}${parent ? '' : ' (root-commit)'} ${cid.slice(0, 7)}] ${msg}`);
        print(` ${changed.size} file${changed.size === 1 ? '' : 's'} changed${ins ? `, ${ins} insertion${ins === 1 ? '' : 's'}(+)` : ''}${del ? `, ${del} deletion${del === 1 ? '' : 's'}(-)` : ''}`);
        created.sort().forEach(p => print(` create mode 100644 ${p}`));
        deleted.sort().forEach(p => print(` delete mode 100644 ${p}`));
        return true;
    },
    log(a) {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo, oneline = a.includes('--oneline');
        let id = headId(repo);
        if (!id) { err(`fatal: your current branch '${repo.head}' does not have any commits yet`); return false; }
        const deco = cid => {
            const names = [];
            if (cid === headId(repo)) names.push(`<span class="gt-head">HEAD -&gt; </span><span class="gt-ok">${esc(repo.head)}</span>`);
            for (const [b, v] of Object.entries(repo.refs)) if (v === cid) names.push(`<span class="gt-err">${esc(b)}</span>`);
            for (const [b, v] of Object.entries(repo.branches)) if (v === cid && b !== repo.head) names.push(`<span class="gt-ok">${esc(b)}</span>`);
            return names.length ? ` <span class="gt-path">(</span>${names.join('<span class="gt-path">, </span>')}<span class="gt-path">)</span>` : '';
        };
        let first = true;
        while (id && repo.commits[id]) {
            const c = repo.commits[id];
            if (oneline) printHTML(`<span class="gt-path">${c.id.slice(0, 7)}</span>${deco(c.id)} ${esc(c.msg)}`);
            else {
                if (!first) print('');
                printHTML(`<span class="gt-path">commit ${c.id}</span>${deco(c.id)}`);
                print(`Author: ${c.author} <${c.email}>`);
                print(`Date:   ${gitDate(c.date)}`);
                print(''); c.msg.split('\n').forEach(l => print('    ' + l));
            }
            first = false; id = c.parent;
        }
        return true;
    },
    branch(a) {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo;
        const mi = a.findIndex(x => x === '-M' || x === '-m');
        if (mi >= 0) {
            const args = a.filter((x, i) => i !== mi && !x.startsWith('-'));
            const [from, to] = args.length >= 2 ? args : [repo.head, args[0]];
            if (!to) { err('fatal: branch name required'); return false; }
            if (from !== repo.head && !(from in repo.branches)) { err(`error: refname refs/heads/${from} not found`); return false; }
            const id = repo.branches[from]; delete repo.branches[from];
            if (id !== undefined) repo.branches[to] = id;
            if (repo.upstream[from]) { repo.upstream[to] = repo.upstream[from]; delete repo.upstream[from]; }
            if (repo.head === from) repo.head = to;
            return true;
        }
        const di = a.findIndex(x => x === '-d' || x === '-D');
        if (di >= 0) {
            const name = a.find((x, i) => i !== di && !x.startsWith('-'));
            if (!name || !(name in repo.branches)) { err(`error: branch '${name}' not found`); return false; }
            if (name === repo.head) { err(`error: cannot delete branch '${name}' used by worktree at '${winPath(r.root)}'`); return false; }
            print(`Deleted branch ${name} (was ${repo.branches[name].slice(0, 7)}).`); delete repo.branches[name]; return true;
        }
        const name = a.find(x => !x.startsWith('-'));
        if (name) {
            if (!headId(repo)) { err(`fatal: not a valid object name: '${repo.head}'`); return false; }
            if (name in repo.branches) { err(`fatal: a branch named '${name}' already exists`); return false; }
            repo.branches[name] = headId(repo); return true;
        }
        const names = Object.keys(repo.branches);
        if (!names.length) return true;
        names.sort().forEach(b => printHTML(b === repo.head ? `* <span class="gt-ok">${esc(b)}</span>` : '  ' + esc(b)));
        if (a.includes('-a') || a.includes('-r')) Object.keys(repo.refs).sort().forEach(b => printHTML(`  <span class="gt-err">remotes/${esc(b)}</span>`));
        return true;
    },
    checkout(a) {
        const r = needRepo(); if (!r) return false;
        const create = a.includes('-b') || a.includes('-c');
        const name = a.find(x => !x.startsWith('-'));
        if (!name) { err('error: you must specify a branch'); return false; }
        return switchBranch(r, name, create);
    },
    switch(a) { return GIT.checkout(a); },
    remote(a) {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo, [sub, name, url] = a;
        if (!sub) { Object.keys(repo.remotes).forEach(k => print(k)); return true; }
        if (sub === '-v') { for (const [k, u] of Object.entries(repo.remotes)) { print(`${k}\t${u} (fetch)`); print(`${k}\t${u} (push)`); } return true; }
        if (sub === 'add') {
            if (!name || !url) { err('usage: git remote add <name> <url>'); return false; }
            if (repo.remotes[name]) { err(`error: remote ${name} already exists.`); print('(Tip: to change it, use git remote set-url origin <new url>.)', 'gt-tip'); return false; }
            repo.remotes[name] = url; return true;
        }
        if (sub === 'set-url') { if (!repo.remotes[name]) { err(`error: No such remote '${name}'`); return false; } repo.remotes[name] = url; return true; }
        if (sub === 'remove' || sub === 'rm') { if (!repo.remotes[name]) { err(`error: No such remote: '${name}'`); return false; } delete repo.remotes[name]; for (const k of Object.keys(repo.refs)) if (k.startsWith(name + '/')) delete repo.refs[k]; return true; }
        err(`error: unknown subcommand: ${sub}`); return false;
    },
    async push(a) {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo;
        const setUp = a.includes('-u') || a.includes('--set-upstream');
        const pos = a.filter(x => !x.startsWith('-'));
        let remoteName = pos[0], branch = pos[1];
        if (!remoteName) {
            const up = repo.upstream[repo.head];
            if (!up) {
                if (!Object.keys(repo.remotes).length) { err('fatal: No configured push destination.'); print('Either specify the URL from the command-line or configure a remote repository using'); print(''); print('    git remote add <name> <url>'); return false; }
                err(`fatal: The current branch ${repo.head} has no upstream branch.`); print('To push the current branch and set the remote as upstream, use'); print(''); print(`    git push --set-upstream origin ${repo.head}`); return false;
            }
            [remoteName, branch] = [up.split('/')[0], up.split('/').slice(1).join('/')];
        }
        if (!branch) branch = repo.head;
        const url = repo.remotes[remoteName];
        if (!url) { err(`fatal: '${remoteName}' does not appear to be a git repository`); err('fatal: Could not read from remote repository.'); return false; }
        const local = repo.branches[branch];
        if (!local) { err(`error: src refspec ${branch} does not match any`); err(`error: failed to push some refs to '${url}'`); return false; }
        const m = GH_RE.exec(url);
        if (!m) { err(`fatal: unable to access '${url}': Could not resolve host`); print('(Practice tip: the address should look like https://github.com/your-username/portfolio-repo.git)', 'gt-tip'); return false; }
        const owner = m[1].toLowerCase(), name = m[2];
        if (!S.gh.user) { err('remote: Repository not found.'); err(`fatal: repository '${url}' not found`); print('(Practice tip: open the Practice GitHub tab, sign in, and create the repo first.)', 'gt-tip'); return false; }
        if (owner !== S.gh.user) { err(`remote: Permission to ${owner}/${name}.git denied to ${S.gh.user}.`); err(`fatal: unable to access '${url}': The requested URL returned error: 403`); return false; }
        const remote = S.gh.repos[name];
        if (!remote) { err('remote: Repository not found.'); err(`fatal: repository '${url}' not found`); print(`(Practice tip: create a repo named ${name} on the Practice GitHub tab first, or check the spelling.)`, 'gt-tip'); return false; }
        const rHead = remote.branches[branch];
        const mine = ancestors(repo.commits, local);
        if (rHead && !mine.has(rHead)) {
            print(`To ${url}`);
            err(` ! [rejected]        ${branch} -> ${branch} (fetch first)`);
            err(`error: failed to push some refs to '${url}'`);
            print('hint: Updates were rejected because the remote contains work that you do not', 'gt-hint');
            print('hint: have locally. This is usually caused by another repository pushing to', 'gt-hint');
            print('hint: the same ref.', 'gt-hint');
            print('(Practice tip: this happens when the GitHub repo was made WITH a README. Delete it on the Practice GitHub tab and make it again with nothing checked.)', 'gt-tip');
            return false;
        }
        if (!S.signedIn) { print('info: please complete authentication in your browser...'); print(`Signed in to Practice GitHub as ${S.gh.user}.`, 'gt-tip'); S.signedIn = true; }
        const newOnes = [...mine].filter(id => !remote.commits[id]);
        for (const id of mine) if (!remote.commits[id]) remote.commits[id] = clone(repo.commits[id]);
        const objs = Math.max(3, newOnes.reduce((n, id) => n + Object.keys(repo.commits[id].tree).length + 2, 0));
        print(`Enumerating objects: ${objs}, done.`);
        print(`Counting objects: 100% (${objs}/${objs}), done.`);
        print(`Writing objects: 100% (${objs}/${objs}), ${(objs * 0.31).toFixed(2)} KiB | ${(objs * 0.09).toFixed(2)} MiB/s, done.`);
        print(`Total ${objs} (delta 0), reused 0 (delta 0), pack-reused 0`);
        print(`To ${url}`);
        if (!rHead) print(` * [new branch]      ${branch} -> ${branch}`);
        else if (rHead === local) print('Everything up-to-date');
        else print(`   ${rHead.slice(0, 7)}..${local.slice(0, 7)}  ${branch} -> ${branch}`);
        remote.branches[branch] = local;
        if (!remote.defaultBranch || !remote.branches[remote.defaultBranch]) remote.defaultBranch = branch;
        repo.refs[`${remoteName}/${branch}`] = local;
        if (setUp) { repo.upstream[branch] = `${remoteName}/${branch}`; print(`branch '${branch}' set up to track '${remoteName}/${branch}'.`); }
        renderGitHub();
        return true;
    },
    async pull(a) {
        const r = needRepo(); if (!r) return false;
        const repo = r.repo, pos = a.filter(x => !x.startsWith('-'));
        let remoteName = pos[0], branch = pos[1];
        if (!remoteName) { const up = repo.upstream[repo.head]; if (!up) { err('There is no tracking information for the current branch.'); print('Please specify which branch you want to merge with.'); print(`    git pull origin ${repo.head}`); return false; } [remoteName, branch] = [up.split('/')[0], up.split('/').slice(1).join('/')]; }
        if (!branch) branch = repo.head;
        const url = repo.remotes[remoteName];
        if (!url) { err(`fatal: '${remoteName}' does not appear to be a git repository`); return false; }
        const remote = await fetchRemote(url);
        if (!remote) return false;
        const rHead = remote.branches[branch];
        if (!rHead) { err(`fatal: couldn't find remote ref ${branch}`); return false; }
        for (const [id, c] of Object.entries(remote.commits)) if (!repo.commits[id]) repo.commits[id] = clone(c);
        repo.refs[`${remoteName}/${branch}`] = rHead;
        print(`From ${url}`); print(` * branch            ${branch}     -> FETCH_HEAD`);
        const local = headId(repo);
        if (local === rHead || (local && ancestors(repo.commits, local).has(rHead))) { print('Already up to date.'); return true; }
        if (local && !ancestors(repo.commits, rHead).has(local)) { err('fatal: refusing to merge unrelated histories'); print('(Practice tip: the practice terminal can only pull when your branch is behind. Ask your teacher.)', 'gt-tip'); return false; }
        const before = treeOf(repo, local), after = treeOf(repo, rHead);
        setWorkTree(r, before, after);
        repo.branches[repo.head] = rHead; repo.index = { ...after };
        print(`Updating ${(local || '0000000').slice(0, 7)}..${rHead.slice(0, 7)}`); print('Fast-forward');
        return true;
    },
    async clone(a) {
        const pos = a.filter(x => !x.startsWith('-'));
        const url = pos[0];
        if (!url) { err('fatal: You must specify a repository to clone.'); return false; }
        const m = GH_RE.exec(url);
        if (!m) { err(`fatal: repository '${url}' does not exist`); return false; }
        const dest = pos[1] || m[2];
        const dAbs = absPath(dest), existing = getNode(dAbs);
        if (existing && (existing.t !== 'd' || Object.keys(existing.c).length)) { err(`fatal: destination path '${dest}' already exists and is not an empty directory.`); return false; }
        const { parent, name } = splitParent(dAbs);
        if (!parent || parent.t !== 'd') { err(`fatal: could not create work tree dir '${dest}': No such file or directory`); return false; }
        print(`Cloning into '${dest}'...`);
        const remote = await fetchRemote(url);
        if (!remote) return false;
        const repo = newRepo();
        repo.remotes.origin = url;
        Object.assign(repo.commits, clone(remote.commits));
        const node = dir(); node.c['.git'] = { t: 'd', c: {}, repo };
        parent.c[name] = node;
        const head = remote.defaultBranch && remote.branches[remote.defaultBranch];
        if (!head) { print('warning: You appear to have cloned an empty repository.', 'gt-hint'); repo.head = 'main'; repo.upstream.main = 'origin/main'; return true; }
        repo.head = remote.defaultBranch; repo.branches[repo.head] = head;
        for (const [b, id] of Object.entries(remote.branches)) repo.refs[`origin/${b}`] = id;
        repo.upstream[repo.head] = `origin/${repo.head}`;
        const tree = treeOf(repo, head); repo.index = { ...tree };
        for (const [p, s] of Object.entries(tree)) writeFile(dAbs + '/' + p, s, true);
        const n = Object.keys(tree).length * 3 + 4;
        print(`remote: Enumerating objects: ${n}, done.`); print(`remote: Counting objects: 100% (${n}/${n}), done.`);
        print(`remote: Total ${n} (delta 0), reused ${n} (delta 0), pack-reused 0`);
        print(`Receiving objects: 100% (${n}/${n}), ${(n * 0.6).toFixed(2)} KiB | 1.20 MiB/s, done.`);
        return true;
    }
};
function countBetween(repo, from, to) { let n = 0, id = to; while (id && id !== from && repo.commits[id]) { n++; id = repo.commits[id].parent; } return n; }
function switchBranch(r, name, create) {
    const repo = r.repo;
    if (create) {
        if (name in repo.branches) { err(`fatal: a branch named '${name}' already exists`); return false; }
        repo.branches[name] = headId(repo); if (repo.branches[name] === null) delete repo.branches[name];
        repo.head = name; print(`Switched to a new branch '${name}'`); return true;
    }
    if (!(name in repo.branches)) {
        const remoteId = repo.refs[`origin/${name}`];
        if (!remoteId) { err(`error: pathspec '${name}' did not match any file(s) known to git`); return false; }
        repo.branches[name] = remoteId; repo.upstream[name] = `origin/${name}`;
    }
    if (name === repo.head) { print(`Already on '${name}'`); return true; }
    const cur = treeOf(repo, headId(repo)), target = treeOf(repo, repo.branches[name]), work = workTree(r);
    const dirty = Object.keys(repo.index).some(p => work[p] !== repo.index[p]) || Object.keys({ ...cur, ...repo.index }).some(p => cur[p] !== repo.index[p]);
    if (dirty && headId(repo) !== repo.branches[name]) { err('error: Your local changes to the following files would be overwritten by checkout.'); print('Please commit your changes before you switch branches.'); return false; }
    setWorkTree(r, cur, target); repo.index = { ...target }; repo.head = name;
    print(`Switched to branch '${name}'`); return true;
}

// The remote side of clone/pull: the class starter, your own Practice GitHub, or a classmate's
async function fetchRemote(url) {
    const m = GH_RE.exec(url);
    if (!m) { err(`fatal: repository '${url}' not found`); return null; }
    const owner = m[1].toLowerCase(), name = m[2];
    if (owner === STARTER.owner && name === STARTER.name) {
        const id = 'a1e2e5f0c3b94d7e8f6a2b1c0d9e8f7a6b5c4d3e';
        return { defaultBranch: 'main', branches: { main: id }, commits: { [id]: { id, parent: null, msg: STARTER.message, author: STARTER.author, email: STARTER.email, date: STARTER.date, tree: { ...STARTER.files } } } };
    }
    if (S.gh.user && owner === S.gh.user) {
        const r = S.gh.repos[name];
        if (!r) { err('remote: Repository not found.'); err(`fatal: repository '${url}' not found`); return null; }
        return clone(r);
    }
    try {
        const res = await fetch(`/api/git-lab/clone?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(name)}`, { credentials: 'same-origin' });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || !out.repo) { err('remote: Repository not found.'); err(`fatal: repository '${url}' not found`); return null; }
        return out.repo;
    } catch (e) { err(`fatal: unable to access '${url}': Could not resolve host: github.com`); return null; }
}

// ---------- editor + preview ----------
let editing = null;
function openEditor(abs, label) {
    const n = getNode(abs);
    editing = abs;
    $('#gt-ed-title').textContent = label + ' - Notepad';
    $('#gt-ed-text').value = n ? n.s : '';
    $('#gt-ed-text').readOnly = readOnly;
    $('#gt-editor').hidden = false;
    $('#gt-ed-text').focus();
}
function saveEditor(close) {
    if (!editing || readOnly) { if (close) closeEditor(); return; }
    const { parent, name } = splitParent(editing);
    if (parent && parent.t === 'd') parent.c[name] = fileNode($('#gt-ed-text').value);
    $('#gt-ed-msg').textContent = 'Saved.'; setTimeout(() => { $('#gt-ed-msg').textContent = ''; }, 1500);
    scheduleSave(); renderChecks();
    if (close) closeEditor();
}
function closeEditor() { editing = null; $('#gt-editor').hidden = true; $('#gt-input').focus(); }
function inlineAssets(abs, html) {
    const base = splitParent(abs).parentPath;
    const read = p => { if (/^(https?:|data:|#|mailto:)/i.test(p)) return null; const n = getNode(absPath(base + '/' + p.split(/[?#]/)[0])); return n && n.t === 'f' ? n.s : null; };
    html = html.replace(/<link\b[^>]*href=["']([^"']+\.css)["'][^>]*>/gi, (m, href) => { const s = read(href); return s != null && !isBin(s) ? `<style>${s}</style>` : m; });
    html = html.replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (m, a, src, b) => {
        const s = read(src); if (s == null) return m;
        if (isBin(s)) return `${a}data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='160' height='90'><rect width='160' height='90' fill='#ddd'/><text x='80' y='50' font-size='11' text-anchor='middle' fill='#555'>${src.replace(/[<&'"]/g, '')}</text></svg>`)}${b}`;
        if (/\.svg$/i.test(src)) return `${a}data:image/svg+xml;utf8,${encodeURIComponent(s)}${b}`;
        return m;
    });
    return html;
}
function openPreview(abs) {
    const n = getNode(abs);
    $('#gt-pv-title').textContent = winPath(abs);
    $('#gt-pv-frame').srcdoc = inlineAssets(abs, n.s);
    $('#gt-preview').hidden = false;
}

// ---------- uploads (bring in Year 1 files) ----------
async function uploadFiles(files) {
    if (readOnly) return;
    const cwdNode = getNode(S.cwd);
    for (const f of files) {
        const textish = /\.(html?|css|js|json|txt|md|svg|xml)$/i.test(f.name) || (f.type || '').startsWith('text/');
        if (textish && f.size > 120 * 1024) { err(`${f.name} is too big for the practice terminal (over 120 KB).`); continue; }
        const content = textish ? await f.text() : BIN + (f.type || 'application/octet-stream') + ':' + f.size;
        cwdNode.c[f.name] = fileNode(content);
        print(`Uploaded ${f.name} into ${showPath(S.cwd)}${textish ? '' : ' (a picture: the name and size are saved, not the picture itself)'}`, 'gt-tip');
    }
    scheduleSave(); renderChecks(); scrollDown();
}

// ---------- Practice GitHub panel ----------
let ghView = { repo: null, path: '', file: null, commits: false };
function renderGitHub() {
    const box = $('#gh-body'); if (!box) return;
    const g = S.gh;
    if (!g.user) {
        box.innerHTML = `<p class="small mb-2">Sign in with the <b>username from your P14 GitHub card</b> (lowercase, dashes, like <code>jordan-reyes-chs</code>). Classmates use it to clone your repo.</p>
            <div class="input-group input-group-sm mb-2"><span class="input-group-text">github.com/</span><input id="gh-user" class="form-control" placeholder="your-username" ${readOnly ? 'disabled' : ''}><button class="btn btn-dark" id="gh-signin" ${readOnly ? 'disabled' : ''}>Sign in</button></div><div id="gh-msg" class="small text-danger"></div>`;
        $('#gh-signin')?.addEventListener('click', claimUser);
        return;
    }
    const repo = ghView.repo && g.repos[ghView.repo];
    if (ghView.repo === '__new') { renderNewRepo(box); return; }
    if (!repo) {
        const names = Object.keys(g.repos).sort();
        box.innerHTML = `<div class="d-flex justify-content-between align-items-center mb-2"><div><span class="gh-avatar">${esc(g.user[0] || '?').toUpperCase()}</span> <b>${esc(g.user)}</b></div><button class="btn btn-sm btn-success fw-bold" id="gh-new" ${readOnly ? 'disabled' : ''}>New</button></div>
            <h6 class="fw-bold mt-3">Repositories</h6>${names.length ? names.map(n => { const r = g.repos[n]; const count = r.branches[r.defaultBranch] ? countCommits(r, r.branches[r.defaultBranch]) : 0; return `<div class="gh-repo-row" data-repo="${esc(n)}"><a href="#" class="fw-bold">${esc(n)}</a> <span class="badge rounded-pill border text-secondary">${r.private ? 'Private' : 'Public'}</span><div class="small text-muted">${count} commit${count === 1 ? '' : 's'}</div></div>`; }).join('') : '<p class="small text-muted">No repositories yet. Click <b>New</b>.</p>'}`;
        $('#gh-new')?.addEventListener('click', () => { ghView = { repo: '__new' }; renderGitHub(); });
        box.querySelectorAll('[data-repo]').forEach(el => el.addEventListener('click', e => { e.preventDefault(); ghView = { repo: el.dataset.repo, path: '', file: null, commits: false }; renderGitHub(); }));
        return;
    }
    renderRepo(box, ghView.repo, repo);
}
function countCommits(r, id) { let n = 0; while (id && r.commits[id]) { n++; id = r.commits[id].parent; } return n; }
function renderNewRepo(box) {
    box.innerHTML = `<a href="#" id="gh-back" class="small">&larr; ${esc(S.gh.user)}</a><h6 class="fw-bold mt-2">Create a new repository</h6>
        <label class="small fw-bold">Repository name</label><input id="gh-name" class="form-control form-control-sm mb-2" placeholder="portfolio-repo">
        <div class="small mb-1"><label><input type="radio" name="gh-vis" value="public" checked> Public</label> &nbsp; <label><input type="radio" name="gh-vis" value="private"> Private</label></div>
        <div class="small mb-2"><label><input type="checkbox" id="gh-readme"> Add a README file</label></div>
        <button class="btn btn-sm btn-success fw-bold" id="gh-create">Create repository</button><div id="gh-msg" class="small text-danger mt-1"></div>`;
    $('#gh-back').addEventListener('click', e => { e.preventDefault(); ghView = { repo: null }; renderGitHub(); });
    $('#gh-create').addEventListener('click', () => {
        const name = $('#gh-name').value.trim();
        if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) { $('#gh-msg').textContent = 'Use letters, numbers, dashes, dots, or underscores (no spaces).'; return; }
        if (S.gh.repos[name]) { $('#gh-msg').textContent = `You already have a repository named ${name}.`; return; }
        const r = { name, private: document.querySelector('input[name="gh-vis"]:checked').value === 'private', created: Date.now(), defaultBranch: 'main', branches: {}, commits: {} };
        if ($('#gh-readme').checked) { const id = newId(); r.commits[id] = { id, parent: null, msg: 'Initial commit', author: S.gh.user, email: S.gh.user + '@users.noreply.github.com', date: Date.now(), tree: { 'README.md': `# ${name}\n` } }; r.branches.main = id; }
        S.gh.repos[name] = r; ghView = { repo: name, path: '', file: null, commits: false };
        scheduleSave(); renderGitHub(); renderChecks();
    });
}
function mdToHtml(md) {
    const lines = md.split('\n'); let html = '', inCode = false, inList = false;
    for (const raw of lines) {
        if (raw.trim().startsWith('```')) { if (inList) { html += '</ul>'; inList = false; } html += inCode ? '</pre>' : '<pre class="gh-code">'; inCode = !inCode; continue; }
        if (inCode) { html += esc(raw) + '\n'; continue; }
        const l = raw.replace(/<!--.*?-->/g, '');
        if (/^\s*[-*] /.test(l)) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`; continue; }
        if (inList) { html += '</ul>'; inList = false; }
        const h = /^(#{1,6}) (.*)$/.exec(l);
        if (h) html += `<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`; else if (l.trim()) html += `<p>${inline(l)}</p>`;
    }
    if (inList) html += '</ul>'; if (inCode) html += '</pre>';
    return html;
    function inline(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>'); }
}
function renderRepo(box, name, r) {
    const url = `https://github.com/${S.gh.user}/${name}.git`;
    const head = r.branches[r.defaultBranch];
    const top = `<a href="#" id="gh-back" class="small">&larr; ${esc(S.gh.user)}</a>
        <div class="d-flex align-items-center gap-2 mt-1"><b>${esc(S.gh.user)} / ${esc(name)}</b><span class="badge rounded-pill border text-secondary">${r.private ? 'Private' : 'Public'}</span></div>`;
    if (!head) {
        box.innerHTML = top + `<div class="gh-quick mt-2"><b>Quick setup</b><div class="input-group input-group-sm my-2"><input class="form-control" readonly value="${esc(url)}" id="gh-url"><button class="btn btn-outline-secondary" id="gh-copy">Copy</button></div>
            <div class="small">…or push an existing repository from the command line</div><pre class="gh-code">git remote add origin ${esc(url)}\ngit branch -M main\ngit push -u origin main</pre></div>
            <button class="btn btn-sm btn-outline-danger mt-2" id="gh-del" ${readOnly ? 'disabled' : ''}>Delete this repository</button>`;
    } else if (ghView.commits) {
        let id = head, rows = '';
        while (id && r.commits[id]) { const c = r.commits[id]; rows += `<div class="gh-commit"><div class="fw-bold small">${esc(c.msg)}</div><div class="small text-muted">${esc(c.author)} committed · ${new Date(c.date).toLocaleString()} · <code>${c.id.slice(0, 7)}</code></div></div>`; id = c.parent; }
        box.innerHTML = top + `<a href="#" id="gh-files" class="small d-block mt-2">&larr; Code</a><h6 class="fw-bold mt-2">Commits on ${esc(r.defaultBranch)}</h6>${rows}`;
    } else {
        const tree = r.commits[head].tree, last = r.commits[head], count = countCommits(r, head);
        if (ghView.file) {
            const s = tree[ghView.file];
            box.innerHTML = top + `<a href="#" id="gh-up" class="small d-block mt-2">&larr; ${esc(name)}${ghView.path ? ' / ' + esc(ghView.path) : ''}</a><div class="gh-file mt-2"><div class="gh-file-head small fw-bold">${esc(ghView.file)}</div>${s == null ? '' : isBin(s) ? `<div class="p-2 small text-muted">Binary file (${esc(binInfo(s).mime)}, ${kb(binInfo(s).size)})</div>` : /\.md$/i.test(ghView.file) ? `<div class="p-2 gh-md">${mdToHtml(s)}</div>` : `<pre class="gh-code m-0">${esc(s)}</pre>`}</div>`;
        } else {
            const pre = ghView.path ? ghView.path + '/' : '', dirs = new Set(), files = [];
            for (const p of Object.keys(tree)) { if (!p.startsWith(pre)) continue; const rest = p.slice(pre.length); if (rest.includes('/')) dirs.add(rest.split('/')[0]); else files.push(rest); }
            const readme = !ghView.path && Object.keys(tree).find(p => /^readme\.md$/i.test(p));
            box.innerHTML = top + `<div class="small text-muted mt-1">branch: <b>${esc(r.defaultBranch)}</b> · <a href="#" id="gh-commits">${count} commit${count === 1 ? '' : 's'}</a></div>
                <div class="gh-file mt-2"><div class="gh-file-head small"><b>${esc(last.author)}</b> ${esc(last.msg)} <code class="float-end">${last.id.slice(0, 7)}</code></div>
                ${ghView.path ? `<div class="gh-row" data-up="1">📁 ..</div>` : ''}
                ${[...dirs].sort().map(d => `<div class="gh-row" data-dir="${esc(d)}">📁 ${esc(d)}</div>`).join('')}
                ${files.sort().map(f => `<div class="gh-row" data-file="${esc(pre + f)}">📄 ${esc(f)}</div>`).join('')}</div>
                ${readme ? `<div class="gh-file mt-2"><div class="gh-file-head small fw-bold">README.md</div><div class="p-2 gh-md">${mdToHtml(tree[readme])}</div></div>` : ''}
                <div class="small mt-2">Clone URL: <code>${esc(url)}</code></div>
                <button class="btn btn-sm btn-outline-danger mt-2" id="gh-del" ${readOnly ? 'disabled' : ''}>Delete this repository</button>`;
        }
    }
    $('#gh-back').addEventListener('click', e => { e.preventDefault(); ghView = { repo: null }; renderGitHub(); });
    $('#gh-copy')?.addEventListener('click', () => { navigator.clipboard?.writeText(url); $('#gh-copy').textContent = 'Copied'; });
    $('#gh-commits')?.addEventListener('click', e => { e.preventDefault(); ghView.commits = true; renderGitHub(); });
    $('#gh-files')?.addEventListener('click', e => { e.preventDefault(); ghView.commits = false; renderGitHub(); });
    $('#gh-up')?.addEventListener('click', e => { e.preventDefault(); ghView.file = null; renderGitHub(); });
    box.querySelectorAll('[data-dir]').forEach(el => el.addEventListener('click', () => { ghView.path = (ghView.path ? ghView.path + '/' : '') + el.dataset.dir; renderGitHub(); }));
    box.querySelectorAll('[data-up]').forEach(el => el.addEventListener('click', () => { ghView.path = ghView.path.split('/').slice(0, -1).join('/'); renderGitHub(); }));
    box.querySelectorAll('[data-file]').forEach(el => el.addEventListener('click', () => { ghView.file = el.dataset.file; renderGitHub(); }));
    $('#gh-del')?.addEventListener('click', () => {
        if (!confirm(`Delete ${name}? Everything you pushed to it on Practice GitHub is removed. (Your files on the "laptop" stay.)`)) return;
        delete S.gh.repos[name]; ghView = { repo: null }; scheduleSave(); renderGitHub(); renderChecks();
    });
}
async function claimUser() {
    const name = $('#gh-user').value.trim().toLowerCase();
    if (!USER_RE.test(name)) { $('#gh-msg').textContent = 'Use lowercase letters, numbers, and dashes (like jordan-reyes-chs).'; return; }
    try {
        const res = await fetch('/api/git-lab/username', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ student_id: studentId, gh_user: name }) });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) { $('#gh-msg').textContent = out.error || 'Could not save your username.'; return; }
    } catch (e) { /* offline: keep it locally, the next save will try again */ }
    S.gh.user = name; scheduleSave(true); renderGitHub(); renderChecks();
}

// ---------- milestone checks ----------
function checks() {
    const desk = HOME + '/Desktop', repoPath = desk + '/portfolio-repo', pr = getNode(repoPath);
    const has = p => { const n = getNode(repoPath + '/' + p); return !!(n && n.t === 'f'); };
    const r = pr && pr.c['.git'] && pr.c['.git'].repo ? { root: repoPath, node: pr, repo: pr.c['.git'].repo } : null;
    let commits = [], id = r && headId(r.repo);
    while (r && id && r.repo.commits[id]) { commits.push(r.repo.commits[id]); id = r.repo.commits[id].parent; }
    const placeholder = n => !n || /^(your (first )?(name|last)|your first last|your name)$/i.test(n.trim());
    const tree = r ? workTree(r) : {};
    const remote = S.gh.repos['portfolio-repo'], rHead = remote && remote.branches[remote.defaultBranch];
    const rTree = rHead ? remote.commits[rHead].tree : {};
    const rCommits = rHead ? countCommits(remote, rHead) : 0;
    const readme = rTree['README.md'] || '';
    // the hidden <!-- YOUR PART ... ______ --> note may stay (Ch 11 page, Milestone 4 Step 4)
    const hostSec = (readme.split(/^## Hosting Recommendation/m)[1] || '').split(/^## /m)[0].replace(/<!--[\s\S]*?-->/g, '');
    const starter = new Set(['YOUR-TURN.txt', 'assets/logo.svg', 'css/style.css', 'index.html', 'js/main.js', 'README.md']);
    const extra = Object.keys(rTree).filter(p => !starter.has(p));
    const goodName = p => /^[a-z0-9][a-z0-9-]*(\.[a-z0-9]+)+$/.test(p.split('/').pop());
    const rightFolder = p => /\.html?$/i.test(p) ? !p.includes('/') : /\.css$/i.test(p) ? p.startsWith('css/') : /\.js$/i.test(p) ? p.startsWith('js/') : /\.(png|jpe?g|gif|svg|webp)$/i.test(p) ? p.startsWith('assets/') : true;
    const peer = getNode(desk + '/peer-review');
    const peerRepo = peer && peer.c['.git'] && peer.c['.git'].repo;
    const peerUrl = peerRepo && peerRepo.remotes.origin, pm = peerUrl && GH_RE.exec(peerUrl);
    const finalized = rHead && (() => { let i = rHead; while (i && remote.commits[i]) { if (/finalized portfolio v1/i.test(remote.commits[i].msg)) return true; i = remote.commits[i].parent; } return false; })();
    return [
        { group: 'Milestone 1 · Agency File Architecture', items: [
            ['portfolio-repo is on the Desktop', !!pr],
            ['It has index.html, css/style.css, and assets/logo.svg', has('index.html') && has('css/style.css') && has('assets/logo.svg')],
            ['You made js/main.js', has('js/main.js')]] },
        { group: 'Milestone 2 · Local Agency Backup', items: [
            ['portfolio-repo is a Git repository (git init)', !!r],
            ['Your own name is set (git config user.name)', !!r && !placeholder(ident(r).name)],
            ['At least 3 commits', commits.length >= 3],
            ['Every commit has your name as the Author', commits.length >= 1 && commits.every(c => !placeholder(c.author))],
            ['Your name is in the index.html headline', !!tree['index.html'] && !/<h1>\s*My Developer Portfolio\s*<\/h1>/i.test(tree['index.html']) && /<h1>[^<]+<\/h1>/i.test(tree['index.html'])],
            ['js/main.js starts with // main script by', /^\s*\/\/\s*main script by\s+\S/i.test(tree['js/main.js'] || '')]] },
        { group: 'Milestone 3 · Syncing with the Agency Hub', items: [
            ['You signed in to Practice GitHub', !!S.gh.user],
            ['portfolio-repo exists on Practice GitHub', !!remote],
            ['Your commits are pushed (3 or more on GitHub)', rCommits >= 3]] },
        { group: 'Milestone 4 · Client Infrastructure Proposal', items: [
            ['README.md is pushed', !!rTree['README.md']],
            ['It still has the ## Hosting Recommendation heading', /^## Hosting Recommendation/m.test(readme)],
            ['All 3 blanks are filled in (no ______ left)', !!hostSec && !/_{3,}/.test(hostSec)]] },
        { group: 'Project · The Agency Codebase Sync', items: [
            ['3 or more of your own files are pushed', extra.length >= 3],
            ['Every file name is lowercase with dashes, no spaces', extra.length >= 1 && extra.every(goodName)],
            ['Every file is in the right folder', extra.length >= 1 && extra.every(rightFolder)],
            ['A commit says "Finalized Portfolio V1"', !!finalized],
            ["Part B: you cloned a classmate's repo into peer-review", !!(pm && pm[1].toLowerCase() !== S.gh.user)]] }
    ];
}
function renderChecks() {
    const box = $('#gt-checks'); if (!box) return;
    box.innerHTML = checks().map(g => `<div class="mb-3"><div class="fw-bold small">${esc(g.group)}</div>${g.items.map(([t, ok]) => `<div class="gt-check ${ok ? 'done' : ''}">${ok ? '✅' : '⬜'} ${esc(t)}</div>`).join('')}</div>`).join('');
}

// ---------- saving ----------
let saveT = null, saving = false;
function scheduleSave(now) { if (readOnly) return; clearTimeout(saveT); saveT = setTimeout(save, now ? 0 : 900); }
async function save() {
    if (readOnly || saving) return; saving = true;
    const body = JSON.stringify({ student_id: studentId, state: S });
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify({ at: Date.now(), state: S })); } catch (e) { /* full */ }
    if (body.length > MAX_STATE) { setStatus('Too big to save: delete some uploaded files.', true); saving = false; return; }
    try {
        const res = await fetch('/api/git-lab/state', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body });
        const out = await res.json().catch(() => ({}));
        setStatus(res.ok ? 'Saved' : (out.error || 'Not saved'), !res.ok);
    } catch (e) { setStatus('Offline: saved on this device only', true); }
    saving = false;
}
function setStatus(t, bad) { const el = $('#gt-status'); if (el) { el.textContent = t; el.className = 'small ' + (bad ? 'text-danger' : 'text-muted'); } }

async function load() {
    let server = null;
    try {
        const res = await fetch(`/api/git-lab/state?student_id=${encodeURIComponent(studentId)}`, { credentials: 'same-origin' });
        if (res.ok) { const out = await res.json(); if (out.state && out.state.fs) server = out.state; else if (out.gh_user) server = { ...freshState(out.gh_user) }; }
    } catch (e) { /* offline */ }
    let local = null;
    try { const l = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'); if (l && l.state && l.state.fs) local = l.state; } catch (e) { /* bad */ }
    S = server || (readOnly ? null : local) || freshState();
    if (!S) { S = freshState(); print('This student has no saved terminal yet.', 'gt-tip'); }
}

// ---------- input ----------
let histPos = null;
function completeTab(input) {
    const v = input.value, m = /(\S*)$/.exec(v), word = m[1];
    const slash = word.lastIndexOf('/'), dirPart = slash >= 0 ? word.slice(0, slash + 1) : '', partial = word.slice(slash + 1);
    const n = getNode(absPath(dirPart || '.'));
    if (!n || n.t !== 'd') return;
    const hits = Object.keys(n.c).filter(k => k.startsWith(partial) && (partial.startsWith('.') || !k.startsWith('.')));
    if (hits.length === 1) { const k = hits[0]; input.value = v.slice(0, v.length - partial.length) + k + (n.c[k].t === 'd' ? '/' : ' '); }
    else if (hits.length > 1) {
        let pre = hits[0]; for (const h of hits) while (!h.startsWith(pre)) pre = pre.slice(0, -1);
        if (pre.length > partial.length) input.value = v.slice(0, v.length - partial.length) + pre;
        else { printHTML(promptHTML() + '<br>$ ' + esc(v)); print(hits.sort().join('  ')); scrollDown(); }
    }
}
async function onEnter(input) {
    const line = input.value;
    input.value = ''; histPos = null;
    printHTML(promptHTML()); printHTML('<span class="gt-dollar">$</span> ' + esc(line));
    if (line.trim()) {
        S.hist.push(line); if (S.hist.length > 200) S.hist = S.hist.slice(-200);
        input.disabled = true;
        try { await runLine(line.trim()); } catch (e) { err('Something went wrong in the practice terminal: ' + e.message); console.error(e); }
        input.disabled = false; input.focus();
    }
    print('');
    refreshPrompt(); renderChecks(); scrollDown(); scheduleSave();
}

async function init() {
    await load();
    refreshPrompt(); renderGitHub(); renderChecks();
    print('Git Bash practice terminal · Web Design 2 · Chapter 11', 'gt-tip');
    print('Type the same commands as the chapter page. Type help to see what works here.', 'gt-tip');
    if (readOnly) { print(`Teacher view: student ${studentId} (read-only).`, 'gt-err'); $('#gt-input').disabled = true; $('#gt-upload-btn').disabled = true; $('#gt-reset').disabled = true; }
    print('');
    const input = $('#gt-input');
    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); onEnter(input); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); if (!S.hist.length) return; histPos = histPos === null ? S.hist.length - 1 : Math.max(0, histPos - 1); input.value = S.hist[histPos]; }
        else if (e.key === 'ArrowDown') { e.preventDefault(); if (histPos === null) return; histPos++; if (histPos >= S.hist.length) { histPos = null; input.value = ''; } else input.value = S.hist[histPos]; }
        else if (e.key === 'Tab') { e.preventDefault(); completeTab(input); }
        else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); COMMANDS.clear(); }
    });
    $('#gt-term').addEventListener('click', () => { if (!window.getSelection().toString()) input.focus(); });
    $('#gt-ed-save').addEventListener('click', () => saveEditor(false));
    $('#gt-ed-close').addEventListener('click', () => saveEditor(true));
    $('#gt-ed-text').addEventListener('keydown', e => { if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEditor(false); } });
    $('#gt-pv-close').addEventListener('click', () => { $('#gt-preview').hidden = true; $('#gt-pv-frame').srcdoc = ''; input.focus(); });
    $('#gt-upload-btn').addEventListener('click', () => $('#gt-upload').click());
    $('#gt-upload').addEventListener('change', e => { uploadFiles([...e.target.files]); e.target.value = ''; });
    $('#gt-reset').addEventListener('click', () => {
        if (!confirm('Start over? This erases your practice "laptop" AND your Practice GitHub repos. Your username stays.')) return;
        S = freshState(S.gh.user); COMMANDS.clear(); refreshPrompt(); renderGitHub(); renderChecks(); scheduleSave(true);
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && !readOnly) { try { navigator.sendBeacon('/api/git-lab/state', new Blob([JSON.stringify({ student_id: studentId, state: S })], { type: 'application/json' })); } catch (e) { /* ignore */ } } });
    input.focus();
}

// Exposed for the page's self-test and for teachers poking at it in DevTools
window.gitTerminal = { run: async line => { $('#gt-input').value = line; await onEnter($('#gt-input')); }, state: () => S, checks };
init();
