// Server (Supabase Edge Function „api“): Online-Buchung für Gäste (ohne Login) und Verwaltung von Betrieben und Mitarbeitern.
// Gäste lesen nie direkt aus der Datenbank. Sie bekommen nur „frei / ausgebucht / Anfrage möglich“.
// scripts/build.mjs packt diese Datei mit shared/ nach supabase/functions/api/index.js.
import { makeCore, cleanCfg, cleanLayout, min, reD, reT, reMail, str, num, pad } from '../shared/core.js';
import { LAYOUTS } from '../shared/layouts.js';
import { ACCOUNT_DOMAIN } from '../shared/site.js';

const env = k => Deno.env.get(k) || '';
const SB_URL = env('SUPABASE_URL').replace(/\/$/, '');
const SB_KEY = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY') || env('SERVICE_KEY');
const SUPER_UIDS = () => env('SUPER_UIDS').split(',').map(s => s.trim()).filter(Boolean); // Nutzer-IDs des Betreibers, mit Komma getrennt
// Mailversand: SMTP_URL als Secret (z. B. smtps://nutzer:passwort@smtp.anbieter.de:465), MAIL_FROM als Absender.
// Ohne SMTP_URL werden Mails nur vorgemerkt und nicht verschickt.

const HORIZON = 60;      // so viele Tage im Voraus kann online gebucht werden
const LEAD = 30;         // Minuten Vorlauf für Online-Buchungen am selben Tag
const PER_HOUR = 10;      // Online-Buchungen pro Stunde, Betrieb und Anschluss
const RESERVED = ['api', 'app', 'r', 'admin', 'www', 'login', 'static', 'assets'];

class Err extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
const bad = (msg, code = 'ungueltig') => new Err(400, code, msg);

// ---- Datenbank (PostgREST mit dem Server-Schlüssel) und Konten (Auth-Verwaltung) ----
const HEAD = () => ({ apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json' });
class DbErr extends Error { constructor(status, j) { super((j && j.message) || 'Datenbank ' + status); this.status = status; this.pg = j && j.code; } }
async function rest(method, path, body, prefer) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { method, headers: { ...HEAD(), ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
  if (!r.ok) throw new DbErr(r.status, j);
  return j;
}
const q = v => encodeURIComponent(v);
const sel = (table, filter) => rest('GET', `${table}?${filter}`);
const ins = (table, row) => rest('POST', table, row, 'return=representation');
const upd = (table, filter, patch) => rest('PATCH', `${table}?${filter}`, patch, 'return=representation');
const del = (table, filter) => rest('DELETE', `${table}?${filter}`);
const rpc = (fn, args) => rest('POST', 'rpc/' + fn, args);
async function authAdmin(method, path, body) {
  const r = await fetch(`${SB_URL}/auth/v1/admin/${path}`, { method, headers: HEAD(), body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
  if (!r.ok) { const e = new Error((j && (j.msg || j.message || j.error_description)) || 'Konto ' + r.status); e.status = r.status; e.code = j && (j.error_code || j.code); throw e; }
  return j;
}
const userByEmail = async email => { const id = await rpc('uid_by_email', { e: email }); return id ? { uid: id } : null; };
const createUser = async (email, password) => ({ uid: (await authAdmin('POST', 'users', { email, password, email_confirm: true })).id });
const setPassword = (uid, password) => authAdmin('PUT', 'users/' + uid, { password });
const deleteUser = uid => authAdmin('DELETE', 'users/' + uid);
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
const newId = () => 'o' + Date.now().toString(36) + b64url(rnd(6));

const nowIn = tz => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, m: +p.hour * 60 + +p.minute };
};
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); };

async function loadTenant(slug, { mustBeActive = true } = {}) {
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug || '')) throw new Err(404, 'unbekannt', 'Diesen Betrieb gibt es nicht.');
  const t = (await sel('tenants', 'slug=eq.' + q(slug)))[0];
  if (!t) throw new Err(404, 'unbekannt', 'Diesen Betrieb gibt es nicht.');
  if (mustBeActive && t.active === false) throw new Err(403, 'pausiert', 'Die Online-Reservierung ist zurzeit nicht verfügbar.');
  const layout = cleanLayout(t.layout) || LAYOUTS.standard;
  const cfg = cleanCfg(t.cfg, layout);
  return { slug, name: t.name || slug, tz: t.tz || 'Europe/Berlin', active: t.active !== false, layout, cfg, phone: str(t.phone, 40), mail: cfg.mail };
}

// Zustand einer Uhrzeit aus Sicht des Gastes
function slotState(core, now, d, t, p, art) {
  if (d === now.d && min(t) < now.m + LEAD) return 'vorbei';
  const rq = core.isReq(art, p), mx = art === 'tisch' ? core.maxSeats() : core.seats(art);
  if (art === 'tisch' ? (!rq && p > mx) : p > mx) return 'zuviele';
  if (rq) return core.isRoomUnit(art) && core.busy(d, art, t) ? 'voll' : 'anfrage';
  return core.fit(d, t, p, art).length ? 'frei' : 'voll';
}
// Reservierungen eines Tages und ihre Prüfsumme
const dayBookings = async (slug, d) => { const r = await rpc('day_bookings', { t: slug, day: d }); return { fp: r.fp, list: r.rows.map(x => ({ ...x.doc, id: x.id, d: x.d })) }; };

function guestInput(tn, core, qy) {
  const now = nowIn(tn.tz), d = str(qy.d, 10), p = Math.round(num(qy.p)), art = str(qy.art, 20) || 'tisch';
  if (!reD.test(d) || d < now.d || d > addDays(now.d, HORIZON)) throw bad('Dieser Tag kann online nicht gebucht werden.');
  if (!(p >= 1 && p <= 500)) throw bad('Bitte die Personenzahl prüfen.');
  if (art !== 'tisch' && !core.arts().some(a => a.id === art)) throw bad('Diese Auswahl gibt es nicht.');
  return { now, d, p, art };
}

// ---- Mails: werden in der Tabelle „mail“ vorgemerkt und gleich danach verschickt ----
const later = [];            // läuft nach der Antwort an den Gast weiter
const one = s => String(s || '').replace(/[\r\n]+/g, ' ').trim(); // keine Zeilenumbrüche in Betreff und Kopfzeilen
async function queueMail(tn, to, subject, text) {
  if (!reMail.test(to || '')) return null;
  const m = (await ins('mail', { to, tenant: tn.slug, from: one(tn.name), reply_to: tn.mail || '', subject: one(subject).slice(0, 200), body: text, state: 'neu', c: Date.now() }))[0];
  later.push(sendMail(m).catch(e => console.error('Mail', e)));
  return m;
}
async function sendMail(m) {
  const set = patch => upd('mail', 'id=eq.' + m.id, patch);
  if (!(await upd('mail', `id=eq.${m.id}&state=eq.neu`, { state: 'sende' })).length) return; // schon in Arbeit oder erledigt
  const url = env('SMTP_URL');
  if (!url || url === 'aus') { await set({ state: 'kein-versand' }); return; } // 'aus': Secret angelegt, aber noch kein Mailanbieter
  try {
    if (url !== 'test') {
      const nodemailer = (await import('npm:nodemailer@6')).default, from = env('MAIL_FROM');
      await nodemailer.createTransport(url).sendMail({ from: from ? { name: m.from, address: from.replace(/^.*<|>.*$/g, '') } : undefined, to: m.to, replyTo: m.reply_to || undefined, subject: m.subject, text: m.body });
    }
    await set({ state: 'gesendet', sent: Date.now() });
  } catch (e) { console.error('Mail', e); await set({ state: 'fehler', err: String(e && e.message || e).slice(0, 300) }); }
}
const WDL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const longDate = d => { const x = new Date(d + 'T12:00:00Z'); return `${WDL[x.getUTCDay()]}, ${x.getUTCDate()}.${x.getUTCMonth() + 1}.${x.getUTCFullYear()}`; };
const pers = p => p === 1 ? '1 Person' : p + ' Personen';
const bye = tn => `\n\nViele Grüße\n${tn.name}`;
const mails = {
  booked: (tn, b, was) => [`Reservierung bei ${tn.name} am ${longDate(b.d)} um ${b.t} Uhr`,
    `Hallo ${b.n},\n\neure Reservierung ist eingetragen:\n\n${was} am ${longDate(b.d)} um ${b.t} Uhr für ${pers(b.p)}.\n\nFalls ihr doch nicht kommen könnt, sagt bitte kurz Bescheid${tn.phone ? ' unter ' + tn.phone : ''}.` + bye(tn)],
  requested: (tn, r) => [`Eure Anfrage bei ${tn.name} für den ${longDate(r.d)}`,
    `Hallo ${r.n},\n\neure Anfrage ist angekommen: ${r.occ ? r.occ + ' am ' : ''}${longDate(r.d)} um ${r.t} Uhr für ${pers(r.p)}.\n\nDas ist noch keine feste Buchung. Wir prüfen den Termin und melden uns.` + bye(tn)],
  accepted: (tn, r) => [`Zusage von ${tn.name} für den ${longDate(r.d)}`,
    `Hallo ${r.n},\n\nwir haben eure Anfrage angenommen. Fest eingetragen ist: ${r.occ ? r.occ + ' am ' : ''}${longDate(r.d)} um ${r.t} Uhr für ${pers(r.p)}.${r.why ? '\n\n' + r.why : ''}\n\nFalls sich etwas ändert, sagt bitte kurz Bescheid${tn.phone ? ' unter ' + tn.phone : ''}.` + bye(tn)],
  rejected: (tn, r) => [`Eure Anfrage bei ${tn.name} für den ${longDate(r.d)}`,
    `Hallo ${r.n},\n\nleider können wir eure Anfrage für den ${longDate(r.d)} um ${r.t} Uhr (${pers(r.p)}) nicht annehmen.${r.why ? '\n\n' + r.why : ''}\n\nVielleicht passt ein anderer Termin${tn.phone ? '. Ruft gern an unter ' + tn.phone : ''}.` + bye(tn)],
  notify: (tn, x, kind) => [`${kind === 'request' ? 'Neue Anfrage' : 'Neue Online-Reservierung'}: ${x.n}, ${pers(x.p)}, ${longDate(x.d)} ${x.t} Uhr`,
    `${kind === 'request' ? 'Neue Anfrage' : 'Neue Online-Reservierung'} für ${tn.name}:\n\n${x.n}, ${pers(x.p)}\n${longDate(x.d)} um ${x.t} Uhr${x.occ ? '\nAnlass: ' + x.occ : ''}\nTelefon: ${x.ph}${x.em ? '\nE-Mail: ' + x.em : ''}${x.msg ? '\nNachricht: ' + x.msg : ''}${kind === 'request' ? '\n\nBitte in der App unter „Anfragen“ annehmen oder ablehnen.' : ''}`],
};

async function publicInfo(tn) {
  const core = makeCore(tn.layout, tn.cfg, () => []), now = nowIn(tn.tz);
  return {
    name: tn.name, phone: tn.phone, today: now.d, horizon: HORIZON, h: tn.cfg.h,
    arts: core.arts().map(a => ({ ...a, max: a.id === 'tisch' ? core.maxSeats() : core.seats(a.id) })),
    reqFrom: core.reqFrom(),
  };
}

async function publicSlots(tn, qy) {
  const pre = makeCore(tn.layout, tn.cfg, () => []), { now, d, p, art } = guestInput(tn, pre, qy);
  const { list } = await dayBookings(tn.slug, d), core = makeCore(tn.layout, tn.cfg, () => list);
  const mx = art === 'tisch' ? core.maxSeats() : core.seats(art);
  return { d, p, art, rq: core.isReq(art, p), mx, slots: core.slotsFor(d).map(t => ({ t, s: slotState(core, now, d, t, p, art) })) };
}

async function rateLimit(tn, req, msg = 'Zu viele Reservierungen in kurzer Zeit. Bitte ruft kurz an.') {
  const hour = Math.floor(Date.now() / 36e5), id = (await sha(tn.slug + '|' + req.ip)).slice(0, 24) + '-' + hour;
  if (!await rpc('rate_hit', { key: id, lim: PER_HOUR, until: new Date((hour + 2) * 36e5).toISOString() })) throw new Err(429, 'zuviel', msg);
}

async function publicBook(tn, req) {
  const qy = req.body || {};
  if (str(qy.website)) return { ok: true, kind: 'booking' }; // Honigtopf-Feld: Bots füllen es aus, Menschen sehen es nicht
  const pre = makeCore(tn.layout, tn.cfg, () => []), { now, d, p, art } = guestInput(tn, pre, qy);
  const t = str(qy.t, 5), n = one(str(qy.n, 80)), ph = one(str(qy.ph, 40)), msg = str(qy.msg, 500), occ = one(str(qy.occ, 40)), em = str(qy.em, 120).toLowerCase();
  if (em && !reMail.test(em)) throw bad('Bitte die E-Mail-Adresse prüfen oder das Feld leer lassen.');
  if (!reT.test(t) || !pre.slotsFor(d).includes(t)) throw bad('Diese Uhrzeit kann nicht gebucht werden.');
  if (n.length < 2) throw bad('Bitte einen Namen angeben.');
  if (ph.replace(/\D/g, '').length < 5) throw bad('Bitte eine Telefonnummer angeben.');
  await rateLimit(tn, req);
  const c = Date.now();
  if (pre.isReq(art, p)) {
    const { list } = await dayBookings(tn.slug, d), core = makeCore(tn.layout, tn.cfg, () => list), s = slotState(core, now, d, t, p, art);
    if (s !== 'anfrage') throw new Err(409, 'voll', 'Diese Uhrzeit ist leider nicht mehr möglich.');
    const r = { d, t, p, n, ph, em, msg, occ: occ || 'Sonstiges', wish: art, c, st: 'offen', src: 'Online' };
    await ins('requests', { tenant: tn.slug, id: newId(), d, doc: r });
    await Promise.all([em && queueMail(tn, em, ...mails.requested(tn, r)), tn.mail && queueMail(tn, tn.mail, ...mails.notify(tn, r, 'request'))]);
    return { ok: true, kind: 'request', d, t, p, mail: !!em };
  }
  // Buchen mehrere im selben Augenblick, trägt die Datenbank nur ein, wenn sich der Tag seit dem Lesen nicht geändert hat. Sonst noch einmal prüfen.
  for (let i = 1; ; i++) {
    const { list, fp } = await dayBookings(tn.slug, d), core = makeCore(tn.layout, tn.cfg, () => list);
    if (slotState(core, now, d, t, p, art) !== 'frei') throw new Err(409, 'voll', 'Diese Uhrzeit ist leider gerade vergeben worden. Bitte wählt eine andere.');
    const doc = { d, t, p, n, ph, em, msg, s: 'Online', tb: core.fit(d, t, p, art)[0].id, tx: '', c, a: false };
    if (await rpc('book_if_unchanged', { t: tn.slug, day: d, fp, new_id: newId(), new_doc: doc })) break;
    if (i >= 6) throw new Err(503, 'fehler', 'Das hat gerade nicht geklappt. Bitte gleich noch einmal versuchen.');
    await new Promise(r => setTimeout(r, 60 * i + Math.random() * 120));
  }
  const b = { d, t, p, n, ph, em, msg }, was = art === 'tisch' ? 'Ein Tisch' : pre.RN[art.slice(5)].name;
  await Promise.all([em && queueMail(tn, em, ...mails.booked(tn, b, was)), tn.mail && queueMail(tn, tn.mail, ...mails.notify(tn, b, 'booking'))]);
  return { ok: true, kind: 'booking', d, t, p, mail: !!em };
}

// ---- Angemeldete Nutzer ----
async function whoAmI(req) {
  const m = /^Bearer (.+)$/.exec(req.auth || '');
  if (!m) throw new Err(401, 'anmelden', 'Bitte anmelden.');
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: 'Bearer ' + m[1] } });
  const u = r.ok ? await r.json() : null;
  if (!u || !u.id) throw new Err(401, 'anmelden', 'Bitte neu anmelden.');
  return { uid: u.id, email: u.email || '', sup: SUPER_UIDS().includes(u.id) };
}
const reUid = /^[0-9a-f-]{36}$/i;
const roleIn = async (slug, uid) => { const m = (await sel('members', `tenant=eq.${q(slug)}&uid=eq.${q(uid)}&select=role`))[0]; return m ? m.role : null; };
async function needOwner(me, slug) { if (!me.sup && await roleIn(slug, me.uid) !== 'owner') throw new Err(403, 'verboten', 'Das darf nur der Inhaber.'); }
const needSuper = me => { if (!me.sup) throw new Err(403, 'verboten', 'Nur für den Betreiber.'); };
const setMember = row => rest('POST', 'members?on_conflict=tenant,uid', { added: Date.now(), ...row }, 'resolution=merge-duplicates');
// Link, mit dem jemand sein Passwort festlegt. Er führt in die App und gilt nur kurz.
async function passwordLink(email, appUrl) {
  try { return (await authAdmin('POST', 'generate_link', { type: 'recovery', email, ...(appUrl ? { redirect_to: appUrl } : {}) })).action_link || null; } catch (e) { return null; }
}

async function addMember(slug, emailRaw, role, appUrl) {
  const email = str(emailRaw, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Bitte eine gültige E-Mail-Adresse angeben.');
  if (!['owner', 'staff'].includes(role)) throw bad('Unbekannte Rolle.');
  let user = await userByEmail(email), isNew = false;
  if (!user) {
    try { user = await createUser(email, b64url(rnd(24))); isNew = true; }
    catch (e) { throw bad('Für diese Adresse kann kein Konto angelegt werden. Bitte die E-Mail prüfen.'); }
  }
  await setMember({ tenant: slug, uid: user.uid, email, role });
  return { uid: user.uid, email, role, isNew, link: isNew ? await passwordLink(email, appUrl) : null };
}
// Neuer Passwort-Link für ein Mitglied, falls es sein Passwort vergessen hat
async function memberLink(slug, uid, appUrl) {
  const m = reUid.test(uid) ? (await sel('members', `tenant=eq.${q(slug)}&uid=eq.${q(uid)}`))[0] : null;
  if (!m || m.device || m.code) throw bad('Für diesen Zugang gibt es keinen Passwort-Link.');
  const link = await passwordLink(m.email, appUrl);
  if (!link) throw new Err(500, 'fehler', 'Der Link konnte nicht erzeugt werden.');
  return { email: m.email, link };
}

// Zugangslink für Geräte: ein eigenes Konto je Betrieb mit der Rolle Personal. Der geheime Teil des Links ist dessen Passwort,
// gespeichert wird er nirgends im Klartext. Ein neuer Link ersetzt das Passwort und sperrt damit den alten aus.
const deviceEmail = slug => `geraet.${slug}@${ACCOUNT_DOMAIN}`;
async function deviceLink(slug) {
  const email = deviceEmail(slug), secret = b64url(rnd(24));
  let user = await userByEmail(email);
  if (user) await setPassword(user.uid, secret); else user = await createUser(email, secret);
  await setMember({ tenant: slug, uid: user.uid, email, role: 'staff', device: true });
  return { key: slug + '.' + secret };
}

// Gerätecodes: acht Zeichen, die man auf der Anmeldeseite eintippt. Der Code ist zugleich das Passwort
// eines eigenen Kontos; die Kontoadresse ergibt sich aus dem Hash, damit man sie nicht raten kann.
const CODEABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randCode = n => { const r = rnd(n); let c = ''; for (let i = 0; i < n; i++) c += CODEABC[r[i] % CODEABC.length]; return c; };
const codeEmail = async code => `code.${(await sha(code)).slice(0, 24)}@${ACCOUNT_DOMAIN}`;
async function makeCode(slug, label) {
  if ((await sel('members', `tenant=eq.${q(slug)}&code=is.true&select=uid`)).length >= 20) throw bad('Mehr als 20 Gerätecodes gehen nicht. Bitte erst alte entfernen.');
  const code = randCode(8), email = await codeEmail(code), user = await createUser(email, code);
  await setMember({ tenant: slug, uid: user.uid, email, role: 'staff', code: true, label: str(label, 40) || 'Gerätecode' });
  return { code: code.slice(0, 4) + '-' + code.slice(4) };
}

async function removeMember(slug, uid) {
  if (!reUid.test(uid)) return { ok: true };
  const m = (await sel('members', `tenant=eq.${q(slug)}&uid=eq.${q(uid)}`))[0];
  if (!m) return { ok: true };
  if (m.role === 'owner' && (await sel('members', `tenant=eq.${q(slug)}&role=eq.owner&select=uid`)).length <= 1) throw bad('Der letzte Inhaber kann nicht entfernt werden.');
  await del('members', `tenant=eq.${q(slug)}&uid=eq.${q(uid)}`);
  if (m.code) await deleteUser(uid).catch(() => {});
  return { ok: true };
}

async function createTenant(b, appUrl) {
  const slug = str(b.slug, 31).toLowerCase(), name = str(b.name, 80);
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug) || RESERVED.includes(slug)) throw bad('Kurzname: 2 bis 31 Zeichen, nur Kleinbuchstaben, Ziffern und Bindestrich.');
  if (name.length < 2) throw bad('Bitte einen Namen für den Betrieb angeben.');
  const layout = cleanLayout(typeof b.layout === 'string' ? LAYOUTS[b.layout] : b.layout) || LAYOUTS.standard;
  try { await ins('tenants', { slug, name, active: true, tz: 'Europe/Berlin', layout, cfg: cleanCfg(null, layout), phone: str(b.phone, 40), created: Date.now() }); }
  catch (e) { if (e instanceof DbErr && (e.pg === '23505' || e.status === 409)) throw new Err(409, 'vergeben', 'Diesen Kurznamen gibt es schon.'); throw e; }
  const owner = b.ownerEmail ? await addMember(slug, b.ownerEmail, 'owner', appUrl) : null;
  return { slug, name, owner };
}

// Testcodes für neue Betriebe: Wer einen Code einlöst, legt ein eigenes Konto und einen eigenen, leeren Betrieb an.
const trialNorm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const trialShow = c => c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8);
const TRIAL_LIMIT = 'Zu viele Versuche. Bitte in einer Stunde noch einmal.';
async function makeTrial(label) {
  const code = 'TEST' + randCode(8);
  await ins('trials', { code, label: str(label, 60), created: Date.now(), used: false });
  return { code: trialShow(code) };
}
async function listTrials() {
  const L = await sel('trials', 'order=created.desc');
  return { trials: L.map(t => ({ code: trialShow(t.code), label: t.label || '', used: !!t.used, tenant: t.tenant || '', tenantName: t.tenant_name || '', email: t.email || '', created: t.created, usedAt: t.used_at || 0 })) };
}
async function trialOpen(req) {
  await rateLimit({ slug: '_test' }, req, TRIAL_LIMIT);
  const code = trialNorm((req.body || {}).code), t = /^TEST[A-Z0-9]{8}$/.test(code) ? (await sel('trials', 'code=eq.' + q(code)))[0] : null;
  if (!t) throw new Err(404, 'code', 'Diesen Testcode gibt es nicht.');
  if (t.used) throw new Err(409, 'code', 'Dieser Testcode wurde schon eingelöst. Bitte mit E-Mail und Passwort anmelden.');
  return { code };
}
const slugOf = name => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
async function redeemTrial(req) {
  const b = req.body || {};
  if (str(b.website)) return { ok: true };
  const name = str(b.name, 80), email = str(b.email, 120).toLowerCase(), pw = typeof b.password === 'string' ? b.password : '';
  if (name.length < 2) throw bad('Bitte einen Namen für den Betrieb angeben.');
  if (!reMail.test(email)) throw bad('Bitte eine gültige E-Mail-Adresse eingeben.');
  if (pw.length < 8 || pw.length > 100) throw bad('Das Passwort braucht mindestens 8 Zeichen.');
  const { code } = await trialOpen(req);
  // Code zuerst belegen, damit ihn nicht zwei gleichzeitig einlösen
  if (!await rpc('claim_trial', { c: code, at: Date.now() })) throw new Err(409, 'code', 'Dieser Testcode wurde schon eingelöst.');
  let uid = null, slug = null;
  try {
    if (await userByEmail(email)) throw new Err(409, 'konto', 'Für diese E-Mail gibt es schon ein Konto. Bitte eine andere nehmen oder normal anmelden.');
    try { uid = (await createUser(email, pw)).uid; }
    catch (e) { throw bad('Das Konto konnte nicht angelegt werden. Bitte E-Mail und Passwort prüfen.'); }
    let base = slugOf(name); if (base.length < 2 || RESERVED.includes(base)) base = 'betrieb';
    for (let i = 1; !slug; i++) {
      const s = i === 1 ? base : base + '-' + i;
      try { await createTenant({ slug: s, name }); slug = s; } catch (e) { if (!(e instanceof Err) || e.status !== 409 || i > 30) throw e; }
    }
    await setMember({ tenant: slug, uid, email, role: 'owner' });
    await upd('tenants', 'slug=eq.' + q(slug), { trial: true, trial_code: code });
    await upd('trials', 'code=eq.' + q(code), { tenant: slug, tenant_name: name, email });
  } catch (e) {
    if (slug) await del('tenants', 'slug=eq.' + q(slug)).catch(() => {});
    if (uid) await deleteUser(uid).catch(() => {});
    await upd('trials', 'code=eq.' + q(code), { used: false, used_at: null }).catch(() => {});
    throw e;
  }
  return { ok: true, slug };
}

// Antwort auf eine Anfrage: Der Gast bekommt eine Mail, sobald in der App angenommen oder abgelehnt wurde. Die App meldet das hier.
async function requestAnswered(tn, rid) {
  const b = await rpc('claim_request_mail', { t: tn.slug, rid: str(rid, 80) });
  if (!b || !reMail.test(b.em || '')) return { ok: true, mail: false };
  const r = { d: str(b.d, 10), t: str(b.t, 5), p: Math.round(num(b.p)), n: one(str(b.n, 80)), occ: one(str(b.occ, 40)), why: str(b.why, 500) };
  await queueMail(tn, b.em, ...(b.st === 'angenommen' ? mails.accepted(tn, r) : mails.rejected(tn, r)));
  return { ok: true, mail: true };
}

async function route(req) {
  const p = req.path, m = req.method;
  // Gäste
  if (p[0] === 't' && p[1] && p.length === 2 && m === 'GET') return publicInfo(await loadTenant(p[1]));
  if (p[0] === 't' && p[2] === 'slots' && m === 'GET') return publicSlots(await loadTenant(p[1]), req.query);
  if (p[0] === 't' && p[2] === 'book' && m === 'POST') return publicBook(await loadTenant(p[1]), req);
  if (p[0] === 'trial' && p[1] === 'check' && m === 'POST') { await trialOpen(req); return { ok: true }; }
  if (p[0] === 'trial' && p.length === 1 && m === 'POST') return redeemTrial(req);
  // Angemeldet
  if (p[0] === 'me' && m === 'GET') {
    const me = await whoAmI(req), L = await sel('members', `uid=eq.${q(me.uid)}&select=tenant,role,tenants(name)`);
    return { uid: me.uid, email: me.email, super: me.sup, tenants: Object.fromEntries(L.map(x => [x.tenant, { role: x.role, name: (x.tenants && x.tenants.name) || x.tenant }])) };
  }
  if (p[0] === 't' && p[2] === 'members') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    if (m === 'POST' && p[3] && p[4] === 'link') return memberLink(tn.slug, p[3], req.appUrl);
    if (m === 'POST' && !p[3]) return addMember(tn.slug, (req.body || {}).email, (req.body || {}).role || 'staff', req.appUrl);
    if (m === 'DELETE' && p[3]) return removeMember(tn.slug, p[3]);
  }
  if (p[0] === 't' && p[2] === 'requests' && p[3] && p[4] === 'answered' && m === 'POST') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    if (!await roleIn(tn.slug, me.uid)) throw new Err(403, 'verboten', 'Kein Zugriff auf diesen Betrieb.');
    return requestAnswered(tn, p[3]);
  }
  if (p[0] === 't' && p[2] === 'device' && m === 'POST') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    return deviceLink(tn.slug);
  }
  if (p[0] === 't' && p[2] === 'codes' && m === 'POST') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    return makeCode(tn.slug, (req.body || {}).label);
  }
  if (p[0] === 'admin' && p[1] === 'trials') {
    const me = await whoAmI(req); needSuper(me);
    if (m === 'GET') return listTrials();
    if (m === 'POST') return makeTrial((req.body || {}).label);
    if (m === 'DELETE' && p[2]) { const c = trialNorm(p[2]), t = (await sel('trials', 'code=eq.' + q(c)))[0]; if (t && t.used) throw bad('Dieser Code wurde schon eingelöst.'); await del('trials', 'code=eq.' + q(c)); return { ok: true }; }
  }
  if (p[0] === 'admin' && p[1] === 'tenants') {
    const me = await whoAmI(req); needSuper(me);
    if (m === 'GET' && !p[2]) return { tenants: (await sel('tenants', 'select=slug,name,active,created')).map(x => ({ slug: x.slug, name: x.name, active: x.active !== false, created: x.created || 0 })) };
    if (m === 'POST' && !p[2]) return createTenant(req.body || {}, req.appUrl);
    if (m === 'PATCH' && p[2]) {
      await loadTenant(p[2], { mustBeActive: false });
      const b = req.body || {}, up = {};
      if (typeof b.active === 'boolean') up.active = b.active;
      if (b.name) up.name = str(b.name, 80);
      if (b.phone != null) up.phone = str(b.phone, 40);
      if (b.layout) { const l = cleanLayout(typeof b.layout === 'string' ? LAYOUTS[b.layout] : b.layout); if (!l) throw bad('Der Raumplan ist nicht gültig.'); up.layout = l; }
      if (Object.keys(up).length) await upd('tenants', 'slug=eq.' + q(p[2]), up);
      return { ok: true };
    }
  }
  throw new Err(404, 'unbekannt', 'Nicht gefunden.');
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS', 'Access-Control-Max-Age': '86400' };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
// Adresse der App, in die Passwort-Links führen: nur die eigene Seite oder eine lokale Testseite
const appUrlOf = h => { const o = h.get('origin') || ''; const okay = env('APP_ORIGINS').split(',').map(s => s.trim()).filter(Boolean); return okay.includes(o) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o) ? o + '/app' : (okay[0] ? okay[0] + '/app' : ''); };

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const u = new URL(request.url), seg = u.pathname.split('/').filter(Boolean), at = seg.indexOf('api');
  let body = null; if (!['GET', 'DELETE'].includes(request.method)) { try { body = await request.json(); } catch (e) { body = null; } }
  const h = request.headers;
  const req = {
    method: request.method, path: (at >= 0 ? seg.slice(at + 1) : seg).map(decodeURIComponent), query: Object.fromEntries(u.searchParams), body, auth: h.get('authorization') || '',
    ip: (h.get('cf-connecting-ip') || h.get('x-forwarded-for') || '').split(',')[0].trim() || 'unbekannt', appUrl: appUrlOf(h),
  };
  let res;
  try { res = json(200, await route(req)); }
  catch (e) {
    if (e instanceof Err) res = json(e.status, { error: e.code, message: e.message });
    else { console.error(e); res = json(500, { error: 'fehler', message: 'Das hat gerade nicht geklappt. Bitte später nochmal versuchen.' }); }
  }
  // Mails gehen nach der Antwort raus, damit der Gast nicht warten muss
  const rest2 = Promise.allSettled(later.splice(0));
  try { EdgeRuntime.waitUntil(rest2); } catch (e) { await rest2; }
  return res;
});
