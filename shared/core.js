// Gemeinsame Logik für Server (Online-Buchung) und Admin-App: Zeiten, Tische, Konflikte.
export const DUR = 120; // Minuten, die eine Reservierung einen Tisch belegt
export const pad = n => String(n).padStart(2, '0');
export const min = t => { const [a, b] = t.split(':'); return a * 60 + +b; };
export const hm = m => pad(m / 60 | 0) + ':' + pad(m % 60);
export const times = (a, b) => { const r = []; for (let m = min(a); m <= min(b); m += 30) r.push(hm(m)); return r; };
export const reD = /^\d{4}-\d\d-\d\d$/, reT = /^\d\d:\d\d$/, reMail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const str = (v, n = 300) => typeof v === 'string' ? v.trim().slice(0, n) : '';
export const num = v => Number.isFinite(+v) ? +v : 0;

// Öffnungszeiten je Wochentag (0 = Sonntag): [offen, erste Reservierung, letzte Reservierung]
export const DEFH = { 0: [1, '11:30', '20:30'], 1: [0, '17:00', '20:30'], 2: [1, '17:00', '20:30'], 3: [1, '17:00', '20:30'], 4: [1, '17:00', '20:30'], 5: [1, '17:00', '21:00'], 6: [1, '11:30', '21:00'] };

export const unitOf = roomId => 'room-' + roomId;

export function defSeats(layout) {
  const s = {};
  layout.tables.forEach(t => { s[t.id] = t.s || 0; });
  layout.rooms.forEach(r => { if (r.whole) s[unitOf(r.id)] = r.cap || 0; });
  return s;
}

// Raumplan prüfen (kommt vom Betreiber beim Anlegen eines Betriebs)
export function cleanLayout(x) {
  if (!x || !Array.isArray(x.rooms) || !Array.isArray(x.tables) || !x.rooms.length) return null;
  const rooms = x.rooms.slice(0, 12).map(r => ({
    id: str(r.id, 8).replace(/[^A-Za-z0-9]/g, ''), name: str(r.name, 40),
    ...(r.whole ? { whole: 1, cap: Math.max(0, Math.min(500, Math.round(num(r.cap)))) } : {}),
    ...(r.only ? { only: 1 } : {}), ...(r.off ? { off: 1 } : {}), ...(r.req ? { req: 1 } : {}),
    ...(r.art ? { art: str(r.art, 12) } : {}), ...(r.note ? { note: str(r.note, 200) } : {}),
    ...(r.guest ? { guest: str(r.guest, 40) } : {}), ...(r.guestSub ? { guestSub: str(r.guestSub, 40) } : {}),
  })).filter(r => r.id && r.name);
  const ids = new Set(rooms.map(r => r.id)), seen = new Set();
  const tables = x.tables.slice(0, 300).map(t => ({
    id: str(t.id, 12), r: str(t.r, 8), x: Math.round(num(t.x)), y: Math.round(num(t.y)),
    w: Math.max(20, Math.round(num(t.w))), h: Math.max(20, Math.round(num(t.h))),
    s: Math.max(0, Math.min(200, Math.round(num(t.s)))), ...(t.fix ? { fix: 1 } : {}), ...(t.sh === 'r' ? { sh: 'r' } : {}),
  })).filter(t => t.id && !/[.\/\[\]*`~]/.test(t.id) && !t.id.startsWith('room-') && ids.has(t.r) && !seen.has(t.id) && seen.add(t.id));
  return rooms.length ? { rooms, tables } : null;
}

export function cleanCfg(x, layout) {
  const def = defSeats(layout), h = {}, seats = {};
  x = x && typeof x === 'object' ? x : {};
  for (let w = 0; w < 7; w++) {
    const a = x.h && x.h[w];
    h[w] = Array.isArray(a) && reT.test(a[1]) && reT.test(a[2]) ? [a[0] ? 1 : 0, a[1], a[2]] : DEFH[w];
  }
  Object.keys(def).forEach(k => { seats[k] = Math.max(0, Math.min(500, Math.round(num(x.seats && x.seats[k] != null ? x.seats[k] : def[k])))); });
  const mail = str(x.mail, 120).toLowerCase();
  return { h, seats, reqMin: Math.max(2, Math.min(500, Math.round(num(x.reqMin)) || 15)), mail: reMail.test(mail) ? mail : '' };
}

// getB(): alle bekannten Reservierungen [{id,d,t,p,tb,...}]
export function makeCore(layout, cfg, getB) {
  const TABLES = layout.tables, ROOMS = layout.rooms;
  const T = Object.fromEntries(TABLES.map(t => [t.id, t]));
  const RN = Object.fromEntries(ROOMS.map(r => [r.id, r]));
  const rIdx = Object.fromEntries(ROOMS.map((r, i) => [r.id, i]));
  const def = defSeats(layout);
  const isRoomUnit = u => typeof u === 'string' && u.startsWith('room-') && !!(RN[u.slice(5)] && RN[u.slice(5)].whole);
  const isUnit = u => typeof u === 'string' && (!!T[u] || isRoomUnit(u));
  const roomOf = u => u && u.startsWith('room-') ? u.slice(5) : (T[u] ? T[u].r : undefined);
  const wholeUnits = () => ROOMS.filter(r => r.whole).map(r => unitOf(r.id));
  const unitName = u => {
    if (!u) return 'ohne Tisch';
    if (u.startsWith('room-') && !RN[u.slice(5)]) return 'Raum nicht mehr im Plan';
    if (isRoomUnit(u)) { const r = RN[u.slice(5)]; return r.only ? r.name : r.name + ' komplett'; }
    const t = T[u]; return 'Tisch ' + u + (t && rIdx[t.r] > 0 ? ' (' + RN[t.r].name + ')' : '');
  };
  const seats = id => (cfg.seats && cfg.seats[id] != null ? cfg.seats[id] : def[id]) || 0;
  const slotsFor = d => { const h = cfg.h[new Date(d + 'T12:00').getDay()]; return h && h[0] && min(h[1]) <= min(h[2]) ? times(h[1], h[2]) : []; };
  const near = (b, t) => Math.abs(min(b.t) - min(t)) < DUR;
  // Konflikt: gleicher Tisch, oder ganzer Raum gegen Tisch im selben Raum
  // Eine Reservierung kann mehrere Tische belegen: tb ist der erste, tm sind die weiteren
  const unitsOf = b => b.tb ? [b.tb].concat(Array.isArray(b.tm) ? b.tm.filter(x => typeof x === 'string' && x) : []) : [];
  const clash = (b, u) => unitsOf(b).some(v => v === u || ((u.startsWith('room-') || v.startsWith('room-')) && roomOf(v) === roomOf(u)));
  const busy = (d, u, t, skip) => getB().some(b => (skip == null || String(b.id) !== String(skip)) && b.d === d && near(b, t) && clash(b, u));
  const tablesOk = x => !x.fix && seats(x.id) > 0;
  // Räume mit off vergibt weder die Online-Buchung noch die Automatik, nur das Personal von Hand
  const autoOk = x => tablesOk(x) && !(RN[x.r] || {}).off;
  const fitTables = (d, t, p, skip) => TABLES.filter(x => autoOk(x) && seats(x.id) >= p && !busy(d, x.id, t, skip)).sort((a, b) => seats(a.id) - seats(b.id) || rIdx[a.r] - rIdx[b.r]);
  const fit = (d, t, p, art) => art === 'tisch' ? fitTables(d, t, p) : (isRoomUnit(art) && p <= seats(art) && !busy(d, art, t) ? [{ id: art }] : []);
  const maxSeats = () => Math.max(0, ...TABLES.filter(autoOk).map(x => seats(x.id)));
  const reqFrom = () => Math.min(cfg.reqMin || 15, maxSeats() + 1);
  const isReq = (art, p) => (isRoomUnit(art) && !!RN[art.slice(5)].req) || (art === 'tisch' && p >= reqFrom());
  // Was Gäste auswählen können
  const arts = () => [{ id: 'tisch', label: 'Tisch', sub: ROOMS.filter(r => !r.only && TABLES.some(t => t.r === r.id && autoOk(t))).map(r => r.name).join(' oder ') }]
    .concat(ROOMS.filter(r => r.whole && !r.off && seats(unitOf(r.id)) > 0).map(r => ({ id: unitOf(r.id), label: r.guest || r.name, sub: r.guestSub || (r.req ? 'auf Anfrage' : 'komplett'), req: r.req ? 1 : 0, name: r.name })));
  return { TABLES, ROOMS, T, RN, isUnit, isRoomUnit, roomOf, wholeUnits, unitName, seats, slotsFor, near, unitsOf, clash, busy, tablesOk, fitTables, fit, maxSeats, reqFrom, isReq, arts };
}
