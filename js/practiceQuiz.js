/* Practice (review) quiz for the study pages: quizzes/<chapter>.html.
 *
 *   initQuiz(pool)        pool = [{ question, options: [...], correct: 0, why? }]
 *
 * The right answer is options[correct] (index 0 in every pool so far). Questions
 * and answer choices are shuffled each time. Instant feedback, a running score,
 * and a "new order" retry. Practice only: nothing is saved to the gradebook.
 * Renders into #quiz-questions. Used by the Web Design and Computer Science
 * review quizzes (the WD pages called initQuiz before it existed: 12/10/26).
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

    function injectStyles() {
        if (document.getElementById('pq-styles')) return;
        const st = document.createElement('style');
        st.id = 'pq-styles';
        st.textContent = `
            .pq-bar { position: sticky; top: 0; z-index: 5; background: #fff; border-bottom: 2px solid #e3e6f0; padding: .6rem 0; margin-bottom: 1rem; }
            .pq-card { border: 2px solid #e3e6f0; border-radius: .75rem; padding: 1.1rem 1.25rem; margin-bottom: 1rem; background: #fff; }
            .pq-card.is-right { border-color: #198754; }
            .pq-card.is-wrong { border-color: #dc3545; }
            .pq-q { font-weight: 700; font-size: 1.08rem; margin-bottom: .75rem; }
            .pq-opt { display: block; width: 100%; text-align: left; margin-bottom: .45rem; white-space: normal; }
            .pq-opt.pq-right { background: #d1e7dd !important; border-color: #198754 !important; color: #0a3622 !important; font-weight: 700; }
            .pq-opt.pq-wrong { background: #f8d7da !important; border-color: #dc3545 !important; color: #58151c !important; text-decoration: line-through; }
            .pq-opt:disabled { opacity: 1; }
            .pq-why { margin-top: .5rem; font-size: .95rem; }
            .pq-done { border: 3px solid #000099; border-radius: .75rem; padding: 1.25rem; text-align: center; margin-top: 1.5rem; background: #f5f6ff; }
        `;
        document.head.appendChild(st);
    }

    function initQuiz(pool) {
        const root = document.getElementById('quiz-questions');
        if (!root || !Array.isArray(pool) || pool.length === 0) return;
        injectStyles();

        const items = shuffle(pool.slice()).map(function (p) {
            const correctIdx = typeof p.correct === 'number' ? p.correct : 0;
            const opts = shuffle(p.options.map(function (text, i) { return { text: text, right: i === correctIdx }; }));
            return { q: p.question, why: p.why || '', opts: opts };
        });
        let answered = 0, right = 0;

        root.innerHTML =
            '<div class="pq-bar d-flex justify-content-between align-items-center flex-wrap gap-2">' +
            '  <span class="fw-bold">Practice only: this doesn\'t go in the gradebook.</span>' +
            '  <span class="fw-bold" id="pq-score">Answered 0 of ' + items.length + ' · Score 0</span>' +
            '</div>' +
            items.map(function (it, qi) {
                return '<div class="pq-card" id="pq-' + qi + '">' +
                    '<div class="pq-q">' + (qi + 1) + '. ' + esc(it.q) + '</div>' +
                    it.opts.map(function (o, oi) {
                        return '<button type="button" class="btn btn-outline-secondary pq-opt" data-q="' + qi + '" data-o="' + oi + '">' +
                            String.fromCharCode(65 + oi) + '. ' + esc(o.text) + '</button>';
                    }).join('') +
                    '<div class="pq-why d-none"></div>' +
                    '</div>';
            }).join('') +
            '<div id="pq-done" class="pq-done d-none"></div>';

        root.onclick = function (e) {   // onclick, not addEventListener: a retry must not stack handlers
            const btn = e.target.closest('.pq-opt');
            if (!btn) return;
            const qi = +btn.dataset.q, oi = +btn.dataset.o;
            const card = document.getElementById('pq-' + qi);
            if (card.dataset.done) return;
            card.dataset.done = '1';
            const it = items[qi];
            const ok = it.opts[oi].right;
            answered++; if (ok) right++;
            card.classList.add(ok ? 'is-right' : 'is-wrong');
            card.querySelectorAll('.pq-opt').forEach(function (b, i) {
                b.disabled = true;
                if (it.opts[i].right) b.classList.add('pq-right');
                else if (i === oi) b.classList.add('pq-wrong');
            });
            const why = card.querySelector('.pq-why');
            why.innerHTML = (ok ? '<span class="text-success fw-bold">✅ Correct.</span> ' : '<span class="text-danger fw-bold">❌ Not quite.</span> ') + esc(it.why);
            why.classList.remove('d-none');
            document.getElementById('pq-score').textContent = 'Answered ' + answered + ' of ' + items.length + ' · Score ' + right;

            if (answered === items.length) {
                const pct = Math.round(right / items.length * 100);
                const done = document.getElementById('pq-done');
                done.innerHTML =
                    '<h3 class="fw-bold mb-2">You got ' + right + ' of ' + items.length + ' (' + pct + '%)</h3>' +
                    '<p class="mb-3">' + (pct >= 80 ? 'Nice. You\'re ready for these questions on the test.' :
                        'Scroll up and reread the red ones, then try again. The order and choices change each time.') + '</p>' +
                    '<button type="button" class="btn btn-primary fw-bold" id="pq-again">Try again (new order)</button>';
                done.classList.remove('d-none');
                document.getElementById('pq-again').addEventListener('click', function () {
                    initQuiz(pool);
                    root.scrollIntoView({ behavior: 'smooth' });
                });
            }
        };
    }

    window.initQuiz = initQuiz;
})();
