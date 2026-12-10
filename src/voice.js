import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/**
 * Voci dei personaggi (messaggi vocali, pulsante «Ascolta») con Qwen3-TTS, per ChatBz e Dreamz.
 *
 * Qwen3-TTS è troppo lento per una telefonata (prova sul PC 2026-12-10: ~2,8 s per ogni secondo di audio),
 * quindi l'audio si crea quando lo chiedi e poi resta salvato. Ogni personaggio ha una voce sua:
 *  1. la prima volta il modello VoiceDesign la inventa dalla descrizione della scheda (campo «Voce», in inglese)
 *     leggendo una frase fissa: è il «riferimento», salvato in data/voci/;
 *  2. da lì in poi il modello Base ripete quella voce su ogni messaggio, così resta sempre la stessa
 *     (VoiceDesign da solo darebbe una voce un po' diversa a ogni messaggio).
 * Se nella scheda c'è un audio caricato da te, si usa quello al posto del riferimento inventato.
 *
 * Il modello gira in Python (tools/voce/server.py) nel venv di C:\AI\tts-prova: lo avvia questo file
 * la prima volta che serve. Sulla GPU passa dall'arbitro come 'tts'.
 *
 * Voce e Gemma 12B insieme (prova sul PC 2026-12-10: voce ~4,8 GB, Gemma 12B 7,4 GB + contesto, su ~15,6 GB
 * utilizzabili; misurato insieme: picco 15,15 GB, niente in RAM condivisa, voce 2,1 s per secondo, Gemma resta al
 * 100% in GPU e riparte senza ricaricarsi. Con Gemma a 32k di contesto il margine sparisce): per la voce si libera ComfyUI, ma Ollama solo se il modello caricato è grande (Gemma 26B, Qwen 27B).
 * Dopo la lettura la voce resta caricata (si scarica da sola dopo qualche minuto fermo, vedi server.py), così
 * un altro «Ascolta» parte subito; prima di ComfyUI o di un modello grande di Ollama la si scarica (makeRoomFor).
 * All'agent del PC la voce chiede il turno come 'tts': l'agent fa scaricare la voce di Japonika (prova sul PC
 * 2026-12-10: 3,8 GB, con le nostre e Gemma non ci starebbe) e ComfyUI, e tiene Ollama se il modello ci sta.
 * L'app ricontrolla comunque (roomForVoice), anche con un agent vecchio o spento.
 */
const env = process.env;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const GB = 1024 ** 3;
export const VOICE = {
  gpuGb: Number(env.GPU_VRAM_GB || 15.6),     // VRAM utilizzabile prima che Windows passi alla RAM condivisa
  voiceGb: Number(env.VOICE_VRAM_GB || 5),     // voce (Base 1.7B) mentre parla: 4,8 GB misurati
  ctxGb: 2,                                    // margine per il contesto di un modello di Ollama non ancora caricato
  enabled: env.VOICE !== '0',
  url: (env.VOICE_URL || 'http://127.0.0.1:8190').replace(/\/$/, ''),
  python: env.VOICE_PYTHON || 'C:\\AI\\tts-prova\\venv\\Scripts\\python.exe',
  script: path.join(root, 'tools', 'voce', 'server.py'),
  language: 'Italian',
  maxChars: 1500,           // oltre, si legge solo l'inizio (2,8 s per secondo: un messaggio lunghissimo vorrebbe minuti)
};

// Frase letta dalla voce inventata: varia (domanda, pausa, entusiasmo) perché il riferimento è il modello
// di tutto il resto. È anche la trascrizione che il modello Base usa per ripeterla.
export const REF_TEXT = 'Ciao, finalmente ci sentiamo! Oggi è stata una giornata lunghissima, sai? Ma adesso sono qui, e ho proprio voglia di parlare con te.';

const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 10);

/**
 * Solo le parole dette: niente *azioni* tra asterischi, markdown, emoji, link.
 * Nei messaggi «insieme» le azioni sono narrazione: la voce legge solo il dialogo.
 */
export function spokenText(content) {
  return String(content || '')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')                 // grassetto: il testo resta
    .replace(/\*[^*\n]*\*/g, ' ')                         // *azioni*
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>`~|\\[\]()]/g, ' ')
    .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .split('\n').map((l) => l.trim()).filter((l) => /\p{L}|\d/u.test(l)).join('\n')
    .trim();
}

/**
 * Chat a due: il testo è diviso in turni «**Nome:** …». Restituisce [{ who, text }] nell'ordine,
 * con who = indice del personaggio in names (il primo se un pezzo non ha nome).
 */
export function speakerTurns(content, names) {
  const text = String(content || '');
  const esc = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`\\*\\*\\s*(${esc.join('|')})\\s*:?\\s*\\*\\*\\s*:?`, 'gi');
  const turns = [];
  let who = 0;
  let last = 0;
  for (const m of text.matchAll(re)) {
    turns.push({ who, text: text.slice(last, m.index) });
    who = names.findIndex((n) => n.toLowerCase() === m[1].toLowerCase());
    last = m.index + m[0].length;
  }
  turns.push({ who, text: text.slice(last) });
  return turns.map((t) => ({ ...t, text: spokenText(t.text) })).filter((t) => t.text);
}

/** Descrizione della voce per VoiceDesign (in inglese): quella della scheda o una di base da età e genere. */
export function voiceDescription(card = {}) {
  const own = String(card.voice || '').trim();
  if (own) return own;
  const age = Number(card.age) || 25;
  const who = card.gender === 'uomo' ? 'man' : 'woman';
  return `A ${age}-year-old Italian ${who}, native Italian speaker with a natural Italian accent. Warm, expressive, conversational voice, as if talking to someone close.`;
}

/**
 * Chiave della voce: cambia se cambiano la descrizione o l'audio caricato. C'è anche l'id del personaggio,
 * così due personaggi con la stessa descrizione hanno comunque due voci diverse.
 */
export const voiceKey = (charId, card = {}) => hash(`${charId}|${card.voiceSample || ''}|${voiceDescription(card)}`);

/** Nome del file audio di un messaggio: cambia se cambia il testo o la voce di chi parla. */
export function audioName(prefix, msgId, turns) {
  return `${prefix}-${String(msgId).replace(/[^\w-]/g, '')}-${hash(JSON.stringify(turns.map((t) => [t.key, t.text])))}.wav`;
}

// ---- Server Python ----

function post(route, body, timeoutMs = 20 * 60 * 1000) {
  // node:http invece di fetch: fetch rinuncia dopo 5 minuti senza risposta, e un messaggio lungo può volerci di più
  return new Promise((resolve, reject) => {
    const raw = Buffer.from(JSON.stringify(body || {}));
    const req = http.request(VOICE.url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': raw.length }, timeout: timeoutMs }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => {
        let data = {};
        try { data = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch {}
        if (res.statusCode >= 400) reject(new Error(`Voce: ${data.error || res.statusCode}`));
        else resolve(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Voce: nessuna risposta dal servizio')));
    req.on('error', reject);
    req.end(raw);
  });
}

export async function isUp() {
  try {
    const res = await fetch(VOICE.url + '/health', { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch { return false; }
}

let starting = null;
/** Avvia il servizio voce se non risponde (una volta sola, anche se lo chiedono in due). */
export function ensureServer({ logDir } = {}) {
  if (!VOICE.enabled) return Promise.reject(Object.assign(new Error('Voci spente (VOICE=0)'), { status: 503 }));
  starting ||= (async () => {
    if (await isUp()) return;
    if (!fs.existsSync(VOICE.python)) throw Object.assign(new Error(`Python della voce non trovato (${VOICE.python}): imposta VOICE_PYTHON`), { status: 503 });
    const log = logDir ? fs.openSync(path.join(logDir, 'voce.log'), 'a') : 'ignore';
    const child = spawn(VOICE.python, [VOICE.script], {
      detached: true, windowsHide: true, stdio: ['ignore', log, log],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', VOICE_PORT: new URL(VOICE.url).port || '8190' },
    });
    child.unref();
    console.log('[voce] avvio il servizio voce (Qwen3-TTS)…');
    // torch e qwen-tts si caricano in 10-30 s
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await isUp()) return;
      if (child.exitCode !== null) break;
    }
    throw new Error(`Il servizio voce non è partito${logDir ? ` (vedi ${path.join(logDir, 'voce.log')})` : ''}`);
  })().finally(() => { starting = null; });
  return starting;
}

export const unload = () => post('/unload', {}, 30000).catch(() => {});

/** Modello della voce caricato in VRAM ('design' | 'base'), o null (anche se il servizio è spento). */
export async function loadedKind() {
  if (!VOICE.enabled) return null;
  try {
    const res = await fetch(VOICE.url + '/health', { signal: AbortSignal.timeout(1500) });
    return res.ok ? (await res.json()).loaded || null : null;
  } catch { return null; }
}

/** La voce ci sta accanto a un modello di Ollama che occupa `bytes` in VRAM? */
export const fitsWith = (bytes) => (Number(bytes) || 0) / GB + VOICE.voiceGb <= VOICE.gpuGb;

/**
 * Prima di un lavoro che vuole la GPU: scarica la voce se non ci sta.
 * who 'comfy' → sempre (le foto e i video vogliono tutta la scheda); 'ollama' con model → solo se il modello
 * è troppo grande per starle accanto. size(model) = byte in VRAM del modello (già caricato o da caricare).
 */
export async function makeRoomFor(who, { model, size } = {}) {
  if (!(await loadedKind())) return;
  if (who === 'ollama' && model && size && fitsWith(await size(model).catch(() => Infinity))) return;
  if (who === 'ollama' && !model) return;
  console.log(`[voce] scarico la voce per far posto a ${who === 'comfy' ? 'ComfyUI' : model}`);
  await unload();
}

/**
 * Posto per la voce: via ComfyUI; Ollama resta se i suoi modelli caricati le stanno accanto (Gemma 12B),
 * altrimenti si scarica. ollamaLoaded() = [{ size_vram }] di /api/ps.
 */
export async function roomForVoice({ ollamaLoaded, unloadOllama, freeComfy }) {
  await freeComfy().catch(() => {});
  const models = await ollamaLoaded().catch(() => []);
  const bytes = models.reduce((a, m) => a + (Number(m.size_vram) || Number(m.size) || 0), 0);
  if (models.length && !fitsWith(bytes)) await unloadOllama().catch(() => {});
}

// ---- Riferimento e lettura ----

const refPaths = (dir, key) => ({ audio: path.join(dir, `ref-${key}.wav`), text: path.join(dir, `ref-${key}.txt`) });

/** Audio caricato dall'utente per la voce del personaggio (in data/voci/), o null. */
export function samplePath(dir, card = {}) {
  const name = String(card.voiceSample || '');
  if (!/^[\w-]+\.(wav|mp3|ogg|flac|m4a|webm)$/i.test(name)) return null;
  const file = path.join(dir, name);
  return fs.existsSync(file) ? file : null;
}

/** Riferimento della voce: { audio, text } (text null per gli audio caricati, che non hanno trascrizione). */
async function reference(dir, charId, card, { fresh = false } = {}) {
  const sample = samplePath(dir, card);
  if (sample) return { audio: sample, text: null };
  const p = refPaths(dir, voiceKey(charId, card));
  if (!fresh && fs.existsSync(p.audio)) return { audio: p.audio, text: await fsp.readFile(p.text, 'utf8').catch(() => REF_TEXT) };
  await fsp.mkdir(dir, { recursive: true });
  await post('/design', { text: REF_TEXT, instruct: voiceDescription(card), language: VOICE.language, out: p.audio });
  await fsp.writeFile(p.text, REF_TEXT);
  return { audio: p.audio, text: REF_TEXT };
}

/** Esegue fn con il servizio acceso e la GPU riservata (run = l'arbitro dell'app: (fn) => gpu.run('tts', …)). */
async function withVoice({ run, logDir }, fn) {
  return run(async () => {
    await ensureServer({ logDir });
    return fn();
  });
}

/**
 * Legge un messaggio. turns: [{ charId, card, text }] (uno solo, o i turni di una chat a due).
 * dir = data/voci di ChatBz (riferimenti e audio caricati), out = file .wav da scrivere.
 */
export async function speak({ turns, out, dir, run, logDir }) {
  let left = VOICE.maxChars;
  const cut = [];
  for (const t of turns) {
    if (left <= 0) break;
    cut.push({ ...t, text: t.text.length > left ? t.text.slice(0, left).replace(/\s+\S*$/, '…') : t.text });
    left -= t.text.length;
  }
  if (!cut.length) throw Object.assign(new Error('In questo messaggio non c\'è niente da leggere'), { status: 400 });
  return withVoice({ run, logDir }, async () => {
    const refs = new Map();
    const segments = [];
    for (const t of cut) {
      if (!refs.has(t.charId)) refs.set(t.charId, await reference(dir, t.charId, t.card));
      const r = refs.get(t.charId);
      segments.push({ text: t.text, ref_audio: r.audio, ref_text: r.text });
    }
    await fsp.mkdir(path.dirname(out), { recursive: true });
    return post('/speak', { segments, language: VOICE.language, out });
  });
}

/**
 * «Prova voce» nella scheda: inventa (o riprende) la voce e restituisce il file di riferimento.
 * fresh = «Un'altra»: inventa di nuovo con la stessa descrizione (la nuova prende il posto della vecchia).
 */
export async function preview({ charId, card, dir, run, logDir, fresh = false }) {
  const sample = samplePath(dir, card);
  if (sample) return sample;
  const p = refPaths(dir, voiceKey(charId, card));
  if (!fresh && fs.existsSync(p.audio)) return p.audio;
  return withVoice({ run, logDir }, async () => (await reference(dir, charId, card, { fresh: true })).audio);
}

/**
 * Lavori in corso per file: se chiedi lo stesso audio due volte (doppio tocco, telefono e PC) si aspetta lo stesso.
 * waitMs: la richiesta HTTP aspetta al massimo così, poi risponde «pending» e il browser richiede (niente timeout).
 */
const jobs = new Map();
const failed = new Map();   // errore dell'ultimo tentativo, per chi era in attesa e richiede dopo
export async function once(file, make, waitMs = 90000) {
  if (fs.existsSync(file)) return { done: true };
  const err = failed.get(file);
  if (err) { failed.delete(file); throw err; }
  if (!jobs.has(file)) {
    const job = make().finally(() => jobs.delete(file));
    job.catch((e) => { failed.set(file, e); setTimeout(() => failed.delete(file), 120000).unref?.(); });
    jobs.set(file, job);
  }
  const job = jobs.get(file);
  let result;
  let timer;
  try {
    result = await Promise.race([job.then(() => 'done'), new Promise((r) => { timer = setTimeout(() => r('pending'), waitMs); })]);
  } catch (e) {
    failed.delete(file);   // l'errore l'ha già ricevuto questa richiesta
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (result === 'pending') return { done: false };
  return { done: true };
}
