// shared/core.js
var DUR = 120;
var pad = (n) => String(n).padStart(2, "0");
var min = (t2) => {
  const [a, b] = t2.split(":");
  return a * 60 + +b;
};
var hm = (m) => pad(m / 60 | 0) + ":" + pad(m % 60);
var times = (a, b) => {
  const r = [];
  for (let m = min(a); m <= min(b); m += 30) r.push(hm(m));
  return r;
};
var reD = /^\d{4}-\d\d-\d\d$/;
var reT = /^\d\d:\d\d$/;
var reMail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
var str = (v, n = 300) => typeof v === "string" ? v.trim().slice(0, n) : "";
var num = (v) => Number.isFinite(+v) ? +v : 0;
var DEFH = { 0: [1, "11:30", "20:30"], 1: [0, "17:00", "20:30"], 2: [1, "17:00", "20:30"], 3: [1, "17:00", "20:30"], 4: [1, "17:00", "20:30"], 5: [1, "17:00", "21:00"], 6: [1, "11:30", "21:00"] };
var unitOf = (roomId) => "room-" + roomId;
function defSeats(layout) {
  const s = {};
  layout.tables.forEach((t2) => {
    s[t2.id] = t2.s || 0;
  });
  layout.rooms.forEach((r) => {
    if (r.whole) s[unitOf(r.id)] = r.cap || 0;
  });
  return s;
}
function cleanLayout(x) {
  if (!x || !Array.isArray(x.rooms) || !Array.isArray(x.tables) || !x.rooms.length) return null;
  const rooms = x.rooms.slice(0, 12).map((r) => ({
    id: str(r.id, 8).replace(/[^A-Za-z0-9]/g, ""),
    name: str(r.name, 40),
    ...r.whole ? { whole: 1, cap: Math.max(0, Math.min(500, Math.round(num(r.cap)))) } : {},
    ...r.only ? { only: 1 } : {},
    ...r.off ? { off: 1 } : {},
    ...r.req ? { req: 1 } : {},
    ...r.art ? { art: str(r.art, 12) } : {},
    ...r.note ? { note: str(r.note, 200) } : {},
    ...r.guest ? { guest: str(r.guest, 40) } : {},
    ...r.guestSub ? { guestSub: str(r.guestSub, 40) } : {}
  })).filter((r) => r.id && r.name);
  const ids = new Set(rooms.map((r) => r.id)), seen = /* @__PURE__ */ new Set();
  const tables = x.tables.slice(0, 300).map((t2) => ({
    id: str(t2.id, 12),
    r: str(t2.r, 8),
    x: Math.round(num(t2.x)),
    y: Math.round(num(t2.y)),
    w: Math.max(20, Math.round(num(t2.w))),
    h: Math.max(20, Math.round(num(t2.h))),
    s: Math.max(0, Math.min(200, Math.round(num(t2.s)))),
    ...t2.fix ? { fix: 1 } : {},
    ...t2.sh === "r" ? { sh: "r" } : {}
  })).filter((t2) => t2.id && !/[.\/\[\]*`~]/.test(t2.id) && !t2.id.startsWith("room-") && ids.has(t2.r) && !seen.has(t2.id) && seen.add(t2.id));
  return rooms.length ? { rooms, tables } : null;
}
function cleanCfg(x, layout) {
  const def = defSeats(layout), h = {}, seats = {};
  x = x && typeof x === "object" ? x : {};
  for (let w = 0; w < 7; w++) {
    const a = x.h && x.h[w];
    h[w] = Array.isArray(a) && reT.test(a[1]) && reT.test(a[2]) ? [a[0] ? 1 : 0, a[1], a[2]] : DEFH[w];
  }
  Object.keys(def).forEach((k) => {
    seats[k] = Math.max(0, Math.min(500, Math.round(num(x.seats && x.seats[k] != null ? x.seats[k] : def[k]))));
  });
  const mail = str(x.mail, 120).toLowerCase();
  return { h, seats, reqMin: Math.max(2, Math.min(500, Math.round(num(x.reqMin)) || 15)), mail: reMail.test(mail) ? mail : "" };
}
function makeCore(layout, cfg, getB) {
  const TABLES = layout.tables, ROOMS = layout.rooms;
  const T = Object.fromEntries(TABLES.map((t2) => [t2.id, t2]));
  const RN = Object.fromEntries(ROOMS.map((r) => [r.id, r]));
  const rIdx = Object.fromEntries(ROOMS.map((r, i) => [r.id, i]));
  const def = defSeats(layout);
  const isRoomUnit = (u) => typeof u === "string" && u.startsWith("room-") && !!(RN[u.slice(5)] && RN[u.slice(5)].whole);
  const isUnit = (u) => typeof u === "string" && (!!T[u] || isRoomUnit(u));
  const roomOf = (u) => u && u.startsWith("room-") ? u.slice(5) : T[u] ? T[u].r : void 0;
  const wholeUnits = () => ROOMS.filter((r) => r.whole).map((r) => unitOf(r.id));
  const unitName = (u) => {
    if (!u) return "ohne Tisch";
    if (u.startsWith("room-") && !RN[u.slice(5)]) return "Raum nicht mehr im Plan";
    if (isRoomUnit(u)) {
      const r = RN[u.slice(5)];
      return r.only ? r.name : r.name + " komplett";
    }
    const t2 = T[u];
    return "Tisch " + u + (t2 && rIdx[t2.r] > 0 ? " (" + RN[t2.r].name + ")" : "");
  };
  const seats = (id) => (cfg.seats && cfg.seats[id] != null ? cfg.seats[id] : def[id]) || 0;
  const slotsFor = (d) => {
    const h = cfg.h[(/* @__PURE__ */ new Date(d + "T12:00")).getDay()];
    return h && h[0] && min(h[1]) <= min(h[2]) ? times(h[1], h[2]) : [];
  };
  const near = (b, t2) => Math.abs(min(b.t) - min(t2)) < DUR;
  const unitsOf = (b) => b.tb ? [b.tb].concat(Array.isArray(b.tm) ? b.tm.filter((x) => typeof x === "string" && x) : []) : [];
  const clash = (b, u) => unitsOf(b).some((v) => v === u || (u.startsWith("room-") || v.startsWith("room-")) && roomOf(v) === roomOf(u));
  const busy = (d, u, t2, skip) => getB().some((b) => (skip == null || String(b.id) !== String(skip)) && b.d === d && near(b, t2) && clash(b, u));
  const tablesOk = (x) => !x.fix && seats(x.id) > 0;
  const autoOk = (x) => tablesOk(x) && !(RN[x.r] || {}).off;
  const fitTables = (d, t2, p, skip) => TABLES.filter((x) => autoOk(x) && seats(x.id) >= p && !busy(d, x.id, t2, skip)).sort((a, b) => seats(a.id) - seats(b.id) || rIdx[a.r] - rIdx[b.r]);
  const fit = (d, t2, p, art) => art === "tisch" ? fitTables(d, t2, p) : isRoomUnit(art) && p <= seats(art) && !busy(d, art, t2) ? [{ id: art }] : [];
  const maxSeats = () => Math.max(0, ...TABLES.filter(autoOk).map((x) => seats(x.id)));
  const reqFrom = () => Math.min(cfg.reqMin || 15, maxSeats() + 1);
  const isReq = (art, p) => isRoomUnit(art) && !!RN[art.slice(5)].req || art === "tisch" && p >= reqFrom();
  const arts = () => [{ id: "tisch", label: "Tisch", sub: ROOMS.filter((r) => !r.only && TABLES.some((t2) => t2.r === r.id && autoOk(t2))).map((r) => r.name).join(" oder ") }].concat(ROOMS.filter((r) => r.whole && !r.off && seats(unitOf(r.id)) > 0).map((r) => ({ id: unitOf(r.id), label: r.guest || r.name, sub: r.guestSub || (r.req ? "auf Anfrage" : "komplett"), req: r.req ? 1 : 0, name: r.name })));
  return { TABLES, ROOMS, T, RN, isUnit, isRoomUnit, roomOf, wholeUnits, unitName, seats, slotsFor, near, unitsOf, clash, busy, tablesOk, fitTables, fit, maxSeats, reqFrom, isReq, arts };
}

// shared/layouts.js
var t = (rows) => rows.map(([id, r, x, y, w, h, s, fix]) => ({ id, r, x, y, w, h, s, ...fix ? { fix: 1 } : {} }));
var STANDARD = {
  rooms: [{ id: "A", name: "Gastraum" }],
  tables: t([
    ["1", "A", 60, 60, 200, 110, 4],
    ["2", "A", 340, 60, 200, 110, 4],
    ["3", "A", 620, 60, 200, 110, 4],
    ["4", "A", 900, 60, 200, 110, 4],
    ["5", "A", 60, 300, 260, 120, 6],
    ["6", "A", 460, 300, 260, 120, 6],
    ["7", "A", 860, 300, 260, 120, 6],
    ["8", "A", 60, 560, 340, 120, 8],
    ["9", "A", 460, 560, 340, 120, 8],
    ["10", "A", 860, 560, 260, 120, 6]
  ])
};
var biergarten = (r, ids) => ({
  room: { id: r, name: "Biergarten", off: 1, note: "Anzahl, Lage und Pl\xE4tze der Tische sind gesch\xE4tzt und lassen sich unter \u201ETische bearbeiten\u201C anpassen." },
  tables: ids.map((id, i) => ({ id, r, x: 60 + i % 5 * 232, y: i < 5 ? 100 : 540, w: 130, h: 320, s: 8 }))
});
var BG = biergarten("B", ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10"]);
var SPORTHEIM = {
  rooms: [
    { id: "W", name: "Wirtschaft", note: "Anordnung wie im Raumbild der Kasse." },
    { id: "N", name: "Nebenzimmer", whole: 1, cap: 30, req: 1, guest: "Nebenzimmer / Feier", guestSub: "auf Anfrage", note: "Vorl\xE4ufiger Plan: Tische einzeln buchbar oder der ganze Raum f\xFCr Feiern." },
    BG.room
  ],
  tables: t([
    ["6", "W", 0, 0, 135, 90, 4],
    ["66", "W", 190, 10, 135, 90, 4],
    ["44", "W", 325, 145, 130, 85, 4],
    ["10", "W", 503, 22, 197, 136, 8],
    ["16", "W", 995, 43, 180, 90, 6],
    ["5", "W", 5, 135, 135, 90, 4],
    ["55", "W", 720, 165, 130, 88, 4],
    ["15", "W", 988, 160, 180, 120, 6],
    ["9", "W", 497, 227, 195, 135, 8],
    ["14", "W", 983, 298, 180, 88, 6],
    ["4", "W", 8, 258, 135, 88, 4],
    ["3", "W", 12, 435, 180, 82, 6],
    ["8", "W", 445, 483, 320, 80, 10],
    ["13", "W", 970, 478, 177, 85, 6],
    ["2", "W", 15, 537, 180, 82, 6],
    ["12", "W", 967, 573, 177, 85, 6],
    ["7", "W", 450, 633, 318, 70, 10],
    ["1", "W", 17, 640, 180, 82, 6],
    ["11", "W", 963, 667, 177, 85, 6],
    ["Theke 2", "W", 22, 765, 95, 185, 0],
    ["Theke", "W", 395, 775, 455, 80, 0],
    ["FSV", "W", 1e3, 893, 90, 65, 0, 1],
    ["N1", "N", 110, 110, 420, 130, 8],
    ["N2", "N", 650, 110, 420, 130, 8],
    ["N3", "N", 110, 400, 420, 130, 8],
    ["N4", "N", 650, 400, 420, 130, 8],
    ["N5", "N", 110, 690, 420, 130, 6],
    ["N6", "N", 650, 690, 420, 130, 6]
  ]).concat(BG.tables)
};
var LAYOUTS = { standard: STANDARD, sportheim: SPORTHEIM };

// shared/site.js
var ACCOUNT_DOMAIN = "reservierungsbuch-7ab18.firebaseapp.com";

// server/api.js
var env = (k) => Deno.env.get(k) || "";
var SB_URL = env("SUPABASE_URL").replace(/\/$/, "");
var SB_KEY = env("SUPABASE_SERVICE_ROLE_KEY") || env("SUPABASE_SECRET_KEY") || env("SERVICE_KEY");
var SUPER_UIDS = () => env("SUPER_UIDS").split(",").map((s) => s.trim()).filter(Boolean);
var HORIZON = 60;
var LEAD = 30;
var PER_HOUR = 10;
var RESERVED = ["api", "app", "r", "admin", "www", "login", "static", "assets"];
var Err = class extends Error {
  constructor(status, code, msg) {
    super(msg);
    this.status = status;
    this.code = code;
  }
};
var bad = (msg, code = "ungueltig") => new Err(400, code, msg);
var HEAD = () => ({ apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" });
var DbErr = class extends Error {
  constructor(status, j) {
    super(j && j.message || "Datenbank " + status);
    this.status = status;
    this.pg = j && j.code;
  }
};
async function rest(method, path, body, prefer) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { method, headers: { ...HEAD(), ...prefer ? { Prefer: prefer } : {} }, body: body === void 0 ? void 0 : JSON.stringify(body) });
  const txt = await r.text();
  let j = null;
  try {
    j = txt ? JSON.parse(txt) : null;
  } catch (e) {
  }
  if (!r.ok) throw new DbErr(r.status, j);
  return j;
}
var q = (v) => encodeURIComponent(v);
var sel = (table, filter) => rest("GET", `${table}?${filter}`);
var ins = (table, row) => rest("POST", table, row, "return=representation");
var upd = (table, filter, patch) => rest("PATCH", `${table}?${filter}`, patch, "return=representation");
var del = (table, filter) => rest("DELETE", `${table}?${filter}`);
var rpc = (fn, args) => rest("POST", "rpc/" + fn, args);
async function authAdmin(method, path, body) {
  const r = await fetch(`${SB_URL}/auth/v1/admin/${path}`, { method, headers: HEAD(), body: body === void 0 ? void 0 : JSON.stringify(body) });
  const txt = await r.text();
  let j = null;
  try {
    j = txt ? JSON.parse(txt) : null;
  } catch (e) {
  }
  if (!r.ok) {
    const e = new Error(j && (j.msg || j.message || j.error_description) || "Konto " + r.status);
    e.status = r.status;
    e.code = j && (j.error_code || j.code);
    throw e;
  }
  return j;
}
var userByEmail = async (email) => {
  const id = await rpc("uid_by_email", { e: email });
  return id ? { uid: id } : null;
};
var createUser = async (email, password) => ({ uid: (await authAdmin("POST", "users", { email, password, email_confirm: true })).id });
var setPassword = (uid, password) => authAdmin("PUT", "users/" + uid, { password });
var deleteUser = (uid) => authAdmin("DELETE", "users/" + uid);
var b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var rnd = (n) => crypto.getRandomValues(new Uint8Array(n));
var sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
var newId = () => "o" + Date.now().toString(36) + b64url(rnd(6));
var nowIn = (tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(/* @__PURE__ */ new Date()).map((x) => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, m: +p.hour * 60 + +p.minute };
};
var addDays = (d, n) => {
  const x = /* @__PURE__ */ new Date(d + "T12:00:00Z");
  x.setUTCDate(x.getUTCDate() + n);
  return x.getUTCFullYear() + "-" + pad(x.getUTCMonth() + 1) + "-" + pad(x.getUTCDate());
};
async function loadTenant(slug, { mustBeActive = true } = {}) {
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug || "")) throw new Err(404, "unbekannt", "Diesen Betrieb gibt es nicht.");
  const t2 = (await sel("tenants", "slug=eq." + q(slug)))[0];
  if (!t2) throw new Err(404, "unbekannt", "Diesen Betrieb gibt es nicht.");
  if (mustBeActive && t2.active === false) throw new Err(403, "pausiert", "Die Online-Reservierung ist zurzeit nicht verf\xFCgbar.");
  const layout = cleanLayout(t2.layout) || LAYOUTS.standard;
  const cfg = cleanCfg(t2.cfg, layout);
  return { slug, name: t2.name || slug, tz: t2.tz || "Europe/Berlin", active: t2.active !== false, layout, cfg, phone: str(t2.phone, 40), mail: cfg.mail };
}
function slotState(core, now, d, t2, p, art) {
  if (d === now.d && min(t2) < now.m + LEAD) return "vorbei";
  const rq = core.isReq(art, p), mx = art === "tisch" ? core.maxSeats() : core.seats(art);
  if (art === "tisch" ? !rq && p > mx : p > mx) return "zuviele";
  if (rq) return core.isRoomUnit(art) && core.busy(d, art, t2) ? "voll" : "anfrage";
  return core.fit(d, t2, p, art).length ? "frei" : "voll";
}
var dayBookings = async (slug, d) => {
  const r = await rpc("day_bookings", { t: slug, day: d });
  return { fp: r.fp, list: r.rows.map((x) => ({ ...x.doc, id: x.id, d: x.d })) };
};
function guestInput(tn, core, qy) {
  const now = nowIn(tn.tz), d = str(qy.d, 10), p = Math.round(num(qy.p)), art = str(qy.art, 20) || "tisch";
  if (!reD.test(d) || d < now.d || d > addDays(now.d, HORIZON)) throw bad("Dieser Tag kann online nicht gebucht werden.");
  if (!(p >= 1 && p <= 500)) throw bad("Bitte die Personenzahl pr\xFCfen.");
  if (art !== "tisch" && !core.arts().some((a) => a.id === art)) throw bad("Diese Auswahl gibt es nicht.");
  return { now, d, p, art };
}
var later = [];
var one = (s) => String(s || "").replace(/[\r\n]+/g, " ").trim();
async function queueMail(tn, to, subject, text) {
  if (!reMail.test(to || "")) return null;
  const m = (await ins("mail", { to, tenant: tn.slug, from: one(tn.name), reply_to: tn.mail || "", subject: one(subject).slice(0, 200), body: text, state: "neu", c: Date.now() }))[0];
  later.push(sendMail(m).catch((e) => console.error("Mail", e)));
  return m;
}
async function sendMail(m) {
  const set = (patch) => upd("mail", "id=eq." + m.id, patch);
  if (!(await upd("mail", `id=eq.${m.id}&state=eq.neu`, { state: "sende" })).length) return;
  const url = env("SMTP_URL");
  if (!url || url === "aus") {
    await set({ state: "kein-versand" });
    return;
  }
  try {
    if (url !== "test") {
      const nodemailer = (await import("npm:nodemailer@6")).default, from = env("MAIL_FROM");
      await nodemailer.createTransport(url).sendMail({ from: from ? { name: m.from, address: from.replace(/^.*<|>.*$/g, "") } : void 0, to: m.to, replyTo: m.reply_to || void 0, subject: m.subject, text: m.body });
    }
    await set({ state: "gesendet", sent: Date.now() });
  } catch (e) {
    console.error("Mail", e);
    await set({ state: "fehler", err: String(e && e.message || e).slice(0, 300) });
  }
}
var WDL = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
var longDate = (d) => {
  const x = /* @__PURE__ */ new Date(d + "T12:00:00Z");
  return `${WDL[x.getUTCDay()]}, ${x.getUTCDate()}.${x.getUTCMonth() + 1}.${x.getUTCFullYear()}`;
};
var pers = (p) => p === 1 ? "1 Person" : p + " Personen";
var bye = (tn) => `

Viele Gr\xFC\xDFe
${tn.name}`;
var mails = {
  booked: (tn, b, was) => [
    `Reservierung bei ${tn.name} am ${longDate(b.d)} um ${b.t} Uhr`,
    `Hallo ${b.n},

eure Reservierung ist eingetragen:

${was} am ${longDate(b.d)} um ${b.t} Uhr f\xFCr ${pers(b.p)}.

Falls ihr doch nicht kommen k\xF6nnt, sagt bitte kurz Bescheid${tn.phone ? " unter " + tn.phone : ""}.` + bye(tn)
  ],
  requested: (tn, r) => [
    `Eure Anfrage bei ${tn.name} f\xFCr den ${longDate(r.d)}`,
    `Hallo ${r.n},

eure Anfrage ist angekommen: ${r.occ ? r.occ + " am " : ""}${longDate(r.d)} um ${r.t} Uhr f\xFCr ${pers(r.p)}.

Das ist noch keine feste Buchung. Wir pr\xFCfen den Termin und melden uns.` + bye(tn)
  ],
  accepted: (tn, r) => [
    `Zusage von ${tn.name} f\xFCr den ${longDate(r.d)}`,
    `Hallo ${r.n},

wir haben eure Anfrage angenommen. Fest eingetragen ist: ${r.occ ? r.occ + " am " : ""}${longDate(r.d)} um ${r.t} Uhr f\xFCr ${pers(r.p)}.${r.why ? "\n\n" + r.why : ""}

Falls sich etwas \xE4ndert, sagt bitte kurz Bescheid${tn.phone ? " unter " + tn.phone : ""}.` + bye(tn)
  ],
  rejected: (tn, r) => [
    `Eure Anfrage bei ${tn.name} f\xFCr den ${longDate(r.d)}`,
    `Hallo ${r.n},

leider k\xF6nnen wir eure Anfrage f\xFCr den ${longDate(r.d)} um ${r.t} Uhr (${pers(r.p)}) nicht annehmen.${r.why ? "\n\n" + r.why : ""}

Vielleicht passt ein anderer Termin${tn.phone ? ". Ruft gern an unter " + tn.phone : ""}.` + bye(tn)
  ],
  notify: (tn, x, kind) => [
    `${kind === "request" ? "Neue Anfrage" : "Neue Online-Reservierung"}: ${x.n}, ${pers(x.p)}, ${longDate(x.d)} ${x.t} Uhr`,
    `${kind === "request" ? "Neue Anfrage" : "Neue Online-Reservierung"} f\xFCr ${tn.name}:

${x.n}, ${pers(x.p)}
${longDate(x.d)} um ${x.t} Uhr${x.occ ? "\nAnlass: " + x.occ : ""}
Telefon: ${x.ph}${x.em ? "\nE-Mail: " + x.em : ""}${x.msg ? "\nNachricht: " + x.msg : ""}${kind === "request" ? "\n\nBitte in der App unter \u201EAnfragen\u201C annehmen oder ablehnen." : ""}`
  ]
};
async function publicInfo(tn) {
  const core = makeCore(tn.layout, tn.cfg, () => []), now = nowIn(tn.tz);
  return {
    name: tn.name,
    phone: tn.phone,
    today: now.d,
    horizon: HORIZON,
    h: tn.cfg.h,
    arts: core.arts().map((a) => ({ ...a, max: a.id === "tisch" ? core.maxSeats() : core.seats(a.id) })),
    reqFrom: core.reqFrom()
  };
}
async function publicSlots(tn, qy) {
  const pre = makeCore(tn.layout, tn.cfg, () => []), { now, d, p, art } = guestInput(tn, pre, qy);
  const { list } = await dayBookings(tn.slug, d), core = makeCore(tn.layout, tn.cfg, () => list);
  const mx = art === "tisch" ? core.maxSeats() : core.seats(art);
  return { d, p, art, rq: core.isReq(art, p), mx, slots: core.slotsFor(d).map((t2) => ({ t: t2, s: slotState(core, now, d, t2, p, art) })) };
}
async function rateLimit(tn, req, msg = "Zu viele Reservierungen in kurzer Zeit. Bitte ruft kurz an.") {
  const hour = Math.floor(Date.now() / 36e5), id = (await sha(tn.slug + "|" + req.ip)).slice(0, 24) + "-" + hour;
  if (!await rpc("rate_hit", { key: id, lim: PER_HOUR, until: new Date((hour + 2) * 36e5).toISOString() })) throw new Err(429, "zuviel", msg);
}
async function publicBook(tn, req) {
  const qy = req.body || {};
  if (str(qy.website)) return { ok: true, kind: "booking" };
  const pre = makeCore(tn.layout, tn.cfg, () => []), { now, d, p, art } = guestInput(tn, pre, qy);
  const t2 = str(qy.t, 5), n = one(str(qy.n, 80)), ph = one(str(qy.ph, 40)), msg = str(qy.msg, 500), occ = one(str(qy.occ, 40)), em = str(qy.em, 120).toLowerCase();
  if (em && !reMail.test(em)) throw bad("Bitte die E-Mail-Adresse pr\xFCfen oder das Feld leer lassen.");
  if (!reT.test(t2) || !pre.slotsFor(d).includes(t2)) throw bad("Diese Uhrzeit kann nicht gebucht werden.");
  if (n.length < 2) throw bad("Bitte einen Namen angeben.");
  if (ph.replace(/\D/g, "").length < 5) throw bad("Bitte eine Telefonnummer angeben.");
  await rateLimit(tn, req);
  const c = Date.now();
  if (pre.isReq(art, p)) {
    const { list } = await dayBookings(tn.slug, d), core = makeCore(tn.layout, tn.cfg, () => list), s = slotState(core, now, d, t2, p, art);
    if (s !== "anfrage") throw new Err(409, "voll", "Diese Uhrzeit ist leider nicht mehr m\xF6glich.");
    const r = { d, t: t2, p, n, ph, em, msg, occ: occ || "Sonstiges", wish: art, c, st: "offen", src: "Online" };
    await ins("requests", { tenant: tn.slug, id: newId(), d, doc: r });
    await Promise.all([em && queueMail(tn, em, ...mails.requested(tn, r)), tn.mail && queueMail(tn, tn.mail, ...mails.notify(tn, r, "request"))]);
    return { ok: true, kind: "request", d, t: t2, p, mail: !!em };
  }
  for (let i = 1; ; i++) {
    const { list, fp } = await dayBookings(tn.slug, d), core = makeCore(tn.layout, tn.cfg, () => list);
    if (slotState(core, now, d, t2, p, art) !== "frei") throw new Err(409, "voll", "Diese Uhrzeit ist leider gerade vergeben worden. Bitte w\xE4hlt eine andere.");
    const doc = { d, t: t2, p, n, ph, em, msg, s: "Online", tb: core.fit(d, t2, p, art)[0].id, tx: "", c, a: false };
    if (await rpc("book_if_unchanged", { t: tn.slug, day: d, fp, new_id: newId(), new_doc: doc })) break;
    if (i >= 6) throw new Err(503, "fehler", "Das hat gerade nicht geklappt. Bitte gleich noch einmal versuchen.");
    await new Promise((r) => setTimeout(r, 60 * i + Math.random() * 120));
  }
  const b = { d, t: t2, p, n, ph, em, msg }, was = art === "tisch" ? "Ein Tisch" : pre.RN[art.slice(5)].name;
  await Promise.all([em && queueMail(tn, em, ...mails.booked(tn, b, was)), tn.mail && queueMail(tn, tn.mail, ...mails.notify(tn, b, "booking"))]);
  return { ok: true, kind: "booking", d, t: t2, p, mail: !!em };
}
async function whoAmI(req) {
  const m = /^Bearer (.+)$/.exec(req.auth || "");
  if (!m) throw new Err(401, "anmelden", "Bitte anmelden.");
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: "Bearer " + m[1] } });
  const u = r.ok ? await r.json() : null;
  if (!u || !u.id) throw new Err(401, "anmelden", "Bitte neu anmelden.");
  return { uid: u.id, email: u.email || "", sup: SUPER_UIDS().includes(u.id) };
}
var reUid = /^[0-9a-f-]{36}$/i;
var roleIn = async (slug, uid) => {
  const m = (await sel("members", `tenant=eq.${q(slug)}&uid=eq.${q(uid)}&select=role`))[0];
  return m ? m.role : null;
};
async function needOwner(me, slug) {
  if (!me.sup && await roleIn(slug, me.uid) !== "owner") throw new Err(403, "verboten", "Das darf nur der Inhaber.");
}
var needSuper = (me) => {
  if (!me.sup) throw new Err(403, "verboten", "Nur f\xFCr den Betreiber.");
};
var setMember = (row) => rest("POST", "members?on_conflict=tenant,uid", { added: Date.now(), ...row }, "resolution=merge-duplicates");
async function passwordLink(email, appUrl) {
  try {
    return (await authAdmin("POST", "generate_link", { type: "recovery", email, ...appUrl ? { redirect_to: appUrl } : {} })).action_link || null;
  } catch (e) {
    return null;
  }
}
async function addMember(slug, emailRaw, role, appUrl) {
  const email = str(emailRaw, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad("Bitte eine g\xFCltige E-Mail-Adresse angeben.");
  if (!["owner", "staff"].includes(role)) throw bad("Unbekannte Rolle.");
  let user = await userByEmail(email), isNew = false;
  if (!user) {
    try {
      user = await createUser(email, b64url(rnd(24)));
      isNew = true;
    } catch (e) {
      throw bad("F\xFCr diese Adresse kann kein Konto angelegt werden. Bitte die E-Mail pr\xFCfen.");
    }
  }
  await setMember({ tenant: slug, uid: user.uid, email, role });
  return { uid: user.uid, email, role, isNew, link: isNew ? await passwordLink(email, appUrl) : null };
}
async function memberLink(slug, uid, appUrl) {
  const m = reUid.test(uid) ? (await sel("members", `tenant=eq.${q(slug)}&uid=eq.${q(uid)}`))[0] : null;
  if (!m || m.device || m.code) throw bad("F\xFCr diesen Zugang gibt es keinen Passwort-Link.");
  const link = await passwordLink(m.email, appUrl);
  if (!link) throw new Err(500, "fehler", "Der Link konnte nicht erzeugt werden.");
  return { email: m.email, link };
}
var deviceEmail = (slug) => `geraet.${slug}@${ACCOUNT_DOMAIN}`;
async function deviceLink(slug) {
  const email = deviceEmail(slug), secret = b64url(rnd(24));
  let user = await userByEmail(email);
  if (user) await setPassword(user.uid, secret);
  else user = await createUser(email, secret);
  await setMember({ tenant: slug, uid: user.uid, email, role: "staff", device: true });
  return { key: slug + "." + secret };
}
var CODEABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
var randCode = (n) => {
  const r = rnd(n);
  let c = "";
  for (let i = 0; i < n; i++) c += CODEABC[r[i] % CODEABC.length];
  return c;
};
var codeEmail = async (code) => `code.${(await sha(code)).slice(0, 24)}@${ACCOUNT_DOMAIN}`;
async function makeCode(slug, label) {
  if ((await sel("members", `tenant=eq.${q(slug)}&code=is.true&select=uid`)).length >= 20) throw bad("Mehr als 20 Ger\xE4tecodes gehen nicht. Bitte erst alte entfernen.");
  const code = randCode(8), email = await codeEmail(code), user = await createUser(email, code);
  await setMember({ tenant: slug, uid: user.uid, email, role: "staff", code: true, label: str(label, 40) || "Ger\xE4tecode" });
  return { code: code.slice(0, 4) + "-" + code.slice(4) };
}
async function removeMember(slug, uid) {
  if (!reUid.test(uid)) return { ok: true };
  const m = (await sel("members", `tenant=eq.${q(slug)}&uid=eq.${q(uid)}`))[0];
  if (!m) return { ok: true };
  if (m.role === "owner" && (await sel("members", `tenant=eq.${q(slug)}&role=eq.owner&select=uid`)).length <= 1) throw bad("Der letzte Inhaber kann nicht entfernt werden.");
  await del("members", `tenant=eq.${q(slug)}&uid=eq.${q(uid)}`);
  if (m.code) await deleteUser(uid).catch(() => {
  });
  return { ok: true };
}
async function createTenant(b, appUrl) {
  const slug = str(b.slug, 31).toLowerCase(), name = str(b.name, 80);
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug) || RESERVED.includes(slug)) throw bad("Kurzname: 2 bis 31 Zeichen, nur Kleinbuchstaben, Ziffern und Bindestrich.");
  if (name.length < 2) throw bad("Bitte einen Namen f\xFCr den Betrieb angeben.");
  const layout = cleanLayout(typeof b.layout === "string" ? LAYOUTS[b.layout] : b.layout) || LAYOUTS.standard;
  try {
    await ins("tenants", { slug, name, active: true, tz: "Europe/Berlin", layout, cfg: cleanCfg(null, layout), phone: str(b.phone, 40), created: Date.now() });
  } catch (e) {
    if (e instanceof DbErr && (e.pg === "23505" || e.status === 409)) throw new Err(409, "vergeben", "Diesen Kurznamen gibt es schon.");
    throw e;
  }
  const owner = b.ownerEmail ? await addMember(slug, b.ownerEmail, "owner", appUrl) : null;
  return { slug, name, owner };
}
var trialNorm = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
var trialShow = (c) => c.slice(0, 4) + "-" + c.slice(4, 8) + "-" + c.slice(8);
var TRIAL_LIMIT = "Zu viele Versuche. Bitte in einer Stunde noch einmal.";
async function makeTrial(label) {
  const code = "TEST" + randCode(8);
  await ins("trials", { code, label: str(label, 60), created: Date.now(), used: false });
  return { code: trialShow(code) };
}
async function listTrials() {
  const L = await sel("trials", "order=created.desc");
  return { trials: L.map((t2) => ({ code: trialShow(t2.code), label: t2.label || "", used: !!t2.used, tenant: t2.tenant || "", tenantName: t2.tenant_name || "", email: t2.email || "", created: t2.created, usedAt: t2.used_at || 0 })) };
}
async function trialOpen(req) {
  await rateLimit({ slug: "_test" }, req, TRIAL_LIMIT);
  const code = trialNorm((req.body || {}).code), t2 = /^TEST[A-Z0-9]{8}$/.test(code) ? (await sel("trials", "code=eq." + q(code)))[0] : null;
  if (!t2) throw new Err(404, "code", "Diesen Testcode gibt es nicht.");
  if (t2.used) throw new Err(409, "code", "Dieser Testcode wurde schon eingel\xF6st. Bitte mit E-Mail und Passwort anmelden.");
  return { code };
}
var slugOf = (name) => name.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
async function redeemTrial(req) {
  const b = req.body || {};
  if (str(b.website)) return { ok: true };
  const name = str(b.name, 80), email = str(b.email, 120).toLowerCase(), pw = typeof b.password === "string" ? b.password : "";
  if (name.length < 2) throw bad("Bitte einen Namen f\xFCr den Betrieb angeben.");
  if (!reMail.test(email)) throw bad("Bitte eine g\xFCltige E-Mail-Adresse eingeben.");
  if (pw.length < 8 || pw.length > 100) throw bad("Das Passwort braucht mindestens 8 Zeichen.");
  const { code } = await trialOpen(req);
  if (!await rpc("claim_trial", { c: code, at: Date.now() })) throw new Err(409, "code", "Dieser Testcode wurde schon eingel\xF6st.");
  let uid = null, slug = null;
  try {
    if (await userByEmail(email)) throw new Err(409, "konto", "F\xFCr diese E-Mail gibt es schon ein Konto. Bitte eine andere nehmen oder normal anmelden.");
    try {
      uid = (await createUser(email, pw)).uid;
    } catch (e) {
      throw bad("Das Konto konnte nicht angelegt werden. Bitte E-Mail und Passwort pr\xFCfen.");
    }
    let base = slugOf(name);
    if (base.length < 2 || RESERVED.includes(base)) base = "betrieb";
    for (let i = 1; !slug; i++) {
      const s = i === 1 ? base : base + "-" + i;
      try {
        await createTenant({ slug: s, name });
        slug = s;
      } catch (e) {
        if (!(e instanceof Err) || e.status !== 409 || i > 30) throw e;
      }
    }
    await setMember({ tenant: slug, uid, email, role: "owner" });
    await upd("tenants", "slug=eq." + q(slug), { trial: true, trial_code: code });
    await upd("trials", "code=eq." + q(code), { tenant: slug, tenant_name: name, email });
  } catch (e) {
    if (slug) await del("tenants", "slug=eq." + q(slug)).catch(() => {
    });
    if (uid) await deleteUser(uid).catch(() => {
    });
    await upd("trials", "code=eq." + q(code), { used: false, used_at: null }).catch(() => {
    });
    throw e;
  }
  return { ok: true, slug };
}
async function requestAnswered(tn, rid) {
  const b = await rpc("claim_request_mail", { t: tn.slug, rid: str(rid, 80) });
  if (!b || !reMail.test(b.em || "")) return { ok: true, mail: false };
  const r = { d: str(b.d, 10), t: str(b.t, 5), p: Math.round(num(b.p)), n: one(str(b.n, 80)), occ: one(str(b.occ, 40)), why: str(b.why, 500) };
  await queueMail(tn, b.em, ...b.st === "angenommen" ? mails.accepted(tn, r) : mails.rejected(tn, r));
  return { ok: true, mail: true };
}
async function route(req) {
  const p = req.path, m = req.method;
  if (p[0] === "t" && p[1] && p.length === 2 && m === "GET") return publicInfo(await loadTenant(p[1]));
  if (p[0] === "t" && p[2] === "slots" && m === "GET") return publicSlots(await loadTenant(p[1]), req.query);
  if (p[0] === "t" && p[2] === "book" && m === "POST") return publicBook(await loadTenant(p[1]), req);
  if (p[0] === "trial" && p[1] === "check" && m === "POST") {
    await trialOpen(req);
    return { ok: true };
  }
  if (p[0] === "trial" && p.length === 1 && m === "POST") return redeemTrial(req);
  if (p[0] === "me" && m === "GET") {
    const me = await whoAmI(req), L = await sel("members", `uid=eq.${q(me.uid)}&select=tenant,role,tenants(name)`);
    return { uid: me.uid, email: me.email, super: me.sup, tenants: Object.fromEntries(L.map((x) => [x.tenant, { role: x.role, name: x.tenants && x.tenants.name || x.tenant }])) };
  }
  if (p[0] === "t" && p[2] === "members") {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    if (m === "POST" && p[3] && p[4] === "link") return memberLink(tn.slug, p[3], req.appUrl);
    if (m === "POST" && !p[3]) return addMember(tn.slug, (req.body || {}).email, (req.body || {}).role || "staff", req.appUrl);
    if (m === "DELETE" && p[3]) return removeMember(tn.slug, p[3]);
  }
  if (p[0] === "t" && p[2] === "requests" && p[3] && p[4] === "answered" && m === "POST") {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    if (!await roleIn(tn.slug, me.uid)) throw new Err(403, "verboten", "Kein Zugriff auf diesen Betrieb.");
    return requestAnswered(tn, p[3]);
  }
  if (p[0] === "t" && p[2] === "device" && m === "POST") {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    return deviceLink(tn.slug);
  }
  if (p[0] === "t" && p[2] === "codes" && m === "POST") {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    return makeCode(tn.slug, (req.body || {}).label);
  }
  if (p[0] === "admin" && p[1] === "trials") {
    const me = await whoAmI(req);
    needSuper(me);
    if (m === "GET") return listTrials();
    if (m === "POST") return makeTrial((req.body || {}).label);
    if (m === "DELETE" && p[2]) {
      const c = trialNorm(p[2]), t2 = (await sel("trials", "code=eq." + q(c)))[0];
      if (t2 && t2.used) throw bad("Dieser Code wurde schon eingel\xF6st.");
      await del("trials", "code=eq." + q(c));
      return { ok: true };
    }
  }
  if (p[0] === "admin" && p[1] === "tenants") {
    const me = await whoAmI(req);
    needSuper(me);
    if (m === "GET" && !p[2]) return { tenants: (await sel("tenants", "select=slug,name,active,created")).map((x) => ({ slug: x.slug, name: x.name, active: x.active !== false, created: x.created || 0 })) };
    if (m === "POST" && !p[2]) return createTenant(req.body || {}, req.appUrl);
    if (m === "PATCH" && p[2]) {
      await loadTenant(p[2], { mustBeActive: false });
      const b = req.body || {}, up = {};
      if (typeof b.active === "boolean") up.active = b.active;
      if (b.name) up.name = str(b.name, 80);
      if (b.phone != null) up.phone = str(b.phone, 40);
      if (b.layout) {
        const l = cleanLayout(typeof b.layout === "string" ? LAYOUTS[b.layout] : b.layout);
        if (!l) throw bad("Der Raumplan ist nicht g\xFCltig.");
        up.layout = l;
      }
      if (Object.keys(up).length) await upd("tenants", "slug=eq." + q(p[2]), up);
      return { ok: true };
    }
  }
  throw new Err(404, "unbekannt", "Nicht gefunden.");
}
var CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS", "Access-Control-Max-Age": "86400" };
var json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
var appUrlOf = (h) => {
  const o = h.get("origin") || "";
  const okay = env("APP_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean);
  return okay.includes(o) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o) ? o + "/app" : okay[0] ? okay[0] + "/app" : "";
};
Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const u = new URL(request.url), seg = u.pathname.split("/").filter(Boolean), at = seg.indexOf("api");
  let body = null;
  if (!["GET", "DELETE"].includes(request.method)) {
    try {
      body = await request.json();
    } catch (e) {
      body = null;
    }
  }
  const h = request.headers;
  const req = {
    method: request.method,
    path: (at >= 0 ? seg.slice(at + 1) : seg).map(decodeURIComponent),
    query: Object.fromEntries(u.searchParams),
    body,
    auth: h.get("authorization") || "",
    ip: (h.get("cf-connecting-ip") || h.get("x-forwarded-for") || "").split(",")[0].trim() || "unbekannt",
    appUrl: appUrlOf(h)
  };
  let res;
  try {
    res = json(200, await route(req));
  } catch (e) {
    if (e instanceof Err) res = json(e.status, { error: e.code, message: e.message });
    else {
      console.error(e);
      res = json(500, { error: "fehler", message: "Das hat gerade nicht geklappt. Bitte sp\xE4ter nochmal versuchen." });
    }
  }
  const rest2 = Promise.allSettled(later.splice(0));
  try {
    EdgeRuntime.waitUntil(rest2);
  } catch (e) {
    await rest2;
  }
  return res;
});
