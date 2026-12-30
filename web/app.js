// Admin-App: Reservierungsbuch, Tischplan, Anfragen, Einstellungen. Alle Geräte eines Betriebs sehen dieselben Daten.
import { createClient } from '@supabase/supabase-js';
import { makeCore, cleanCfg, cleanLayout, DUR, min, hm, pad, reD, reT, reMail, str, num, unitOf } from '../shared/core.js';
import { SUPABASE, SUPABASE_LOCAL, ACCOUNT_DOMAIN } from '../shared/site.js';
import { LAYOUTS, biergarten } from '../shared/layouts.js';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const SB = LOCAL ? SUPABASE_LOCAL : SUPABASE;
const sb = createClient(SB.url, SB.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
const API = SB.url + '/functions/v1/api';
let session = null; // aktuelle Anmeldung

const $ = i => document.getElementById(i);
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'], ORD = [1, 2, 3, 4, 5, 6, 0];
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const api = async (path, opt = {}) => {
  const tok = ((await sb.auth.getSession()).data.session || {}).access_token;
  const r = await fetch(API + path, { method: opt.method || 'GET', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok) throw new Error(j.message || 'Das hat gerade nicht geklappt.');
  return j;
};

// ---- Zustand ----
let me = null, tid = null, role = null, unsub = [];
let LAY = null, C = null, core = null, TABLES = [], ROOMS = [], T = {}, RN = {};
const S = { b: [], r: [] };
let live = [], extra = {}, FROM = '';
const boot = Date.now(), mine = new Set();
const days = []; for (let i = 0; i < 14; i++) { const d = new Date(); d.setDate(d.getDate() + i); days.push(d); }
let day = ymd(new Date()), at = null, sel = null, rm = null, bday = ymd(new Date()), edit = null;

const seats = id => core.seats(id), slotsFor = d => core.slotsFor(d), unitName = u => core.unitName(u), roomOf = u => core.roomOf(u);
const busy = (d, u, t, skip) => core.busy(d, u, t, skip), tablesOk = x => core.tablesOk(x), fitTables = (d, t, p, skip) => core.fitTables(d, t, p, skip), maxSeats = () => core.maxSeats();
const isRoom = u => core.isRoomUnit(u);

const status = m => { if (m && !$('vWait').hidden) { $('werr').textContent = m; $('werr').hidden = false; } const n = outbox.length; $('st').textContent = m || (navigator.onLine && !n ? 'Live' : (navigator.onLine ? '' : 'Offline · ') + (n ? n + (n === 1 ? ' Änderung wird' : ' Änderungen werden') + ' übertragen, sobald Verbindung da ist' : 'Änderungen werden übertragen, sobald wieder Netz da ist')); };
const fail = e => status('Speichern fehlgeschlagen: ' + (e && e.message || e));
addEventListener('online', () => status()); addEventListener('offline', () => status());

// ---- Speichern ----
// Jede Änderung kommt zuerst in einen Ausgang im Gerät und wird von dort übertragen. Ohne Netz bleibt sie liegen,
// bis wieder Verbindung da ist, auch über einen Neustart der App hinweg.
const plain = o => { const { id, ...x } = o; return JSON.parse(JSON.stringify(x)); };
const OUTKEY = 'rb-out';
let outbox = []; try { outbox = JSON.parse(localStorage.getItem(OUTKEY)) || []; } catch (e) { outbox = []; }
const saveOut = () => { try { localStorage.setItem(OUTKEY, JSON.stringify(outbox)); } catch (e) {} };
const netErr = e => !navigator.onLine || !e || /fetch|network|load failed/i.test(String(e.message || e));
let flushing = false, flushT = null;
async function flush() {
  if (flushing || !session) return; flushing = true; clearTimeout(flushT);
  while (outbox.length) {
    const op = outbox[0]; let error = null;
    try {
      if (op.uid !== session.user.id) error = { message: 'anderes Konto', skip: true };
      else if (op.del) ({ error } = await sb.from(op.k).delete().eq('tenant', op.tid).eq('id', op.id));
      else if (op.k === 'requests') ({ error } = await sb.from('requests').update({ d: op.d, doc: op.doc }).eq('tenant', op.tid).eq('id', op.id));
      else ({ error } = await sb.from('bookings').upsert({ tenant: op.tid, id: op.id, d: op.d, doc: op.doc }));
      if (!error && op.then === 'answered') api(`/t/${op.tid}/requests/${encodeURIComponent(op.id)}/answered`, { method: 'POST' }).catch(() => {});
    } catch (e) { error = e; }
    if (error && !error.skip && netErr(error)) { flushT = setTimeout(flush, 5000); break; } // kein Netz: später noch einmal
    if (error && !error.skip) fail(error);
    outbox.shift(); saveOut();
  }
  flushing = false; status();
}
addEventListener('online', flush);
const send = op => { outbox.push({ ...op, tid, uid: session.user.id }); saveOut(); flush(); };
// Was noch im Ausgang liegt, gilt schon: frisch geladene Listen werden damit überdeckt
const overlay = (k, list) => {
  const L = list.slice();
  outbox.filter(op => op.k === k && op.tid === tid).forEach(op => {
    const i = L.findIndex(x => String(x.id) === op.id), o = op.del ? null : (k === 'bookings' ? cleanB : cleanR)(op.id, { ...op.doc, d: op.d });
    if (i >= 0) { if (o) L[i] = o; else L.splice(i, 1); } else if (o && k === 'bookings') L.push(o);
  });
  return L;
};
const put = (k, o, then) => {
  mine.add(String(o.id)); if (k === 'bookings' && !o.c) o.c = Date.now();
  if (k === 'bookings' && o.d < FROM) { extra[o.d] = extra[o.d] || []; if (!extra[o.d].includes(o)) extra[o.d].push(o); }
  send({ k, id: String(o.id), d: o.d, doc: plain(o), ...(then ? { then } : {}) });
};
const drop = (k, id) => { Object.keys(extra).forEach(d => { extra[d] = extra[d].filter(b => String(b.id) !== String(id)); }); send({ k, id: String(id), del: 1 }); };
const saveTenant = patch => sb.from('tenants').update(JSON.parse(JSON.stringify(patch))).eq('slug', tid).select('slug').then(({ data, error }) => { if (error || !data || !data.length) fail(error || { message: 'keine Berechtigung oder keine Verbindung' }); });
const putCfg = () => saveTenant({ cfg: C });
const rowDoc = x => ({ ...x.doc, d: x.d });
const cleanB = (id, x) => x && reD.test(x.d) && reT.test(x.t) ? { id, d: x.d, t: x.t, p: Math.max(1, Math.round(num(x.p))), n: str(x.n) || 'Gast', ph: str(x.ph), em: reMail.test(x.em || '') ? x.em : '', msg: str(x.msg, 500), s: str(x.s), tb: core.isUnit(x.tb) ? x.tb : '', tm: core.isUnit(x.tb) && Array.isArray(x.tm) ? x.tm.filter(u => core.isUnit(u) && u !== x.tb) : [], tx: str(x.tx) || (x.tb && !core.isUnit(x.tb) ? (String(x.tb).startsWith('room-') ? core.unitName(String(x.tb)) : String(x.tb)) : ''), c: num(x.c), a: !!x.a } : null;
const cleanR = (id, x) => x && reD.test(x.d) && reT.test(x.t) ? { id, d: x.d, t: x.t, p: Math.max(1, Math.round(num(x.p))), n: str(x.n) || 'Gast', occ: str(x.occ), ph: str(x.ph), em: reMail.test(x.em || '') ? x.em : '', msg: str(x.msg, 500), wish: isRoom(x.wish) ? x.wish : 'tisch', c: num(x.c), st: ['offen', 'angenommen', 'abgelehnt'].includes(x.st) ? x.st : 'offen', why: str(x.why), bids: Array.isArray(x.bids) ? x.bids.map(String) : [], units: Array.isArray(x.units) ? x.units.filter(u => core.isUnit(u)) : [], dc: num(x.dc) } : null;
const merge = () => { S.b = live.concat(...Object.values(extra)); };
// Ältere Tage werden erst geladen, wenn man im Buch dorthin blättert
async function needDay(d) {
  if (d >= FROM || extra[d]) return;
  extra[d] = [];
  try { const { data, error } = await sb.from('bookings').select('id,d,doc').eq('tenant', tid).eq('d', d); if (error) throw error; extra[d] = overlay('bookings', data.map(x => cleanB(x.id, rowDoc(x))).filter(Boolean)).filter(b => b.d === d); merge(); render(); }
  catch (e) { delete extra[d]; }
}

const firstOpen = () => { const d = days.find(d => slotsFor(ymd(d)).length); return d ? ymd(d) : ymd(days[0]); };
const at0 = () => { const sl = slotsFor(day); if (!sl.length) return null; if (day === ymd(new Date())) { const n = new Date(), m = n.getHours() * 60 + n.getMinutes(); const f = sl.find(t => min(t) + 30 > m); if (f) return f; } return sl.find(t => t === '19:00') || sl[0]; };
const dayChips = () => days.map(d => { const k = ymd(d), c = !slotsFor(k).length; return `<button type="button" class="chip${k === day ? ' on' : ''}" data-d="${k}"${c ? ' disabled' : ''}>${WD[d.getDay()]}<small>${d.getDate()}.${d.getMonth() + 1}.</small></button>`; }).join('');
const activeAt = (u, t) => S.b.find(b => b.d === day && min(b.t) <= min(t) && min(t) < min(b.t) + DUR && core.clash(b, u));
const shortN = n => esc(n.length > 11 ? n.slice(0, 10) + '…' : n);

// ---- Tischplan ----
// Stühle rund um den Tisch: so viele, wie Personen eingestellt sind (soweit sie an den Tisch passen)
function chairs(t, n, fill, stroke) {
  n = Math.min(n | 0, 40); if (n < 1) return '';
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2, st = `fill="${fill}" stroke="${stroke}" stroke-width="2"`; let o = '';
  if (t.sh === 'r') { for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / n; o += `<circle cx="${(cx + Math.cos(a) * (t.w / 2 + 3)).toFixed(1)}" cy="${(cy + Math.sin(a) * (t.h / 2 + 3)).toFixed(1)}" r="13" ${st}/>`; } return o; }
  const hz = t.w >= t.h, L = hz ? t.w : t.h, S = hz ? t.h : t.w, per = Math.max(1, Math.floor(L / 44)), em = Math.max(1, Math.floor(S / 44));
  const a = Math.min(Math.ceil(n / 2), per), b = Math.min(Math.floor(n / 2), per), rest = n - a - b, e1 = Math.min(Math.ceil(rest / 2), em), e2 = Math.min(Math.floor(rest / 2), em);
  const R = (x, y, w, h) => { o += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h}" rx="8" ${st}/>`; };
  const row = (k, side) => { for (let i = 0; i < k; i++) { const f = (i + .5) / k; if (hz === (side < 2)) R(t.x + t.w * f - 16, side % 2 ? t.y + t.h - 10 : t.y - 16, 32, 26); else R(side % 2 ? t.x + t.w - 10 : t.x - 16, t.y + t.h * f - 16, 26, 32); } };
  row(a, 0); row(b, 1); row(e1, 2); row(e2, 3);
  return o;
}
const rxOf = t => t.sh === 'r' ? Math.min(t.w, t.h) / 2 : 8;
function drawPlan() {
  if (ed) { drawEd(); return; }
  const svg = $('plan'), room = RN[rm]; let out = '';
  if (!room) { svg.innerHTML = ''; return; }
  const U = unitOf(rm);
  if (room.only) {
    const b = at && activeAt(U, at), f = 'var(--tab)', ink = b ? 'var(--occ)' : 'currentColor';
    out += `<g data-tb="${U}" tabindex="0" role="button" aria-label="${esc(room.name)}"><rect x="60" y="300" width="1060" height="220" rx="14" fill="${f}" stroke="${sel === U ? 'var(--sel)' : b ? 'var(--occ)' : 'var(--chair)'}" stroke-width="${sel === U ? 8 : 4}"/>`;
    if (room.art === 'kegel') {
      out += `<rect x="100" y="370" width="900" height="80" rx="6" fill="#d9d9d9"/><rect x="100" y="356" width="900" height="12" fill="#9a9a9a"/><rect x="100" y="452" width="900" height="12" fill="#9a9a9a"/>`;
      [[1060, 410], [1035, 392], [1035, 428], [1010, 374], [1010, 410], [1010, 446], [985, 392], [985, 428], [960, 410]].forEach(([x, y]) => out += `<circle cx="${x - 30}" cy="${y}" r="9" fill="#fff" stroke="#777" stroke-width="2"/>`);
      out += `<circle cx="170" cy="410" r="22" fill="#2b2b2b"/>`;
    }
    out += `<text x="590" y="340" fill="${ink}">${esc(room.name)}</text><text class="sub" x="590" y="490" fill="${ink}">${b ? shortN(b.n) + ' · ' + b.p + ' Pers.' : 'frei · bis ' + seats(U) + ' Pers.'}</text></g>`;
  } else {
    TABLES.filter(x => x.r === rm).forEach(x => {
      const fixed = !!x.fix, off = !fixed && !seats(x.id), b = at && !off && !fixed && activeAt(x.id, at);
      const fill = fixed ? 'var(--mid)' : off ? 'transparent' : 'var(--tab)';
      const ink = fixed ? '#fff' : b ? 'var(--occ)' : 'currentColor';
      const cx = x.x + x.w / 2, cy = x.y + x.h / 2, two = x.h >= 70 && x.w >= 120;
      const whole = b && b.tb.startsWith('room-'), on = sel === x.id || picks.includes(x.id);
      const sub = b ? (whole ? 'Feier' : shortN(b.n) + ' · ' + b.p) : (off || fixed ? '' : seats(x.id) + ' Pers.');
      out += `<g data-tb="${esc(x.id)}" tabindex="0" role="button" aria-label="Tisch ${esc(x.id)}">${off || fixed ? '' : chairs(x, seats(x.id), b ? 'var(--occ2)' : 'var(--free2)', b ? 'var(--occ)' : 'var(--chair)')}<rect x="${x.x}" y="${x.y}" width="${x.w}" height="${x.h}" rx="${rxOf(x)}" fill="${fill}" stroke="${on ? 'var(--sel)' : off ? 'currentColor' : fixed ? 'none' : b ? 'var(--occ)' : 'var(--chair)'}" stroke-width="${on ? 8 : off ? 2 : b ? 5 : 3}" stroke-dasharray="${off && sel !== x.id ? '8 6' : ''}" opacity="${off ? .6 : 1}"/><text x="${cx}" y="${two && sub ? cy - 14 : cy}" fill="${ink}">${esc(x.id)}</text>${two && sub ? `<text class="sub" x="${cx}" y="${cy + 20}" fill="${ink}">${sub}</text>` : ''}</g>`;
    });
    const wb = room.whole && at && S.b.find(b => b.d === day && b.tb === U && min(b.t) <= min(at) && min(at) < min(b.t) + DUR);
    if (wb) out += `<g data-tb="${U}" tabindex="0" role="button" aria-label="${esc(room.name)} komplett"><rect x="300" y="870" width="580" height="74" rx="37" fill="var(--tab)" stroke="${sel === U ? 'var(--sel)' : 'var(--occ)'}" stroke-width="6"/><text class="sub" x="590" y="908" fill="var(--occ)">Komplett: ${shortN(wb.n)} · ${wb.p} Pers.</text></g>`;
  }
  svg.innerHTML = out;
  $('plannote').textContent = [room.off ? 'Für Gäste online nicht buchbar, ihr tragt hier selbst ein.' : '', room.note || ''].filter(Boolean).join(' ');
}

// mv = Kennung der Reservierung, für die gerade neue Tische gesucht werden, pick = angetippte Tische
let mv = null, picks = [];
const unitsOf = b => core.unitsOf(b);
const namesOf = us => us.length > 1 && !us.some(isRoom) ? 'Tisch ' + us.join(' + ') : us.map(unitName).join(' + ');
const tbName = b => b.tb ? namesOf(unitsOf(b)) : b.tx || 'ohne Tisch';
const mvB = () => mv && S.b.find(b => String(b.id) === mv && b.d === day);
const stopMove = () => { mv = null; picks = []; };
function startMove(id) {
  const b = S.b.find(b => String(b.id) === id); if (!b) return;
  mv = id; picks = []; at = b.t; sel = null; if (b.tb) rm = roomOf(b.tb); render(); $('rooms').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// Schreibt neue Tische für eine oder zwei Reservierungen, die Meldung nimmt es auf Tippen zurück
function setUnits(changes, text) {
  const old = changes.map(([id]) => { const x = S.b.find(x => String(x.id) === id); return x && [id, unitsOf(x), x.tx]; }).filter(Boolean);
  const write = L => L.forEach(([id, us, tx]) => { const x = S.b.find(x => String(x.id) === id); if (x) { x.tb = us[0] || ''; x.tm = us.slice(1); x.tx = tx || ''; put('bookings', x); } });
  write(changes); stopMove(); render(); undo = () => { write(old); sel = null; render(); }; toast(text + ' Hier tippen zum Rückgängigmachen.');
}
function movePick(u) {
  const b = mvB();
  if (picks.includes(u)) { picks = picks.filter(x => x !== u); return render(); }
  if (!isRoom(u) && !tablesOk(T[u])) return toast(`${unitName(u)} ist nicht reservierbar.`);
  const others = S.b.filter(x => x !== b && x.d === b.d && core.near(x, b.t) && core.clash(x, u)), o = others[0];
  if (o) {
    // Belegt: tauschen geht nur, wenn beide genau einen Tisch haben und der alte Tisch zur Zeit der anderen frei wird
    const from = b.tb, swap = from && !picks.length && unitsOf(b).length === 1 && others.length === 1 && unitsOf(o).length === 1 && o.tb === u && !S.b.some(x => x !== b && x !== o && x.d === b.d && core.near(x, o.t) && core.clash(x, from));
    if (!swap) return toast(`${unitName(u)} ist um ${b.t} Uhr schon belegt (${o.n}). Bitte einen anderen Tisch wählen.`);
    if (confirm(`${unitName(u)} ist schon mit ${o.n} belegt. Sollen ${b.n} und ${o.n} die Tische tauschen?`)) { sel = u; setUnits([[String(b.id), [u]], [String(o.id), [from]]], `${b.n} sitzt jetzt an ${unitName(u)}, ${o.n} an ${unitName(from)}.`); }
    return;
  }
  picks = isRoom(u) ? [u] : picks.filter(x => !isRoom(x)).concat(u); render();
}
function moveSave() {
  const b = mvB(), us = picks; if (!b || !us.length) return;
  const taken = us.find(u => busy(b.d, u, b.t, b.id)); if (taken) { picks = us.filter(u => u !== taken); render(); return toast(`${unitName(taken)} wurde gerade belegt.`); }
  const pl = us.reduce((a, u) => a + seats(u), 0); sel = us[0]; rm = roomOf(us[0]);
  setUnits([[String(b.id), us]], `${b.n}: jetzt ${namesOf(us)}.${pl < b.p ? ` Dort sind nur ${pl} Plätze für ${b.p} Personen.` : ''}`);
}

function tinfo() {
  const el = $('tinfo'), room = RN[rm] || {}, m = mvB();
  if (m) {
    const pl = picks.reduce((a, u) => a + seats(u), 0);
    el.innerHTML = `<b>${esc(m.n)}</b>, ${m.p} Pers., ${esc(m.t)} Uhr, bisher ${esc(tbName(m))}<br>${picks.length ? `Neu: <b>${esc(namesOf(picks))}</b> · ${pl} Plätze${pl < m.p ? ' (zu wenig)' : ''}` : 'Tippe im Plan auf den neuen Tisch oder auf mehrere. Oben kannst du auch den Raum wechseln.'}<div class="copy"><button type="button" class="bbtn pri" id="mv-ok"${picks.length ? '' : ' disabled'}>Übernehmen</button><button type="button" class="bbtn" id="mv-x">Abbrechen</button></div>`; return;
  }
  if (!sel) { el.textContent = room.only ? 'Tippe auf die Fläche, um die Buchungen zu sehen.' : 'Tippe auf einen Tisch, um die Reservierung zu sehen oder einen Anruf direkt dort einzutragen.' + (room.whole ? ' Den ganzen Raum trägst du unten unter „Tisch oder Raum“ ein.' : ''); return; }
  if (T[sel] && T[sel].fix) { el.innerHTML = `<b>${esc(sel)}</b> · Stammtisch, nicht reservierbar.`; return; }
  if (!isRoom(sel) && !seats(sel)) { el.innerHTML = `<b>${esc(sel)}</b> · nicht reservierbar. Unter Einstellungen kannst du Plätze vergeben.`; return; }
  const L = S.b.filter(b => b.d === day && core.clash(b, sel)).sort((a, b) => min(a.t) - min(b.t));
  const now = at && activeAt(sel, at);
  el.innerHTML = `<b>${esc(unitName(sel))}</b> · ${isRoom(sel) ? 'bis ' + seats(sel) + ' Personen' : seats(sel) + ' Plätze'} · um ${at || '–'} Uhr ${now ? 'belegt' : 'frei'}<br>` + (L.length ? L.map(b => `${esc(b.t)}–${hm(min(b.t) + DUR)} ${esc(b.n)}, ${b.p} Pers.${unitsOf(b).length > 1 || b.tb !== sel ? ' (' + esc(tbName(b)) + ')' : ''} · <button type="button" class="link" data-mv="${esc(b.id)}">Tisch wechseln</button>`).join('<br>') : 'An diesem Tag noch keine Reservierung.') + (now ? '' : `<br><button type="button" class="link" id="here">Anruf hier eintragen</button>`);
}

function render() {
  if (!core) return;
  $('days2').innerHTML = dayChips();
  const sl = slotsFor(day);
  if (!sl.includes(at)) at = at0();
  $('at').innerHTML = sl.map(t => `<button type="button" class="chip${t === at ? ' on' : ''}" data-a="${t}">${t}</button>`).join('');
  $('rooms').innerHTML = ed ? ed.lay.rooms.map(r => `<button type="button" class="chip${r.id === rm ? ' on' : ''}" data-rm="${r.id}">${esc(r.name || 'Ohne Namen')}<small>${r.only ? 'nur komplett' : ed.lay.tables.filter(t => t.r === r.id).length + ' Tische'}</small></button>`).join('')
    : ROOMS.map(r => { const n = S.b.filter(b => b.d === day && unitsOf(b).some(u => roomOf(u) === r.id)).length; return `<button type="button" class="chip${r.id === rm ? ' on' : ''}" data-rm="${r.id}">${esc(r.name)}<small>${n} Res.</small></button>`; }).join('');
  $('rooms').previousElementSibling.hidden = $('rooms').hidden = !ed && ROOMS.length < 2;
  const L = S.b.filter(b => b.d === day).sort((a, b) => min(a.t) - min(b.t) || a.tb.localeCompare(b.tb, 'de', { numeric: true }));
  const usable = TABLES.filter(x => tablesOk(x) && (!RN[x.r].off || x.r === rm)), occ = at ? usable.filter(x => activeAt(x.id, at)) : [];
  $('kpi').innerHTML = `<div><b>${L.length}</b>Reservierungen</div><div><b>${L.reduce((a, b) => a + b.p, 0)}</b>Gäste am Tag</div><div><b>${occ.length}/${usable.length}</b>Tische belegt um ${at || '–'}</div>` + ROOMS.filter(r => r.only).map(r => `<div><b style="color:var(${at && activeAt(unitOf(r.id), at) ? '--occ' : '--g'})">${at && activeAt(unitOf(r.id), at) ? 'belegt' : 'frei'}</b>${esc(r.name)} um ${at || '–'}</div>`).join('');
  drawPlan(); tinfo();
  const pend = S.r.filter(r => r.d === day && r.st === 'offen').map(r => `<div class="res"><span class="t">${esc(r.t)}</span><div class="w"><b>${esc(r.n)}</b> · ${r.p} Pers. · ${esc(r.occ)}<br><span class="tag">Anfrage offen</span></div><a class="link" href="#anfragen">Prüfen</a></div>`).join('');
  $('list').innerHTML = (L.length || pend) ? pend + L.map(b => `<div class="res"><span class="t">${esc(b.t)}</span><div class="w"><b>${esc(b.n)}</b> · ${b.p} Pers. · ${esc(tbName(b))}<br><span class="tag">${esc(b.s)}</span></div><div class="acts"><button type="button" data-mv="${esc(b.id)}">Tisch wechseln</button><button type="button" data-x="${esc(b.id)}">Stornieren</button></div></div>`).join('') : '<p>Noch keine Reservierungen.</p>';
  const t2 = $('t2').value; $('t2').innerHTML = sl.map(t => `<option${t === (t2 || at) ? ' selected' : ''}>${t}</option>`).join('');
  const tb = $('tb2').value;
  $('tb2').innerHTML = '<option value="">Tisch automatisch (passender freier Tisch)</option>' + core.wholeUnits().map(u => `<option value="${u}">${esc(unitName(u))}</option>`).join('') + ROOMS.filter(r => !r.only).map(r => `<optgroup label="${esc(r.name)}">` + TABLES.filter(x => x.r === r.id && tablesOk(x)).map(x => `<option value="${esc(x.id)}">Tisch ${esc(x.id)} (${seats(x.id)} Pl.)</option>`).join('') + '</optgroup>').join('');
  $('tb2').value = tb;
  renderReq();
  renderBook();
}

// ---- Reservierungsbuch ----
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'], WDL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const isoWeek = d => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return Math.ceil(((t - y) / 864e5 + 1) / 7); };
const dayNote = d => {
  const m = d.getMonth() + 1, dd = d.getDate(), F = { '1.1': 'Neujahr', '1.5': 'Tag der Arbeit', '3.10': 'Tag der Deutschen Einheit', '1.11': 'Allerheiligen', '24.12': 'Heiligabend', '25.12': '1. Weihnachtstag', '26.12': '2. Weihnachtstag', '31.12': 'Silvester' };
  if (F[dd + '.' + m]) return F[dd + '.' + m];
  if (d.getDay() === 0 && (m === 11 || m === 12)) { const a = new Date(d.getFullYear(), 11, 24); while (a.getDay() !== 0) a.setDate(a.getDate() - 1); for (let k = 0; k < 4; k++) { const s = new Date(a); s.setDate(a.getDate() - 7 * k); if (s.getMonth() === d.getMonth() && s.getDate() === dd) return (4 - k) + '. Advent'; } }
  return '';
};
const calHTML = x => {
  const y = x.getFullYear(), m = x.getMonth(), first = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate();
  const has = new Set(S.b.map(b => b.d)); let h = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(w => `<b>${w}</b>`).join('') + '<span></span>'.repeat(first);
  for (let d = 1; d <= n; d++) { const k = y + '-' + pad(m + 1) + '-' + pad(d); h += `<button type="button" data-cal="${k}" class="${k === bday ? 'on' : ''}${has.has(k) ? ' has' : ''}" aria-label="${d}. ${MON[m]}">${d}</button>`; }
  return `<div class="cal">${h}</div>`;
};
const tbText = b => isRoom(b.tb) ? RN[b.tb.slice(5)].name : unitsOf(b).join(' + ') || b.tx || '';
const normT = v => {
  v = String(v).trim().replace(/[.,h ]/g, ':'); let h, m; const a = v.match(/^(\d{1,2}):(\d{1,2})$/), b = v.match(/^(\d{1,4})$/);
  if (a) { h = +a[1]; m = +a[2]; if (a[2].length === 1) m *= 10; } else if (b) { const d = b[1]; if (d.length <= 2) { h = +d; m = 0; } else { h = +d.slice(0, -2); m = +d.slice(-2); } } else return '';
  return h < 24 && m < 60 ? pad(h) + ':' + pad(m) : '';
};
const parseUnit = v => {
  const s = v.toLowerCase().replace(/^tisch\s*/, '').trim(); if (!s) return '';
  const s2 = s.replace(/\s*komplett$/, '');
  const r = ROOMS.find(r => r.whole && (r.name.toLowerCase() === s2 || (s2.length >= 3 && r.name.toLowerCase().startsWith(s2))));
  if (r) return unitOf(r.id);
  const t = TABLES.find(x => x.id.toLowerCase() === s); return t ? t.id : '';
};
function renderBook(force) {
  const bw = $('bwid'), op = S.r.filter(r => r.st === 'offen'); bw.hidden = !op.length; if (op.length) bw.innerHTML = `<b>${op.length} ${op.length === 1 ? 'offene Anfrage' : 'offene Anfragen'}</b> · bitte prüfen →`;
  if (edit && !force) return;
  const x = new Date(bday + 'T12:00'), closed = !slotsFor(bday).length, today = bday === ymd(new Date());
  const L = S.b.filter(b => b.d === bday).sort((a, b) => min(a.t) - min(b.t) || String(a.tb).localeCompare(String(b.tb), 'de', { numeric: true }));
  const g = L.reduce((a, b) => a + b.p, 0), here = L.filter(b => b.a).length;
  const sub = [today ? 'Heute' : '', dayNote(x), closed ? 'Ruhetag' : '', isoWeek(x) + '. Woche'].filter(Boolean).join(' · ');
  const entries = L.slice(); if (edit && edit.id === 'new') entries.push(null);
  const line = b => {
    if (edit && ((edit.id === 'new' && b === null) || (b && String(b.id) === edit.id))) return editRow(b);
    const src = b.s === 'Online' ? 'online' : b.s === 'Anfrage' ? 'Anfrage' : '';
    return `<tr class="ln${b.a ? ' arr' : ''}" tabindex="0" data-e="${esc(b.id)}"><td>${esc(b.t)}${b.a ? '<span class="da">da</span>' : ''}</td><td${isRoom(b.tb) ? ' class="rm"' : ''}>${esc(tbText(b))}</td><td>${esc(b.n)}</td><td class="c">${b.p}</td><td>${esc(b.ph || '')}</td><td>${esc(b.msg || '')}${src ? `<span class="src">${src}</span>` : ''}</td></tr>`;
  };
  const rows = entries.map(line).join('') + (L.length || edit ? '' : `<tr class="empty"><td colspan="6">${closed ? 'Ruhetag. ' : ''}Noch keine Reservierungen für diesen Tag.</td></tr>`) + (edit && edit.id === 'new' ? '' : `<tr class="ln add" tabindex="0" data-new="1"><td colspan="6">+ Reservierung eintragen</td></tr>`);
  $('leafL').innerHTML = `<div class="lhead"><div><div class="bdate">${WDL[x.getDay()]}, ${x.getDate()}. ${MON[x.getMonth()]} ${x.getFullYear()}</div><div class="bsub">${esc(sub)}</div><div class="kp"><div><b>${L.length}</b><span>Reservierungen</span></div><div><b>${g}</b><span>Gäste</span></div><div><b>${here}</b><span>schon da</span></div></div></div>${calHTML(x)}</div>
<div class="scroll"><table class="lines"><colgroup><col style="width:12%"><col style="width:14%"><col style="width:26%"><col style="width:8%"><col style="width:18%"><col style="width:22%"></colgroup><thead><tr><th>Zeit</th><th>Tisch</th><th>Name</th><th class="c">Pers.</th><th>Telefon</th><th>Notiz</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  $('leafR').innerHTML = '';
  if (edit) { const f = $(edit.focus || 'e-t'); if (f) { f.focus(); edit.focus = null; } }
}
function editRow(b) {
  const v = b ? { t: b.t, tb: tbText(b), n: b.n === 'Gast' ? '' : b.n, p: b.p, ph: b.ph || '', msg: b.msg || '' } : { t: '', tb: '', n: '', p: '', ph: '', msg: '' };
  return `<tr class="edit"><td><input id="e-t" inputmode="numeric" placeholder="18:30" value="${esc(v.t)}" aria-label="Uhrzeit"></td><td><input id="e-tb" list="tnames" placeholder="automatisch" value="${esc(v.tb)}" aria-label="Tisch"></td><td><input id="e-n" placeholder="Name" value="${esc(v.n)}" aria-label="Name"></td><td><input id="e-p" inputmode="numeric" placeholder="2" value="${esc(v.p)}" aria-label="Personen"></td><td><input id="e-ph" type="tel" placeholder="Telefon" value="${esc(v.ph)}" aria-label="Telefon"></td><td><input id="e-msg" placeholder="Notiz" value="${esc(v.msg)}" aria-label="Notiz"></td></tr>
<tr class="edit2"><td colspan="6"><div class="eact"><button type="button" class="bbtn pri" id="e-save">${b ? 'Speichern' : 'Eintragen'}</button>${b ? `<button type="button" class="bbtn" id="e-arr">${b.a ? 'Doch nicht da' : 'Ist da'}</button><button type="button" class="bbtn" id="e-del">Streichen</button>` : ''}<button type="button" class="bbtn" id="e-cancel">Abbrechen</button><span id="e-info">Tisch leer lassen: wird automatisch vergeben.</span></div></td></tr>`;
}
const nid = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const openEdit = (id) => { edit = { id, force: false, focus: id === 'new' ? 'e-t' : 'e-n' }; renderBook(true); };
const closeEdit = () => { edit = null; render(); };
function saveEdit() {
  const info = $('e-info'), say = m => { info.textContent = m; };
  const t = normT($('e-t').value); if (!t) { say('Bitte eine Uhrzeit eintragen, z. B. 18:30.'); $('e-t').focus(); return; }
  const n = $('e-n').value.trim(); if (!n) { say('Bitte einen Namen eintragen.'); $('e-n').focus(); return; }
  const p = Math.max(1, Math.min(200, parseInt($('e-p').value, 10) || 2)), raw = $('e-tb').value.trim();
  const old = edit.id === 'new' ? null : S.b.find(b => String(b.id) === edit.id), skip = old ? old.id : null;
  // „4 + 5“ belegt mehrere Tische
  const teile = raw.split(/[+,&]/).map(parseUnit), viele = teile.length > 1 && teile.every(Boolean) ? [...new Set(teile)] : [];
  let tb = viele[0] || parseUnit(raw), tx = ''; const tm = viele.slice(1);
  if (raw && !tb) tx = raw;
  if (!raw) { const f = fitTables(bday, t, p, skip)[0]; tb = f ? f.id : ''; }
  const bel = tb && [tb, ...tm].find(u => busy(bday, u, t, skip));
  if (bel && !edit.force) { edit.force = true; say(`${unitName(bel)} ist um ${t} Uhr schon belegt. Nochmal tippen, um trotzdem einzutragen.`); $('e-save').textContent = 'Trotzdem eintragen'; return; }
  const vals = { t, p, tb, tm, tx, n, ph: $('e-ph').value.trim(), msg: $('e-msg').value.trim() };
  let o; if (old) { o = Object.assign(old, vals); } else { o = { id: nid(), d: bday, s: 'Buch', a: false, ...vals }; S.b.push(o); }
  put('bookings', o); edit = null; render();
  toast(`${old ? 'Geändert' : 'Eingetragen'}: ${n}, ${t} Uhr${tb ? ', ' + namesOf([tb, ...tm]) : tx ? ', ' + tx : ''}`);
}
const goDay = d => { bday = d; edit = null; needDay(d); render(); };
const shift = n => { const x = new Date(bday + 'T12:00'); x.setDate(x.getDate() + n); goDay(ymd(x)); };
$('bprev').onclick = () => shift(-1); $('bnext').onclick = () => shift(1); $('btoday').onclick = () => goDay(ymd(new Date()));
$('bfs').onclick = () => { try { const d = document, r = d.fullscreenElement ? d.exitFullscreen() : d.documentElement.requestFullscreen(); r && r.catch && r.catch(() => toast('Vollbild ist hier nicht erlaubt.')); } catch (e) { toast('Vollbild ist hier nicht erlaubt.'); } };
$('book').addEventListener('click', e => {
  const c = e.target.closest('[data-cal]'); if (c) { goDay(c.dataset.cal); return; }
  const id = e.target.id;
  if (id === 'e-save') return saveEdit();
  if (id === 'e-cancel') return closeEdit();
  if (id === 'e-arr') { const b = S.b.find(b => String(b.id) === edit.id); if (b) { b.a = !b.a; put('bookings', b); } return closeEdit(); }
  if (id === 'e-del') { const b = S.b.find(b => String(b.id) === edit.id); if (b) { S.b = S.b.filter(x => x !== b); drop('bookings', String(b.id)); undo = () => { S.b.push(b); put('bookings', b); render(); }; toast(`Gestrichen: ${b.n}, ${b.t} Uhr. Hier tippen zum Rückgängigmachen.`); } return closeEdit(); }
  if (edit) return;
  const r = e.target.closest('tr.ln'); if (!r) return;
  openEdit(r.dataset.e || 'new');
});
$('book').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.closest('tr.edit')) { e.preventDefault(); saveEdit(); return; }
  if (e.key === 'Escape' && edit) { closeEdit(); return; }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr.ln')) { e.preventDefault(); e.target.click(); }
});
let tx0 = null, ty0 = 0;
$('book').addEventListener('touchstart', e => { if (edit || e.touches.length !== 1) { tx0 = null; return; } tx0 = e.touches[0].clientX; ty0 = e.touches[0].clientY; }, { passive: true });
$('book').addEventListener('touchend', e => { if (tx0 === null) return; const t = e.changedTouches[0], dx = t.clientX - tx0, dy = t.clientY - ty0; tx0 = null; if (Math.abs(dx) > 80 && Math.abs(dy) < 60) shift(dx < 0 ? 1 : -1); }, { passive: true });

// ---- Anfragen ----
const fmtD = d => { const x = new Date(d + 'T12:00'); return WD[x.getDay()] + ', ' + x.getDate() + '.' + (x.getMonth() + 1) + '.'; };
const ago = c => { const m = Math.round((Date.now() - c) / 60000); return m < 1 ? 'gerade eben' : m < 60 ? 'vor ' + m + ' Min.' : m < 1440 ? 'vor ' + Math.round(m / 60) + ' Std.' : 'vor ' + Math.round(m / 1440) + ' Tagen'; };
const unitsAll = () => core.wholeUnits().concat(TABLES.filter(tablesOk).map(x => x.id));
function suggest(r) {
  const fr = u => !busy(r.d, u, r.t);
  if (isRoom(r.wish) || r.p > maxSeats()) {
    const c = [r.wish, ...core.wholeUnits().filter(u => !RN[u.slice(5)].only)].filter((u, i, a) => isRoom(u) && a.indexOf(u) === i);
    const w = c.find(u => r.p <= seats(u) && fr(u)); if (w) return [w];
  }
  const one = fitTables(r.d, r.t, r.p)[0]; if (one) return [one.id];
  for (const room of ROOMS.filter(x => !x.only && !x.off)) {
    const c = TABLES.filter(x => x.r === room.id && tablesOk(x) && fr(x.id)).sort((a, b) => seats(b.id) - seats(a.id)); const out = []; let s = 0;
    for (const x of c) { if (s >= r.p) break; out.push(x.id); s += seats(x.id); }
    if (s >= r.p) return out;
  }
  return [];
}
function reqCard(r) {
  const head = `<div class="pax">${r.p} PAX</div><h3>${esc(r.occ)} · ${esc(r.n)}</h3><div>${fmtD(r.d)}, ${esc(r.t)} Uhr · Wunsch: ${r.wish === 'tisch' ? 'Tische' : esc(RN[r.wish.slice(5)].name)}</div><div>Tel. ${esc(r.ph || '–')}${r.em ? ' · ' + esc(r.em) : ''}</div>${r.msg ? `<q>${esc(r.msg)}</q>` : ''}<div class="note">eingegangen ${ago(r.c)}</div>`;
  if (r.st !== 'offen') return `<div class="card done">${head}<p><b>${r.st === 'angenommen' ? 'Angenommen' : 'Abgelehnt'}</b>${r.st === 'angenommen' ? ': ' + esc((r.units || []).map(unitName).join(', ')) : ''}${r.why ? `<br>${r.em ? 'Nachricht an den Gast' : 'Notiz'}: ${esc(r.why)}` : ''}</p><button type="button" class="link" data-reo="${esc(r.id)}">Rückgängig</button></div>`;
  const sg = suggest(r), sum = sg.reduce((a, u) => a + seats(u), 0);
  const box = u => { const b = busy(r.d, u, r.t); return `<label class="u"><input type="checkbox" data-u="${esc(u)}" data-r="${esc(r.id)}"${sg.includes(u) ? ' checked' : ''}${b ? ' disabled' : ''}>${esc(unitName(u))} · ${seats(u)}${b ? ' (belegt)' : ''}</label>`; };
  return `<div class="card">${head}
<h3>Platz zuweisen</h3>
<div id="sum-${esc(r.id)}">${sg.length ? 'Vorschlag: ' + esc(sg.map(unitName).join(', ')) + ` · ${sum} Plätze für ${r.p} Personen` : 'Kein passender freier Platz gefunden. Bitte unten selbst wählen oder ablehnen.'}</div>
<details data-r="${esc(r.id)}"><summary>Andere Plätze wählen</summary><div class="units">${unitsAll().map(box).join('')}</div></details>
<label for="why-${esc(r.id)}">${r.em ? 'Nachricht an den Gast (optional, steht in der Mail)' : 'Notiz zur Antwort (optional)'}</label><input id="why-${esc(r.id)}" placeholder="${r.em ? 'z. B. Buffet ab 19 Uhr ist möglich' : 'z. B. telefonisch zugesagt'}">
<p class="note">${r.em ? 'Beim Annehmen oder Ablehnen bekommt der Gast automatisch eine Mail an ' + esc(r.em) + '.' : 'Der Gast hat keine E-Mail angegeben. Bitte anrufen.'}</p>
<p class="ok warn" id="er-${esc(r.id)}" hidden></p>
<div class="row"><button type="button" class="btn pri" data-acc="${esc(r.id)}">Annehmen</button><button type="button" class="btn" data-rej="${esc(r.id)}">Ablehnen</button></div></div>`;
}
function renderReq() {
  const open = S.r.filter(r => r.st === 'offen').sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t));
  $('badge').textContent = open.length || '';
  const w = $('wid'); w.hidden = !open.length;
  if (open.length) { const r = open[0]; w.innerHTML = `<b>${open.length} ${open.length === 1 ? 'offene Anfrage' : 'offene Anfragen'}</b><br>Nächste: ${fmtD(r.d)} ${esc(r.t)} Uhr · ${r.p} PAX · ${esc(r.occ)} · jetzt prüfen →`; }
  const keep = {}, chk = {}, opn = new Set(), foc = document.activeElement && document.activeElement.id;
  document.querySelectorAll('#open input[id^="why-"]').forEach(i => keep[i.id] = i.value);
  document.querySelectorAll('#open input[data-u]').forEach(i => chk[i.dataset.r + '|' + i.dataset.u] = i.checked);
  document.querySelectorAll('#open details[open]').forEach(d => opn.add(d.dataset.r));
  $('open').innerHTML = open.length ? open.map(reqCard).join('') : '<p>Keine offenen Anfragen.</p>';
  const touched = new Set();
  document.querySelectorAll('#open input[data-u]').forEach(i => { const k = i.dataset.r + '|' + i.dataset.u; if (k in chk && !i.disabled && i.checked !== chk[k]) { i.checked = chk[k]; touched.add(i.dataset.r); } });
  document.querySelectorAll('#open details').forEach(d => { if (opn.has(d.dataset.r)) d.open = true; });
  Object.keys(keep).forEach(id => { if ($(id)) $(id).value = keep[id]; });
  touched.forEach(updSum);
  if (foc && $(foc) && document.activeElement !== $(foc)) $(foc).focus();
  const done = S.r.filter(r => r.st !== 'offen').sort((a, b) => (b.dc || 0) - (a.dc || 0));
  $('closed').innerHTML = done.length ? done.map(reqCard).join('') : '<p class="note">Noch nichts erledigt.</p>';
}
const checkedUnits = id => [...document.querySelectorAll(`input[data-r="${CSS.escape(id)}"]:checked`)].map(i => i.dataset.u);
function accept(id) {
  const r = S.r.find(r => r.id === id); if (!r) return;
  const us = checkedUnits(id), er = $('er-' + id);
  if (!us.length) { er.hidden = false; er.textContent = 'Bitte mindestens einen Platz wählen.'; return; }
  const bad = us.filter(u => busy(r.d, u, r.t)); if (bad.length) { er.hidden = false; er.textContent = bad.map(unitName).join(', ') + ' ist inzwischen belegt.'; return; }
  let left = r.p; const ids = [];
  us.forEach((u, i) => { const p = i === us.length - 1 ? Math.max(1, left) : Math.max(1, Math.min(left, seats(u))); left -= p; const bid = nid() + i, o = { id: bid, d: r.d, t: r.t, p, n: r.n, ph: r.ph, em: r.em || '', msg: r.occ + (r.msg ? ': ' + r.msg : ''), s: 'Anfrage', tb: u, tx: '', a: false }; S.b.push(o); put('bookings', o); ids.push(bid); });
  r.st = 'angenommen'; r.bids = ids; r.units = us; r.why = $('why-' + id).value.trim(); r.dc = Date.now(); put('requests', r, 'answered'); render();
}
function updSum(rid) {
  const r = S.r.find(r => r.id === rid); if (!r || !$('sum-' + r.id)) return;
  const us = checkedUnits(r.id), s = us.reduce((a, u) => a + seats(u), 0);
  $('sum-' + r.id).textContent = us.length ? 'Gewählt: ' + us.map(unitName).join(', ') + ` · ${s} Plätze für ${r.p} Personen` + (s < r.p ? ' (zu wenig Plätze)' : '') : 'Nichts gewählt.';
}
document.addEventListener('change', e => { const i = e.target; if (i.dataset && i.dataset.r && i.dataset.u) updSum(i.dataset.r); });

// ---- Einstellungen ----
const sid = id => 'st-' + id.replace(/\W/g, '_');
const drawCfg = () => {
  $('seats').innerHTML = ROOMS.map(r => `<label>${esc(r.name)}</label><div class="seats">` + (r.whole ? `<label>${r.only ? 'Max. Personen' : 'Komplett max.'}<input type="number" min="0" max="500" id="${sid(unitOf(r.id))}" value="${seats(unitOf(r.id))}"></label>` : '') + TABLES.filter(x => x.r === r.id && !x.fix).map(x => `<label>Tisch ${esc(x.id)}<input type="number" min="0" max="200" id="${sid(x.id)}" value="${seats(x.id)}"></label>`).join('') + '</div>').join('') + '<p class="note">Sitzplätze pro Tisch, 0 = nicht reservierbar.</p>';
  $('rq').value = C.reqMin; $('nmail').value = C.mail || '';
  $('hrs').innerHTML = ORD.map(w => { const h = C.h[w]; return `<div class="hrs"><input type="checkbox" id="o${w}" aria-label="${WD[w]} geöffnet"${h[0] ? ' checked' : ''}><b>${WD[w]}</b><input type="time" step="1800" id="a${w}" value="${h[1]}" aria-label="${WD[w]} von"${h[0] ? '' : ' disabled'}><input type="time" step="1800" id="z${w}" value="${h[2]}" aria-label="${WD[w]} letzte Reservierung"${h[0] ? '' : ' disabled'}></div>`; }).join('');
  const own = role === 'owner';
  $('f3').querySelectorAll('input,button').forEach(i => { if (!own) i.disabled = true; });
  $('edstart').hidden = !own;
  $('staffnote').hidden = own; $('team').hidden = !own;
  $('tnames').innerHTML = ROOMS.filter(r => r.whole).map(r => r.name).concat(TABLES.filter(x => x.fix || seats(x.id) > 0).map(x => x.id)).map(v => `<option value="${esc(v)}">`).join('');
};
$('hrs').addEventListener('change', e => { const m = e.target.id.match(/^o(\d)$/); if (m) { $('a' + m[1]).disabled = $('z' + m[1]).disabled = !e.target.checked; } });
const snap = t => hm(Math.round(min(t || '00:00') / 30) * 30);
$('f3').addEventListener('submit', e => {
  e.preventDefault(); if (role !== 'owner') return;
  const h = {}; ORD.forEach(w => { let a = snap($('a' + w).value), z = snap($('z' + w).value); if (min(z) < min(a)) [a, z] = [z, a]; h[w] = [$('o' + w).checked ? 1 : 0, a, z]; });
  const st = {}; Object.keys(cleanCfg(null, LAY).seats).forEach(k => { const el = $(sid(k)); st[k] = el ? Math.max(0, Math.min(500, +el.value || 0)) : 0; });
  C = cleanCfg({ h, seats: st, reqMin: +$('rq').value || 15, mail: $('nmail').value }, LAY); rebuild(); putCfg();
  if (!slotsFor(day).length) day = firstOpen();
  drawCfg(); render(); $('saved').hidden = false; setTimeout(() => $('saved').hidden = true, 3000);
});
$('f2').addEventListener('submit', e => {
  e.preventDefault();
  const t = $('t2').value, p = Math.max(1, +$('p2').value || 1); let tb = $('tb2').value; const err = $('err2');
  if (!t) { err.hidden = false; err.textContent = 'An diesem Tag ist geschlossen. Im Reservierungsbuch kannst du trotzdem eintragen.'; return; }
  if (tb) {
    if (busy(day, tb, t)) { err.hidden = false; err.textContent = `${unitName(tb)} ist um ${t} Uhr schon belegt.`; return; }
    if (seats(tb) < p) { err.hidden = false; err.textContent = `${unitName(tb)} hat nur Platz für ${seats(tb)}. Trotzdem eingetragen, ggf. Stühle dazustellen.`; } else err.hidden = true;
  } else { const f = fitTables(day, t, p)[0]; if (!f) { err.hidden = false; err.textContent = `Um ${t} Uhr ist kein passender Tisch für ${p} Personen frei.`; return; } tb = f.id; err.hidden = true; }
  const o = { id: nid(), d: day, t, p, n: $('n2').value.trim() || 'Gast', ph: '', msg: '', s: $('s2').value, tb, tx: '', a: false }; S.b.push(o); put('bookings', o);
  at = t; sel = tb; rm = roomOf(tb); $('n2').value = ''; $('tb2').value = ''; render();
});

// ---- Raumplan bearbeiten (nur Inhaber) ----
let ed = null, drag = null; // ed = { lay: Arbeitskopie, sel: gewählter Tisch }
const GRID = 10, PW = 1180, PH = 960, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), snapG = v => Math.round(v / GRID) * GRID;
['#wid', '#days2', '#at', '#kpi', '#edstart', '.legend', '#plannote', '#tinfo', '#list', '#f2'].forEach(q => { const el = $('vChef').querySelector(q); el.classList.add('noed'); if (['days2', 'at', 'list', 'f2'].includes(el.id)) el.previousElementSibling.classList.add('noed'); });
const edRoom = () => ed.lay.rooms.find(r => r.id === rm);
function edStart() {
  ed = { lay: JSON.parse(JSON.stringify(LAY)), sel: null };
  stopMove(); ed.lay.tables.forEach(t => { t.o = t.id; if (!t.fix) t.s = seats(t.id); }); // o = Nummer vor dem Bearbeiten
  ed.lay.rooms.forEach(r => { if (r.whole) r.cap = seats(unitOf(r.id)); });
  sel = null; $('vChef').classList.add('editing'); render(); edPanel();
}
function edStop() { ed = null; drag = null; $('vChef').classList.remove('editing'); $('ed').hidden = $('edbar').hidden = true; render(); }
function drawEd() {
  const room = edRoom(); let out = '';
  if (room && room.only) out = `<rect x="60" y="300" width="1060" height="220" rx="14" fill="var(--tab)"/><text x="590" y="380">${esc(room.name)}</text><text class="sub" x="590" y="440">wird nur komplett gebucht · bis ${room.cap || 0} Personen</text>`;
  else ed.lay.tables.map((t, i) => [t, i]).sort((a, b) => (a[0] === ed.sel) - (b[0] === ed.sel)).forEach(([t, i]) => { // gewählter Tisch liegt oben
    if (t.r !== rm) return;
    const on = ed.sel === t, cx = t.x + t.w / 2, cy = t.y + t.h / 2, two = t.h >= 70 && t.w >= 120, sub = t.fix ? 'Stammtisch' : t.s ? t.s + ' Pers.' : 'kein Tisch';
    out += `<g data-i="${i}" tabindex="0" role="button" aria-label="Tisch ${esc(t.id)}">${t.fix ? '' : chairs(t, t.s, 'var(--tab)', on ? 'var(--ink)' : 'var(--chair)')}<rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}" rx="${rxOf(t)}" fill="${t.fix ? 'var(--mid)' : t.s ? 'var(--tab)' : 'transparent'}" stroke="${on ? 'var(--ink)' : t.fix ? 'none' : t.s ? 'var(--chair)' : 'currentColor'}" stroke-width="${on ? 6 : 2}" stroke-dasharray="${!on && !t.s && !t.fix ? '8 6' : ''}"/><text x="${cx}" y="${two ? cy - 14 : cy}" fill="${t.fix ? '#fff' : 'currentColor'}">${esc(t.id)}</text>${two ? `<text class="sub" x="${cx}" y="${cy + 20}" fill="${t.fix ? '#fff' : 'currentColor'}">${sub}</text>` : ''}</g>`;
  });
  if (ed.sel && ed.sel.r === rm && !(room && room.only)) { const t = ed.sel; out += `<circle data-h="1" cx="${t.x + t.w}" cy="${t.y + t.h}" r="26" fill="var(--ink)" stroke="var(--bg)" stroke-width="5" style="cursor:nwse-resize"/>`; }
  $('plan').innerHTML = out;
}
function edPanel() {
  if (!ed) return;
  const room = edRoom(), t = ed.sel && ed.sel.r === rm ? ed.sel : null, ck = (id, on, txt) => `<label class="ck"><input type="checkbox" id="${id}"${on ? ' checked' : ''}>${txt}</label>`;
  $('edbar').hidden = false; $('ed').hidden = false;
  // Leiste über dem Plan: neuer Tisch, gewählter Tisch, Speichern
  $('edbar').innerHTML = `<div class="edrow">${room.only ? '<span class="edl">Dieser Raum wird nur komplett gebucht.</span>' : `<span class="edl">Neuer Tisch für</span>${[2, 4, 6, 8].map(n => `<button type="button" class="bbtn add"${n === 4 ? ' id="et-add"' : ''} data-add="${n}" aria-label="Neuer Tisch für ${n} Personen">+ ${n}</button>`).join('')}<span class="edl opt">Personen</span>`}<span class="grow"></span><button type="button" class="bbtn" id="ed-cancel">Abbrechen</button><button type="button" class="bbtn pri" id="ed-save">Speichern</button></div>
<div class="edrow sel">${t ? `<label class="edname">Tisch<input id="et-id" maxlength="12" value="${esc(t.id)}" aria-label="Nummer oder Name des Tisches"></label>
<div class="step"><button type="button" class="bbtn" id="et-minus" aria-label="Eine Person weniger"${t.fix ? ' disabled' : ''}>−</button><input id="et-s" type="number" inputmode="numeric" min="0" max="200" value="${t.s}" aria-label="Personen an diesem Tisch"${t.fix ? ' disabled' : ''}><button type="button" class="bbtn" id="et-plus" aria-label="Eine Person mehr"${t.fix ? ' disabled' : ''}>+</button><span class="edl">Pers.</span></div>
<button type="button" class="bbtn" id="et-shape" aria-label="Form des Tisches ändern">${t.sh === 'r' ? 'Rund' : 'Eckig'}</button><span class="grow"></span><button type="button" class="bbtn" id="et-copy">Kopieren</button><button type="button" class="bbtn" id="et-del">Löschen</button>` : `<span class="edl hint">${room.only ? 'Unten bei „Raum“ lässt sich das ändern.' : 'Tisch antippen und ziehen, um ihn zu verschieben. Am schwarzen Punkt ziehen ändert die Größe.'}</span>`}</div>
<p class="ok warn" id="ed-err" role="alert" hidden></p>`;
  $('ed').innerHTML = `${t ? `<div class="box"><h3>Gewählter Tisch</h3>${ck('et-fix', t.fix, 'Stammtisch: wird grau angezeigt und nie reserviert')}<p class="note">0 Personen = nicht reservierbar, z. B. für die Theke.</p></div>` : ''}
<div class="box"><h3>Raum</h3><div class="f"><label>Name<input id="er-name" maxlength="40" value="${esc(room.name)}"></label>${room.whole ? `<label>Personen im ganzen Raum<input id="er-cap" type="number" min="0" max="500" value="${room.cap || 0}"></label>` : ''}</div>
${ck('er-whole', room.whole, 'Der ganze Raum kann gebucht werden, z. B. für Feiern')}${room.whole ? ck('er-req', room.req, 'Buchung des ganzen Raums läuft als Anfrage, die ihr annehmt') + ck('er-only', room.only, 'Nur komplett buchbar, keine einzelnen Tische (z. B. Kegelbahn)') : ''}
${room.only && ed.lay.tables.some(x => x.r === rm) ? '<p class="note">Die Tische dieses Raums werden beim Speichern entfernt.</p>' : ''}
${ck('er-off', room.off, 'Online nicht buchbar: nur ihr tragt hier Reservierungen ein (z. B. Biergarten im Winter)')}
<div class="copy"><button type="button" class="bbtn" id="er-add">+ Raum</button>${room.art === 'kegel' ? '<button type="button" class="bbtn" id="er-bier">Durch Biergarten ersetzen (10 Tische)</button>' : ed.lay.rooms.some(r => r.name === 'Biergarten') ? '' : '<button type="button" class="bbtn" id="er-bier">+ Biergarten (10 Tische)</button>'}${ed.lay.rooms.length > 1 ? '<button type="button" class="bbtn" id="er-del">Raum löschen</button>' : ''}</div></div>
<div class="box"><h3>Fertigen Plan laden</h3><p class="note">Ersetzt alle Räume und Tische durch eine Vorlage. Danach lässt sich alles anpassen. Übernommen wird erst mit „Speichern“.</p>
<div class="copy"><button type="button" class="bbtn" data-tpl="sportheim">Sportheim: Wirtschaft, Nebenzimmer, Biergarten</button><button type="button" class="bbtn" data-tpl="standard">Standard: ein Raum, zehn Tische</button></div></div>`;
}
const edNewId = () => {
  // Im Raum mit B1, B2 … geht es mit B11 weiter, sonst mit der nächsten freien Zahl
  const pre = ed.lay.tables.filter(t => t.r === rm).map(t => (/^([A-Za-z]+)\d+$/.exec(t.id) || [])[1]);
  if (rm.startsWith('B') && pre.length && pre[0] && pre.every(p => p === pre[0])) return edIds(pre[0], 1)[0];
  const used = new Set(ed.lay.tables.map(t => t.id.toLowerCase())); let n = Math.max(0, ...ed.lay.tables.map(t => /^\d+$/.test(t.id) ? +t.id : 0)) + 1; while (used.has(String(n))) n++; return String(n); };
const edIds = (pre, k) => { const used = new Set(ed.lay.tables.map(t => t.id.toLowerCase())), out = []; for (let n = 1; out.length < k; n++) if (!used.has((pre + n).toLowerCase())) out.push(pre + n); return out; };
function edBier(room) {
  const old = room.art === 'kegel' ? room : null, n = old ? S.b.filter(b => b.tb === unitOf(old.id) && b.d >= ymd(new Date())).length : 0;
  if (old && !confirm(`„${old.name}“ durch einen Biergarten mit 10 Tischen ersetzen? Die anderen Räume bleiben, wie sie sind.` + (n ? ` Achtung: Für „${old.name}“ gibt es noch ${n} Reservierung${n > 1 ? 'en' : ''}. Sie bleiben im Buch, brauchen aber einen neuen Tisch.` : ''))) return;
  let id = 'B', i = 1; while (ed.lay.rooms.some(r => r.id === id)) id = 'B' + i++;
  const g = biergarten(id, edIds('B', 10));
  if (old) { ed.lay.tables = ed.lay.tables.filter(t => t.r !== old.id); ed.lay.rooms[ed.lay.rooms.indexOf(old)] = g.room; } else ed.lay.rooms.push(g.room);
  ed.lay.tables.push(...g.tables); rm = id; ed.sel = null; render(); edPanel(); $('plan').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
const edFree = (w, h) => { const L = ed.lay.tables.filter(t => t.r === rm); for (let y = 40; y + h <= PH; y += 20) for (let x = 40; x + w <= PW; x += 20) if (!L.some(t => x < t.x + t.w + 20 && x + w + 20 > t.x && y < t.y + t.h + 20 && y + h + 20 > t.y)) return [x, y]; return [40, 40]; };
const ADDW = { 2: 110, 4: 180, 6: 250, 8: 320 };
function edAdd(src, n = 4) {
  const w = src ? src.w : ADDW[n] || 180, h = src ? src.h : 100, [x, y] = edFree(w, h);
  const t = { id: edNewId(), r: rm, x, y, w, h, s: src ? src.s : n, ...(src && src.sh ? { sh: src.sh } : {}) }; ed.lay.tables.push(t); ed.sel = t; render(); edPanel();
}
const edInput = e => {
  if (!ed) return; const id = e.target.id, v = e.target.value, t = ed.sel, room = edRoom(), n = Math.round(+v) || 0;
  if (id === 'et-id' && t) t.id = v.slice(0, 12);
  if (id === 'et-s' && t) t.s = clamp(n, 0, 200);
  if (id === 'er-name') room.name = v.slice(0, 40);
  if (id === 'er-cap') room.cap = clamp(n, 0, 500);
  if (e.target.type !== 'checkbox') render();
};
const edChange = e => {
  if (!ed || e.target.type !== 'checkbox') return; const id = e.target.id, on = e.target.checked, t = ed.sel, room = edRoom();
  if (id === 'et-fix' && t) { if (on) { t.fix = 1; t.s = 0; } else { delete t.fix; t.s = 4; } }
  if (id === 'er-whole') { if (on) { room.whole = 1; room.cap = room.cap || 20; room.req = 1; } else { delete room.whole; delete room.req; delete room.only; delete room.cap; } }
  if (id === 'er-off') { if (on) room.off = 1; else delete room.off; }
  if (id === 'er-req') { if (on) room.req = 1; else delete room.req; }
  if (id === 'er-only') { if (on) { room.only = 1; ed.sel = null; } else delete room.only; }
  render(); edPanel();
};
const edClick = e => {
  if (!ed) return; const id = e.target.id, room = edRoom(), add = e.target.closest('[data-add]');
  if (add) edAdd(null, +add.dataset.add);
  const tpl = e.target.closest('[data-tpl]');
  if (tpl && LAYOUTS[tpl.dataset.tpl] && confirm('Alle Räume und Tische durch diese Vorlage ersetzen?')) { ed.lay = JSON.parse(JSON.stringify(cleanLayout(LAYOUTS[tpl.dataset.tpl]))); ed.sel = null; rm = ed.lay.rooms[0].id; render(); edPanel(); scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if ((id === 'et-minus' || id === 'et-plus') && ed.sel && !ed.sel.fix) { ed.sel.s = clamp(ed.sel.s + (id === 'et-plus' ? 1 : -1), 0, 200); $('et-s').value = ed.sel.s; render(); }
  if (id === 'et-shape' && ed.sel) { if (ed.sel.sh === 'r') delete ed.sel.sh; else ed.sel.sh = 'r'; render(); edPanel(); }
  if (id === 'et-copy' && ed.sel) edAdd(ed.sel);
  if (id === 'et-del' && ed.sel) { ed.lay.tables = ed.lay.tables.filter(t => t !== ed.sel); ed.sel = null; render(); edPanel(); }
  if (id === 'er-add') { let n = 1; while (ed.lay.rooms.some(r => r.id === 'R' + n)) n++; ed.lay.rooms.push({ id: 'R' + n, name: 'Neuer Raum' }); rm = 'R' + n; ed.sel = null; render(); edPanel(); $('er-name').select(); }
  if (id === 'er-bier') edBier(room);
  if (id === 'er-del' && ed.lay.rooms.length > 1) { if (!confirm(`Raum „${room.name}“ mit allen Tischen aus dem Plan löschen?`)) return; ed.lay.tables = ed.lay.tables.filter(t => t.r !== rm); ed.lay.rooms = ed.lay.rooms.filter(r => r !== room); rm = ed.lay.rooms[0].id; ed.sel = null; render(); edPanel(); }
  if (id === 'ed-cancel') edStop();
  if (id === 'ed-save') edSave();
};
['ed', 'edbar'].forEach(k => { $(k).addEventListener('input', edInput); $(k).addEventListener('change', edChange); $(k).addEventListener('click', edClick); });
function edSave() {
  const err = m => { const el = $('ed-err'); el.hidden = false; el.textContent = m; };
  const d = JSON.parse(JSON.stringify(ed.lay));
  d.tables = d.tables.filter(t => !(d.rooms.find(r => r.id === t.r) || {}).only);
  d.tables.forEach(t => { t.id = String(t.id).trim(); if (t.fix) t.s = 0; });
  d.rooms.forEach(r => { r.name = r.name.trim(); });
  if (d.rooms.some(r => !r.name)) return err('Jeder Raum braucht einen Namen.');
  if (d.tables.some(t => !t.id)) return err('Jeder Tisch braucht eine Nummer oder einen Namen.');
  const ids = d.tables.map(t => t.id.toLowerCase()), dup = ids.find((x, i) => ids.indexOf(x) !== i);
  if (dup) return err(`Die Tischnummer „${dup}“ gibt es doppelt. Jede Nummer darf nur einmal vorkommen, auch über mehrere Räume.`);
  const L = cleanLayout(d);
  if (!L || L.tables.length !== d.tables.length || L.rooms.length !== d.rooms.length) return err('Bitte die Namen prüfen: Punkt, Schrägstrich, Stern und eckige Klammern sind nicht erlaubt.');
  if (!L.tables.some(t => t.s > 0 && !t.fix) && !L.rooms.some(r => r.whole && r.cap > 0)) return err('Es braucht mindestens einen reservierbaren Tisch oder Raum.');
  const st = {}; L.tables.forEach(t => { st[t.id] = t.s; }); L.rooms.forEach(r => { if (r.whole) st[unitOf(r.id)] = r.cap; });
  const neu = Object.fromEntries(d.tables.filter(t => t.o && t.o !== t.id).map(t => [t.o, t.id])), zieht = S.b.filter(b => unitsOf(b).some(u => neu[u]));
  LAY = L; C = cleanCfg({ ...C, seats: st }, LAY);
  saveTenant({ layout: LAY, cfg: C });
  ed = null; drag = null; $('vChef').classList.remove('editing'); $('ed').hidden = $('edbar').hidden = true; rebuild(); zieht.forEach(b => { b.tb = neu[b.tb] || b.tb; b.tm = (b.tm || []).map(u => neu[u] || u); put('bookings', b); }); drawCfg(); render(); toast('Raumplan gespeichert.');
}
$('edstart').onclick = edStart;
const svgPt = e => new DOMPoint(e.clientX, e.clientY).matrixTransform($('plan').getScreenCTM().inverse());
$('plan').addEventListener('pointerdown', e => {
  if (!ed) return; const h = e.target.closest('[data-h]'), g = e.target.closest('[data-i]');
  if (!g && !h) { if (ed.sel) { ed.sel = null; drawEd(); edPanel(); } return; }
  const t = h ? ed.sel : ed.lay.tables[+g.dataset.i]; if (!t) return;
  const p = svgPt(e), changed = ed.sel !== t; ed.sel = t;
  drag = { t, size: !!h, dx: p.x - t.x, dy: p.y - t.y, ox: p.x, oy: p.y, w: t.w, h: t.h };
  try { $('plan').setPointerCapture(e.pointerId); } catch (x) {}
  e.preventDefault(); drawEd(); if (changed) edPanel();
});
$('plan').addEventListener('pointermove', e => {
  if (!ed || !drag) return; const p = svgPt(e), t = drag.t;
  if (drag.size) { t.w = clamp(snapG(drag.w + p.x - drag.ox), 40, PW - t.x); t.h = clamp(snapG(drag.h + p.y - drag.oy), 40, PH - t.y); }
  else { t.x = clamp(snapG(p.x - drag.dx), 0, PW - t.w); t.y = clamp(snapG(p.y - drag.dy), 0, PH - t.h); }
  drawEd();
});
const dragEnd = () => { drag = null; };
$('plan').addEventListener('pointerup', dragEnd); $('plan').addEventListener('pointercancel', dragEnd);

// ---- Klicks ----
document.addEventListener('click', e => {
  const q = s => e.target.closest(s);
  const d = q('[data-d]'), x = q('[data-x]'), a = q('[data-a]'), g = q('[data-tb]'), r = q('[data-rm]');
  const mb = q('[data-mv]');
  if (d) { stopMove(); day = d.dataset.d; at = at0(); render(); }
  if (a) { at = a.dataset.a; render(); }
  if (r) { rm = r.dataset.rm; sel = null; render(); if (ed) { ed.sel = null; edPanel(); } }
  if (mb) startMove(mb.dataset.mv);
  if (e.target.id === 'mv-x') { stopMove(); render(); }
  if (e.target.id === 'mv-ok') moveSave();
  if (g && mvB()) movePick(g.dataset.tb);
  else if (g) { sel = sel === g.dataset.tb ? null : g.dataset.tb; render(); }
  if (x) { const id = x.dataset.x, old = S.b.find(b => String(b.id) === id); S.b = S.b.filter(b => String(b.id) !== id); drop('bookings', id); render(); if (old) { undo = () => { S.b.push(old); put('bookings', old); render(); }; toast(`Storniert: ${old.n}, ${old.t} Uhr. Hier tippen zum Rückgängigmachen.`); } }
  const ac = q('[data-acc]'), rj = q('[data-rej]'), ro = q('[data-reo]');
  if (ac) accept(ac.dataset.acc);
  if (rj) { const r = S.r.find(r => r.id === rj.dataset.rej); if (r) { r.st = 'abgelehnt'; r.why = $('why-' + r.id).value.trim(); r.dc = Date.now(); put('requests', r, 'answered'); render(); } }
  if (ro) { const r = S.r.find(r => r.id === ro.dataset.reo); if (r) { const bs = (r.bids || []).map(String); S.b = S.b.filter(b => !bs.includes(String(b.id))); bs.forEach(id => drop('bookings', id)); r.st = 'offen'; r.bids = []; r.units = []; r.why = ''; r.dc = 0; put('requests', r); render(); } }
  if (e.target.id === 'here') { $('tb2').value = sel; $('t2').value = at; $('p2').value = Math.min(seats(sel), +$('p2').value || 2); $('n2').focus(); $('f2').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
});
$('plan').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { const g = e.target.closest('[data-tb]'); if (g) { e.preventDefault(); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); } } });
let tt, undo = null; const toast = m => { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; undo = null; }, 8000); };
$('toast').onclick = () => { $('toast').hidden = true; if (undo) { const u = undo; undo = null; u(); } };

const VIEWS = { '#buch': 'Buch', '#plan': 'Chef', '#anfragen': 'Req', '#einstellungen': 'Set' }, TITLE = { Buch: 'Reservierungsbuch', Chef: 'Tischplan', Req: 'Anfragen', Set: 'Einstellungen' };
function view() { const v = VIEWS[location.hash] || 'Buch'; Object.values(VIEWS).forEach(k => { $('v' + k).hidden = k !== v; $('t' + k).classList.toggle('on', k === v); }); document.body.classList.toggle('book', v === 'Buch'); $('h1').textContent = TITLE[v]; }
addEventListener('hashchange', view);
addEventListener('resize', () => { if (!edit && core && (VIEWS[location.hash] || 'Buch') === 'Buch') renderBook(); });

// ---- Anmeldung, Betrieb wählen ----
const show = id => ['vWait', 'vLogin', 'vTrial', 'vNewPw', 'vPick', 'app'].forEach(k => { $(k).hidden = k !== id; });
const rebuild = () => { core = makeCore(LAY, C, () => S.b); TABLES = core.TABLES; ROOMS = core.ROOMS; T = core.T; RN = core.RN; if (!ed && !RN[rm]) rm = ROOMS[0].id; };
const autherr = x => !navigator.onLine || /fetch|network/i.test(String(x && x.message)) ? 'Keine Verbindung. Bitte Internet prüfen.' : x && x.status === 429 ? 'Zu viele Versuche. Bitte kurz warten.' : x && /valid email|missing email/i.test(String(x.message)) ? 'Bitte eine gültige E-Mail-Adresse eingeben.' : x && (x.status === 400 || /invalid login/i.test(String(x.message))) ? 'E-Mail oder Passwort stimmt nicht.' : 'Anmeldung fehlgeschlagen.';
const signIn = async (email, password) => { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error; };
const APPURL = location.origin + '/app';
const lmsg = m => { $('lmsg').hidden = !m; $('lmsg').textContent = m || ''; };
$('fl').addEventListener('submit', async e => {
  e.preventDefault(); lmsg(''); $('lgo').disabled = true;
  try { await signIn($('lemail').value.trim(), $('lpw').value); } catch (x) { lmsg(autherr(x)); }
  $('lgo').disabled = false;
});
$('lforgot').onclick = async () => {
  const em = $('lemail').value.trim(); if (!em) { lmsg('Bitte oben zuerst die E-Mail-Adresse eintragen.'); $('lemail').focus(); return; }
  if (!reMail.test(em)) { lmsg('Bitte eine gültige E-Mail-Adresse eingeben.'); return; }
  const { error } = await sb.auth.resetPasswordForEmail(em, { redirectTo: APPURL });
  if (error && netErr(error)) { lmsg('Keine Verbindung. Bitte Internet prüfen.'); return; }
  lmsg('Falls es ein Konto mit dieser Adresse gibt, ist jetzt eine Mail mit einem Link zum Passwort unterwegs. Kommt keine Mail an, kann der Inhaber unter Einstellungen einen Passwort-Link erzeugen.');
};
let trialCode = '';
const pub = async (path, body) => { try { const r = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch (e) {} return r.ok ? { ok: true, ...j } : { ok: false, message: j.message || 'Das hat gerade nicht geklappt.' }; } catch (e) { return { ok: false, message: 'Keine Verbindung. Bitte Internet prüfen.' }; } };
$('tback').onclick = () => { show('vLogin'); };
$('ft').onsubmit = async e => {
  e.preventDefault(); const m = $('tmsg'); m.hidden = true; $('tgo').disabled = true;
  const email = $('temail').value.trim(), pw = $('tpw').value;
  const r = await pub('/trial', { code: trialCode, name: $('tbname').value.trim(), email, password: pw, website: $('twebsite').value });
  if (!r.ok) { m.textContent = r.message; m.hidden = false; $('tgo').disabled = false; return; }
  try { localStorage.setItem('rb-tenant', r.slug); } catch (x) {}
  try { await signIn(email, pw); $('ft').reset(); $('lcode').value = ''; }
  catch (x) { show('vLogin'); lmsg('Der Betrieb ist angelegt. Bitte jetzt mit E-Mail und Passwort anmelden.'); }
  $('tgo').disabled = false;
};
$('fc').onsubmit = async e => {
  e.preventDefault(); lmsg(''); $('cgo').disabled = true;
  const code = $('lcode').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  try {
    if (/^TEST[A-Z0-9]{8}$/.test(code)) {
      const r = await pub('/trial/check', { code });
      if (r.ok) { trialCode = code; $('tmsg').hidden = true; show('vTrial'); $('tbname').focus(); } else lmsg(r.message);
      $('cgo').disabled = false; return;
    }
    if (code.length !== 8) throw 0;
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
    await signIn(`code.${h}@${ACCOUNT_DOMAIN}`, code);
  } catch (x) { lmsg(x && x.status === 429 ? 'Zu viele Versuche. Bitte später noch einmal.' : x && netErr(x) ? 'Keine Verbindung. Bitte Internet prüfen.' : 'Diesen Testcode gibt es nicht.'); }
  $('cgo').disabled = false;
};
const leave = () => { if (ed) { ed = null; $('vChef').classList.remove('editing'); $('ed').hidden = true; } unsub.forEach(u => u()); unsub = []; tid = null; core = null; live = []; extra = {}; S.b = []; S.r = []; };
const logout = async () => { leave(); try { localStorage.removeItem('rb-me'); } catch (e) {} await sb.auth.signOut({ scope: 'local' }); };
$('logout').onclick = logout; $('plogout').onclick = logout;
$('switch').onclick = () => { leave(); try { localStorage.removeItem('rb-tenant'); } catch (e) {} pick(); };

function pick() {
  const ts = Object.entries(me.tenants || {});
  $('pwho').textContent = me.email;
  $('plist').innerHTML = ts.length ? ts.sort((a, b) => a[1].name.localeCompare(b[1].name, 'de')).map(([slug, t]) => `<button type="button" class="pick" data-enter="${esc(slug)}">${esc(t.name)}<small>${t.role === 'owner' ? 'Inhaber' : 'Personal'}</small></button>`).join('') : '<p>Für dieses Konto ist noch kein Betrieb freigeschaltet. Bitte den Inhaber, dich als Mitarbeiter hinzuzufügen.</p>';
  $('sup').hidden = !me.super; if (me.super) loadSuper();
  show('vPick');
}
async function loadTrials() {
  try {
    const r = await api('/admin/trials');
    $('tlist').innerHTML = r.trials.map(t => `<div class="mem"><div><b class="tcode">${esc(t.code)}</b><small>${esc(t.label || 'ohne Bezeichnung')} · ${t.used ? 'eingelöst: ' + esc(t.tenantName || t.tenant) + ' (' + esc(t.email) + ')' : 'noch offen'}</small></div>${t.used ? '' : `<button type="button" class="bbtn" data-rm-trial="${esc(t.code)}">Entfernen</button>`}</div>`).join('') || '<p class="note">Noch kein Testcode erzeugt.</p>';
  } catch (e) { $('tlist').innerHTML = `<p class="ok warn">${esc(e.message)}</p>`; }
}
$('ftc').onsubmit = async e => { e.preventDefault(); try { await api('/admin/trials', { method: 'POST', body: { label: $('tclabel').value } }); $('tclabel').value = ''; } catch (x) { toast(x.message); } loadTrials(); };
$('tlist').onclick = async e => { const b = e.target.closest('[data-rm-trial]'); if (!b) return; try { await api('/admin/trials/' + b.dataset.rmTrial, { method: 'DELETE' }); } catch (x) { toast(x.message); } loadTrials(); };
async function loadSuper() {
  loadTrials();
  try {
    const r = await api('/admin/tenants');
    $('slist').innerHTML = r.tenants.length ? r.tenants.sort((a, b) => a.name.localeCompare(b.name, 'de')).map(t => `<div class="mem"><div><b>${esc(t.name)}</b><small>/r/${esc(t.slug)} · ${t.active ? 'aktiv' : 'pausiert'}${me.tenants[t.slug] ? '' : ' · kein Zugang'}</small></div>${me.tenants[t.slug] ? '' : `<button type="button" class="bbtn" data-join="${esc(t.slug)}">Zugang holen</button>`}<button type="button" class="bbtn" data-dev="${esc(t.slug)}">Zugangslink</button><button type="button" class="bbtn" data-act="${esc(t.slug)}" data-on="${t.active ? 0 : 1}">${t.active ? 'Pausieren' : 'Aktivieren'}</button></div>`).join('') : '<p class="note">Noch kein Betrieb angelegt.</p>';
  } catch (e) { $('slist').innerHTML = `<p class="ok warn">${esc(e.message)}</p>`; }
}
const refreshMe = async () => { me = await api('/me'); try { localStorage.setItem('rb-me', JSON.stringify(me)); } catch (e) {} };
$('vPick').addEventListener('click', async e => {
  const en = e.target.closest('[data-enter]'), jo = e.target.closest('[data-join]'), ac = e.target.closest('[data-act]'), dv = e.target.closest('[data-dev]');
  if (en) enter(en.dataset.enter);
  try {
    if (jo) { await api(`/t/${jo.dataset.join}/members`, { method: 'POST', body: { email: me.email, role: 'owner' } }); await refreshMe(); pick(); }
    if (dv) { const r = await api(`/t/${dv.dataset.dev}/device`, { method: 'POST' }); const m = $('smsg'); m.hidden = false; m.innerHTML = `Zugangslink für ${esc(dv.dataset.dev)}. Auf dem Gerät öffnen, dann ist es ohne Passwort angemeldet. Ein früherer Link gilt nicht mehr.<input readonly id="slink" value="${esc(devUrl(r.key))}" aria-label="Zugangslink">`; $('slink').select(); }
    if (ac) { await api('/admin/tenants/' + ac.dataset.act, { method: 'PATCH', body: { active: ac.dataset.on === '1' } }); loadSuper(); }
  } catch (x) { $('smsg').hidden = false; $('smsg').textContent = x.message; }
});
$('sname').addEventListener('input', () => { if (!$('sslug').dataset.touched) $('sslug').value = $('sname').value.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31); });
$('sslug').addEventListener('input', () => { $('sslug').dataset.touched = 1; });
$('fs').addEventListener('submit', async e => {
  e.preventDefault(); const m = $('smsg'); m.hidden = false; m.textContent = 'Wird angelegt …';
  try {
    const r = await api('/admin/tenants', { method: 'POST', body: { slug: $('sslug').value.trim(), name: $('sname').value.trim(), ownerEmail: $('sowner').value.trim(), phone: $('sphone').value.trim(), layout: $('slay').value } });
    m.innerHTML = `<b>${esc(r.name)}</b> ist angelegt. Gäste-Link: ${esc(location.origin)}/r/${esc(r.slug)}<br>` + inviteText(r.owner);
    e.target.reset(); delete $('sslug').dataset.touched; loadSuper();
  } catch (x) { m.textContent = x.message; }
});
const inviteText = o => !o ? '' : o.isNew ? (o.link ? `${esc(o.email)} hat noch kein Passwort. Schick diesen Link weiter, damit eins festgelegt wird:<br><input readonly value="${esc(o.link)}" onclick="this.select()">` : `${esc(o.email)} hat noch kein Passwort. Auf der Anmeldeseite „Passwort vergessen oder noch keins?“ antippen, dann kommt eine Mail.`) : `${esc(o.email)} hat schon ein Konto und kann sich direkt anmelden.`;

function enter(slug) {
  leave(); tid = slug; role = (me.tenants[slug] || {}).role || 'staff';
  try { localStorage.setItem('rb-tenant', slug); } catch (e) {}
  const now = new Date(); now.setDate(now.getDate() - 14); FROM = ymd(now);
  let first = true, gotB = false, gotR = false;
  $('tname').textContent = (me.tenants[slug] || {}).name || slug; $('whoami').textContent = /^geraet\./.test(me.email) ? 'Gerät mit Zugangslink' : /^code\./.test(me.email) ? 'Gerät mit Gerätecode' : me.email; $('switch').hidden = Object.keys(me.tenants).length < 2 && !me.super;
  $('glink').value = `${location.origin}/r/${slug}`; $('gopen').href = `/r/${slug}`;
  $('gembed').value = `<iframe src="${location.origin}/r/${slug}?embed=1" style="width:100%;max-width:680px;height:1500px;border:0" title="Tisch reservieren"></iframe>`;
  status('Verbinde …'); show('vWait'); rbStep('Reservierungen werden aus der Datenbank geladen');
  const mySlug = slug, here = () => tid === mySlug;
  const CK = 'rb-cache-' + slug, keep = () => { try { localStorage.setItem(CK, JSON.stringify({ t: tenantRow, b: live.map(b => ({ id: b.id, d: b.d, doc: plain(b) })), r: S.r.map(r => ({ id: r.id, d: r.d, doc: plain(r) })) })); } catch (e) {} };
  let tenantRow = null;
  const useTenant = t => {
    tenantRow = t; LAY = cleanLayout(t.layout); if (!LAY) { status('Der Raumplan fehlt. Bitte den Betreiber informieren.'); return false; }
    C = cleanCfg(t.cfg, LAY); rebuild(); $('tname').textContent = t.name || slug;
    if (first) { first = false; day = firstOpen(); at = at0(); bday = ymd(new Date()); status(); show('app'); view(); }
    drawCfg(); render(); return true;
  };
  const useB = rows => {
    const was = new Set(live.map(b => String(b.id)));
    live = overlay('bookings', rows.map(x => cleanB(x.id, rowDoc(x))).filter(Boolean)); merge();
    if (gotB) { const nb = live.find(b => !was.has(b.id) && !mine.has(b.id) && b.c > boot); if (nb) toast(`Neue Reservierung: ${nb.n}, ${nb.p} Pers., ${fmtD(nb.d)} ${nb.t} Uhr`); }
    gotB = true; render();
  };
  const useR = rows => {
    const was = new Set(S.r.map(r => r.id));
    S.r = overlay('requests', rows.map(x => cleanR(x.id, rowDoc(x))).filter(Boolean));
    if (gotR) { const nr = S.r.find(r => !was.has(r.id) && !mine.has(r.id) && r.c > boot); if (nr) toast(`Neue Anfrage: ${nr.p} PAX · ${nr.occ}`); }
    gotR = true; render();
  };
  const loadT = async () => {
    const { data, error } = await sb.from('tenants').select('name,layout,cfg').eq('slug', slug); if (!here()) return false;
    if (error) throw error;
    if (!data.length) { leave(); try { localStorage.removeItem('rb-tenant'); } catch (x) {} await refreshMe().catch(() => {}); pick(); return false; } // kein Zugang mehr
    return useTenant(data[0]);
  };
  const loadB = async () => { const { data, error } = await sb.from('bookings').select('id,d,doc').eq('tenant', slug).gte('d', FROM); if (!error && here()) { useB(data); keep(); } };
  const loadR = async () => { const { data, error } = await sb.from('requests').select('id,d,doc').eq('tenant', slug).gte('d', FROM); if (!error && here()) { useR(data); keep(); } };
  const loadM = async () => {
    if (role !== 'owner') return;
    const { data, error } = await sb.from('members').select('uid,email,role,device,code,label').eq('tenant', slug); if (error || !here()) return;
    const L = data.sort((a, b) => String(a.email).localeCompare(String(b.email)));
    $('members').innerHTML = L.map(m => `<div class="mem"><div><b>${esc(m.device ? 'Tablets und Handys mit Zugangslink' : m.code ? m.label || 'Gerätecode' : m.email)}</b><small>${m.device ? 'Geräte-Zugang über Link' : m.code ? 'Zugang mit Gerätecode' : m.role === 'owner' ? 'Inhaber' : 'Personal'}</small></div>${m.device || m.code || m.uid === me.uid ? '' : `<button type="button" class="bbtn" data-pw-mem="${esc(m.uid)}">Passwort-Link</button>`}${m.uid === me.uid ? '' : `<button type="button" class="bbtn" data-rm-mem="${esc(m.uid)}">Entfernen</button>`}</div>`).join('');
  };
  const all = async () => { try { if (await loadT() === false) return; await Promise.all([loadB(), loadR(), loadM()]); status(); } catch (e) { if (here()) status(first ? 'Datenbank nicht erreichbar: ' + (e && e.message || e) : ''); } };
  // Ohne Netz startet die App mit dem zuletzt gesehenen Stand
  const offline = () => { try { const c = JSON.parse(localStorage.getItem(CK)); if (c && c.t && first && useTenant(c.t)) { useB(c.b || []); useR(c.r || []); } } catch (e) {} };
  // Jede Änderung in der Datenbank meldet sich hier. Geladen wird dann die ganze Liste, das ist bei einem Betrieb klein.
  const timers = {}, soon = (k, fn) => { clearTimeout(timers[k]); timers[k] = setTimeout(() => { if (here()) fn(); }, 120); };
  const mineT = p => ((p.new && p.new.tenant) || (p.old && p.old.tenant)) === slug;
  let ch = null, chT = null;
  const listen = () => { if (!here()) return; if (ch) sb.removeChannel(ch); ch = sb.channel('betrieb-' + slug)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, p => { if (mineT(p)) soon('b', loadB); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'requests' }, p => { if (mineT(p)) soon('r', loadR); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'members' }, p => { if (mineT(p)) { soon('m', loadM); soon('t', loadT); } })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tenants' }, p => { if (((p.new && p.new.slug) || (p.old && p.old.slug)) === slug) soon('t', loadT); })
    // Meldet der Server, dass er die Datenbank gerade nicht mithören kann, wird kurz darauf neu verbunden
    .on('system', {}, p => { if (p && p.extension === 'postgres_changes' && p.status !== 'ok') { clearTimeout(chT); chT = setTimeout(listen, 3000); } })
    .subscribe(st => { if (st === 'SUBSCRIBED' && here()) all(); }); };
  listen();
  const tick = setInterval(() => { if (navigator.onLine && document.visibilityState === 'visible') all(); }, 60000);
  const wake = () => { if (document.visibilityState === 'visible' && navigator.onLine) all(); };
  addEventListener('online', wake); document.addEventListener('visibilitychange', wake);
  unsub.push(() => { clearInterval(tick); removeEventListener('online', wake); document.removeEventListener('visibilitychange', wake); Object.values(timers).forEach(clearTimeout); clearTimeout(chT); if (ch) sb.removeChannel(ch); });
  all().then(() => { if (first && here()) offline(); });
  flush();
}
$('members').addEventListener('click', async e => {
  const pw = e.target.closest('[data-pw-mem]');
  if (pw) { const m = $('mmsg'); m.hidden = false; try { const r = await api(`/t/${tid}/members/${pw.dataset.pwMem}/link`, { method: 'POST' }); m.innerHTML = `Passwort-Link für ${esc(r.email)}. Bitte weiterschicken, er gilt nur kurz:<br><input readonly value="${esc(r.link)}" onclick="this.select()">`; } catch (x) { m.textContent = x.message; } return; }
  const b = e.target.closest('[data-rm-mem]'); if (!b) return;
  try { await api(`/t/${tid}/members/${b.dataset.rmMem}`, { method: 'DELETE' }); } catch (x) { $('mmsg').hidden = false; $('mmsg').textContent = x.message; }
});
$('fm').addEventListener('submit', async e => {
  e.preventDefault(); const m = $('mmsg'); m.hidden = false; m.textContent = 'Wird hinzugefügt …';
  try { const r = await api(`/t/${tid}/members`, { method: 'POST', body: { email: $('memail').value.trim(), role: $('mrole').value } }); m.innerHTML = 'Hinzugefügt. ' + inviteText(r); $('memail').value = ''; }
  catch (x) { m.textContent = x.message; }
});
const devUrl = key => location.origin + '/app#z=' + key;
$('fcode').onsubmit = async e => {
  e.preventDefault(); const m = $('cmsg'); m.hidden = true;
  try { const r = await api(`/t/${tid}/codes`, { method: 'POST', body: { label: $('clabel').value } }); $('clabel').value = ''; m.className = 'ok'; m.innerHTML = `Neuer Gerätecode: <b class="tcode">${esc(r.code)}</b> Bitte jetzt aufschreiben, er wird nicht noch einmal angezeigt.`; m.hidden = false; }
  catch (x) { m.className = 'ok warn'; m.textContent = x.message || 'Das hat nicht geklappt.'; m.hidden = false; }
};
$('dmake').onclick = async () => {
  const m = $('dmsg'); m.hidden = true;
  try { const r = await api(`/t/${tid}/device`, { method: 'POST' }); $('dlink').value = devUrl(r.key); $('dbox').hidden = false; $('dlink').select(); }
  catch (x) { m.hidden = false; m.textContent = x.message; }
};
$('dcopy').onclick = async () => { try { await navigator.clipboard.writeText($('dlink').value); toast('Zugangslink kopiert.'); } catch (e) { $('dlink').select(); toast('Bitte den markierten Link von Hand kopieren.'); } };
$('gcopy').onclick = async () => { try { await navigator.clipboard.writeText($('glink').value); toast('Link kopiert.'); } catch (e) { $('glink').select(); toast('Bitte den markierten Link von Hand kopieren.'); } };
$('pwreset').onclick = () => { $('npw').value = ''; $('nmsg').hidden = true; $('ncancel').hidden = false; show('vNewPw'); $('npw').focus(); };

// Zugangslink: /app#z=<betrieb>.<schlüssel> meldet das Gerät ohne Passwort an und bleibt danach angemeldet
const zl = location.hash.match(/^#z=([a-z0-9-]+)\.([\w-]{20,})$/);
if (zl) {
  history.replaceState(null, '', location.pathname + '#buch');
  signIn(`geraet.${zl[1]}@${ACCOUNT_DOMAIN}`, zl[2])
    .then(() => { try { localStorage.setItem('rb-tenant', zl[1]); } catch (e) {} })
    .catch(() => { if (session) return; show('vLogin'); lmsg('Dieser Zugangslink gilt nicht mehr. Bitte beim Inhaber einen neuen Link holen.'); });
}
rbStep('Anmeldung wird geprüft');
// Neues Passwort festlegen: nach einem Passwort-Link oder aus den Einstellungen
let recovering = /type=recovery/.test(location.hash);
$('fn').onsubmit = async e => {
  e.preventDefault(); const m = $('nmsg'), pw = $('npw').value; m.hidden = true;
  if (pw.length < 8) { m.textContent = 'Das Passwort braucht mindestens 8 Zeichen.'; m.hidden = false; return; }
  $('ngo').disabled = true; const { error } = await sb.auth.updateUser({ password: pw }); $('ngo').disabled = false;
  if (error) { m.textContent = netErr(error) ? 'Keine Verbindung. Bitte Internet prüfen.' : /different|same/i.test(error.message) ? 'Bitte ein anderes Passwort als bisher wählen.' : 'Das hat nicht geklappt. Bitte den Link neu anfordern.'; m.hidden = false; return; }
  $('npw').value = ''; recovering = false; history.replaceState(null, '', location.pathname + '#buch'); toast('Das neue Passwort gilt ab jetzt.'); started = null; begin(session);
};
$('ncancel').onclick = () => { started = null; begin(session); };
let started = null;
async function begin(sn) {
  session = sn; const user = sn && sn.user;
  if (!user) { started = null; leave(); me = null; show('vLogin'); return; }
  if (recovering) { leave(); $('ncancel').hidden = true; show('vNewPw'); return; }
  if (started === user.id) return; // nur einmal je Anmeldung, nicht bei jeder Erneuerung des Schlüssels
  started = user.id; leave();
  show('vWait'); rbStep('Konto wird beim Server abgefragt');
  try { await refreshMe(); }
  catch (e) { try { me = JSON.parse(localStorage.getItem('rb-me')); } catch (x) { me = null; } if (!me || me.uid !== user.id) { started = null; show('vLogin'); lmsg('Keine Verbindung zum Server. Bitte Internet prüfen und neu laden.'); return; } }
  if (started !== user.id) return;
  const slugs = Object.keys(me.tenants || {}); let saved = null; try { saved = localStorage.getItem('rb-tenant'); } catch (e) {}
  if (saved && me.tenants[saved]) enter(saved);
  else if (slugs.length === 1 && !me.super) enter(slugs[0]);
  else pick();
}
rbStep('Anmeldung wird geprüft');
// Nicht im Ereignis selbst weiterarbeiten: Supabase hält dort noch eine Sperre
sb.auth.onAuthStateChange((ev, sn) => { if (ev === 'PASSWORD_RECOVERY') recovering = true; setTimeout(() => begin(sn), 0); });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
