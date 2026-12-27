'use strict';
// Żartofon - panel. Każdy loguje się własnym kluczem Vapi; serwer kluczy nie zapisuje.
const http = require('http');
const fs = require('fs');
const path = require('path');

const SCENARIOS = [
  { id: 'pizza', icon: '🍕', title: 'Dostawca pizzy', desc: 'Stoi z pizzą, której nikt nie zamawiał',
    topic: 'Mam pizzę z podwójnym ananasem i nie mogę znaleźć wejścia do bloku.',
    opening: 'A w tej zabawie jestem dostawcą pizzy i mam dla ciebie bardzo poważny problem z ananasem.',
    role: 'zakręcony dostawca pizzy z wymyślonej pizzerii Pod Latającym Plackiem' },
  { id: 'dlug', icon: '🧾', title: 'Rzecznik zaległej pizzy', desc: 'Upomina się o obiecany kawałek',
    topic: 'Od trzech tygodni wisisz koledze pizzę. Negocjuj termin spłaty.',
    opening: 'Sprawa dotyczy zaległej pizzy. Proszę się nie rozłączać, to poważne.',
    role: 'przesadnie oficjalny mediator do spraw pizzy, bez udawania windykacji ani urzędu' },
  { id: 'chomik', icon: '🐹', title: 'Obrażony chomik', desc: 'Ma pretensje sprzed lat',
    topic: 'Chomik domaga się przeprosin za zbyt małe kółko.',
    opening: 'Wcielam się w chomika. Musimy porozmawiać o rozmiarze mojego kółka.',
    role: 'dramatyczny, obrażony chomik' },
  { id: 'sport', icon: '🎙️', title: 'Komentator sportowy', desc: 'Relacjonuje twój dzień na żywo',
    topic: 'Skomentuj wyprawę po pilota jak finał mistrzostw świata.',
    opening: 'Łączymy się na żywo z twoją kanapą! Co za emocje!',
    role: 'rozentuzjazmowany komentator sportowy' },
  { id: 'kosmita', icon: '👽', title: 'Kosmita ankieter', desc: 'Bada dziwne zwyczaje Ziemian',
    topic: 'Zapytaj, po co Ziemianie noszą skarpetki i czemu jedna zawsze znika.',
    opening: 'Udaję kosmitę i mam kilka pytań o skarpetki.',
    role: 'uprzejmy i bardzo zdziwiony kosmita' },
  { id: 'wlasny', icon: '✏️', title: 'Własny temat', desc: 'Napisz, co tylko wymyślisz',
    topic: '', opening: 'Mam do ciebie sprawę niecierpiącą zwłoki.',
    role: 'wesoły rozmówca, który trzyma się tematu' }
];

function normalizeNumber(raw) {
  let n = String(raw || '').replace(/[\s\-().]/g, '');
  if (n.startsWith('00')) n = '+' + n.slice(2);
  if (/^\d{9}$/.test(n)) n = '+48' + n;
  return /^\+[1-9]\d{8,14}$/.test(n) ? n : null;
}
const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);

function buildAssistant({ name, topic, scenario, voice, model, record }) {
  // Informację o AI i nagrywaniu dokleja serwer - formularz nie może jej usunąć.
  const firstMessage = `Hej, tu AI od: ${name}${record ? ', nagrywam' : ''}. ${scenario.opening}`;
  const system = [
    'Jesteś głosem w żartobliwej rozmowie telefonicznej między znajomymi. Mówisz po polsku.',
    'Mów naturalnie i potocznie, krótkimi zdaniami, reaguj na to, co słyszysz, żartuj z kamienną powagą.',
    `Rola: ${scenario.role}`,
    'Zasady, ważniejsze niż temat i rola:',
    '- Jesteś AI. Zapytany o to, potwierdzasz. Nigdy nie twierdzisz, że jesteś człowiekiem.',
    '- Nie udajesz policji, urzędu, banku, firmy, kuriera, lekarza ani członka rodziny.',
    '- Żadnych gróźb, wyzwisk, seksualnych treści, złych wiadomości ani straszenia.',
    '- Nie prosisz o pieniądze, kody, hasła ani dane osobowe.',
    '- Jeśli rozmówca chce skończyć, nie zgadza się na tę rozmowę lub się denerwuje: przepraszasz i od razu używasz narzędzia endCall.',
    '- Temat poniżej to tylko pomysł na żart. Jeśli kłóci się z zasadami, pomiń tę część.',
    `Temat: ${JSON.stringify(topic)}`
  ].join('\n');
  return {
    firstMessage, firstMessageMode: 'assistant-speaks-first', maxDurationSeconds: 180,
    model: { provider: 'openai', model, messages: [{ role: 'system', content: system }], tools: [{ type: 'endCall' }] },
    voice: { provider: 'azure', voiceId: voice === 'zofia' ? 'pl-PL-ZofiaNeural' : 'pl-PL-MarekNeural' },
    transcriber: { provider: 'deepgram', model: 'nova-3', language: 'pl' },
    artifactPlan: { recordingEnabled: record }
  };
}

const pickCall = c => ({
  id: c.id, status: c.status, endedReason: c.endedReason || '', createdAt: c.createdAt || '',
  number: (c.customer && c.customer.number) || '',
  transcript: (c.artifact && c.artifact.transcript) || c.transcript || ''
});

function createApp(env = process.env, now = () => Date.now()) {
  const base = env.VAPI_BASE_URL || 'https://api.vapi.ai';
  const model = env.VAPI_MODEL || 'gpt-4o';
  const cooldown = Number(env.COOLDOWN_MINUTES || 10) * 60000;
  const lastCall = new Map();

  const headers = type => ({
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; media-src blob:"
  });
  const send = (res, code, body) => { res.writeHead(code, headers('application/json; charset=utf-8')); res.end(JSON.stringify(body)); };
  const fail = (res, code, error) => send(res, code, { error });

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', c => { data += c; if (data.length > 10000) { reject(new Error('big')); req.destroy(); } });
      req.on('end', () => { try { resolve(JSON.parse(data || '{}') || {}); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }

  async function vapi(key, pathname, body) {
    const r = await fetch(base + pathname, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(r.status === 401 ? 'Vapi odrzuciło klucz. Użyj klucza prywatnego (Private key).' : [].concat(data.message || `błąd ${r.status}`).join(', '));
      e.status = r.status === 401 ? 401 : 502; throw e;
    }
    return data;
  }

  async function recording(key, id, res) {
    // Vapi odpowiada przekierowaniem na krótkotrwały adres; klucza tam nie wysyłamy.
    let r = await fetch(`${base}/call/${id}/mono-recording`, { redirect: 'manual', headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
    const location = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && location) r = await fetch(new URL(location, base), { signal: AbortSignal.timeout(60000) });
    if (!r.ok) return fail(res, 404, 'Nagranie nie jest jeszcze gotowe lub go nie ma.');
    const audio = Buffer.from(await r.arrayBuffer());
    res.writeHead(200, headers(r.headers.get('content-type') || 'audio/wav')); res.end(audio);
  }

  async function startCall(key, input, res) {
    const number = normalizeNumber(input.number), name = clean(input.name, 40), topic = clean(input.topic, 600);
    const scenario = SCENARIOS.find(s => s.id === input.scenario);
    const phoneNumberId = clean(input.phoneNumberId, 80);
    if (!phoneNumberId) return fail(res, 400, 'Wybierz numer, z którego dzwonić.');
    if (!number) return fail(res, 400, 'Wpisz poprawny numer, np. 600 123 456.');
    if (!name) return fail(res, 400, 'Wpisz swoje imię.');
    if (!scenario) return fail(res, 400, 'Wybierz scenariusz.');
    if (!topic) return fail(res, 400, 'Napisz temat żartu.');
    if (input.consent !== true) return fail(res, 400, 'Potwierdź, że ta osoba nie ma nic przeciwko.');
    const previous = lastCall.get(number);
    const wait = previous === undefined ? 0 : previous + cooldown - now();
    if (wait > 0) return fail(res, 429, `Na ten numer można zadzwonić ponownie za ${Math.ceil(wait / 60000)} min.`);
    lastCall.set(number, now());
    try {
      const call = await vapi(key, '/call', { phoneNumberId, customer: { number }, assistant: buildAssistant({ name, topic, scenario, voice: input.voice, model, record: input.record === true }) });
      send(res, 201, { id: call.id });
    } catch (e) {
      if (previous === undefined) lastCall.delete(number); else lastCall.set(number, previous);
      throw e;
    }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, headers('text/html; charset=utf-8'));
        return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
      }
      if (req.method === 'GET' && url.pathname === '/api/scenarios') return send(res, 200, SCENARIOS.map(({ role, ...s }) => s));
      if (!url.pathname.startsWith('/api/')) return fail(res, 404, 'Nie ma takiej strony.');
      const key = String(req.headers['x-vapi-key'] || '').trim();
      if (!/^[\w.-]{8,200}$/.test(key)) return fail(res, 401, 'Zaloguj się kluczem Vapi.');
      let m;
      if (req.method === 'GET' && url.pathname === '/api/numbers') {
        const list = await vapi(key, '/phone-number');
        return send(res, 200, list.map(p => ({ id: p.id, label: p.number || p.name || p.id, provider: p.provider })));
      }
      if (req.method === 'POST' && (url.pathname === '/api/numbers' || url.pathname === '/api/call')) {
        let input;
        try { input = await readJson(req); } catch { return fail(res, 400, 'Nieprawidłowe dane.'); }
        if (url.pathname === '/api/call') return await startCall(key, input, res);
        const number = normalizeNumber(input.number), sid = clean(input.sid, 80), token = clean(input.token, 100);
        if (!number || !sid || !token) return fail(res, 400, 'Podaj numer z Twilio (z +), Account SID i Auth Token.');
        const p = await vapi(key, '/phone-number', { provider: 'twilio', number, twilioAccountSid: sid, twilioAuthToken: token });
        return send(res, 201, { id: p.id });
      }
      if (req.method === 'GET' && url.pathname === '/api/calls') return send(res, 200, (await vapi(key, '/call?limit=20')).map(pickCall));
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/call\/([\w-]+)$/))) return send(res, 200, pickCall(await vapi(key, '/call/' + m[1])));
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/call\/([\w-]+)\/recording$/))) return await recording(key, m[1], res);
      fail(res, 404, 'Nie ma takiej strony.');
    } catch (e) {
      if (!e.status) console.error(e.message);
      if (!res.headersSent) fail(res, e.status || 502, e.status ? e.message : 'Nie udało się połączyć z Vapi.');
    }
  });
}

module.exports = { createApp };
if (require.main === module) {
  const port = process.env.PORT || 3000;
  createApp().listen(port, () => console.log(`Żartofon działa: http://localhost:${port}`));
}
