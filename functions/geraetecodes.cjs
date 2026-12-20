// Erzeugt Gerätecodes für einen Betrieb, ohne dass sich jemand anmelden muss.
// Aufruf in der Cloud Shell:  node functions/geraetecodes.cjs sportheim reservierungsbuch-7ab18 3
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { randomBytes, createHash } = require('crypto');

const slug = process.argv[2];
const project = process.argv[3] || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
const count = Math.min(Math.max(parseInt(process.argv[4], 10) || 3, 1), 10);
if (!slug || !project) { console.error('Aufruf: node functions/geraetecodes.cjs <betrieb> <projekt-id> [anzahl]'); process.exit(1); }
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

(async () => {
  initializeApp({ projectId: project });
  const db = getFirestore(), auth = getAuth();
  const t = await db.doc('tenants/' + slug).get();
  if (!t.exists) throw new Error('Den Betrieb „' + slug + '“ gibt es nicht.');
  const name = t.data().name || slug, out = [];
  for (let n = 1; n <= count; n++) {
    const rnd = randomBytes(8); let code = ''; for (let i = 0; i < 8; i++) code += ABC[rnd[i] % ABC.length];
    const email = `code.${createHash('sha256').update(code).digest('hex').slice(0, 24)}@${project}.firebaseapp.com`;
    const user = await auth.createUser({ email, password: code });
    const batch = db.batch();
    batch.set(db.doc(`tenants/${slug}/members/${user.uid}`), { uid: user.uid, email, role: 'staff', code: true, label: 'Gerätecode ' + new Date().toISOString().slice(0, 10) + ' Nr. ' + n, added: Date.now() });
    batch.set(db.doc('users/' + user.uid), { email, tenants: { [slug]: { role: 'staff', name } } }, { merge: true });
    await batch.commit();
    out.push(code.slice(0, 4) + '-' + code.slice(4));
  }
  console.log('\nGerätecodes für ' + name + ':\n\n  ' + out.join('\n  ') + '\n\nEintippen auf https://' + project + '.web.app/app unter „Oder mit Testcode“.\n');
})().catch(e => { console.error('Fehler: ' + e.message); process.exit(1); });
