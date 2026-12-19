// Gesamttest gegen die lokalen Firebase-Emulatoren: npm test
const { chromium } = require('playwright');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');

const BASE = 'http://127.0.0.1:5000', PROJECT = 'demo-resbuch';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
initializeApp({ projectId: PROJECT });
let pass = 0, failN = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ok  ' + name); } else { failN++; console.log('FEHLER ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } };
let ipN = 0;
const api = async (path, { method = 'GET', body, token, ip } = {}) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip || '10.1.0.' + (++ipN), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) {}
  return { status: r.status, ...j };
};
const signIn = async (email, password) => (await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) })).json()).idToken;
const setPw = async (email, password) => { const u = await getAuth().getUserByEmail(email); await getAuth().updateUser(u.uid, { password }); return u.uid; };
const until = async (fn, ms = 6000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 150)); } return v; };
const fsGet = async (path, token) => (await fetch(FS + '/' + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} })).status;
const login = async (page, email, pw) => { await page.goto(BASE + '/app'); await page.waitForSelector('#vLogin:not([hidden])'); await page.fill('#lemail', email); await page.fill('#lpw', pw); await page.click('#lgo'); };

(async () => {
  const db = getFirestore();
  await getAuth().createUser({ uid: 'super1', email: 'betreiber@test.de', password: 'betreiber123' });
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
  const b1 = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'Familie Becker', ph: '0171 5550101', msg: 'Kinderstuhl' } });
  ok(b1.ok && b1.kind === 'booking', 'Online-Buchung', b1);
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'X', ph: '0171 5550101' } })).status === 400, 'Name fehlt → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'Ohne Nummer', ph: '12' } })).status === 400, 'Telefon fehlt → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: '03:00', p: 4, art: 'tisch', n: 'Nachts', ph: '0171 5550101' } })).status === 400, 'Uhrzeit außerhalb → abgelehnt');
  ok((await api('/t/sportheim/book', { method: 'POST', body: { d: closed, t: T, p: 4, art: 'tisch', n: 'Ruhetag', ph: '0171 5550101' } })).status === 400, 'Ruhetag → abgelehnt');
  const bot = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 4, art: 'tisch', n: 'Bot', ph: '0171 5550101', website: 'http://spam' } });
  const rq = await api('/t/sportheim/book', { method: 'POST', body: { d: D, t: T, p: 22, art: 'room-N', n: 'Schneider Bau GmbH', ph: '0681 5550142', occ: 'Firmenfeier', msg: 'Buffet' } });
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
  // Bremse: mehr als 6 Buchungen pro Stunde vom selben Anschluss
  const many = []; for (let i = 0; i < 8; i++) many.push((await api('/t/sportheim/book', { method: 'POST', ip: '10.9.9.9', body: { d: addDays(D, 7), t: T, p: 2, art: 'tisch', n: 'Viel ' + i, ph: '0171 55503' + i } })).status);
  ok(many.slice(0, 6).every(s => s === 200) && many[6] === 429 && many[7] === 429, 'Bremse gegen Massen-Buchungen', many);
  await api('/admin/tenants/linde', { method: 'PATCH', token: supTok, body: { active: false } });
  ok((await api('/t/linde')).status === 403, 'pausierter Betrieb nimmt keine Online-Buchungen an');
  await api('/admin/tenants/linde', { method: 'PATCH', token: supTok, body: { active: true } });

  console.log('3 Zugriffsregeln der Datenbank');
  ok(await fsGet('tenants/sportheim/bookings') === 403, 'ohne Anmeldung keine Reservierungen lesbar');
  ok(await fsGet('tenants/sportheim') === 403, 'ohne Anmeldung kein Betrieb lesbar');
  ok(await fsGet('tenants/sportheim/bookings', chefTok) === 200, 'Inhaberin liest eigene Reservierungen');
  ok(await fsGet('tenants/linde/bookings', chefTok) === 403, 'Inhaberin liest keinen fremden Betrieb');
  ok(await fsGet('tenants/sportheim/requests', wirtTok) === 403, 'fremder Inhaber liest keine Anfragen');
  ok(await fsGet('tenants/sportheim/bookings', supTok) === 403, 'Betreiber liest ohne Freigabe keine Gästedaten');
  ok(await fsGet('ratelimits', chefTok) === 403 && await fsGet('users/super1', chefTok) === 403, 'interne Sammlungen gesperrt');
  const patch = async (path, token, fields, mask) => (await fetch(`${FS}/${path}?${mask.map(m => 'updateMask.fieldPaths=' + m).join('&')}`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) })).status;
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
  await gast.click(`#slots [data-t="${sl.slots[2].t}"]`); await gast.fill('#nm', 'Jana K.'); await gast.fill('#ph', '0151 5550199'); await gast.selectOption('#occ', 'Geburtstag');
  await gast.click('#send'); await gast.waitForSelector('#done:not([hidden])');
  ok(/Anfrage gesendet/.test(await gast.textContent('#done')), 'Anfrage bestätigt');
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
  await chef.evaluate(() => { location.hash = '#plan'; }); await chef.click(`#days2 [data-d="${D}"]`); await chef.click(`#at [data-a="${T}"]`);
  ok(/\d+\/25/.test(await chef.textContent('#kpi')) && (await chef.$$('#rooms .chip')).length === 3, 'Tischplan mit drei Räumen', await chef.textContent('#kpi'));
  await chef.click('#rooms [data-rm="K"]'); ok(/Kegelclub · 8 Pers\./.test(await chef.textContent('#plan')), 'Kegelbahn im Plan belegt');
  await chef.evaluate(() => { location.hash = '#einstellungen'; }); await chef.fill('#st-66', '2'); await chef.fill('#rq', '12'); await chef.click('#f3 button[type=submit]');
  await chef.waitForSelector('#saved:not([hidden])');
  const cfg = await until(async () => { const c = (await db.doc('tenants/sportheim').get()).data().cfg; return c.reqMin === 12 ? c : null; }) || {seats:{}}; ok(cfg.seats['66'] === 2 && cfg.reqMin === 12, 'Einstellungen gespeichert', [cfg.seats['66'], cfg.reqMin]);
  ok((await api('/t/sportheim')).reqFrom === 11, 'Anfrage-Grenze für Gäste: größter Tisch + 1', (await api('/t/sportheim')).reqFrom);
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
  ok(errs.length === 0, 'keine Fehler in den Seiten', errs);
  await browser.close();
  console.log(`\n${pass} bestanden, ${failN} fehlgeschlagen`);
  process.exit(failN ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
