'use strict';
/*
 * "Mit HugoAuth anmelden" (Authorization Code + PKCE, ohne Abhängigkeiten).
 * Das Client-Secret steht nur auf dem Server: daten/hugoauth.json oder HUGOAUTH_CLIENT_SECRET.
 * Sitzungen liegen im Arbeitsspeicher, nach einem Neustart meldet man sich neu an.
 */
const fs = require('node:fs');
const crypto = require('node:crypto');

module.exports = ({ datei, env = process.env }) => {
  let d = {};
  try { d = JSON.parse(fs.readFileSync(datei, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.warn(`[hugoauth] ${datei} ist fehlerhaft: ${e.message}`); }
  const AUSSTELLER = String(env.HUGOAUTH_ISSUER || d.aussteller || 'https://www.hugosmp.net/oauth').replace(/\/+$/, '');
  const CLIENT_ID = String(env.HUGOAUTH_CLIENT_ID || d.clientId || '4caygyqf').trim();
  const SECRET = String(env.HUGOAUTH_CLIENT_SECRET || d.clientSecret || '').trim();
  const SCOPE = env.HUGOAUTH_SCOPE || d.scope || 'openid';

  // Sobald ein Live-Schlüssel da ist, zählen nur noch echte Logins (keine Tester)
  const NUR_LIVE = String(env.HUGOSMP_API_KEY || d.apiKey || '').startsWith('hsmp_live_');
  const SITZUNG_MS = 7 * 86400000, ANFRAGE_MS = 10 * 60000;
  const anfragen = new Map();  // state -> { verifier, nonce, redirect, bis }
  const sitzungen = new Map(); // id -> { name, sub, csrf, bis }
  const zufall = () => crypto.randomBytes(32).toString('base64url');
  const aufraeumen = (map, max) => {
    for (const [k, v] of map) if (v.bis < Date.now()) map.delete(k);
    while (map.size >= max) map.delete(map.keys().next().value);
  };
  const cookie = (req, name) => String(req.headers.cookie || '').split(';').map(c => c.trim().split('=')).find(c => c[0] === name)?.[1] || '';
  const setze = (name, wert, sekunden, sicher) => `${name}=${wert}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sekunden}${sicher ? '; Secure' : ''}`;

  async function holeJson(url, opt = {}) {
    const r = await fetch(url, { ...opt, redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json', 'user-agent': 'CoreMarket-Website', ...opt.headers } });
    let j = null; try { j = await r.json(); } catch { /* kein JSON */ }
    if (!r.ok || !j) throw new Error(`${new URL(url).pathname}: HTTP ${r.status} ${j?.error || ''} ${j?.error_description || ''}`.trim());
    return j;
  }

  let konfig = null, konfigZeit = 0;
  async function anbieter() {
    if (konfig && Date.now() - konfigZeit < 3600000) return konfig;
    const k = await holeJson(`${AUSSTELLER}/.well-known/openid-configuration`);
    if (!k.authorization_endpoint || !k.token_endpoint) throw new Error('Discovery ohne authorization_endpoint/token_endpoint');
    konfig = k; konfigZeit = Date.now();
    return k;
  }

  async function start(redirect) {
    const k = await anbieter();
    const state = zufall(), verifier = zufall(), nonce = zufall();
    aufraeumen(anfragen, 1000);
    anfragen.set(state, { verifier, nonce, redirect, bis: Date.now() + ANFRAGE_MS });
    const ziel = new URL(k.authorization_endpoint);
    const p = { response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirect, scope: SCOPE, state, nonce,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
    for (const [n, w] of Object.entries(p)) ziel.searchParams.set(n, w);
    return { ziel: ziel.href, cookie: setze('cm_hugo_state', state, ANFRAGE_MS / 1000, redirect.startsWith('https:')) };
  }

  async function fertig(req, params) {
    const state = params.get('state') || '';
    const a = anfragen.get(state);
    // state muss zu diesem Browser gehören, sonst könnte man jemanden in ein fremdes Konto einloggen
    if (!a || a.bis < Date.now() || cookie(req, 'cm_hugo_state') !== state) throw new Error('Anmeldung abgelaufen oder ungültig');
    anfragen.delete(state);
    if (params.get('error')) throw new Error(`HugoAuth: ${params.get('error')} ${params.get('error_description') || ''}`.trim().slice(0, 200));
    const code = params.get('code');
    if (!code) throw new Error('Kein Code von HugoAuth');

    const k = await anbieter();
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: a.redirect, code_verifier: a.verifier });
    const headers = { 'content-type': 'application/x-www-form-urlencoded' };
    const arten = k.token_endpoint_auth_methods_supported;
    if (arten && !arten.includes('client_secret_basic')) { body.set('client_id', CLIENT_ID); body.set('client_secret', SECRET); }
    else headers.authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(SECRET)}`).toString('base64');
    const t = await holeJson(k.token_endpoint, { method: 'POST', headers, body: body.toString() });

    let wer = {};
    if (!t.id_token) throw new Error('Kein ID-Token von HugoAuth');
    {
      const [kopf, inhalt, unterschrift] = String(t.id_token).split('.');
      const lies = s => JSON.parse(Buffer.from(s || '', 'base64url').toString('utf8'));
      const { alg, kid } = lies(kopf);
      const jwk = (await holeJson(k.jwks_uri)).keys.find(x => x.kty === 'RSA' && (!kid || x.kid === kid));
      if (alg !== 'RS256' || !jwk || !crypto.verify('RSA-SHA256', Buffer.from(`${kopf}.${inhalt}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(unterschrift || '', 'base64url'))) throw new Error('ID-Token: falsche Unterschrift');
      wer = lies(inhalt);
      if (NUR_LIVE && wer.mode !== 'live') throw new Error('ID-Token: kein Live-Login');
      if (wer.iss !== (k.issuer || AUSSTELLER)) throw new Error('ID-Token: falscher Aussteller');
      if (![].concat(wer.aud).includes(CLIENT_ID)) throw new Error('ID-Token: falsche Client-ID');
      if (!(wer.exp * 1000 > Date.now() - 60000)) throw new Error('ID-Token: abgelaufen');
      if (wer.nonce !== a.nonce) throw new Error('ID-Token: falsche Nonce');
    }
    if (k.userinfo_endpoint && t.access_token) {
      const u = await holeJson(k.userinfo_endpoint, { headers: { authorization: `Bearer ${t.access_token}` } });
      if (wer.sub && u.sub !== wer.sub) throw new Error('Userinfo passt nicht zum ID-Token');
      wer = { ...wer, ...u };
    }
    const sub = String(wer.sub || wer.id || '');
    if (!sub) throw new Error('HugoAuth hat keine Benutzer-Kennung geliefert');
    const name = String(wer.preferred_username || wer.username || wer.nickname || wer.name || sub).slice(0, 40);
    console.log(`[hugoauth] Anmeldung ok, Felder: ${Object.keys(wer).join(', ')}`);

    const id = zufall();
    aufraeumen(sitzungen, 5000);
    sitzungen.set(id, { sub, name, csrf: zufall(), bis: Date.now() + SITZUNG_MS });
    const sicher = a.redirect.startsWith('https:');
    return [setze('cm_hugo', id, SITZUNG_MS / 1000, sicher), setze('cm_hugo_state', '', 0, sicher)];
  }

  function sitzung(req) {
    const s = sitzungen.get(cookie(req, 'cm_hugo'));
    return s && s.bis > Date.now() ? s : null;
  }
  function abmelden(req, csrf) {
    const s = sitzung(req);
    if (!s || s.csrf !== csrf) return null;
    sitzungen.delete(cookie(req, 'cm_hugo'));
    return setze('cm_hugo', '', 0, false);
  }

  return { bereit: Boolean(CLIENT_ID && SECRET), start, fertig, sitzung, abmelden };
};
