'use strict';
/*
 * CoreMarket-Speicher: hält die Marktplatz-Daten dauerhaft auf dem Code-Server.
 *
 * Die Website auf Render (markt.js) lädt beim Start von hier und schreibt Änderungen gebündelt zurück.
 * Ohne Abhängigkeiten, Node ≥ 18. Läuft mit pm2, z. B.:
 *   cd /app/coremarket-speicher && pm2 start server.js --name coremarket-speicher
 *
 * Einstellungen in speicher.env (liegt neben dieser Datei, kommt NIE ins Git):
 *   SPEICHER_TOKEN=<lange Zufallszeichenkette>   Pflicht, mindestens 32 Zeichen
 *   SPEICHER_PORT=9310                            optional
 *   SPEICHER_HOST=127.0.0.1                       optional (der Tunnel verbindet sich lokal)
 *   SPEICHER_ORDNER=/app/coremarket-daten         optional, dort liegen markt.json und backups/
 *   SPEICHER_BACKUP_TAGE=14                       optional
 *
 * HTTP:
 *   GET  /health                   ohne Token, nur { ok: true }
 *   GET  /markt                    Daten als JSON, Header „X-Rev“ = aktuelle Version
 *   PUT  /markt                    neue Daten speichern, Header „If-Match: <rev>“ (sonst 409 bei Konflikt)
 *   Alles außer /health braucht „Authorization: Bearer <SPEICHER_TOKEN>“.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/* ---------- Einstellungen aus speicher.env (und Umgebung) ---------- */
const ENV = { ...process.env };
try {
  for (const z of fs.readFileSync(path.join(__dirname, 'speicher.env'), 'utf8').split(/\r?\n/)) {
    const m = z.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/); if (m && !m[1].startsWith('#')) ENV[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* keine Datei: nur Umgebung */ }

const TOKEN = String(ENV.SPEICHER_TOKEN || '');
const PORT = +(ENV.SPEICHER_PORT || 9310);
const HOST = ENV.SPEICHER_HOST || '127.0.0.1';
const ORDNER = ENV.SPEICHER_ORDNER || path.join(__dirname, 'daten');
const BACKUP_TAGE = Math.max(1, +(ENV.SPEICHER_BACKUP_TAGE || 14));
const DATEI = path.join(ORDNER, 'markt.json');
const META = path.join(ORDNER, 'markt.meta.json');
const BACKUPS = path.join(ORDNER, 'backups');
const MAX_GROESSE = 25 * 1024 * 1024;

const log = (...a) => console.log(new Date().toISOString(), ...a);
if (TOKEN.length < 32) { log('SPEICHER_TOKEN fehlt oder ist kürzer als 32 Zeichen. Bitte in speicher.env eintragen (z. B. mit: openssl rand -hex 32).'); process.exit(1); }

/* ---------- Daten ---------- */
fs.mkdirSync(BACKUPS, { recursive: true });
let roh = '{"angebote":[],"deals":[],"version":1}';
let meta = { rev: 0, at: 0 };
try { roh = fs.readFileSync(DATEI, 'utf8'); JSON.parse(roh); } catch (e) { if (fs.existsSync(DATEI)) { log('markt.json ist kaputt, Server startet nicht. Bitte aus backups/ wiederherstellen:', e.message); process.exit(1); } }
try { meta = { ...meta, ...JSON.parse(fs.readFileSync(META, 'utf8')) }; } catch { /* neu */ }

function atomar(datei, text) {
  const tmp = `${datei}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, datei);
}
const zaehlen = d => ({ angebote: Array.isArray(d.angebote) ? d.angebote.length : 0, deals: Array.isArray(d.deals) ? d.deals.length : 0 });

/* ---------- Tägliches Backup, die letzten BACKUP_TAGE aufheben ---------- */
function backup() {
  try {
    const tag = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }); // JJJJ-MM-TT
    const ziel = path.join(BACKUPS, `markt-${tag}.json`);
    if (!fs.existsSync(ziel) && fs.existsSync(DATEI)) { fs.copyFileSync(DATEI, ziel); log('Backup angelegt:', path.basename(ziel)); }
    const alle = fs.readdirSync(BACKUPS).filter(f => /^markt-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    for (const f of alle.slice(0, Math.max(0, alle.length - BACKUP_TAGE))) { fs.unlinkSync(path.join(BACKUPS, f)); log('Altes Backup gelöscht:', f); }
  } catch (e) { log('Backup fehlgeschlagen:', e.message); }
}
backup();
setInterval(backup, 30 * 60000).unref();

/* ---------- HTTP ---------- */
const tokenOk = req => {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/);
  if (!m) return false;
  const a = crypto.createHash('sha256').update(m[1]).digest(), b = crypto.createHash('sha256').update(TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
};
const fehlversuche = new Map(); // ip -> [zeiten]
function gesperrt(ip) { const l = (fehlversuche.get(ip) || []).filter(t => t > Date.now() - 10 * 60000); fehlversuche.set(ip, l); return l.length >= 20; }
const antwort = (res, status, obj, kopf = {}) => { const t = JSON.stringify(obj); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...kopf }); res.end(t); };

const server = http.createServer((req, res) => {
  const url = (req.url || '').split('?')[0];
  const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (url === '/health') return antwort(res, 200, { ok: true });
  if (url !== '/markt') return antwort(res, 404, { error: 'Gibt es nicht.' });
  if (gesperrt(ip)) return antwort(res, 429, { error: 'Zu viele falsche Versuche.' });
  if (!tokenOk(req)) { fehlversuche.get(ip).push(Date.now()); log('Falscher Token von', ip); return antwort(res, 401, { error: 'Token fehlt oder ist falsch.' }); }

  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-rev': String(meta.rev) });
    return res.end(roh);
  }
  if (req.method !== 'PUT') return antwort(res, 405, { error: 'Nur GET und PUT.' });

  const teile = []; let groesse = 0, zuGross = false;
  req.on('data', c => { groesse += c.length; if (groesse > MAX_GROESSE) { zuGross = true; req.destroy(); } else teile.push(c); });
  req.on('end', () => {
    if (zuGross) return;
    const text = Buffer.concat(teile).toString('utf8');
    let neu; try { neu = JSON.parse(text); } catch { return antwort(res, 400, { error: 'Kein gültiges JSON.' }); }
    if (!neu || typeof neu !== 'object' || !Array.isArray(neu.angebote) || !Array.isArray(neu.deals)) return antwort(res, 400, { error: 'Falsches Format: angebote und deals fehlen.' });
    const wunsch = req.headers['if-match'];
    if (wunsch !== undefined && String(wunsch) !== String(meta.rev)) return antwort(res, 409, { error: 'Konflikt: Die Daten wurden inzwischen geändert.', rev: meta.rev }, { 'x-rev': String(meta.rev) });
    // Schutz: Der Marktplatz löscht nie Deals. Weniger Deals heißt fast immer „leer gestartet“.
    const alt = zaehlen(JSON.parse(roh)), jetzt = zaehlen(neu);
    if (jetzt.deals < alt.deals && req.headers['x-erzwingen'] !== 'ja') {
      log(`Abgelehnt: ${jetzt.deals} Deals statt ${alt.deals}.`);
      return antwort(res, 409, { error: `Abgelehnt: Die neue Version hat ${jetzt.deals} statt ${alt.deals} Deals.`, rev: meta.rev }, { 'x-rev': String(meta.rev) });
    }
    try {
      atomar(DATEI, text);
      roh = text; meta = { rev: meta.rev + 1, at: Date.now(), ...jetzt };
      atomar(META, JSON.stringify(meta));
    } catch (e) { log('Schreiben fehlgeschlagen:', e.message); return antwort(res, 500, { error: 'Konnte nicht speichern.' }); }
    backup();
    return antwort(res, 200, { ok: true, rev: meta.rev }, { 'x-rev': String(meta.rev) });
  });
  req.on('error', () => {});
});
server.requestTimeout = 30000;
server.listen(PORT, HOST, () => log(`CoreMarket-Speicher auf http://${HOST}:${PORT}, Daten in ${DATEI} (Version ${meta.rev}, ${zaehlen(JSON.parse(roh)).angebote} Angebote, ${zaehlen(JSON.parse(roh)).deals} Deals)`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
