// Erzeugt Testcodes für neue Betriebe. Wer einen Code auf der Anmeldeseite eintippt,
// legt ein eigenes Konto und einen eigenen, leeren Betrieb an. Jeder Code gilt einmal.
// Aufruf in der Cloud Shell:  node functions/testcodes.cjs reservierungsbuch-7ab18 3
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { randomBytes } = require('crypto');

const project = process.argv[2] || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
const count = Math.min(Math.max(parseInt(process.argv[3], 10) || 3, 1), 10);
if (!project || /^\d+$/.test(project)) { console.error('Aufruf: node functions/testcodes.cjs <projekt-id> [anzahl]'); process.exit(1); }
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

(async () => {
  initializeApp({ projectId: project });
  const db = getFirestore(), out = [];
  for (let n = 0; n < count; n++) {
    const rnd = randomBytes(8); let code = 'TEST'; for (let i = 0; i < 8; i++) code += ABC[rnd[i] % ABC.length];
    await db.doc('trials/' + code).create({ code, label: '', created: Date.now() + n, used: false });
    out.push(code.slice(0, 4) + '-' + code.slice(4, 8) + '-' + code.slice(8));
  }
  console.log('\nTestcodes für neue Betriebe:\n\n  ' + out.join('\n  ') + '\n\nEintippen auf https://' + project + '.web.app/app unter „Oder mit Testcode“. Jeder Code gilt einmal.\n');
})().catch(e => { console.error('Fehler: ' + e.message); process.exit(1); });
