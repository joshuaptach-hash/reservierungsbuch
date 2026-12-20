// Erzeugt einen Zugangslink für die Geräte eines Betriebs, ohne dass sich jemand anmelden muss.
// Aufruf in der Cloud Shell:  node functions/zugangslink.cjs sportheim reservierungsbuch-7ab18
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { randomBytes } = require('crypto');

const slug = process.argv[2];
const project = process.argv[3] || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
if (!slug || !project) { console.error('Aufruf: node functions/zugangslink.cjs <betrieb> <projekt-id>'); process.exit(1); }

(async () => {
  initializeApp({ projectId: project });
  const db = getFirestore(), auth = getAuth();
  const t = await db.doc('tenants/' + slug).get();
  if (!t.exists) throw new Error('Den Betrieb „' + slug + '“ gibt es nicht.');
  const email = `geraet.${slug}@${project}.firebaseapp.com`, secret = randomBytes(24).toString('base64url');
  let user = null; try { user = await auth.getUserByEmail(email); } catch (e) { user = null; }
  if (user) await auth.updateUser(user.uid, { password: secret }); else user = await auth.createUser({ email, password: secret });
  const batch = db.batch();
  batch.set(db.doc(`tenants/${slug}/members/${user.uid}`), { uid: user.uid, email, role: 'staff', device: true, added: Date.now() });
  batch.set(db.doc('users/' + user.uid), { email, tenants: { [slug]: { role: 'staff', name: t.data().name || slug } } }, { merge: true });
  await batch.commit();
  console.log('\nZugangslink für ' + (t.data().name || slug) + ':\n\nhttps://' + project + '.web.app/app#z=' + slug + '.' + secret + '\n\nEin früherer Link gilt ab jetzt nicht mehr.\n');
})().catch(e => { console.error('Fehler: ' + e.message); process.exit(1); });
