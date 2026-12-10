/* Computer Science study guide: studyGuides/<chapter>.html.
 * Reads the chapter's data from <script type="application/json" id="study-data">
 *   { ch, sections: [heading], vocab: [{term, def}], explain: [{prompt, model}], traps: [text] }
 * and builds: a readiness check (saved in this browser), a vocab match with a
 * Check button, "explain it" prompts with a Show-the-answer reveal, and the
 * test traps. Practice only: nothing is saved to the gradebook.
 */
(function () {
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function shuffle(a) {
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    document.addEventListener('DOMContentLoaded', function () {
        const dataEl = document.getElementById('study-data');
        const root = document.getElementById('study-guide');
        if (!dataEl || !root) return;
        const d = JSON.parse(dataEl.textContent);
        const key = 'csStudyGuide-ch' + d.ch;
        let saved = {};
        try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { saved = {}; }
        const levels = [['notyet', '😕 Not yet'], ['almost', '🙂 Almost'], ['gotit', '😎 Got it']];

        // 1. Readiness check
        let html = '<div class="card shadow-sm mb-4"><div class="card-header bg-primary text-white fw-bold">1. How ready are you?</div><div class="card-body">' +
            '<p class="mb-3">Rate yourself on each part of the chapter. Anything marked 😕 is what to reread first.</p>' +
            d.sections.map(function (s, i) {
                return '<div class="d-flex flex-wrap align-items-center justify-content-between gap-2 py-2 border-bottom">' +
                    '<span class="fw-bold">' + esc(s) + '</span><span class="btn-group btn-group-sm" role="group">' +
                    levels.map(function (lv) {
                        return '<button type="button" class="btn btn-outline-primary sg-rate' + (saved['s' + i] === lv[0] ? ' active' : '') +
                            '" data-s="' + i + '" data-l="' + lv[0] + '">' + lv[1] + '</button>';
                    }).join('') + '</span></div>';
            }).join('') + '</div></div>';

        // 2. Vocab match
        const defs = shuffle(d.vocab.map(function (v, i) { return { def: v.def, i: i }; }));
        html += '<div class="card shadow-sm mb-4"><div class="card-header bg-primary text-white fw-bold">2. Match the vocab</div><div class="card-body">' +
            '<p class="mb-3">Pick the meaning for each word, then click <b>Check my matches</b>.</p>' +
            d.vocab.map(function (v, i) {
                return '<div class="row g-2 align-items-center py-2 border-bottom sg-vrow" data-i="' + i + '">' +
                    '<div class="col-md-4 fw-bold">' + esc(v.term) + ' <span class="sg-mark"></span></div>' +
                    '<div class="col-md-8"><select class="form-select form-select-sm sg-vsel"><option value="">Pick the meaning…</option>' +
                    defs.map(function (x) { return '<option value="' + x.i + '">' + esc(x.def) + '</option>'; }).join('') +
                    '</select></div></div>';
            }).join('') +
            '<div class="mt-3 d-flex flex-wrap gap-2 align-items-center"><button type="button" class="btn btn-primary fw-bold" id="sg-vcheck">Check my matches</button>' +
            '<span class="fw-bold" id="sg-vscore"></span></div></div></div>';

        // 3. Explain it
        html += '<div class="card shadow-sm mb-4"><div class="card-header bg-primary text-white fw-bold">3. Explain it in your own words</div><div class="card-body">' +
            '<p class="mb-3">Type a short answer first, then click <b>Show the answer</b> to compare.</p>' +
            d.explain.map(function (x, i) {
                return '<div class="mb-4"><label class="form-label fw-bold" for="sg-ex' + i + '">' + esc(x.prompt) + '</label>' +
                    '<textarea class="form-control mb-2" rows="2" id="sg-ex' + i + '"></textarea>' +
                    '<button type="button" class="btn btn-sm btn-outline-primary sg-show" data-i="' + i + '">Show the answer</button>' +
                    '<div class="alert alert-info mt-2 mb-0 d-none" id="sg-ans' + i + '">' + esc(x.model) + '</div></div>';
            }).join('') + '</div></div>';

        // 4. Traps
        html += '<div class="card shadow-sm mb-4 border-warning"><div class="card-header bg-warning fw-bold">4. Don\'t get ambushed on the test</div><div class="card-body"><ul class="mb-0">' +
            d.traps.map(function (t) { return '<li class="mb-2">' + esc(t) + '</li>'; }).join('') + '</ul></div></div>';

        root.innerHTML = html;

        root.addEventListener('click', function (e) {
            const r = e.target.closest('.sg-rate');
            if (r) {
                saved['s' + r.dataset.s] = r.dataset.l;
                try { localStorage.setItem(key, JSON.stringify(saved)); } catch (err) { /* private mode */ }
                r.parentElement.querySelectorAll('.sg-rate').forEach(function (b) { b.classList.toggle('active', b === r); });
                return;
            }
            const sh = e.target.closest('.sg-show');
            if (sh) {
                document.getElementById('sg-ans' + sh.dataset.i).classList.remove('d-none');
                return;
            }
            if (e.target.id === 'sg-vcheck') {
                let right = 0;
                root.querySelectorAll('.sg-vrow').forEach(function (row) {
                    const sel = row.querySelector('.sg-vsel');
                    const ok = sel.value !== '' && +sel.value === +row.dataset.i;
                    if (ok) right++;
                    row.querySelector('.sg-mark').textContent = sel.value === '' ? '⬜' : (ok ? '✅' : '❌');
                });
                document.getElementById('sg-vscore').textContent = right + ' of ' + d.vocab.length + ' right' +
                    (right === d.vocab.length ? ' 🎉' : '. Fix the ❌ ones and check again.');
            }
        });
    });
})();
