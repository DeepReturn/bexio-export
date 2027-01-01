# bexio-export

[English, with all details](README.md)

Speichert alles, was du in bexio hast, auf deinem eigenen Computer: Rechnungen, Kontakte, Buchungen, PDFs und
hochgeladene Dateien, in Formaten, die auch andere Programme lesen können.

- **Nur lesen.** Das Programm kann in bexio nichts ändern oder löschen.
- **Privat.** Die Daten gehen direkt von bexio auf deinen Computer. Es ist kein Server dazwischen.
- **Ehrlich bei Lücken.** Was nicht gespeichert werden konnte, wird aufgelistet.

Das ist ein unabhängiges Projekt. Es stammt nicht von der bexio AG und wird von ihr nicht unterstützt.
Entwickelt wird es mit einem simulierten bexio. Prüfe deinen Export, bevor du etwas kündigst.

## So geht es

1. Installiere [Node.js](https://nodejs.org) ab Version 22.18 und [Git](https://git-scm.com/downloads).
2. Erstelle ein Token auf [developer.bexio.com/pat](https://developer.bexio.com/pat).
3. Öffne ein Terminal und prüfe, was das Token lesen darf. Dabei wird nichts gespeichert:

   ```bash
   npx github:DeepReturn/bexio-export check
   ```

4. Starte den Export:

   ```bash
   npx github:DeepReturn/bexio-export --out meine-bexio-daten
   ```

Tippe den Befehl immer mit `github:DeepReturn/`. Das Programm ist nicht auf npm, hinter dem kurzen Namen könnte also ein
fremdes Programm stecken.

Beide Befehle fragen nach dem Token. Beim Einfügen siehst du nichts, das ist Absicht. Das Token gibt Zugriff auf
alle Daten deiner Firma, behandle es also wie ein Passwort. Das Programm speichert es nie. Lösche es nach dem Export.

Bei vielen Belegen dauert der Export eine Weile, weil bexio die Anzahl Anfragen begrenzt. Du kannst ihn mit Ctrl+C
abbrechen. Derselbe Befehl macht weiter und überspringt PDFs und Dateien, die schon gespeichert sind.

Lohnabrechnungen werden nur mit `--payslips-from 2024-01` gespeichert, ab dem Monat, den du angibst.

## Was du bekommst

| Ordner oder Datei | Inhalt |
| --- | --- |
| `csv/` | Tabellen für Excel. `journal_readable.csv` ist das Journal mit Kontonummern und Kontonamen |
| `json/` | Dieselben Daten mit allen Feldern, für andere Programme |
| `documents/` | PDFs von Offerten, Aufträgen, Rechnungen und Mahnungen, auf Wunsch auch Lohnabrechnungen |
| `files/` | Deine hochgeladenen Belege und Dateien, nach Jahr |
| `manifest.json` | Was gespeichert wurde, was fehlt, und eine Prüfsumme für jede Datei |

Nicht dabei, weil die [Schnittstelle von bexio](https://docs.bexio.com) dafür nichts anbietet:

- Gutschriften als eigene Dokumente, und PDFs von Lieferscheinen und Bestellungen
- Positionen und Beträge von Bestellungen an Lieferanten
- Importierte Banktransaktionen
- Ausgetretene Mitarbeitende mit ihren Absenzen und Lohnabrechnungen

Lade diese vor einer Kündigung in bexio von Hand herunter.

Ob nichts fehlt und nichts verändert wurde, prüfst du so:

```bash
npx github:DeepReturn/bexio-export verify meine-bexio-daten
```

## Wenn etwas nicht klappt

| Meldung | Was du tun kannst |
| --- | --- |
| `bexio rejected the token` | Das Token ist abgelaufen oder nicht vollständig kopiert. Erstelle ein neues. |
| `not available in this account` | Du hast dieses Modul nicht, oder dein Benutzer darf es nicht sehen. Nimm im zweiten Fall ein Token eines Benutzers mit allen Rechten. |
| `only sees their own entries` | Einträge anderer Benutzer fehlen. Nimm ein Token eines Benutzers mit allen Rechten. |
| `bexio can no longer be reached` | Prüfe die Internetverbindung und starte denselben Befehl noch einmal. |
| `is not empty and is not an earlier export` | Wähle mit `--out` einen neuen Ordner. |
| `... problem(s), so this export is not complete` | Starte denselben Befehl noch einmal. Bleiben die Probleme, [melde sie bitte](../../issues), ohne echte Kundendaten. |

## Gut zu wissen

- Der Export enthält Personendaten deiner Kunden und vielleicht Löhne. Er ist nicht verschlüsselt.
- Ob der Export für deine gesetzliche Aufbewahrungspflicht reicht, entscheidest du oder deine Treuhänderin oder dein Treuhänder.
