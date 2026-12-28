'use strict';
/*
 * Spielerköpfe und Item-Bilder über den eigenen Server.
 * Der Browser der Besucher spricht so nie mit mc-heads.net & Co., deren Server sehen nur unsere Adresse.
 * Bilder bleiben im Arbeitsspeicher (LRU). Ist eine Quelle weg, gibt es das alte Bild oder einen Platzhalter.
 *
 *   /bild/kopf/<name>/<groesse>.png    /bild/koerper/<name>.png
 *   /bild/item/<item|block>/<id>.png   /bild/icon/<id>.webp (oder .png)
 */
const TAG = 86400000;
const MAX_BYTES = 48 * 1024 * 1024, MAX_BILD = 400 * 1024, GLEICHZEITIG = 12, WARTEND_MAX = 400;
const GROESSEN = new Set(['24', '32', '64', '100']);
// Schlichter Pixel-Kopf ohne Vorbild, falls es keinen Skin gibt
const PLATZHALTER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges"><path fill="#4a5468" d="M0 0h8v8H0z"/><path fill="#5d687e" d="M0 2h8v5H0z"/><path fill="#262e3e" d="M1 4h2v1H1zM5 4h2v1H5z"/></svg>');

module.exports = function bilder({ item, icon, direkt }) {
  const L = new Map();    // Pfad -> { inhalt, typ, bis, groesse } (inhalt null = gibt es nicht)
  const laeuft = new Map();
  const warten = []; let aktiv = 0, bytes = 0;

  function quelle(pfad) {
    let m = pfad.match(/^\/bild\/kopf\/([A-Za-z0-9_]{1,16})\/(\d+)\.png$/);
    if (m && GROESSEN.has(m[2])) return { url: `https://mc-heads.net/avatar/${m[1]}/${m[2]}`, frisch: TAG, kopf: true };
    if (pfad.startsWith('/bild/kopf/')) return { kopf: true }; // z. B. Discord-Name mit Leerzeichen: kein Minecraft-Name, also Platzhalter
    m = pfad.match(/^\/bild\/koerper\/([A-Za-z0-9_]{1,16})\.png$/);
    if (m) return { url: `https://mc-heads.net/body/${m[1]}/180`, frisch: TAG };
    m = item && pfad.match(/^\/bild\/item\/(item|block)\/([a-z0-9_]{1,64})\.png$/);
    if (m) return { url: item.replace('{art}', m[1]).replace('{id}', m[2]), frisch: 30 * TAG };
    m = icon && pfad.match(/^\/bild\/icon\/([a-z0-9_]{1,64})\.(webp|png)$/);
    if (m) return { url: icon.replace('{id}', m[1]).replace(/\.webp$/, `.${m[2]}`), frisch: 30 * TAG };
    return null;
  }

  function merken(pfad, e) {
    const alt = L.get(pfad); if (alt) { bytes -= alt.groesse; L.delete(pfad); }
    e.groesse = (e.inhalt?.length || 0) + 200; bytes += e.groesse; L.set(pfad, e);
    for (const [k, x] of L) { if (bytes <= MAX_BYTES) break; bytes -= x.groesse; L.delete(k); }
    return e;
  }
  const platz = () => aktiv < GLEICHZEITIG ? (aktiv++, Promise.resolve()) : new Promise(ok => warten.push(ok));
  const frei = () => { const n = warten.shift(); if (n) n(); else aktiv--; };

  async function holen(pfad, q) {
    const alt = L.get(pfad);
    if (warten.length >= WARTEND_MAX) return alt || { inhalt: null, kurz: true };
    await platz();
    try {
      const r = await fetch(q.url, { signal: AbortSignal.timeout(8000), headers: { accept: 'image/*', 'user-agent': 'CoreMarket-Website (+https://core.mar-ket.de)' } });
      if (r.status === 404) return merken(pfad, { inhalt: null, bis: Date.now() + 6 * 3600000 });
      const typ = (r.headers.get('content-type') || '').split(';')[0].trim();
      if (!r.ok || !/^image\/(png|webp|jpeg|gif)$/.test(typ)) throw new Error(`HTTP ${r.status} ${typ}`);
      if (Number(r.headers.get('content-length')) > MAX_BILD) throw new Error('zu groß');
      const inhalt = Buffer.from(await r.arrayBuffer());
      if (inhalt.length > MAX_BILD) throw new Error('zu groß');
      return merken(pfad, { inhalt, typ, bis: Date.now() + q.frisch });
    } catch (e) {
      console.warn(`[bilder] ${pfad}: ${e.message}`);
      // Altes Bild weiter benutzen, in 5 Minuten nochmal versuchen
      return merken(pfad, { ...(alt || { inhalt: null }), kurz: true, bis: Date.now() + 5 * 60000 });
    } finally { frei(); }
  }

  /** { status, inhalt, typ, cache } oder { umleiten } oder null, wenn der Pfad kein Bild ist */
  return async function bild(pfad) {
    const q = quelle(pfad);
    if (!q) return null;
    if (!q.url) return { status: 200, inhalt: PLATZHALTER, typ: 'image/svg+xml', cache: 86400 };
    if (direkt) return { umleiten: q.url };
    let e = L.get(pfad);
    if (e) { L.delete(pfad); L.set(pfad, e); } // zuletzt benutzt nach hinten
    if (!e || e.bis < Date.now()) {
      if (!laeuft.has(pfad)) laeuft.set(pfad, holen(pfad, q).finally(() => laeuft.delete(pfad)));
      if (!e?.inhalt) e = await laeuft.get(pfad); // ein altes Bild geht sofort raus, das neue kommt beim nächsten Mal
    }
    if (e.inhalt) return { status: 200, inhalt: e.inhalt, typ: e.typ, cache: e.kurz ? 300 : 86400 };
    if (q.kopf) return { status: 200, inhalt: PLATZHALTER, typ: 'image/svg+xml', cache: 300 };
    return { status: 404, inhalt: Buffer.alloc(0), typ: 'text/plain', cache: e.kurz ? 60 : 3600 };
  };
};
