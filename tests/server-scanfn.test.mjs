// Run from the repo root:  node tests/server-scanfn.test.mjs
//
// The receipt reader function, actually run. Every earlier check on it was a
// regex over its source, and two of them passed for a week while the model
// name they described had been retired by Google — then failed the moment the
// code was fixed, which is the wrong way round. These call it.
import { readFileSync } from 'node:fs';

let fails = 0;
function check(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fails++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label +
    (ok ? '' : '\n         got  ' + g + '\n         want ' + w));
}

const KEYS = ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'GROQ_API_KEY',
              'MISTRAL_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY',
              'OCR_SPACE_API_KEY'];
const clearKeys = () => KEYS.forEach((k) => { delete process.env[k]; });
clearKeys();
process.env.SCAN_TIME_BUDGET_MS = '4000';

// A scan needs a signed-in caller: the function asks Supabase who the token
// belongs to before it spends a provider's key. Every `globalThis.fetch = …`
// below stands in for the providers; this sits in front of whichever one is
// current and answers the Supabase half, so those mocks stay about providers.
process.env.SUPABASE_URL = 'https://project.supabase.test';
process.env.SUPABASE_ANON_KEY = 'anon';
const TOKENS = { 'good-token': 'user-1', 'busy-token': 'user-2' };
const authCalls = [];
let providerFetch = async () => { throw new Error('no provider mock set'); };
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  get: () => async (url, opts) => {
    if (String(url).endsWith('/auth/v1/user')) {
      const tok = String((opts && opts.headers && opts.headers.Authorization) || '')
        .replace(/^Bearer /, '');
      authCalls.push(tok);
      return TOKENS[tok]
        ? new Response(JSON.stringify({ id: TOKENS[tok] }), { status: 200 })
        : new Response(JSON.stringify({ msg: 'bad jwt' }), { status: 401 });
    }
    return providerFetch(url, opts);
  },
  set: (fn) => { providerFetch = fn; },
});

const scan = (await import('../netlify/functions/scan.mjs')).default;

const png = { mime: 'image/png', data: 'AAAA' };
const post = (body, token = 'good-token') => new Request('http://x/.netlify/functions/scan', {
  method: 'POST',
  headers: Object.assign({ 'content-type': 'application/json' },
    token ? { authorization: 'Bearer ' + token } : {}),
  body: JSON.stringify(body),
});
const one = () => post({ images: [png] });

// Google's reply shape, and an OpenAI-shaped one.
const gemini = (rows) => new Response(JSON.stringify({
  candidates: [{ content: { parts: [{ text: JSON.stringify({ rows }) }] } }],
}), { status: 200 });
const openai = (rows) => new Response(JSON.stringify({
  choices: [{ message: { content: JSON.stringify({ rows }) } }],
}), { status: 200 });
const refused = (status, message, headers) =>
  new Response(JSON.stringify({ error: { code: status, message } }),
    { status, headers: headers || {} });

const ROW = { name: 'Bottle Gourd', qty: 1, price: 35, kind: 'item' };
const PAISE = { name: 'Bottle Gourd', qty: 1, totalPaise: 3500, kind: 'item' };

console.log('--- with no key set, scanning is impossible and says so ---');
let r = await scan(new Request('http://x/'));
let body = await r.json();
check('GET says it is not ready', body.ready, false);
check('and names every provider it could use', body.providers, []);
r = await scan(one());
check('POST is a 501, which the client turns into "no reader is set up"',
  r.status, 501);
check('naming the variables that would turn it on',
  /GEMINI_API_KEY[\s\S]*ANTHROPIC_API_KEY/.test((await r.json()).detail), true);

console.log('\n--- one provider configured ---');
process.env.GEMINI_API_KEY = 'k';
r = await scan(new Request('http://x/'));
check('GET says it is ready', (await r.json()).ready, true);

globalThis.fetch = async (url) => String(url).includes('/models?')
  ? new Response(JSON.stringify({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
    ] }), { status: 200 })
  : gemini([ROW]);
console.log('\n--- the keys are only spent for a signed-in account ---');
let providerCalls = 0;
const geminiWithModels = async (url) => String(url).includes('/models?')
  ? new Response(JSON.stringify({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
    ] }), { status: 200 })
  : gemini([ROW]);
globalThis.fetch = async (url) => { providerCalls++; return geminiWithModels(url); };
r = await scan(post({ images: [png] }, null));
check('no token: 401', r.status, 401);
r = await scan(post({ images: [png] }, 'forged-token'));
check('a token Supabase does not recognise: 401', r.status, 401);
check('and neither reached a provider', providerCalls, 0);
r = await scan(new Request('http://x/?diagnose'));
check('the diagnosis, which names the keys, needs a session too', r.status, 401);

process.env.SCAN_RATE_LIMIT = '2';
const busy = () => scan(post({ images: [png] }, 'busy-token'));
r = await busy(); r = await busy(); r = await busy();
check('one account cannot scan without limit', r.status, 429);
check('and is told when it can go again', (await r.json()).retryInMs > 0, true);
delete process.env.SCAN_RATE_LIMIT;

globalThis.fetch = geminiWithModels;
r = await scan(one());
body = await r.json();
check('the receipt is read', body.rows, [PAISE]);
check('and the answer says which provider and model read it',
  /^Gemini · gemini-/.test(body.by), true);

console.log('\n--- a retired model name is not a dead end ---');
clearKeys();
process.env.GEMINI_API_KEY = 'k';
delete process.env.OPENAI_MODEL;
let models = [];
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/models?')) {
    return new Response(JSON.stringify({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
    ] }), { status: 200 });
  }
  const model = u.split('/models/')[1].split(':')[0];
  models.push(model);
  return models.length === 1
    ? refused(404, 'no longer available to new users')
    : gemini([ROW]);
};
r = await scan(one());
check('it moves on to the next name', models.length, 2);
check('and reads the receipt with that one', (await r.json()).rows, [PAISE]);

console.log('\n--- everything refuses ---');
clearKeys();
process.env.GEMINI_API_KEY = 'k';
globalThis.fetch = async (url) => String(url).includes('/models?')
  ? new Response(JSON.stringify({ models: [
      { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
    ] }), { status: 200 })
  : refused(500, 'upstream exploded');
r = await scan(one());
body = await r.json();
check('the status says try later', r.status, 503);
check('the client is told to stop waiting on the cloud', body.fallback, true);
check('and told what was tried, so it is not a mystery',
  body.tried.length > 0, true);

console.log('\n--- what comes back is money, so it is checked ---');
clearKeys();
process.env.GEMINI_API_KEY = 'k';
process.env.GEMINI_MODEL = 'gemini-3.6-flash';
globalThis.fetch = async () => gemini([
  { name: 'Handling Fee', qty: 1, price: 12, kind: 'fee' },
  { name: 'Apples', qty: 1, price: 178.5, kind: 'item' },
  { name: 'Lady Finger', qty: 2, price: 24, kind: 'item' },
  { name: '', qty: 1, price: 99, kind: 'item' },
  { name: 'Free sample', qty: 1, price: 0, kind: 'item' },
  { name: 'Barcode', qty: 1, price: 9999999, kind: 'item' },
  { name: 'Odd qty', qty: 0, price: 5, kind: 'item' },
]);
r = await scan(one());
check('rupees become integer paise, fees last, nonsense dropped',
  (await r.json()).rows.map((x) => x.kind + '|' + x.totalPaise + '|x' + x.qty + '|' + x.name),
  ['item|17850|x1|Apples', 'item|2400|x2|Lady Finger', 'item|500|x1|Odd qty',
   'fee|1200|x1|Handling Fee']);

console.log('\n--- a model that wraps its JSON in a fence ---');
globalThis.fetch = async () => new Response(JSON.stringify({
  candidates: [{ content: { parts: [{
    text: 'Here you go:\n```json\n{"rows":[' + JSON.stringify(ROW) + ']}\n```',
  }] } }],
}), { status: 200 });
r = await scan(one());
check('is unwrapped rather than refused', (await r.json()).rows, [PAISE]);

console.log('\n--- what it will not accept ---');
globalThis.fetch = async () => gemini([]);
check('nothing sent', (await scan(post({ images: [] }))).status, 400);
check('not an image',
  (await scan(post({ images: [{ mime: 'application/pdf', data: 'AA' }] }))).status, 400);
check('more screenshots than it will read',
  (await scan(post({ images: new Array(9).fill(png) }))).status, 400);
check('a DELETE is never a scan',
  (await scan(new Request('http://x/', { method: 'DELETE' }))).status, 405);

// The prompt is the whole accuracy story now there is no second reader.
const src = readFileSync('netlify/functions/scan.mjs', 'utf8');
check('the model is told the struck-out price is not what was paid',
  /use the amount PAID/.test(src), true);
check('and that several screenshots are one order',
  /consecutive parts of the same scrolling list/.test(src), true);
check('and to read decimals exactly, which is what OCR could not do',
  /100\.00 is one hundred, not ten thousand/.test(src), true);

console.log('\n--- a provider out of quota is not the end of the scan ---');
clearKeys();
process.env.GEMINI_API_KEY = 'k';
process.env.OPENAI_API_KEY = 'k';
process.env.OPENAI_MODEL = 'gpt-4o-mini';   // skip discovery for the second
let asked = [];
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('generativelanguage')) {
    asked.push('gemini');
    return refused(429, 'Quota exceeded', { 'retry-after': '30' });
  }
  asked.push('openai');
  return openai([ROW]);
};
r = await scan(one());
body = await r.json();
check('the next provider answers', body.rows, [PAISE]);
check('it is OpenAI that did', /^OpenAI · /.test(body.by), true);
check('and the one that refused is reported, not hidden',
  body.tried.map((t) => t.label + ':' + t.error), ['Gemini:rate limited']);
check('with how long to wait before trying it again',
  body.tried[0].retryInMs, 30000);

console.log('\n--- a provider on cooldown is skipped, not re-asked ---');
asked = [];
r = await scan(one());
check('Gemini is not called again', asked.includes('gemini'), false);
check('but the scan still succeeds', (await r.json()).rows, [PAISE]);

console.log('\n--- OCR.space, the last resort ---');
// What OCR.space's engine 2 sends back for a quick-commerce screenshot.
const OCR_TEXT = 'Amul Taaza Toned Milk\n500 ml\n2 units ₹54 ₹58\nHandling Fee ₹9.00\n' +
  'Grand Total ₹63\nOrder ID 1234567';
const OCR_ROWS = [
  { name: 'Amul Taaza Toned Milk', qty: 2, totalPaise: 5400, kind: 'item' },
  { name: 'Handling Fee', qty: 1, totalPaise: 900, kind: 'fee' },
];
let ocrSent = [];
const ocrSpace = (answer) => async (url, init) => {
  const u = String(url);
  if (u.includes('ocr.space')) {
    ocrSent.push({ key: init.headers.apikey, form: new URLSearchParams(init.body) });
    return new Response(JSON.stringify(answer), { status: 200 });
  }
  asked.push(u.includes('generativelanguage') ? 'gemini' : u);
  return refused(429, 'quota', { 'retry-after': '30' });
};

clearKeys();
process.env.OCR_SPACE_API_KEY = 'ocr-key';
r = await scan(new Request('http://x/'));
body = await r.json();
check('with only its key set, the scanner is ready', body.ready, true);
check('and names it', body.providers, ['OCR.space']);

globalThis.fetch = ocrSpace({ ParsedResults: [{ ParsedText: OCR_TEXT }] });
ocrSent = [];
r = await scan(one());
body = await r.json();
check('it is the one reader then, and its text becomes rows', body.rows, OCR_ROWS);
check('the answer says it was text recognition', [body.by, body.ocr],
  ['OCR.space · text recognition', true]);
check('sent with the key, engine 2, and the image as a data URL',
  [ocrSent[0].key, ocrSent[0].form.get('OCREngine'),
   ocrSent[0].form.get('base64Image').startsWith('data:image/png;base64,')],
  ['ocr-key', '2', true]);

process.env.GEMINI_API_KEY = 'k';
process.env.GEMINI_MODEL = 'gemini-3.6-flash';
asked = [];
ocrSent = [];
r = await scan(one());
body = await r.json();
check('with a model set too, a failed model run says OCR.space is there',
  [r.status, body.fallback, body.ocr], [503, true, true]);
check('but does not ask it in the same request — that is the app\'s second call',
  ocrSent.length, 0);

asked = [];
r = await scan(post({ images: [png], engine: 'ocr' }));
body = await r.json();
check('asked for it by name, OCR.space reads it', body.rows, OCR_ROWS);
check('and no model is asked again', asked.length, 0);

globalThis.fetch = ocrSpace({ IsErroredOnProcessing: true,
  ErrorMessage: ['You may only perform this action upto maximum 180 number of times'] });
r = await scan(post({ images: [png], engine: 'ocr' }));
body = await r.json();
check('when OCR.space fails too, the app is told, with OCR.space named',
  [r.status, body.fallback, body.tried[0].label], [503, true, 'OCR.space']);

globalThis.fetch = ocrSpace({ ParsedResults: [{ ParsedText: 'Order ID 1234567\nThank you' }] });
r = await scan(post({ images: [png], engine: 'ocr' }));
body = await r.json();
check('text with no priced line is a failure, not an empty list',
  [r.status, body.tried[0].error], [503, 'found nothing']);

delete process.env.OCR_SPACE_API_KEY;
r = await scan(post({ images: [png], engine: 'ocr' }));
check('asked for it without its key, a 501', r.status, 501);
r = await scan(new Request('http://x/'));
check('and the models alone no longer offer it', (await r.json()).providers, ['Gemini']);

console.log('\n' + (fails ? fails + ' FAILURE(S)' : 'all checks passed'));
process.exit(fails ? 1 : 0);
