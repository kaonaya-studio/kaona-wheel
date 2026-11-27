/* Kaona Motion 1.1.0 : les petites animations d'interface de la suite Kaona (avec kaona-motion.css).
   Origine : les briques du site Uppwind (uw-swap.js, uw-ring.js, uw-notify.js, auth-fields.js, desk-menu.js, desk.js,
   26 nov. 2026 ; 1.1.0 : centrage toast/barre + KaonaMotion.select en verre depoli), sans rien d'Uppwind dedans : aucun texte
   (les textes viennent de l'appli, donc de son i18n), aucune couleur de marque imposee (des variables CSS), aucune dependance.

   Installation : copier kaona-motion.js et kaona-motion.css dans vendor/kaona-kit/1.1.0/, puis
     <link rel="stylesheet" href="vendor/kaona-kit/1.1.0/kaona-motion.css">
     <script src="vendor/kaona-kit/1.1.0/kaona-motion.js"></script>   ou   import './vendor/kaona-kit/1.1.0/kaona-motion.js';
   Tout passe par globalThis.KaonaMotion :
     swap(el, texte, { html })        le titre qui change en passant par le flou (le nouveau texte est pose tout de suite)
     ring.create({ max, value, label, valueText, readOnly, onInput, onChange })
                                      l'anneau de graduations (minuteur, progression) → { el, value, set, lit, center, destroy }
     check({ draw, delay, className }) une coche SVG dessinee (jamais le caractere) ; drawCheck(svg) la retrace
     shake(el)                        la fenetre, l'icone ou le bouton qui « dit non » (secoue la tete, 420 ms)
     invalid(el) / valid(el, ms)      le champ refuse (tremble, bord rouge jusqu'a la prochaine saisie) / accepte (vert 1,4 s)
     flash(el, puis, evenement)       la commande de menu qui clignote deux fois (180 ms), puis puis()
     flip(items, changer, { duration }) une liste qui se reordonne : lire avant, changer, lire apres, glisser (translate)
     leave(el, puis)                  un element qui s'en va de cote en s'effacant (180 ms), puis puis() (le retirer)
     closeShrink(el, puis) / openGrow(el)  la fenetre qui retrecit en se fermant (200 ms) / qui grandit en s'ouvrant (220 ms)
     toast({ title, text, when, icon, actions, timeout, sound, onClose }) → { id, el, close() }
     toasts.configure({ label, closeLabel }) · toasts.close(id) · toasts.closeAll() · toasts.list() · toasts.silence(b)
     select.create({ options, value, placeholder, label, prefix, icon, align, maxHeight, className, onChange })
     select.enhance(selectEl, opts)   habille un <select> existant en menu verre depoli synchronise
     calm()                           true quand le mouvement est coupe (voir ci-dessous)

   Garde-fous, partout : prefers-reduced-motion, html.kaona-calm, html.kaona-lite, html[data-perf="low"] (et un onglet
   cache) → le geste saute, le resultat s'affiche, les rappels (puis) partent tout de suite. Rien ne tourne au repos :
   aucune boucle requestAnimationFrame, aucun setInterval ; chaque animation finit seule. Seulement transform / opacity
   (et les proprietes translate / scale), un flou court sur un petit element (swap), et le trace de la coche
   (stroke-dashoffset, 320 ms, un tout petit SVG). Aucune lecture de mise en page pendant une animation (flip : une
   lecture avant, une apres). */
(function () {
    'use strict';
    const G = globalThis;
    if (G.KaonaMotion) return;
    const VERSION = '1.1.0';
    const D = G.document;
    if (!D || !D.documentElement) { G.KaonaMotion = { version: VERSION, calm: () => true }; return; }
    const html = D.documentElement;
    const reduit = G.matchMedia ? G.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const calm = () => !!(reduit && reduit.matches) || html.classList.contains('kaona-calm') || html.classList.contains('kaona-lite')
        || html.dataset.perf === 'low' || typeof Element.prototype.animate !== 'function';
    // un element qu'on peut animer : mouvement permis, onglet visible, element affiche (une lecture, au debut du geste)
    const peut = (el) => !calm() && !D.hidden && !!el && el.isConnected && el.getClientRects().length > 0;
    const DOUX = 'cubic-bezier(0.22, 0.8, 0.22, 1)';
    const appeler = (f, ...a) => { if (typeof f === 'function') { try { return f(...a); } catch (e) { console.error('[KaonaMotion]', e); } } return undefined; };

    /* ── swap : le titre qui change en passant par le flou (d'apres uw-swap.js) ──────────────────────────
       L'ancien texte se brouille et monte, le nouveau sort du flou par-dessous (420 ms). Le NOUVEAU texte est pose tout
       de suite (un lecteur d'ecran, un test ne l'attendent jamais) ; l'ancien part dans une copie inerte, retiree a la fin.
       Rien n'anime sans mouvement, onglet cache, element invisible, ou sans texte avant. → true si le contenu a change. */
    const fantomes = new WeakMap();
    function swap(el, valeur, o) {
        if (!el) return false;
        const enHtml = !!(o && o.html);
        valeur = valeur == null ? '' : String(valeur);
        if ((enHtml ? el.innerHTML : el.textContent) === valeur) return false;
        const vieux = (el.textContent || '').trim();
        const anime = !!vieux && peut(el) && el.offsetParent !== null;
        let copie = null;
        if (anime) {
            const f = fantomes.get(el);
            if (f) f.remove();
            copie = el.cloneNode(true);
            copie.removeAttribute('id');
            copie.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
            for (const at of Array.from(copie.attributes)) { if (at.name.startsWith('data-')) copie.removeAttribute(at.name); }
            copie.setAttribute('aria-hidden', 'true');
            copie.inert = true;
            copie.tabIndex = -1;
            const st = copie.style;
            st.position = 'absolute'; st.left = el.offsetLeft + 'px'; st.top = el.offsetTop + 'px';
            st.width = el.offsetWidth + 'px'; st.height = el.offsetHeight + 'px';
            st.margin = '0'; st.pointerEvents = 'none'; st.zIndex = '1';
        }
        if (enHtml) el.innerHTML = valeur; else el.textContent = valeur;
        if (!anime) return true;
        el.after(copie);
        fantomes.set(el, copie);
        const a = copie.animate([
            { opacity: 1, filter: 'blur(0)', transform: 'translateY(0)' },
            { opacity: 0, filter: 'blur(6px)', transform: 'translateY(-0.45em)' },
        ], { duration: 336, easing: DOUX, fill: 'forwards' });
        a.onfinish = a.oncancel = () => { copie.remove(); if (fantomes.get(el) === copie) fantomes.delete(el); };
        el.animate([
            { opacity: 0, filter: 'blur(6px)', transform: 'translateY(0.45em)' },
            { opacity: 1, filter: 'blur(0)', transform: 'translateY(0)' },
        ], { duration: 420, easing: DOUX, delay: 60, fill: 'backwards' });
        return true;
    }

    /* ── ring : l'anneau de graduations (d'apres uw-ring.js) ─────────────────────────────────────────────
       max graduations en cercle ; celles d'avant la valeur s'allument et s'allongent (CSS : scaleY, transition 180 ms).
       On le tourne au doigt / a la souris, ou au clavier (role slider : fleches +-1, Page +-5, Debut / Fin). Le haut du
       cercle ne fait pas le tour. readOnly : une image (un compte a rebours, une progression), sans role ni focus. */
    const NS = 'http://www.w3.org/2000/svg';
    function ringCreate(opts) {
        const o = opts || {};
        const max = Math.max(1, Math.round(+o.max || 60));
        const lecture = !!o.readOnly;
        const borne = (v) => Math.max(0, Math.min(max, Math.round(v)));
        let val = borne(+o.value || 0), allume = val, glisse = false, prec = val;
        const el = D.createElement('div');
        el.className = 'kring' + (o.className ? ' ' + o.className : '') + (lecture ? ' is-ro' : '');
        const svg = D.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 200 200');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        const ticks = [];
        for (let k = 0; k < max; k++) {
            const g = D.createElementNS(NS, 'g');
            g.setAttribute('transform', `rotate(${(k * 360 / max).toFixed(3)} 100 100)`);
            const l = D.createElementNS(NS, 'line');
            l.setAttribute('x1', '100'); l.setAttribute('y1', '6'); l.setAttribute('x2', '100'); l.setAttribute('y2', '18');
            l.setAttribute('class', 'kring__k');
            g.appendChild(l); svg.appendChild(g); ticks.push(l);
        }
        el.appendChild(svg);
        const c = D.createElement('div'); c.className = 'kring__c';
        const cv = D.createElement('b'); cv.className = 'kring__v';
        const cs = D.createElement('span'); cs.className = 'kring__s'; cs.hidden = true;
        c.append(cv, cs); el.appendChild(c);
        if (!lecture) {
            el.tabIndex = 0;
            el.setAttribute('role', 'slider');
            el.setAttribute('aria-valuemin', '0');
            el.setAttribute('aria-valuemax', String(max));
            if (o.label) el.setAttribute('aria-label', String(o.label));
        } else el.setAttribute('aria-hidden', 'true');
        const peindre = () => { for (let k = 0; k < max; k++) ticks[k].classList.toggle('is-on', k < allume); };
        const aria = () => {
            if (lecture) return;
            el.setAttribute('aria-valuenow', String(val));
            el.setAttribute('aria-valuetext', typeof o.valueText === 'function' ? String(o.valueText(val)) : String(val));
        };
        function poser(v, dire) {
            const n = borne(v), change = n !== val;
            val = n; allume = n; peindre(); aria();
            if (dire && change) appeler(o.onInput, val);
            return change;
        }
        const fini = () => appeler(o.onChange, val);
        let centre = null;   // le centre de l'anneau, lu une fois au debut du geste
        function depuis(e) {
            const r = centre;
            const x = e.clientX - r.x, y = e.clientY - r.y;
            let a = Math.atan2(y, x) + Math.PI / 2;
            if (a < 0) a += Math.PI * 2;
            let v = Math.round(a / (Math.PI * 2) * max);
            if (v >= max) v = max;
            if (prec >= max * 0.75 && v <= max * 0.25) v = max;
            else if (prec <= max * 0.25 && v >= max * 0.75) v = 0;
            prec = v;
            poser(v, true);
        }
        function bas(e) {
            if (e.button != null && e.button !== 0) return;
            e.preventDefault();
            glisse = true; prec = val;
            const r = el.getBoundingClientRect();
            centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            el.classList.add('is-drag');
            try { el.setPointerCapture(e.pointerId); } catch (er) { /* rien */ }
            try { el.focus({ preventScroll: true, focusVisible: false }); } catch (er) { /* rien */ }
            depuis(e);
        }
        const bouge = (e) => { if (glisse) depuis(e); };
        const haut = () => { if (!glisse) return; glisse = false; el.classList.remove('is-drag'); fini(); };
        function touche(e) {
            const m = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 };
            let v = null;
            if (e.key in m) v = val + m[e.key];
            else if (e.key === 'Home') v = 0;
            else if (e.key === 'End') v = max;
            if (v == null) return;
            e.preventDefault(); e.stopPropagation();
            if (poser(v, true)) fini();
        }
        if (!lecture) {
            el.addEventListener('pointerdown', bas);
            el.addEventListener('pointermove', bouge);
            el.addEventListener('pointerup', haut);
            el.addEventListener('pointercancel', haut);
            el.addEventListener('lostpointercapture', haut);
            el.addEventListener('keydown', touche);
        }
        peindre(); aria();
        return {
            el,
            value: () => val,
            set(v) { if (!glisse) poser(v, false); },
            lit(n) { if (glisse) return; const k = borne(n); if (k === allume) return; allume = k; peindre(); },
            center(grand, petit) {
                const g = grand == null ? '' : String(grand), p = petit == null ? '' : String(petit);
                if (cv.textContent !== g) cv.textContent = g;
                if (cs.textContent !== p) cs.textContent = p;
                cs.hidden = !p;
            },
            dragging: () => glisse,
            destroy() { el.remove(); },
        };
    }

    /* ── check : la coche dessinee (jamais le caractere) ─────────────────────────────────────────────────
       Un SVG de 1em, de la couleur du texte, cache aux lecteurs d'ecran (l'etat se dit ailleurs : le texte, aria).
       draw : le trait se trace en 320 ms (stroke-dashoffset, sur ce tout petit SVG seulement). */
    function drawCheck(svg, o) {
        const p = svg && svg.querySelector ? svg.querySelector('path') : null;
        if (!p || calm() || D.hidden) return false;
        p.animate([{ strokeDashoffset: '1' }, { strokeDashoffset: '0' }],
            { duration: 320, delay: (o && o.delay) || 0, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', fill: 'backwards' });
        return true;
    }
    function check(o) {
        o = o || {};
        const s = D.createElementNS(NS, 'svg');
        for (const [k, v] of [['class', 'kcheck' + (o.className ? ' ' + o.className : '')], ['viewBox', '0 0 24 24'], ['width', '1em'], ['height', '1em'],
            ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2.4'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'],
            ['aria-hidden', 'true'], ['focusable', 'false']]) s.setAttribute(k, v);
        const p = D.createElementNS(NS, 'path');
        p.setAttribute('d', 'm5.5 12.5 4.2 4.2 8.8-9.4');
        p.setAttribute('pathLength', '1');
        p.style.strokeDasharray = '1';
        s.append(p);
        if (o.draw !== false) drawCheck(s, o);
        return s;
    }

    /* ── shake, invalid, valid : dire non, dire oui (d'apres desk.js secouer et auth-fields.js) ───────────
       Le mouvement passe par la propriete translate ajoutee (composite: 'add') : ni le transform de l'element, ni sa
       position ne bougent. Sans mouvement : les couleurs seulement. */
    const tremble = (el, amp, ms) => {
        if (!peut(el)) return false;
        el.animate([{ translate: '0 0' }, { translate: -amp[0] + 'px 0' }, { translate: amp[1] + 'px 0' }, { translate: -amp[2] + 'px 0' }, { translate: amp[3] + 'px 0' }, { translate: '0 0' }],
            { duration: ms, easing: 'ease-out', composite: 'add' });
        return true;
    };
    const shake = (el) => tremble(el, [12, 10, 7, 4], 420);
    const vert = new WeakMap();
    function effacer(el) { el.removeAttribute('aria-invalid'); el.classList.remove('kaona-invalid', 'kaona-valid'); }
    function suivre(el) {
        if (el.dataset.kaonaSuivi) return;
        el.dataset.kaonaSuivi = '1';
        el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => effacer(el));
    }
    function invalid(el) {
        if (!el) return false;
        clearTimeout(vert.get(el));
        el.classList.remove('kaona-valid');
        el.classList.add('kaona-invalid');
        el.setAttribute('aria-invalid', 'true');
        suivre(el);
        return tremble(el, [8, 7, 5, 3], 380);
    }
    function valid(el, ms) {
        if (!el) return;
        effacer(el); suivre(el);
        el.classList.add('kaona-valid');
        clearTimeout(vert.get(el));
        vert.set(el, setTimeout(() => el.classList.remove('kaona-valid'), ms || 1400));
    }

    /* ── flash : la commande choisie qui clignote (d'apres desk-menu.js) ─────────────────────────────────
       Comme sur un Mac : la ligne choisie clignote deux fois, tres vite (allumee, eteinte a 40, 80, 120, 160 ms), puis
       puis() part a 180 ms. Sans mouvement, ou un clic donne par un script (evenement.isTrusted faux) : tout de suite.
       Pendant le clignotement, un second choix sur la meme ligne est ignore. → true si elle a clignote. */
    const CLIGNE = [40, 80, 120, 160], CLIGNE_FIN = 180;
    function flash(el, puis, ev) {
        if (el && el.classList && el.classList.contains('kaona-flash')) return false;
        if (!el || !el.classList || calm() || D.hidden || (ev && ev.isTrusted === false)) { appeler(puis); return false; }
        el.classList.add('kaona-flash');
        CLIGNE.forEach((t, i) => setTimeout(() => el.classList.toggle('kaona-flash-off', i % 2 === 0), t));
        setTimeout(() => { el.classList.remove('kaona-flash', 'kaona-flash-off'); appeler(puis); }, CLIGNE_FIN);
        return true;
    }

    /* ── flip : la liste qui se reordonne en glissant ─────────────────────────────────────────────────────
       items : un conteneur (ses enfants), une liste d'elements, ou une fonction qui les rend. On lit leurs places, on
       appelle changer() (trier, inserer, retirer, changer la grille), on relit, et chacun glisse de l'ancienne place a la
       nouvelle (translate ajoute, 260 ms). Les nouveaux arrivent en fondu. Rien d'autre n'est lu pendant le mouvement.
       → ce que changer() rend. */
    function flip(items, changer, o) {
        o = o || {};
        const lister = () => (typeof items === 'function' ? Array.from(items() || [])
            : items instanceof Element ? Array.from(items.children) : Array.from(items || []));
        const anime = !calm() && !D.hidden;
        const avant = new Map();
        if (anime) for (const el of lister()) avant.set(el, el.getBoundingClientRect());
        const r = appeler(changer);
        if (!anime) return r;
        const dur = o.duration || 260, easing = o.easing || DOUX, pas = o.stagger || 0;
        const apres = lister().map((el) => [el, el.getBoundingClientRect()]);
        let k = 0;
        for (const [el, b] of apres) {
            if (!b.width && !b.height) continue;
            const a = avant.get(el);
            if (!a) {
                if (o.enter !== false) el.animate([{ opacity: 0, scale: '0.96' }, { opacity: 1, scale: '1' }], { duration: dur, easing, delay: k++ * pas, fill: 'backwards' });
                continue;
            }
            const dx = a.left - b.left, dy = a.top - b.top;
            if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
            el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: dur, easing, delay: k++ * pas, composite: 'add' });
        }
        return r;
    }
    // un element qui s'en va (une ligne supprimee) : il glisse de cote en s'effacant, puis puis() (le retirer, puis flip)
    function leave(el, puis, o) {
        if (!peut(el)) { appeler(puis); return false; }
        const dx = (o && o.dx) != null ? o.dx : -16;
        const a = el.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: dx + 'px 0' }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
        let fait = false;
        const fin = () => { if (fait) return; fait = true; appeler(puis); a.cancel(); };
        a.onfinish = fin;
        return true;
    }

    /* ── closeShrink / openGrow : la fenetre qui se ferme en douceur, et son contraire ───────────────────
       Par la propriete scale (le transform de la fenetre, sa position, ne bougent pas). Fermer : 1 → 0,92 et le fondu,
       200 ms, puis puis() (cacher ou retirer la fenetre). Ouvrir : 0,96 → 1, 220 ms. Sans mouvement : tout de suite. */
    function closeShrink(el, puis) {
        if (!peut(el)) { appeler(puis); return false; }
        const a = el.animate([{ opacity: 1, scale: '1' }, { opacity: 0, scale: '0.92' }], { duration: 200, easing: 'ease-in', fill: 'forwards' });
        let fait = false;
        a.onfinish = () => { if (fait) return; fait = true; appeler(puis); a.cancel(); };
        return true;
    }
    function openGrow(el) {
        if (!peut(el)) return false;
        el.animate([{ opacity: 0, scale: '0.96' }, { opacity: 1, scale: '1' }], { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
        return true;
    }

    /* ── toasts : la pile de notifications de verre (version compacte de uw-notify.js) ──────────────────
       En haut a droite (variables --kaona-toast-top / -right), la plus recente en haut, trois au plus (la plus ancienne
       s'en va). Deux ou trois : elles s'EMPILENT (les autres derriere, plus petites, leur bord seul) ; le survol ou le
       focus les deplie en liste, et tant que la pile est survolee aucun delai ne court. timeout : un fil fin en bas
       raccourcit jusqu'au depart (UNE animation CSS, arretee pendant l'attente). Echap ou la croix (en haut a droite)
       la ferme, un clic sur son texte fait sa premiere action, tiree vers la droite elle part. Elle ne prend jamais le
       focus : une region polie la dit au lecteur d'ecran. Les textes passent par textContent (jamais du HTML) et viennent
       de l'appli (son i18n). Ecran tactile, petit ecran, sans mouvement : la liste simple. */
    const T = { label: 'Notifications', closeLabel: 'Close', max: 3, silence: false };
    let pile = null, direP = null, n = 0, deplie = false, repliT = 0, dernierDehors = null, pret = false;
    const ouvertes = new Map();
    const tactile = G.matchMedia ? G.matchMedia('(hover: none)') : { matches: false };
    const empilable = () => !calm() && !tactile.matches && G.innerWidth > 480;
    function agencer() {
        if (!pile) return;
        const els = Array.from(pile.querySelectorAll('.ktoast:not(.is-leaving)'));
        const empile = empilable() && !deplie && els.length > 1;
        pile.classList.toggle('is-stacked', empile);
        if (!empile) {
            els.forEach((x) => { x.style.removeProperty('--kt-pile'); x.style.removeProperty('z-index'); x.classList.remove('is-behind'); });
            return;
        }
        const f = els[0], bas0 = f.offsetTop + f.offsetHeight;
        els.forEach((x, k) => {
            x.style.zIndex = String(10 - k);
            if (!k) { x.style.removeProperty('--kt-pile'); x.classList.remove('is-behind'); return; }
            const ty = bas0 + 8 * k - (x.offsetTop + x.offsetHeight);
            x.style.setProperty('--kt-pile', `translateY(${ty.toFixed(1)}px) scale(${(1 - 0.05 * k).toFixed(3)})`);
            x.classList.add('is-behind');
        });
    }
    function deplier() {
        clearTimeout(repliT); repliT = 0;
        if (deplie) return;
        deplie = true;
        for (const x of ouvertes.values()) x.suspendre();
        agencer();
    }
    function replier() {
        clearTimeout(repliT);
        repliT = setTimeout(() => {
            repliT = 0;
            if (pile && pile.contains(D.activeElement)) return;
            deplie = false;
            for (const x of ouvertes.values()) x.armer();
            agencer();
        }, 300);
    }
    function preparer() {
        if (pret) return;
        pret = true;
        G.addEventListener('resize', () => { if (ouvertes.size) agencer(); });
        D.addEventListener('focusin', (e) => {
            const t = e.target;
            if (t && t.closest && !t.closest('.ktoast-stack') && t !== D.body) dernierDehors = t;
        }, true);
    }
    function conteneur() {
        if (pile && pile.isConnected) return pile;
        preparer();
        pile = D.createElement('section');
        pile.className = 'ktoast-stack';
        pile.setAttribute('aria-label', T.label);
        pile.addEventListener('pointerover', () => deplier());
        pile.addEventListener('pointerout', (e) => { if (!e.relatedTarget || !pile.contains(e.relatedTarget)) replier(); });
        pile.addEventListener('focusin', () => deplier());
        pile.addEventListener('focusout', (e) => { if (!e.relatedTarget || !pile.contains(e.relatedTarget)) replier(); });
        glisserPourFermer(pile);
        direP = D.createElement('p');
        direP.className = 'ktoast-live';
        direP.setAttribute('aria-live', 'polite');
        direP.setAttribute('aria-atomic', 'true');
        pile.appendChild(direP);
        D.body.appendChild(pile);
        return pile;
    }
    // tiree vers la droite au-dela de 90 px (ou lancee vite), elle part ; en deca, elle revient
    function glisserPourFermer(p) {
        let g = null, sansClicJusqua = 0;
        p.addEventListener('pointerdown', (e) => {
            if (g || e.button !== 0 || e.target.closest('button')) return;
            const c = e.target.closest('.ktoast');
            if (!c || !c.classList.contains('is-on') || c.classList.contains('is-behind')) return;
            g = { c, id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), dx: 0, pris: false };
        });
        p.addEventListener('pointermove', (e) => {
            if (!g || e.pointerId !== g.id) return;
            const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
            if (!g.pris) {
                if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }
                if (dx < 8) return;
                g.pris = true;
                try { g.c.setPointerCapture(e.pointerId); } catch (er) { /* rien */ }
                g.c.classList.add('is-swiping');
            }
            g.dx = Math.max(0, dx);
            g.c.style.translate = `${g.dx}px 0`;
            g.c.style.opacity = String(Math.max(0.25, 1 - g.dx / 320));
        });
        const finir = (e, annule) => {
            if (!g || e.pointerId !== g.id) return;
            const x = g; g = null;
            if (!x.pris) return;
            sansClicJusqua = performance.now() + 400;
            x.c.classList.remove('is-swiping');
            x.c.style.removeProperty('opacity');
            const vite = x.dx > 40 && x.dx / Math.max(1, performance.now() - x.t0) > 0.6;
            const o = ouvertes.get(x.c.dataset.id);
            if (!annule && (x.dx > 90 || vite) && o) { o.close('dismissed'); return; }
            x.c.style.removeProperty('translate');
            if (!calm() && x.dx > 1) x.c.animate([{ translate: `${x.dx}px 0` }, { translate: '0 0' }], { duration: 200, easing: 'ease-out' });
        };
        p.addEventListener('pointerup', (e) => finir(e, false));
        p.addEventListener('pointercancel', (e) => finir(e, true));
        p.addEventListener('click', (e) => {
            if (performance.now() > sansClicJusqua) return;
            sansClicJusqua = 0; e.preventDefault(); e.stopPropagation();
        }, true);
    }
    function dire(t) {
        if (!direP) return;
        direP.textContent = '';
        setTimeout(() => { if (direP) direP.textContent = t; }, 60);
    }
    const CROIX = '<svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2.2 2.2l5.6 5.6M7.8 2.2 2.2 7.8"/></svg>';
    const RIEN = { id: null, el: null, close() {} };

    function toast(opts) {
        const o = opts || {};
        if (T.silence || !D.body) return RIEN;
        const id = String(o.id || ('kt' + (++n)));
        if (ouvertes.has(id)) ouvertes.get(id).close('replaced', true);
        const uid = 'ktoast-' + (++n);
        const titre = String(o.title || ''), texte = String(o.text || '');
        const actions = (Array.isArray(o.actions) ? o.actions : []).filter((x) => x && x.label).slice(0, 2);
        const el = D.createElement('div');
        el.className = 'ktoast';
        el.dataset.id = id;
        el.setAttribute('role', 'group');
        el.setAttribute('aria-labelledby', uid + '-t');
        if (texte) el.setAttribute('aria-describedby', uid + '-s');
        const main = D.createElement('div');
        main.className = 'ktoast__main' + (actions.length ? ' is-action' : '') + (o.icon instanceof Element ? ' has-icon' : '');
        if (o.icon instanceof Element) {
            const ic = D.createElement('span');
            ic.className = 'ktoast__ic';
            ic.appendChild(o.icon);
            main.appendChild(ic);
        }
        const txt = D.createElement('div'); txt.className = 'ktoast__txt';
        const haut = D.createElement('div'); haut.className = 'ktoast__top';
        const t = D.createElement('p'); t.className = 'ktoast__t'; t.id = uid + '-t'; t.textContent = titre;
        haut.appendChild(t);
        if (o.when) { const q = D.createElement('span'); q.className = 'ktoast__when'; q.textContent = String(o.when); haut.appendChild(q); }
        txt.appendChild(haut);
        if (texte) { const s = D.createElement('p'); s.className = 'ktoast__s'; s.id = uid + '-s'; s.textContent = texte; txt.appendChild(s); }
        main.appendChild(txt);
        el.appendChild(main);
        if (actions.length) {
            const acts = D.createElement('div'); acts.className = 'ktoast__acts';
            actions.forEach((a, i) => {
                const b = D.createElement('button');
                b.type = 'button';
                b.className = 'ktoast__btn' + (a.primary || i === 0 ? ' is-primary' : '');
                b.textContent = String(a.label);
                b.addEventListener('click', (e) => { e.stopPropagation(); faire(a); });
                acts.appendChild(b);
            });
            el.appendChild(acts);
        }
        const x = D.createElement('button');
        x.type = 'button';
        x.className = 'ktoast__x';
        x.setAttribute('aria-label', String(o.closeLabel || T.closeLabel));
        x.innerHTML = CROIX;
        el.appendChild(x);

        let avant = null;
        el.addEventListener('focusin', (e) => { if (!avant && e.relatedTarget && !el.contains(e.relatedTarget)) avant = e.relatedTarget; });
        let fermee = false, minuterie = 0, reste = Number(o.timeout) > 0 ? Number(o.timeout) : 0, depart = 0;
        let fil = null, part = 1, seg = reste;
        if (reste) {
            fil = D.createElement('i');
            fil.className = 'ktoast__time';
            fil.setAttribute('aria-hidden', 'true');
            el.appendChild(fil);
            el.classList.add('has-time', 'is-held');
        }
        function armer() {
            if (!reste || fermee || D.hidden || deplie) return;
            if (minuterie) suspendre();
            clearTimeout(minuterie); depart = Date.now(); minuterie = setTimeout(() => close('timeout'), reste);
            if (fil) {
                seg = reste;
                el.style.setProperty('--kt-k', part.toFixed(4));
                el.style.setProperty('--kt-ms', reste + 'ms');
                el.dataset.tour = el.dataset.tour === 'a' ? 'b' : 'a';
                el.classList.remove('is-held');
            }
        }
        function suspendre() {
            if (!minuterie) return;
            clearTimeout(minuterie); minuterie = 0;
            const r = Math.max(0, reste - (Date.now() - depart));
            if (fil) { part = Math.max(0, Math.min(1, part * r / Math.max(1, seg))); el.classList.add('is-held'); }
            reste = Math.max(1200, r);
        }
        const surVisibilite = () => { if (fermee) return; if (D.hidden) suspendre(); else if (!el.contains(D.activeElement)) armer(); };
        D.addEventListener('visibilitychange', surVisibilite);
        el.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            e.preventDefault(); e.stopPropagation(); close('dismissed');
        });
        x.addEventListener('click', (e) => { e.stopPropagation(); close('dismissed'); });
        main.addEventListener('click', () => { if (actions.length) faire(actions[0]); });
        function faire(a) { close('action', true); appeler(a.run); }
        function close(raison, sansFocus) {
            if (fermee) return;
            fermee = true;
            clearTimeout(minuterie);
            D.removeEventListener('visibilitychange', surVisibilite);
            ouvertes.delete(id);
            const dedans = el.contains(D.activeElement);
            el.classList.remove('is-on');
            el.classList.add('is-leaving');
            agencer();
            setTimeout(() => {
                el.remove();
                if (!ouvertes.size) { deplie = false; clearTimeout(repliT); repliT = 0; }
                else if (deplie && pile && !pile.querySelector('.ktoast:hover') && !pile.contains(D.activeElement)) replier();
                agencer();
            }, calm() ? 0 : 260);
            if (dedans && !sansFocus) {
                const r = avant && avant.isConnected ? avant : dernierDehors && dernierDehors.isConnected ? dernierDehors : null;
                if (r && typeof r.focus === 'function') r.focus({ preventScroll: true });
                else try { D.activeElement.blur(); } catch (er) { /* rien */ }
            }
            appeler(o.onClose, raison || 'closed');
        }
        const p = conteneur();
        p.insertBefore(el, direP.nextSibling);
        const tous = Array.from(ouvertes.values());
        if (tous.length >= Math.max(1, T.max)) tous[0].close('replaced', true);
        ouvertes.set(id, { el, close, suspendre, armer });
        agencer();
        el.getBoundingClientRect();          // le style de depart est pris : la transition d'entree part de la
        el.classList.add('is-on');
        dire(texte ? `${titre}. ${texte}` : titre);
        armer();
        if (o.sound && G.KaonaSons) G.KaonaSons.jouer(o.sound === true ? 'notify' : o.sound);
        return { id, el, close: (r) => close(r || 'closed') };
    }
    const toasts = {
        configure(c) {
            c = c || {};
            if (c.label != null) { T.label = String(c.label); if (pile) pile.setAttribute('aria-label', T.label); }
            if (c.closeLabel != null) T.closeLabel = String(c.closeLabel);
            if (c.max != null) T.max = Math.max(1, Math.min(5, Math.round(+c.max) || 3));
            return { label: T.label, closeLabel: T.closeLabel, max: T.max };
        },
        close: (id) => { const x = ouvertes.get(String(id)); if (x) x.close('closed'); return !!x; },
        closeAll: () => { for (const x of Array.from(ouvertes.values())) x.close('closed'); },
        list: () => Array.from(ouvertes.keys()),
        // « Ne pas deranger » : plus rien ne s'affiche, et ce qui est la s'en va
        silence: (b) => { if (b != null) { T.silence = !!b; if (T.silence) toasts.closeAll(); } return T.silence; },
    };

    /* ── Le menu deroulant en verre depoli (KaonaMotion.select, 1.1.0) ──────────────────────── */
    const CHEV_SVG = '<svg class="kselect__chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m4.2 6.2 3.8 3.8 3.8-3.8"/></svg>';
    let selectUid = 0;

    function normSelectOpts(list) {
        if (!Array.isArray(list)) return [];
        return list.map((item) => {
            if (typeof item === 'string' || typeof item === 'number') {
                return { value: String(item), label: String(item), sub: '', badge: '', disabled: false };
            }
            if (!item || typeof item !== 'object') return null;
            return {
                value: String(item.value == null ? '' : item.value),
                label: String(item.label == null ? (item.value == null ? '' : item.value) : item.label),
                sub: item.sub ? String(item.sub) : '',
                badge: item.badge ? String(item.badge) : '',
                disabled: !!item.disabled,
            };
        }).filter(Boolean);
    }

    function selectCreate(opts) {
        const o = Object.assign({}, opts || {});
        const uid = 'ksel-' + (++selectUid);
        const root = D.createElement('div');
        root.className = 'kselect' + (o.align === 'right' ? ' is-right' : '') + (o.className ? ' ' + o.className : '');
        if (Number(o.maxHeight) > 0) root.style.setProperty('--ks-max-h', Math.round(Number(o.maxHeight)) + 'px');

        const btn = D.createElement('button');
        btn.type = 'button';
        btn.className = 'kselect__btn';
        btn.setAttribute('aria-haspopup', 'listbox');
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-controls', uid + '-list');
        if (o.label) btn.setAttribute('aria-label', String(o.label));
        if (o.disabled) btn.disabled = true;

        if (o.icon) {
            const ic = D.createElement('span');
            ic.className = 'kselect__ic';
            ic.setAttribute('aria-hidden', 'true');
            if (o.icon instanceof Element) ic.appendChild(o.icon);
            else ic.innerHTML = String(o.icon);
            btn.appendChild(ic);
        }
        let prefixEl = null;
        if (o.prefix) {
            prefixEl = D.createElement('span');
            prefixEl.className = 'kselect__prefix';
            prefixEl.textContent = String(o.prefix);
            btn.appendChild(prefixEl);
        }
        const valEl = D.createElement('span');
        valEl.className = 'kselect__val';
        btn.appendChild(valEl);
        btn.insertAdjacentHTML('beforeend', CHEV_SVG);

        const menu = D.createElement('div');
        menu.className = 'kselect__menu';
        menu.id = uid + '-list';
        menu.setAttribute('role', 'listbox');
        if (o.label) menu.setAttribute('aria-label', String(o.label));
        menu.hidden = true;

        root.append(btn, menu);

        let options = normSelectOpts(o.options);
        let curVal = o.value != null ? String(o.value) : (options[0] ? options[0].value : '');
        let isOpen = false;
        let closeTimer = 0;
        let optEls = [];
        let typeBuf = '';
        let typeTimer = 0;

        function renderButton() {
            const found = options.find((x) => x.value === curVal);
            valEl.textContent = found ? found.label : (o.placeholder ? String(o.placeholder) : '');
        }

        function renderMenu() {
            menu.textContent = '';
            optEls = [];
            options.forEach((item, idx) => {
                const ob = D.createElement('button');
                ob.type = 'button';
                ob.className = 'kselect__opt';
                ob.id = uid + '-opt-' + idx;
                ob.setAttribute('role', 'option');
                const selected = item.value === curVal;
                ob.setAttribute('aria-selected', selected ? 'true' : 'false');
                ob.dataset.value = item.value;
                if (item.disabled) ob.disabled = true;

                const main = D.createElement('span');
                main.className = 'kselect__opt-main';
                const lbl = D.createElement('span');
                lbl.className = 'kselect__opt-lbl';
                lbl.textContent = item.label;
                main.appendChild(lbl);
                if (item.sub) {
                    const sub = D.createElement('span');
                    sub.className = 'kselect__opt-sub';
                    sub.textContent = item.sub;
                    main.appendChild(sub);
                }

                const right = D.createElement('span');
                right.className = 'kselect__opt-right';
                if (item.badge) {
                    const b = D.createElement('span');
                    b.textContent = item.badge;
                    right.appendChild(b);
                }
                if (selected) right.appendChild(check({ draw: false }));

                ob.append(main, right);
                ob.addEventListener('pointerenter', (e) => {
                    if (e.pointerType === 'mouse' && !item.disabled && G.KaonaSons) G.KaonaSons.jouer('hover');
                });
                ob.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (item.disabled) return;
                    choose(item.value, true);
                    close(true);
                });
                menu.appendChild(ob);
                optEls.push(ob);
            });
        }

        function setValue(val, fire) {
            const next = String(val == null ? '' : val);
            const changed = next !== curVal;
            curVal = next;
            renderButton();
            renderMenu();
            if (fire && changed) appeler(o.onChange, curVal, options.find((x) => x.value === curVal) || null);
        }

        function choose(val, user) {
            const next = String(val == null ? '' : val);
            const changed = next !== curVal;
            curVal = next;
            renderButton();
            renderMenu();
            if (user && G.KaonaSons) G.KaonaSons.jouer('click');
            if (changed) appeler(o.onChange, curVal, options.find((x) => x.value === curVal) || null);
        }

        function setOptions(nextOpts, nextVal) {
            options = normSelectOpts(nextOpts);
            if (nextVal !== undefined) curVal = String(nextVal == null ? '' : nextVal);
            else if (!options.some((x) => x.value === curVal) && options[0]) curVal = options[0].value;
            renderButton();
            renderMenu();
        }

        function focusIdx(idx) {
            const enabled = optEls.filter((el) => !el.disabled);
            if (!enabled.length) return;
            const target = enabled[((idx % enabled.length) + enabled.length) % enabled.length];
            if (target) target.focus({ preventScroll: false });
        }

        function open() {
            if (isOpen || btn.disabled) return;
            clearTimeout(closeTimer);
            isOpen = true;
            root.classList.remove('is-up');
            if (o.align !== 'right') root.classList.remove('is-right');
            menu.hidden = false;
            // Une seule lecture geometrique avant l'entree pour basculer vers le haut/gauche si besoin
            const r = btn.getBoundingClientRect();
            const vh = G.innerHeight || D.documentElement.clientHeight || 800;
            const vw = G.innerWidth || D.documentElement.clientWidth || 1200;
            const mh = Math.min(Number(o.maxHeight) || 280, menu.scrollHeight + 12 || 240);
            if (r.bottom + mh > vh - 12 && r.top > mh) root.classList.add('is-up');
            if (o.align !== 'right' && r.left + 210 > vw - 12) root.classList.add('is-right');
            menu.getBoundingClientRect();
            root.classList.add('is-open');
            btn.setAttribute('aria-expanded', 'true');
            if (G.KaonaSons) G.KaonaSons.jouer('click');
            const selIdx = optEls.findIndex((el) => el.getAttribute('aria-selected') === 'true' && !el.disabled);
            const firstIdx = optEls.findIndex((el) => !el.disabled);
            const focusTarget = optEls[selIdx >= 0 ? selIdx : firstIdx];
            if (focusTarget) focusTarget.focus({ preventScroll: true });
        }

        function close(restoreFocus) {
            if (!isOpen) return;
            isOpen = false;
            root.classList.remove('is-open');
            btn.setAttribute('aria-expanded', 'false');
            clearTimeout(closeTimer);
            closeTimer = setTimeout(() => { if (!isOpen) menu.hidden = true; }, calm() ? 0 : 160);
            if (restoreFocus && btn.isConnected) btn.focus({ preventScroll: true });
        }

        function toggle() { if (isOpen) close(false); else open(); }

        const onDocDown = (e) => { if (isOpen && !root.contains(e.target)) close(false); };
        const onDocKey = (e) => {
            if (!isOpen) return;
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
            else if (e.key === 'Tab') { close(false); }
        };

        btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
        btn.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                open();
            }
        });
        menu.addEventListener('keydown', (e) => {
            const enabled = optEls.filter((el) => !el.disabled);
            if (!enabled.length) return;
            const cur = enabled.indexOf(D.activeElement);
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                enabled[(cur + 1 + enabled.length) % enabled.length].focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                enabled[(cur - 1 + enabled.length) % enabled.length].focus();
            } else if (e.key === 'Home') {
                e.preventDefault();
                focusIdx(0);
            } else if (e.key === 'End') {
                e.preventDefault();
                focusIdx(enabled.length - 1);
            } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                clearTimeout(typeTimer);
                typeBuf += e.key.toLowerCase();
                typeTimer = setTimeout(() => { typeBuf = ''; }, 550);
                const hit = enabled.find((el) => (el.textContent || '').trim().toLowerCase().startsWith(typeBuf));
                if (hit) hit.focus();
            }
        });

        D.addEventListener('pointerdown', onDocDown);
        D.addEventListener('keydown', onDocKey);
        renderButton();
        renderMenu();

        return {
            el: root,
            open,
            close: () => close(false),
            toggle,
            getValue: () => curVal,
            setValue: (v) => setValue(v, false),
            setOptions,
            destroy() {
                clearTimeout(closeTimer);
                clearTimeout(typeTimer);
                D.removeEventListener('pointerdown', onDocDown);
                D.removeEventListener('keydown', onDocKey);
                root.remove();
            },
        };
    }

    function selectEnhance(selectEl, opts) {
        if (!selectEl || selectEl.nodeName !== 'SELECT') return null;
        if (selectEl._kselect) { selectEl._kselect.refresh(); return selectEl._kselect; }
        const o = Object.assign({}, opts || {});
        const readOpts = () => Array.from(selectEl.options || []).map((op) => ({
            value: op.value,
            label: op.textContent || op.label || op.value,
            disabled: !!op.disabled,
        }));
        const label = o.label || selectEl.getAttribute('aria-label') || '';
        const inst = selectCreate({
            options: readOpts(),
            value: selectEl.value,
            label,
            prefix: o.prefix,
            icon: o.icon,
            align: o.align,
            maxHeight: o.maxHeight,
            className: o.className,
            disabled: selectEl.disabled,
            onChange(val, item) {
                if (selectEl.value !== val) {
                    selectEl.value = val;
                    selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                }
                appeler(o.onChange, val, item);
            },
        });
        selectEl.classList.add('kselect-native-sr');
        selectEl.setAttribute('aria-hidden', 'true');
        selectEl.tabIndex = -1;
        selectEl.insertAdjacentElement('afterend', inst.el);
        const onNativeChange = () => { inst.setValue(selectEl.value); };
        selectEl.addEventListener('change', onNativeChange);
        const api = Object.assign({}, inst, {
            refresh() { inst.setOptions(readOpts(), selectEl.value); },
            destroy() {
                selectEl.removeEventListener('change', onNativeChange);
                selectEl.classList.remove('kselect-native-sr');
                selectEl.removeAttribute('aria-hidden');
                selectEl.removeAttribute('tabindex');
                delete selectEl._kselect;
                inst.destroy();
            },
        });
        selectEl._kselect = api;
        return api;
    }

    G.KaonaMotion = {
        version: VERSION,
        calm,
        swap,
        ring: { create: ringCreate },
        check, drawCheck,
        shake, invalid, valid,
        flash,
        flip, leave,
        closeShrink, openGrow,
        toast, toasts,
        select: { create: selectCreate, enhance: selectEnhance },
    };
})();
