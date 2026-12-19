# Reservierungsbuch

Online-Reservierung für Gäste und ein digitales Reservierungsbuch für Tablet und Handy. Gebaut für mehrere Betriebe: Jeder Betrieb hat eigene Tische, Öffnungszeiten, Mitarbeiter und Daten.

## Was es gibt

| Teil | Adresse | Wer |
|---|---|---|
| Kundenseite | `/r/<kurzname>` | Gäste, ohne Anmeldung |
| Admin-App | `/app` | Inhaber und Personal, mit Anmeldung. Als App auf den Startbildschirm legbar |
| Server | `/api/...` | prüft Online-Buchungen, verwaltet Betriebe und Mitarbeiter |

- Gäste sehen nur „frei“, „ausgebucht“ oder „Anfrage möglich“. Sie lesen nie direkt aus der Datenbank.
- Alle Geräte eines Betriebs sehen dieselben Daten, live. Ohne Netz läuft die Admin-App weiter und überträgt später.
- Rollen: Inhaber (alles), Personal (Buch, Tischplan, Anfragen), Betreiber (legt Betriebe an, sieht Gästedaten erst nach „Zugang holen“).
- Gäste bekommen auf Wunsch eine Bestätigung per Mail, auch bei Zusage oder Absage einer Anfrage. Der Betrieb kann sich über neue Online-Buchungen per Mail benachrichtigen lassen.
- Inhaber bearbeiten ihren Raumplan selbst: Tische anlegen, ziehen, in der Größe ändern, Räume anlegen.

## Ordner

- `web/` Kundenseite (`guest.html`), Admin-App (`app.html`, `app.js`), Startseite
- `functions/src/index.js` Server (Cloud Functions, Region Frankfurt)
- `shared/` Logik für Tische, Zeiten und Konflikte, von Server und App gemeinsam genutzt, dazu Raumplan-Vorlagen
- `firestore.rules` Zugriffsregeln der Datenbank
- `tests/e2e.cjs` Gesamttest gegen die lokalen Firebase-Emulatoren
- `legacy/` die frühere Tablet-App ohne Server (Daten nur auf dem Gerät)

## Lokal testen

Braucht Node 22 und Java 21.

    npm install && npm install --prefix functions
    npm test          # baut alles, startet die Emulatoren, prüft alle Abläufe
    npm run emulators # zum Ausprobieren: http://127.0.0.1:5000/app

## Erstes Aufspielen (einmalig)

1. Firebase-Projekt anlegen, Tarif Blaze. Firestore in `europe-west3` (Frankfurt) anlegen. Unter Authentication die Anmeldung mit E-Mail und Passwort einschalten.
2. Eine Web-App im Projekt anlegen und deren Werte in `web/firebase-config.js` eintragen.
3. In der Firebase-Konsole unter Authentication das eigene Konto anlegen und die Nutzer-ID (UID) kopieren. Datei `functions/.env.<projekt-id>` anlegen mit `SUPER_UIDS=<UID>`.
4. Dienstkonto-Schlüssel als Secret `FIREBASE_SERVICE_ACCOUNT` und die Projekt-ID als Variable `FIREBASE_PROJECT_ID` im GitHub-Repository hinterlegen. Ab dann spielt jeder Push auf `main` die neue Version auf.
5. In Firestore Löschregeln (TTL) für die Sammlungen `ratelimits` und `mail` auf das Feld `exp` setzen.
6. Mailversand: Zugang eines Mail-Anbieters als Secret hinterlegen, `firebase functions:secrets:set SMTP_URL` (Form `smtps://nutzer:passwort@smtp.anbieter.de:465`), und in `functions/.env.<projekt-id>` den Absender eintragen: `MAIL_FROM=reservierung@deine-domain.de`. Ohne SMTP_URL werden Mails nur vorgemerkt (Sammlung `mail`, Zustand `kein-versand`).

## Noch offen

- Bestätigung per SMS (braucht einen bezahlten SMS-Anbieter)
- Abo und Bezahlung, Impressum, Datenschutzerklärung, Vertrag zur Auftragsverarbeitung
- Schutz gegen Bots über die einfache Bremse hinaus (App Check oder Captcha)
- Export der Reservierungen
