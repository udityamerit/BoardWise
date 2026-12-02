/* AI examiner client. Sends written answers to the BoardWise AI service (worker/worker.js), which holds the API key
   and switches between models on its own. Students never enter a key. If the service is not set up, is down, or the
   student is offline, every function here resolves to null and the site keeps using its rule-based checker (js/check.js).
     AIG.enabled()                 -> true when an endpoint is configured
     AIG.grade(items)              -> Promise<{ [qid]: { m, fb, steps, tip, missing, models } } | null>   items: [{ q, answer, key }]   (key = paperId::questionId, used to find the marking scheme)
     AIG.report({id,max,ai,human,models}) -> fire-and-forget: tells the service a student changed an AI mark (numbers only)
     AIG.photoReady()              -> Promise<boolean>: true when the service can read photos of handwriting (GET /health lists "transcribe")
     AIG.transcribe(file)          -> Promise<{ text, legible, notes, truncated, device, seen, printed } | { error: 'off'|'image'|'busy'|'limit'|'signin'|'old'|'net' }>
                                      shrinks the photo in the browser (about 1400 px JPEG), sends it, and gets the handwriting back as TEXT for the
                                      student to check. The text is then marked like any typed answer; the photo is not kept anywhere.
     AIG.tutor(ctx, onText?)       -> Promise<{ reply } | { error: 'off'|'busy'|'limit'|'signin'|'old'|'net' }>
                                      ctx: { q, answer, awarded, history:[{role,content}], message }; onText(textSoFar) is called as the reply streams in  */
(function () {
'use strict';
const CFG = Object.assign({}, window.AI_CFG);
/* developer override for local testing only (never honoured on the live site) */
try { const o = localStorage.getItem('ssc.ai.endpoint'); if (o && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) CFG.endpoint = o; } catch (e) {}
const BATCH = 5, TIMEOUT = 100000;
/* Primary service first, then any backups (window.AI_CFG.backups). If one is down, slow, or too old, the next one is tried,
   so a student never notices. A service that just failed is tried last for the next minute. */
const okUrl = u => typeof u === 'string' && (/^https:\/\//.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)/.test(u));
const ENDPOINTS = [].concat(CFG.endpoint || [], CFG.backups || []).filter(okUrl).map(u => u.replace(/\/+$/, '')).filter((u, i, a) => a.indexOf(u) === i);
const failedAt = {};
async function callService(path, init, timeout) {
  const now = Date.now(), fresh = u => !(failedAt[u] > now);
  const order = ENDPOINTS.filter(fresh).concat(ENDPOINTS.filter(u => !fresh(u)));
  let last = { status: 0, body: null };
  for (const u of order) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(u + path, Object.assign({}, init, { signal: ctl.signal }));
      const body = r.ok ? await r.json().catch(() => null) : null;
      last = { status: r.status, body };
      if (r.ok && body) return last;
      if (r.status >= 500) failedAt[u] = Date.now() + 60000;   // down / not configured: try the next service
      else if (r.status !== 404) return last;                  // 401, 429...: another service would say the same
    } catch (e) { failedAt[u] = Date.now() + 60000; last = { status: 0, body: null }; }   // offline, timed out, blocked
    finally { clearTimeout(timer); }
  }
  return last;
}

/* Streaming call with a hedged backup. The primary service is tried first; if it has not started answering within HEDGE ms,
   the next service is started in parallel and whichever starts answering first is used (the other is cancelled). So one slow or
   down service costs the student a few seconds, not a minute. Resolves to { status, res, ctl }: res is the live Response when ok. */
const HEDGE = 6000;
function raceStream(path, init, totalMs) {
  const now = Date.now(), fresh = u => !(failedAt[u] > now);
  const order = ENDPOINTS.filter(fresh).concat(ENDPOINTS.filter(u => !fresh(u)));
  return new Promise(resolve => {
    let next = 0, pending = 0, done = false, hedge = null, last = { status: 0, res: null };
    const ctls = [];
    const finish = v => { if (done) return; done = true; clearTimeout(hedge); ctls.forEach(c => { if (c !== v.ctl) c.abort(); }); resolve(v); };
    const arm = () => { clearTimeout(hedge); if (!done && next < order.length) hedge = setTimeout(launch, HEDGE); };
    const settle = () => { pending--; if (done) return; if (next < order.length) launch(); else if (pending === 0) finish(last); };
    function launch() {
      if (done || next >= order.length) return;
      const u = order[next++], ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), totalMs);
      ctls.push(ctl); pending++; arm();
      fetch(u + path, Object.assign({}, init, { signal: ctl.signal })).then(r => {
        clearTimeout(timer);
        if (r.ok && r.body) return finish({ status: 200, res: r, ctl });
        last = { status: r.status, res: null };
        if (r.status >= 500) failedAt[u] = Date.now() + 60000;
        else if (r.status !== 404) return finish({ status: r.status, res: null, ctl });
        settle();
      }).catch(() => { clearTimeout(timer); if (done) return; failedAt[u] = Date.now() + 60000; last = { status: 0, res: null }; settle(); });
    }
    if (!order.length) finish(last); else launch();
  });
}

const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
/* HTML (question / model answer) -> plain text; bold final answers become **...** so the examiner can see them */
function text(html) {
  return decode(String(html || '')
    .replace(/<sub>(.*?)<\/sub>/gi, '_$1').replace(/<sup>(.*?)<\/sup>/gi, '^$1')
    .replace(/<b>([\s\S]*?)<\/b>/gi, '**$1**')
    .replace(/<\/(p|div|li|tr|h\d)>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
const enabled = () => ENDPOINTS.length > 0;

async function post(items) {
  const headers = { 'Content-Type': 'application/json' };
  try { const t = window.AUTH && await window.AUTH.idToken(); if (t) headers.Authorization = 'Bearer ' + t; } catch (e) {}
  const r = await callService('/grade', { method: 'POST', headers, body: JSON.stringify({ items }) }, TIMEOUT);
  return r.body || null;
}

async function grade(list) {
  if (!enabled() || !list.length) return null;
  const out = {};
  const R = window.RUBRICS || {};     // marking schemes from js/data/rubrics.js, keyed paperId::questionId; a question without one is marked from its model answer
  const payload = list.map(({ q, answer, key }) => { const o = { id: q.id, marks: q.marks, question: text(q.q), model: text(q.solution), answer: String(answer).slice(0, 2500) }; const r = R[key || q.id]; if (r) o.rubric = r; return o; });
  for (let i = 0; i < payload.length; i += BATCH) {
    const res = await post(payload.slice(i, i + BATCH));
    if (!res || !Array.isArray(res.results)) continue;                 // that batch stays on the rule-based checker
    res.results.forEach(r => {
      const q = list.find(x => x.q.id === r.id); if (!q || !isFinite(r.marks)) return;
      out[r.id] = { m: Math.max(0, Math.min(q.q.marks, Math.round(r.marks * 2) / 2)), fb: String(r.feedback || '').slice(0, 500), steps: (Array.isArray(r.steps) ? r.steps : []).slice(0, 6).map(x => String(x).slice(0, 260)), tip: String(r.tip || '').slice(0, 220), missing: (r.missing || []).slice(0, 6), models: res.models || [] };
    });
  }
  return Object.keys(out).length ? out : null;
}

/* ---------- photo of a handwritten answer -> text ---------- */
let photoP = null;
function photoReady() {
  if (!enabled()) return Promise.resolve(false);
  if (!photoP) photoP = callService('/health', {}, 8000).then(r => { if (r.body) return (r.body.features || []).indexOf('transcribe') >= 0; photoP = null; return false; }).catch(() => { photoP = null; return false; });
  return photoP;
}
/* Redraws the photo smaller on a canvas: phone photos are 3-8 MB, the service needs about 100-300 KB to read handwriting.
   Drawing onto a canvas also drops the photo's location and camera data. Returns a JPEG data URL, or null if the file is not a usable image. */
async function shrink(file) {
  if (!file || !/^image\//.test(file.type || '') || file.size > 25e6) return null;
  let bmp; try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { try { bmp = await createImageBitmap(file); } catch (e2) { return null; } }
  try {
    for (const [side, q] of [[1600, 0.78], [1400, 0.68], [1100, 0.6], [900, 0.5]]) {
      const k = Math.min(1, side / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', q);
      if (url.length <= 600000) return url;
    }
    return null;
  } finally { try { bmp.close(); } catch (e) {} }
}
async function transcribe(file) {
  if (!enabled()) return { error: 'off' };
  const image = await shrink(file); if (!image) return { error: 'image' };
  const headers = { 'Content-Type': 'application/json' };
  try { const t = window.AUTH && await window.AUTH.idToken(); if (t) headers.Authorization = 'Bearer ' + t; } catch (e) {}
  const r = await callService('/transcribe', { method: 'POST', headers, body: JSON.stringify({ image }) }, 90000);
  if (r.body && typeof r.body.text === 'string') return { text: r.body.text.slice(0, 2500), legible: r.body.legible !== false, notes: String(r.body.notes || '').slice(0, 160), truncated: !!r.body.truncated,
    device: r.body.device === 'confirmed' || r.body.device === 'suspected' ? r.body.device : '', seen: String(r.body.seen || '').slice(0, 120), printed: r.body.printed === true };
  if (r.status === 404) return { error: 'old' };
  if (r.status === 429) return { error: 'limit' };
  if (r.status === 401) return { error: 'signin' };
  if (r.status === 400 || r.status === 413) return { error: 'image' };
  return { error: r.status === 0 ? 'net' : 'busy' };
}

/* When a student changes an AI mark, tell the service (ids and numbers only, never the answer or who the student is).
   That is how the team learns where the AI marker and students disagree. Fire-and-forget: it never blocks or throws. */
const reported = {}, timers = {};
function report(o) {
  try {
    if (!enabled() || !o || !o.id || !isFinite(o.ai) || !isFinite(o.human) || o.human === o.ai) return;
    const key = o.id, sig = o.ai + '>' + o.human;
    clearTimeout(timers[key]);
    timers[key] = setTimeout(async () => {                      // a student flicking through options sends only the last one
      if (reported[key] === sig) return; reported[key] = sig;
      const headers = { 'Content-Type': 'application/json' };
      try { const t = window.AUTH && await window.AUTH.idToken(); if (t) headers.Authorization = 'Bearer ' + t; } catch (e) {}
      const item = { id: String(o.id), max: o.max, ai: o.ai, human: o.human, models: (o.models || []).slice(0, 3).map(String) };
      callService('/feedback', { method: 'POST', headers, body: JSON.stringify({ items: [item] }), keepalive: true }, 8000).catch(() => {});
    }, 3000);
  } catch (e) {}
}

/* Reads the service's event stream ({t:"text"} ... {done:true}) and reports the growing reply through onText. */
async function readTutorStream(s, onText) {
  const reader = s.res.body.getReader(), dec = new TextDecoder();
  let buf = '', acc = '', ended = false, stall = null;
  const bump = () => { clearTimeout(stall); stall = setTimeout(() => s.ctl.abort(), 25000); };   // silent for 25 s mid-answer: stop waiting
  try {
    bump();
    while (!ended) {
      const { done, value } = await reader.read();
      if (done) break;
      bump(); buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 2);
        if (!line.startsWith('data:')) continue;
        let j; try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
        if (j.t) { acc += j.t; try { onText(acc); } catch (e) {} }
        if (j.done || j.error) { ended = true; break; }
      }
    }
  } catch (e) { /* cut off or stalled: use whatever has arrived */ }
  finally { clearTimeout(stall); try { s.ctl.abort(); } catch (e) {} }
  return acc;
}

/* One tutor turn about one question. Never throws: on trouble it resolves to { error } so the page can show a friendly line. */
async function tutor(c, onText) {
  if (!enabled()) return { error: 'off' };
  const q = c.q, headers = { 'Content-Type': 'application/json' };
  try { const t = window.AUTH && await window.AUTH.idToken(); if (t) headers.Authorization = 'Bearer ' + t; } catch (e) {}
  const opts = q.options ? q.options.map((o, i) => String.fromCharCode(65 + i) + ') ' + text(o)).join('   ') : '';
  const body = { message: String(c.message).slice(0, 700), history: (c.history || []).slice(-8), chapter: q.chapter, marks: q.marks, question: text(q.q), options: opts,
                 model: text(q.solution), answer: String(c.answer == null ? '' : c.answer).slice(0, 2500), awarded: c.awarded };
  if (typeof onText === 'function' && typeof ReadableStream !== 'undefined') {       // streaming: words appear as they are written
    body.stream = true;
    const s = await raceStream('/tutor', { method: 'POST', headers, body: JSON.stringify(body) }, 45000);
    if (s.res) {
      if (!/event-stream/.test(s.res.headers.get('content-type') || '')) {          // an older service answered with plain JSON: still fine
        const j = await s.res.json().catch(() => null);
        return j && j.reply ? { reply: String(j.reply) } : { error: 'busy' };
      }
      const text = (await readTutorStream(s, onText)).trim();
      if (text) return { reply: text };
      return { error: 'busy' };
    }
    if (s.status === 429) return { error: 'limit' };
    if (s.status === 401) return { error: 'signin' };
    if (s.status === 404) return { error: 'old' };
    return { error: s.status === 0 ? 'net' : 'busy' };
  }
  const r = await callService('/tutor', { method: 'POST', headers, body: JSON.stringify(body) }, 60000);
  if (r.body && r.body.reply) return { reply: String(r.body.reply) };
  if (r.status === 404) return { error: 'old' };            // every deployed service predates the tutor
  if (r.status === 429) return { error: 'limit' };
  if (r.status === 401) return { error: 'signin' };
  return { error: r.status === 0 ? 'net' : 'busy' };
}

/* Built-in tutor: used whenever the AI service is old, down, busy or offline, so the tutor never dead-ends.
   It works only from the question, its model answer and the student's answer (no AI involved). */
function offlineTutor(c) {
  const q = c.q, msg = String(c.message || '').toLowerCase(), sol = text(q.solution).trim();
  const steps = sol.split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9(])/).map(s => s.trim()).filter(s => s.length > 2).slice(0, 8);
  const stepList = steps.length > 1 ? steps.map((s, i) => (i + 1) + '. ' + s).join('\n') : sol;
  const right = q.options && q.answer != null ? String.fromCharCode(65 + q.answer) + '. ' + text(q.options[q.answer]) : '';
  const mine = String(c.answer || '').trim(), has = mine !== '';
  const head = right ? '**Correct answer: ' + right + '**\n\n' : '';
  if (/similar|another|practice question|एक और|और प्रश्न/.test(msg)) {
    const pool = []; try { (window.PAPERS || []).forEach(p => (p.sections || []).forEach(s => (s.questions || []).forEach(x => { if (x.id !== q.id && x.chapter === q.chapter && x.type === q.type && !s.passage) pool.push(x); }))); } catch (e) {}
    if (pool.length) { const x = pool[Math.floor(Math.random() * pool.length)]; return '**Try this one from the same chapter (' + x.marks + ' mark' + (x.marks > 1 ? 's' : '') + '):**\n\n' + text(x.q) + (x.options ? '\n' + x.options.map((o, i) => String.fromCharCode(65 + i) + ') ' + text(o)).join('\n') : '') + '\n\nUse **Practice weak chapters** on the result page for a full set with answers.'; }
  }
  if (/wrong|mistake|galat|गलत|why/.test(msg) && has) {
    if (right) return head + 'You chose **' + mine + '**. ' + (mine.charAt(0) === String.fromCharCode(65 + q.answer) ? 'That is the right option.' : 'That is not the one the model answer gives.') + '\n\n**Why:**\n' + stepList;
    return 'Your answer:\n' + mine.slice(0, 600) + '\n\nCompare it line by line with the model answer. Anything missing from yours is where marks were lost:\n\n' + stepList;
  }
  if (/[ऀ-ॿ]|hindi|hindee/.test(msg)) return 'The Hindi explanation needs the AI tutor, which is not reachable right now. Here is the model answer meanwhile:\n\n' + head + stepList;
  return head + '**Step by step:**\n' + stepList + (steps.length > 1 ? '\n\nTip: learn the key terms in bold in the model answer; examiners give marks for each point.' : '');
}

window.AIG = { enabled, grade, report, photoReady, transcribe, tutor, offlineTutor, _text: text, _endpoints: () => ENDPOINTS.slice() };
})();
