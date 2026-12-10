import config from './config.js';
import * as voice from './voice.js';

// Modello che Ollama sta usando (o ha appena usato): l'arbitro della GPU lo mostra al posto di «Gemma»
const watchers = new Set();
let current = null;
function use(model) {
  const label = model ? shortName(model) : null;
  if (label === current) return;
  current = label;
  for (const fn of watchers) fn(label);
}
/** fn(nome breve | null) a ogni cambio del modello in uso. */
export function onModel(fn) { watchers.add(fn); }

const base = config.ollama.url.replace(/\/$/, '');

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
  try { await api('/api/version', null, { timeout: 4000 }); return true; } catch { return false; }
}

const healthy = new Map(); // digest -> bool (file del modello leggibile)
const shown = new Map();   // nome modello -> /api/show (capacità, parametri del Modelfile…)

async function show(model) {
  if (!shown.has(model)) {
    try { shown.set(model, await api('/api/show', { model })); }
    catch { return {}; }
  }
  return shown.get(model);
}

/** Capacità dichiarate dal modello (es. 'vision' se può ricevere immagini). */
export async function capabilities(model) {
  return (await show(model || config.ollama.model)).capabilities || [];
}

/**
 * Contesto (token) da usare con il modello: quello del suo Modelfile se lo fissa
 * (es. Qwen Coder di LocalAI a 16k, perché con 24k non starebbe tutto nei 16 GB), altrimenti OLLAMA_CTX.
 */
export async function contextSize(model) {
  const m = /^num_ctx\s+(\d+)/m.exec((await show(model || config.ollama.model)).parameters || '');
  return m ? Number(m[1]) : config.ollama.numCtx;
}

async function isHealthy(m) {
  if (!healthy.has(m.digest)) {
    healthy.set(m.digest, await api('/api/show', { model: m.name }).then(() => true, () => false));
  }
  return healthy.get(m.digest);
}

/**
 * Nome breve da mostrare: quello in config.ollama.labels, altrimenti famiglia e taglia
 * (es. "Gemma4 25B"): con due Gemma installati la sola famiglia non bastava a distinguerli.
 */
export function shortName(name, details) {
  const label = config.ollama.labels[name.replace(/:latest$/, '')];
  if (label) return label;
  const fam = details?.family || name.split('/').pop().split(/[:_-]/)[0];
  const size = (details?.parameter_size || '').replace(/\.\d+(?=B$)/, '');
  return [fam.charAt(0).toUpperCase() + fam.slice(1), size].filter(Boolean).join(' ');
}
export const displayName = (m) => shortName(m.name, m.details);

/** Modelli installati e funzionanti, con le loro capacità (i tool servono per immagini/video). */
export async function listModels() {
  const { models: all = [] } = await api('/api/tags');
  const ok = await Promise.all(all.map(isHealthy));
  const hidden = new Set(config.ollama.hidden.map((n) => n.replace(/:latest$/, '')));
  const models = all.filter((m, i) => ok[i] && !hidden.has(m.name.replace(/:latest$/, '')));
  return models.map((m) => ({
    name: m.name,
    label: displayName(m),
    size: m.size,
    params: m.details?.parameter_size,
    quant: m.details?.quantization_level,
    tools: (m.capabilities || []).includes('tools'),
    completion: (m.capabilities || []).includes('completion'),
    thinking: (m.capabilities || []).includes('thinking'),
    vision: (m.capabilities || []).includes('vision'),
  }));
}

export async function loaded() {
  const { models = [] } = await api('/api/ps');
  return models;
}

/** Byte che il modello occupa (o occuperà) in VRAM: da /api/ps se è già caricato, altrimenti file + contesto. */
export async function vramOf(model) {
  const name = model.includes(':') ? model : `${model}:latest`;
  const on = (await loaded()).find((m) => m.name === name || m.model === name);
  if (on) return on.size_vram || on.size;
  const { models = [] } = await api('/api/tags');
  const m = models.find((x) => x.name === name || x.model === name);
  return m ? m.size + voice.VOICE.ctxGb * 1024 ** 3 : Infinity;
}

/** Prima di usare un modello: se la voce è caricata e lui non le sta accanto (Gemma 26B, Qwen 27B), via la voce. */
const roomFor = (model) => voice.makeRoomFor('ollama', { model, size: vramOf }).catch(() => {});

/** Scarica tutti i modelli dalla VRAM e attende che siano davvero usciti. */
export async function unloadAll({ timeoutMs = 15000 } = {}) {
  let models = await loaded();
  for (const m of models) await api('/api/generate', { model: m.name, keep_alive: 0 }).catch(() => {});
  use(null);
  const t0 = Date.now();
  while (models.length && Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 400));
    models = await loaded().catch(() => []);
  }
  return models.length === 0;
}

/**
 * Chat in streaming. onChunk riceve {content, thinking, tool_calls, done, ...stats}
 * Restituisce il messaggio completo.
 */
export async function chat({ model, messages, tools, think = false, options = {}, signal, onChunk = () => {} }) {
  use(model || config.ollama.model);
  await roomFor(model || config.ollama.model);
  const res = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: model || config.ollama.model,
      messages,
      tools: tools?.length ? tools : undefined,
      think,
      stream: true,
      keep_alive: config.ollama.keepAlive,
      options: { num_ctx: await contextSize(model), ...options },
    }),
  });
  if (!res.ok) throw new Error(`Ollama: ${(await res.text().catch(() => '')) || res.status}`);

  const out = { content: '', thinking: '', tool_calls: [], stats: null };
  const decoder = new TextDecoder();
  let buf = '';
  for await (const part of res.body) {
    buf += decoder.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      const msg = j.message || {};
      if (msg.thinking) { out.thinking += msg.thinking; onChunk({ thinking: msg.thinking }); }
      if (msg.content) { out.content += msg.content; onChunk({ content: msg.content }); }
      if (msg.tool_calls?.length) { out.tool_calls.push(...msg.tool_calls); onChunk({ tool_calls: msg.tool_calls }); }
      if (j.done) out.stats = { evalCount: j.eval_count, evalMs: j.eval_duration / 1e6, loadMs: j.load_duration / 1e6 };
    }
  }
  return out;
}

/** Richiesta breve non in streaming (titoli, ecc.). */
export async function complete({ model, messages, options = {}, format, timeout = 60000 }) {
  use(model || config.ollama.model);
  await roomFor(model || config.ollama.model);
  const j = await api('/api/chat', {
    model: model || config.ollama.model,
    messages,
    format,
    stream: false,
    think: false,
    keep_alive: config.ollama.keepAlive,
    options: { num_ctx: await contextSize(model), ...options },
  }, { timeout });
  return j.message?.content || '';
}
