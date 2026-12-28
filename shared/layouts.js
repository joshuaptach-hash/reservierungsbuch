// Vorlagen für Raumpläne. Koordinaten in einem Feld von 1180 x 960.
const t = rows => rows.map(([id, r, x, y, w, h, s, fix]) => ({ id, r, x, y, w, h, s, ...(fix ? { fix: 1 } : {}) }));

// Einfacher Startplan für neue Betriebe: ein Raum, zehn Tische
export const STANDARD = {
  rooms: [{ id: 'A', name: 'Gastraum' }],
  tables: t([['1', 'A', 60, 60, 200, 110, 4], ['2', 'A', 340, 60, 200, 110, 4], ['3', 'A', 620, 60, 200, 110, 4], ['4', 'A', 900, 60, 200, 110, 4],
    ['5', 'A', 60, 300, 260, 120, 6], ['6', 'A', 460, 300, 260, 120, 6], ['7', 'A', 860, 300, 260, 120, 6],
    ['8', 'A', 60, 560, 340, 120, 8], ['9', 'A', 460, 560, 340, 120, 8], ['10', 'A', 860, 560, 260, 120, 6]]),
};

// Biergarten zum Anpassen: zehn Biertische für je acht Personen. off = Gäste können ihn online nicht buchen,
// bis der Haken im Raumplan entfernt ist (sonst landen Online-Gäste im Winter draußen).
export const biergarten = (r, ids) => ({
  room: { id: r, name: 'Biergarten', off: 1, note: 'Anzahl, Lage und Plätze der Tische sind geschätzt und lassen sich unter „Tische bearbeiten“ anpassen.' },
  tables: ids.map((id, i) => ({ id, r, x: 60 + (i % 5) * 232, y: i < 5 ? 100 : 540, w: 130, h: 320, s: 8 })),
});
const BG = biergarten('B', ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10']);

// Sportheim: Wirtschaft nach Raumbild der Kasse, Nebenzimmer und Biergarten vorläufig
export const SPORTHEIM = {
  rooms: [
    { id: 'W', name: 'Wirtschaft', note: 'Anordnung wie im Raumbild der Kasse.' },
    { id: 'N', name: 'Nebenzimmer', whole: 1, cap: 30, req: 1, guest: 'Nebenzimmer / Feier', guestSub: 'auf Anfrage', note: 'Vorläufiger Plan: Tische einzeln buchbar oder der ganze Raum für Feiern.' },
    BG.room,
  ],
  tables: t([['6', 'W', 0, 0, 135, 90, 4], ['66', 'W', 190, 10, 135, 90, 4], ['44', 'W', 325, 145, 130, 85, 4], ['10', 'W', 503, 22, 197, 136, 8], ['16', 'W', 995, 43, 180, 90, 6], ['5', 'W', 5, 135, 135, 90, 4], ['55', 'W', 720, 165, 130, 88, 4], ['15', 'W', 988, 160, 180, 120, 6], ['9', 'W', 497, 227, 195, 135, 8], ['14', 'W', 983, 298, 180, 88, 6], ['4', 'W', 8, 258, 135, 88, 4], ['3', 'W', 12, 435, 180, 82, 6], ['8', 'W', 445, 483, 320, 80, 10], ['13', 'W', 970, 478, 177, 85, 6], ['2', 'W', 15, 537, 180, 82, 6], ['12', 'W', 967, 573, 177, 85, 6], ['7', 'W', 450, 633, 318, 70, 10], ['1', 'W', 17, 640, 180, 82, 6], ['11', 'W', 963, 667, 177, 85, 6], ['Theke 2', 'W', 22, 765, 95, 185, 0], ['Theke', 'W', 395, 775, 455, 80, 0], ['FSV', 'W', 1000, 893, 90, 65, 0, 1],
    ['N1', 'N', 110, 110, 420, 130, 8], ['N2', 'N', 650, 110, 420, 130, 8], ['N3', 'N', 110, 400, 420, 130, 8], ['N4', 'N', 650, 400, 420, 130, 8], ['N5', 'N', 110, 690, 420, 130, 6], ['N6', 'N', 650, 690, 420, 130, 6]]).concat(BG.tables),
};

export const LAYOUTS = { standard: STANDARD, sportheim: SPORTHEIM };
