'use strict';
/* CoreMarket-Admin: Spieler den Clans zuordnen. Alles geht über /api/admin/* an den Bot (siehe admin.js auf dem Server). */
(() => {
  const $ = s => document.querySelector(s), W = $('#admin'); if (!W) return;
  const { esc, tausend } = window.CM;
  let S = null, q = '', beschaeftigt = false, wahl = new Set(), abfrage = null;

  async function api(pfad, body) {
    let r;
    try { r = await fetch('/api/admin/' + pfad, { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CM-Admin': '1' }, body: JSON.stringify(body || {}) }); }
    catch { throw new Error('Keine Verbindung zur Website. Prüf dein Internet und versuch es nochmal.'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || 'Das hat nicht geklappt.'), { status: r.status });
    return d;
  }
  const vor = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'gerade eben' : m < 60 ? `vor ${m} Min.` : m < 1440 ? `vor ${Math.round(m / 60)} Std.` : m < 2880 ? 'gestern' : `vor ${Math.round(m / 1440)} Tagen`; };
  const datum = t => t ? new Date(t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : 'unbekannt';
  const cName = k => S.clans.find(c => c.key === k)?.name || k;
  const finde = id => S.mitglieder.find(m => m.id === id);
  let toastZeit;
  function melden(t) { const el = $('#toast'); clearTimeout(toastZeit); el.textContent = t; el.hidden = false; el.className = 'toast da'; toastZeit = setTimeout(() => { el.hidden = true; }, 3600); }
  const fehler = t => { const e = $('#ad-fehler'); e.textContent = t || ''; e.hidden = !t; };

  /* ---------- Ansicht ---------- */
  function loginZeigen(text) {
    S = null; wahl.clear(); clearTimeout(abfrage);
    $('#ad-lade').hidden = true; $('#ad-app').hidden = true; $('#ad-ich').hidden = true; $('#ad-auswahl').hidden = true; $('#ad-login').hidden = false;
    $('#ad-text').textContent = 'Melde dich mit deinem Admin-Konto aus dem Bot-Panel an.';
    const f = $('#ad-login-fehler'); f.textContent = text || ''; f.hidden = !text;
  }
  function zeile(m) {
    const info = [!m.da ? `ausgetreten ${m.wegSeit ? 'am ' + datum(m.wegSeit) : ''}` : `seit ${datum(m.seit)}`];
    if (m.versteckt) info.push('auf der Website ausgeblendet');
    const ziele = S.clans.filter(c => c.key !== m.clan || !m.da);
    const knoepfe = ziele.length <= 3
      ? ziele.map(c => `<button type="button" class="ad-ziel" data-nach="${esc(c.key)}" aria-label="${esc(m.name)} nach ${esc(c.name)} verschieben">${m.da ? 'Nach' : 'Zurück in'} ${esc(c.key)}</button>`).join('')
      : `<select class="ad-wahl" aria-label="${esc(m.name)} verschieben"><option value="">Verschieben</option>${ziele.map(c => `<option value="${esc(c.key)}">${esc(c.key)}</option>`).join('')}</select>`;
    return `<li class="ad-spieler${wahl.has(m.id) ? ' an' : ''}" data-id="${esc(m.id)}" draggable="${m.da}">
      <label class="ad-haken"><input type="checkbox" ${wahl.has(m.id) ? 'checked' : ''}><span class="sr">${esc(m.name)} auswählen</span></label>
      <img src="/bild/kopf/${encodeURIComponent(m.name)}/32.png" alt="" width="32" height="32" loading="lazy" draggable="false">
      <span class="ad-name"><b>${esc(m.name)}</b><small title="${esc(m.von ? `Zuletzt geändert von ${m.von}, ${datum(m.geaendert)}` : '')}">${esc(info.join(', '))}</small></span>
      ${S.festGeht && m.fest ? `<button type="button" class="ad-fest" data-automatik title="Von Hand eingestellt, der Abgleich ändert das nicht. Klick: wieder automatisch." aria-label="${esc(m.name)}: von Hand eingestellt. Wieder automatisch abgleichen">fest</button>` : ''}
      ${knoepfe}
      <button type="button" class="ad-weg" data-weg aria-label="${esc(m.name)} aus der Liste löschen" title="Aus der Liste löschen"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button></li>`;
  }
  function zeichnen() {
    $('#ad-lade').hidden = true; $('#ad-login').hidden = true; $('#ad-app').hidden = false; $('#ad-ich').hidden = false;
    $('#ad-name').textContent = S.ich.name;
    $('#ad-text').textContent = 'Zieh einen Spieler in den anderen Clan oder nimm den Knopf daneben. Änderungen gelten sofort auf der Website, im Bot und in der Discord-Liste.';
    for (const id of wahl) if (!finde(id)) wahl.delete(id);
    const passt = m => !q || m.name.toLowerCase().includes(q), sort = l => l.sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
    const da = S.mitglieder.filter(m => m.da), weg = sort(S.mitglieder.filter(m => !m.da && passt(m)));
    $('#ad-spalten').innerHTML = S.clans.map(c => {
      const alle = da.filter(m => m.clan === c.key), l = sort(alle.filter(passt));
      return `<section class="ad-spalte" data-clan="${esc(c.key)}" aria-label="${esc(c.name)}"><h2>${esc(c.name)} <small>${esc(c.key)}</small><span>${tausend(alle.length)}</span></h2>
        <ul>${l.map(zeile).join('') || `<li class="ad-leer">${q ? 'Niemand gefunden.' : 'Noch niemand in diesem Clan. Zieh jemanden hierher.'}</li>`}</ul></section>`;
    }).join('') + (weg.length ? `<section class="ad-spalte ad-ehemalige" aria-label="Nicht mehr im Clan"><h2>Nicht mehr im Clan<span>${tausend(weg.length)}</span></h2><p>Diese Spieler sind im Spiel ausgetreten und stehen nicht mehr auf der Website.</p><ul>${weg.map(zeile).join('')}</ul></section>` : '');

    const a = S.abgleich, h = $('#ad-hinweis'), teile = [];
    if (!S.oeffentlich) teile.push('Die Mitgliederliste ist im Bot nicht freigegeben und deshalb auf der Website leer (Bot-Panel, Einstellungen, Öffentliche Website).');
    if (a.laeuft) teile.push('Der Abgleich mit HugoSMP läuft gerade.');
    else if (a.at) teile.push(`Letzter Abgleich mit HugoSMP ${vor(a.at)}${a.stunden ? `, automatisch alle ${a.stunden} Stunden` : ''}.`);
    if (a.fehler && !a.laeuft) teile.push(`Beim Abgleich gab es ein Problem: ${a.fehler}`);
    if (!S.festGeht && a.stunden) teile.push('Achtung: Steht ein Spieler im Spiel in einem anderen Clan, setzt der Abgleich deine Änderung zurück. Ab Bot-Version 4.14 bleibt sie bestehen.');
    if (S.festGeht && S.mitglieder.some(m => m.fest && m.da)) teile.push('„fest“ heißt: von Hand eingestellt. Der Abgleich ändert diese Spieler nicht, auch wenn sie im Spiel austreten. Ein Klick auf „fest“ schaltet wieder auf automatisch.');
    h.textContent = teile.join(' '); h.hidden = !teile.length;
    const k = $('#ad-abgleich'); k.hidden = !S.ich.darfAbgleich; k.disabled = a.laeuft || beschaeftigt; k.textContent = a.laeuft ? 'Abgleich läuft …' : 'Mit HugoSMP abgleichen';
    const sel = $('#ad-neu select'), alt = sel.value; sel.innerHTML = S.clans.map(c => `<option value="${esc(c.key)}">${esc(c.name)} (${esc(c.key)})</option>`).join(''); if (alt) sel.value = alt;
    const T = { neu: e => `ist ${cName(e.clan)} beigetreten`, zurueck: e => `ist wieder in ${cName(e.clan)}`, weg: e => `hat ${cName(e.clan)} verlassen`, wechsel: e => `ist von ${e.vorher} zu ${e.clan} gewechselt`, jubilaeum: e => `ist seit ${e.tage} Tagen in ${cName(e.clan)}` };
    $('#ad-verlauf').innerHTML = S.ereignisse.map(e => `<li><b>${esc(e.name)}</b> ${esc((T[e.art] || (() => e.art))(e))} <small>${esc(vor(e.at))}</small></li>`).join('') || '<li>Noch nichts passiert.</li>';
    auswahlZeigen();
    clearTimeout(abfrage); if (a.laeuft) abfrage = setTimeout(() => laden(true), 4000);
  }
  function auswahlZeigen() {
    const b = $('#ad-auswahl'), n = wahl.size; b.hidden = !n; if (!n) return;
    b.innerHTML = `<p><b>${n}</b> ausgewählt</p>${S.clans.map(c => `<button type="button" class="knopf klein" data-alle="${esc(c.key)}">Nach ${esc(c.key)}</button>`).join('')}<button type="button" class="knopf zweit klein" data-alle-weg>Löschen</button><button type="button" class="text-knopf" data-keine>Aufheben</button>`;
  }

  /* ---------- Aktionen ---------- */
  async function tun(pfad, body, text) {
    if (beschaeftigt) return false;
    beschaeftigt = true; W.setAttribute('aria-busy', 'true'); fehler('');
    try {
      const d = await api(pfad, body); S = d; beschaeftigt = false; zeichnen();
      if (d.probleme?.length) fehler(d.probleme.join(' '));
      if (text && d.geklappt !== 0) melden(typeof text === 'function' ? text(d) : text);
      return !d.probleme?.length;
    } catch (e) {
      beschaeftigt = false;
      if (e.status === 401) loginZeigen(e.message); else if (S) { zeichnen(); fehler(e.message); }
      return false;
    } finally { beschaeftigt = false; W.removeAttribute('aria-busy'); }
  }
  const wer = ids => ids.length === 1 ? finde(ids[0])?.name || '1 Spieler' : `${ids.length} Spieler`;
  function verschieben(ids, clan) {
    ids = ids.filter(id => { const m = finde(id); return m && (m.clan !== clan || !m.da); });
    if (!ids.length) return melden(`Schon in ${cName(clan)}.`);
    const t = wer(ids);
    // Sofort zeigen, der Bot bestätigt gleich danach
    for (const id of ids) { const m = finde(id); m.clan = clan; m.da = true; }
    wahl.clear(); zeichnen();
    tun('mitglied', { aktion: 'verschieben', ids, clan }, `${t} jetzt in ${cName(clan)}`).then(ok => { if (!ok && S && !$('#ad-fehler').textContent) laden(true); else if (!ok && S) stillLaden(); });
  }
  const stillLaden = async () => { const f = $('#ad-fehler').textContent; try { S = await api('stand'); zeichnen(); fehler(f); } catch { /* Fehler steht schon da */ } };
  function loeschen(ids) {
    const t = wer(ids);
    if (!confirm(`${t} aus der Clan-Liste löschen?\n\nDas löscht auch Notiz, Geld-Stand und Vertrauen im Bot und lässt sich nicht rückgängig machen. Wer im Spiel noch im Clan ist, kommt beim nächsten Abgleich wieder dazu.`)) return;
    wahl.clear(); tun('mitglied', { aktion: 'entfernen', ids }, `${t} gelöscht`);
  }
  async function laden(still) {
    try { S = await api('stand'); zeichnen(); } catch (e) { if (e.status === 401) loginZeigen(still ? e.message : ''); else if (S) fehler(e.message); else loginZeigen(e.message); }
  }

  $('#ad-login').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target, k = f.querySelector('button'); k.disabled = true; k.textContent = 'Wird angemeldet …';
    try { S = await api('login', { name: f.name.value, passwort: f.passwort.value }); f.reset(); zeichnen(); }
    catch (x) { loginZeigen(x.message); f.passwort.value = ''; f.passwort.focus(); }
    finally { k.disabled = false; k.textContent = 'Anmelden'; }
  });
  $('#ad-raus').addEventListener('click', async () => { try { await api('logout'); } catch { /* egal */ } loginZeigen(); });
  $('#ad-suche').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); zeichnen(); });
  $('#ad-neu-auf').addEventListener('click', e => { const f = $('#ad-neu'); f.hidden = !f.hidden; e.currentTarget.setAttribute('aria-expanded', String(!f.hidden)); if (!f.hidden) f.namen.focus(); });
  $('#ad-neu').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target, clan = f.clan.value;
    if (await tun('mitglied', { aktion: 'neu', namen: f.namen.value, clan }, d => `${d.geklappt} Spieler zu ${cName(clan)} hinzugefügt`)) { f.namen.value = ''; f.namen.focus(); }
  });
  $('#ad-abgleich').addEventListener('click', () => tun('abgleich', {}, 'Abgleich gestartet'));

  const spalten = $('#ad-spalten');
  spalten.addEventListener('click', e => {
    const li = e.target.closest('[data-id]'); if (!li) return; const id = li.dataset.id;
    const nach = e.target.closest('[data-nach]'); if (nach) return verschieben([id], nach.dataset.nach);
    if (e.target.closest('[data-weg]')) return loeschen([id]);
    if (e.target.closest('[data-automatik]')) return tun('mitglied', { aktion: 'automatik', ids: [id] }, `${finde(id).name} wird wieder automatisch abgeglichen`);
  });
  spalten.addEventListener('change', e => {
    const id = e.target.closest('[data-id]')?.dataset.id; if (!id) return;
    if (e.target.matches('.ad-wahl') && e.target.value) return verschieben([id], e.target.value);
    if (e.target.type === 'checkbox') { e.target.checked ? wahl.add(id) : wahl.delete(id); e.target.closest('li').classList.toggle('an', e.target.checked); auswahlZeigen(); }
  });
  $('#ad-auswahl').addEventListener('click', e => {
    const k = e.target.closest('[data-alle]'); if (k) return verschieben([...wahl], k.dataset.alle);
    if (e.target.closest('[data-alle-weg]')) return loeschen([...wahl]);
    if (e.target.closest('[data-keine]')) { wahl.clear(); zeichnen(); }
  });
  /* Ziehen und Ablegen (am PC); zieht man einen Ausgewählten, kommen alle Ausgewählten mit */
  let ziehen = [];
  spalten.addEventListener('dragstart', e => { const li = e.target.closest?.('[data-id]'); if (!li) return; ziehen = wahl.has(li.dataset.id) ? [...wahl] : [li.dataset.id]; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', wer(ziehen)); li.classList.add('zieht'); });
  const ablage = e => ziehen.length ? e.target.closest?.('[data-clan]') : null;
  const leeren = () => spalten.querySelectorAll('.ziel').forEach(x => x.classList.remove('ziel'));
  spalten.addEventListener('dragover', e => { const z = ablage(e); if (!z) return leeren(); e.preventDefault(); if (!z.classList.contains('ziel')) { leeren(); z.classList.add('ziel'); } });
  spalten.addEventListener('drop', e => { const z = ablage(e); if (!z) return; e.preventDefault(); const ids = ziehen; ziehen = []; leeren(); verschieben(ids, z.dataset.clan); });
  spalten.addEventListener('dragend', () => { ziehen = []; leeren(); spalten.querySelectorAll('.zieht').forEach(x => x.classList.remove('zieht')); });

  laden();
})();
