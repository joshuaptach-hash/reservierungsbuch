// Öffentliche Angaben zum Supabase-Projekt. Diese Werte sind nicht geheim (sie stehen in jeder Web-App),
// der Schutz der Daten liegt in den Zugriffsregeln der Datenbank (supabase/migrations) und im Server (server/api.js).
export const SUPABASE = {
  url: 'https://wlyljbuwqufwtqgqkxff.supabase.co',
  key: 'sb_publishable_vp_ULBaiT8DIzmnq3b0PhQ_XUvwcl3z', // „Publishable key“ des Supabase-Projekts
};
// Lokale Testumgebung (npx supabase start), der Schlüssel ist der allgemein bekannte Testschlüssel
export const SUPABASE_LOCAL = {
  url: 'http://127.0.0.1:54321',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0',
};
// Gerätezugänge und Gerätecodes sind eigene Konten mit einer Adresse unter dieser Domain. Dorthin geht nie eine Mail.
export const ACCOUNT_DOMAIN = 'reservierungsbuch-7ab18.firebaseapp.com';
