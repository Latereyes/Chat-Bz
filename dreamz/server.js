import express from 'express';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import config from './src/config.js';
import * as auth from './src/auth.js';
import * as source from './src/source.js';
import * as db from './src/db.js';
import * as llm from './src/llm.js';
import * as stories from './src/stories.js';
import * as media from './src/media.js';
import * as challenge from './src/challenge.js';
import * as voice from '../src/voice.js';
import { CATALOG, LEVELS, CATEGORIES, getBuiltin, forCharacter, capOf, effectiveLevel, snapshot, normalizeScenario } from './src/scenarios.js';

/**
 * Dreamz: i personaggi di ChatBz, ma a scenari. Scegli un personaggio, scegli (o inventa) uno scenario e
 * giochi la storia. Niente social e niente relazione continua; foto e video della scena su ComfyUI (src/media.js).
 */
export const app = express();
app.set('trust proxy', false);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(config.paths.public, { index: 'index.html', setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
for (const dir of config.paths.vendor) app.use('/vendor', express.static(dir));
app.use(auth.session);

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  if (res.headersSent) return res.end();
  res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

// ---- Accesso (stessi utenti e password di ChatBz) ----
app.post('/api/auth/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const { token, user } = auth.login(username, password, req.socket.remoteAddress);
  auth.setCookie(res, token);
  res.json({ user: auth.publicUser(user) });
}));
app.post('/api/auth/logout', (req, res) => { auth.logout(req.token); auth.clearCookie(res); res.json({ ok: true }); });
app.get('/api/auth/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Accesso richiesto', code: 'auth_required' });
  res.json({ user: auth.publicUser(req.user) });
});

app.use('/api', auth.requireUser);

// ---- Personaggi (da ChatBz, in sola lettura) ----
const firstSentence = (t) => (String(t || '').match(/^[\s\S]*?[.!?](\s|$)/)?.[0] || String(t || '')).trim().slice(0, 160);
const publicCharacter = (c, { full = false } = {}) => ({
  id: c.id, name: c.name, age: c.age, gender: c.gender,
  tagline: firstSentence(c.personality),
  avatarUrl: source.avatarPath(c) ? `/avatars/${c.id}?v=${encodeURIComponent(c.avatar)}` : null,   // senza file: segnaposto con l'iniziale
  cap: capOf(c),
  ...(full ? { personality: c.personality, life: c.life, speech: c.speech } : {}),
});

function ownCharacter(req, id = req.params.id) {
  const c = source.getCharacter(id);
  if (!c || c.ownerId !== req.user.id) throw httpError(404, 'Personaggio non trovato');
  return c;
}

app.get('/avatars/:id', (req, res) => {
  const c = req.user && source.getCharacter(req.params.id);
  const file = c && c.ownerId === req.user.id && source.avatarPath(c);
  if (!file) return res.status(404).end();
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(file);
});

// Foto e video delle storie (data/dreamz/media/<utente>/): solo i tuoi
app.get('/media/:owner/:file', (req, res) => {
  const file = req.user && req.params.owner === req.user.id && media.fileOf(req.user.id, req.params.file);
  if (!file) return res.status(404).end();
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.sendFile(file, (e) => { if (e && !res.headersSent) res.status(404).end(); });
});

app.get('/api/characters', wrap(async (req, res) => {
  const counts = new Map();
  for (const s of db.listStories(req.user.id)) counts.set(s.characterId, (counts.get(s.characterId) || 0) + 1);
  res.json(source.listCharacters(req.user.id).map((c) => ({ ...publicCharacter(c), stories: counts.get(c.id) || 0 })));
}));

const publicScenario = (s, character, covers = {}) => ({
  id: s.id, source: s.source || 'builtin', title: s.title, tagline: s.tagline, category: s.category, place: s.place,
  level: effectiveLevel(s.level, character), relation: s.relation, cover: { ...s.cover, ...(covers[s.id] ? { image: covers[s.id] } : {}) },
  setting: s.setting, charRole: s.charRole, userRole: s.userRole, chapters: (s.chapters || []).map((c) => c.title),
});

app.get('/api/characters/:id', wrap(async (req, res) => {
  const c = ownCharacter(req);
  const mine = db.scenariosFor(req.user.id, c.id);
  const covers = media.coversOf(req.user.id, c.id);
  res.json({
    character: publicCharacter(c, { full: true }),
    scenarios: [...mine, ...forCharacter(c)].map((s) => publicScenario(s, c, covers)),
    stories: db.listStories(req.user.id).filter((s) => s.characterId === c.id).map(storySummary),
  });
}));

/** Tre scenari su misura inventati da Gemma (solo testo). */
app.post('/api/characters/:id/scenarios/invent', wrap(async (req, res) => {
  const c = ownCharacter(req);
  const made = await stories.inventScenarios(req.user.id, c);
  // copertina subito, in fila dopo il resto (se ComfyUI c'è): la galleria la mostra appena pronta
  if ((await media.status()).photo) for (const s of made) await media.requestCover(req.user.id, c, s).catch(() => {});
  const covers = media.coversOf(req.user.id, c.id);
  res.json(made.map((s) => publicScenario(s, c, covers)));
}));

/** «Crea con Gemma»: uno scenario completo da un'idea in una riga, da rileggere prima di salvarlo. */
app.post('/api/characters/:id/scenarios/draft', wrap(async (req, res) => {
  const c = ownCharacter(req);
  const idea = String(req.body?.idea || '').trim().slice(0, 600);
  if (idea.length < 4) throw httpError(400, 'Scrivi la tua idea, anche in una riga');
  res.json(await stories.draftScenario(req.user.id, c, idea));
}));

/** Scenario del personaggio (del catalogo o tuo), per le copertine. */
function scenarioOf(req, c, id) {
  const s = getBuiltin(id) || db.getScenario(id);
  if (!s || (s.ownerId && s.ownerId !== req.user.id) || (s.characterId && s.characterId !== c.id)) throw httpError(404, 'Scenario non trovato');
  return { ...s, id };
}

/** Copertina di uno scenario (nuova, o rifatta). */
app.post('/api/characters/:id/scenarios/:sid/cover', wrap(async (req, res) => {
  const c = ownCharacter(req);
  res.json(await media.requestCover(req.user.id, c, scenarioOf(req, c, req.params.sid)));
}));

/** Copertine per tutti gli scenari del personaggio che non ne hanno ancora una (vanno in fila, una alla volta). */
app.post('/api/characters/:id/covers', wrap(async (req, res) => {
  const c = ownCharacter(req);
  const have = media.coversOf(req.user.id, c.id);
  const todo = [...db.scenariosFor(req.user.id, c.id), ...forCharacter(c)].filter((s) => !have[s.id] || have[s.id].status === 'error');
  for (const s of todo) await media.requestCover(req.user.id, c, s);
  res.json({ started: todo.length, covers: media.coversOf(req.user.id, c.id) });
}));

app.get('/api/characters/:id/covers', wrap(async (req, res) => res.json(media.coversOf(req.user.id, ownCharacter(req).id))));

/** Galleria: foto e video riusciti di tutte le tue storie con il personaggio. */
app.get('/api/characters/:id/media', wrap(async (req, res) => {
  const c = ownCharacter(req);
  const titles = new Map(db.listStories(req.user.id).filter((s) => s.characterId === c.id).map((s) => [s.id, s.scenario.title]));
  res.json(media.characterMedia(req.user.id, c.id).map((m) => ({ ...m, storyTitle: titles.get(m.storyId) || '' })));
}));

// ---- Scenari scritti dall'utente ----
app.post('/api/scenarios', wrap(async (req, res) => {
  const { characterId, ...data } = req.body || {};
  const c = characterId ? ownCharacter(req, characterId) : null;
  if (!String(data.setting || '').trim()) throw httpError(400, 'Scrivi almeno la situazione di partenza');
  const s = db.addScenario(req.user.id, c?.id, 'custom', data);
  // copertina subito, se ComfyUI c'è (come per gli scenari inventati)
  if (c && (await media.status()).photo) await media.requestCover(req.user.id, c, s).catch(() => {});
  res.json(publicScenario(s, c, c ? media.coversOf(req.user.id, c.id) : undefined));
}));

app.delete('/api/scenarios/:id', wrap(async (req, res) => {
  const s = db.getScenario(req.params.id);
  if (!s || s.ownerId !== req.user.id) throw httpError(404, 'Scenario non trovato');
  db.deleteScenario(s.id);
  res.json({ ok: true });
}));

// ---- Storie ----
/** Finale della modalità sfida: 'win' (conquistato), 'lose' (se n'è andata) o null. */
function endingOf(s) {
  const ch = challenge.state(s);
  return ch ? (ch.lost ? 'lose' : ch.won ? 'win' : 'playing') : null;
}

function storySummary(s) {
  const c = source.getCharacter(s.characterId);
  const last = db.lastMessage(s.id);
  return {
    id: s.id, level: s.level, updatedAt: s.updatedAt, createdAt: s.createdAt,
    scenario: { id: s.scenario.id, title: s.scenario.title, cover: s.scenario.cover, place: s.scenario.place },
    character: c ? publicCharacter(c) : { id: s.characterId, name: 'Personaggio eliminato', avatarUrl: null },
    last: last ? { role: last.role, text: last.content.replace(/\s+/g, ' ').slice(0, 140) } : null,
    running: stories.isRunning(s.id),
    ending: endingOf(s),
  };
}

function ownStory(req) {
  const s = db.getStory(req.params.id);
  if (!s || s.ownerId !== req.user.id) throw httpError(404, 'Storia non trovata');
  return s;
}

app.get('/api/stories', wrap(async (req, res) => res.json(db.listStories(req.user.id).map(storySummary))));

/** Nuova storia: personaggio + scenario (del catalogo, tuo, o scritto al volo) + intensità. */
app.post('/api/stories', wrap(async (req, res) => {
  const { characterId, scenarioId, scenario: inline, level, challenge: diff } = req.body || {};
  const c = ownCharacter(req, characterId);
  let sc = null;
  if (scenarioId) {
    sc = getBuiltin(scenarioId);
    if (!sc) {
      const mine = db.getScenario(scenarioId);
      if (mine && mine.ownerId === req.user.id) sc = mine;
    }
    if (!sc) throw httpError(404, 'Scenario non trovato');
  } else if (inline) {
    if (!String(inline.setting || '').trim()) throw httpError(400, 'Scrivi almeno la situazione di partenza');
    sc = { ...normalizeScenario(inline), id: null, source: 'custom' };
  } else throw httpError(400, 'Scegli uno scenario');
  const lvl = effectiveLevel(level || sc.level, c);
  const story = db.createStory(req.user.id, c.id, snapshot(sc), lvl);
  if (challenge.initial(diff)) db.setOptions(story.id, { challenge: challenge.initial(diff) });
  res.json(storySummary(db.getStory(story.id)));
}));

app.get('/api/stories/:id', wrap(async (req, res) => {
  const s = ownStory(req);
  const c = source.getCharacter(s.characterId);
  res.json({ ...storySummary(s), notes: s.notes, options: publicOptions(s), scenario: s.scenario, character: c ? publicCharacter(c, { full: true }) : null, cap: c ? capOf(c) : 'soft', messages: db.messages(s.id), media: media.listMedia(s.id) });
}));

/** Opzioni della storia che vede il browser (il ricordo della scena solo da leggere). */
const publicOptions = (s) => ({ autoPhoto: s.options?.autoPhoto !== false, chapter: s.options?.chapter || 0, scene: s.options?.scene || null,
  challenge: challenge.publicState(s, source.getCharacter(s.characterId)) });

app.patch('/api/stories/:id', wrap(async (req, res) => {
  const s = ownStory(req);
  const c = source.getCharacter(s.characterId);
  const { notes, level, autoPhoto, challenge: diff } = req.body || {};
  if (autoPhoto !== undefined) db.setOptions(s.id, { autoPhoto: !!autoPhoto });
  if (diff !== undefined) db.setOptions(s.id, { challenge: challenge.initial(diff) });   // si ricomincia da capo
  const next = db.updateStory(s, {
    notes: notes !== undefined ? String(notes).trim().slice(0, 2000) : undefined,
    level: level !== undefined ? effectiveLevel(level, c) : undefined,
  });
  res.json({ notes: next.notes, level: next.level, options: publicOptions(next) });
}));

app.delete('/api/stories/:id', wrap(async (req, res) => {
  const s = ownStory(req);
  if (stories.isRunning(s.id)) throw httpError(409, 'Aspetta che finisca di scrivere');
  await media.removeFiles(db.mediaOfStory(s.id));
  db.deleteStory(s.id);
  res.json({ ok: true });
}));

/**
 * Risposta in streaming: una riga JSON per evento ({type:'user'|'wait'|'text'|'done'|'error'}).
 * Se chiudi la pagina o premi «Ferma», la generazione si interrompe e si tiene quello che era già arrivato.
 */
async function streamTurn(req, res, story, mode, before) {
  if (stories.isRunning(story.id)) throw httpError(409, 'Sta già scrivendo: aspetta la risposta');
  const pre = before?.();
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const send = (evt) => { if (!res.writableEnded) res.write(JSON.stringify(evt) + '\n'); };
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  if (pre) send({ type: 'user', message: pre });
  try {
    const message = await stories.generate(story, mode, {
      signal: ctrl.signal,
      onChallenge: (v) => send({ type: 'challenge', verdict: { delta: v.delta, why: v.why, interest: v.interest, met: v.met, near: v.near, end: v.end } }),
      onText: (text) => send({ type: 'text', text }),
      onWait: (label) => send({ type: 'wait', label }),
    });
    send({ type: 'done', message });
  } catch (e) {
    send({ type: 'error', error: e.message });
  }
  res.end();
}

app.post('/api/stories/:id/messages', wrap(async (req, res) => {
  const s = ownStory(req);
  const content = String(req.body?.content || '').trim().slice(0, 4000);
  if (!content) throw httpError(400, 'Messaggio vuoto');
  if (challenge.state(s)?.lost) throw httpError(400, 'L\'incontro è finito: riavvolgi il tuo ultimo messaggio per riprovare');
  await streamTurn(req, res, s, 'reply', () => db.addMessage(s.id, 'user', content));
}));

app.post('/api/stories/:id/opening', wrap(async (req, res) => {
  const s = ownStory(req);
  if (db.countMessages(s.id)) throw httpError(400, 'La storia è già iniziata');
  await streamTurn(req, res, s, 'opening');
}));

app.post('/api/stories/:id/continue', wrap(async (req, res) => streamTurn(req, res, ownStory(req), 'continue')));
app.post('/api/stories/:id/regenerate', wrap(async (req, res) => streamTurn(req, res, ownStory(req), 'regenerate')));

/** «Avanti»: passa al capitolo successivo dello scenario e il personaggio scrive il passaggio. */
app.post('/api/stories/:id/chapter', wrap(async (req, res) => {
  const s = ownStory(req);
  const n = s.scenario.chapters?.length || 0;
  const next = (s.options?.chapter || 0) + 1;
  if (next >= n) throw httpError(400, n ? 'Sei già all\'ultimo capitolo' : 'Questo scenario non ha capitoli');
  const ch = challenge.state(s);
  if (ch && !ch.met) throw httpError(400, 'Prima raggiungi l\'obiettivo di questo capitolo');
  if (stories.isRunning(s.id)) throw httpError(409, 'Sta già scrivendo: aspetta la risposta');
  db.setOptions(s.id, { chapter: next });
  await streamTurn(req, res, db.getStory(s.id), 'chapter');
}));

app.post('/api/stories/:id/suggest', wrap(async (req, res) => res.json({ replies: await stories.suggest(ownStory(req)) })));

app.put('/api/stories/:id/messages/:mid', wrap(async (req, res) => {
  const s = ownStory(req);
  const content = String(req.body?.content || '').trim().slice(0, 4000);
  if (!content) throw httpError(400, 'Messaggio vuoto');
  const m = db.setMessage(s.id, req.params.mid, content, { variants: [] });
  if (!m) throw httpError(404, 'Messaggio non trovato');
  res.json(m);
}));

app.post('/api/stories/:id/messages/:mid/variant', wrap(async (req, res) => {
  res.json(stories.pickVariant(ownStory(req), req.params.mid, Number(req.body?.index)));
}));

/** «Riavvolgi da qui»: toglie il messaggio e tutti quelli dopo. */
app.delete('/api/stories/:id/messages/:mid', wrap(async (req, res) => {
  const s = ownStory(req);
  if (stories.isRunning(s.id)) throw httpError(409, 'Aspetta che finisca di scrivere');
  await media.removeFiles(db.mediaFrom(s.id, req.params.mid));
  res.json({ removed: db.rewind(s.id, req.params.mid) });
}));

// ---- Voce: «Ascolta» su una risposta (Qwen3-TTS, ../src/voice.js), con la voce della scheda di ChatBz ----
app.post('/api/stories/:id/messages/:mid/voice', wrap(async (req, res) => {
  const s = ownStory(req);
  const m = db.messages(s.id).find((x) => x.id === req.params.mid && x.role === 'assistant');
  if (!m) throw httpError(404, 'Messaggio non trovato');
  const card = source.rawCard(s.characterId) || {};
  const text = voice.spokenText(m.content);
  if (!text) throw httpError(400, 'In questo messaggio non c\'è niente da leggere');
  const turns = [{ charId: s.characterId, card, key: voice.voiceKey(s.characterId, card), text }];
  const name = voice.audioName('voce', m.id, turns);
  const out = path.join(config.paths.media, req.user.id, name);
  // i riferimenti delle voci stanno in data/voci di ChatBz, così il personaggio ha la stessa voce nelle due app
  const r = await voice.once(out, () => voice.speak({
    turns, out, dir: path.join(config.paths.chatbzData, 'voci'), logDir: config.paths.data,
    run: (fn) => llm.withGpu(`Voce di ${card.name || 'personaggio'}`, fn, { who: 'tts' }),
  }));
  res.json(r.done ? { url: `/media/${req.user.id}/${name}` } : { pending: true });
}));

// ---- Foto e video della scena (src/media.js): rispondono subito, la generazione va avanti in coda ----
const PHOTO_LEVELS = ['neutral', 'sensual', 'explicit'];
app.post('/api/stories/:id/photo', wrap(async (req, res) => {
  const { hint, level, messageId, shot } = req.body || {};
  res.json(await media.requestPhoto(ownStory(req), { hint: String(hint || ''), level: PHOTO_LEVELS.includes(level) ? level : null, messageId, shot: String(shot || '') }));
}));
app.post('/api/stories/:id/video', wrap(async (req, res) => {
  const { hint, seconds, sourceId } = req.body || {};
  res.json(await media.requestVideo(ownStory(req), { hint: String(hint || ''), seconds, sourceId }));
}));
app.post('/api/stories/:id/media/:mid/continue', wrap(async (req, res) => {
  const { hint, seconds } = req.body || {};
  res.json(await media.requestContinue(ownStory(req), req.params.mid, { hint: String(hint || ''), seconds: Number(seconds) || 5 }));
}));
app.get('/api/stories/:id/media', wrap(async (req, res) => res.json(media.listMedia(ownStory(req).id))));
app.delete('/api/stories/:id/media/:mid', wrap(async (req, res) => res.json(await media.removeMedia(ownStory(req), req.params.mid))));

// ---- Stato, modelli, preferenze ----
app.get('/api/meta', wrap(async (req, res) => res.json({
  levels: LEVELS, categories: CATEGORIES, catalogSize: CATALOG.length, media: await media.status(),
})));

app.get('/api/status', wrap(async (req, res) => res.json({ ollama: await llm.isUp(), model: stories.modelOf(req.user.id), media: await media.status() })));

app.get('/api/models', wrap(async (req, res) => {
  let models = [];
  try { models = await llm.listModels(); } catch {}
  res.json({ models, current: stories.modelOf(req.user.id), default: config.ollama.model });
}));

app.put('/api/settings', wrap(async (req, res) => {
  const model = String(req.body?.model || '').trim();
  if (!model) throw httpError(400, 'Scegli un modello');
  res.json(db.setSettings(req.user.id, { model }));
}));

// Le rotte sconosciute dell'API rispondono in JSON; il resto è l'app (una pagina sola)
app.use('/api', (req, res) => res.status(404).json({ error: 'Non trovato' }));

media.recoverInterrupted();

// avviato direttamente (npm run dreamz); importato dai test non si mette in ascolto
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.listen(config.port, config.host, () => {
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address;
    console.log(`\n  Dreamz su http://localhost:${config.port}${lan ? `  (telefono: http://${lan}:${config.port})` : ''}`);
    console.log(`  Personaggi e utenti letti da ${config.paths.chatbzData} (sola lettura)`);
    console.log(`  Foto e video: ${config.media.enabled ? `ComfyUI (${config.comfy.url}), salvati in ${config.paths.media}` : 'spenti (DREAMZ_MEDIA=0)'}\n`);
  });
}
