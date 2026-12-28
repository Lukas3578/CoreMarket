'use strict';
/*
 * Admin-Bereich der Website: wer ist in welchem Clan?
 *
 * Die Wahrheit liegt im Bot (daten.json). Diese Datei speichert keine Mitglieder, sie reicht Änderungen
 * an die Admin-API des Bots weiter. Dadurch stimmen Website, Discord-Liste und Bot-Panel immer überein.
 *
 *  - Anmeldung mit den Admin-Konten des Bots (dieselben wie im Panel)
 *  - Die Bot-Sitzung bleibt auf dem Server, der Browser bekommt nur ein eigenes HttpOnly-Cookie
 *  - An den Browser geht nur, was die Seite braucht: kein Geld, keine Notizen, keine Discord-IDs
 */
const crypto = require('node:crypto');

const SITZUNG_MS = 12 * 3600000;       // so lange gilt auch die Sitzung im Bot
const SPERRE_MS = 15 * 60000, SPERRE_MAX = 5;
const NAME = /^[A-Za-z0-9_]{2,16}$/, ID = /^[a-f0-9]{6,32}$/;
const lokal = host => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host);

module.exports = function admin({ bot, besucherIp, nachAenderung }) {
  const basis = new URL(bot);
  if (basis.protocol !== 'https:' && !lokal(basis.hostname)) throw new Error('BOT_ADMIN_URL muss https:// sein oder auf 127.0.0.1 zeigen, sonst gehen Passwörter unverschlüsselt durchs Netz.');
  const SITZ = new Map();   // Hash des Cookies -> { bot, name, bis }
  const FEHL = new Map();   // IP -> [Zeitpunkte]
  const hash = t => crypto.createHash('sha256').update(t).digest('hex');
  const fehler = (status, text) => Object.assign(new Error(text), { status });

  setInterval(() => {
    const jetzt = Date.now();
    for (const [k, s] of SITZ) if (s.bis < jetzt) SITZ.delete(k);
    for (const [k, l] of FEHL) if (!l.some(t => t > jetzt - SPERRE_MS)) FEHL.delete(k);
  }, 10 * 60000).unref();

  /* ---------- Anfrage an den Bot ---------- */
  async function frag(pfad, body, { cookie, ip } = {}) {
    let r;
    try {
      r = await fetch(new URL(pfad, basis), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), body: JSON.stringify(body || {}),
        headers: {
          'content-type': 'application/json', 'x-hs': '1', 'user-agent': 'CoreMarket-Website',
          ...(cookie ? { cookie: `hs=${cookie}` } : {}),
          // Nur beim direkten Weg zum Bot: über Cloudflare darf diesen Kopf niemand selbst setzen
          ...(ip && lokal(basis.hostname) ? { 'cf-connecting-ip': ip } : {}),
        },
      });
    } catch { throw fehler(503, 'Der Bot ist gerade nicht erreichbar. Versuch es gleich nochmal.'); }
    let d = null; try { d = await r.json(); } catch { /* keine JSON-Antwort */ }
    if (!r.ok || !d) throw fehler(r.ok ? 502 : r.status, d?.error || `Der Bot hat unerwartet geantwortet (HTTP ${r.status}).`);
    return { daten: d.data, cookie: (r.headers.get('set-cookie') || '').match(/\bhs=([a-f0-9]{64})/)?.[1] || '' };
  }

  /* ---------- Was der Browser sehen darf ---------- */
  const versteckte = s => new Set(String(s.einst?.pubAus || '').toLowerCase().split(/[\s,;]+/).filter(Boolean));
  function ansicht(s) {
    const aus = versteckte(s), ab = s.clanAbgleich || {};
    return {
      ich: { name: s.ich.anzeige || s.ich.name, rang: s.ich.rang || '', darfAbgleich: Boolean(s.ich.owner || s.ich.bank) },
      clans: (s.einst?.clans || []).map(c => ({ key: c.key, name: c.name })),
      mitglieder: (s.mitglieder || []).map(m => ({ id: m.id, name: m.name, clan: m.clan, seit: m.seit || 0, da: m.imSpiel !== false, wegSeit: m.wegSeit || 0, fest: Boolean(m.fest), versteckt: aus.has(m.name.toLowerCase()), von: String(m.von || ''), geaendert: m.aktualisiert || 0 })),
      abgleich: { laeuft: Boolean(ab.laeuft), at: ab.sync?.at || 0, stunden: ab.stunden || 0, fehler: ab.fehler || Object.values(ab.sync?.proClan || {}).map(x => x.fehler).filter(Boolean)[0] || '' },
      ereignisse: (ab.ereignisse || []).slice(0, 12).map(e => ({ at: e.at, art: e.art, name: e.name, clan: e.clan, vorher: e.vorher || '', tage: e.tage || 0 })),
      festGeht: s.clanFest === true,
      oeffentlich: Boolean(s.einst?.pubAn && s.einst?.pubMitglieder),
    };
  }
  /** Clan-Liste genau so, wie /api/public sie liefern wird. Damit ist die Änderung sofort auf der Website. */
  function clansOeffentlich(s) {
    if (!s.einst?.pubAn) return null;
    const aus = versteckte(s);
    return (s.einst.clans || []).map(c => {
      const l = (s.mitglieder || []).filter(m => m.clan === c.key && m.imSpiel !== false && !aus.has(m.name.toLowerCase()));
      return { key: c.key, name: c.name, anzahl: l.length, mitglieder: s.einst.pubMitglieder ? l.sort((a, b) => a.seit - b.seit).map(m => ({ name: m.name, seit: m.seit })) : [] };
    });
  }

  /* ---------- Änderungen ---------- */
  async function aendern(body, opt) {
    let { daten: s } = await frag('/api/stand', {}, opt);
    const clan = String(body.clan || ''), clans = (s.einst?.clans || []).map(c => c.key);
    const finde = id => (s.mitglieder || []).find(m => m.id === id);
    const schick = async b => { s = (await frag('/api/mitglied', b, opt)).daten; };
    const ids = [...new Set(Array.isArray(body.ids) ? body.ids : [])].filter(x => typeof x === 'string' && ID.test(x)).slice(0, 100);
    const probleme = []; let geklappt = 0;
    const jede = async (liste, tun) => { for (const x of liste) { try { await tun(x); geklappt++; } catch (e) { if (e.status === 401 || e.status === 503) throw e; probleme.push(e.message); } } };

    if (body.aktion === 'verschieben') {
      if (!clans.includes(clan)) throw fehler(400, 'Diesen Clan gibt es nicht.');
      if (!ids.length) throw fehler(400, 'Niemand ausgewählt.');
      if (s.clanFest) { await schick({ aktion: 'clan', ids, clan }); geklappt = ids.length; }
      else await jede(ids, async id => {
        const m = finde(id);
        if (!m) throw fehler(404, 'Dieser Spieler steht nicht mehr in der Liste.');
        // Der Bot überschreibt beim Speichern alle Felder, deshalb gehen die vorhandenen Werte wieder mit
        const voll = { name: m.name, clan, vertrauen: m.vertrauen, geld: m.geld, discord: m.discord, notiz: m.notiz, seit: m.seit };
        if (m.imSpiel !== false) return schick({ mitglied: { ...voll, id } });
        // Wer als ausgetreten gilt, wird neu eingetragen, sonst bliebe er auf der Website unsichtbar
        await schick({ aktion: 'loeschen', id });
        await schick({ mitglied: voll }).catch(() => schick({ mitglied: voll }));
      });
    } else if (body.aktion === 'automatik') {
      if (!s.clanFest) throw fehler(400, 'Das kann dein Bot noch nicht.');
      if (!ids.length) throw fehler(400, 'Niemand ausgewählt.');
      await schick({ aktion: 'clan', ids, fest: false }); geklappt = ids.length;
    } else if (body.aktion === 'neu') {
      if (!clans.includes(clan)) throw fehler(400, 'Diesen Clan gibt es nicht.');
      const namen = [...new Set(String(body.namen || '').split(/[\s,;]+/).filter(Boolean))].slice(0, 50);
      if (!namen.length) throw fehler(400, 'Bitte mindestens einen Minecraft-Namen eingeben.');
      await jede(namen, async name => {
        if (!NAME.test(name)) throw fehler(400, `„${name.slice(0, 30)}“ ist kein gültiger Minecraft-Name.`);
        await schick({ mitglied: { name, clan, vertrauen: 'unbekannt', fest: true } });
      });
    } else if (body.aktion === 'entfernen') {
      if (!ids.length) throw fehler(400, 'Niemand ausgewählt.');
      await jede(ids, id => schick({ aktion: 'loeschen', id }));
    } else throw fehler(400, 'Unbekannte Aktion.');

    nachAenderung(clansOeffentlich(s));
    return { ...ansicht(s), geklappt, probleme: probleme.slice(0, 10) };
  }

  /* ---------- HTTP ---------- */
  const cookieVon = req => (req.headers.cookie || '').match(/(?:^|;\s*)cm_admin=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1] || '';
  const cookie = (req, wert, sek) => `cm_admin=${wert}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${sek}${req.headers['x-forwarded-proto'] === 'https' || /"https"/.test(req.headers['cf-visitor'] || '') ? '; Secure' : ''}`;

  /** Gibt { status, daten, kopf } zurück. body ist schon geparst. */
  return async function http(req, pfad, body) {
    // Schutz vor fremden Seiten: eigener Kopf ist nur von der eigenen Seite aus möglich, dazu SameSite=Strict
    if (req.headers['x-cm-admin'] !== '1') return { status: 403, daten: { error: 'Nicht erlaubt.' } };
    const ip = besucherIp(req), roh = cookieVon(req), key = roh && hash(roh);
    try {
      if (pfad === 'login') {
        const f = (FEHL.get(ip) || []).filter(t => t > Date.now() - SPERRE_MS);
        if (f.length >= SPERRE_MAX) throw fehler(429, 'Zu viele Fehlversuche. Warte 15 Minuten.');
        const name = String(body.name || '').trim().slice(0, 40), passwort = String(body.passwort || '').slice(0, 200);
        if (!name || !passwort) throw fehler(400, 'Bitte Name und Passwort eingeben.');
        f.push(Date.now()); FEHL.set(ip, f); // zählt sofort, damit parallele Versuche nicht durchrutschen
        let r;
        try { r = await frag('/api/login', { name, passwort }, { ip }); }
        catch (e) { if (e.status !== 401) f.pop(); throw e; }
        if (!r.cookie) throw fehler(502, 'Der Bot hat keine Sitzung geliefert.');
        FEHL.delete(ip);
        const token = crypto.randomBytes(32).toString('base64url');
        SITZ.set(hash(token), { bot: r.cookie, bis: Date.now() + SITZUNG_MS });
        return { status: 200, daten: ansicht(r.daten), kopf: { 'Set-Cookie': cookie(req, token, SITZUNG_MS / 1000) } };
      }
      if (pfad === 'logout') { SITZ.delete(key); return { status: 200, daten: { ok: true }, kopf: { 'Set-Cookie': cookie(req, '', 0) } }; }

      const s = key && SITZ.get(key);
      if (!s || s.bis < Date.now()) return { status: 401, daten: { error: 'Bitte anmelden.' } };
      const opt = { cookie: s.bot, ip };
      if (pfad === 'stand') return { status: 200, daten: ansicht((await frag('/api/stand', {}, opt)).daten) };
      if (pfad === 'mitglied') return { status: 200, daten: await aendern(body, opt) };
      if (pfad === 'abgleich') return { status: 200, daten: ansicht((await frag('/api/clans', {}, opt)).daten) };
      return { status: 404, daten: { error: 'Gibt es nicht.' } };
    } catch (e) {
      if (!e.status) { console.error('[admin]', e); return { status: 500, daten: { error: 'Interner Fehler.' } }; }
      if (e.status === 401 && pfad !== 'login') { SITZ.delete(key); return { status: 401, daten: { error: 'Deine Sitzung ist abgelaufen. Bitte neu anmelden.' } }; }
      return { status: e.status, daten: { error: e.message } };
    }
  };
};
