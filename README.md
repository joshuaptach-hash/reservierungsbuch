# Reservierungsbuch

Online-Reservierung für Gäste und ein digitales Reservierungsbuch für Tablet und Handy. Gebaut für mehrere Betriebe: Jeder Betrieb hat eigene Tische, Öffnungszeiten, Mitarbeiter und Daten.

## Was es gibt

| Teil | Adresse | Wer |
|---|---|---|
| Kundenseite | `/r/<kurzname>` | Gäste, ohne Anmeldung |
| Admin-App | `/app` | Inhaber und Personal, mit Anmeldung. Als App auf den Startbildschirm legbar |
| Server | Supabase Edge Function `api` | prüft Online-Buchungen, verwaltet Betriebe und Mitarbeiter |

- Gäste sehen nur „frei“, „ausgebucht“ oder „Anfrage möglich“. Sie lesen nie direkt aus der Datenbank.
- Alle Geräte eines Betriebs sehen dieselben Daten, live. Ohne Netz läuft die Admin-App weiter und überträgt später.
- Rollen: Inhaber (alles), Personal (Buch, Tischplan, Anfragen), Betreiber (legt Betriebe an, sieht Gästedaten erst nach „Zugang holen“).
- Gäste bekommen auf Wunsch eine Bestätigung per Mail, auch bei Zusage oder Absage einer Anfrage. Der Betrieb kann sich über neue Online-Buchungen per Mail benachrichtigen lassen.
- Inhaber bearbeiten ihren Raumplan selbst: Tische anlegen, ziehen, in der Größe ändern, Räume anlegen.

## Ordner

- `web/` Kundenseite (`guest.html`), Admin-App (`app.html`, `app.js`), Startseite
- `server/api.js` Server, läuft als Supabase Edge Function `api`
- `supabase/migrations/` Tabellen, Zugriffsregeln (RLS) und Datenbank-Funktionen
- `shared/` Logik für Tische, Zeiten und Konflikte, von Server und App gemeinsam genutzt, dazu Raumplan-Vorlagen und `site.js` mit der Adresse des Supabase-Projekts
- `tests/e2e.cjs` Gesamttest gegen die lokale Supabase-Umgebung
- `legacy/` die frühere Tablet-App ohne Server (Daten nur auf dem Gerät)

Datenbank, Anmeldung, Live-Abgleich und Server liegen bei Supabase (kostenloser Tarif). Die Seiten selbst liegen weiter auf Firebase Hosting, damit die Adressen gleich bleiben.

## Lokal testen

Braucht Node 22, Java 21 (für den lokalen Webserver von Firebase) und Docker.

    npm install
    npm run supabase  # startet Datenbank, Anmeldung und Server lokal
    npm test          # baut alles, setzt die lokale Datenbank zurück, prüft alle Abläufe

## Erstes Aufspielen (einmalig)

1. Supabase-Projekt anlegen (Region Europa). Den Inhalt von `supabase/migrations/` im SQL-Editor ausführen oder mit `supabase db push` einspielen.
2. Unter Authentication die freie Registrierung ausschalten. Als Site URL und Redirect URL die Adresse der App eintragen, zum Beispiel `https://<projekt>.web.app/app`.
3. Projekt-Adresse und den öffentlichen Schlüssel (publishable key) in `shared/site.js` eintragen.
4. Unter Authentication das eigene Konto anlegen und dessen Nutzer-ID kopieren. Bei den Edge Functions die Secrets setzen: `SUPER_UIDS=<Nutzer-ID>`, `APP_ORIGINS=https://<projekt>.web.app`, für den Mailversand `SMTP_URL` (Form `smtps://nutzer:passwort@smtp.anbieter.de:465`) und `MAIL_FROM`.
5. `npm run build`, dann die Funktion `api` aufspielen (`supabase functions deploy api`, ohne JWT-Prüfung) und die Seiten mit `firebase deploy --only hosting`.

Hinweise zum kostenlosen Tarif: Ein Projekt wird nach einer Woche ohne Zugriffe pausiert. Passwort-Mails verschickt Supabase ohne eigenen Mail-Anbieter nicht an Gäste oder Personal, deshalb erzeugt der Inhaber in den Einstellungen einen Passwort-Link.

## Noch offen

- Bestätigung per SMS (braucht einen bezahlten SMS-Anbieter)
- Abo und Bezahlung, Impressum, Datenschutzerklärung, Vertrag zur Auftragsverarbeitung
- Schutz gegen Bots über die einfache Bremse hinaus (App Check oder Captcha)
- Export der Reservierungen
