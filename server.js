import express from 'express';
import os from 'node:os';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import config from './src/config.js';
import * as auth from './src/auth.js';
import * as store from './src/store.js';
import * as ollama from './src/ollama.js';
import * as comfy from './src/comfy.js';
import * as chat from './src/chat.js';
import { gpu } from './src/gpu.js';
import { bus, cancel, mediaUrl, recoverInterrupted, describeImage } from './src/jobs.js';
import { workflows, loadWorkflows, publicInfo, checkAvailability } from './src/workflows.js';
import * as memory from './src/memory.js';
import * as life from './src/life.js';
import * as studio from './src/studio.js';
import { publicGroup, membersOf } from './src/group.js';
import * as social from './src/social.js';
import * as queue from './src/queue.js';
import * as notify from './src/notify.js';
import * as models from './src/models.js';
import * as voice from './src/voice.js';
import { publicCharacter, suggestVoice, draftFromIdea, draftFromPhoto, PHOTO_QUESTION, normalizeCard, RELATIONS, PACES, INTIMACY, STYLES, SOCIAL_HOT } from './src/characters.js';
import { analyzeBody, BODY, DERIVED, FAMILIES, bodyRange, figureText, installedLoras, normalizeManual, comfyLoras } from './src/body.js';
import { LORAS, VARIANTS } from './src/krea2.js';
import { LORAS as VIDEO_LORAS, VARIANTS as VIDEO_VARIANTS } from './src/minimax.js';
import { updateScene, initialState, DIM_LABEL, intimacyOpen, closeness } from './src/relationship.js';

const app = express();
app.set('trust proxy', false);
app.use(express.json({ limit: '2mb' }));
// grafica e codice dell'app: il browser li ricontrolla a ogni apertura (prova sul PC 2026-10-11: dopo un aggiornamento
// restava la grafica vecchia, perché senza indicazioni il browser teneva la sua copia anche per giorni)
app.use(express.static(config.paths.public, { index: 'index.html', setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
app.use('/vendor', express.static(path.join(config.root, 'node_modules', 'marked', 'lib')));
app.use('/vendor', express.static(path.join(config.root, 'node_modules', 'dompurify', 'dist')));
app.use(auth.session);

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  res.status(e.status || 500).json({ error: e.message });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

/** Personaggio dell'utente corrente (404 se non esiste o è di un altro utente). */
function ownConv(req) {
  const c = store.get(req.params.id);
  if (!c || c.ownerId !== req.user.id) throw httpError(404, 'Personaggio non trovato');
  return c;
}

const withUrls = (c) => ({
  ...(c.group ? publicGroup(c, mediaUrl) : publicCharacter(c, mediaUrl)),
  state: c.state,
  running: chat.isRunning(c.id),
  messages: c.messages.map(({ sceneBefore, ...m }) => ({
    ...m,
    ...(m.media ? { media: m.media.map((md) => ({ ...md, url: mediaUrl(md.file), sourceUrl: mediaUrl(md.sourceFile) })) } : {}),
    ...(m.attachments ? { attachments: m.attachments.map((a) => ({ ...a, url: mediaUrl(a.file) })) } : {}),
  })),
});

// ---- Autenticazione ----
app.post('/api/auth/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const { token, user } = auth.login(username, password, req.socket.remoteAddress);
  auth.setSessionCookie(res, token);
  res.json({ user: auth.publicUser(user) });
}));

app.post('/api/auth/logout', (req, res) => {
  auth.logout(req.token);
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Accesso richiesto', code: 'auth_required' });
  res.json({ user: auth.publicUser(req.user) });
});

app.post('/api/auth/password', wrap(async (req, res) => {
  if (!req.user) throw httpError(401, 'Accesso richiesto');
  const { current, next } = req.body || {};
  auth.changePassword(req.user, current, next, req.token);
  res.json({ user: auth.publicUser(req.user) });
}));

// Tutto ciò che segue richiede un utente autenticato con password definitiva
app.use('/api', auth.requireUser);

app.put('/api/me/profile', wrap(async (req, res) => res.json({ user: auth.updateProfile(req.user, req.body || {}) })));

/** Il tuo aspetto da una foto: il modello visivo lo descrive, tu lo rileggi e salvi. */
const LOOK_QUESTION = `Descrivi l'aspetto fisico della persona principale in questa foto, in italiano, in 2-4 frasi oggettive: genere ed età apparente, corporatura e altezza apparente, carnagione, viso, occhi, capelli (colore, lunghezza, taglio), barba o trucco, segni particolari come tatuaggi o occhiali. Non descrivere vestiti, posa, sfondo o espressione. Niente giudizi.`;
app.post('/api/me/look-from-photo', wrap(async (req, res) => {
  const file = await ownImage(req, req.body?.file);
  const look = await gpu.run('comfy', 'Guardo la tua foto', () => describeImage(file, null, { prompt: LOOK_QUESTION }))
    .catch((e) => { throw httpError(503, `Non riesco a leggere la foto: ${e.message}`); });
  res.json({ look: look.slice(0, 600) });
}));

// ---- Amministrazione utenti ----
app.get('/api/users', auth.requireAdmin, (req, res) => res.json(auth.listUsers()));
app.post('/api/users', auth.requireAdmin, wrap(async (req, res) => res.json(auth.createUser(req.body || {}))));
app.post('/api/users/:id/reset-password', auth.requireAdmin, wrap(async (req, res) => {
  res.json(auth.resetPassword(req.params.id, req.body?.password));
}));

// ---- Stato e configurazione ----
app.get('/api/status', wrap(async (req, res) => {
  const [o, c] = await Promise.all([ollama.isUp(), comfy.isUp()]);
  res.json({ ollama: o, comfy: c, gpu: gpu.state() });
}));

app.get('/api/config', wrap(async (req, res) => {
  let list = [];
  // Anche i modelli senza tool (es. un Qwen da provare): la chat scrive foto e scena a parole e il server le riconosce
  try { list = (await ollama.listModels()).filter((m) => m.tools || m.completion); models.setInstalled(list.map((m) => m.name)); } catch {}
  // LoRA installate su ComfyUI: la scheda le propone per la LoRA del personaggio
  // (al massimo 1,5 s: con ComfyUI irraggiungibile l'app parte lo stesso)
  const loras = ((await Promise.race([comfyLoras(), new Promise((r) => setTimeout(r, 1500, null))])) || []).map((f) => f.replace(/\\/g, '/'));
  res.json({
    defaultModel: config.ollama.model,
    roles: models.ROLES,
    modelFor: models.of(req.user.id),
    options: {
      relations: RELATIONS, paces: PACES, intimacy: INTIMACY, styles: STYLES, socialHot: SOCIAL_HOT, dims: DIM_LABEL,
      // varianti delle LoRA di Krea 2 (banco di prova), scelte anche nello Studio
      kreaVariants: Object.fromEntries(Object.entries(VARIANTS).map(([id, v]) => [id, v.label])),
      videoVariants: Object.fromEntries(Object.entries(VIDEO_VARIANTS).map(([id, v]) => [id, v.label])),
      body: Object.fromEntries(Object.entries(BODY).map(([k, b]) => [k, { label: b.label, short: b.short, hint: b.hint, range: bodyRange(k), sizes: Object.fromEntries(Object.entries(b.sizes).map(([s, [l]]) => [s, l])), strengths: Object.fromEntries(Object.entries(b.sizes).map(([s, [, v]]) => [s, v])) }])),
    },
    models: list,
    loras,
    workflows: workflows().map(publicInfo),
  });
}));

app.post('/api/workflows/reload', auth.requireAdmin, wrap(async (req, res) => {
  loadWorkflows();
  res.json((await checkAvailability(comfy.listModels)).map(publicInfo));
}));

app.post('/api/gpu/release', wrap(async (req, res) => { await gpu.release(); res.json(gpu.state()); }));

// ---- Eventi in tempo reale (SSE), solo quelli delle proprie conversazioni ----
app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const userId = req.user.id;
  const send = (evt) => res.write(`data: ${JSON.stringify(evt)}\n\n`);
  const onEvent = (evt) => { if (evt.conversationId === store.studioId(userId) || evt.conversationId === queue.channel(userId) || store.get(evt.conversationId)?.ownerId === userId) send(evt); };
  const onGpu = (state) => send({ type: 'gpu', state });
  send({ type: 'gpu', state: gpu.state() });
  bus.on('event', onEvent);
  gpu.on('state', onGpu);
  const ping = setInterval(() => send({ type: 'ping' }), 20000);   // evento vero: il browser capisce se la connessione è morta
  req.on('close', () => { clearInterval(ping); bus.off('event', onEvent); gpu.off('state', onGpu); });
});

// ---- Personaggi ----
app.get('/api/characters', (req, res) => res.json([...store.list(req.user.id).map((c) => publicCharacter(c, mediaUrl)), ...store.listGroups(req.user.id).map((g) => publicGroup(g, mediaUrl))]
  .sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0) || (b.updatedAt || 0) - (a.updatedAt || 0))));

app.post('/api/characters/draft', wrap(async (req, res) => {
  const { idea, current, model } = req.body || {};
  const card = await gpu.run('ollama', 'Scrivo la scheda del personaggio', () => draftFromIdea(String(idea || '').slice(0, 2000), { model, current: current ? normalizeCard(current) : null }));
  res.json(card);
}));

/** Una foto dell'utente (caricata o generata da lui, in chat o nello studio): percorso in data/media. */
async function ownImage(req, file) {
  file = String(file || '');
  if (!new RegExp(`^${req.user.id}/[\\w.-]+\\.(png|jpe?g|webp)$`, 'i').test(file) || file.includes('..')) throw httpError(400, 'Foto non valida');
  await fs.access(path.join(config.paths.media, file)).catch(() => { throw httpError(404, 'Foto non trovata'); });
  return file;
}

/**
 * Bozza della scheda da una foto: il modello visivo di ComfyUI legge la persona (Gemma uncensored non vede
 * le immagini; se il modello scelto le vede, riceve anche la foto), poi Gemma scrive la scheda attorno a lei.
 */
app.post('/api/characters/draft-from-photo', wrap(async (req, res) => {
  const { file: raw, idea, model, bodyManual } = req.body || {};
  const file = await ownImage(req, raw);
  const vision = (await ollama.capabilities(model || config.ollama.model).catch(() => [])).includes('vision');
  let description = '';
  try {
    description = await gpu.run('comfy', 'Guardo la foto', () => describeImage(file, null, { prompt: PHOTO_QUESTION }));
  } catch (e) {
    if (!vision) throw httpError(503, `Non riesco a leggere la foto: ${e.message}`);
  }
  const images = vision ? [(await fs.readFile(path.join(config.paths.media, file))).toString('base64')] : null;
  const figure = bodyManual ? figureText({ gender: 'donna', bodyManual }) : '';
  const takenNames = store.list(req.user.id).map((c) => c.card?.name || c.name).filter(Boolean);
  const card = await gpu.run('ollama', 'Scrivo la scheda dalla foto', () => draftFromPhoto({ description, images, idea: String(idea || '').slice(0, 2000), model, figure, takenNames }));
  // foto dello studio fatta col fisico a mano: il personaggio tiene quelle forze
  if (bodyManual) card.bodyManual = normalizeManual(bodyManual);
  res.json({ card, description, file, url: mediaUrl(file) });
}));

/** Copia la foto scelta come profilo: il personaggio ne ha una sua (eliminarlo non tocca studio o chat). */
async function copyAsAvatar(userId, file) {
  const name = `${userId}/ava-${randomUUID()}${path.extname(file).toLowerCase()}`;
  await fs.copyFile(path.join(config.paths.media, file), path.join(config.paths.media, name));
  return name;
}

/**
 * Taglie del corpo (→ LoRA delle foto): si tengono finché l'aspetto non cambia; altrimenti quelle della bozza
 * di Gemma per questo aspetto, oppure Gemma le ricava dall'aspetto al salvataggio.
 */
async function withBody(card, prev, model) {
  if (prev?.body && prev.look === card.look) return { ...card, body: prev.body };
  if (card.body || !card.look) return card;
  const body = await gpu.run('ollama', 'Leggo il fisico del personaggio', () => analyzeBody(card, { model }));
  return { ...card, body };
}

app.post('/api/characters', wrap(async (req, res) => {
  const { model, avatarFile, voiceSample, ...body } = req.body || {};
  const photo = avatarFile ? await ownImage(req, avatarFile) : null;
  const c = store.create(req.user.id, await withBody(normalizeCard(body), null, model));
  if (photo) c.avatar = await copyAsAvatar(req.user.id, photo);
  if (c.card.greeting) {
    c.messages.push({ id: store.newId(), role: 'assistant', content: c.card.greeting, media: [], status: 'done', presence: c.state.scene.presence, createdAt: Date.now() });
  }
  await store.save(c);
  res.json(withUrls(c));
}));

app.get('/api/characters/:id', wrap(async (req, res) => res.json(withUrls(ownConv(req)))));

/** Nuova chat a due: tu e due dei tuoi personaggi. */
app.post('/api/groups', wrap(async (req, res) => {
  const { members, name, presence, place, premise } = req.body || {};
  const ids = [...new Set(Array.isArray(members) ? members.map(String) : [])];
  const chars = ids.map((id) => store.get(id)).filter((c) => c && !c.group && c.ownerId === req.user.id);
  if (chars.length !== 2) throw httpError(400, 'Scegli due personaggi diversi');
  const g = store.createGroup(req.user.id, chars.map((c) => c.id), {
    name: String(name || '').trim() || `${chars[0].card.name} e ${chars[1].card.name}`,
    scene: { presence: presence === 'together' ? 'together' : 'apart', place: String(place || '').trim().slice(0, 200) },
  });
  // la situazione: scritta da te, altrimenti la immagina Gemma al primo messaggio
  if (String(premise || '').trim()) g.state.premise = String(premise).trim().slice(0, 800);
  await store.save(g);
  res.json(withUrls(g));
}));

app.patch('/api/characters/:id', wrap(async (req, res) => {
  const c = ownConv(req);
  // chat a due: si cambia solo il nome
  if (c.group) {
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (name) c.card.name = name;
    if (typeof req.body?.premise === 'string') c.state.premise = req.body.premise.trim().slice(0, 800) || undefined;
    await store.save(c, { touch: false });
    return res.json(withUrls(c));
  }
  const prev = c.card;
  const { model, voiceSample, ...body } = req.body || {};   // l'audio della voce si cambia solo con le sue rotte
  // la bozza manda body solo per l'aspetto da cui è nata: senza, si ricalcola se l'aspetto è cambiato
  const next = normalizeCard({ ...prev, ...body, body: body.body ?? (body.look === undefined || body.look === prev.look ? prev.body : null) });
  c.card = await withBody(next, prev, model);
  // Cambiare il rapporto di partenza ha senso solo prima di iniziare: altrimenti il rapporto è quello vissuto
  if (c.card.relation !== prev.relation && !c.messages.some((m) => m.role === 'user')) c.state.rel = initialState(c.card).rel;
  await store.save(c, { touch: false });
  res.json(withUrls(c));
}));

app.delete('/api/characters/:id', wrap(async (req, res) => {
  const c = ownConv(req);
  chat.stop(c.id);
  for (const m of c.messages) for (const md of m.media || []) cancel(md.id);
  if (!c.group) await social.purgeCharacter(c.id);
  await store.remove(c.id);
  res.json({ ok: true });
}));

/** Correzione a mano della scena (chip in alto nella chat). */
app.patch('/api/characters/:id/scene', wrap(async (req, res) => {
  const c = ownConv(req);
  c.state.scene = updateScene(c.state.scene, req.body || {});
  await store.save(c, { touch: false });
  res.json(c.state.scene);
}));

/** Rapporto e memorie (pannello "Rapporto" della scheda). */
app.get('/api/characters/:id/relationship', wrap(async (req, res) => {
  const c = ownConv(req);
  if (c.group) throw httpError(400, 'Nelle chat a due il rapporto è quello di ciascun personaggio');
  res.json({ state: c.state, closeness: closeness(c.state.rel), intimacyOpen: intimacyOpen(c.card, c.state.rel), memories: memory.list(c.id) });
}));
app.delete('/api/characters/:id/memories/:memId', wrap(async (req, res) => { memory.remove(ownConv(req).id, req.params.memId); res.json({ ok: true }); }));

/** Ricomincia da capo: cancella messaggi, memorie e rapporto (la scheda resta). */
app.post('/api/characters/:id/reset', wrap(async (req, res) => {
  const c = ownConv(req);
  chat.stop(c.id);
  for (const m of c.messages) for (const md of m.media || []) cancel(md.id);
  await store.removeMessages(c, c.messages.map((m) => m.id));
  if (c.group) {   // chat a due: si riparte con la stessa scena di base (il rapporto di ognuno resta il suo)
    c.state.scene = { ...c.state.scene, activity: '', outfit: '', mood: '', intimacy: 'none', since: Date.now() };
    await store.save(c);
    return res.json(withUrls(c));
  }
  memory.clear(c.id);
  c.state = initialState(c.card);
  if (c.card.greeting) c.messages.push({ id: store.newId(), role: 'assistant', content: c.card.greeting, media: [], status: 'done', presence: c.state.scene.presence, createdAt: Date.now() });
  await store.save(c);
  res.json(withUrls(c));
}));

/** Immagine del profilo: una foto della chat, dello studio o caricata da te. */
app.post('/api/characters/:id/avatar', wrap(async (req, res) => {
  const c = ownConv(req);
  if (c.group) throw httpError(400, 'La foto profilo si sceglie dalla chat di ciascun personaggio');
  const file = String(req.body?.file || '');
  // Foto della chat: si usa così com'è; altrimenti (studio, foto caricata) se ne fa una copia sua
  const inChat = c.messages.some((m) => (m.media || []).some((md) => md.file === file && md.type === 'image'));
  c.avatar = inChat ? file : await copyAsAvatar(req.user.id, await ownImage(req, file));
  await store.save(c, { touch: false });
  res.json({ avatarUrl: mediaUrl(c.avatar) });
}));

app.post('/api/characters/:id/messages', wrap(async (req, res) => {
  const c = ownConv(req);
  const { text, tool, model, attachments } = req.body || {};
  res.json(await chat.send(c, { text, tool, model, attachments }));
}));

app.post('/api/characters/:id/regenerate', wrap(async (req, res) => res.json(chat.regenerate(ownConv(req), { model: req.body?.model }))));

app.post('/api/characters/:id/stop', wrap(async (req, res) => { chat.stop(ownConv(req).id); res.json({ ok: true }); }));

// ---- Immagini allegate (già ridimensionate dal browser) ----
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const looksLikeImage = (b) => (b[0] === 0xff && b[1] === 0xd8) // JPEG
  || (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) // PNG
  || (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP');

app.post('/api/uploads', express.raw({ type: Object.keys(IMAGE_TYPES), limit: '16mb' }), wrap(async (req, res) => {
  const ctype = (req.headers['content-type'] || '').split(';')[0];
  if (req.body?.length > 15 * 1024 * 1024) throw httpError(413, 'Immagine troppo grande (max 15 MB)');
  const ext = IMAGE_TYPES[ctype];
  if (!ext || !Buffer.isBuffer(req.body) || req.body.length < 16 || !looksLikeImage(req.body)) {
    throw httpError(400, 'Formato non supportato: servono immagini JPEG, PNG o WebP');
  }
  const file = `${req.user.id}/up-${randomUUID()}.${ext}`;
  await fs.mkdir(path.join(config.paths.media, req.user.id), { recursive: true });
  await fs.writeFile(path.join(config.paths.media, file), req.body);
  res.json({ file, url: mediaUrl(file), width: Number(req.query.w) || 0, height: Number(req.query.h) || 0 });
}));

// ---- Voce (messaggi vocali con Qwen3-TTS, vedi src/voice.js) ----
const voiceRun = (label) => (fn) => gpu.run('tts', label, fn);
const voiceOpts = (label) => ({ dir: config.paths.voices, run: voiceRun(label), logDir: config.paths.data });

/** «Ascolta» su una risposta: l'audio se è pronto, altrimenti { pending } e il browser richiede tra poco. */
app.post('/api/characters/:id/messages/:messageId/voice', wrap(async (req, res) => {
  const c = ownConv(req);
  const m = c.messages.find((x) => x.id === req.params.messageId && x.role === 'assistant');
  if (!m) throw httpError(404, 'Messaggio non trovato');
  const people = c.group ? membersOf(c) : [c];
  const turns = (c.group ? voice.speakerTurns(m.content, people.map((p) => p.card.name)) : [{ who: 0, text: voice.spokenText(m.content) }])
    .filter((t) => t.text && people[t.who])
    .map((t) => ({ charId: people[t.who].id, card: people[t.who].card, key: voice.voiceKey(people[t.who].id, people[t.who].card), text: t.text }));
  if (!turns.length) throw httpError(400, 'In questo messaggio non c\'è niente da leggere');
  const name = `${req.user.id}/${voice.audioName('voce', m.id, turns)}`;
  const out = path.join(config.paths.media, name);
  const r = await voice.once(out, () => voice.speak({ turns, out, ...voiceOpts(`Voce di ${c.card.name}`) }));
  res.json(r.done ? { url: mediaUrl(name) } : { pending: true });
}));

/** «Prova voce» nella scheda: con la descrizione scritta ora (anche non salvata). fresh = «Un'altra voce». */
app.post('/api/characters/:id/voice/preview', wrap(async (req, res) => {
  const c = ownConv(req);
  if (c.group) throw httpError(400, 'La voce si sceglie nella scheda di ciascun personaggio');
  const card = { ...c.card, ...(typeof req.body?.voice === 'string' ? { voice: req.body.voice.trim().slice(0, 400) } : {}) };
  const key = voice.voiceKey(c.id, card);
  const file = voice.samplePath(config.paths.voices, card) || path.join(config.paths.voices, `ref-${key}.wav`);
  const fresh = !!req.body?.fresh;
  if (fresh && !voice.samplePath(config.paths.voices, card)) await fs.rm(file, { force: true }).catch(() => {});
  const r = await voice.once(file, () => voice.preview({ charId: c.id, card, fresh, ...voiceOpts(`Voce di ${c.card.name}`) }));
  res.json(r.done ? { url: `/api/characters/${c.id}/voice/file/${path.basename(file)}?v=${Date.now()}` } : { pending: true });
}));

/** File della voce (riferimento inventato o audio caricato) di un tuo personaggio. */
app.get('/api/characters/:id/voice/file/:name', wrap(async (req, res) => {
  const c = ownConv(req);
  const name = req.params.name;
  const own = name === c.card.voiceSample || /^ref-[0-9a-f]{10}\.wav$/.test(name);
  if (!own) throw httpError(404, 'Audio non trovato');
  res.sendFile(path.join(config.paths.voices, name), { headers: { 'Cache-Control': 'no-cache' } }, (err) => { if (err && !res.headersSent) res.sendStatus(404); });
}));

/** «Suggerisci»: Gemma descrive la voce dalla scheda (anche non ancora salvata; non salva: la scrive nel campo). */
app.post('/api/voice/suggest', wrap(async (req, res) => {
  const card = normalizeCard(req.body?.card || {});
  res.json({ voice: await gpu.run('ollama', `Immagino la voce di ${card.name}`, () => suggestVoice(card, { model: req.body?.model })) });
}));

/** Audio tuo come voce del personaggio (3-20 secondi di parlato pulito). */
// formati che il Python della voce legge senza ffmpeg (libsndfile): niente m4a o webm
const AUDIO_TYPES = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/x-flac': 'flac' };
app.post('/api/characters/:id/voice/sample', express.raw({ type: Object.keys(AUDIO_TYPES), limit: '12mb' }), wrap(async (req, res) => {
  const c = ownConv(req);
  if (c.group) throw httpError(400, 'La voce si sceglie nella scheda di ciascun personaggio');
  const ext = AUDIO_TYPES[(req.headers['content-type'] || '').split(';')[0]];
  if (!ext || !Buffer.isBuffer(req.body) || req.body.length < 1000) throw httpError(400, 'Formato non supportato: servono audio WAV, MP3, OGG o FLAC');
  await fs.mkdir(config.paths.voices, { recursive: true });
  const name = `campione-${c.id.replace(/[^\w-]/g, '')}-${randomUUID().slice(0, 8)}.${ext}`;
  await fs.writeFile(path.join(config.paths.voices, name), req.body);
  const old = c.card.voiceSample;
  c.card = normalizeCard({ ...c.card, voiceSample: name });
  await store.save(c, { touch: false });
  if (old) await fs.rm(path.join(config.paths.voices, old), { force: true }).catch(() => {});
  res.json(withUrls(c));
}));
app.delete('/api/characters/:id/voice/sample', wrap(async (req, res) => {
  const c = ownConv(req);
  const old = c.card.voiceSample;
  c.card = normalizeCard({ ...c.card, voiceSample: '' });
  await store.save(c, { touch: false });
  if (old) await fs.rm(path.join(config.paths.voices, old), { force: true }).catch(() => {});
  res.json(withUrls(c));
}));

// ---- Media ----
app.post('/api/characters/:id/media/:mediaId/cancel', wrap(async (req, res) => {
  ownConv(req);
  res.json({ ok: cancel(req.params.mediaId) });
}));

app.post('/api/characters/:id/messages/:messageId/media/:mediaId/animate', wrap(async (req, res) => {
  const { text, seconds, model } = req.body || {};
  res.json(chat.animateMedia(ownConv(req), req.params.messageId, req.params.mediaId, { text, seconds, model }));
}));
app.post('/api/characters/:id/messages/:messageId/media/:mediaId/continue', wrap(async (req, res) => {
  const { text, seconds, model } = req.body || {};
  res.json(chat.continueVideo(ownConv(req), req.params.messageId, req.params.mediaId, { text, seconds, model }));
}));
app.post('/api/characters/:id/messages/:messageId/media/:mediaId/regenerate', wrap(async (req, res) => {
  res.json(chat.regenerateMedia(ownConv(req), req.params.messageId, req.params.mediaId, { prompt: req.body?.prompt }));
}));

// ---- Studio immagini (l'assistente immagini, separato dai personaggi) ----
const studioWithUrls = (c) => ({
  id: c.id, name: c.card.name, studio: true, running: studio.isRunning(c.ownerId),
  messages: c.messages.map((m) => ({
    ...m,
    ...(m.media ? { media: m.media.map((md) => ({ ...md, url: mediaUrl(md.file), sourceUrl: mediaUrl(md.sourceFile) })) } : {}),
    ...(m.attachments ? { attachments: m.attachments.map((a) => ({ ...a, url: mediaUrl(a.file) })) } : {}),
  })),
});
app.get('/api/studio', (req, res) => res.json(studioWithUrls(store.getStudio(req.user.id))));
app.post('/api/studio/messages', wrap(async (req, res) => res.json(studio.send(store.getStudio(req.user.id), req.body || {}))));
app.post('/api/studio/stop', (req, res) => { studio.stop(req.user.id); res.json({ ok: true }); });
app.delete('/api/studio', wrap(async (req, res) => { await studio.clear(store.getStudio(req.user.id)); res.json({ ok: true }); }));
app.post('/api/studio/media/:mediaId/cancel', (req, res) => res.json({ ok: store.getStudio(req.user.id).messages.some((m) => m.media?.some((md) => md.id === req.params.mediaId)) && cancel(req.params.mediaId) }));
app.post('/api/studio/messages/:messageId/media/:mediaId/regenerate', wrap(async (req, res) => {
  res.json(chat.regenerateMedia(store.getStudio(req.user.id), req.params.messageId, req.params.mediaId, { prompt: req.body?.prompt }));
}));
app.post('/api/studio/messages/:messageId/media/:mediaId/continue', wrap(async (req, res) => {
  const { text, seconds, model } = req.body || {};
  res.json(await studio.continueVideo(store.getStudio(req.user.id), req.params.messageId, req.params.mediaId, { text, seconds, model }));
}));
app.post('/api/studio/messages/:messageId/media/:mediaId/animate', wrap(async (req, res) => {
  const { text, seconds, model } = req.body || {};
  res.json(await studio.animate(store.getStudio(req.user.id), req.params.messageId, req.params.mediaId, { text, seconds, model }));
}));

// ---- Social: feed, storie, profili, commenti e mi piace; coda a goccia ----
/** Post dell'utente corrente (404 se non esiste o è di un altro utente). */
function ownPost(req) {
  const p = social.getPost(req.user.id, req.params.id);
  if (!p) throw httpError(404, 'Post non trovato');
  return p;
}
app.get('/api/social/feed', (req, res) => {
  const characterId = req.query.character ? String(req.query.character) : null;
  if (characterId && store.get(characterId)?.ownerId !== req.user.id) return res.json([]);
  res.json(social.feed(req.user.id, { before: req.query.before, characterId, limit: Math.min(24, Number(req.query.limit) || 10) }));
});
app.get('/api/social/stories', (req, res) => res.json(social.stories(req.user.id)));
app.get('/api/social/queue', (req, res) => res.json(social.queueView(req.user.id)));
/** Modello per un lavoro (chat, social, foto esplicite), scelto dal menu dei modelli. */
app.post('/api/models', wrap(async (req, res) => {
  models.setInstalled((await ollama.listModels()).map((m) => m.name));
  try { res.json({ modelFor: models.set(req.user.id, req.body?.role, req.body?.model) }); }
  catch (e) { throw httpError(400, e.message); }
}));
app.post('/api/social/queue/force', (req, res) => { queue.force(req.user.id); res.json(social.queueView(req.user.id)); });
app.post('/api/social/queue/pause', (req, res) => { queue.setPaused(req.user.id, !!req.body?.paused); res.json(social.queueView(req.user.id)); });
app.post('/api/social/queue/jobs/:id/retry', (req, res) => res.json({ ok: queue.retry(req.user.id, req.params.id) }));
app.get('/api/social/profile/:id', wrap(async (req, res) => res.json(social.profileView(ownConv(req)))));
app.patch('/api/social/profile/:id', wrap(async (req, res) => {
  const c = ownConv(req);
  const { username, bio, social: on } = req.body || {};
  if (username !== undefined || bio !== undefined) social.updateProfile(c.id, { username, bio });
  if (on !== undefined) { c.card = { ...c.card, social: !!on }; await store.save(c, { touch: false }); }
  res.json(social.profileView(c));
}));
/** Nuovo post o storia su richiesta (fuori dai limiti giornalieri, prima dei contenuti automatici). */
app.post('/api/social/profile/:id/posts', wrap(async (req, res) => {
  const c = ownConv(req);
  const friend = req.body?.withId ? store.get(String(req.body.withId)) : null;
  if (friend && (friend.ownerId !== req.user.id || friend.id === c.id)) throw httpError(400, 'Amico non valido');
  res.json(social.createPost(c, req.body?.kind === 'story' ? 'story' : 'post', { requested: true, hint: req.body?.hint, withId: friend?.id }));
}));
app.get('/api/social/posts/:id', wrap(async (req, res) => res.json(social.publicPost(ownPost(req)))));
app.post('/api/social/posts/:id/open', wrap(async (req, res) => { notify.markRead(req.user.id, { postId: ownPost(req).id }); res.json({ ok: true }); }));
app.delete('/api/social/posts/:id', wrap(async (req, res) => { await social.deletePost(ownPost(req)); res.json({ ok: true }); }));
app.post('/api/social/posts/:id/like', wrap(async (req, res) => res.json(social.toggleLike(ownPost(req)))));
app.post('/api/social/posts/:id/comments', wrap(async (req, res) => res.json(social.addUserComment(ownPost(req), req.body || {}))));
app.post('/api/social/posts/:id/retry', wrap(async (req, res) => res.json(social.retryPost(ownPost(req)))));
app.post('/api/social/posts/:id/seen', wrap(async (req, res) => { social.markSeen(ownPost(req)); res.json({ ok: true }); }));
/** Rispondere a una storia è un messaggio in chat, come nella realtà. */
app.post('/api/social/posts/:id/reply', wrap(async (req, res) => {
  const p = ownPost(req);
  const c = store.get(p.character_id);
  if (!c || p.kind !== 'story') throw httpError(400, 'Si può rispondere solo alle storie');
  const md = p.media[0];
  const story = { postId: p.id, caption: p.caption, description: md?.description || '', file: md?.file || null, url: mediaUrl(md?.file) };
  res.json({ characterId: c.id, ...(await chat.send(c, { text: req.body?.text, story, model: req.body?.model })) });
}));

// ---- Notifiche ----
app.get('/api/notifications', (req, res) => res.json(notify.list(req.user.id)));
app.post('/api/notifications/read', (req, res) => res.json({ unread: notify.markRead(req.user.id, { id: req.body?.id }) }));

app.get('/api/media', (req, res) => res.json([...store.allMedia(req.user.id), ...social.allMedia(req.user.id)]
  .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0)).map((m) => ({ ...m, url: mediaUrl(m.file) }))));

// I file generati sono visibili solo al proprietario
app.get('/media/:owner/:file', (req, res) => {
  if (!req.user || req.user.mustChangePassword || req.user.id !== req.params.owner) return res.sendStatus(404);
  if (!/^[\w-]+\.\w+$/.test(req.params.file)) return res.sendStatus(404);
  res.sendFile(path.join(config.paths.media, req.params.owner, req.params.file), { maxAge: '7d', immutable: true }, (err) => {
    if (err && !res.headersSent) res.sendStatus(404);
  });
});

app.get('/{*path}', (req, res) => res.sendFile(path.join(config.paths.public, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));

recoverInterrupted();
life.start();
social.startLife();
queue.start();
const server = app.listen(config.port, config.host, () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i?.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`\n  ChatBz pronto`);
  console.log(`  → su questo PC:     http://localhost:${config.port}`);
  for (const ip of ips) console.log(`  → telefono/tablet: http://${ip}:${config.port}   (stessa rete Wi-Fi)`);
  console.log(`\n  Ollama:  ${config.ollama.url}  (${config.ollama.model})`);
  console.log(`  ComfyUI: ${config.comfy.url}`);
  console.log(`  Workflow: ${workflows().map((w) => `${w.name} [${w.type}]`).join(', ')}\n`);
  comfy.connect().catch(() => console.warn('  ⚠ ComfyUI non raggiungibile per ora'));
  // Workflow utilizzabili = quelli con tutti i modelli presenti su ComfyUI (ricontrollo ogni 5 minuti)
  const refresh = () => checkAvailability(comfy.listModels).then((list) => {
    const off = list.filter((w) => w.available === false);
    if (off.length) console.log(`  Workflow non disponibili (modelli mancanti): ${off.map((w) => `${w.name} → ${w.missing.join(', ')}`).join(' | ')}`);
  }).then(async () => {
    const all = [...Object.keys(BODY), ...Object.keys(DERIVED)].map((part) => ({ part }));
    for (const [family, f] of Object.entries(FAMILIES)) {
      if (!f.body) continue;   // Z-Image: solo Lenovo
      const found = await installedLoras(all, family);
      if (found.length < all.length) console.log(`  LoRA del corpo per ${f.label} non trovate su ComfyUI (le foto escono senza): ${all.filter((l) => !found.some((x) => x.part === l.part)).map((l) => (BODY[l.part] || DERIVED[l.part]).files[family]).join(', ')}`);
    }
    const files = (await comfyLoras()) || [];
    const missing = Object.values(LORAS).filter((l) => !files.some((f) => f.replace(/\\/g, '/').split('/').pop() === l.file)).map((l) => l.file);
    if (files.length && missing.length) console.log(`  LoRA di supporto di Krea 2 non trovate su ComfyUI (si saltano): ${missing.join(', ')}`);
    const missingVideo = Object.values(VIDEO_LORAS).filter((l) => !files.some((f) => f.replace(/\\/g, '/').split('/').pop() === l.file)).map((l) => l.file);
    if (files.length && missingVideo.length) console.log(`  LoRA dei video MiniMax non trovate su ComfyUI (si saltano): ${missingVideo.join(', ')}`);
  });
  refresh();
  setInterval(refresh, 5 * 60 * 1000);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  ⚠ La porta ${config.port} è già in uso: ChatBz è probabilmente già avviato in un'altra finestra.\n    Chiudi quella finestra oppure usa un'altra porta (set PORT=3101 prima di avviare).\n`);
  else console.error(e);
  process.exit(1);
});
