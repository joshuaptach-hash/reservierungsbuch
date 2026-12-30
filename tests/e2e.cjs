// Gesamttest gegen die lokale Supabase-Umgebung (npx supabase start) und die gebaute Webseite: npm test
const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:5000', SB = 'http://127.0.0.1:54321';
// Allgemein bekannte Schlüssel der lokalen Testumgebung
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';
const SERVICE = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';
const SUPER = '00000000-0000-4000-8000-000000000001';
const jf = async (url, { method = 'GET', key = SERVICE, token, body, prefer } = {}) => {
  const r = await fetch(url, { method, headers: { apikey: key, Authorization: 'Bearer ' + (token || key), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
  return { status: r.status, ok: r.ok, j };
};
const pg = (path, o) => jf(SB + '/rest/v1/' + path, o);
const e = encodeURIComponent;
// Kleiner Ersatz für die frühere Datenbank-Schnittstelle der Tests: Pfade wie tenants/<betrieb>/bookings/<id>
const rowOut = (table, x) => table === 'tenants' ? x : table === 'mail' ? { ...x, text: x.body, replyTo: x.reply_to } : ['bookings', 'requests'].includes(table) ? { ...x.doc, d: x.d } : x;
const merge = (a, b) => { const o = { ...a }; for (const k of Object.keys(b)) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a && a[k] && typeof a[k] === 'object' ? merge(a[k], b[k]) : b[k]; return o; };
const db = {
  doc(path) {
    const p = path.split('/'), slug = p[1], sub = p[2], id = p[3];
    const get = async () => { const r = await pg(sub ? `${sub}?tenant=eq.${e(slug)}&id=eq.${e(id)}` : `tenants?slug=eq.${e(slug)}`); const x = (r.j || [])[0]; return { exists: !!x, data: () => rowOut(sub || 'tenants', x) }; };
    const write = async (data, opt) => {
      if (sub) { const { d, ...doc } = data; const r = await pg(`${sub}?on_conflict=tenant,id`, { method: 'POST', prefer: 'resolution=merge-duplicates', body: { tenant: slug, id, d, doc: { d, ...doc } } }); if (!r.ok) throw new Error(JSON.stringify(r.j)); return; }
      const cur = (await get()).data(), next = opt && opt.merge ? merge(cur, data) : data, patch = {}; for (const k of Object.keys(data)) patch[k] = next[k];
      const r = await pg(`tenants?slug=eq.${e(slug)}`, { method: 'PATCH', body: patch }); if (!r.ok) throw new Error(JSON.stringify(r.j));
    };
    return { get, set: write, update: d => write(d, { merge: false }) };
  },
  collection(path) {
    const p = path.split('/'), table = p[2] || p[0], slug = p[2] ? p[1] : null, conds = [];
    const q = { where(k, op, v) { conds.push([k, v]); return q; }, async get() { const r = await pg(table + (slug ? `?tenant=eq.${e(slug)}` : '')); const L = (r.j || []).map(x => rowOut(table, x)).filter(x => conds.every(([k, v]) => x[k] === v)); return { size: L.length, docs: L.map(x => ({ data: () => x })) }; } };
    return q;
  },
};
const uidOf = async email => (await pg('rpc/uid_by_email', { method: 'POST', body: { e: email } })).j;
const getAuth = () => ({
  createUser: async ({ uid, email, password }) => { const r = await jf(SB + '/auth/v1/admin/users', { method: 'POST', body: { ...(uid ? { id: uid } : {}), email, password, email_confirm: true } }); if (!r.ok) throw new Error(JSON.stringify(r.j)); return { uid: r.j.id }; },
  getUserByEmail: async email => ({ uid: await uidOf(email) }),
  updateUser: async (uid, patch) => { const r = await jf(SB + '/auth/v1/admin/users/' + uid, { method: 'PUT', body: patch }); if (!r.ok) throw new Error(JSON.stringify(r.j)); },
});
let pass = 0, failN = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ok  ' + name); } else { failN++; console.log('FEHLER ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } };
let ipN = 0;
const api = async (path, { method = 'GET', body, token, ip } = {}) => {
  const r = await fetch(SB + '/functions/v1/api' + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip || '10.1.0.' + (++ipN), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) {}
  return { status: r.status, ...j };
};
const signIn = async (email, password) => ((await jf(SB + '/auth/v1/token?grant_type=password', { method: 'POST', key: ANON, body: { email, password } })).j || {}).access_token;
const setPw = async (email, password) => { const u = await getAuth().getUserByEmail(email); await getAuth().updateUser(u.uid, { password }); return u.uid; };
const until = async (fn, ms = 6000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 150)); } return v; };
// Liest wie die App mit dem Schlüssel eines Nutzers (oder ganz ohne Anmeldung). 200 = es kommt etwas zurück, 403 = nichts zu sehen.
const tableOf = path => { const p = path.split('/'); return p[2] ? [p[2], `tenant=eq.${e(p[1])}`] : p[0] === 'tenants' ? ['tenants', `slug=eq.${e(p[1])}`] : [p[0], '']; };
const fsGet = async (path, token) => { const [t, f] = tableOf(path), r = await pg(`${t}?${f}`, { key: ANON, token }); return r.ok && Array.isArray(r.j) && r.j.length ? 200 : 403; };
const login = async (page, email, pw) => { await page.goto(BASE + '/app'); await page.waitForSelector('#vLogin:not([hidden])'); await page.fill('#lemail', email); await page.fill('#lpw', pw); await page.click('#lgo'); };

(async () => {
  // Nach dem Zurücksetzen der Datenbank brauchen die Dienste einen Moment
  for (let i = 0; i < 60; i++) { const up = await Promise.all([fetch(SB + '/auth/v1/health', { headers: { apikey: ANON } }), fetch(SB + '/functions/v1/api/t/gibt-es-nicht'), fetch(SB + '/rest/v1/tenants?select=slug', { headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE } })]).then(r => r[0].status === 200 && r[1].status === 404 && r[2].status === 200).catch(() => false); if (up) break; await new Promise(r => setTimeout(r, 1000)); }
  await getAuth().createUser({ uid: SUPER, email: 'betreiber@test.de', password: 'betreiber123' });
  const browser = await chromium.launch(), errs = [];
  const ctx = async (w = 1280, h = 800) => { const c = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: 'dark', deviceScaleFactor: process.env.SHOTS ? 2 : 1 }); const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept()); return p; };

  console.log('1 Betreiber legt Betriebe an');
  const sup = await ctx();
  await login(sup, 'betreiber@test.de', 'betreiber123');
  await sup.waitForSelector('#sup:not([hidden])');
  await sup.fill('#sname', 'Sportheim Test'); ok(await sup.inputValue('#sslug') === 'sportheim-test', 'Kurzname wird vorgeschlagen');
  await sup.fill('#sslug', 'sportheim'); await sup.fill('#sowner', 'Chefin@Test.de'); await sup.fill('#sphone', '06800 123'); await sup.selectOption('#slay', 'sportheim');
  await sup.click('#fs button[type=submit]'); await sup.waitForFunction(() => /ist angelegt/.test(document.getElementById('smsg').textContent));
  ok(/Schick diesen Link weiter/.test(await sup.textContent('#smsg')), 'Einladungslink für neuen Inhaber');
  await sup.waitForSelector('[data-join="sportheim"]'); ok(true, 'Betrieb steht in der Liste, Betreiber hat keinen Zugang zu Daten');
  const supTok = await signIn('betreiber@test.de', 'betreiber123');
  const t2 = await api('/admin/tenants', { method: 'POST', token: supTok, body: { slug: 'linde', name: 'Gasthaus Linde', ownerEmail: 'wirt@test.de' } });
  ok(t2.slug === 'linde', 'zweiter Betrieb über die Schnittstelle', t2);
  ok((await api('/admin/tenants', { method: 'POST', token: supTok, body: { slug: 'linde', name: 'Nochmal', ownerEmail: 'a@b.de' } })).status === 409, 'Kurzname doppelt wird abgelehnt');
  ok((await api('/admin/tenants', { method: 'POST', token: supTok, body: { slug: 'api', name: 'Xy' } })).status === 400, 'reservierter Kurzname wird abgelehnt');
  await setPw('chefin@test.de', 'chefin123'); await setPw('wirt@test.de', 'wirt1234');
  const chefTok = await signIn('chefin@test.de', 'chefin123'), wirtTok = await signIn('wirt@test.de', 'wirt1234');
  ok((await api('/admin/tenants', { token: chefTok })).status === 403, 'Inhaber darf keine Betriebe verwalten');
  ok((await api('/admin/tenants', {})).status === 401, 'ohne Anmeldung keine Verwaltung');

  await db.doc('tenants/sportheim').set({ cfg: { mail: 'info@sportheim.test' } }, { merge: true });
  // Die Vorlage hat einen Biergarten. Für die Prüfungen zu komplett buchbaren Räumen steht hier noch die alte Kegelbahn,
  // sie wird in 7c wie beim echten Betrieb durch den Biergarten ersetzt.
  const tpl = (await db.doc('tenants/sportheim').get()).data().layout, bg = tpl.tables.filter(t => t.r === 'B');
  ok(tpl.rooms.some(r => r.name === 'Biergarten' && r.off === 1) && bg.length === 10 && !tpl.rooms.some(r => r.name === 'Kegelbahn'), 'Vorlage Sportheim hat einen Biergarten mit zehn Tischen', tpl.rooms);
  await db.doc('tenants/sportheim').update({ layout: { rooms: tpl.rooms.map(r => r.id === 'B' ? { id: 'K', name: 'Kegelbahn', whole: 1, cap: 12, only: 1, art: 'kegel', guestSub: 'ganze Bahn' } : r), tables: tpl.tables.filter(t => t.r !== 'B') } });
  const mailsTo = async to => (await db.collection('mail').where('to', '==', to).get()).docs.map(x => x.data());
  console.log('2 Gäste-Schnittstelle');
  const info = await api('/t/sportheim');
  ok(info.name === 'Sportheim Test' && info.arts.length === 3 && info.arts[0].id === 'tisch', 'Infos für Gäste', info.arts);
  ok(!('layout' in info) && !('cfg' in info), 'keine internen Daten in den Infos');
  const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  let D = null; for (let i = 1; i < 10 && !D; i++) { const d = addDays(info.today, i), h = info.h[new Date(d + 'T12:00:00Z').getUTCDay()]; if (h[0]) D = d; }
  let closed = null; for (let i = 1; i < 10 && !closed; i++) { const d = addDays(info.today, i), h = info.h[new Date(d + 'T12:00:00Z').getUTCDay()]; if (!h[0]) closed = d; }
  const sl = await api(`/t/sportheim/slots?d=${D}&p=4&art=tisch`);
  ok(sl.slots.length > 5 && sl.slots.every(s => s.s === 'frei') && !sl.rq, 'freie Uhrzeiten', sl.slots && sl.slots.slice(0, 2));
  ok(JSON.stringify(sl).indexOf('tb') < 0 && !JSON.stringify(sl).match(/\d+ frei/), 'Gast sieht keine Tische oder Zahlen');
  ok((await api(`/t/sportheim/slots?d=${closed}&p=4&art=tisch`)).slots.length === 0, 'Ruhetag hat keine Uhrzeiten');
  ok((await api(`/t/sportheim/slots?d=${D}&p=20&art=tisch`)).rq === true, 'große Gruppe wird zur Anfrage');
  ok((await api(`/t/sportheim/slots?d=${D}&p=13&art=room-K`)).slots.every(s => s.s === 'zuviele'), 'Kegelbahn: zu viele Personen');
  ok((await api(`/t/sportheim/slots?d=2020-01-01&p=2&art=tisch`)).status === 400, 'Vergangenheit wird abgelehnt');
  ok((await api(`/t/sportheim/slots?d=${addDays(info.today, 200)}&p=2&art=tisch`)).status === 400, 'zu weit in der Zukunft wird abgelehnt');
  ok((await api('/t/gibtsnicht')).status === 404, 'unbekannter Betrieb');
  const T = sl.slots[Math.min(13, sl.slots.length - 1)].t;
  const b1 = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'Familie Becker', ph: '0171 5550101', msg: 'Kinderstuhl', em: 'Becker@Test.de' } });
  ok(b1.ok && b1.kind === 'booking', 'Online-Buchung', b1);
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'X', ph: '0171 5550101' } })).status === 400, 'Name fehlt → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'Ohne Nummer', ph: '12' } })).status === 400, 'Telefon fehlt → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: '03:00', p: 4, art: 'tisch', n: 'Nachts', ph: '0171 5550101' } })).status === 400, 'Uhrzeit außerhalb → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: closed, t: T, p: 4, art: 'tisch', n: 'Ruhetag', ph: '0171 5550101' } })).status === 400, 'Ruhetag → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 2, art: 'tisch', n: 'Falsche Mail', ph: '0171 5550101', em: 'keine-adresse' } })).status === 400, 'ungültige E-Mail → abgelehnt');
  const bot = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'Bot', ph: '0171 5550101', website: 'http://spam' } });
  const rq = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 22, art: 'room-N', n: 'Schneider Bau GmbH', ph: '0681 5550142', occ: 'Firmenfeier', msg: 'Buffet', em: 'buero@schneider.test' } });
  ok(rq.ok && rq.kind === 'request', 'Feier im Nebenzimmer wird Anfrage', rq);
  const kb = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 8, art: 'room-K', n: 'Kegelclub', ph: '0681 5550143' } });
  ok(kb.kind === 'booking', 'Kegelbahn direkt gebucht', kb);
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 6, art: 'room-K', n: 'Zweite Gruppe', ph: '0681 5550144' } })).status === 409, 'Kegelbahn doppelt → abgelehnt');
  ok((await api(`/t/sportheim/slots?d=${D}&p=6&art=room-K`)).slots.find(s => s.t === T).s === 'voll', 'Kegelbahn zeigt ausgebucht');
  // Gleichzeitig: zehn Gruppen wollen einen 10er-Tisch, es gibt zwei
  const T2 = sl.slots[0].t;
  const race = await Promise.all([...Array(10)].map((_, i) => api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T2, p: 10, art: 'tisch', n: 'Gruppe ' + i, ph: '0171 55502' + i } })));
  const won = race.filter(r => r.ok).length;
  ok(won === 2 && race.filter(r => r.status === 409).length === 8, 'keine Doppelbuchung bei gleichzeitigen Anfragen', race.map(r => r.status));
  const docs = (await db.collection('tenants/sportheim/bookings').get()).docs.map(x => x.data());
  ok(docs.filter(b => b.t === T2).length === 2 && new Set(docs.filter(b => b.t === T2).map(b => b.tb)).size === 2, 'zwei verschiedene Tische vergeben');
  ok(!docs.some(b => b.n === 'Bot'), 'Bot-Eintrag wurde nicht gespeichert', bot);
  // Bremse: mehr als 10 Buchungen pro Stunde vom selben Anschluss
  const many = []; for (let i = 0; i < 12; i++) many.push((await api('/t/sportheim/book', { method: 'POST', ip: '10.9.9.9', body: { d: addDays(D, 7), t: T, p: 2, art: 'tisch', n: 'Viel ' + i, ph: '0171 55503' + i } })).status);
  ok(many.slice(0, 10).every(s => s === 200) && many[10] === 429 && many[11] === 429, 'Bremse gegen Massen-Buchungen', many);
  await api('/admin/tenants/linde', { method: 'PATCH', token: supTok, body: { active: false } });
  ok((await api('/t/linde')).status === 403, 'pausierter Betrieb nimmt keine Online-Buchungen an');
  await api('/admin/tenants/linde', { method: 'PATCH', token: supTok, body: { active: true } });

  console.log('2b Bestätigungs-Mails');
  const mb = await until(async () => { const l = await mailsTo('becker@test.de'); return l.length && l[0].state === 'gesendet' ? l : null; }) || [];
  ok(mb.length === 1 && /^Reservierung bei Sportheim Test am \S+, \d+\.\d+\.\d{4} um/.test(mb[0].subject) && /Hallo Familie Becker,/.test(mb[0].text) && /Ein Tisch am .* für 4 Personen/.test(mb[0].text) && /unter 06800 123/.test(mb[0].text), 'Gast bekommt Bestätigung, Versand gemeldet', mb[0]);
  ok(mb[0] && mb[0].replyTo === 'info@sportheim.test', 'Antworten gehen an den Betrieb');
  const ms = await mailsTo('buero@schneider.test');
  ok(ms.length === 1 && /noch keine feste Buchung/.test(ms[0].text) && /Firmenfeier am/.test(ms[0].text), 'Eingangsbestätigung für Anfrage', ms[0] && ms[0].text);
  const mi = await mailsTo('info@sportheim.test');
  ok(mi.some(m => /^Neue Online-Reservierung: Familie Becker, 4 Personen/.test(m.subject) && /E-Mail: becker@test.de/.test(m.text)) && mi.some(m => /^Neue Anfrage: Schneider Bau GmbH, 22 Personen/.test(m.subject)), 'Betrieb wird über neue Buchungen und Anfragen benachrichtigt', mi.map(m => m.subject));
  const inj = await api('/t/sportheim/book', { method: 'POST', body: { d: addDays(D, 7), t: T, p: 2, art: 'tisch', n: 'Böse\r\nBcc: opfer@test.de', ph: '0171 5550109', em: 'x@test.de' } });
  const mx = await mailsTo('x@test.de'); ok(inj.ok && mx.length === 1 && !/[\r\n]/.test(mx[0].subject) && !/\nBcc:/.test(mx[0].text), 'Zeilenumbrüche im Namen werden entschärft');
  ok(await fsGet('mail', chefTok) === 403 && await fsGet('mail') === 403, 'Mail-Ausgang ist für niemanden lesbar');

  console.log('3 Zugriffsregeln der Datenbank');
  ok(await fsGet('tenants/sportheim/bookings') === 403, 'ohne Anmeldung keine Reservierungen lesbar');
  ok(await fsGet('tenants/sportheim') === 403, 'ohne Anmeldung kein Betrieb lesbar');
  ok(await fsGet('tenants/sportheim/bookings', chefTok) === 200, 'Inhaberin liest eigene Reservierungen');
  ok(await fsGet('tenants/linde/bookings', chefTok) === 403, 'Inhaberin liest keinen fremden Betrieb');
  ok(await fsGet('tenants/sportheim/requests', wirtTok) === 403, 'fremder Inhaber liest keine Anfragen');
  ok(await fsGet('tenants/sportheim/bookings', supTok) === 403, 'Betreiber liest ohne Freigabe keine Gästedaten');
  ok(await fsGet('ratelimits', chefTok) === 403 && await fsGet('trials', chefTok) === 403, 'interne Sammlungen gesperrt');
  // Schreibt wie die App mit dem Schlüssel eines Nutzers. 200 = hat geklappt, 403 = abgelehnt.
  const plainV = v => 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? +v.integerValue : {};
  const patch = async (path, token, fields) => {
    const p = path.split('/'), o = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, plainV(v)])); let r;
    if (p[2] === 'members') r = await pg('members', { method: 'POST', key: ANON, token, prefer: 'return=representation', body: { tenant: p[1], uid: await uidOf('wirt@test.de'), ...o } });
    else if (p[2] === 'bookings') r = await pg('bookings?on_conflict=tenant,id', { method: 'POST', key: ANON, token, prefer: 'return=representation,resolution=merge-duplicates', body: { tenant: p[1], id: p[3], d: o.d, doc: o } });
    else r = await pg(`tenants?slug=eq.${e(p[1])}`, { method: 'PATCH', key: ANON, token, prefer: 'return=representation', body: o });
    return r.ok && Array.isArray(r.j) && r.j.length ? 200 : 403;
  };
  ok(await patch('tenants/sportheim', chefTok, { active: { booleanValue: false } }, ['active']) === 403, 'Inhaberin kann Status nicht selbst ändern');
  ok(await patch('tenants/sportheim', chefTok, { name: { stringValue: 'Hack' } }, ['name']) === 403, 'Inhaberin kann Namen nicht selbst ändern');
  ok(await patch('tenants/sportheim/members/hacker', wirtTok, { role: { stringValue: 'owner' } }, ['role']) === 403, 'niemand trägt sich selbst als Mitarbeiter ein');
  ok(await patch('tenants/sportheim/bookings/x1', chefTok, { d: { stringValue: 'kaputt' }, t: { stringValue: '18:00' }, p: { integerValue: 2 }, n: { stringValue: 'a' } }, ['d', 't', 'p', 'n']) === 403, 'ungültige Reservierung wird abgelehnt');

  console.log('4 Admin-App: Inhaberin');
  const chef = await ctx();
  await login(chef, 'chefin@test.de', 'chefin123');
  await chef.waitForSelector('#app:not([hidden])');
  ok(await chef.textContent('#tname') === 'Sportheim Test' && await chef.textContent('#st') === 'Live', 'direkt im eigenen Betrieb, Status Live');
  ok(await chef.evaluate(() => getComputedStyle(document.body).backgroundColor) === 'rgb(255, 255, 255)', 'helles Design trotz Dunkelmodus');
  const toDay = async (page, d) => { await page.evaluate(d => { location.hash = '#buch'; }, d); for (let i = 0; i < 12; i++) { if (await page.evaluate(d => !!document.querySelector(`[data-cal="${d}"].on`), d)) return; if (await page.$(`[data-cal="${d}"]`)) await page.click(`[data-cal="${d}"]`); else await page.click('#bnext'); await page.waitForTimeout(80); } };
  await toDay(chef, D);
  const rows = async page => page.$$eval('#vBuch tr.ln[data-e]', r => r.map(x => x.innerText.replace(/\s+/g, ' ').trim()));
  let R = await rows(chef);
  ok(R.some(r => /Familie Becker 4 0171 5550101 Kinderstuhl/.test(r)) && R.some(r => /Kegelbahn Kegelclub 8/.test(r)) && R.length === 4, 'Online-Buchungen stehen im Buch', R);
  await chef.waitForFunction(() => document.getElementById('badge').textContent === '1', null, { timeout: 8000 }).catch(() => {});
  ok(await chef.textContent('#badge') === '1' && await chef.isVisible('#bwid'), 'offene Anfrage wird angezeigt');

  console.log('5 Gast bucht auf der Webseite, Tablet sieht es sofort');
  const gast = await ctx(390, 844);
  await gast.goto(BASE + '/r/sportheim'); await gast.waitForSelector('#main:not([hidden])');
  ok(await gast.textContent('#sub') === 'Sportheim Test' && (await gast.$$('#art .chip')).length === 3, 'Kundenseite lädt');
  ok(await gast.evaluate(() => getComputedStyle(document.body).backgroundColor) === 'rgb(255, 255, 255)', 'Kundenseite hell');
  await gast.click(`[data-d="${D}"]`); await gast.waitForSelector(`#slots [data-t="${T}"]`);
  ok(!/frei|ausgebucht|möglich|voll/i.test(await gast.textContent('#slots')) && await gast.locator('#slots [disabled]').count() === 0, 'Gast sieht nur Uhrzeiten, keinen Hinweis auf die Auslastung', await gast.textContent('#slots'));
  ok(await gast.isDisabled('#send'), 'Senden erst nach Wahl der Uhrzeit');
  await gast.click('#plus'); await gast.click('#plus'); await gast.waitForFunction(() => document.getElementById('pers').textContent === '4'); await gast.waitForTimeout(500);
  await gast.waitForSelector(`#slots [data-t="${T}"]:not([disabled])`); await gast.click(`#slots [data-t="${T}"]`);
  if (process.env.SHOTS) await gast.screenshot({ path: process.env.SHOTS + '/kundenseite.png', fullPage: true });
  await gast.click('#send'); ok(/Namen eintragen/.test(await gast.textContent('#err')), 'Hinweis bei fehlendem Namen');
  await gast.fill('#nm', 'Weber'); await gast.fill('#ph', '0151 5550177'); await gast.fill('#msg', 'Fensterplatz');
  await gast.click('#send'); await gast.waitForSelector('#done:not([hidden])');
  ok(/Reserviert\./.test(await gast.textContent('#done')) && /06800 123/.test(await gast.textContent('#done')), 'Bestätigung für den Gast');
  await chef.waitForFunction(() => /Neue Reservierung: Weber/.test(document.getElementById('toast').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Neue Reservierung: Weber, 4 Pers\./.test(await chef.textContent('#toast')), 'Tablet meldet neue Reservierung sofort', await chef.textContent('#toast'));
  ok((await rows(chef)).some(r => /Weber 4 0151 5550177 Fensterplatz/.test(r)), 'Eintrag steht ohne Neuladen im Buch');
  // Anfrage über die Webseite
  await gast.click('#again'); await gast.click('[data-art="room-N"]'); await gast.waitForSelector(`#slots [data-t="${T}"]`); await gast.waitForTimeout(300);
  ok(await gast.isVisible('#reqf') && await gast.textContent('#send') === 'Anfrage senden', 'Feier läuft als Anfrage');
  ok(await gast.isDisabled(`#slots [data-t="${T}"]`) === false, 'Anfrage möglich, solange Raum nicht fest vergeben');
  await gast.click(`#slots [data-t="${sl.slots[2].t}"]`); await gast.fill('#nm', 'Jana K.'); await gast.fill('#ph', '0151 5550199'); await gast.fill('#em', 'jana@test.de'); await gast.selectOption('#occ', 'Geburtstag');
  await gast.click('#send'); await gast.waitForSelector('#done:not([hidden])');
  ok(/Anfrage gesendet/.test(await gast.textContent('#done')) && /Bestätigung ist unterwegs an jana@test.de/.test(await gast.textContent('#done')), 'Anfrage bestätigt, Hinweis auf Mail');
  await chef.waitForFunction(() => document.getElementById('badge').textContent === '2', null, { timeout: 8000 }).catch(() => {});
  ok(await chef.textContent('#badge') === '2', 'Tablet zeigt zweite Anfrage');

  console.log('6 Buch, Personal, zwei Geräte');
  await chef.evaluate(() => { location.hash = '#einstellungen'; }); await chef.waitForSelector('#team:not([hidden])');
  ok((await chef.inputValue('#glink')).endsWith('/r/sportheim') && /iframe/.test(await chef.inputValue('#gembed')), 'Gäste-Link und Einbettcode');
  await chef.fill('#memail', 'kellner@test.de'); await chef.click('#fm button[type=submit]');
  await chef.waitForFunction(() => /Hinzugefügt/.test(document.getElementById('mmsg').textContent));
  await chef.waitForFunction(() => document.querySelectorAll('#members .mem').length === 2); ok(true, 'Personal hinzugefügt');
  await setPw('kellner@test.de', 'kellner123');
  const kell = await ctx(800, 1280);
  await login(kell, 'kellner@test.de', 'kellner123'); await kell.waitForSelector('#app:not([hidden])');
  await kell.evaluate(() => { location.hash = '#einstellungen'; });
  ok(await kell.isHidden('#team') && await kell.isVisible('#staffnote') && await kell.isDisabled('#rq'), 'Personal sieht keine Mitarbeiter und kann Einstellungen nicht ändern');
  const kellTok = await signIn('kellner@test.de', 'kellner123');
  ok(await patch('tenants/sportheim', kellTok, { cfg: { mapValue: { fields: {} } } }, ['cfg']) === 403, 'Personal darf Einstellungen auch technisch nicht ändern');
  ok((await api('/t/sportheim/members', { method: 'POST', token: kellTok, body: { email: 'freund@test.de', role: 'owner' } })).status === 403, 'Personal darf keine Mitarbeiter anlegen');
  await toDay(kell, D);
  await kell.click('#vBuch tr.add'); await kell.fill('#e-t', '1930'); await kell.fill('#e-n', 'Schmitt'); await kell.fill('#e-p', '6'); await kell.fill('#e-ph', '0171 5550166'); await kell.click('#e-save');
  await toDay(chef, D);
  await chef.waitForFunction(() => [...document.querySelectorAll('#vBuch tr.ln[data-e]')].some(r => /Schmitt/.test(r.innerText)), null, { timeout: 8000 }).catch(() => {});
  R = await rows(chef); ok(R.some(r => /19:30 \S+ Schmitt 6/.test(r)), 'Eintrag vom Kellner-Handy steht auf dem Tablet', R);
  // Abhaken und Streichen gleichen sich ab
  await chef.click('#vBuch tr.ln[data-e]:has-text("Schmitt")'); await chef.click('#e-arr');
  await kell.waitForFunction(() => [...document.querySelectorAll('#vBuch tr.arr')].some(r => /Schmitt/.test(r.innerText)), null, { timeout: 8000 }).catch(() => {});
  ok(await kell.$$eval('#vBuch tr.arr', r => r.some(x => /Schmitt/.test(x.innerText))), '„Ist da“ erscheint auf dem anderen Gerät');
  await kell.click('#vBuch tr.ln[data-e]:has-text("Weber")'); await kell.click('#e-del');
  await chef.waitForFunction(() => ![...document.querySelectorAll('#vBuch tr.ln[data-e]')].some(r => /Weber/.test(r.innerText)), null, { timeout: 8000 }).catch(() => {});
  ok(!(await rows(chef)).some(r => /Weber/.test(r)), 'Streichen erscheint auf dem anderen Gerät');
  await kell.click('#toast'); await chef.waitForFunction(() => [...document.querySelectorAll('#vBuch tr.ln[data-e]')].some(r => /Weber/.test(r.innerText)), null, { timeout: 8000 }).catch(() => {});
  ok((await rows(chef)).some(r => /Weber/.test(r)), 'Rückgängig stellt den Eintrag wieder her');
  if (process.env.SHOTS) { await chef.waitForTimeout(8500); await chef.screenshot({ path: process.env.SHOTS + '/buch.png' }); }
  // Doppelbelegung im Buch
  const tbl = (await rows(chef)).find(r => /Schmitt/.test(r)).split(' ')[1];
  await chef.click('#vBuch tr.add'); await chef.fill('#e-t', '19:30'); await chef.fill('#e-tb', tbl); await chef.fill('#e-n', 'Doppelt'); await chef.click('#e-save');
  ok(/schon belegt/.test(await chef.textContent('#e-info')), 'Warnung bei doppelt belegtem Tisch'); await chef.click('#e-cancel');

  console.log('7 Anfragen annehmen, Tischplan, Einstellungen');
  await chef.evaluate(() => { location.hash = '#anfragen'; }); await chef.waitForSelector('#open .card');
  const cards = await chef.$$eval('#open .card', c => c.map(x => x.innerText.replace(/\s+/g, ' ').slice(0, 60)));
  ok(cards.length === 2 && cards.some(c => /22 PAX Firmenfeier · Schneider Bau GmbH/.test(c)), 'Anfragen mit PAX und Anlass', cards);
  if (process.env.SHOTS) await chef.screenshot({ path: process.env.SHOTS + '/anfragen.png' });
  ok(/bekommt der Gast automatisch eine Mail an buero@schneider.test/.test(await chef.textContent('#open .card:has-text("Schneider")')), 'Hinweis auf automatische Mail');
  await chef.fill('#open .card:has-text("Schneider") input[id^="why-"]', 'Buffet ab 19 Uhr ist möglich.');
  await chef.click('#open .card:has-text("Schneider") [data-acc]');
  await chef.waitForFunction(() => document.getElementById('badge').textContent === '1');
  const nz = await until(async () => { const l = (await db.collection('tenants/sportheim/bookings').where('tb', '==', 'room-N').get()).docs.map(x => x.data()); return l.length ? l : null; }) || [];
  ok(nz.length === 1 && nz[0].p === 22 && nz[0].s === 'Anfrage', 'Annahme bucht das Nebenzimmer', nz);
  const st = (await api(`/t/sportheim/slots?d=${D}&p=20&art=room-N`)).slots.find(s => s.t === T).s;
  ok(st === 'voll', 'Nebenzimmer ist danach für Gäste ausgebucht', st);
  await kell.evaluate(() => { location.hash = '#anfragen'; }); await kell.waitForFunction(() => document.querySelectorAll('#closed .card').length === 1, null, { timeout: 8000 }).catch(() => {});
  ok((await kell.$$('#closed .card')).length === 1, 'erledigte Anfrage auch beim Personal sichtbar');
  await chef.click('#open .card:has-text("Jana") [data-rej]'); await chef.waitForFunction(() => document.getElementById('badge').textContent === '');
  ok(await until(async () => (await db.collection('tenants/sportheim/requests').where('st', '==', 'abgelehnt').get()).size === 1), 'Ablehnen wird gespeichert');
  const mz = await until(async () => { const l = (await mailsTo('buero@schneider.test')).filter(m => /^Zusage/.test(m.subject)); return l.length ? l : null; }) || [];
  ok(mz.length === 1 && /angenommen/.test(mz[0].text) && /Buffet ab 19 Uhr ist möglich\./.test(mz[0].text), 'Zusage per Mail mit Nachricht', mz[0] && mz[0].text);
  const ma = await until(async () => { const l = (await mailsTo('jana@test.de')).filter(m => /nicht annehmen/.test(m.text)); return l.length ? l : null; }) || [];
  ok(ma.length === 1 && (await mailsTo('jana@test.de')).length === 2, 'Absage per Mail', (await mailsTo('jana@test.de')).map(m => m.subject));
  await chef.evaluate(() => { location.hash = '#plan'; }); await chef.click(`#days2 [data-d="${D}"]`); await chef.click(`#at [data-a="${T}"]`);
  ok(/\d+\/25/.test(await chef.textContent('#kpi')) && (await chef.$$('#rooms .chip')).length === 3, 'Tischplan mit drei Räumen', await chef.textContent('#kpi'));
  await chef.click('#rooms [data-rm="K"]'); ok(/Kegelclub · 8 Pers\./.test(await chef.textContent('#plan')), 'Kegelbahn im Plan belegt');
  console.log('7b Raumplan bearbeiten');
  await kell.evaluate(() => { location.hash = '#plan'; }); ok(await kell.isHidden('#edstart'), 'Personal kann den Raumplan nicht bearbeiten');
  await chef.click('#rooms [data-rm="W"]'); await chef.click('#edstart');
  ok(await chef.isHidden('#f2') && await chef.isHidden('#kpi') && await chef.isVisible('#ed-save'), 'Bearbeiten blendet den Rest aus');
  await chef.click('#et-add'); ok(await chef.inputValue('#et-id') === '67', 'neuer Tisch bekommt die nächste Nummer', await chef.inputValue('#et-id'));
  ok(await chef.inputValue('#et-s') === '4', 'neuer Tisch hat vier Plätze');
  await chef.fill('#et-id', 'T99'); await chef.click('#et-plus'); await chef.click('#et-plus'); await chef.click('#et-minus');
  ok(await chef.inputValue('#et-s') === '5' && /5 Pers\./.test(await chef.textContent('#plan')), 'Personen lassen sich mit Plus und Minus ändern', await chef.inputValue('#et-s'));
  ok(await chef.locator('#plan g[data-i]').last().locator('rect').count() === 6, 'Tisch zeigt so viele Stühle wie Personen');
  await chef.click('#et-shape'); ok(await chef.locator('#plan g[data-i]').last().locator('circle').count() === 5 && /Rund/.test(await chef.textContent('#et-shape')), 'Tisch lässt sich rund machen');
  const eb = await chef.locator('#edbar').boundingBox(), pb = await chef.locator('#plan').boundingBox(), vp = chef.viewportSize();
  ok(eb.y + eb.height <= pb.y + 12 && pb.height <= vp.height, 'Leiste steht über dem Plan und der Plan passt auf den Bildschirm', [eb, pb, vp]);
  const lastRect = () => chef.evaluate(() => { const r = [...document.querySelectorAll('#plan g[data-i] rect')].pop(); return [+r.getAttribute('x'), +r.getAttribute('y')]; });
  const g = chef.locator('#plan g[data-i]').last(); await g.scrollIntoViewIfNeeded(); const bb = await g.boundingBox();
  const before = await lastRect();
  await chef.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await chef.mouse.down(); await chef.mouse.move(bb.x + bb.width / 2 + 60, bb.y + bb.height / 2 + 40, { steps: 5 }); await chef.mouse.up();
  const after = await lastRect();
  ok(after[0] > before[0] && after[1] > before[1] && after[0] % 10 === 0, 'Tisch lässt sich ziehen und rastet ein', [before, after]);
  const hb = await chef.locator('#plan [data-h]').boundingBox();
  await chef.mouse.move(hb.x + 8, hb.y + 8); await chef.mouse.down(); await chef.mouse.move(hb.x + 68, hb.y + 8, { steps: 4 }); await chef.mouse.up();
  const wNow = await chef.evaluate(() => +[...document.querySelectorAll('#plan g[data-i] rect')].pop().getAttribute('width'));
  ok(wNow > 180, 'Größe lässt sich am Punkt ziehen', wNow);
  if (process.env.SHOTS) await chef.screenshot({ path: process.env.SHOTS + '/editor.png', fullPage: true });
  await chef.click('#ed-save');
  const lay = await until(async () => { const t = (await db.doc('tenants/sportheim').get()).data(); return t.layout.tables.some(x => x.id === 'T99') ? t : null; }) || { layout: { tables: [] }, cfg: { seats: {} } };
  const t99 = lay.layout.tables.find(x => x.id === 'T99') || {};
  ok(t99.sh === 'r' && t99.s === 5 && t99.x === after[0] && t99.y === after[1] && lay.cfg.seats.T99 === 5 && lay.layout.tables.length === 29, 'Raumplan gespeichert', t99);
  ok(await chef.isVisible('#f2') && await chef.isHidden('#ed') && (await chef.textContent('#plan')).includes('T99'), 'zurück im Tischplan mit neuem Tisch');
  await kell.waitForFunction(() => document.getElementById('plan').textContent.includes('T99'), null, { timeout: 8000 }).catch(() => {});
  ok((await kell.textContent('#plan')).includes('T99'), 'neuer Tisch erscheint auf dem anderen Gerät');
  await chef.click('#edstart'); await chef.click('#edbar [data-add="8"]');
  ok(await chef.inputValue('#et-s') === '8', 'Tisch für 8 Personen mit einem Tipp'); await chef.fill('#et-id', 't99'); await chef.click('#ed-save');
  ok(/gibt es doppelt/.test(await chef.textContent('#ed-err')), 'doppelte Tischnummer wird abgelehnt'); await chef.click('#ed-cancel');
  ok((await db.doc('tenants/sportheim').get()).data().layout.tables.length === 29, 'Abbrechen ändert nichts');
  await chef.click('#edstart'); await chef.click('#er-add'); await chef.fill('#er-name', 'Saal'); await chef.check('#er-whole'); await chef.fill('#er-cap', '50'); await chef.click('#et-add'); await chef.click('#ed-save');
  const arts = await until(async () => { const i = await api('/t/sportheim'); return i.arts.length === 4 ? i.arts : null; }) || [];
  ok(arts.some(a => a.label === 'Saal' && a.req === 1 && a.max === 50), 'neuer Raum ist für Gäste als Anfrage buchbar', arts);
  ok((await chef.$$('#rooms .chip')).length === 4, 'vier Räume im Tischplan');
  ok(await patch('tenants/sportheim', kellTok, { layout: { mapValue: { fields: {} } } }, ['layout']) === 403, 'Personal darf den Raumplan auch technisch nicht ändern');

  await chef.evaluate(() => { location.hash = '#einstellungen'; }); await chef.fill('#st-66', '2'); await chef.fill('#rq', '12'); await chef.click('#f3 button[type=submit]');
  await chef.waitForSelector('#saved:not([hidden])');
  const cfg = await until(async () => { const c = (await db.doc('tenants/sportheim').get()).data().cfg; return c.reqMin === 12 ? c : null; }) || {seats:{}}; ok(cfg.seats['66'] === 2 && cfg.reqMin === 12 && cfg.mail === 'info@sportheim.test' && cfg.seats.T99 === 5, 'Einstellungen gespeichert', [cfg.seats['66'], cfg.reqMin, cfg.mail]);
  ok((await api('/t/sportheim')).reqFrom === 11, 'Anfrage-Grenze für Gäste: größter Tisch + 1', (await api('/t/sportheim')).reqFrom);
  console.log('7c Kegelbahn durch Biergarten ersetzen');
  await chef.evaluate(() => { location.hash = '#plan'; }); await chef.click('#edstart'); await chef.click('#rooms [data-rm="K"]');
  const vor = (await db.doc('tenants/sportheim').get()).data().layout; await chef.click('#er-bier');
  ok((await chef.$$('#plan g[data-i]')).length === 10, 'Biergarten zeigt zehn Tische');
  await chef.click('#et-add'); ok(await chef.inputValue('#et-id') === 'B11', 'neuer Tisch im Biergarten heißt B11', await chef.inputValue('#et-id')); await chef.click('#et-del');
  if (process.env.SHOTS) await chef.screenshot({ path: process.env.SHOTS + '/biergarten-editor.png', fullPage: true });
  await chef.click('#ed-save');
  const nach = await until(async () => { const l = (await db.doc('tenants/sportheim').get()).data().layout; return l.rooms.some(r => r.name === 'Biergarten') ? l : null; }) || { rooms: [], tables: [] };
  const rest = l => JSON.stringify(l.tables.filter(t => !/^B\d/.test(t.id)).map(t => [t.id, t.r, t.x, t.y, t.w, t.h]));
  ok(!nach.rooms.some(r => r.id === 'K') && nach.rooms.length === vor.rooms.length && rest(nach) === rest(vor), 'andere Räume bleiben unverändert', nach.rooms);
  ok((await chef.inputValue('#tb2')) === '' && /B10/.test(await chef.textContent('#tb2')), 'Personal kann Biergartentische von Hand wählen');
  const iw = await api('/t/sportheim');
  ok(!iw.arts.some(a => /Kegel|Biergarten/.test(a.label + a.sub)), 'Gäste sehen weder Kegelbahn noch Biergarten', iw.arts);
  ok((await api(`/t/sportheim/slots?d=${D}&p=6&art=room-K`)).status === 400, 'Kegelbahn ist online nicht mehr buchbar');
  const D2 = addDays(D, 14); let letzte = 0;
  for (let i = 0; i < 30 && letzte !== 409; i++) letzte = (await api('/t/sportheim/book', { method: 'POST', ip: '10.8.0.' + (i + 1), body: { d: D2, t: T, p: 2, art: 'tisch', n: 'Voll ' + i, ph: '0681 555' + (2000 + i) } })).status;
  const voll = (await db.collection('tenants/sportheim/bookings').where('d', '==', D2).get()).docs.map(x => x.data().tb);
  ok(letzte === 409 && voll.length > 10 && !voll.some(x => /^B\d/.test(x)), 'Online-Gäste landen nie im Biergarten, auch wenn drinnen alles voll ist', [letzte, voll.length]);
  await chef.click('#edstart'); await chef.click('#rooms [data-rm="B"]'); await chef.uncheck('#er-off'); await chef.click('#ed-save');
  ok(await until(async () => /Biergarten/.test((await api('/t/sportheim')).arts[0].sub)), 'ohne den Haken wird der Biergarten online buchbar');
  await chef.click('#edstart'); await chef.click('#rooms [data-rm="B"]'); await chef.check('#er-off'); await chef.click('#ed-save');
  if (process.env.SHOTS) { await chef.click('#rooms [data-rm="B"]'); await chef.waitForTimeout(8500); await chef.screenshot({ path: process.env.SHOTS + '/biergarten.png', fullPage: true }); }
  await chef.evaluate(() => { location.hash = '#einstellungen'; });
  console.log('7d Reservierung umsetzen, Tischnummer ändern');
  const D3 = [1, 2, 3, 4, 5, 6].map(i => addDays(D, i)).find(d => info.h[new Date(d + 'T12:00:00Z').getUTCDay()][0]), wer = async n => (await db.collection('tenants/sportheim/bookings').where('n', '==', n).get()).docs.map(x => x.data().tb).join();
  await db.doc('tenants/sportheim/bookings/mv1').set({ d: D3, t: T, p: 3, n: 'Umzug', ph: '', em: '', msg: '', s: 'Buch', tb: '6', tx: '', c: 1, a: false });
  await db.doc('tenants/sportheim/bookings/mv2').set({ d: D3, t: T, p: 2, n: 'Nachbar', ph: '', em: '', msg: '', s: 'Buch', tb: '5', tx: '', c: 1, a: false });
  await kell.evaluate(() => { location.hash = '#plan'; }); await kell.click(`#days2 [data-d="${D3}"]`);
  await kell.waitForSelector('#list .res:has-text("Umzug")'); await kell.click('#list .res:has-text("Umzug") [data-mv]');
  ok(/neuen Tisch/.test(await kell.textContent('#tinfo')), 'Personal kann den Tisch wechseln');
  if (process.env.SHOTS) await kell.screenshot({ path: process.env.SHOTS + '/wechsel.png', fullPage: true });
  await kell.click('#plan [data-tb="4"]'); await kell.click('#mv-ok');
  ok(await until(async () => await wer('Umzug') === '4'), 'aus Tisch 6 wird Tisch 4', await wer('Umzug'));
  await kell.click('#toast'); ok(await until(async () => await wer('Umzug') === '6'), 'Wechsel lässt sich zurücknehmen', await wer('Umzug'));
  await kell.click('#list .res:has-text("Umzug") [data-mv]'); kell.once('dialog', () => {}); await kell.click('#plan [data-tb="5"]');
  ok(await until(async () => await wer('Umzug') === '5' && await wer('Nachbar') === '6'), 'belegter Tisch: beide tauschen', [await wer('Umzug'), await wer('Nachbar')]);
  if (process.env.SHOTS) await kell.screenshot({ path: process.env.SHOTS + '/farben.png', fullPage: true });
  ok(await kell.evaluate(() => document.querySelectorAll('datalist#tnames option').length) > 20, 'Tischvorschläge im Reservierungsbuch');
  const alle = async n => (await db.collection('tenants/sportheim/bookings').where('n', '==', n).get()).docs.map(x => [x.data().tb, ...(x.data().tm || [])].join('+')).join();
  await kell.click('#list .res:has-text("Umzug") [data-mv]'); for (const u of ['5', '4', '3']) await kell.click(`#plan [data-tb="${u}"]`);
  ok(/Tisch 5 \+ 4 \+ 3.*14 Plätze/.test(await kell.textContent('#tinfo')), 'mehrere Tische auswählbar', await kell.textContent('#tinfo'));
  await kell.click('#plan [data-tb="3"]'); await kell.click('#mv-ok');
  ok(await until(async () => await alle('Umzug') === '5+4'), 'eine Reservierung belegt zwei Tische', await alle('Umzug'));
  ok(await kell.$$eval('#plan [data-tb="4"], #plan [data-tb="5"]', g => g.every(x => /Umzug/.test(x.textContent))), 'beide Tische sind im Plan belegt');
  if (process.env.SHOTS) await kell.screenshot({ path: process.env.SHOTS + '/mehrere.png', fullPage: true });
  await toDay(kell, D3); await kell.click('#vBuch tr.ln[data-e]:has-text("Umzug")');
  ok(await kell.inputValue('#e-tb') === '5 + 4', 'Buch zeigt beide Tische'); await kell.fill('#e-tb', '5 + 3'); await kell.click('#e-save');
  ok(await until(async () => await alle('Umzug') === '5+3'), 'mehrere Tische auch im Buch eintippen', await alle('Umzug'));
  const frei = async () => (await api('/t/sportheim/book', { method: 'POST', ip: '10.7.0.' + Math.ceil(Math.random() * 250), body: { d: D3, t: T, p: 6, art: 'tisch', n: 'Sechser', ph: '0681 5559' + Math.floor(100 + Math.random() * 899) } })).status;
  for (let i = 0; i < 30 && await frei() === 200; i++); ok(!(await alle('Sechser')).split(',').includes('3') && (await alle('Sechser')).length > 5, 'Online-Buchung lässt den zweiten Tisch aus', await alle('Sechser'));
  await chef.evaluate(() => { location.hash = '#plan'; }); await chef.click('#rooms [data-rm]'); await chef.click('#edstart');
  const tippe = async nr => { const b = await chef.locator(`#plan g[aria-label="Tisch ${nr}"] rect`).last().boundingBox(); await chef.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };
  await tippe('5'); await chef.fill('#et-id', '6x'); await tippe('6'); await chef.fill('#et-id', '5'); await tippe('6x'); await chef.fill('#et-id', '6'); await chef.click('#ed-save');
  ok(await until(async () => await wer('Umzug') === '6' && await wer('Nachbar') === '5'), 'Tischnummern getauscht: Reservierungen ziehen mit', [await wer('Umzug'), await wer('Nachbar')]);
  await chef.evaluate(() => { location.hash = '#einstellungen'; });
  // Mitarbeiter entfernen sperrt sofort
  await chef.click('#members [data-rm-mem]'); await chef.waitForFunction(() => document.querySelectorAll('#members .mem').length === 1);
  ok(await fsGet('tenants/sportheim/bookings', kellTok) === 403, 'entfernter Mitarbeiter hat keinen Zugriff mehr');
  ok((await api('/t/sportheim/members/' + (await getAuth().getUserByEmail('chefin@test.de')).uid, { method: 'DELETE', token: chefTok })).status === 400, 'letzter Inhaber kann nicht entfernt werden');

  console.log('8 Betreiber holt sich Zugang, Betrieb wechseln, Abmelden');
  await sup.reload(); await sup.waitForSelector('#sup:not([hidden])');
  await sup.click('[data-join="linde"]'); await sup.waitForSelector('[data-enter="linde"]'); await sup.click('[data-enter="linde"]');
  await sup.waitForSelector('#app:not([hidden])');
  ok(await sup.textContent('#tname') === 'Gasthaus Linde' && (await rows(sup)).length === 0, 'anderer Betrieb ist leer und getrennt');
  await sup.evaluate(() => { location.hash = '#plan'; }); ok(await sup.isHidden('#rooms') && (await sup.$$('#plan g')).length === 10, 'Standard-Raumplan mit zehn Tischen');
  await chef.evaluate(() => { location.hash = '#einstellungen'; }); await chef.click('#logout'); await chef.waitForSelector('#vLogin:not([hidden])'); ok(true, 'Abmelden');
  await chef.fill('#lemail', 'chefin@test.de'); await chef.fill('#lpw', 'falsch'); await chef.click('#lgo'); await chef.waitForSelector('#lmsg:not([hidden])');
  ok(/stimmt nicht/.test(await chef.textContent('#lmsg')), 'falsches Passwort wird gemeldet');

  if (process.env.SHOTS) await chef.screenshot({ path: process.env.SHOTS + '/login.png' });
  console.log('9 Zugangslink für Geräte ohne Passwort');
  ok((await api('/t/sportheim/device', { method: 'POST', token: await signIn('kellner@test.de', 'kellner123') })).status === 403, 'Personal darf keinen Zugangslink erzeugen');
  ok((await api('/t/sportheim/device', { method: 'POST' })).status === 401, 'ohne Anmeldung kein Zugangslink');
  const dv1 = await api('/t/sportheim/device', { method: 'POST', token: await signIn('chefin@test.de', 'chefin123') });
  ok(/^sportheim\.[\w-]{20,}$/.test(dv1.key || ''), 'Inhaberin bekommt einen Zugangslink', dv1);
  const tab = await ctx(1005, 600);
  await tab.goto(BASE + '/app#z=' + dv1.key); await tab.waitForSelector('#app:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok(await tab.isVisible('#app') && !/z=/.test(tab.url()), 'Gerät ist ohne Passwort im Buch, Schlüssel steht nicht mehr in der Adresse', tab.url());
  await tab.evaluate(() => { location.hash = '#einstellungen'; }); await tab.waitForTimeout(400);
  ok(await tab.isHidden('#team') && await tab.isVisible('#staffnote'), 'Gerät mit Link hat nur die Rechte des Personals');
  await tab.reload(); await tab.waitForSelector('#app:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok(await tab.isVisible('#app'), 'Gerät bleibt nach dem Neuladen angemeldet');
  const dv2 = await api('/t/sportheim/device', { method: 'POST', token: await signIn('betreiber@test.de', 'betreiber123') });
  ok(dv2.key && dv2.key !== dv1.key, 'Betreiber kann einen neuen Link erzeugen');
  const alt = await ctx(600, 1005);
  await alt.goto(BASE + '/app#z=' + dv1.key); await alt.waitForFunction(() => /gilt nicht mehr/.test(document.getElementById('lmsg').textContent), null, { timeout: 15000 }).catch(() => {});
  ok(await alt.isVisible('#vLogin') && /gilt nicht mehr/.test(await alt.textContent('#lmsg')), 'alter Link ist nach dem Erneuern ungültig');
  await alt.goto(BASE + '/app#z=linde.' + dv2.key.split('.')[1]); await alt.waitForTimeout(2500);
  ok(await alt.isVisible('#vLogin'), 'Schlüssel passt nicht zu einem anderen Betrieb');
  console.log('10 Testcodes');
  ok((await api('/t/sportheim/codes', { method: 'POST', token: await signIn('kellner@test.de', 'kellner123') })).status === 403, 'Personal darf keinen Testcode erzeugen');
  const tc = await api('/t/sportheim/codes', { method: 'POST', token: await signIn('chefin@test.de', 'chefin123'), body: { label: 'Tablet Theke' } });
  ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(tc.code || ''), 'Inhaberin bekommt einen Testcode', tc);
  const cp = await ctx(1005, 600);
  await cp.goto(BASE + '/app'); await cp.waitForSelector('#vLogin:not([hidden])');
  await cp.fill('#lcode', 'AAAA-2222'); await cp.click('#cgo'); await cp.waitForSelector('#lmsg:not([hidden])');
  ok(/gibt es nicht/.test(await cp.textContent('#lmsg')), 'falscher Code wird abgelehnt');
  await cp.fill('#lcode', tc.code.toLowerCase().replace('-', ' ')); await cp.click('#cgo'); await cp.waitForSelector('#app:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok(await cp.isVisible('#app'), 'mit Testcode im Buch, auch klein und ohne Strich getippt');
  await cp.evaluate(() => { location.hash = '#einstellungen'; }); await cp.waitForTimeout(400);
  ok(await cp.isHidden('#team') && /Gerätecode/.test(await cp.textContent('#whoami')), 'Testcode hat nur die Rechte des Personals');
  const ow = await ctx(1280, 800);
  await ow.goto(BASE + '/app'); await ow.fill('#lemail', 'chefin@test.de'); await ow.fill('#lpw', 'chefin123'); await ow.click('#lgo');
  await ow.waitForSelector('#app:not([hidden])'); await ow.evaluate(() => { location.hash = '#einstellungen'; });
  await ow.waitForSelector('#members .mem'); await ow.fill('#clabel', 'Handy Küche'); await ow.click('#fcode button'); await ow.waitForSelector('#cmsg .tcode');
  ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(await ow.textContent('#cmsg .tcode')), 'Testcode lässt sich in den Einstellungen erzeugen');
  await ow.waitForFunction(() => /Handy Küche/.test(document.getElementById('members').textContent));
  const row = ow.locator('#members .mem', { hasText: 'Tablet Theke' });
  ok(await row.count() === 1, 'Testcode steht mit Bezeichnung in der Liste');
  ow.on('dialog', d => d.accept()); await row.locator('button').click(); await ow.waitForFunction(() => !/Tablet Theke/.test(document.getElementById('members').textContent), null, { timeout: 10000 }).catch(() => {});
  const c2 = await ctx(600, 1005);
  await c2.goto(BASE + '/app'); await c2.waitForSelector('#vLogin:not([hidden])'); await c2.fill('#lcode', tc.code); await c2.click('#cgo'); await c2.waitForSelector('#lmsg:not([hidden])', { timeout: 10000 }).catch(() => {});
  ok(await c2.isVisible('#vLogin') && /gibt es nicht/.test(await c2.textContent('#lmsg')), 'entfernter Testcode gilt nicht mehr');
  console.log('11 Testcodes für neue Betriebe');
  ok((await api('/admin/trials', { method: 'POST', token: await signIn('chefin@test.de', 'chefin123') })).status === 403, 'nur der Betreiber erzeugt Testcodes für neue Betriebe');
  const tr = await api('/admin/trials', { method: 'POST', token: await signIn('betreiber@test.de', 'betreiber123'), body: { label: 'Zur Linde' } });
  ok(/^TEST-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(tr.code || ''), 'Betreiber bekommt einen Testcode', tr);
  ok((await api('/trial/check', { method: 'POST', body: { code: 'TEST-AAAA-2222' }, ip: '10.9.0.1' })).status === 404, 'unbekannter Testcode wird abgelehnt');
  ok((await api('/trial', { method: 'POST', body: { code: tr.code, name: 'X', email: 'neu@test.de', password: 'geheim123' }, ip: '10.9.0.1' })).status === 400, 'ohne Betriebsnamen kein Betrieb');
  const np = await ctx(1005, 600);
  await np.goto(BASE + '/app'); await np.waitForSelector('#vLogin:not([hidden])');
  await np.fill('#lcode', tr.code.toLowerCase()); await np.click('#cgo'); await np.waitForSelector('#vTrial:not([hidden])', { timeout: 10000 }).catch(() => {});
  ok(await np.isVisible('#vTrial'), 'Testcode führt zur Einrichtung eines neuen Betriebs');
  await np.fill('#tbname', 'Gasthaus Zur Mühle'); await np.fill('#temail', 'wirt@muehle.de'); await np.fill('#tpw', 'muehle-2026'); await np.click('#tgo');
  await np.waitForSelector('#app:not([hidden])', { timeout: 20000 }).catch(() => {});
  ok(await np.isVisible('#app') && /Zur Mühle/.test(await np.textContent('#tname')), 'neuer Betrieb ist angelegt und geöffnet', await np.textContent('#tmsg'));
  const nb = await np.evaluate(() => ({ kpi: document.querySelector('.kpis, #kpis, .kpi') ? document.querySelector('.kpis, #kpis, .kpi').textContent : '', rows: [...document.querySelectorAll('#vBuch tbody tr')].map(r => r.textContent.trim().slice(0, 40)) }));
  ok(nb.rows.filter(r => /\d\d:\d\d/.test(r)).length === 0, 'neuer Betrieb ist leer und sieht keine Sportheim-Daten', nb);
  await np.evaluate(() => { location.hash = '#einstellungen'; }); await np.waitForTimeout(500);
  ok(await np.isVisible('#team'), 'wer den Testcode einlöst, ist Inhaber des neuen Betriebs');
  await np.evaluate(() => { location.hash = '#plan'; }); await np.click('#edstart');
  await np.click('#ed [data-tpl="sportheim"]'); await np.waitForFunction(() => document.querySelectorAll('#rooms .chip').length === 3, null, { timeout: 5000 }).catch(() => {});
  ok((await np.textContent('#plan')).includes('66') && (await np.$$('#rooms .chip')).length === 3, 'Vorlage Sportheim lässt sich im Editor laden');
  await np.click('#ed-save');
  const ml = await until(async () => { const t = (await db.doc('tenants/gasthaus-zur-muehle').get()).data(); return t.layout.rooms.length === 3 ? t : null; });
  ok(ml && ml.layout.tables.some(x => x.id === '66') && ml.cfg.seats['66'] > 0, 'geladene Vorlage wird mit Plätzen gespeichert', ml && ml.cfg.seats);
  const mu = await api('/t/gasthaus-zur-muehle');
  ok(mu.name === 'Gasthaus Zur Mühle', 'neuer Betrieb hat eine eigene Gästeseite', mu);
  ok((await api('/t/sportheim/members', { method: 'GET', token: await signIn('wirt@muehle.de', 'muehle-2026') })).status === 403, 'neuer Inhaber hat keinen Zugriff auf das Sportheim');
  ok((await api('/trial/check', { method: 'POST', body: { code: tr.code }, ip: '10.9.0.2' })).status === 409, 'Testcode gilt nur einmal');
  const tl = await api('/admin/trials', { token: await signIn('betreiber@test.de', 'betreiber123') });
  ok(tl.trials && tl.trials[0].used && tl.trials[0].tenant === 'gasthaus-zur-muehle', 'Betreiber sieht, welcher Betrieb den Code eingelöst hat', tl);

  console.log('12 Ohne Netz weiterarbeiten');
  const fl = await ctx(); await login(fl, 'chefin@test.de', 'chefin123'); await fl.waitForSelector('#app:not([hidden])');
  await fl.waitForFunction(() => document.getElementById('st').textContent === 'Live');
  const funk = async () => (await db.collection('tenants/sportheim/bookings').where('n', '==', 'Funkloch').get()).size;
  await fl.context().setOffline(true);
  await fl.click('#vBuch tr.add'); await fl.fill('#e-t', '12:00'); await fl.fill('#e-n', 'Funkloch'); await fl.fill('#e-p', '3'); await fl.click('#e-save');
  if (await fl.$('#e-save')) await fl.click('#e-save');
  ok((await rows(fl)).some(r => /Funkloch/.test(r)), 'Eintrag steht ohne Netz sofort im Buch');
  ok(/Offline/.test(await fl.textContent('#st')) && /1 Änderung wird übertragen/.test(await fl.textContent('#st')), 'App zeigt, dass eine Änderung wartet', await fl.textContent('#st'));
  await fl.waitForTimeout(1500); ok(await funk() === 0, 'ohne Netz kommt nichts beim Server an');
  // Neustart der App, während der Server nicht erreichbar ist: der Eintrag darf nicht verloren gehen
  await fl.context().route(u => u.port === '54321', r => r.abort()); await fl.context().setOffline(false);
  await fl.reload(); await fl.waitForSelector('#app:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok(await fl.evaluate(() => JSON.parse(localStorage.getItem('rb-out')).length) === 1 && (await rows(fl)).some(r => /Funkloch/.test(r)), 'Änderung übersteht einen Neustart ohne Server');
  await fl.context().unroute(u => u.port === '54321'); await fl.context().unrouteAll(); await fl.reload(); await fl.waitForSelector('#app:not([hidden])');
  ok(await until(async () => await funk() === 1, 15000), 'mit Netz wird die Änderung nachgetragen');
  await fl.waitForFunction(() => document.getElementById('st').textContent === 'Live', null, { timeout: 8000 }).catch(() => {});
  ok(await fl.textContent('#st') === 'Live' && (await rows(fl)).some(r => /Funkloch/.test(r)), 'danach ist die App wieder live', await fl.textContent('#st'));

  console.log('13 Passwort-Link statt Passwort-Mail');
  const chTok = await signIn('chefin@test.de', 'chefin123');
  const nm = await api('/t/sportheim/members', { method: 'POST', token: chTok, body: { email: 'aushilfe@test.de' } });
  const auid = await uidOf('aushilfe@test.de');
  ok(auid && (await api(`/t/sportheim/members/${auid}/link`, { method: 'POST' })).status === 401, 'ohne Anmeldung kein Passwort-Link', nm);
  ok((await api(`/t/sportheim/members/${auid}/link`, { method: 'POST', token: await signIn('wirt@muehle.de', 'muehle-2026') })).status === 403, 'fremder Inhaber bekommt keinen Passwort-Link');
  await fl.evaluate(() => { location.hash = '#einstellungen'; });
  await fl.waitForSelector('#members [data-pw-mem]', { timeout: 8000 }).catch(() => {});
  await fl.click('#members [data-pw-mem]'); await fl.waitForSelector('#mmsg input', { timeout: 8000 }).catch(() => {});
  const plink = await fl.inputValue('#mmsg input').catch(() => '');
  ok(/type=recovery/.test(plink), 'Inhaberin erzeugt einen Passwort-Link', plink);
  const au = await ctx(); await au.goto(plink); await au.waitForSelector('#vNewPw:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok(await au.isVisible('#npw'), 'Link öffnet die Seite für ein neues Passwort');
  await au.fill('#npw', 'kurz'); await au.evaluate(() => document.getElementById('fn').noValidate = true); await au.click('#ngo');
  ok(/mindestens 8 Zeichen/.test(await au.textContent('#nmsg')), 'zu kurzes Passwort wird abgelehnt');
  await au.fill('#npw', 'aushilfe-2027'); await au.click('#ngo'); await au.waitForSelector('#app:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok(await au.isVisible('#app') && !!(await signIn('aushilfe@test.de', 'aushilfe-2027')), 'neues Passwort gilt, Aushilfe ist im Buch');
  ok(!(await signIn('aushilfe@test.de', 'falsch-falsch')), 'falsches Passwort wird abgelehnt');

  ok(errs.length === 0, 'keine Fehler in den Seiten', errs);
  await browser.close();
  console.log(`\n${pass} bestanden, ${failN} fehlgeschlagen`);
  process.exit(failN ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
