// Run from the repo root:  node tests/server-wiring.test.mjs
//
// Holds the app and supabase/schema.sql to each other. A misspelled column,
// a parameter that does not exist or a function nobody was granted fails only
// at runtime, on somebody's phone. TypeScript cannot see any of them, because
// the client is not generated from the schema.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));

const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
// Comments are not code: a check has failed before by matching prose.
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
const files = Object.fromEntries(walk('src').filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
  .map((f) => [f, noComments(readFileSync(f, 'utf8'))]));
const app = Object.values(files).join('\n');
const schema = readFileSync('supabase/schema.sql', 'utf8');
const netlify = readFileSync('netlify.toml', 'utf8');
const readme = readFileSync('README.md', 'utf8');

let fails = 0;
let ran = 0;
function check(label, problems) {
  const bad = Array.isArray(problems) ? problems : problems ? [] : ['no'];
  ran++;
  if (bad.length) fails++;
  console.log((bad.length ? '  FAIL  ' : '  PASS  ') + label + (bad.length ? '\n         ' + JSON.stringify(bad) : ''));
}

/* ---------------- the schema ---------------- */

const tables = {};
for (const m of schema.matchAll(/create table if not exists public\.(\w+)\s*\(([\s\S]*?)\n\);/g)) {
  tables[m[1]] = m[2].split('\n').map((l) => l.trim())
    .filter((l) => l && !/^(constraint|primary key|unique|check|foreign key|--)/i.test(l))
    .map((l) => l.match(/^(\w+)/)?.[1]).filter(Boolean);
}
for (const m of schema.matchAll(/alter table\s+public\.(\w+)\s+add column\s+(?:if not exists\s+)?(\w+)/gi)) {
  if (tables[m[1]] && !tables[m[1]].includes(m[2])) tables[m[1]].push(m[2]);
}
const params = {};
const types = {};
for (const m of schema.matchAll(/create or replace function public\.(\w+)\s*\(([\s\S]*?)\)\s*returns/g)) {
  const list = m[2].split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split(/\s+/));
  params[m[1]] ??= list.map((x) => x[0]);
  types[m[1]] ??= list.map((x) => x[1]).join(',');
}
const granted = [...schema.matchAll(/grant execute on function public\.(\w+)\s*\(([^)]*)\)/g)]
  .map((m) => [m[1], m[2].split(',').map((x) => x.trim()).filter(Boolean).join(',')]);

console.log('--- functions ---');
const called = [...new Set([...app.matchAll(/\brpc(?:<[^(]*>)?\(\s*'(\w+)'/g)].map((m) => m[1]))];
check(called.length + ' functions called, every one defined', called.length < 25 ? ['found only ' + called.length] : called.filter((f) => !params[f]));
check('every one is granted to signed-in users', called.filter((f) => !granted.some(([g]) => g === f)));
check('every grant signature matches its function', granted.filter(([f, sig]) => types[f] !== sig).map(([f]) => f));

const badArgs = [];
for (const m of app.matchAll(/\brpc(?:<[^(]*>)?\(\s*'(\w+)'\s*,\s*\{([\s\S]*?)\}\s*\)/g)) {
  for (const a of m[2].matchAll(/\b(p_\w+|friend_email)\s*:/g)) if (!params[m[1]]?.includes(a[1])) badArgs.push(m[1] + ' <- ' + a[1]);
}
// create_expense and update_expense share one arguments object.
const both = [...(params.create_expense ?? []), ...(params.update_expense ?? [])];
for (const a of files[join('src', 'features', 'entry', 'form.ts')].matchAll(/\b(p_\w+)\b/g)) if (!both.includes(a[1])) badArgs.push('expense <- ' + a[1]);
check('every argument is a real parameter', [...new Set(badArgs)]);

console.log('\n--- columns ---');
const badColumns = [];
const constants = Object.fromEntries([...app.matchAll(/const (\w*COLUMNS)\s*=\s*((?:\s*'[^']*'\s*\+?)+)/g)]
  .map((m) => [m[1], [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1]).join('')]));
const COLUMNS_IN = { EXPENSE_COLUMNS: 'expenses', COLUMNS: 'recurring_expenses', BILL_COLUMNS: 'pending_bills' };
const outer = (list) => list.replace(/\w+\([^)]*\)/g, '').split(',').map((c) => c.trim()).filter((c) => c && c !== '*');
for (const [name, list] of Object.entries(constants)) {
  if (!COLUMNS_IN[name]) badColumns.push('unknown list ' + name);
  else for (const c of outer(list)) if (!tables[COLUMNS_IN[name]].includes(c)) badColumns.push(COLUMNS_IN[name] + '.' + c);
}
let reads = 0;
for (const m of app.matchAll(/\bfrom\('(\w+)'\)\s*\.select\('([^']*)'/g)) {
  if (!tables[m[1]]) continue;
  reads++;
  for (const c of outer(m[2])) if (!tables[m[1]].includes(c)) badColumns.push(m[1] + '.' + c);
}
check(reads + ' selects and ' + Object.keys(constants).length + ' column lists, all real', reads < 10 ? ['found only ' + reads] : badColumns);
const mine = schema.match(/function public\.my_profile\(\)[\s\S]*?\$\$;/)[0];
const wanted = [...mine.matchAll(/'(\w+)', p\.\w+/g)].map((m) => m[1]);
const read = new Set([...app.matchAll(/\bprofile\??\.([a-z_]+)/g)].map((m) => m[1]).filter((c) => tables.profiles.includes(c)));
// One left out reads as undefined, which looks like "never set".
check('every profile column the app reads comes from my_profile()', wanted.length < 10 ? ['found only ' + wanted.length] : [...read].filter((c) => !wanted.includes(c) && c !== 'created_at'));

console.log('\n--- notifications ---');
const settings = files[join('src', 'features', 'notifications', 'NotificationSettings.tsx')];
const emitted = new Set([...schema.matchAll(/when '(\w+)' then/g)].map((m) => m[1]).filter((t) => /^(expense_|settle|comment|nudge|friend_|group_|recurring_|bill_|month_)/.test(t)));
check('every kind the schema switches on can be turned off', [...emitted].filter((t) => !settings.includes(`'${t}'`)));

console.log('\n--- the deploy ---');
const omit = netlify.match(/SECRETS_SCAN_OMIT_KEYS = "([^"]*)"/)?.[1].split(',') ?? [];
check('only the public Supabase settings skip the secret scan', omit.filter((k) => !['SUPABASE_URL', 'SUPABASE_ANON_KEY'].includes(k)));
check('it builds, and publishes only the build', /command = "npm run build"/.test(netlify) && /publish = "dist"/.test(netlify));
check('the microphone is allowed for this origin only', /microphone=\(self\)/.test(netlify) && !/=\*/.test(netlify));
const leaked = [...walk('src'), ...walk('scripts'), ...walk('netlify'), ...walk('public')].filter((f) => !/\.(png|svg|woff2)$/.test(f))
  .filter((f) => [...readFileSync(f, 'utf8').matchAll(/eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g)].some((m) => /service_role/.test(Buffer.from(m[1], 'base64url').toString())));
check('no service_role key is committed', leaked);

console.log('\n--- the README ---');
check('every table is named', Object.keys(tables).filter((t) => !readme.includes(t)));
check('the table count is right (' + Object.keys(tables).length + ')', readme.includes(Object.keys(tables).length + ' tables'));

console.log('\n' + ran + ' checks · ' + (fails ? fails + ' FAILED' : 'all passed'));
process.exit(fails ? 1 : 0);
