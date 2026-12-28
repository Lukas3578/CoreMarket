'use strict';
/* CoreMarket-Startseite: der Kern im Spawner-Käfig und die Spawner-Leiste.
 * Die Leiste funktioniert wie die Hotbar im Spiel: anklicken, Pfeiltasten oder Zahlentasten.
 * Der gewählte Spawner bestimmt Farbe und Preise. Nutzt Helfer aus app.js (window.CM). */
(() => {
  const CM = window.CM, $ = s => document.querySelector(s);
  const leiste = $('#leiste'), kern = $('#kern');
  if (!CM || !leiste || !kern) return;
  const { esc, preis, slug, ruhig } = CM;
  // Kräftigere Farben für Kreaturen, die sonst zu dunkel oder zu blass leuchten
  const FARBE = { cow: '#d07a3a', mooshroom: '#d8392f', iron_golem: '#e8d3ad', skeleton: '#b9d3f0', spider: '#d8262f', cave_spider: '#1fa3b8', wither_skeleton: '#7d6bd6', enderman: '#b455d6' };
  let SPAWNER = [], wahl = 0, stand = '';

  /* ---------- Preise ---------- */
  const fehlt = v => v === null || v === undefined;
  const stueck = (s, art, n) => { const ab = s[art + 'Ab'], st = s[art + 'Staffel']; return ab && n >= ab && !fehlt(st) ? st : s[art]; };
  const mengeFeld = $('#angebot-menge');
  const menge = () => Math.max(1, Math.min(10000, Math.round(+mengeFeld.value) || 1));

  function angebotZeigen() {
    const s = SPAWNER[wahl]; if (!s) return;
    const n = menge(), kauf = stueck(s, 'verkauf', n), verkauf = stueck(s, 'ankauf', n);
    $('#angebot').hidden = false;
    $('#angebot-name').textContent = `${s.name} Spawner`;
    const setz = (id, v, leer) => { const e = $(id); e.textContent = fehlt(v) ? leer : preis(v * n); e.classList.toggle('aus', fehlt(v)); };
    setz('#angebot-kauf', kauf, 'kein Verkauf'); setz('#angebot-verkauf', verkauf, 'kein Ankauf');
    const tipp = [];
    if (!fehlt(s.verkaufStaffel) && s.verkaufAb && !fehlt(s.verkauf)) tipp.push(n >= s.verkaufAb ? `Mengenpreis: ${preis(kauf)} pro Stück beim Kauf.` : `Ab ${s.verkaufAb} Stück zahlst du nur ${preis(s.verkaufStaffel)} pro Spawner.`);
    else if (!fehlt(s.ankaufStaffel) && s.ankaufAb && !fehlt(s.ankauf)) tipp.push(n >= s.ankaufAb ? `Mengenpreis: ${preis(verkauf)} pro Stück beim Verkauf.` : `Ab ${s.ankaufAb} Stück bekommst du ${preis(s.ankaufStaffel)} pro Spawner.`);
    $('#angebot-info').textContent = tipp[0] || `Preis für ${n === 1 ? 'einen Spawner' : `${n} Spawner`}.`;
    $('#angebot-link').href = `/spawner/${slug(s.name)}`;
  }

  /* ---------- Leiste ---------- */
  function waehlen(i, fokus) {
    if (!SPAWNER.length) return;
    wahl = (i + SPAWNER.length) % SPAWNER.length;
    leiste.querySelectorAll('[role="radio"]').forEach((b, k) => { const an = k === wahl; b.setAttribute('aria-checked', String(an)); b.tabIndex = an ? 0 : -1; if (an && fokus) b.focus(); });
    angebotZeigen();
    const m = CM.farbe(SPAWNER[wahl].name); KERN.farbe(FARBE[m.id] || m.a);
  }
  function fuellen(d) {
    const l = d?.preise?.spawner || [], neu = JSON.stringify(l);
    if (neu === stand) return;
    stand = neu;
    const vorher = SPAWNER[wahl]?.name; SPAWNER = l;
    if (!l.length) { leiste.innerHTML = '<p class="leer">Gerade sind keine Preise eingetragen. Im Discord stehen sie immer aktuell.</p>'; $('#angebot').hidden = true; return; }
    leiste.style.setProperty('--n', l.length);
    leiste.innerHTML = l.map((s, i) => `<button type="button" role="radio" aria-checked="false" data-i="${i}" class="fach">
      <span class="fach-bild">${CM.spawnerIcon(s.name)}</span><span class="fach-name">${esc(s.name)}</span>
      <span class="fach-preise"><span class="gold-text${fehlt(s.verkauf) ? ' aus' : ''}"><span class="sr">Du zahlst </span>${fehlt(s.verkauf) ? 'STOP' : preis(s.verkauf)}</span><span class="gruen-text${fehlt(s.ankauf) ? ' aus' : ''}"><span class="sr">Du bekommst </span>${fehlt(s.ankauf) ? 'STOP' : preis(s.ankauf)}</span></span></button>`).join('');
    const wieder = l.findIndex(s => s.name === vorher);
    waehlen(wieder >= 0 ? wieder : 0);
  }
  leiste.addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) waehlen(+b.dataset.i); });
  leiste.addEventListener('keydown', e => {
    const dazu = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (dazu) { e.preventDefault(); waehlen(wahl + dazu, true); }
  });
  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (/^[1-9]$/.test(e.key) && SPAWNER[+e.key - 1]) waehlen(+e.key - 1);
  });
  mengeFeld.addEventListener('input', angebotZeigen);
  mengeFeld.addEventListener('change', () => { mengeFeld.value = menge(); });
  document.querySelectorAll('[data-plus]').forEach(b => b.addEventListener('click', () => { mengeFeld.value = Math.max(1, Math.min(10000, menge() + +b.dataset.plus)); angebotZeigen(); }));

  /* ---------- Der Kern: drehender Käfig mit leuchtendem Würfel, auf Canvas gezeichnet ----------
   * Parallelprojektion: jede Würfelseite ist eine verzerrte Fläche, deshalb reichen setTransform und fillRect. */
  const KERN = (() => {
    const c = kern.getContext('2d'), B = 480, H = 420, R = 118, NEIG = 0.46;
    const winter = document.documentElement.classList.contains('winter');
    let dreh = 0.6, tempo = 0.35, sichtbar = true, letzte = 0, laeuft = false, zieht = null, an = 0;
    let rgb = [255, 190, 61], ziel = rgb;
    const zufall = (n => () => (n = (n * 16807) % 2147483647) / 2147483647)(4711);
    const flecken = Array.from({ length: 6 }, () => Array.from({ length: 36 }, () => zufall()));
    // Käfig: 16er-Raster, Rahmen 2 Pixel, dazwischen Gitterstäbe
    const STAEBE = [[0, 0, 16, 2], [0, 14, 16, 2], [0, 2, 2, 12], [14, 2, 2, 12], [5, 2, 1, 12], [10, 2, 1, 12], [2, 5, 12, 1], [2, 10, 12, 1]];
    const NIETEN = [[0, 0], [14, 0], [0, 14], [14, 14]];
    // Seiten: Mittelpunkt n, Achsen u (rechts) und v (unten)
    const SEITEN = [
      { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }, { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
      { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] }, { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
      { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] }, { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    ];
    const funken = [];
    const css = (f, hell = 1, a = 1) => `rgba(${f.map(x => Math.max(0, Math.min(255, Math.round(x * hell)))).join(',')},${a})`;
    const proj = ([x, y, z], w) => {
      const cs = Math.cos(w), sn = Math.sin(w), x1 = x * cs + z * sn, z1 = -x * sn + z * cs;
      return [x1, y * Math.cos(NEIG) + z1 * Math.sin(NEIG), z1 * Math.cos(NEIG) - y * Math.sin(NEIG)];
    };
    function seite(s, r, w, my, raster, malen) {
      const n = proj(s.n, w), u = proj(s.u, w), v = proj(s.v, w), k = 2 * r / raster;
      const dpr = kern.width / B;
      c.setTransform(dpr * u[0] * k, dpr * u[1] * k, dpr * v[0] * k, dpr * v[1] * k,
        dpr * (B / 2 + (n[0] - u[0] - v[0]) * r), dpr * (my + (n[1] - u[1] - v[1]) * r));
      malen(n);
    }
    const licht = n => 0.62 + 0.38 * Math.max(0, n[2]) - 0.16 * n[0] - 0.22 * n[1];
    function kaefig(w, my, vorne) {
      SEITEN.forEach((s, i) => {
        const tiefe = proj(s.n, w)[2]; if ((tiefe > 0) !== vorne) return;
        seite(s, R, w, my, 16, n => {
          const h = vorne ? licht(n) : 0.42;
          c.fillStyle = css([66, 78, 102], h * 1.25); for (const st of STAEBE.slice(4)) c.fillRect(...st);
          c.fillStyle = css([88, 102, 130], h * 1.2); for (const st of STAEBE.slice(0, 4)) c.fillRect(...st);
          c.fillStyle = css([150, 166, 196], h * 1.15); for (const [x, y] of NIETEN) c.fillRect(x, y, 2, 2);
          // Schein des Kerns auf der Innenseite
          if (!vorne) { c.fillStyle = css(rgb, 1, 0.22); for (const st of STAEBE) c.fillRect(...st); }
          if (winter && i === 4 && vorne) {
            c.fillStyle = '#eef4fb'; c.fillRect(0, 0, 16, 2); c.fillRect(0, 14, 16, 2); c.fillRect(0, 2, 2, 12); c.fillRect(14, 2, 2, 12);
            c.fillStyle = '#cfdcec'; c.fillRect(3, 1, 3, 1); c.fillRect(11, 0, 2, 1); c.fillRect(15, 5, 1, 3); c.fillRect(6, 15, 4, 1); c.fillRect(0, 9, 1, 3);
          }
          if (winter && i < 4 && vorne) { c.fillStyle = '#eef4fb'; c.fillRect(0, 0, 16, 1); for (const [x, b, l] of [[1, 2, 2], [5, 1, 3], [9, 3, 2], [14, 1, 2]]) c.fillRect(x, 0, b, l); }
        });
      });
    }
    function wuerfel(w, my, r) {
      SEITEN.forEach((s, i) => {
        if (proj(s.n, w)[2] <= 0) return;
        seite(s, r, w, my, 6, n => {
          const h = licht(n);
          for (let k = 0; k < 36; k++) {
            const x = k % 6, y = (k / 6) | 0, mitte = Math.max(Math.abs(x - 2.5), Math.abs(y - 2.5)) < 1;
            const weiss = mitte ? 0.62 : 0;
            c.fillStyle = css(rgb.map(q => q + (255 - q) * weiss), mitte ? 1.08 : h * (0.7 + flecken[i][k] * 0.62));
            c.fillRect(x, y, 1.03, 1.03);
          }
        });
      });
    }
    function funke(viel) {
      const w = Math.random() * 6.283, r = 30 + Math.random() * 90;
      funken.push({ x: B / 2 + Math.cos(w) * r, y: 230 + Math.sin(w) * r * 0.5, vx: Math.cos(w) * (viel ? 70 : 6), vy: -(viel ? 60 : 26) - Math.random() * 40, g: 3 + ((Math.random() * 3) | 0) * 2, t: 0, d: 0.9 + Math.random() * 1.1 });
    }
    function malen(zeit) {
      const schweben = ruhig ? 0 : Math.sin(zeit * 1.3) * 5, my = 205;
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, kern.width, kern.height);
      const dpr = kern.width / B; c.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Lichtfleck auf dem Boden, in Pixel-Stufen
      for (let i = 0; i < 5; i++) { c.fillStyle = css(rgb, 1, 0.035 + i * 0.014); const b = 330 - i * 52, h = 74 - i * 12; c.fillRect(B / 2 - b / 2, 366 - h / 2, b, h); }
      kaefig(dreh, my, false);
      wuerfel(-dreh * 2.1 - an * 2, my + schweben, 45 + (ruhig ? 0 : Math.sin(zeit * 2.6) * 2) + an * 9);
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const f of funken) { const p = f.t / f.d; c.fillStyle = css(rgb.map(q => q + (255 - q) * 0.35 * (1 - p)), 1, 1 - p * p); const g = Math.max(1, Math.round(f.g * (1 - p * 0.6))); c.fillRect(Math.round(f.x), Math.round(f.y), g, g); }
      kaefig(dreh, my, true);
    }
    function takt(t) {
      if (!laeuft) return;
      const dt = Math.min(0.05, (t - letzte) / 1000 || 0.016); letzte = t;
      an = Math.max(0, an - dt * 1.8);
      if (!zieht) { tempo += (0.35 - tempo) * Math.min(1, dt * 1.6); dreh += tempo * dt; }
      rgb = rgb.map((q, i) => q + (ziel[i] - q) * Math.min(1, dt * 7));
      if (funken.length < 34 && Math.random() < dt * 15) funke(false);
      for (const f of funken) { f.t += dt; f.x += f.vx * dt; f.y += f.vy * dt; f.vx *= 0.97; }
      for (let i = funken.length; i--;) if (funken[i].t >= funken[i].d) funken.splice(i, 1);
      malen(t / 1000); requestAnimationFrame(takt);
    }
    function los() { const soll = sichtbar && !document.hidden && !ruhig; if (soll && !laeuft) { laeuft = true; letzte = performance.now(); requestAnimationFrame(takt); } else if (!soll) laeuft = false; }
    function groesse() { const dpr = Math.min(2, devicePixelRatio || 1), b = kern.clientWidth || B; const f = Math.max(1, Math.min(2, b * dpr / B)); kern.width = B * f; kern.height = H * f; if (!laeuft) malen(0); }
    addEventListener('resize', groesse);
    document.addEventListener('visibilitychange', los);
    if ('IntersectionObserver' in window) new IntersectionObserver(e => { sichtbar = e[0].isIntersecting; los(); }).observe(kern);
    // Mit Maus oder Finger drehen
    kern.addEventListener('pointerdown', e => { zieht = { x: e.clientX, t: performance.now() }; kern.setPointerCapture(e.pointerId); });
    kern.addEventListener('pointermove', e => { if (!zieht) return; const dx = e.clientX - zieht.x, t = performance.now(); dreh += dx * 0.011; tempo = Math.max(-9, Math.min(9, dx * 0.011 / Math.max(0.008, (t - zieht.t) / 1000))); zieht = { x: e.clientX, t }; if (!laeuft) malen(0); });
    for (const n of ['pointerup', 'pointercancel']) kern.addEventListener(n, () => { zieht = null; });
    groesse(); los();
    let erst = true;
    return { farbe(hex) {
      ziel = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
      if (erst || ruhig) { rgb = ziel; erst = false; if (!laeuft) malen(0); return; }
      an = 1; tempo = 3.2; for (let i = 0; i < 16; i++) funke(true);
    } };
  })();

  let anfang = CM.daten(); if (!anfang) { try { anfang = JSON.parse($('#start-daten').textContent).daten; } catch { /* kommt gleich nach */ } }
  if (anfang) fuellen(anfang);
  document.addEventListener('cm-daten', e => fuellen(e.detail));
})();
