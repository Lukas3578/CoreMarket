'use strict';
/*
 * Preise aus der offiziellen HugoSMP-API, nur lesend. Format wie bot/preistracker.js, Preise in Millionen.
 * Schlüssel: daten/hugoauth.json ("apiKey") oder HUGOSMP_API_KEY. Nur auf dem Server, nie im Browser.
 * Prüfen: node hugomarkt.js
 */
module.exports = ({ schluessel, basis = 'https://api.hugosmp.net' }) => {
  const TAKT = 10 * 60000; // die API rechnet die Preise alle 10 Minuten neu
  const speicher = new Map();

  async function api(pfad) {
    const r = await fetch(basis + pfad, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json', authorization: `Bearer ${schluessel}`, 'user-agent': 'CoreMarket-Website' } });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) throw Object.assign(new Error(`HTTP ${r.status} ${d?.error?.code || ''}`.trim()), { status: r.status });
    return d;
  }
  // Ein Abruf pro Schlüssel gleichzeitig; schlägt er fehl, bleiben die alten Daten und es gibt 1 Min. Pause
  async function gemerkt(name, ms, holen) {
    let c = speicher.get(name);
    if (!c) { speicher.set(name, c = { d: null, bis: 0, laeuft: null, fehler: null }); if (speicher.size > 400) speicher.delete(speicher.keys().next().value); }
    if (Date.now() >= c.bis && !c.laeuft) c.laeuft = holen()
      .then(d => { c.d = d; c.fehler = null; c.bis = Date.now() + ms; })
      .catch(e => { c.fehler = e; c.bis = Date.now() + 60000; console.warn(`[hugomarkt] ${name}: ${e.message}`); })
      .finally(() => { c.laeuft = null; });
    if (!c.d && c.laeuft) await c.laeuft;
    if (!c.d && c.fehler) throw c.fehler;
    return c.d;
  }

  const mio = v => typeof v === 'number' ? v / 1e6 : null;
  const namen = () => gemerkt('namen', 86400000, async () => new Map((await api('/v1/catalog/items?lang=en')).items.map(i => [i.id, i.name])));
  const kurz = (i, n, stand) => ({
    id: i.id, name: n.get(i.id) || i.id.replace(/_/g, ' '),
    ah: { min: mio(i.lowest_offer), schnitt: null, anzahl: null }, order: { max: mio(i.highest_order), schnitt: null, anzahl: null },
    preis: mio(i.price), verkauft: i.sold, at: stand,
    trend: { tag: null, woche: i.price && i.price_7d ? Math.round((i.price / i.price_7d - 1) * 1000) / 10 : null },
    spark: (i.spark || []).filter(v => typeof v === 'number').map(mio),
  });

  const uebersicht = () => gemerkt('alle', TAKT, async () => {
    const n = await namen();
    let items = [], after = '', stand = Date.now();
    for (let seite = 0; seite < 60; seite++) {
      const d = await api(`/v1/market/items?limit=50${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      stand = Date.parse(d.updated_at) || stand;
      items = items.concat(d.items.map(i => kurz(i, n, stand)));
      if (!(after = d.next)) break;
    }
    return { quelle: 'hugosmp', stand, scan: { letzter: stand }, items };
  });

  async function item(id) {
    const u = await uebersicht();
    const k = u.items.find(i => i.id === id);
    if (!k) return null;
    const h = await gemerkt(`verlauf:${id}`, TAKT, () => api(`/v1/market/items/${encodeURIComponent(id)}/history?days=90`));
    return { ...k, quelle: 'hugosmp', ahTop: [], orderTop: [], scan: u.scan,
      verlauf: h.days.map(t => ({ t: Date.parse(t.day), ahMin: mio(t.price), ahSchnitt: null, orderMax: null, q: 'r' })) };
  }

  return { uebersicht, item };
};

if (require.main === module) {
  let k = process.env.HUGOSMP_API_KEY;
  try { k = k || require('./daten/hugoauth.json').apiKey; } catch { /* keine Datei */ }
  if (!k) { console.log('Kein API-Schlüssel eingetragen.'); process.exit(1); }
  module.exports({ schluessel: k }).uebersicht()
    .then(d => console.log(`OK: ${d.items.length} Items, zum Beispiel:`, d.items[0]))
    .catch(e => { console.log('Fehler:', e.message); process.exit(1); });
}
