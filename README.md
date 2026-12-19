# Reservierungsbuch Sportheim

Digitales Reservierungsbuch für das Tablet im Sportheim. Läuft im Browser, lässt sich als App auf den Startbildschirm legen und funktioniert auch ohne Internet.

## Wichtig zu den Daten

Alle Reservierungen werden nur auf dem Tablet gespeichert (im Browser-Speicher). In diesem Repository liegen keine Gästedaten.

Deshalb regelmäßig unter **Tischplan & Einstellungen → Sicherung** eine Sicherung herunterladen und z. B. per Mail verschicken. Mit „Sicherung wiederherstellen“ lässt sich der Stand auf einem neuen Tablet einspielen.

## Auf dem Tablet installieren

1. Link in Chrome öffnen.
2. Menü (drei Punkte) → „App installieren“ oder „Zum Startbildschirm hinzufügen“.
3. Ab dann über das Symbol starten.

## Dateien

- `index.html`: die ganze App
- `manifest.webmanifest`, `icon-*.png`: Name und Symbol für den Startbildschirm
- `sw.js`: Offline-Speicher. Nach Änderungen an der App die Versionsnummer `CACHE` hochzählen.
