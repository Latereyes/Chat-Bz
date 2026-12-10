import config from './config.js';
import * as agent from '../../src/gpu-agent.js';
import * as voice from '../../src/voice.js';

/**
 * Ollama per Dreamz: solo testo. Una chiamata alla volta e, se l'agent del PC è acceso, con il suo permesso
 * (così una risposta di Dreamz non si accavalla con una foto che ChatBz sta facendo su ComfyUI).
 * Senza agent si chiama Ollama e basta: Dreamz non scarica mai ComfyUI, per non rompere un lavoro di ChatBz.
 */
const base = config.ollama.url;
let tail = Promise.resolve();
let busy = 0;

async function api(path, body, { timeout = 15000 } = {}) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`Ollama ${path} → ${res.status} ${await res.text().catch(() => '')}`);
  return res.json();
}

export async function isUp() {
  try { await api('/api/version', null, { timeout: 3000 }); return true; } catch { return false; }
}

/** Modelli installati che sanno chattare (nascosti quelli in config.ollama.hidden). */
export async function listModels() {
  const { models = [] } = await api('/api/tags');
  const hidden = new Set(config.ollama.hidden.map((n) => n.replace(/:latest$/, '')));
  return models
    .filter((m) => !hidden.has(m.name.replace(/:latest$/, '')))
    .filter((m) => !m.capabilities || m.capabilities.includes('completion'))
    .map((m) => ({ name: m.name, label: label(m), params: m.details?.parameter_size || '' }));
}

const LABELS = {
  'gemma4-12b-uncensored': 'Gemma 12B',
  'hf.co/HauhauCS/Gemma4-26B-A4B-Uncensored-HauhauCS-Balanced:IQ4_XS': 'Gemma 26B',
  'orcarouter/Qwen3.8-27B-Uncensored:iq3_m': 'Qwen 27B',
  'qwen3.8-aggressive': 'Qwen Aggressive',
};
function label(m) {
  const known = LABELS[m.name.replace(/:latest$/, '')];
  if (known) return known;
  const fam = m.name.split('/').pop().split(/[:_-]/)[0];
  return [fam.charAt(0).toUpperCase() + fam.slice(1), (m.details?.parameter_size || '').replace(/\.\d+(?=B$)/, '')].filter(Boolean).join(' ');
}

/**
 * Esegue fn al proprio turno: prima in fila con le altre chiamate di Dreamz (testo, foto e video), poi con il
 * permesso dell'agent. who: 'ollama' (testo e prompt), 'comfy' (foto e video) o 'tts' (voce). onWait(testo) dice all'interfaccia
 * chi sta usando la GPU.
 * Senza agent il passaggio lo fa Dreamz: prima di ComfyUI scarica Ollama; prima di Ollama libera ComfyUI solo se
 * l'ha usato Dreamz per ultimo (così non si rompe un lavoro di ChatBz).
 */
let comfyMine = false;
export function withGpu(labelText, fn, { onWait, who = 'ollama', priority = 'high' } = {}) {
  if (busy) onWait?.(who === 'comfy' ? 'In fila dopo gli altri lavori di Dreamz' : 'Un’altra risposta di Dreamz è in corso');
  busy++;
  const job = tail.then(async () => {
    // la voce chiede il turno come 'none' e si fa posto da sola: così Gemma 12B resta caricata (../../src/voice.js)
    const lease = await agent.acquire({
      who: who === 'tts' ? 'none' : who, label: `Dreamz: ${labelText}`, priority,
      onWait: (r) => onWait?.(r.active ? `GPU occupata (${r.active.app}: ${r.active.label})` : 'In fila per la GPU'),
    });
    if (!lease) await switchTo(who);
    else if (who === 'tts') await roomForVoice(true);
    if (who === 'comfy') await voice.makeRoomFor('comfy').catch(() => {});
    try { return await fn(); } finally { await lease?.release(); }
  }).finally(() => { busy--; });
  tail = job.catch(() => {});
  return job;
}

async function switchTo(who) {
  if (who === 'tts') return roomForVoice(false);
  // ComfyUI si libera solo se l'ha caricato Dreamz; Ollama si scarica per ComfyUI
  if (who !== 'comfy' && comfyMine) await freeComfy();
  if (who === 'comfy') {
    await unloadOllama().catch(() => {});
    comfyMine = true;
  }
}

async function freeComfy() {
  comfyMine = false;
  await fetch(`${config.comfy.url}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(10000) }).catch(() => {});
}

/** Posto per la voce: ComfyUI via (se il turno l'ha dato l'agent, o se era di Dreamz), Ollama solo se è grande. */
function roomForVoice(granted) {
  return voice.roomForVoice({
    ollamaLoaded: async () => (await api('/api/ps')).models || [],
    unloadOllama: unloadOllama,
    freeComfy: async () => { if (granted || comfyMine) await freeComfy(); },
  });
}

/** Byte del modello in VRAM (già caricato o da caricare: file + contesto), per sapere se sta accanto alla voce. */
async function vramOf(model) {
  const name = model.includes(':') ? model : `${model}:latest`;
  const on = ((await api('/api/ps')).models || []).find((m) => m.name === name || m.model === name);
  if (on) return on.size_vram || on.size;
  const m = ((await api('/api/tags')).models || []).find((x) => x.name === name || x.model === name);
  return m ? m.size + voice.VOICE.ctxGb * 1024 ** 3 : Infinity;
}
const roomFor = (model) => voice.makeRoomFor('ollama', { model, size: vramOf }).catch(() => {});

async function unloadOllama() {
  const { models = [] } = await api('/api/ps');
  for (const m of models) await api('/api/generate', { model: m.name, keep_alive: 0 }, { timeout: 30000 }).catch(() => {});
}

/** Chat in streaming: onText riceve i pezzi di testo man mano. Restituisce il testo intero. */
export async function stream({ model, messages, options = {}, signal, onText = () => {} }) {
  await roomFor(model || config.ollama.model);
  const res = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: model || config.ollama.model,
      messages,
      stream: true,
      think: false,
      keep_alive: config.ollama.keepAlive,
      options: { num_ctx: config.ollama.numCtx, ...options },
    }),
  });
  if (!res.ok) throw new Error(`Ollama: ${(await res.text().catch(() => '')) || res.status}`);
  let text = '';
  let buf = '';
  const decoder = new TextDecoder();
  for await (const part of res.body) {
    buf += decoder.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      const piece = j.message?.content || '';
      if (piece) { text += piece; onText(piece); }
    }
  }
  return text;
}

/** Richiesta breve, non in streaming (format: 'json' per avere un oggetto). */
export async function complete({ model, messages, options = {}, format, timeout = 120000 }) {
  await roomFor(model || config.ollama.model);
  const j = await api('/api/chat', {
    model: model || config.ollama.model,
    messages,
    format,
    stream: false,
    think: false,
    keep_alive: config.ollama.keepAlive,
    options: { num_ctx: config.ollama.numCtx, ...options },
  }, { timeout });
  return j.message?.content || '';
}

/** Il primo oggetto JSON in un testo (i modelli a volte aggiungono ```json … ```). */
export function parseJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
