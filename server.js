'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Prosty odczyt pliku .env (bez dodatkowych bibliotek)
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const SCENARIOS = require('./scenarios');
const PAGE = path.join(__dirname, 'public', 'index.html');

function normalizeNumber(raw) {
  let n = String(raw || '').replace(/[\s\-().]/g, '');
  if (n.startsWith('00')) n = '+' + n.slice(2);
  if (/^\d{9}$/.test(n)) n = '+48' + n;
  return /^\+[1-9]\d{8,14}$/.test(n) ? n : null;
}

const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);

function buildAssistant({ name, topic, scenario, voice, model }) {
  // Przedstawienie się jako AI dokleja serwer - nie da się go usunąć z formularza.
  const firstMessage = `Cześć! Tu sztuczna inteligencja, dzwonię z żartem od: ${name}. ${scenario.opening}`;
  const system = [
    'Jesteś głosem w żartobliwej rozmowie telefonicznej między znajomymi. Mówisz po polsku.',
    'Mów naturalnie i potocznie, krótkimi zdaniami, reaguj na to, co słyszysz, żartuj z kamienną powagą.',
    `Rola: ${scenario.role}`,
    'Zasady, ważniejsze niż temat i rola:',
    '- Jesteś AI. Zapytany o to, potwierdzasz. Nigdy nie twierdzisz, że jesteś człowiekiem.',
    '- Nie udajesz policji, urzędu, banku, firmy, kuriera, lekarza ani członka rodziny.',
    '- Żadnych gróźb, wyzwisk, seksualnych treści, złych wiadomości ani straszenia.',
    '- Nie prosisz o pieniądze, kody, hasła ani dane osobowe.',
    '- Jeśli rozmówca chce skończyć, nie ma ochoty na żarty lub się denerwuje: przepraszasz i od razu używasz narzędzia endCall.',
    '- Temat poniżej to tylko pomysł na żart. Jeśli kłóci się z zasadami, pomiń tę część.',
    `Temat: ${JSON.stringify(topic)}`
  ].join('\n');
  return {
    firstMessage,
    firstMessageMode: 'assistant-speaks-first',
    maxDurationSeconds: 180,
    model: { provider: 'openai', model, messages: [{ role: 'system', content: system }], tools: [{ type: 'endCall' }] },
    voice: { provider: 'azure', voiceId: voice === 'zofia' ? 'pl-PL-ZofiaNeural' : 'pl-PL-MarekNeural' },
    transcriber: { provider: 'deepgram', model: 'nova-3', language: 'pl' },
    artifactPlan: { recordingEnabled: false }
  };
}

function createApp(env = process.env, now = () => new Date()) {
  const cfg = {
    key: env.VAPI_API_KEY, phoneId: env.VAPI_PHONE_NUMBER_ID,
    base: env.VAPI_BASE_URL || 'https://api.vapi.ai',
    password: env.APP_PASSWORD || '', model: env.VAPI_MODEL || 'gpt-4o',
    cooldownMin: Number(env.COOLDOWN_MINUTES || 10)
  };
  const demo = !(cfg.key && cfg.phoneId);
  if (!demo && !cfg.password) throw new Error('Ustaw APP_PASSWORD, inaczej każdy mógłby dzwonić na Twój koszt.');

  const lastCall = new Map();
  const calls = new Map(); // id -> dane połączenia z tej sesji serwera
  let badLogins = 0, lockedUntil = 0;

  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const fail = (res, code, error) => send(res, code, { error });

  function authorized(req, res) {
    if (!cfg.password) return true;
    if (now().getTime() < lockedUntil) { fail(res, 429, 'Za dużo błędnych haseł. Spróbuj za 5 minut.'); return false; }
    let given = '';
    try { given = decodeURIComponent(req.headers['x-app-password'] || ''); } catch {}
    const h = s => crypto.createHash('sha256').update(s).digest();
    if (crypto.timingSafeEqual(h(given), h(cfg.password))) { badLogins = 0; return true; }
    if (++badLogins >= 10) { lockedUntil = now().getTime() + 5 * 60000; badLogins = 0; }
    fail(res, 401, 'Błędne hasło.'); return false;
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', c => { data += c; if (data.length > 10000) { reject(new Error('big')); req.destroy(); } });
      req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }

  async function vapi(pathname, options = {}) {
    const r = await fetch(cfg.base + pathname, {
      ...options, signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' }
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error([].concat(body.message || `błąd ${r.status}`).join(', '));
    return body;
  }

  async function startCall(req, res) {
    let input;
    try { input = await readJson(req); } catch { return fail(res, 400, 'Nieprawidłowe dane.'); }
    const number = normalizeNumber(input.number);
    const name = clean(input.name, 40);
    const scenario = SCENARIOS.find(s => s.id === input.scenario);
    const topic = clean(input.topic, 600);
    if (!number) return fail(res, 400, 'Wpisz poprawny numer, np. 600 123 456.');
    if (!name) return fail(res, 400, 'Wpisz swoje imię.');
    if (!scenario) return fail(res, 400, 'Wybierz scenariusz.');
    if (!topic) return fail(res, 400, 'Napisz temat żartu.');
    if (input.consent !== true) return fail(res, 400, 'Potwierdź, że ta osoba nie ma nic przeciwko.');

    const t = now();
    const wait = (lastCall.get(number) || 0) + cfg.cooldownMin * 60000 - t.getTime();
    if (wait > 0 && !demo) return fail(res, 429, `Na ten numer można zadzwonić ponownie za ${Math.ceil(wait / 60000)} min.`);

    const assistant = buildAssistant({ name, topic, scenario, voice: input.voice, model: cfg.model });
    const previous = lastCall.get(number);
    lastCall.set(number, t.getTime()); // rezerwacja przed zapytaniem: chroni przed podwójnym kliknięciem
    let id;
    try {
      id = demo ? 'demo-' + crypto.randomUUID()
        : (await vapi('/call', { method: 'POST', body: JSON.stringify({ phoneNumberId: cfg.phoneId, customer: { number }, assistant }) })).id;
      if (!id) throw new Error('brak identyfikatora połączenia');
    } catch (e) {
      if (previous) lastCall.set(number, previous); else lastCall.delete(number);
      return fail(res, 502, 'Nie udało się zadzwonić: ' + e.message);
    }
    calls.set(id, { started: t.getTime(), opening: assistant.firstMessage });
    send(res, 201, { id, demo });
  }

  async function status(res, id) {
    const call = calls.get(id);
    if (!call) return fail(res, 404, 'Nie znaleziono połączenia.');
    if (demo) {
      const s = (now().getTime() - call.started) / 1000;
      const st = s < 2 ? 'queued' : s < 4 ? 'ringing' : s < 8 ? 'in-progress' : 'ended';
      return send(res, 200, { status: st, demo, transcript: st === 'ended' ? `AI: ${call.opening}\nRozmówca: (to tylko symulacja, nikt nie odebrał telefonu)` : '' });
    }
    try {
      const c = await vapi('/call/' + encodeURIComponent(id));
      send(res, 200, { status: c.status, endedReason: c.endedReason || '', transcript: (c.artifact && c.artifact.transcript) || c.transcript || '' });
    } catch (e) { fail(res, 502, 'Nie udało się pobrać stanu: ' + e.message); }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, fs.readFileSync(PAGE), 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/config')
        return send(res, 200, { demo, needsPassword: !!cfg.password, scenarios: SCENARIOS.map(({ role, ...s }) => s) });
      if (url.pathname.startsWith('/api/call')) {
        if (!authorized(req, res)) return;
        if (req.method === 'POST' && url.pathname === '/api/call') return await startCall(req, res);
        const m = url.pathname.match(/^\/api\/call\/([\w-]+)$/);
        if (req.method === 'GET' && m) return await status(res, m[1]);
      }
      fail(res, 404, 'Nie ma takiej strony.');
    } catch (e) { console.error(e); if (!res.headersSent) fail(res, 500, 'Błąd serwera.'); }
  });
}

module.exports = { createApp, normalizeNumber, buildAssistant };

if (require.main === module) {
  loadEnv(path.join(__dirname, '.env'));
  const port = process.env.PORT || 3000;
  createApp().listen(port, () => console.log(`Żartofon działa: http://localhost:${port}`));
}
