import config from './config.js';
import * as db from './db.js';
import * as llm from './llm.js';
import * as source from './source.js';
import { profile } from './auth.js';
import { capOf, normalizeScenario } from './scenarios.js';
import { systemPrompt, buildMessages, cleanReply, OPENING, CONTINUE, suggestPrompt, scenarioIdeasPrompt, scenarioFromIdeaPrompt, takePhotoTag, nextChapter, scenePrompt, objectiveWon, LEAVE } from './prompt.js';
import * as media from './media.js';
import * as challenge from './challenge.js';

/**
 * Un turno di una storia: apertura, risposta, «continua» e «rigenera». Il testo arriva a pezzi (onText)
 * e alla fine si salva. Una storia lavora un turno alla volta.
 */
const running = new Set();
export const isRunning = (id) => running.has(id);

const httpError = (status, message) => Object.assign(new Error(message), { status });
const OPTIONS = { temperature: 0.85, top_p: 0.95, repeat_penalty: 1.08 };

export const modelOf = (ownerId) => db.getSettings(ownerId).model || config.ollama.model;

function context(story) {
  const character = source.getCharacter(story.characterId);
  if (!character) throw httpError(410, 'Il personaggio di questa storia non c\'è più in ChatBz');
  const user = profile(source.getUser(story.ownerId));
  return { character, system: systemPrompt({ character, scenario: story.scenario, level: story.level, user, notes: story.notes, options: story.options, challenge: challenge.state(story) }) };
}

/**
 * mode: 'opening' (primo messaggio), 'reply' (dopo un messaggio dell'utente), 'continue', 'regenerate',
 * 'chapter' (passaggio al capitolo successivo, già segnato nelle opzioni della storia).
 * Restituisce il messaggio del personaggio salvato.
 */
export async function generate(story, mode, { onText, onWait, onChallenge, signal } = {}) {
  if (running.has(story.id)) throw httpError(409, 'Sta già scrivendo: aspetta la risposta');
  running.add(story.id);
  try {
    let history = db.messages(story.id);
    let target = null;   // messaggio da riscrivere (rigenera)
    if (mode === 'regenerate') {
      target = history.at(-1);
      if (target?.role !== 'assistant') throw httpError(400, 'Non c\'è una risposta da rigenerare');
      history = history.slice(0, -1);
    }
    // modalità sfida: il giudice valuta il messaggio dell'utente prima della risposta, che ne tiene conto
    let verdict = null;
    const ch = challenge.state(story, history);
    if (ch && ch.lost && (mode === 'reply' || mode === 'continue')) throw httpError(400, 'La storia è finita: riavvolgi il tuo ultimo messaggio per riprovare');
    if (ch && history.at(-1)?.role === 'user' && (mode === 'reply' || mode === 'regenerate')) {
      const character = source.getCharacter(story.characterId);
      // se il giudice non risponde la storia va avanti lo stesso, senza punteggio per questo messaggio
      verdict = (mode === 'regenerate' && challenge.entryFor(story, history.at(-1).id))
        || (character && await challenge.judge(story, { character, history, model: modelOf(story.ownerId) }).catch((e) => { console.warn(`[dreamz] giudice della sfida: ${e.message}`); return null; }));
      if (verdict) { story = db.getStory(story.id); onChallenge?.(verdict); }
    }
    const { character, system } = context(story);
    const chapter = story.scenario.chapters?.[story.options?.chapter || 0];
    const extra = mode === 'opening' || (mode === 'regenerate' && !history.length) ? OPENING : mode === 'continue' ? CONTINUE
      : mode === 'chapter' && chapter ? nextChapter(chapter)
        : verdict?.end === 'lose' ? LEAVE
          : verdict?.met && chapter?.objective ? objectiveWon(challenge.fill(chapter.objective, character), verdict.end === 'win') : null;
    const messages = buildMessages({ system, history, budget: config.historyChars, extra });

    let text = '';
    try {
      text = await llm.withGpu(`${character.name}, ${story.scenario.title}`,
        () => llm.stream({ model: modelOf(story.ownerId), messages, options: OPTIONS, signal, onText: (p) => { text += p; onText?.(p); } }),
        { onWait });
    } catch (e) {
      // interrotta dall'utente: si tiene quello che era già arrivato
      if (!signal?.aborted || !text.trim()) throw e;
    }
    const { text: reply, photo } = takePhotoTag(cleanReply(text, character.name));
    if (!reply) throw httpError(502, 'Il modello non ha scritto niente: riprova');

    let saved;
    if (target) {
      const variants = target.variants.length ? target.variants : [target.content];
      saved = db.setMessage(story.id, target.id, reply, { variants: [...variants, reply] });
    } else saved = db.addMessage(story.id, 'assistant', reply);
    afterReply(story, saved, photo, mode);
    return saved;
  } finally {
    running.delete(story.id);
  }
}

/**
 * Dopo una risposta, in sottofondo: la foto automatica nei momenti chiave e il ricordo della scena ogni SCENE_EVERY
 * risposte (se cambiano posto o vestiti, anche quello è un momento chiave).
 */
const SCENE_EVERY = 3;
function afterReply(story, message, photo, mode) {
  const fresh = db.getStory(story.id);
  if (!fresh) return;
  const replies = db.messages(story.id).filter((m) => m.role === 'assistant');
  if (mode !== 'regenerate') autoPhoto(fresh, message, keyMoment(fresh, message, { mode, tag: photo }));
  if (replies.length - (fresh.options.scene?.at || 0) >= SCENE_EVERY) {
    const prev = fresh.options.scene;
    refreshScene(fresh).then((scene) => {
      if (mode === 'regenerate' || !sceneChanged(prev, scene)) return;
      const now = db.getStory(story.id);
      if (now) autoPhoto(now, message, { why: 'scena nuova', hint: '' });
    }).catch((e) => console.warn(`[dreamz] ricordo della scena: ${e.message}`));
  }
}

/**
 * Foto automatiche (Andrea, 2026-12-09: le foto andavano sempre chieste). Interruttore per storia, acceso se non spento.
 * Momenti chiave: l'apertura, un capitolo nuovo, la scena che sale di filtro, una posizione nuova in esplicito,
 * un cambio di posto o di vestiti, o la foto chiesta dal personaggio con l'etichetta.
 */
export const AUTO_GAP = 3;   // risposte minime tra due foto (anche fatte a mano), tranne l'apertura
const RANK = { neutral: 0, sensual: 1, explicit: 2 };
export const autoOn = (story) => story.options?.autoPhoto !== false;

/** Il momento chiave di questa risposta: { why, hint } o null. */
export function keyMoment(story, message, { mode, tag } = {}) {
  if (mode === 'opening') return { why: 'inizio della storia', hint: 'the opening moment of the story: how she appears to the viewer right now' };
  if (mode === 'chapter') return { why: 'capitolo nuovo', hint: '' };
  if (tag) return { why: 'scelta del personaggio', hint: tag };
  let now;
  try { now = media.momentOf(story, message.id); } catch { return null; }
  const last = db.mediaOfStory(story.id).findLast((m) => m.type === 'image' && m.status !== 'error' && m.status !== 'cancelled');
  if (RANK[now.level] > RANK[last?.level || 'neutral']) return { why: now.level === 'explicit' ? 'la scena si accende' : 'la scena si scalda', hint: '' };
  if (now.pose && now.pose !== last?.pose) return { why: 'posizione nuova', hint: '' };
  return null;
}

/** Posto o vestiti diversi davvero (Gemma riscrive le stesse cose con parole diverse: conta quante parole restano). */
const words = (t) => new Set(String(t || '').toLowerCase().match(/[a-z\u00c0-\u024f]{4,}/g) || []);
function differs(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  const shared = [...A].filter((w) => B.has(w)).length;
  return shared / Math.min(A.size, B.size) < 0.34;
}
export const sceneChanged = (prev, next) => !!(prev && next && (differs(prev.place, next.place) || differs(prev.outfit, next.outfit)));

function autoPhoto(story, message, moment) {
  if (!moment || !autoOn(story)) return;
  const ch = challenge.state(story);
  if (ch && ch.interest < challenge.PHOTO_MIN) return;
  const all = db.mediaOfStory(story.id);
  if (all.some((m) => ['engineering', 'queued', 'running'].includes(m.status))) return;
  const replies = db.messages(story.id).filter((m) => m.role === 'assistant').map((m) => m.id);
  const lastAt = all.reduce((n, m) => Math.max(n, replies.indexOf(m.messageId)), -1);
  if (lastAt >= 0 && replies.indexOf(message.id) - lastAt < AUTO_GAP && moment.why !== 'inizio della storia') return;
  media.requestPhoto(story, { hint: moment.hint, messageId: message.id, auto: true, autoWhy: moment.why })
    .catch((e) => console.warn(`[dreamz] foto automatica (${moment.why}): ${e.message}`));
}

/**
 * Ricordo della scena: luogo, vestiti e cosa succede, letti dagli ultimi messaggi (JSON, in inglese).
 * Va nel prompt della storia e nelle foto, così un cambio di posto o di vestiti detto tanti messaggi fa non si perde.
 */
export async function refreshScene(story, { force = false } = {}) {
  const msgs = db.messages(story.id);
  const replies = msgs.filter((m) => m.role === 'assistant').length;
  const prev = story.options?.scene;
  if (!msgs.length || (!force && prev && prev.at >= replies)) return prev || null;
  const character = source.getCharacter(story.characterId);
  if (!character) return prev || null;
  const text = msgs.slice(-8).map((m) => `${m.role === 'user' ? 'USER' : character.name.toUpperCase()}: ${m.content.slice(0, 1500)}`).join('\n\n');
  const out = await llm.withGpu('ricordo della scena', () => llm.complete({
    model: modelOf(story.ownerId), format: 'json', options: { temperature: 0.2 },
    messages: [{ role: 'system', content: scenePrompt({ character, scenario: story.scenario, previous: prev && { place: prev.place, outfit: prev.outfit, activity: prev.activity } }) }, { role: 'user', content: text }],
  }), { priority: 'low' });
  const j = llm.parseJson(out) || {};
  const clip = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const scene = { place: clip(j.place) || prev?.place || '', outfit: clip(j.outfit) || prev?.outfit || '', activity: clip(j.activity) || prev?.activity || '', at: replies };
  db.setOptions(story.id, { scene });
  return scene;
}

/** Sceglie quale versione di una risposta rigenerata tenere (frecce ‹ ›). */
export function pickVariant(story, messageId, index) {
  const m = db.getMessage(story.id, messageId);
  if (!m || !m.variants[index]) throw httpError(404, 'Versione non trovata');
  return db.setMessage(story.id, m.id, m.variants[index]);
}

/** Tre risposte che l'utente potrebbe scrivere. */
export async function suggest(story) {
  const { character } = context(story);
  const history = db.messages(story.id).slice(-8)
    .map((m) => `${m.role === 'user' ? 'USER' : character.name.toUpperCase()}: ${m.content}`).join('\n\n');
  const out = await llm.withGpu('suggerimenti', () => llm.complete({
    model: modelOf(story.ownerId),
    format: 'json',
    options: { temperature: 0.9 },
    messages: [{ role: 'system', content: suggestPrompt({ character, scenario: story.scenario }) }, { role: 'user', content: history || '(the story has just started)' }],
  }));
  const replies = (llm.parseJson(out)?.replies || []).map((r) => String(r).trim().slice(0, 400)).filter(Boolean).slice(0, 3);
  if (!replies.length) throw httpError(502, 'Nessun suggerimento: riprova');
  return replies;
}

/** Scenari su misura per un personaggio, inventati da Gemma e salvati tra i suoi. */
export async function inventScenarios(ownerId, character) {
  const cap = capOf(character);
  const out = await llm.withGpu(`scenari per ${character.name}`, () => llm.complete({
    model: modelOf(ownerId),
    format: 'json',
    options: { temperature: 1 },
    messages: [{ role: 'system', content: scenarioIdeasPrompt({ character, cap }) }, { role: 'user', content: 'Invent the 3 scenarios now.' }],
  }));
  const list = llm.parseJson(out)?.scenarios;
  if (!Array.isArray(list) || !list.length) throw httpError(502, 'Il modello non ha proposto scenari validi: riprova');
  return list.slice(0, 3).map((s) => {
    const n = normalizeScenario({ ...s, level: cap === 'soft' ? 'soft' : s.level, cover: { emoji: s.emoji, colors: palette() } });
    return db.addScenario(ownerId, character.id, 'suggested', n);
  });
}

/** Bozza di scenario da un'idea in una riga: non si salva, l'utente la rilegge e la corregge prima. */
export async function draftScenario(ownerId, character, idea) {
  const cap = capOf(character);
  const out = await llm.withGpu(`scenario per ${character.name}`, () => llm.complete({
    model: modelOf(ownerId),
    format: 'json',
    options: { temperature: 0.8 },
    messages: [{ role: 'system', content: scenarioFromIdeaPrompt({ character, cap, idea }) }, { role: 'user', content: 'Write the scenario now.' }],
  }));
  const s = llm.parseJson(out)?.scenarios?.[0];
  if (!s?.setting) throw httpError(502, 'Il modello non ha scritto uno scenario valido: riprova');
  return normalizeScenario({ ...s, level: cap === 'soft' ? 'soft' : s.level, cover: { emoji: s.emoji, colors: palette() } });
}

// Copertine degli scenari inventati: coppie di colori scuri e accesi, a caso
const PALETTES = [['#2b1640', '#d0578a'], ['#10303a', '#3fa7a0'], ['#3a1c16', '#e0884a'], ['#1b1f3b', '#7d6be0'], ['#33152a', '#e26d6d'], ['#142a1e', '#8fbf5a']];
const palette = () => PALETTES[Math.floor(Math.random() * PALETTES.length)];
