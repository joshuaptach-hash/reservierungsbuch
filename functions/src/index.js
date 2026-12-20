// Server: Online-Buchung für Gäste (ohne Login) und Verwaltung von Betrieben und Mitarbeitern.
// Gäste lesen nie direkt aus der Datenbank. Sie bekommen nur „frei / ausgebucht / Anfrage möglich“.
import { onRequest } from 'firebase-functions/v2/https';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { defineString, defineSecret } from 'firebase-functions/params';
import nodemailer from 'nodemailer';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createHash, randomBytes } from 'node:crypto';
import { makeCore, cleanCfg, cleanLayout, min, reD, reT, reMail, str, num, pad } from '../../shared/core.js';
import { LAYOUTS } from '../../shared/layouts.js';

initializeApp();
setGlobalOptions({ region: 'europe-west3', maxInstances: 10 });
const db = getFirestore();
const SUPER_UIDS = defineString('SUPER_UIDS', { default: '' }); // Nutzer-IDs des Betreibers, mit Komma getrennt
// Mailversand: SMTP_URL als Secret (z. B. smtps://nutzer:passwort@smtp.anbieter.de:465), MAIL_FROM als Absender.
// Ohne SMTP_URL werden Mails nur vorgemerkt und nicht verschickt.
const SMTP_URL = defineSecret('SMTP_URL');
const MAIL_FROM = defineString('MAIL_FROM', { default: '' });

const HORIZON = 60;      // so viele Tage im Voraus kann online gebucht werden
const LEAD = 30;         // Minuten Vorlauf für Online-Buchungen am selben Tag
const PER_HOUR = 10;      // Online-Buchungen pro Stunde, Betrieb und Anschluss
const RESERVED = ['api', 'app', 'r', 'admin', 'www', 'login', 'static', 'assets'];

class Err extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
const bad = (msg, code = 'ungueltig') => new Err(400, code, msg);

const nowIn = tz => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, m: +p.hour * 60 + +p.minute };
};
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); };

async function loadTenant(slug, { mustBeActive = true } = {}) {
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug || '')) throw new Err(404, 'unbekannt', 'Diesen Betrieb gibt es nicht.');
  const sn = await db.doc('tenants/' + slug).get();
  if (!sn.exists) throw new Err(404, 'unbekannt', 'Diesen Betrieb gibt es nicht.');
  const t = sn.data();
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
const dayBookings = async (ref, d) => (await ref.where('d', '==', d).get()).docs.map(x => ({ id: x.id, ...x.data() }));

function guestInput(tn, core, q) {
  const now = nowIn(tn.tz), d = str(q.d, 10), p = Math.round(num(q.p)), art = str(q.art, 20) || 'tisch';
  if (!reD.test(d) || d < now.d || d > addDays(now.d, HORIZON)) throw bad('Dieser Tag kann online nicht gebucht werden.');
  if (!(p >= 1 && p <= 500)) throw bad('Bitte die Personenzahl prüfen.');
  if (art !== 'tisch' && !(core.isRoomUnit(art) && core.seats(art) > 0)) throw bad('Diese Auswahl gibt es nicht.');
  return { now, d, p, art };
}

// ---- Mails: werden in der Sammlung „mail“ vorgemerkt und von sendMail verschickt ----
const WDL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const longDate = d => { const x = new Date(d + 'T12:00:00Z'); return `${WDL[x.getUTCDay()]}, ${x.getUTCDate()}.${x.getUTCMonth() + 1}.${x.getUTCFullYear()}`; };
const one = s => String(s || '').replace(/[\r\n]+/g, ' ').trim(); // keine Zeilenumbrüche in Betreff und Kopfzeilen
function queueMail(batchOrNull, tn, to, subject, text) {
  if (!reMail.test(to || '')) return null;
  const ref = db.collection('mail').doc();
  const data = { to, tenant: tn.slug, from: one(tn.name), replyTo: tn.mail || '', subject: one(subject).slice(0, 200), text, state: 'neu', c: Date.now(), exp: new Date(Date.now() + 30 * 864e5) };
  return batchOrNull ? batchOrNull.set(ref, data) : ref.set(data);
}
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

async function publicSlots(tn, q) {
  const ref = db.collection(`tenants/${tn.slug}/bookings`);
  const pre = makeCore(tn.layout, tn.cfg, () => []), { now, d, p, art } = guestInput(tn, pre, q);
  const list = await dayBookings(ref, d), core = makeCore(tn.layout, tn.cfg, () => list);
  const mx = art === 'tisch' ? core.maxSeats() : core.seats(art);
  return { d, p, art, rq: core.isReq(art, p), mx, slots: core.slotsFor(d).map(t => ({ t, s: slotState(core, now, d, t, p, art) })) };
}

// Buchen mehrere im selben Augenblick, kann die Datenbank eine Transaktion abbrechen (ABORTED). Dann noch einmal versuchen.
async function txRetry(fn, tries = 4) {
  for (let i = 1; ; i++) {
    try { return await db.runTransaction(fn); }
    catch (e) { if (e instanceof Err || !(e && (e.code === 10 || /ABORTED|lock timeout|contention/i.test(String(e.message)))) || i >= tries) throw e; await new Promise(r => setTimeout(r, 120 * i + Math.random() * 200)); }
  }
}

async function rateLimit(tn, req, msg = 'Zu viele Reservierungen in kurzer Zeit. Bitte ruft kurz an.') {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || 'unbekannt';
  const hour = Math.floor(Date.now() / 36e5), id = createHash('sha256').update(tn.slug + '|' + ip).digest('hex').slice(0, 24) + '-' + hour;
  const ref = db.doc('ratelimits/' + id);
  await db.runTransaction(async tx => {
    const sn = await tx.get(ref), n = sn.exists ? sn.data().n || 0 : 0;
    if (n >= PER_HOUR) throw new Err(429, 'zuviel', msg);
    tx.set(ref, { n: n + 1, exp: new Date((hour + 2) * 36e5) });
  });
}

async function publicBook(tn, req) {
  const q = req.body || {};
  if (str(q.website)) return { ok: true, kind: 'booking' }; // Honigtopf-Feld: Bots füllen es aus, Menschen sehen es nicht
  const ref = db.collection(`tenants/${tn.slug}/bookings`);
  const pre = makeCore(tn.layout, tn.cfg, () => []), { now, d, p, art } = guestInput(tn, pre, q);
  const t = str(q.t, 5), n = one(str(q.n, 80)), ph = one(str(q.ph, 40)), msg = str(q.msg, 500), occ = one(str(q.occ, 40)), em = str(q.em, 120).toLowerCase();
  if (em && !reMail.test(em)) throw bad('Bitte die E-Mail-Adresse prüfen oder das Feld leer lassen.');
  if (!reT.test(t) || !pre.slotsFor(d).includes(t)) throw bad('Diese Uhrzeit kann nicht gebucht werden.');
  if (n.length < 2) throw bad('Bitte einen Namen angeben.');
  if (ph.replace(/\D/g, '').length < 5) throw bad('Bitte eine Telefonnummer angeben.');
  await rateLimit(tn, req);
  const c = Date.now();
  if (pre.isReq(art, p)) {
    const list = await dayBookings(ref, d), core = makeCore(tn.layout, tn.cfg, () => list), s = slotState(core, now, d, t, p, art);
    if (s !== 'anfrage') throw new Err(409, 'voll', 'Diese Uhrzeit ist leider nicht mehr möglich.');
    const r = { d, t, p, n, ph, em, msg, occ: occ || 'Sonstiges', wish: art, c, st: 'offen', src: 'Online' };
    await db.collection(`tenants/${tn.slug}/requests`).add(r);
    await Promise.all([em && queueMail(null, tn, em, ...mails.requested(tn, r)), tn.mail && queueMail(null, tn, tn.mail, ...mails.notify(tn, r, 'request'))]);
    return { ok: true, kind: 'request', d, t, p, mail: !!em };
  }
  await txRetry(async tx => {
    const list = (await tx.get(ref.where('d', '==', d))).docs.map(x => ({ id: x.id, ...x.data() }));
    const core = makeCore(tn.layout, tn.cfg, () => list);
    if (slotState(core, now, d, t, p, art) !== 'frei') throw new Err(409, 'voll', 'Diese Uhrzeit ist leider gerade vergeben worden. Bitte wählt eine andere.');
    tx.set(ref.doc(), { d, t, p, n, ph, em, msg, s: 'Online', tb: core.fit(d, t, p, art)[0].id, tx: '', c, a: false });
  });
  const b = { d, t, p, n, ph, em, msg }, was = art === 'tisch' ? 'Ein Tisch' : pre.RN[art.slice(5)].name;
  await Promise.all([em && queueMail(null, tn, em, ...mails.booked(tn, b, was)), tn.mail && queueMail(null, tn, tn.mail, ...mails.notify(tn, b, 'booking'))]);
  return { ok: true, kind: 'booking', d, t, p, mail: !!em };
}

// ---- Angemeldete Nutzer ----
async function whoAmI(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) throw new Err(401, 'anmelden', 'Bitte anmelden.');
  let tok; try { tok = await getAuth().verifyIdToken(m[1]); } catch (e) { throw new Err(401, 'anmelden', 'Bitte neu anmelden.'); }
  const sup = SUPER_UIDS.value().split(',').map(s => s.trim()).filter(Boolean).includes(tok.uid);
  return { uid: tok.uid, email: tok.email || '', sup };
}
const roleIn = async (slug, uid) => { const sn = await db.doc(`tenants/${slug}/members/${uid}`).get(); return sn.exists ? sn.data().role : null; };
async function needOwner(me, slug) { if (!me.sup && await roleIn(slug, me.uid) !== 'owner') throw new Err(403, 'verboten', 'Das darf nur der Inhaber.'); }
const needSuper = me => { if (!me.sup) throw new Err(403, 'verboten', 'Nur für den Betreiber.'); };

async function addMember(slug, tenantName, emailRaw, role) {
  const email = str(emailRaw, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Bitte eine gültige E-Mail-Adresse angeben.');
  if (!['owner', 'staff'].includes(role)) throw bad('Unbekannte Rolle.');
  let user, isNew = false;
  try { user = await getAuth().getUserByEmail(email); }
  catch (e) { user = await getAuth().createUser({ email, password: randomBytes(24).toString('base64url') }); isNew = true; }
  const batch = db.batch();
  batch.set(db.doc(`tenants/${slug}/members/${user.uid}`), { uid: user.uid, email, role, added: Date.now() });
  batch.set(db.doc('users/' + user.uid), { email, tenants: { [slug]: { role, name: tenantName } } }, { merge: true });
  await batch.commit();
  let link = null; // Link, mit dem ein neuer Nutzer sein Passwort festlegt
  if (isNew) try { link = await getAuth().generatePasswordResetLink(email); } catch (e) { link = null; }
  return { uid: user.uid, email, role, isNew, link };
}

// Zugangslink für Geräte: ein eigenes Konto je Betrieb mit der Rolle Personal. Der geheime Teil des Links ist dessen Passwort,
// gespeichert wird er nirgends im Klartext. Ein neuer Link ersetzt das Passwort und sperrt damit den alten aus.
const deviceEmail = slug => `geraet.${slug}@${process.env.GCLOUD_PROJECT || 'demo-resbuch'}.firebaseapp.com`;
async function deviceLink(slug, tenantName) {
  const email = deviceEmail(slug), secret = randomBytes(24).toString('base64url');
  let user = null; try { user = await getAuth().getUserByEmail(email); } catch (e) { user = null; }
  if (user) await getAuth().updateUser(user.uid, { password: secret }); else user = await getAuth().createUser({ email, password: secret });
  const batch = db.batch();
  batch.set(db.doc(`tenants/${slug}/members/${user.uid}`), { uid: user.uid, email, role: 'staff', device: true, added: Date.now() });
  batch.set(db.doc('users/' + user.uid), { email, tenants: { [slug]: { role: 'staff', name: tenantName } } }, { merge: true });
  await batch.commit();
  return { key: slug + '.' + secret };
}

// Testcodes: acht Zeichen, die man auf der Anmeldeseite eintippt. Der Code ist zugleich das Passwort
// eines eigenen Kontos; die Kontoadresse ergibt sich aus dem Hash, damit man sie nicht raten kann.
const CODEABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codeEmail = code => `code.${createHash('sha256').update(code).digest('hex').slice(0, 24)}@${process.env.GCLOUD_PROJECT || 'demo-resbuch'}.firebaseapp.com`;
async function makeCode(slug, tenantName, label) {
  const col = db.collection(`tenants/${slug}/members`);
  if ((await col.where('code', '==', true).get()).size >= 20) throw bad('Mehr als 20 Gerätecodes gehen nicht. Bitte erst alte entfernen.');
  const rnd = randomBytes(8); let code = ''; for (let i = 0; i < 8; i++) code += CODEABC[rnd[i] % CODEABC.length];
  const email = codeEmail(code), user = await getAuth().createUser({ email, password: code });
  const batch = db.batch();
  batch.set(col.doc(user.uid), { uid: user.uid, email, role: 'staff', code: true, label: str(label, 40) || 'Gerätecode', added: Date.now() });
  batch.set(db.doc('users/' + user.uid), { email, tenants: { [slug]: { role: 'staff', name: tenantName } } }, { merge: true });
  await batch.commit();
  return { code: code.slice(0, 4) + '-' + code.slice(4) };
}

async function removeMember(slug, uid) {
  const col = db.collection(`tenants/${slug}/members`), sn = await col.doc(uid).get();
  if (!sn.exists) return { ok: true };
  if (sn.data().role === 'owner' && (await col.where('role', '==', 'owner').get()).size <= 1) throw bad('Der letzte Inhaber kann nicht entfernt werden.');
  const batch = db.batch();
  batch.delete(col.doc(uid));
  batch.set(db.doc('users/' + uid), { tenants: { [slug]: FieldValue.delete() } }, { merge: true });
  await batch.commit();
  if (sn.data().code) { await db.doc('users/' + uid).delete(); await getAuth().deleteUser(uid).catch(() => {}); }
  return { ok: true };
}

async function createTenant(q) {
  const slug = str(q.slug, 31).toLowerCase(), name = str(q.name, 80);
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug) || RESERVED.includes(slug)) throw bad('Kurzname: 2 bis 31 Zeichen, nur Kleinbuchstaben, Ziffern und Bindestrich.');
  if (name.length < 2) throw bad('Bitte einen Namen für den Betrieb angeben.');
  const layout = cleanLayout(typeof q.layout === 'string' ? LAYOUTS[q.layout] : q.layout) || LAYOUTS.standard;
  const ref = db.doc('tenants/' + slug);
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).exists) throw new Err(409, 'vergeben', 'Diesen Kurznamen gibt es schon.');
    tx.set(ref, { name, active: true, tz: 'Europe/Berlin', layout, cfg: cleanCfg(null, layout), phone: str(q.phone, 40), created: Date.now() });
  });
  const owner = q.ownerEmail ? await addMember(slug, name, q.ownerEmail, 'owner') : null;
  return { slug, name, owner };
}

// Testcodes für neue Betriebe: Wer einen Code einlöst, legt ein eigenes Konto und einen eigenen, leeren Betrieb an.
const trialNorm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const trialShow = c => c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8);
const TRIAL_LIMIT = 'Zu viele Versuche. Bitte in einer Stunde noch einmal.';
async function makeTrial(label) {
  const rnd = randomBytes(8); let code = 'TEST'; for (let i = 0; i < 8; i++) code += CODEABC[rnd[i] % CODEABC.length];
  await db.doc('trials/' + code).create({ code, label: str(label, 60), created: Date.now(), used: false });
  return { code: trialShow(code) };
}
async function listTrials() {
  const sn = await db.collection('trials').get();
  return { trials: sn.docs.map(x => x.data()).sort((a, b) => b.created - a.created).map(t => ({ code: trialShow(t.code), label: t.label || '', used: !!t.used, tenant: t.tenant || '', tenantName: t.tenantName || '', email: t.email || '', created: t.created, usedAt: t.usedAt || 0 })) };
}
async function trialOpen(req) {
  await rateLimit({ slug: '_test' }, req, TRIAL_LIMIT);
  const code = trialNorm((req.body || {}).code), sn = /^TEST[A-Z0-9]{8}$/.test(code) ? await db.doc('trials/' + code).get() : null;
  if (!sn || !sn.exists) throw new Err(404, 'code', 'Diesen Testcode gibt es nicht.');
  if (sn.data().used) throw new Err(409, 'code', 'Dieser Testcode wurde schon eingelöst. Bitte mit E-Mail und Passwort anmelden.');
  return { ref: sn.ref, code };
}
const slugOf = name => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
async function redeemTrial(req) {
  const q = req.body || {};
  if (str(q.website)) return { ok: true };
  const name = str(q.name, 80), email = str(q.email, 120).toLowerCase(), pw = typeof q.password === 'string' ? q.password : '';
  if (name.length < 2) throw bad('Bitte einen Namen für den Betrieb angeben.');
  if (!reMail.test(email)) throw bad('Bitte eine gültige E-Mail-Adresse eingeben.');
  if (pw.length < 8 || pw.length > 100) throw bad('Das Passwort braucht mindestens 8 Zeichen.');
  const { ref, code } = await trialOpen(req);
  // Code zuerst belegen, damit ihn nicht zwei gleichzeitig einlösen
  await db.runTransaction(async tx => { const sn = await tx.get(ref); if (!sn.exists || sn.data().used) throw new Err(409, 'code', 'Dieser Testcode wurde schon eingelöst.'); tx.update(ref, { used: true, usedAt: Date.now() }); });
  let uid = null, slug = null;
  try {
    try { uid = (await getAuth().createUser({ email, password: pw })).uid; }
    catch (e) { throw e && e.code === 'auth/email-already-exists' ? new Err(409, 'konto', 'Für diese E-Mail gibt es schon ein Konto. Bitte eine andere nehmen oder normal anmelden.') : bad('Das Konto konnte nicht angelegt werden. Bitte E-Mail und Passwort prüfen.'); }
    let base = slugOf(name); if (base.length < 2 || RESERVED.includes(base)) base = 'betrieb';
    for (let i = 1; !slug; i++) {
      const s = i === 1 ? base : base + '-' + i;
      try { await createTenant({ slug: s, name }); slug = s; } catch (e) { if (!(e instanceof Err) || e.status !== 409 || i > 30) throw e; }
    }
    const batch = db.batch();
    batch.set(db.doc(`tenants/${slug}/members/${uid}`), { uid, email, role: 'owner', added: Date.now() });
    batch.set(db.doc('users/' + uid), { email, tenants: { [slug]: { role: 'owner', name } } }, { merge: true });
    batch.update(db.doc('tenants/' + slug), { trial: true, trialCode: code });
    batch.update(ref, { tenant: slug, tenantName: name, email });
    await batch.commit();
  } catch (e) {
    if (slug) await db.doc('tenants/' + slug).delete().catch(() => {});
    if (uid) await getAuth().deleteUser(uid).catch(() => {});
    await ref.update({ used: false, usedAt: FieldValue.delete() }).catch(() => {});
    throw e;
  }
  return { ok: true, slug };
}

async function route(req) {
  const p = req.path.replace(/^\/api(?=\/|$)/, '').split('/').filter(Boolean), m = req.method;
  // Gäste
  if (p[0] === 't' && p[1] && p.length === 2 && m === 'GET') return publicInfo(await loadTenant(p[1]));
  if (p[0] === 't' && p[2] === 'slots' && m === 'GET') return publicSlots(await loadTenant(p[1]), req.query);
  if (p[0] === 't' && p[2] === 'book' && m === 'POST') return publicBook(await loadTenant(p[1]), req);
  if (p[0] === 'trial' && p[1] === 'check' && m === 'POST') { await trialOpen(req); return { ok: true }; }
  if (p[0] === 'trial' && p.length === 1 && m === 'POST') return redeemTrial(req);
  // Angemeldet
  if (p[0] === 'me' && m === 'GET') {
    const me = await whoAmI(req), sn = await db.doc('users/' + me.uid).get();
    return { uid: me.uid, email: me.email, super: me.sup, tenants: (sn.exists && sn.data().tenants) || {} };
  }
  if (p[0] === 't' && p[2] === 'members') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    if (m === 'POST') return addMember(tn.slug, tn.name, (req.body || {}).email, (req.body || {}).role || 'staff');
    if (m === 'DELETE' && p[3]) return removeMember(tn.slug, p[3]);
  }
  if (p[0] === 't' && p[2] === 'device' && m === 'POST') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    return deviceLink(tn.slug, tn.name);
  }
  if (p[0] === 't' && p[2] === 'codes' && m === 'POST') {
    const me = await whoAmI(req), tn = await loadTenant(p[1], { mustBeActive: false });
    await needOwner(me, tn.slug);
    return makeCode(tn.slug, tn.name, (req.body || {}).label);
  }
  if (p[0] === 'admin' && p[1] === 'trials') {
    const me = await whoAmI(req); needSuper(me);
    if (m === 'GET') return listTrials();
    if (m === 'POST') return makeTrial((req.body || {}).label);
    if (m === 'DELETE' && p[2]) { const r = db.doc('trials/' + trialNorm(p[2])), sn = await r.get(); if (sn.exists && sn.data().used) throw bad('Dieser Code wurde schon eingelöst.'); await r.delete(); return { ok: true }; }
  }
  if (p[0] === 'admin' && p[1] === 'tenants') {
    const me = await whoAmI(req); needSuper(me);
    if (m === 'GET' && !p[2]) return { tenants: (await db.collection('tenants').get()).docs.map(x => ({ slug: x.id, name: x.data().name, active: x.data().active !== false, created: x.data().created || 0 })) };
    if (m === 'POST' && !p[2]) return createTenant(req.body || {});
    if (m === 'PATCH' && p[2]) {
      await loadTenant(p[2], { mustBeActive: false });
      const q = req.body || {}, up = {};
      if (typeof q.active === 'boolean') up.active = q.active;
      if (q.name) up.name = str(q.name, 80);
      if (q.phone != null) up.phone = str(q.phone, 40);
      if (q.layout) { const l = cleanLayout(typeof q.layout === 'string' ? LAYOUTS[q.layout] : q.layout); if (!l) throw bad('Der Raumplan ist nicht gültig.'); up.layout = l; }
      if (Object.keys(up).length) await db.doc('tenants/' + p[2]).update(up);
      return { ok: true };
    }
  }
  throw new Err(404, 'unbekannt', 'Nicht gefunden.');
}

export const api = onRequest({ cors: true }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await route(req)); }
  catch (e) {
    if (e instanceof Err) return res.status(e.status).json({ error: e.code, message: e.message });
    console.error(e);
    res.status(500).json({ error: 'fehler', message: 'Das hat gerade nicht geklappt. Bitte später nochmal versuchen.' });
  }
});

// Antwort auf eine Anfrage: Der Gast bekommt eine Mail, sobald in der App angenommen oder abgelehnt wurde
export const requestAnswered = onDocumentUpdated('tenants/{tid}/requests/{rid}', async ev => {
  const a = ev.data.before.data(), b = ev.data.after.data();
  if (a.st !== 'offen' || !['angenommen', 'abgelehnt'].includes(b.st) || !reMail.test(b.em || '')) return;
  const tn = await loadTenant(ev.params.tid, { mustBeActive: false });
  const r = { d: str(b.d, 10), t: str(b.t, 5), p: Math.round(num(b.p)), n: one(str(b.n, 80)), occ: one(str(b.occ, 40)), why: str(b.why, 500) };
  await queueMail(null, tn, b.em, ...(b.st === 'angenommen' ? mails.accepted(tn, r) : mails.rejected(tn, r)));
});

// Verschickt vorgemerkte Mails
export const sendMail = onDocumentCreated({ document: 'mail/{id}', secrets: [SMTP_URL] }, async ev => {
  const ref = ev.data.ref;
  const m = await db.runTransaction(async tx => { const sn = await tx.get(ref); if (!sn.exists || sn.data().state !== 'neu') return null; tx.update(ref, { state: 'sende' }); return sn.data(); });
  if (!m) return; // schon in Arbeit oder erledigt
  let url = ''; try { url = SMTP_URL.value(); } catch (e) {}
  if (!url || url === 'aus') { await ref.update({ state: 'kein-versand' }); return; } // 'aus': Secret angelegt, aber noch kein Mailanbieter
  try {
    const tp = url === 'test' ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport(url);
    const from = MAIL_FROM.value();
    await tp.sendMail({ from: from ? { name: m.from, address: from.replace(/^.*<|>.*$/g, '') } : undefined, to: m.to, replyTo: m.replyTo || undefined, subject: m.subject, text: m.text });
    await ref.update({ state: 'gesendet', sent: Date.now() });
  } catch (e) { console.error('Mail', e); await ref.update({ state: 'fehler', err: String(e && e.message || e).slice(0, 300) }); }
});
