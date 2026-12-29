# CoreMarket – Website

Öffentliche Website von CoreMarket, dem Spawner-Clan auf HugoSMP. Live unter https://core.mar-ket.de. Läuft als kleiner Node-Server (ohne Abhängigkeiten) und zeigt live vom CoreMarket-Bot:

- Spawner-Preise mit Staffelpreisen und Preisrechner
- Clan-Mitglieder (CM0/CM1) mit Namenssuche
- Vouches und Bewertungen
- HugoSMP-Spielerzahl
- Auction-Orders: Preis und Preistrend jedes Items aus Auktionshaus und Orders

## Aufbau

```
server.js            Webserver: Seiten bauen, Bot-Daten cachen, /health
seiten/              die einzelnen Seiten (_layout.html = Kopf, Menü, Fuß)
wiki/                Wiki-Artikel als Markdown, eine Datei = ein Artikel
wiki.js              macht aus den Markdown-Dateien die Wiki-Seiten
admin.js             Admin-Bereich: reicht Clan-Änderungen an den Bot weiter
bilder.js            Spielerköpfe und Item-Bilder über den eigenen Server
betreiber.example.json  Vorlage für daten/betreiber.json (Name und Anschrift für den Datenschutz)
spieler.js           Spieler-Index: wer verkauft was im Auktionshaus (aus den Item-Daten des Bots)
preise-demo.js       Demo-Preise für /auction-orders, solange der Bot noch keine liefert
public/              CSS, JS, Logo und andere Dateien für den Browser
keepalive/           Script, das die Seite auf Render wach hält
render.yaml          Render-Blueprint
```

Der Server holt die Daten alle 30 Sekunden vom Bot und legt sie direkt in die Seite. Besucher sehen die Preise also sofort, ohne auf den Bot zu warten. Ist der Bot kurz offline, zeigt die Seite die letzten bekannten Daten weiter an.

| Pfad          | Inhalt                                           |
|---------------|--------------------------------------------------|
| `/`           | Startseite                                       |
| `/preise`     | Preisliste und Rechner                           |
| `/ablauf`     | So läuft ein Handel, Schutz vor Scammern         |
| `/clan`       | Mitglieder mit Namenssuche (`/clan?name=Steve`)  |
| `/bewertungen`| Vouches und Händler-Rangliste                    |
| `/auction-orders` | Item suchen: billigster AH-Preis, beste Order, Preistrend (`/auction-orders?item=ancient_debris`) |
| `/abo`        | Login per `/msg`, Abo kaufen, Endertruhe und Inventar ansehen |
| `/fragen`     | Häufige Fragen                                   |
| `/wiki`       | Wiki-Übersicht mit Suche                         |
| `/spieler`    | Spieler nachschlagen, größte Verkäufer im AH     |
| `/spieler/<name>` | jeder HugoSMP-Spieler: AH-Angebote, Orders, Bewertungen; Endertruhe/Inventar über das Abo |
| `/live`, `/merkliste` | Live-Feed und Merkliste                  |

Der Spieler-Index geht im Hintergrund alle 0,7 s ein Item beim Bot durch (eine Runde ≈ 10 Min.) und merkt sich die Verkäufer aus `ahTop`/`orderTop`. Er sieht pro Item nur die günstigsten Angebote. Vollständig wäre es nur mit einem eigenen Bot-Endpunkt wie `/api/public/spieler/<name>`. Namen prüft der Server über die Mojang-API (`api.mojang.com`).
| `/wiki/<name>`| ein Wiki-Artikel, z. B. `/wiki/preisliste-lesen` |
| `/api/daten`  | die Bot-Daten als JSON (gecacht)                 |
| `/api/preise` | Preise aller Items (vom Bot, 45 s gecacht) |
| `/api/preise/<id>` | ein Item mit Verlauf |
| `/api/konto/…`| Abo-Anfragen, werden an den Bot durchgereicht    |
| `/datenschutz` | Datenschutzerklärung |
| `/impressum`  | nur wenn `daten/betreiber.json` Name und Anschrift enthält |
| `/admin`      | leitet zum Admin-Bereich auf `admin-core.mar-ket.de` weiter |
| `/bild/…`     | Köpfe und Item-Bilder, im Arbeitsspeicher gecacht |
| `/health`     | `{"ok":true,...}` – für Render und das Keep-Alive |

Neue Seite anlegen: Datei in `seiten/` erstellen und in `server.js` bei `SEITEN` eintragen. Menü, Titel und Sitemap kommen dann automatisch.

## Wiki-Artikel schreiben

Jeder Artikel ist eine Datei in `wiki/`. Der Dateiname wird zur Adresse: `wiki/tipps.md` → `/wiki/tipps`. Oben steht ein kurzer Kopf:

```markdown
---
titel: Tipps für Anfänger
beschreibung: Ein Satz, der in der Übersicht und bei Google erscheint.
kategorie: Erste Schritte
reihenfolge: 3
---
Hier beginnt der Text.

## Eine Zwischenüberschrift

- Listenpunkt mit **fett** und `Befehl`
- [Link zu den Preisen](/preise)

> [!tipp] Grüne Box. Gibt es auch als [!achtung] (orange) und [!info] (gold).
```

Kategorien: `Erste Schritte`, `Handel`, `Sicherheit`, `Clan`, `Nachschlagen`. Außerdem gehen Tabellen (`| a | b |`), nummerierte Listen (`1.`), Codeblöcke und `---` als Trennlinie. Nach dem Push baut Render neu, dann ist der Artikel online – mit Eintrag in der Seitenleiste, Suche und Sitemap.

## Lokal starten

Node 18 oder neuer:

```bash
npm start
```

Dann `http://localhost:3000` öffnen. Mit `npm run dev` startet der Server bei jeder Änderung neu.

## Einstellungen (Umgebungsvariablen)

| Variable          | Standard                                   |
|-------------------|--------------------------------------------|
| `COREMARKET_API`  | `https://hugo.vortexpvp.eu/api/public`     |
| `DISCORD_INVITE`  | `https://discord.gg/UT6dYchUB`             |
| `CACHE_SEKUNDEN`  | `30`                                       |
| `PORT`            | wird von Render gesetzt, lokal `3000`      |
| `BOT_URL`         | Adresse des Bots, Standard: aus `COREMARKET_API` (`https://hugo.vortexpvp.eu`) |
| `PREISE_API`      | Preise vom Bot (Preis-Scanner, ab Bot 4.2.0), Standard: `COREMARKET_API` + `/preise` |
| `PREISE_DEMO`     | `auto` (Demo-Daten, bis der Bot echte liefert), `an` oder `aus` |
| `WEBSITE_URL`     | Öffentliche Adresse, Standard: `https://core.mar-ket.de` |
| `ADMIN_URL`       | Adresse des Admin-Bereichs, Standard: `https://admin-core.mar-ket.de` |
| `BOT_ADMIN_URL`   | Admin-API des Bots, Standard: `BOT_URL`. Bot auf demselben Server: `http://127.0.0.1:9100` |
| `BETREIBER_DATEI` | Standard: `daten/betreiber.json` |
| `BILDER_DIREKT`   | `1` = Bilder direkt von der Quelle laden (dann sehen die Anbieter die IP der Besucher) |
| `ITEM_BILDER`     | Quelle der Item-Bilder, Standard: `https://assets.mcasset.cloud/1.21.4/assets/minecraft/textures/{art}/{id}.png` |

Eine Einladung, die im Bot eingetragen ist, hat Vorrang vor `DISCORD_INVITE`.

## Admin-Bereich

Unter https://admin-core.mar-ket.de legt das Team fest, wer in welchem Clan ist: ziehen, Knopf drücken oder mehrere auf einmal auswählen. Angemeldet wird mit den Admin-Konten aus dem Bot-Panel.

Die Website speichert selbst keine Mitglieder. Jede Änderung geht an den Bot und steht danach auf der Website, in der Discord-Liste und im Panel.

Es ist derselbe Server wie die Website: Der Cloudflare-Tunnel `coremarket-web` leitet auch `admin-core.mar-ket.de` auf `http://localhost:3100`, und `server.js` zeigt unter dieser Adresse den Admin-Bereich. Auf `core.mar-ket.de` gibt es keine Anmeldung. Lokal bleibt `http://localhost:3000/admin`.

**Abgleich mit HugoSMP:** Der Bot gleicht die Clans regelmäßig per `/clan uinfo` ab. Bis Bot 4.13 überschreibt er dabei Änderungen, die nicht zum Spiel passen. Ab Bot 4.14 sind von Hand gesetzte Spieler „fest“ und bleiben, wo sie sind. Ein Klick auf „fest“ schaltet wieder auf automatisch.

**Läuft der Bot auf demselben Server**, sollte die Website ihn direkt ansprechen. Dann zählt die Sperre gegen Passwort-Raten im Bot pro Besucher und nicht für alle zusammen:

```bash
cd /app/coremarket-website
BOT_ADMIN_URL=http://127.0.0.1:9100 pm2 restart coremarket-web --update-env && pm2 save
```

## Mit HugoAuth anmelden

Seite `/anmelden`, Code in `hugoauth.js`. Das Secret auf dem Server eintragen (`daten/` kommt nie ins Repository):

```bash
mkdir -p daten && cp hugoauth.example.json daten/hugoauth.json
nano daten/hugoauth.json
chmod 600 daten/hugoauth.json
pm2 restart coremarket-web
```

Adressen bei HugoSMP unter „Zurück zu deiner Website“:

- Live und Test: `https://core.mar-ket.de/auth/hugo/callback`
- Eigener Rechner: `http://localhost:3000/auth/hugo/callback`

Statt der Datei gehen auch `HUGOAUTH_CLIENT_SECRET`, `HUGOAUTH_CLIENT_ID`, `HUGOAUTH_ISSUER`, `HUGOAUTH_SCOPE`, `HUGOAUTH_REDIRECT_URI`.

## Preise von der HugoSMP-API

`hugomarkt.js` liest die Preise (nur lesend). Lese-Schlüssel bei `daten/hugoauth.json` als `apiKey` eintragen, prüfen mit `node hugomarkt.js`, dann neu starten. Mit `hsmp_live_` ersetzt die API die Bot-Preise auf `/auction-orders`. Testschlüssel (Beispieldaten) nur mit `"testPreise": true`. Verkäufernamen liefert die API nicht.

## Betreiberdaten

```bash
mkdir -p daten && cp betreiber.example.json daten/betreiber.json
nano daten/betreiber.json
pm2 restart coremarket-web
```

`daten/` wird nie ins Repository übernommen.

## Auf Render einrichten

Die Seite ist jetzt ein **Web Service**, keine Static Site mehr.

1. Im Bot (Admin-Website): Einstellungen → Öffentliche Website → „Daten freigeben“ anhaken.
2. Render: **New → Blueprint** → dieses Repository wählen. Render übernimmt alles aus `render.yaml`.
   Oder von Hand: **New → Web Service**, Runtime *Node*, Build Command `npm install`, Start Command `node server.js`, Health Check Path `/health`.
3. Die alte Static Site auf Render danach löschen. Soll die Adresse `coremarket.onrender.com` bleiben, die alte Seite zuerst löschen und dann den neuen Dienst mit dem Namen `coremarket` anlegen.
4. Optional: Settings → Custom Domain, z. B. `coremarket.vortexpvp.eu`.

## Keep-Alive

Render (Free) schickt einen Web Service nach etwa 15 Minuten ohne Aufrufe schlafen. Der nächste Besucher wartet dann bis zu einer Minute. `keepalive/keepalive.sh` ruft alle 4 Minuten `/health` auf, damit das nicht passiert. Es braucht nur `bash` und `curl` und läuft auf jedem Linux-Server.

### Schnell testen

```bash
./keepalive/keepalive.sh
```

### Dauerhaft als Dienst (systemd)

```bash
sudo mkdir -p /opt/coremarket
sudo cp keepalive/keepalive.sh /opt/coremarket/
sudo chmod +x /opt/coremarket/keepalive.sh
sudo cp keepalive/coremarket-keepalive.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now coremarket-keepalive
```

Läuft es? `systemctl status coremarket-keepalive` – Log live: `journalctl -u coremarket-keepalive -f`.

### Ohne systemd (z. B. in screen oder per Cron)

```bash
screen -dmS keepalive /opt/coremarket/keepalive.sh
```

oder als Cronjob, alle 5 Minuten ein einzelner Aufruf:

```
*/5 * * * * curl -fsS -m 90 https://coremarket.onrender.com/health > /dev/null
```

## Was öffentlich wird – und was nicht

`/api/public` des Bots liefert nur Clan-Name, Mitglieder-Namen mit Clan und „dabei seit“, Preise, Vouch-Statistik mit den neuesten Kommentaren und die Anzahl der Abschlüsse.

**Nie** öffentlich: Geld der Mitglieder, „vertrauenswürdig“, Notizen, Discord-IDs, Bank-Kontostand und Zahlungen.

Die Spielerköpfe kommen von mc-heads.net, werden aber über den eigenen Server ausgeliefert.
