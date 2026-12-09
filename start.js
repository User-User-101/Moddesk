// One command: `npm install && npm start`
// Prompts for missing settings (first run), writes .env, creates the Supabase tables if needed, then starts the server.
const fs = require('fs'), path = require('path'), readline = require('readline'), crypto = require('crypto');
const ENV = path.join(__dirname, '.env');

if (fs.existsSync(ENV)) for (const l of fs.readFileSync(ENV, 'utf8').split('\n')) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
}

const ask = async (it, q) => { process.stdout.write(q); const { value } = await it.next(); return (value || '').trim(); };   // line queue, so pasted multi-line input works

async function wizard() {
  const need = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY'].filter(k => !process.env[k]);
  const first = need.length > 0 || !process.env.ADMIN_CODE;
  if (!first) return;
  if (!process.stdin.isTTY) { console.error('Missing settings: ' + [...need, !process.env.ADMIN_CODE && 'ADMIN_CODE'].filter(Boolean).join(', ') + '. Set them as environment variables.'); process.exit(1); }
  const rl = readline.createInterface({ input: process.stdin }), it = rl[Symbol.asyncIterator]();
  console.log('\nFirst-time setup (answers are saved to .env, which stays on this machine)\n');
  if (!process.env.SUPABASE_URL) process.env.SUPABASE_URL = await ask(it, 'Supabase Project URL (https://xxxx.supabase.co): ');
  if (!process.env.SUPABASE_SERVICE_KEY) process.env.SUPABASE_SERVICE_KEY = await ask(it, 'Supabase service_role / secret key: ');
  if (!process.env.DATABASE_URL) process.env.DATABASE_URL = await ask(it, 'Supabase Postgres connection string (Connect > Session pooler; lets me create the tables): ');
  if (!process.env.ADMIN_CODE) {
    const c = await ask(it, 'Admin verification code (leave blank to generate one): ');
    process.env.ADMIN_CODE = c || crypto.randomBytes(9).toString('base64url');
    console.log('Admin verification code: ' + process.env.ADMIN_CODE + '   (use it in the third box when you sign up)');
  }
  rl.close();
  if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  const keys = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'DATABASE_URL', 'ADMIN_CODE', 'SESSION_SECRET'];
  fs.writeFileSync(ENV, keys.filter(k => process.env[k]).map(k => k + '=' + process.env[k]).join('\n') + '\n', { mode: 0o600 });
  console.log('Saved .env\n');
}

async function schema() {
  if (!process.env.DATABASE_URL) { console.log('No DATABASE_URL set: assuming the tables already exist (run schema.sql yourself if not).'); return; }
  const { Client } = require('pg');
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  const { rows } = await db.query("select to_regclass('public.users') u, to_regclass('public.bans') b");
  if (rows[0].u && rows[0].b) console.log('Database tables found.');
  else { await db.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8')); console.log('Database tables created.'); }
  await db.end();
}

(async () => {
  await wizard();
  if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');   // sessions reset on restart if you never set one
  try { await schema(); } catch (e) { console.error('\nCould not set up the database: ' + e.message + '\nCheck DATABASE_URL (use the Session pooler string, with your DB password filled in).'); process.exit(1); }
  require('./server.js');
})();
