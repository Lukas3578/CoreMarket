'use strict';
/*
 * CoreMarket Webserver
 * - liefert die Seite aus /public aus (gzip, ETag, Caching)
 * - holt die Daten vom Bot und hält sie im Speicher (/api/daten)
 * - fällt auf die letzten guten Daten zurück, wenn der Bot kurz weg ist
 * - /health für Render und das Keep-Alive-Script
 * - admin-core.mar-ket.de: Clan-Zuordnung, geht an die Admin-API des Bots (admin.js)
 * - /bild/...: Spielerköpfe und Item-Bilder über den eigenen Server (bilder.js)
 * Keine Abhängigkeiten, nur Node >= 18.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const API = process.env.COREMARKET_API || 'https://hugo.vortexpvp.eu/api/public';
const DISCORD = process.env.DISCORD_INVITE || 'https://discord.gg/UT6dYchUB';
const CACHE_MS = Math.max(5, Number(process.env.CACHE_SEKUNDEN) || 30) * 1000;
const TIMEOUT_MS = 8000;
// Abo-Funktionen (Login, Endertruhe/Inventar) laufen über den Bot. Die Website reicht die Anfragen nur durch.
const BOT = (process.env.BOT_URL || new URL(API).origin).replace(/\/+$/, '');
// Item-Bilder (Vanilla-Texturen). Eigene Quelle per ITEM_BILDER, {art} = item oder block, {id} = z. B. diamond_sword
const BILDER_QUELLE = process.env.ITEM_BILDER || 'https://assets.mcasset.cloud/1.21.4/assets/minecraft/textures/{art}/{id}.png';
// Preise aus Auktionshaus und Orders (bot/preistracker.js). PREISE_DEMO: auto = Demo-Daten, bis der Bot echte liefert; an; aus
const PREISE_API = (process.env.PREISE_API || `${API.replace(/\/+$/, '')}/preise`).replace(/\/+$/, '');
const PREISE_DEMO = (process.env.PREISE_DEMO || 'auto').toLowerCase();
const BILDER_HOST = (() => { try { return new URL(BILDER_QUELLE.replace(/[{}]/g, '')).origin; } catch { return ''; } })();
// Fertig gerenderte Inventar-Icons (Blöcke als 3D-Würfel, Treppen als Treppe …) von rendermite, {id} = z. B. tuff_stairs.
// Fehlt ein Icon, nimmt die Seite die Textur von ITEM_BILDER.
const ICONS_QUELLE = process.env.ITEM_ICONS || 'https://assets.rendermite.dev/icons/26.3/items/minecraft/{id}.webp';
const ICONS_HOST = (() => { try { return new URL(ICONS_QUELLE.replace(/[{}]/g, '')).origin; } catch { return ''; } })();
// Spielerköpfe und Item-Bilder laufen über den eigenen Server (bilder.js), damit fremde Server keine Besucher-IPs sehen.
// BILDER_DIREKT=1 lädt sie wieder direkt von der Quelle. Der Text auf /datenschutz passt sich an.
const BILDER_DIREKT = /^(1|an|true)$/i.test(process.env.BILDER_DIREKT || '');
const BILDER = BILDER_DIREKT || !BILDER_QUELLE ? BILDER_QUELLE : '/bild/item/{art}/{id}.png';
const ITEM_ICON_URL = BILDER_DIREKT || !ICONS_QUELLE ? ICONS_QUELLE : '/bild/icon/{id}.webp';
// Öffentliche Adresse der Website (für Google, Vorschaubilder und die Sitemap)
const BASIS = (process.env.WEBSITE_URL || 'https://core.mar-ket.de').replace(/\/+$/, '');
// Eigene Adresse des Admin-Bereichs. Nur dort gibt es die Anmeldung, /admin auf der Website leitet dorthin weiter.
const ADMIN_URL = (process.env.ADMIN_URL || 'https://admin-core.mar-ket.de').replace(/\/+$/, '');
const ADMIN_HOST = new URL(ADMIN_URL).host;
// Admin-Bereich: Adresse der Bot-Admin-API. Läuft der Bot auf demselben Server, am besten http://127.0.0.1:9100
const BOT_ADMIN = process.env.BOT_ADMIN_URL || BOT;
const PUBLIC = path.join(__dirname, 'public');
const START = Date.now();

const TYPEN = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};
const KOMPRIMIERBAR = /^(text\/|application\/(json|xml|manifest)|image\/svg)/;

const SICHERHEIT = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    `img-src 'self' data:${BILDER_DIREKT ? [...new Set([' https://mc-heads.net', BILDER_HOST && ' ' + BILDER_HOST, ICONS_HOST && ' ' + ICONS_HOST])].join('') : ''}`,
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "font-src 'self'",
    "script-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/* ---------- Dateien einmal beim Start laden ---------- */
const dateien = new Map();
function ladeDateien() {
  const lauf = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const voll = path.join(dir, e.name);
      if (e.isDirectory()) { lauf(voll); continue; }
      const url = '/' + path.relative(PUBLIC, voll).split(path.sep).join('/');
      const inhalt = fs.readFileSync(voll);
      const typ = TYPEN[path.extname(e.name).toLowerCase()] || 'application/octet-stream';
      const etag = '"' + crypto.createHash('sha1').update(inhalt).digest('base64url').slice(0, 16) + '"';
      dateien.set(url, { inhalt, typ, etag, gzip: KOMPRIMIERBAR.test(typ) && inhalt.length > 512 ? zlib.gzipSync(inhalt, { level: 9 }) : null });
    }
  };
  lauf(PUBLIC);
}
const escAttr = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
ladeDateien();

/* ---------- Seiten ---------- */
// Reihenfolge = Reihenfolge im Menü. "menue: false" -> nicht im Hauptmenü.
const SEITEN = [
  { pfad: '/', datei: 'start', name: 'Startseite', icon: 'start', gruppe: 'Handel', js: 'start.js', titel: 'CoreMarket – Spawner kaufen und verkaufen auf HugoSMP',
    beschreibung: 'CoreMarket ist der Spawner-Trading-Clan auf HugoSMP: faire Preise für Blaze, Iron Golem, Creeper und mehr – sicher über Discord-Tickets mit verifizierten Händlern.' },
  { pfad: '/live', datei: 'live', name: 'Live-Feed', icon: 'live', gruppe: 'Handel', titel: 'Live-Feed – CoreMarket',
    beschreibung: 'Was gerade bei CoreMarket passiert: neue Bewertungen, geänderte Preise und frisch gescannte Items aus dem Auktionshaus.' },
  { pfad: '/preise', datei: 'preise', name: 'Spawner', icon: 'spawner', gruppe: 'Handel', titel: 'Spawner-Preise & Rechner – CoreMarket',
    beschreibung: 'Aktuelle An- und Verkaufspreise für Spawner auf HugoSMP, mit Mengenrabatten und Preisrechner.' },
  { pfad: '/ablauf', datei: 'ablauf', name: "So läuft's", icon: 'ablauf', gruppe: 'Hilfe', titel: 'So läuft ein Handel – CoreMarket',
    beschreibung: 'In vier Schritten zum Spawner: Discord beitreten, Minecraft verbinden, Ticket öffnen, Übergabe im Spiel.' },
  { pfad: '/clan', datei: 'clan', name: 'Clan', icon: 'clan', gruppe: 'Community', titel: 'Unser Clan – CoreMarket',
    beschreibung: 'Alle Mitglieder von CoreMarket (CM0) und CoreMarket1 (CM1). Prüf hier, ob ein Händler zu uns gehört.' },
  { pfad: '/spieler', datei: 'spielersuche', name: 'Spieler', icon: 'spieler', gruppe: 'Community', titel: 'Spieler nachschlagen – CoreMarket',
    beschreibung: 'Jeden Spieler auf HugoSMP nachschlagen: was er gerade im Auktionshaus verkauft, Orders, Skin und mehr.' },
  { pfad: '/bewertungen', datei: 'bewertungen', name: 'Bewertungen', icon: 'stern', gruppe: 'Community', titel: 'Bewertungen – CoreMarket',
    beschreibung: 'Was Kunden über ihren Handel mit CoreMarket sagen, und welche Händler die meisten Vouches haben.' },
  { pfad: '/auction-orders', datei: 'auction-orders', name: 'Auction-Orders', icon: 'markt', gruppe: 'Handel', js: 'preise.js', titel: 'Auction-Orders: Item-Preise und Preistrend – CoreMarket',
    beschreibung: 'Was ist ein Item auf HugoSMP gerade wert? Billigster Preis im Auktionshaus, beste Order und der Preistrend der letzten Tage – rund um die Uhr neu gescannt.' },
  { pfad: '/fragen', datei: 'fragen', name: 'Fragen', icon: 'fragen', gruppe: 'Hilfe', titel: 'Häufige Fragen – CoreMarket',
    beschreibung: 'Antworten auf die häufigsten Fragen zum Spawner-Handel mit CoreMarket auf HugoSMP.' },
  { pfad: '/merkliste', datei: 'merkliste', name: 'Merkliste', icon: 'merken', gruppe: 'Unten', titel: 'Deine Merkliste – CoreMarket',
    beschreibung: 'Deine gemerkten Spawner und Spieler mit aktuellen Preisen.' },
  { pfad: '/abo', datei: 'abo', name: 'Abo', icon: 'abo', gruppe: 'Unten', skript: true, titel: 'Abo: Endertruhe und Inventar ansehen – CoreMarket',
    beschreibung: 'Mit dem CoreMarket-Abo siehst du Endertruhen und Inventare anderer Spieler auf HugoSMP.' },
  { pfad: '/datenschutz', datei: 'datenschutz', menue: false, titel: 'Datenschutzerklärung – CoreMarket',
    beschreibung: 'Welche Daten core.mar-ket.de verarbeitet, warum, wie lange und welche Rechte du hast.' },
  { pfad: '/admin', datei: 'admin', menue: false, intern: true, js: 'admin.js', titel: 'Admin – CoreMarket', beschreibung: 'Clan-Verwaltung für das CoreMarket-Team.' },
  { pfad: '/anmelden', datei: 'anmelden', menue: false, intern: true, titel: 'Anmelden – CoreMarket', beschreibung: 'Mit HugoAuth bei CoreMarket anmelden.' },
  // Ein Profil pro Clan-Mitglied: /spieler/<name>
  { pfad: '/spieler/{{SLUG}}', datei: 'spieler', menue: false, aktiv: '/spieler', dynamisch: true, titel: '{{SPIELER}} auf HugoSMP – CoreMarket',
    beschreibung: '{{SPIELER}} auf HugoSMP: was er gerade im Auktionshaus verkauft, Orders, Skin und Bewertungen.' },
  // Eine Seite pro Spawner: /spawner/<name>. {{SPAWNER}} und {{SLUG}} setzt der Server beim Aufruf ein.
  { pfad: '/spawner/{{SLUG}}', datei: 'spawner', menue: false, aktiv: '/preise', dynamisch: true, titel: '{{SPAWNER}} Spawner – Preis bei CoreMarket',
    beschreibung: '{{SPAWNER}} Spawner auf HugoSMP kaufen oder verkaufen: aktueller Preis, Mengenpreis und Rechner – sicher über ein Ticket bei CoreMarket.' },
];

// Wiki: jede .md-Datei in wiki/ wird eine eigene Seite unter /wiki/<dateiname>
const wiki = require('./wiki');
const WIKI = wiki.laden(path.join(__dirname, 'wiki'));
if (WIKI.length) {
  SEITEN.push({ pfad: '/wiki', datei: 'wiki', name: 'Wiki', icon: 'wiki', gruppe: 'Hilfe', inhalt: wiki.uebersicht(WIKI), titel: 'Wiki – CoreMarket',
    beschreibung: 'Anleitungen und Erklärungen rund um den Spawner-Handel mit CoreMarket: Verifizierung, Tickets, Preisliste, Sicherheit und mehr.' });
  for (const a of WIKI) {
    SEITEN.push({ pfad: `/wiki/${a.slug}`, datei: 'wiki', menue: false, aktiv: '/wiki', inhalt: wiki.artikelSeite(WIKI, a),
      titel: `${a.titel} – CoreMarket Wiki`, beschreibung: a.beschreibung || `${a.titel} – CoreMarket Wiki` });
  }
}

const SEITEN_DIR = path.join(__dirname, 'seiten');

/* ---------- Betreiber (für Datenschutz und Impressum) ----------
 * Steht in daten/betreiber.json (Vorlage: betreiber.example.json). Der Ordner daten/ kommt nie ins Repository,
 * weil es öffentlich ist. Sind Name und Anschrift eingetragen, gibt es zusätzlich /impressum. */
const BETREIBER = (() => {
  const datei = process.env.BETREIBER_DATEI || path.join(__dirname, 'daten', 'betreiber.json');
  try {
    const b = JSON.parse(fs.readFileSync(datei, 'utf8')), t = v => typeof v === 'string' ? v.trim() : '';
    return { name: t(b.name), anschrift: (Array.isArray(b.anschrift) ? b.anschrift : [b.anschrift]).map(t).filter(Boolean), email: t(b.email), whatsapp: t(b.whatsapp), discord: /^https:\/\/discord\.(gg|com)\//.test(t(b.discord)) ? t(b.discord) : '', hoster: t(b.hoster) };
  } catch (e) {
    console.warn(e.code === 'ENOENT' ? '[betreiber] daten/betreiber.json fehlt. Auf /datenschutz steht deshalb kein Name (Vorlage: betreiber.example.json).' : `[betreiber] daten/betreiber.json ist fehlerhaft: ${e.message}`);
    return { name: '', anschrift: [], email: '', whatsapp: '', discord: '', hoster: '' };
  }
})();
const IMPRESSUM = Boolean(BETREIBER.name && BETREIBER.anschrift.length);
if (IMPRESSUM) SEITEN.push({ pfad: '/impressum', datei: 'impressum', menue: false, titel: 'Impressum – CoreMarket', beschreibung: 'Wer die Website core.mar-ket.de betreibt.' });
const kontaktHtml = () => {
  const dc = BETREIBER.discord || DISCORD;
  return `<p>${BETREIBER.email ? `E-Mail: <a href="mailto:${escAttr(BETREIBER.email)}">${escAttr(BETREIBER.email)}</a><br>` : ''}${BETREIBER.whatsapp ? `WhatsApp: ${escAttr(BETREIBER.whatsapp)}<br>` : ''}Discord: <a href="${escAttr(dc)}" target="_blank" rel="noopener">${escAttr(dc.replace(/^https?:\/\//, ''))}</a></p>`;
};
const adresseHtml = () => `<address>${[BETREIBER.name || 'CoreMarket-Team', ...BETREIBER.anschrift].map(escAttr).join('<br>')}</address>`;
const betreiberHtml = () => `${adresseHtml()}\n${kontaktHtml()}`;
const verantwortlichHtml = () => `<p>${escAttr([BETREIBER.name, ...BETREIBER.anschrift.filter(z => !/^deutschland$/i.test(z))].join(', '))}</p>`;
const bilderText = () => BILDER_DIREKT
  ? `<p>Spielerköpfe lädt dein Browser direkt von mc-heads.net, Item-Bilder von ${escAttr([BILDER_HOST, ICONS_HOST].filter(Boolean).map(h => h.replace('https://', '')).join(' und '))}. Diese Anbieter sehen dabei deine IP-Adresse. Rechtsgrundlage ist unser berechtigtes Interesse an einer verständlichen Darstellung (Art. 6 Abs. 1 lit. f DSGVO).</p>`
  : `<p>Spielerköpfe kommen ursprünglich von mc-heads.net, Item-Bilder von ${escAttr([BILDER_HOST, ICONS_HOST].filter(Boolean).map(h => h.replace('https://', '')).join(' und '))}. Unser Server holt die Bilder dort ab und liefert sie selbst aus. Diese Anbieter sehen den angefragten Minecraft-Namen oder das Item und die Adresse unseres Servers, aber nicht deine IP-Adresse.</p>`;

// Icons für die Seitenleiste (Linien-Icons, 24er Raster)
const ICONS = {
  start: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  spawner: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
  rechner: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 18h.01M12 18h4"/>',
  markt: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  clan: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  stern: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z"/>',
  ablauf: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="m3.5 6 1.5 1.5L7.5 5M3.5 12l1.5 1.5 2.5-2.5M3.5 18l1.5 1.5 2.5-2.5"/>',
  wiki: '<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H20v15H5.5A1.5 1.5 0 0 0 4 19.5z"/><path d="M4 19.5A1.5 1.5 0 0 0 5.5 21H20v-3"/>',
  fragen: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>',
  abo: '<path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 11H5z"/>',
  konto: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  discord: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  live: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  spieler: '<circle cx="11" cy="8" r="4"/><path d="M4 21a7 7 0 0 1 11-5.7"/><circle cx="18" cy="17" r="3"/><path d="m22 21-1.8-1.8"/>',
  merken: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z"/>',
};
const icon = name => `<svg class="ico" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

// Hauptnavigation: eine Reihe Links unter dem Kopf, Merkliste und Abo oben rechts, im Fuß alles nach Themen
const NAV = [
  ['/preise', 'Spawner'], ['/preise#rechner', 'Rechner'], ['/auction-orders', 'Auction-Orders'], ['/live', 'Live'],
  ['/spieler', 'Spieler'], ['/clan', 'Clan'], ['/bewertungen', 'Bewertungen'], ['/ablauf', "So läuft's"], ['/wiki', 'Wiki'], ['/fragen', 'Fragen'],
];
const FUSS = [
  ['Handeln', [['/preise', 'Spawner-Preise'], ['/preise#rechner', 'Rechner'], ['/auction-orders', 'Auction-Orders'], ['/live', 'Live-Feed']]],
  ['Community', [['/clan', 'Clan'], ['/spieler', 'Spieler nachschlagen'], ['/bewertungen', 'Bewertungen'], ['/abo', 'Abo']]],
  ['Hilfe', [['/ablauf', "So läuft's"], ['/wiki', 'Wiki'], ['/fragen', 'Häufige Fragen'], ['/wiki/scammer-erkennen', 'Scammer erkennen']]],
];
function seitenleiste(s) {
  const aktiv = s.aktiv || s.pfad;
  return NAV.map(([pfad, name]) => `<a href="${pfad}"${pfad === aktiv ? ` class="aktiv"${pfad === s.pfad ? ' aria-current="page"' : ''}` : ''}>${escAttr(name)}</a>`).join('');
}
function kopfLinks(s) {
  const aktiv = s.aktiv || s.pfad;
  const a = (pfad, name, ico, extra = '') => `<a class="kopf-knopf${pfad === aktiv ? ' aktiv' : ''}" href="${pfad}" aria-label="${escAttr(name)}" title="${escAttr(name)}"${pfad === s.pfad ? ' aria-current="page"' : ''}>${icon(ico)}${extra}</a>`;
  return a('/anmelden', 'Mit HugoAuth anmelden', 'konto') + a('/merkliste', 'Merkliste', 'merken', '<b class="merk-zahl" hidden></b>') + a('/abo', 'Abo: Endertruhe und Inventar ansehen', 'abo');
}
function fussNav() {
  return `<nav class="fuss-nav" aria-label="Alle Seiten">${FUSS.map(([t, l]) => `<div><p class="fuss-titel">${t}</p>${l.map(([p, n]) => `<a href="${p}">${escAttr(n)}</a>`).join('')}</div>`).join('')}<div><p class="fuss-titel">Discord</p><a class="discord-link" href="${escAttr(DISCORD)}" target="_blank" rel="noopener">Server beitreten</a><a href="/wiki/ticket-oeffnen">Ticket öffnen</a></div></nav>`;
}
function baueSeiten() {
  const v = name => (dateien.get(name)?.etag || '').replace(/"/g, '').slice(0, 8);
  const layout = fs.readFileSync(path.join(SEITEN_DIR, '_layout.html'), 'utf8')
    .replace('/style.css"', `/style.css?v=${v('/style.css')}"`)
    .replace('/app.js"', `/app.js?v=${v('/app.js')}"`);
  const fertig = new Map();
  for (const s of SEITEN) {
    const nav = seitenleiste(s);
    const inhalt = s.inhalt ?? fs.readFileSync(path.join(SEITEN_DIR, s.datei + '.html'), 'utf8');
    const seitenInhalt = inhalt.replace('{{BETREIBER}}', betreiberHtml).replace('{{ADRESSE}}', adresseHtml).replace('{{KONTAKT}}', kontaktHtml).replace('{{VERANTWORTLICH}}', verantwortlichHtml).replace('{{BILDER_TEXT}}', bilderText).replace('{{HOSTER}}', () => BETREIBER.hoster ? ` bei ${escAttr(BETREIBER.hoster)}` : '');
    const html = layout
      .replace('{{INHALT}}', () => seitenInhalt)
      .replace('{{ROBOTS}}', s.intern ? '<meta name="robots" content="noindex, nofollow">' : '')
      .replace('{{RECHTLICHES}}', `<a href="/datenschutz">Datenschutz</a>${IMPRESSUM ? '<a href="/impressum">Impressum</a>' : ''}<a href="${escAttr(ADMIN_URL)}" rel="nofollow">Team-Login</a>`)
      .replaceAll('{{BASIS}}', escAttr(BASIS))
      .replace('{{NAV}}', nav)
      .replace('{{KOPF_LINKS}}', kopfLinks(s))
      .replace('{{FUSS_NAV}}', fussNav())
      .replaceAll('{{TITEL}}', escAttr(s.titel))
      .replaceAll('{{BESCHREIBUNG}}', escAttr(s.beschreibung))
      .replaceAll('{{PFAD}}', s.pfad)
      .replaceAll('{{SEITE}}', s.datei)
      .replaceAll('{{DISCORD}}', escAttr(DISCORD))
      .replaceAll('{{BILDER}}', escAttr(BILDER))
      .replaceAll('{{ICONS}}', escAttr(ITEM_ICON_URL))
      .replace('</body>', () => (s.skript ? `<script src="/konto.js?v=${v('/konto.js')}" defer></script>\n` : '') + (s.js ? `<script src="/${s.js}?v=${v('/' + s.js)}" defer></script>\n` : '') + '</body>');
    fertig.set(s.pfad, html);
  }
  return fertig;
}
const SEITEN_HTML = baueSeiten();

/* ---------- Bot-Daten mit Cache ---------- */
const cache = { daten: null, zeit: 0, fehler: null, laeuft: null };
// Nach einer Änderung im Admin-Bereich liefert der Bot bis zu 60 s lang noch die alte Liste aus seinem Cache.
// So lange gilt hier die neue, sonst würde die Clan-Seite kurz zurückspringen.
let clanNeu = null;
const mitClanNeu = d => {
  if (!clanNeu) return d;
  if (Date.now() - clanNeu.at > 90000 || Number(d.stand) > clanNeu.at) { clanNeu = null; return d; }
  return { ...d, clans: clanNeu.clans };
};

async function holeDaten() {
  if (cache.laeuft) return cache.laeuft;
  cache.laeuft = (async () => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(API, { signal: ctrl.signal, headers: { accept: 'application/json', 'user-agent': 'CoreMarket-Website' } });
      if (!r.ok) throw new Error(`Bot antwortet mit HTTP ${r.status}`);
      const d = await r.json();
      if (!d || typeof d !== 'object') throw new Error('Bot liefert keine gültigen Daten');
      cache.daten = mitClanNeu(d); cache.zeit = Date.now(); cache.fehler = null;
    } catch (e) {
      cache.fehler = e.name === 'AbortError' ? 'Bot antwortet nicht (Timeout)' : e.message;
      console.warn(`[daten] ${cache.fehler}`);
    } finally {
      clearTimeout(t);
      cache.laeuft = null;
    }
  })();
  return cache.laeuft;
}

async function daten() {
  if (!cache.daten || Date.now() - cache.zeit > CACHE_MS) {
    if (cache.daten) holeDaten(); // alte Daten sofort liefern, im Hintergrund erneuern
    else await holeDaten();
  }
  return cache.daten ? { ...cache.daten, _alt: Date.now() - cache.zeit > CACHE_MS * 4 } : null;
}

/* ---------- Besucher-IP: Kopfzeilen nur glauben, wenn die Anfrage vom Tunnel auf diesem Server kommt ---------- */
function besucherIp(req) {
  const von = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (von === '127.0.0.1' || von === '::1' || process.env.RENDER) return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || von).split(',')[0].trim().slice(0, 45);
  return von;
}
const lesen = (req, max) => new Promise(ok => { let b = ''; req.on('data', c => { b += c; if (b.length > max) { ok(null); req.destroy(); } }); req.on('end', () => ok(b)); req.on('error', () => ok(null)); });

/* ---------- Admin-Bereich (admin.js) ---------- */
const ADMIN = require('./admin')({ bot: BOT_ADMIN, besucherIp, nachAenderung: clans => {
  if (!clans) return;
  clanNeu = { at: Date.now(), clans };
  if (cache.daten) cache.daten = { ...cache.daten, clans };
} });
async function adminHttp(req, res, url) {
  if (req.method !== 'POST') return json(req, res, 405, { error: 'Methode nicht erlaubt.' }, { Allow: 'POST' });
  const roh = await lesen(req, 10000);
  if (roh === null) return json(req, res, 413, { error: 'Anfrage zu groß.' });
  let body = {}; try { body = JSON.parse(roh || '{}') || {}; } catch { return json(req, res, 400, { error: 'Ungültige Anfrage.' }); }
  const r = await ADMIN(req, url.slice('/api/admin/'.length), body);
  return json(req, res, r.status, r.daten, r.kopf);
}

/* ---------- Bilder über den eigenen Server (bilder.js) ---------- */
const BILD = require('./bilder')({ item: BILDER_QUELLE, icon: ICONS_QUELLE, direkt: BILDER_DIREKT });
async function bildHttp(req, res, url) {
  const b = await BILD(url);
  if (!b) return nichtGefunden(req, res);
  if (b.umleiten) { res.writeHead(302, { ...SICHERHEIT, Location: b.umleiten, 'Cache-Control': 'public, max-age=86400' }); return res.end(); }
  senden(req, res, b.status, b.inhalt, { 'Content-Type': b.typ, 'Cache-Control': `public, max-age=${b.cache}` });
}

/* ---------- Mit HugoAuth anmelden (hugoauth.js) ---------- */
const HUGO = require('./hugoauth')({ datei: process.env.HUGOAUTH_DATEI || path.join(__dirname, 'daten', 'hugoauth.json') });
async function hugo(req, res, url, lokal) {
  const q = new URL(req.url, 'http://x').searchParams;
  const zu = (ziel, cookies) => { res.writeHead(302, { ...SICHERHEIT, Location: ziel, 'Cache-Control': 'no-store', ...(cookies ? { 'Set-Cookie': cookies } : {}) }); res.end(); };
  const zeigen = (status, inhalt) => {
    let vorlage = SEITEN_HTML.get('/anmelden').replace('<!--HUGOAUTH-->', () => inhalt);
    if (winterzeit()) vorlage = winterlich(vorlage);
    senden(req, res, status, Buffer.from(vorlage), { 'Content-Type': TYPEN['.html'], 'Cache-Control': 'no-store' });
  };
  const knopf = '<p><a class="knopf" href="/auth/hugo/login">Mit HugoAuth anmelden</a></p>';
  const redirect = process.env.HUGOAUTH_REDIRECT_URI || `${lokal ? `http://${req.headers.host}` : BASIS}/auth/hugo/callback`;
  try {
    if (url === '/anmelden') {
      const s = HUGO.sitzung(req);
      if (s) return zeigen(200, `<p>Du bist angemeldet als <b>${escAttr(s.name)}</b>.</p><p><a class="knopf" href="/auth/hugo/logout?t=${s.csrf}">Abmelden</a></p>`);
      return zeigen(200, HUGO.bereit ? `<p>Melde dich mit deinem HugoSMP-Konto an.</p>${knopf}` : '<p>Die Anmeldung ist noch nicht eingerichtet.</p>');
    }
    if (url === '/auth/hugo/logout') { const c = HUGO.abmelden(req, q.get('t')); return zu('/anmelden', c && [c]); }
    if (!HUGO.bereit) return zu('/anmelden');
    if (url === '/auth/hugo/login') { const r = await HUGO.start(redirect); return zu(r.ziel, [r.cookie]); }
    if (url === '/auth/hugo/callback') return zu('/anmelden', await HUGO.fertig(req, q));
    return nichtGefunden(req, res);
  } catch (e) {
    console.warn(`[hugoauth] ${e.message}`);
    return zeigen(502, `<p>Die Anmeldung hat nicht geklappt. Versuch es nochmal.</p>${knopf}`);
  }
}

/* ---------- Abo: Anfragen an den Bot durchreichen ---------- */
async function konto(req, res, url) {
  const rest = url.slice('/api/konto/'.length);
  if (!/^(info|login|login\/status|ich|logout|abo|abo\/abbrechen|ansehen)$/.test(rest)) return json(req, res, 404, { error: 'Gibt es nicht.' });
  let body;
  if (req.method === 'POST') {
    body = await lesen(req, 4000);
    if (body === null) return json(req, res, 413, { error: 'Anfrage zu groß.' });
  }
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), rest === 'ansehen' ? 45000 : 12000);
  try {
    const q = new URL(req.url, 'http://x').search;
    const ip = besucherIp(req);
    const r = await fetch(`${BOT}/api/kunde/${rest}${q}`, { method: req.method === 'POST' ? 'POST' : 'GET', signal: ctrl.signal, body: body || undefined,
      headers: { 'content-type': 'application/json', 'user-agent': 'CoreMarket-Website', 'x-kunde-ip': ip, ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}) } });
    const text = await r.text(); let d; try { d = JSON.parse(text); } catch { d = { error: 'Der Bot hat komisch geantwortet.' }; }
    return json(req, res, r.status, d);
  } catch (e) {
    return json(req, res, 503, { error: e.name === 'AbortError' ? 'Der Bot hat zu lange gebraucht. Versuch es gleich nochmal.' : 'Der Bot ist gerade nicht erreichbar.' });
  } finally { clearTimeout(t); }
}

/* ---------- Preise (Auktionshaus + Orders) vom Bot, mit Cache und Demo-Fallback ---------- */
const preisDemo = require('./preise-demo');
const preisCache = new Map(); // schluessel -> { d, zeit, laeuft }
let preiseEcht = false; // sobald der Bot einmal echte Preise geliefert hat, nie wieder Demo
async function preisHolen(schluessel, url, maxAlterMs) {
  let c = preisCache.get(schluessel);
  if (!c) { c = { d: null, zeit: 0, laeuft: null, status: 0 }; preisCache.set(schluessel, c); if (preisCache.size > 400) preisCache.delete(preisCache.keys().next().value); }
  if (Date.now() - c.zeit < maxAlterMs) return c;
  if (!c.laeuft) c.laeuft = (async () => {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json', 'user-agent': 'CoreMarket-Website' } });
      c.status = r.status;
      if (r.status === 404) { c.d = null; c.zeit = Date.now(); try { c.fehler = String((await r.json()).error || '').slice(0, 200); } catch { c.fehler = ''; } return; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      if (!d || typeof d !== 'object' || (schluessel === '_alle' ? !Array.isArray(d.items) : !d.id)) throw new Error('keine gültigen Preis-Daten');
      c.d = d; c.zeit = Date.now(); preiseEcht = true;
    } catch (e) { c.status = 0; console.warn(`[preise] ${schluessel}: ${e.name === 'AbortError' ? 'Timeout' : e.message}`); }
    finally { clearTimeout(t); c.laeuft = null; }
  })();
  if (!c.d) await c.laeuft; // ohne alte Daten warten, sonst alte sofort liefern
  return c;
}
/* ---------- Spieler-Index: wer verkauft was im AH (siehe spieler.js) ---------- */
const SPIELER = require('./spieler')({
  holeUebersicht: async () => (await preisHolen('_alle', PREISE_API, 45000))?.d,
  holeItem: async id => (await preisHolen(id, `${PREISE_API}/${encodeURIComponent(id)}`, 10 * 60000))?.d,
  istDemo: () => PREISE_DEMO === 'an' || PREISE_DEMO === 'true' || PREISE_DEMO === '1',
});

// Offizielle HugoSMP-API (hugomarkt.js). Mit hsmp_live_ ersetzt sie die Preise vom Bot.
// Testschlüssel liefern nur Beispieldaten und werden deshalb nur mit "testPreise": true benutzt.
const HUGOMARKT = (() => {
  let d = {}; try { d = JSON.parse(fs.readFileSync(process.env.HUGOAUTH_DATEI || path.join(__dirname, 'daten', 'hugoauth.json'), 'utf8')); } catch { /* keine Datei */ }
  const k = String(process.env.HUGOSMP_API_KEY || d.apiKey || '').trim();
  return k.startsWith('hsmp_live_') || (k && d.testPreise === true) ? require('./hugomarkt')({ schluessel: k, basis: process.env.HUGOSMP_API_URL }) : null;
})();

async function preise(req, res, url) {
  const id = url === '/api/preise' ? '' : url.slice('/api/preise/'.length).toLowerCase().replace(/^minecraft:/, '');
  if (id && !/^[a-z0-9_]{1,64}$/.test(id)) return json(req, res, 404, { error: 'Dieses Item gibt es nicht.' });
  if (HUGOMARKT) {
    try {
      const d = id ? await HUGOMARKT.item(id) : await HUGOMARKT.uebersicht();
      return d ? json(req, res, 200, d, { 'Cache-Control': 'public, max-age=30' }) : json(req, res, 404, { error: 'Zu diesem Item gibt es noch keine Preise.' });
    } catch { return json(req, res, 503, { error: 'Die Preise sind gerade nicht erreichbar. Versuch es gleich nochmal.' }, { 'Retry-After': '60' }); }
  }
  const demo = PREISE_DEMO === 'an' || PREISE_DEMO === 'true' || PREISE_DEMO === '1';
  let c = null;
  if (!demo) c = await preisHolen(id || '_alle', id ? `${PREISE_API}/${encodeURIComponent(id)}` : PREISE_API, id ? 60000 : 45000);
  if (c?.d) return json(req, res, 200, c.d, { 'Cache-Control': 'public, max-age=30' });
  // Bot kennt das Item (noch) nicht
  if (id && preiseEcht && c?.status === 404) return json(req, res, 404, { error: c.fehler || 'Zu diesem Item gibt es noch keine Preise.' });
  const demoErlaubt = demo || (PREISE_DEMO === 'auto' && !preiseEcht);
  if (demoErlaubt) {
    const d = id ? preisDemo.item(id) : preisDemo.uebersicht();
    return d ? json(req, res, 200, d, { 'Cache-Control': 'public, max-age=30' }) : json(req, res, 404, { error: 'Zu diesem Item gibt es noch keine Preise.', demo: true });
  }
  return json(req, res, 503, { error: 'Die Preise sind gerade nicht erreichbar. Versuch es gleich nochmal.' }, { 'Retry-After': '30' });
}

/* ---------- Antworten ---------- */
function senden(req, res, status, body, kopf = {}) {
  const gz = kopf._gzip;
  delete kopf._gzip;
  const h = { ...SICHERHEIT, ...kopf };
  let inhalt = body;
  if (gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { inhalt = gz; h['Content-Encoding'] = 'gzip'; }
  if (h['Content-Type'] && KOMPRIMIERBAR.test(h['Content-Type'])) h['Vary'] = 'Accept-Encoding';
  h['Content-Length'] = Buffer.byteLength(inhalt);
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : inhalt);
}

function json(req, res, status, obj, extra = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  senden(req, res, status, body, { 'Content-Type': TYPEN['.json'], 'Cache-Control': 'no-store', _gzip: body.length > 512 ? zlib.gzipSync(body) : null, ...extra });
}

// Weihnachtszeit vom 1. Dezember bis 6. Januar (deutsche Zeit): Weihnachtslogo und winterliches Design
function winterzeit(jetzt = new Date()) {
  const [m, t] = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', month: 'numeric', day: 'numeric' }).format(jetzt).split('/').map(Number);
  return m === 12 || (m === 1 && t <= 6);
}
const winterlich = html => html.replace('<html lang="de">', '<html lang="de" class="winter">').replaceAll('/logo.png', '/logo-winter.png');

async function seite(req, res, vorlage) {
  const d = await daten();
  if (winterzeit()) vorlage = winterlich(vorlage);
  // Daten direkt in die Seite legen: kein zweiter Request, Inhalte sofort da
  const roh = JSON.stringify({ daten: d, discord: DISCORD }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const html = Buffer.from(vorlage.replace('<!--START-DATEN-->', () => `<script id="start-daten" type="application/json">${roh}</script>`));
  senden(req, res, 200, html, { 'Content-Type': TYPEN['.html'], 'Cache-Control': 'no-cache', _gzip: zlib.gzipSync(html) });
}

function datei(req, res, url) {
  const f = dateien.get(url);
  if (!f) return false;
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, { ...SICHERHEIT, ETag: f.etag }); res.end(); return true; }
  const lange = /\?v=/.test(req.url) || /\.(png|ico|svg|woff2)$/.test(url);
  senden(req, res, 200, f.inhalt, { 'Content-Type': f.typ, ETag: f.etag, 'Cache-Control': lange ? 'public, max-age=31536000, immutable' : 'public, max-age=300', _gzip: f.gzip });
  return true;
}

function weiter(req, res, ziel) { // vorübergehend, wird nicht gemerkt
  res.writeHead(302, { ...SICHERHEIT, Location: ziel, 'Cache-Control': 'no-store' });
  res.end();
}
function umleiten(req, res, ziel) {
  res.writeHead(301, { ...SICHERHEIT, Location: ziel, 'Cache-Control': 'public, max-age=3600' });
  res.end();
}

const spawnerSlug = n => String(n).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function sitemap(req, res) {
  const pfade = SEITEN.filter(s => !s.dynamisch && !s.intern).map(s => s.pfad)
    .concat((cache.daten?.preise?.spawner || []).map(x => `/spawner/${spawnerSlug(x.name)}`))
    .concat((cache.daten?.clans || []).flatMap(c => c.mitglieder.map(m => `/spieler/${m.name}`)));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pfade.map(p => `  <url><loc>${BASIS}${p}</loc></url>`).join('\n')}\n</urlset>\n`;
  senden(req, res, 200, xml, { 'Content-Type': TYPEN['.xml'], 'Cache-Control': 'public, max-age=3600' });
}

function nichtGefunden(req, res) {
  const f = dateien.get('/404.html');
  if (winterzeit()) { const html = Buffer.from(winterlich(f.inhalt.toString())); return senden(req, res, 404, html, { 'Content-Type': TYPEN['.html'], 'Cache-Control': 'no-cache', _gzip: zlib.gzipSync(html) }); }
  senden(req, res, 404, f.inhalt, { 'Content-Type': TYPEN['.html'], 'Cache-Control': 'no-cache', _gzip: f.gzip });
}

const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  res.on('finish', () => { if (req.url !== '/health') console.log(`${req.method} ${req.url.split('?')[0]} ${res.statusCode} ${Date.now() - t0}ms`); });
  try {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url.startsWith('/api/konto/') && (req.method === 'GET' || req.method === 'POST')) return await konto(req, res, url);
    const host = String(req.headers.host || '').toLowerCase(), adminHost = host === ADMIN_HOST;
    const testRechner = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host); // lokal starten: alles unter einer Adresse
    if (url.startsWith('/api/admin/')) return adminHost || testRechner ? await adminHttp(req, res, url) : json(req, res, 404, { error: 'Gibt es nicht.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return senden(req, res, 405, 'Methode nicht erlaubt', { Allow: 'GET, HEAD', 'Content-Type': TYPEN['.txt'] });
    if (url.includes('..') || url.includes('\0')) return nichtGefunden(req, res);

    if (adminHost) {
      if (url === '/') return await seite(req, res, SEITEN_HTML.get('/admin'));
      if (url === '/robots.txt') return senden(req, res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': TYPEN['.txt'] });
      if (url === '/admin') return weiter(req, res, '/');
      // Alles andere außer Dateien, Bildern und Daten gehört zur Website
      if (url !== '/health' && !url.startsWith('/api/') && !url.startsWith('/bild/') && (url === '/404.html' || !dateien.has(url))) return weiter(req, res, BASIS + encodeURI(url) + new URL(req.url, 'http://x').search);
    } else if (url === '/admin' && !testRechner) return weiter(req, res, ADMIN_URL);

    if (url === '/anmelden' || url.startsWith('/auth/hugo/')) return await hugo(req, res, url, testRechner);
    if (url === '/health' || url === '/healthz') return json(req, res, 200, { ok: true, laufzeit: Math.round((Date.now() - START) / 1000), daten: cache.daten ? Math.round((Date.now() - cache.zeit) / 1000) + 's alt' : 'keine', fehler: cache.fehler });
    if (url.startsWith('/bild/')) return await bildHttp(req, res, url);
    if (url === '/api/preise' || url.startsWith('/api/preise/')) return await preise(req, res, url);
    if (url === '/api/spieler') return json(req, res, 200, SPIELER.top(40), { 'Cache-Control': 'public, max-age=60' });
    if (url.startsWith('/api/spieler/')) {
      const d = await SPIELER.spieler(url.slice('/api/spieler/'.length));
      if (!d) return json(req, res, 400, { error: 'Das ist kein gültiger Minecraft-Name.' });
      if (d.existiert === false && !d.ah.length && !d.orders.length) return json(req, res, 404, { error: 'Diesen Spieler gibt es nicht.' });
      return json(req, res, 200, d, { 'Cache-Control': 'public, max-age=30' });
    }
    if (url === '/api/wiki') return json(req, res, 200, WIKI.map(a => ({ s: a.slug, t: a.titel, b: a.beschreibung, k: a.kategorie })), { 'Cache-Control': 'public, max-age=300' });
    if (url === '/api/daten') {
      const d = await daten();
      return d ? json(req, res, 200, d) : json(req, res, 503, { fehler: cache.fehler || 'Keine Daten' }, { 'Retry-After': '30' });
    }
    if (url === '/index.html') return umleiten(req, res, '/');
    if (url === '/auktionshaus') return umleiten(req, res, '/auction-orders'); // alte Seite, gibt es nicht mehr
    if (url.length > 1 && url.endsWith('/') && SEITEN_HTML.has(url.slice(0, -1))) return umleiten(req, res, url.slice(0, -1));
    if (SEITEN_HTML.has(url)) return await seite(req, res, SEITEN_HTML.get(url));
    const sm = url.match(/^\/spieler\/([.*]?[A-Za-z0-9_]{2,16})$/);
    if (sm) {
      const d = await daten();
      const alle = (d?.clans || []).flatMap(c => c.mitglieder.map(m => m.name));
      let richtig = alle.find(n => n.toLowerCase() === sm[1].toLowerCase());
      if (!richtig) {
        const m = await SPIELER.mojang(sm[1]);
        if (m === null) {
          const s2 = await SPIELER.spieler(sm[1]); // vielleicht kennt ihn der AH-Index trotzdem
          if (!s2?.ah.length && !s2?.orders.length) return nichtGefunden(req, res);
        }
        richtig = m?.name || sm[1];
      }
      if (richtig !== sm[1]) return umleiten(req, res, `/spieler/${richtig}`);
      const vorlage = SEITEN_HTML.get('/spieler/{{SLUG}}').replaceAll('{{SLUG}}', richtig).replaceAll('{{SKIN}}', richtig.replace(/^[.*]/, '')).replaceAll('{{SPIELER}}', escAttr(richtig));
      return await seite(req, res, vorlage);
    }
    // Den Spieler-Marktplatz gibt es nicht mehr: alte Links landen bei den Spawner-Preisen
    if (url === '/markt' || url.startsWith('/markt/')) return umleiten(req, res, '/preise');
    const sp = url.match(/^\/spawner\/([a-z0-9-]{1,40})$/);
    if (sp) {
      const d = await daten();
      const treffer = d?.preise?.spawner?.find(x => spawnerSlug(x.name) === sp[1]);
      if (d?.preise && !treffer) return nichtGefunden(req, res);
      const name = treffer ? treffer.name : sp[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      const vorlage = SEITEN_HTML.get('/spawner/{{SLUG}}').replaceAll('{{SLUG}}', sp[1]).replaceAll('{{SPAWNER}}', escAttr(name));
      return await seite(req, res, vorlage);
    }
    if (url === '/sitemap.xml') return sitemap(req, res);
    if (url === '/robots.txt') return senden(req, res, 200, `User-agent: *\nDisallow: /api/\nDisallow: /admin\n\nSitemap: ${BASIS}/sitemap.xml\n`, { 'Content-Type': TYPEN['.txt'], 'Cache-Control': 'public, max-age=3600' });
    if (url === '/404.html') return nichtGefunden(req, res);
    if (datei(req, res, url)) return;
    nichtGefunden(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) senden(req, res, 500, 'Interner Fehler', { 'Content-Type': TYPEN['.txt'] });
  }
});

server.keepAliveTimeout = 65000;
server.listen(PORT, () => {
  console.log(`CoreMarket läuft auf Port ${PORT}, Daten von ${API}, Admin unter ${ADMIN_URL}`);
  holeDaten();
  setTimeout(() => SPIELER.dauerlauf(), 15000).unref(); // Spieler-Index im Hintergrund
  // Daten warm halten, damit Besucher nie auf den Bot warten müssen
  setInterval(holeDaten, CACHE_MS).unref();
});

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
