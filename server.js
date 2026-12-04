// GramSutra AI server: serves the app and forwards Pragati AI requests to Groq (or Gemini fallback).
// Your API key stays on this server and is never sent to the browser.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Lightweight .env reader so local Node deployments need no extra dependency.
// Existing environment variables always take precedence over values in .env.
(function loadLocalEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    process.env[match[1]] = value;
  }
})();

const PORT = process.env.PORT || 3000;
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
// Bumped with every shipped build. /api/health reports it, so it is obvious which version
// a host is actually running (an old deploy keeps answering with the old routes).
const BUILD = '2026-12-04-3';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };

function json(res, status, body) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); }
const safeText = (v, max=80) => String(v || '').trim().slice(0, max);
async function getWeather(url) { const r = await fetch(url, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error('Weather provider returned ' + r.status); return r.json(); }

// Simple per-IP limit: 30 chat calls per 10 minutes.
const hits = new Map();
const translateHits = new Map();
function limited(ip) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 600000);
  list.push(now); hits.set(ip, list);
  return list.length > 30;
}

function geminiErrorMessage(status, data) {
  const providerMessage = data?.error?.message || 'Google Gemini rejected the request.';
  if (status === 400) return 'Gemini could not process this request: ' + providerMessage;
  if (status === 401 || status === 403) return 'Google Gemini rejected the API key or project permissions. Create/check the key in Google AI Studio and confirm the Gemini API is enabled.';
  if (status === 404) return 'The configured Gemini model was not found. Check GEMINI_MODEL against the models available to your API key.';
  if (status === 429) return 'Gemini API quota or rate limit reached. Check Google AI Studio → Usage and Limits; wait for the quota window or review billing.';
  if (status >= 500) return 'Google Gemini is temporarily unavailable. Please retry shortly.';
  return providerMessage;
}

function groqErrorMessage(status, data) {
  const message = data?.error?.message || 'Groq rejected the request.';
  if (status === 401 || status === 403) return 'Groq rejected the API key or account permissions. Check GROQ_API_KEY in Render → Environment.';
  if (status === 404) return 'The configured Groq model was not found. Check GROQ_MODEL against the models available to your Groq account.';
  if (status === 429) return 'Groq rate limit or quota reached. Check your GroqCloud limits and try again later.';
  if (status >= 500) return 'Groq is temporarily unavailable. Please retry shortly.';
  return 'Groq could not process this request: ' + message;
}

function readBody(req, max = 300000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > max) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://localhost,capacitor://localhost,http://localhost').split(',').map(x => x.trim()).filter(Boolean);
http.createServer(async (req, res) => {
  const o = req.headers.origin;
  if (o && ORIGINS.includes(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const parsedUrl = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && parsedUrl.pathname === '/api/weather') {
    const lat = Number(parsedUrl.searchParams.get('lat')), lon = Number(parsedUrl.searchParams.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return json(res, 400, { error: 'Valid latitude and longitude are required.' });
    try {
      const q = new URL('https://api.open-meteo.com/v1/forecast');
      q.search = new URLSearchParams({ latitude: String(lat), longitude: String(lon), current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m', hourly: 'precipitation_probability,precipitation,temperature_2m', daily: 'precipitation_probability_max,temperature_2m_max,temperature_2m_min,weather_code', forecast_days: '3', timezone: 'auto' }).toString();
      const data = await getWeather(q);
      return json(res, 200, { source: 'Open-Meteo', fetchedAt: new Date().toISOString(), data });
    } catch (e) { return json(res, 502, { error: 'Live weather is temporarily unavailable.', detail: e.message }); }
  }
  if (req.method === 'GET' && parsedUrl.pathname === '/api/market') {
    if (limited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many market-data requests. Please try later.' });
    const apiKey = process.env.DATA_GOV_IN_API_KEY;
    if (!apiKey) return json(res, 503, { error: 'Mandi prices need a data.gov.in API key. Add DATA_GOV_IN_API_KEY on the server.' });
    const commodity = safeText(parsedUrl.searchParams.get('commodity'), 60), state = safeText(parsedUrl.searchParams.get('state'), 60), district = safeText(parsedUrl.searchParams.get('district'), 60);
    const q = new URL('https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070');
    q.searchParams.set('api-key', apiKey); q.searchParams.set('format', 'json'); q.searchParams.set('limit', '100'); q.searchParams.set('sort[Arrival_Date]', 'desc');
    if (commodity) q.searchParams.set('filters[commodity]', commodity);
    if (state) q.searchParams.set('filters[state]', state);
    if (district) q.searchParams.set('filters[district]', district);
    try { const r = await fetch(q, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error('data.gov.in returned ' + r.status); const data = await r.json(); return json(res, 200, { source: 'data.gov.in Agmarknet', fetchedAt: new Date().toISOString(), records: data.records || [], total: data.total || 0 }); }
    catch (e) { return json(res, 502, { error: 'Mandi price provider is temporarily unavailable.', detail: e.message }); }
  }
  if (req.method === 'POST' && parsedUrl.pathname === '/api/crop-diagnose') {
    const groqKey = process.env.GROQ_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!groqKey && !geminiKey) return json(res, 503, { error: 'Photo diagnosis is not configured. Add GROQ_API_KEY (recommended) or GEMINI_API_KEY to the server environment.' });
    if (limited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many diagnosis requests. Please try later.' });
    try {
      const body = JSON.parse(await readBody(req, 12_000_000));
      const mime = String(body.mimeType || ''); const image = String(body.imageBase64 || '');
      if (!['image/jpeg','image/png','image/webp'].includes(mime) || !image || image.length > 10_000_000) return json(res, 400, { error: 'Upload a JPEG, PNG or WEBP image under 7 MB.' });
      const crop = safeText(body.crop, 60), notes = safeText(body.notes, 1000), language = safeText(body.language, 40) || 'English';
      const system = 'You are Pragati AI, a cautious Indian crop-health assistant. Inspect the supplied crop image. The first line of your reply must be exactly one of: VERDICT: HEALTHY, VERDICT: NEEDS_ATTENTION, VERDICT: UNHEALTHY, VERDICT: UNSURE (use UNSURE if the image is unclear or not a crop plant). Then use clear headings: What I can see; Possible causes (2-4, never claim certainty); What to check next; Safe first steps; When to contact an expert. Give practical, low-risk steps. Never prescribe pesticide products, chemical names, or doses. Explain that similar symptoms can have different causes and a photo cannot confirm a diagnosis. If the image is unclear, ask for a sharper close-up and a whole-plant photo. Answer entirely in the requested language.';
      let text = '', model = '';
      if (groqKey) {
        model = process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b';
        const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + groqKey },
          body: JSON.stringify({ model, messages: [
            { role: 'system', content: system },
            { role: 'user', content: [
              { type: 'text', text: 'Crop: ' + (crop || 'not specified') + '. Farmer observations: ' + (notes || 'not provided') + '. Reply in ' + language + '. Examine the attached image cautiously.' },
              { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + image } }
            ] }
          ], temperature: 0.2, max_completion_tokens: 1000 }), signal: AbortSignal.timeout(90000)
        });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) {
          const msg = out?.error?.message || 'Groq vision request failed.';
          return json(res, r.status, { error: r.status === 401 || r.status === 403 ? 'Groq rejected the API key. Check GROQ_API_KEY in Render.' : r.status === 429 ? 'Groq rate limit or quota reached. Please try again later.' : 'Crop photo analysis failed: ' + msg });
        }
        text = out.choices?.[0]?.message?.content || '';
      } else {
        model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: 'Crop: ' + (crop || 'not specified') + '. Language: ' + language + '. Farmer notes: ' + (notes || 'not provided') + '. Please inspect cautiously.' }, { inlineData: { mimeType: mime, data: image } }] }], generationConfig: { maxOutputTokens: 1000, temperature: 0.2 } }), signal: AbortSignal.timeout(90000) });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) return json(res, r.status, { error: geminiErrorMessage(r.status, out) });
        text = (out.candidates?.[0]?.content?.parts || []).map(x => x.text || '').filter(Boolean).join('\n');
      }
      if (!text) return json(res, 502, { error: 'The AI returned an empty result. Please try a clearer crop photo.' });
      return json(res, 200, { text, model, provider: groqKey ? 'Groq Vision' : 'Google Gemini', advisory: 'AI suggestions are not a confirmed diagnosis. Verify with a local KVK or agriculture officer before treatment.' });
    } catch (e) { const timeout = e.name === 'TimeoutError' || e.name === 'AbortError'; return json(res, timeout ? 504 : 502, { error: timeout ? 'AI took too long to analyse the image. Please try again.' : 'Could not process the crop image: ' + e.message }); }
  }
  // Crop-health NDVI without any account: newest low-cloud Sentinel-2 L2A scene from the keyless
  // Earth Search catalogue, rendered as a greyscale NDVI raster by the public TiTiler service.
  // The browser colours the raster and reads mean NDVI from it.
  if (req.method === 'POST' && parsedUrl.pathname === '/api/satellite/ndvi') {
    if (limited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many satellite-analysis requests. Please try later.' });
    try {
      const body = JSON.parse(await readBody(req, 100000));
      const coords = body.geometry?.coordinates?.[0];
      if (!Array.isArray(coords) || coords.length < 4 || coords.length > 200) return json(res, 400, { error: 'Draw a field boundary with at least three points first.' });
      for (const pair of coords) if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || Math.abs(pair[0]) > 180 || Math.abs(pair[1]) > 90) return json(res, 400, { error: 'Invalid field boundary coordinates.' });
      const lons = coords.map(p => p[0]), lats = coords.map(p => p[1]);
      const bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)].map(n => Number(n.toFixed(6)));
      if (bbox[2] - bbox[0] > 0.25 || bbox[3] - bbox[1] > 0.25) return json(res, 400, { error: 'Analyse a single field boundary no larger than about 25 km across.' });
      if (bbox[2] - bbox[0] < 0.0003 || bbox[3] - bbox[1] < 0.0003) return json(res, 400, { error: 'That boundary is smaller than a few Sentinel-2 pixels. Draw a slightly wider outline (about 100 m across).' });

      const from = new Date(Date.now() - 60 * 86400000).toISOString();
      const to = new Date(Date.now() + 86400000).toISOString();
      const search = await fetch('https://earth-search.aws.element84.com/v1/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ collections: ['sentinel-2-l2a'], bbox, datetime: from + '/' + to, limit: 20, query: { 'eo:cloud_cover': { lt: 60 } }, sortby: [{ field: 'properties.datetime', direction: 'desc' }] }),
        signal: AbortSignal.timeout(20000)
      });
      if (!search.ok) throw new Error('the Sentinel-2 catalogue returned ' + search.status);
      const scenes = (await search.json()).features || [];
      if (!scenes.length) return json(res, 404, { error: 'No Sentinel-2 scene with less than 45% cloud covers this field in the last 60 days. Try again after the next overpass.' });
      // Prefer the newest scene that is still mostly clear, otherwise the newest available.
      const scene = scenes.find(x => Number(x.properties?.['eo:cloud_cover'] ?? 100) < 25) || scenes[0];
      const itemUrl = scene.links?.find(l => l.rel === 'self')?.href || ('https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/' + encodeURIComponent(scene.id));

      const ndviQuery = 'url=' + encodeURIComponent(itemUrl)
        + '&assets=red&assets=nir&asset_as_band=true'
        + '&expression=' + encodeURIComponent('(b2-b1)/(b2+b1)')
        + '&rescale=' + encodeURIComponent('-0.1,0.9') + '&max_size=512';
      const img = await fetch('https://titiler.xyz/stac/bbox/' + bbox.join(',') + '.png?' + ndviQuery, { headers: { accept: 'image/png' }, signal: AbortSignal.timeout(45000) });
      if (!img.ok) { const detail = (await img.text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220); throw new Error('the NDVI renderer returned ' + img.status + (detail ? ' (' + detail + ')' : '')); }
      const png = Buffer.from(await img.arrayBuffer());
      if (!png.length || png.length > 6_000_000) throw new Error('the NDVI renderer returned an unusable image');
      return json(res, 200, {
        ok: true,
        bbox,
        scene: { id: scene.id, acquired: scene.properties?.datetime || null, cloudCover: scene.properties?.['eo:cloud_cover'] ?? null, platform: scene.properties?.platform || 'sentinel-2' },
        source: 'Copernicus Sentinel-2 L2A · Earth Search catalogue · NDVI raster by TiTiler (no account or key required)',
        legend: { poor: 0.15, stressed: 0.30, moderate: 0.45, healthy: 0.60 },
        image: 'data:image/png;base64,' + png.toString('base64')
      });
    } catch (e) {
      const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
      return json(res, timeout ? 504 : 502, { error: timeout ? 'The satellite service took too long to answer. Please try again.' : 'Crop-health imagery is unavailable right now: ' + e.message + '.' });
    }
  }
  if (req.method === 'POST' && parsedUrl.pathname === '/api/account/delete') {
    const base = process.env.SUPABASE_URL, svc = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !svc) return json(res, 503, { error: 'Account deletion is not configured on the server.' });
    if (limited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many requests. Please try later.' });
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { error: 'Please sign in first.' });
    try {
      const who = await fetch(base + '/auth/v1/user', { headers: { apikey: svc, authorization: 'Bearer ' + token } });
      if (!who.ok) return json(res, 401, { error: 'Your session expired. Sign in again, then retry.' });
      const user = await who.json();
      const del = await fetch(base + '/auth/v1/admin/users/' + encodeURIComponent(user.id), { method: 'DELETE', headers: { apikey: svc, authorization: 'Bearer ' + svc } });
      if (!del.ok) return json(res, 502, { error: 'Could not delete the account. Please try again.' });
      return json(res, 200, { ok: true });
    } catch (e) { return json(res, 502, { error: 'Could not reach the account service.' }); }
  }
  if (req.method === 'GET' && parsedUrl.pathname === '/api/health') {
    const chatProvider = process.env.GROQ_API_KEY ? 'Groq API' : (process.env.GEMINI_API_KEY ? 'Google Gemini API' : null);
    return json(res, 200, {
      ok: true,
      service: 'GramSutra API',
      build: BUILD,
      ndvi: 'keyless Sentinel-2 L2A (Earth Search catalogue + TiTiler) — no Sentinel Hub credentials',
      chatConfigured: Boolean(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY),
      provider: chatProvider,
      model: process.env.GROQ_API_KEY ? GROQ_MODEL : (process.env.GEMINI_API_KEY ? GEMINI_MODEL : null),
      translationConfigured: Boolean(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY),
      cropDiagnosisConfigured: Boolean(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY),
      cropVisionProvider: process.env.GROQ_API_KEY ? 'Groq Vision' : (process.env.GEMINI_API_KEY ? 'Google Gemini Vision' : null),
      cropVisionModel: process.env.GROQ_API_KEY ? (process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b') : (process.env.GEMINI_API_KEY ? GEMINI_MODEL : null),
      hint: chatProvider ? chatProvider + ' is configured.' : 'Add GROQ_API_KEY (recommended) or GEMINI_API_KEY in your hosting environment.'
    });
  }
  if (req.method === 'GET' && req.url === '/api/ice-config') {
    const iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ];
    const turnUrls = (process.env.TURN_URLS || '').split(',').map(x => x.trim()).filter(Boolean);
    const sharedSecret = process.env.TURN_SHARED_SECRET;
    if (turnUrls.length && sharedSecret) {
      const ttl = Math.max(300, Math.min(86400, Number(process.env.TURN_TTL_SECONDS || 3600)));
      const username = `${Math.floor(Date.now() / 1000) + ttl}:gramsutra`;
      const credential = crypto.createHmac('sha1', sharedSecret).update(username).digest('base64');
      iceServers.push({ urls: turnUrls, username, credential });
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ iceServers, turnConfigured: iceServers.length > 2 }));
  }
  if (req.method === 'POST' && parsedUrl.pathname === '/api/translate') {
    const groqKey = process.env.GROQ_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!groqKey && !geminiKey) return json(res, 503, { error: 'App translation is not configured. Add GROQ_API_KEY (recommended) or GEMINI_API_KEY in Render → Environment.' });
    const ip = req.socket.remoteAddress || 'unknown';
    const now = Date.now(), recent = (translateHits.get(ip) || []).filter(t => now - t < 600000);
    if (recent.length >= 30) return json(res, 429, { error: 'Translation limit reached. Please wait a few minutes.' });
    recent.push(now); translateHits.set(ip, recent);
    let payload;
    try { payload = JSON.parse(await readBody(req, 40000)); }
    catch (e) { return json(res, 400, { error: 'Translation request was not valid JSON or was too large.' }); }
    const language = safeText(payload?.language, 40);
    const texts = Array.isArray(payload?.texts) ? payload.texts : [];
    if (!language || !texts.length || texts.length > 80 || texts.some(t => typeof t !== 'string' || t.length > 500)) return json(res, 400, { error: 'Send up to 80 short interface strings and a target language.' });
    if (language.toLowerCase() === 'english') return json(res, 200, { translations: texts });
    try {
      const prompt = 'You are a professional localization translator for GramSutra AI, an Indian farming application. Translate the following JSON array of short user-interface strings into ' + language + '. Return ONLY a valid JSON object with one property named translations, whose value is an array containing exactly ' + texts.length + ' translated strings in the same order. Preserve numbers, units, currency symbols, percentages, emoji, punctuation, and placeholders. Use natural, simple language familiar to Indian farmers. Do not omit, combine, explain, or add strings. Keep product names, brand names, URLs, API/source names, and technical abbreviations such as AI, GPS, NDVI, Open-Meteo, and Supabase unchanged where appropriate. Input JSON: ' + JSON.stringify(texts);
      let translated, model, provider;
      if (groqKey) {
        model = process.env.GROQ_MODEL || GROQ_MODEL; provider = 'Groq API';
        const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + groqKey }, body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.1, max_completion_tokens: 8192, response_format: { type: 'json_object' } }), signal: AbortSignal.timeout(60000) });
        const raw = await upstream.text(); let data; try { data = JSON.parse(raw); } catch { data = {}; }
        if (!upstream.ok) return json(res, upstream.status, { error: groqErrorMessage(upstream.status, data) });
        const answer = data.choices?.[0]?.message?.content || '';
        try { const parsed = JSON.parse(answer.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); translated = Array.isArray(parsed) ? parsed : parsed.translations; } catch { return json(res, 502, { error: 'Groq returned an invalid translation response. Please retry.' }); }
      } else {
        model = GEMINI_MODEL; provider = 'Google Gemini API';
        const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
        const upstream = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' } }), signal: AbortSignal.timeout(60000) });
        const raw = await upstream.text(); let data; try { data = JSON.parse(raw); } catch { data = {}; }
        if (!upstream.ok) return json(res, upstream.status, { error: geminiErrorMessage(upstream.status, data) });
        const answer = (data.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('').trim();
        try { const parsed = JSON.parse(answer.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); translated = Array.isArray(parsed) ? parsed : parsed.translations; } catch { return json(res, 502, { error: 'The translation service returned an invalid response. Please retry.' }); }
      }
      if (!Array.isArray(translated) || translated.length !== texts.length || translated.some(x => typeof x !== 'string')) return json(res, 502, { error: 'The translation service returned an incomplete translation. Please retry.' });
      return json(res, 200, { translations: translated, language, model, provider });
    } catch (e) {
      const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
      return json(res, timeout ? 504 : 502, { error: timeout ? 'Translation took too long. Please retry.' : 'The translation service is temporarily unreachable.' });
    }
  }
  if (req.method === 'POST' && parsedUrl.pathname === '/api/search') {
    if (!process.env.TAVILY_API_KEY) return json(res, 503, { error: 'Web search is not enabled yet. Add TAVILY_API_KEY in Render Environment.' });
    let payload; try { payload = JSON.parse(await readBody(req, 20000)); } catch { return json(res,400,{error:'Invalid search request.'}); }
    const query = safeText(payload.query, 300); if (!query) return json(res,400,{error:'Enter a search query.'});
    try { const upstream = await fetch('https://api.tavily.com/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({api_key:process.env.TAVILY_API_KEY,query,search_depth:'basic',max_results:5}) ,signal:AbortSignal.timeout(20000)});
      const data=await upstream.json(); if(!upstream.ok)return json(res,upstream.status,{error:data?.error||'Search provider error.'});
      return json(res,200,{results:(data.results||[]).map(x=>({title:x.title,url:x.url,content:String(x.content||'').slice(0,1200)}))});
    }catch(e){return json(res,502,{error:'Web search provider could not be reached.'});}
  }
  if (req.method === 'POST' && parsedUrl.pathname === '/api/chat') {
    const groqKey = process.env.GROQ_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!groqKey && !geminiKey) return json(res, 503, { error: 'Pragati AI is not configured: add GROQ_API_KEY (recommended) or GEMINI_API_KEY in Render → Environment, then redeploy.' });
    if (limited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many requests from this connection. Please wait a few minutes and try again.' });
    let payload;
    try { payload = JSON.parse(await readBody(req, 1_500_000)); }
    catch (e) { return json(res, 400, { error: e.message === 'too large' ? 'Your chat message is too large. Please shorten it.' : 'The chat request was not valid JSON.' }); }
    if (!payload || !Array.isArray(payload.messages) || payload.messages.length === 0) return json(res, 400, { error: 'The chat request is missing its conversation messages. Please send your question again.' });
    try {
      if (groqKey) {
        const model = process.env.GROQ_MODEL || GROQ_MODEL;
        const messages = [];
        if (payload.system) messages.push({ role: 'system', content: String(payload.system) });
        const toolNames = new Map();
        for (const message of payload.messages) {
          const source = message.content;
          if (message.role === 'assistant' && Array.isArray(source)) {
            const textParts = source.filter(b => b?.type === 'text' && b.text).map(b => String(b.text));
            const toolCalls = source.filter(b => b?.type === 'tool_use' && b.name).map(b => {
              const id = String(b.id || crypto.randomUUID()); toolNames.set(id, String(b.name));
              return { id, type: 'function', function: { name: String(b.name), arguments: JSON.stringify(b.input || {}) } };
            });
            if (textParts.length || toolCalls.length) messages.push({ role: 'assistant', ...(textParts.length ? { content: textParts.join('\n') } : { content: null }), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
          } else if (Array.isArray(source)) {
            for (const block of source) {
              if (block?.type === 'tool_result') {
                const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? null);
                messages.push({ role: 'tool', tool_call_id: String(block.tool_use_id || ''), content });
              } else if (block?.type === 'text' && block.text) messages.push({ role: 'user', content: String(block.text) });
            }
          } else if (typeof source === 'string' && source.trim()) messages.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: source });
        }
        const tools = Array.isArray(payload.tools) ? payload.tools.filter(t => t && t.name).map(t => ({ type: 'function', function: { name: String(t.name), description: String(t.description || ''), parameters: t.input_schema || { type: 'object', properties: {} } } })) : [];
        const requestBody = { model, messages, temperature: 0.4, max_completion_tokens: 4096, ...(tools.length ? { tools, tool_choice: 'auto' } : {}) };
        const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + groqKey }, body: JSON.stringify(requestBody), signal: AbortSignal.timeout(90000) });
        const raw = await upstream.text(); let data; try { data = JSON.parse(raw); } catch { data = { error: { message: raw.slice(0, 500) || 'Groq returned an unreadable response.' } }; }
        if (!upstream.ok) { const message = groqErrorMessage(upstream.status, data); console.error('Groq chat API error', upstream.status, data?.error?.message || raw.slice(0, 300)); return json(res, upstream.status, { error: message, providerStatus: upstream.status, model }); }
        const choice = data.choices?.[0]; const answer = choice?.message || {}; const content = [];
        if (typeof answer.content === 'string' && answer.content.trim()) content.push({ type: 'text', text: answer.content });
        for (const call of answer.tool_calls || []) {
          let input = {}; try { input = JSON.parse(call.function?.arguments || '{}'); } catch { input = {}; }
          if (call.function?.name) content.push({ type: 'tool_use', id: String(call.id || crypto.randomUUID()), name: call.function.name, input });
        }
        if (!content.length) return json(res, 502, { error: 'Groq returned no text or tool action. Please try again.' });
        return json(res, 200, { content, model, provider: 'Groq API' });
      }

      // Gemini fallback remains available when GROQ_API_KEY is not configured.
      const model = GEMINI_MODEL;
      const contents = []; const toolNames = new Map();
      for (const message of payload.messages) {
        if (message.role === 'assistant' && Array.isArray(message.content)) for (const block of message.content) if (block?.type === 'tool_use' && block.id && block.name) toolNames.set(String(block.id), String(block.name));
        const role = message.role === 'assistant' ? 'model' : 'user'; const source = message.content; const parts = [];
        if (typeof source === 'string') { if (source.trim()) parts.push({ text: source }); }
        else if (Array.isArray(source)) for (const block of source) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'text' && block.text) parts.push({ text: String(block.text) });
          else if (block.type === 'tool_use' && block.name) parts.push({ functionCall: { id: String(block.id || crypto.randomUUID()), name: String(block.name), args: block.input || {} } });
          else if (block.type === 'tool_result') { let result = block.content; if (typeof result === 'string') { try { result = JSON.parse(result); } catch { result = { text: result }; } } parts.push({ functionResponse: { id: String(block.tool_use_id || ''), name: String(block.name || toolNames.get(String(block.tool_use_id || '')) || 'tool_result'), response: { result: result ?? null } } }); }
        }
        if (parts.length) contents.push({ role, parts });
      }
      const tools = Array.isArray(payload.tools) ? payload.tools.filter(t => t && t.name).map(t => ({ name: String(t.name), description: String(t.description || ''), parameters: t.input_schema || { type: 'object', properties: {} } })) : [];
      const requestBody = { systemInstruction: { parts: [{ text: String(payload.system || '') }] }, contents, generationConfig: { maxOutputTokens: 4096, temperature: 0.4 }, ...(tools.length ? { tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {}) };
      const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
      const upstream = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey }, body: JSON.stringify(requestBody), signal: AbortSignal.timeout(90000) });
      const raw = await upstream.text(); let data; try { data = JSON.parse(raw); } catch { data = { error: { message: raw.slice(0, 500) || 'Gemini returned an unreadable response.' } }; }
      if (!upstream.ok) { const message = geminiErrorMessage(upstream.status, data); console.error('Gemini API error', upstream.status, data?.error?.message || raw.slice(0, 300)); return json(res, upstream.status, { error: message, providerStatus: upstream.status, model }); }
      const parts = data.candidates?.[0]?.content?.parts || []; const content = [];
      for (const part of parts) { if (typeof part.text === 'string' && part.text) content.push({ type: 'text', text: part.text }); if (part.functionCall?.name) content.push({ type: 'tool_use', id: String(part.functionCall.id || crypto.randomUUID()), name: part.functionCall.name, input: part.functionCall.args || {} }); }
      if (!content.length && data.promptFeedback?.blockReason) return json(res, 400, { error: 'Gemini blocked this request (' + data.promptFeedback.blockReason + '). Please rephrase your question.' });
      if (!content.length) return json(res, 502, { error: 'Gemini returned no text or tool action. Please try again.' });
      return json(res, 200, { content, model, provider: 'Google Gemini API' });
    } catch (e) {
      const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
      console.error('AI chat request failed:', e.message);
      return json(res, timeout ? 504 : 502, { error: timeout ? 'Pragati AI took too long to respond. Please try again.' : 'The GramSutra server could not reach the configured AI provider. Check the server logs and try again.', detail: process.env.NODE_ENV === 'development' ? e.message : undefined });
    }
  }

  const cleanPath = decodeURIComponent(req.url.split('?')[0]);
  const file = cleanPath === '/' ? '/index.html' : cleanPath;
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  const ext = path.extname(full);
  const shellFile = /^(?:\.html|\.js|\.webmanifest|\.json)$/i.test(ext);
  res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': shellFile ? 'no-cache' : 'public, max-age=86400' });
  fs.createReadStream(full).pipe(res);
}).listen(PORT, '0.0.0.0', () => console.log('GramSutra AI listening on port ' + PORT));
