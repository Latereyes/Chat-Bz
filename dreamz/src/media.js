import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import config from './config.js';
import * as db from './db.js';
import * as source from './source.js';
import * as llm from './llm.js';
import { profile } from './auth.js';
import { modelOf, refreshScene } from './stories.js';
import * as comfy from '../../src/comfy.js';
import * as ollama from '../../src/ollama.js';
import chatbzConfig from '../../src/config.js';
import { normalizeCard } from '../../src/characters.js';
import { workflows, getWorkflow, buildGraph, dimensions, dimensionsForRatio, frameCount, randomSeed, checkAvailability } from '../../src/workflows.js';
import { engineerPhoto, photoLevel, applyPhotoStack, applySingleFace, faceDenoise, poseOf, bodyLook, LEVEL_LABEL } from '../../src/photo.js';
import { bodyLoras, withDerived, installedLoras, bodyFamily, lenovoLora, comfyLoras } from '../../src/body.js';
import { promptEngineerSystem, characterMediaRequest, cleanPrompt } from '../../src/prompts.js';
import { applyVideoStack, isMinimax, videoNeeds, videoRules, leadPrompt } from '../../src/minimax.js';
import { continueGraph, continueFrames, continueSeconds, continueError, continuePrompt, partLine, CONTINUE_NODES, GUIDE_NODE } from '../../src/videochain.js';

/**
 * Foto e video delle storie, sulla GPU del PC (ComfyUI). Le regole sono quelle di ChatBz, da src/photo.js
 * (filtro, richiesta al prompt engineer, LoRA del personaggio e del corpo, ritocco del volto) e src/minimax.js
 * per i video: qui ci sono solo l'aggancio alla storia, la coda e il salvataggio in data/dreamz/media.
 * Dreamz non importa jobs.js né store.js di ChatBz: aprirebbero il suo database in scrittura.
 *
 * Il filtro segue la scena (parole del messaggio e della risposta), ma non supera l'intensità della storia:
 * Romantica → Normale, Sensuale → al massimo Sensuale, Esplicita → fino a Esplicito.
 */
const CEIL = { soft: 'neutral', hot: 'sensual', explicit: 'explicit' };
const SCENE = { soft: 'none', hot: 'flirt', explicit: 'flirt' };
const RANK = { neutral: 0, sensual: 1, explicit: 2 };
const STORY_LEVEL = { soft: 'Romantica', hot: 'Sensuale', explicit: 'Esplicita' };
const INSTANT = { krea: 'krea2-real', zimage: 'zimage-turbo' };

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });
const jobs = new Map();   // mediaId -> { ctrl, progress, done (promise) }

// ---- Stato: ComfyUI acceso e workflow installati (ricontrollati al massimo ogni 30 s) ----
let checked = { at: 0, comfy: false };
async function refresh(force = false) {
  if (!config.media.enabled) return checked;
  if (!force && Date.now() - checked.at < 30000) return checked;
  const up = await comfy.isUp().catch(() => false);
  if (up) await checkAvailability(comfy.listModels).catch((e) => console.warn(`[dreamz media] workflow: ${e.message}`));
  checked = { at: Date.now(), comfy: up };
  return checked;
}

export async function status() {
  if (!config.media.enabled) return { photo: false, video: false, reason: 'Foto e video sono spenti (DREAMZ_MEDIA=0).' };
  const { comfy: up } = await refresh();
  const photo = up && !!getWorkflow(INSTANT.krea, 'image');
  const video = up && !!getWorkflow(null, 'video', 'img2video');
  return { photo, video, reason: !up ? 'ComfyUI non risponde: foto e video tornano quando è acceso.' : !photo ? 'Nessun workflow per le foto installato su ComfyUI.' : '' };
}

// ---- Il personaggio e la scena, nel formato che vogliono photo.js e prompts.js di ChatBz ----
function cardOf(story) {
  const raw = source.rawCard(story.characterId);
  if (!raw) throw httpError(410, 'Il personaggio di questa storia non c\'è più in ChatBz');
  // il tetto lo decide l'intensità della storia: in Dreamz lo scenario vince sull'intimità della scheda
  // della scheda resta solo chi è: vestiti e posto li decide lo scenario (vedi bodyLook in src/photo.js)
  const card = normalizeCard(raw);
  return { ...card, look: bodyLook(card.look), intimacy: 'aperta' };
}

// il luogo dello scenario non va nella scena: la storia si sposta (prova sul PC 2026-12-09: la storia era in ufficio e
// la foto usciva nel wine bar dello scenario). Luogo, vestiti e cosa succede vengono dal ricordo della scena (stories.js).
const stateOf = (story) => {
  const m = story.options?.scene || {};
  return {
    scene: { presence: 'together', place: m.place || '', activity: m.activity || '', outfit: m.outfit || '', intimacy: SCENE[story.level] || 'none' },
    rel: { trust: 80, affection: 80, attraction: 80, familiarity: 80, tension: 0 },
  };
};

/** Costumi e ambiente dal mondo dello scenario (genere, epoca, luogo), mai i vestiti di tutti i giorni della scheda. */
export const costumeLine = (scenario) => `Her clothes, accessories, hairstyle details and everything around her belong to the world of this story (${clip([scenario.category, scenario.title, scenario.place].filter(Boolean).join(', '), 200)}): dress her as a woman of that world would really dress (era, genre, place), concrete and specific; never everyday modern clothes unless that world has them, and never contradict what the conversation says she is wearing.`;

/** Filtro della scena entro l'intensità della storia; scelto a mano (wanted) se l'utente l'ha indicato. */
export function levelOf(story, card, { userText, reply, wanted, floor }) {
  const max = CEIL[story.level] || 'neutral';
  let lv = RANK[wanted] !== undefined ? { level: wanted, reason: 'scelto da te' } : photoLevel({ card, state: stateOf(story), userText, reply });
  if (floor && RANK[floor] > RANK[lv.level]) lv = { level: floor, reason: 'come la foto di partenza' };
  if (RANK[lv.level] > RANK[max]) lv = { level: max, reason: `intensità della storia: ${STORY_LEVEL[story.level]} (sarebbe ${LEVEL_LABEL[lv.level].toLowerCase()}, ${lv.reason})` };
  return lv;
}

/** Filtro e posa del momento (per le foto automatiche di stories.js): { level, pose }. */
export function momentOf(story, messageId) {
  const card = cardOf(story);
  const { userText, reply } = moment(story, messageId);
  const { level } = levelOf(story, card, { userText, reply });
  return { level, pose: level === 'explicit' ? poseOf([userText, reply]) : null };
}

/** Il punto della storia: messaggi, indice del messaggio a cui si attacca il media, ultimo messaggio tuo e risposta. */
function moment(story, messageId) {
  const messages = db.messages(story.id);
  const idx = messageId ? messages.findIndex((m) => m.id === messageId) : messages.findLastIndex((m) => m.role === 'assistant');
  if (idx < 0) throw httpError(400, 'Aspetta che il personaggio scriva qualcosa');
  const reply = messages[idx].role === 'assistant' ? messages[idx].content : '';
  const userText = messages.slice(0, idx + 1).findLast((m) => m.role === 'user')?.content || '';
  return { messages, idx, message: messages[idx], reply, userText };
}

/** Il modello che in ChatBz scrive i prompt delle foto esplicite (Qwen 27B), se è installato. */
async function explicitModel(ownerId) {
  const name = source.chatbzModels(ownerId).explicit || chatbzConfig.ollama.roles?.explicit;
  if (!name) return null;
  const installed = await llm.listModels().catch(() => []);
  return installed.some((m) => m.name === name) ? name : null;
}
const clip = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

// ---- Foto ----
/**
 * Inquadrature di Dreamz (Andrea, 2026-12-09): lei al centro; tu puoi entrare con una parte del corpo ma mai con il viso,
 * ma più varietà delle foto da chat di ChatBz, che erano quasi sempre selfie o primi piani dal telefono.
 */
// prova sul PC 2026-12-09: con la sola regola Gemma scriveva «wide» ma descriveva lo stesso mezzo busto; ora la regola
// chiede l'inquadratura nella prima frase e il server mette comunque in testa al prompt le parole dell'inquadratura (lead)
const ALONE = 'She is the subject of the photo. The viewer may appear only in part (a hand, an arm, a shoulder, his back or chest at the edge of the frame), and his face is never visible: cropped out, turned away or out of frame. No other people, never a second woman or a second copy of her. Write this framing in the first sentence of the prompt, in plain words, and keep the whole prompt consistent with it (how much of her body is visible, how much of the place).';
// da lontano chi guarda è il fotografo: niente spalle o mani in primo piano (prova sul PC 2026-12-09, sulle piste
// da sci: con la regola «può entrare in parte» spuntava metà della sua faccia sul bordo)
const ALONE_FAR = 'She is the subject of the photo. The viewer took it from a distance and is not in it: no hands, shoulders or anyone in the foreground. No other people near her, never a second woman or a second copy of her. Write this framing in the first sentence of the prompt, in plain words, and keep the whole prompt consistent with it (how much of her body is visible, how much of the place).';
export const SHOTS = {
  pov: { label: 'Il tuo sguardo', lead: ['first-person view, close up', 'first-person view, waist up'],
    text: `Point of view: the viewer's own eyes, close, as if right in front of her (face and shoulders, or waist up); she reacts to the viewer. ${ALONE}` },
  selfie: { label: 'Selfie', lead: ['selfie at arm\'s length', 'mirror selfie'],
    text: `Framing: she takes a selfie for the viewer, at arm's length or in a mirror. ${ALONE}` },
  candid: { label: 'Da qualche passo', lead: ['candid full-body shot from a few meters away', 'candid shot from a few meters away, knees up'],
    text: `Framing: a candid shot taken by the viewer from a few meters away: she is caught in the moment, not posing, often not looking at the camera; full body or knees up, the surroundings clearly visible around her. ${ALONE_FAR}` },
  wide: { label: 'Da lontano', lead: ['wide shot from across the room, full body, she is small in the frame'],
    text: `Framing: a wide shot taken by the viewer from across the place: she is full body and small in the frame (a third of its height or less), and the whole setting is clearly visible around her (the place tells the story). ${ALONE_FAR}` },
  angle: { label: 'Angolo insolito', lead: ['low angle shot from below', 'high angle shot from above', 'shot through a doorway'],
    text: `Framing: taken by the viewer from an unusual angle (from low down, from above, through a doorway, past an object in the foreground), medium or full shot. ${ALONE}` },
};
// in esplicito chi guarda è il partner: qualche parte del suo corpo entra per forza nell'inquadratura (mani, busto, pene)
const ALONE_X = "She is the only person fully in the photo: the viewer (her partner) may appear with the parts of his body that fit the shot (hands, arms, torso, legs, penis), but his face is never visible: cropped out, turned away or hidden; no other people, never a second woman or a second copy of her. Write this framing in the first sentence of the prompt, in plain words, and keep the whole prompt consistent with it.";
/** Regola dell'inquadratura per il filtro della foto. */
export const shotText = (shot, level) => (SHOTS[shot] ? (level === 'explicit' ? SHOTS[shot].text.replace(ALONE, ALONE_X).replace(ALONE_FAR, ALONE_X) : SHOTS[shot].text) : '');

/**
 * Baci e abbracci: con una persona sola in foto, Krea disegnava lei che bacia una copia di sé stessa (partita in Dreamz
 * 2026-12-09). Se il momento è un bacio o un abbraccio la foto è dal tuo sguardo: di te al massimo una spalla o la mascella, mai il viso.
 */
const TOUCH = /\b(?:baci(?!n[oi]\b)\w*|limon\w*|abbracc\w*|stringo\s+a\s+me|kiss\w*|hug\w*|embrac\w*|make\s+out)\b/i;
export const touchMoment = (...texts) => texts.some((t) => TOUCH.test(String(t || '')));
export const TOUCH_HINT = "She kisses or embraces the viewer, a man, her face close to the camera; he appears only in part (a hand on her, a shoulder, his jaw or the back of his head cropped at the edge of the frame), his face never visible; never two women, never her kissing a copy of herself or her reflection.";

/** Mette le parole dell'inquadratura in testa al prompt, dopo la parola chiave della LoRA del personaggio (mai con HMNSFW). */
export function withLead(prompt, shot, trigger) {
  const leads = SHOTS[shot]?.lead;
  if (!leads || /^HMNSFW\b/i.test(prompt)) return prompt;
  const lead = leads[Math.floor(Math.random() * leads.length)];
  if (trigger && prompt.startsWith(`${trigger}, `)) return `${trigger}, ${lead}, ${prompt.slice(trigger.length + 2)}`;
  return `${lead}, ${prompt}`;
}
// «Varia»: un'inquadratura diversa dall'ultima della storia; in esplicito comanda il POV della chat (le indicazioni dell'utente)
const AUTO = ['pov', 'pov', 'candid', 'candid', 'wide', 'angle', 'selfie'];
function pickShot(story, wanted, level, { touch = false } = {}) {
  if (SHOTS[wanted]) return wanted;
  if (touch) return 'pov';
  // partita in Dreamz 2026-12-09: l'angolo insolito ha dato le foto migliori; in esplicito una volta su tre
  if (level === 'explicit') return Math.random() < 1 / 3 ? 'angle' : null;
  const last = db.mediaOfStory(story.id).findLast((m) => m.type === 'image' && m.shot)?.shot;
  const pool = AUTO.filter((k) => k !== last);
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * Foto del personaggio nel momento della storia. hint: cosa vuoi vedere (facoltativo, anche in italiano);
 * level: filtro scelto a mano (neutral|sensual|explicit) o vuoto per deciderlo dalla scena.
 * Risponde subito con il media in preparazione; il resto va avanti in coda.
 */
export async function requestPhoto(story, { hint = '', level, messageId, auto = false, autoWhy = '', shot = '' } = {}) {
  if (!(await status()).photo) throw httpError(503, (await status()).reason || 'Foto non disponibili', 'media_disabled');
  const card = cardOf(story);
  const { message } = moment(story, messageId);
  const w = getWorkflow(INSTANT[card.style] || INSTANT.krea, 'image');
  const aspect = '3:4';
  const md = db.addMedia(story.id, message.id, {
    type: 'image', status: 'engineering', auto: !!auto || undefined, autoWhy: auto ? autoWhy || undefined : undefined, hint: clip(hint, 600), wanted: level || null, wantedShot: SHOTS[shot] ? shot : null, workflow: w.id, aspect, ...dimensions(w, aspect), seed: randomSeed(), prompt: '',
  });
  start(md, () => photoJob(story, md));
  return publicMedia(md);
}

async function photoJob(story, md) {
  const job = jobs.get(md.id);
  // prima il ricordo della scena aggiornato: luogo e vestiti decisi tanti messaggi fa entrano nella foto
  await refreshScene(story).catch((e) => console.warn(`[dreamz] ricordo della scena: ${e.message}`));
  story = db.getStory(story.id) || story;
  const card = cardOf(story);
  const { messages, idx, userText, reply } = moment(story, md.messageId);
  const user = profile(source.getUser(story.ownerId));
  const w = getWorkflow(md.workflow, 'image');
  const forced = levelOf(story, card, { userText: [userText, md.hint].join('\n'), reply, wanted: md.wanted });
  // la trama dello scenario solo all'inizio: dopo portava nelle foto dettagli fissi (il latte di Giorgia in ogni foto)
  const opening = messages.slice(0, idx + 1).filter((m) => m.role === 'assistant').length <= 2;
  const where = clip([story.scenario.place, opening ? story.scenario.setting : ''].filter(Boolean).join(' - '), 400);
  const touch = forced.level !== 'explicit' && touchMoment(md.hint || userText, reply);   // in esplicito la scena a due la regge già la posa
  const description = [md.hint || 'this exact moment of the story, as the viewer sees it right now', touch ? TOUCH_HINT : '', costumeLine(story.scenario), where ? `(where the story started: ${where}; if the conversation has moved somewhere else, the conversation wins)` : ''].filter(Boolean).join(' ');
  const strong = forced.level === 'explicit' ? await explicitModel(story.ownerId) : null;
  const shot = pickShot(story, md.wantedShot, forced.level, { touch });
  const r = await llm.withGpu(`prompt della foto (${card.name})`, () => engineerPhoto({
    workflow: w, card, state: stateOf(story), media: { ...md, description }, messages, idx, userText: md.hint || userText, reply, user,
    model: modelOf(story.ownerId), explicitModel: strong, signal: job.ctrl.signal, level: forced, shot: shotText(shot, forced.level),
  }), { onWait: (t) => { job.wait = t; } });
  Object.assign(md, { prompt: withLead(r.prompt, shot, card.lora?.trigger), level: r.level, levelReason: r.reason, charLora: !!r.charLora, lenovo: r.lenovo, shot: shot || null, pose: r.pose || null, status: 'queued' });
  db.saveMedia(md);
  await render(story, md, card);
}

// ---- Video ----
/**
 * Video dalla foto indicata (sourceId), o dall'ultima foto della storia; se non ce n'è, prima una foto della scena
 * e poi il video che parte da lì. seconds: 5 o 10. Restituisce i media creati.
 */
export async function requestVideo(story, { hint = '', seconds = 5, sourceId } = {}) {
  const st = await status();
  if (!st.video) throw httpError(503, st.reason || 'Video non disponibili: manca il workflow su ComfyUI', 'media_disabled');
  let src = sourceId ? db.getMedia(sourceId) : db.mediaOfStory(story.id).findLast((m) => m.type === 'image' && m.status === 'done');
  if (sourceId && (!src || src.storyId !== story.id || src.type !== 'image')) throw httpError(404, 'Foto non trovata');
  if (src && src.status === 'error') throw httpError(400, 'Quella foto non è riuscita: scegline un\'altra');
  const out = [];
  if (!src) {
    out.push(await requestPhoto(story, { hint: hint ? `still first frame of a short video: ${hint}` : '' }));
    src = db.getMedia(out[0].id);
  }
  const wi = getWorkflow(null, 'video', 'img2video');
  const { seconds: secs, frames } = frameCount(wi, Number(seconds) === 10 ? 10 : 5);
  const md = db.addMedia(story.id, src.messageId, {
    type: 'video', status: 'engineering', hint: clip(hint, 600), workflow: wi.id, sourceId: src.id, seconds: secs, frames,
    aspect: src.aspect, ...dimensionsForRatio(wi, (src.width || 3) / (src.height || 4)), seed: randomSeed(), prompt: '',
  });
  start(md, () => videoJob(story, md));
  out.push(publicMedia(md));
  return out;
}

/**
 * «Continua»: un pezzo nuovo che parte da come finisce il video, incollato in coda (src/videochain.js di ChatBz).
 * Il risultato è un video nuovo, più lungo; quello di partenza resta.
 */
export async function requestContinue(story, videoId, { hint = '', seconds = 5 } = {}) {
  const st = await status();
  if (!st.video) throw httpError(503, st.reason || 'Video non disponibili', 'media_disabled');
  const src = db.getMedia(videoId);
  if (!src || src.storyId !== story.id || src.type !== 'video') throw httpError(404, 'Video non trovato');
  if (src.status !== 'done' && !jobs.has(src.id)) throw httpError(400, 'Quel video non è riuscito');
  const total = src.totalSeconds || src.seconds || 0;
  const secs = continueSeconds(seconds, total);
  if (secs < 2) throw httpError(400, continueError(total));
  const wi = getWorkflow(null, 'video', 'img2video');
  const md = db.addMedia(story.id, src.messageId, {
    type: 'video', mode: 'continue', status: 'engineering', hint: clip(hint, 600), workflow: wi.id, sourceId: src.id,
    seconds: secs, totalSeconds: total + secs, aspect: src.aspect, width: src.width, height: src.height, seed: randomSeed(), prompt: '',
  });
  start(md, () => videoJob(story, md));
  return publicMedia(md);
}

async function videoJob(story, md) {
  const job = jobs.get(md.id);
  const cont = md.mode === 'continue';
  // la foto (o il video) di partenza può essere ancora in coda: si aspetta che finisca
  await jobs.get(md.sourceId)?.done?.catch(() => {});
  const src = db.getMedia(md.sourceId);
  if (!src?.file || src.status !== 'done') throw new Error(cont ? 'Il video di partenza non è riuscito' : 'La foto di partenza non è riuscita');
  const card = cardOf(story);
  const { userText, reply } = moment(story, md.messageId);
  const user = profile(source.getUser(story.ownerId));
  const wi = getWorkflow(md.workflow, 'video', 'img2video');
  const { level, reason } = levelOf(story, card, { userText: [userText, md.hint].join('\n'), reply, floor: src.level });
  const woman = card.gender !== 'uomo';
  const media = { ...md, type: 'video', description: md.hint || (cont ? 'the scene goes on naturally' : 'subtle natural movement, the moment comes alive') };
  const seen = [userText, reply, media.description, src.prompt].filter(Boolean).join('\n');
  const prompt = await llm.withGpu(`prompt del video (${card.name})`, async () => {
    const out = await ollama.chat({
      model: modelOf(story.ownerId), signal: job.ctrl.signal, think: false,
      options: { temperature: level === 'explicit' ? 0.5 : 0.7 },
      messages: [
        { role: 'system', content: promptEngineerSystem(wi) },
        { role: 'user', content: [characterMediaRequest({ card, state: stateOf(story), media, width: md.width, height: md.height, seconds: md.seconds, sourceDescription: cont ? `the video so far: ${src.prompt}` : src.prompt, userText: md.hint || userText, reply, user, level }),
          cont ? partLine(null, md.seconds) : null, videoRules(level, videoNeeds(seen, { level, woman }))].filter(Boolean).join('\n') },
      ],
    });
    const clean = cleanPrompt(out.content || '');
    return (cont ? continuePrompt(clean) : clean) || media.description;
  }, { onWait: (t) => { job.wait = t; } });
  const needs = videoNeeds(`${seen}\n${prompt}`, { level, woman });
  Object.assign(md, { prompt: leadPrompt(prompt, needs), level, levelReason: reason, videoNeeds: needs, sourceFile: src.file, status: 'queued' });
  db.saveMedia(md);
  await render(story, md, card);
}

// ---- Coda e generazione su ComfyUI ----
function start(md, fn, { saveAs = db.saveMedia } = {}) {
  const job = { ctrl: new AbortController(), progress: null, wait: '' };
  jobs.set(md.id, job);
  job.done = fn().then(() => {
    md.status = 'done';
  }).catch((e) => {
    md.status = job.ctrl.signal.aborted ? 'cancelled' : 'error';
    md.error = md.status === 'error' ? String(e.message || e).slice(0, 400) : null;
    if (md.status === 'error') console.error(`[dreamz media ${md.id}]`, e.message);
    throw e;
  }).finally(() => {
    md.finishedAt = Date.now();
    saveAs(md);
    jobs.delete(md.id);
  });
  job.done.catch(() => {});
}

const mediaPath = (file) => path.join(config.paths.media, file);
const faceTools = () => workflows().some((w) => w.available !== false && (w.requires || []).some((r) => r.file === 'bbox/face_yolov8m.pt'));

async function render(story, md, card) {
  const job = jobs.get(md.id);
  await llm.withGpu(md.type === 'video' ? 'video' : 'foto', async () => {
    if (job.ctrl.signal.aborted) throw new Error('Annullato');
    md.status = 'running';
    md.startedAt = Date.now();
    db.saveMedia(md);
    await refresh(true);
    const w = getWorkflow(md.workflow, md.type, md.type === 'video' ? 'img2video' : 'text2img');
    if (!w) throw new Error('Workflow non disponibile su ComfyUI');
    const image = md.sourceFile ? await comfy.uploadImage(await fs.readFile(mediaPath(md.sourceFile)), `dreamz_${path.basename(md.sourceFile)}`) : undefined;
    let guide = false;
    if (md.mode === 'continue') {
      const has = await comfy.hasNodes([...CONTINUE_NODES, GUIDE_NODE]);
      const missing = CONTINUE_NODES.filter((n) => !has[n]);
      if (missing.length) throw new Error(`Per continuare un video serve un ComfyUI più recente (mancano i nodi: ${missing.join(', ')})`);
      guide = !!has[GUIDE_NODE];
      md.frames = continueFrames(md.seconds, guide);
    }
    const run = async (faces) => {
      const graph = md.mode === 'continue'
        ? continueGraph(w, { video: image, prompt: md.prompt, seed: md.seed, seconds: md.seconds, guide })
        : buildGraph(w, { prompt: md.prompt, seed: md.seed, width: md.width, height: md.height, frames: md.frames, image });
      const family = md.type === 'image' ? bodyFamily(graph) : null;
      if (family) {
        const files = await comfyLoras();
        const res = applyPhotoStack(graph, {
          level: md.level || 'neutral', lenovo: md.lenovo ?? null, lenovoFile: md.lenovo ? await lenovoLora(family) : null,
          bodyLoras: await installedLoras(withDerived(bodyLoras(card, family)), family),
          charLoras: md.charLora && card.lora ? [card.lora] : [], prompt: md.prompt, files, stack: true, sampler: true,
        });
        // ritocco del volto con la LoRA del personaggio, come in ChatBz (somiglianza anche da lontano)
        if (faces && family === 'krea2' && md.charLora && card.lora?.file && faceTools()
          && (md.facesFixed = applySingleFace(graph, card, { files, seed: md.seed, prompt: md.prompt, level: md.level }))) {
          res.loras.push({ key: 'face', label: 'volto ritoccato', strength: faceDenoise(md.level) });
        }
        md.stack = res.loras;
        if (res.missing.length) console.warn(`[dreamz foto] LoRA non installate su ComfyUI, salto: ${res.missing.join(', ')}`);
      }
      if (md.type === 'video' && isMinimax(graph)) {
        const res = applyVideoStack(graph, { level: md.level || 'neutral', needs: md.videoNeeds || {}, files: await comfyLoras() });
        md.stack = res.loras;
      }
      return comfy.run(graph, {
        signal: job.ctrl.signal,
        onEvent: (e) => {
          if (e.type === 'progress') job.progress = { value: e.value, max: e.max };
          else if (e.type === 'node') job.phase = e.title;
        },
      });
    };
    let result;
    try {
      result = await run(true);
    } catch (e) {
      // ritocco del volto rifiutato da ComfyUI: si rifà la foto senza, come in ChatBz
      if (!md.facesFixed || job.ctrl.signal.aborted) throw e;
      console.warn(`[dreamz foto] ritocco del volto non riuscito, rifaccio senza: ${e.message}`);
      md.facesFixed = 0;
      result = await run(false);
    }
    const out = result.files.find((f) => /\.(mp4|webm|mov|gif)$/i.test(f.filename)) || result.files[0];
    if (!out) throw new Error('ComfyUI non ha restituito alcun file');
    const buf = await comfy.fetchFile(out);
    const name = `${story.ownerId}/${md.id}${path.extname(out.filename).toLowerCase()}`;
    await fs.mkdir(path.dirname(mediaPath(name)), { recursive: true });
    await fs.writeFile(mediaPath(name), buf);
    md.file = name;
  }, { who: 'comfy', priority: 'normal', onWait: (t) => { job.wait = t; } });
}

// ---- Per le rotte ----
/** Quello che vede il browser: niente percorsi su disco. */
export function publicMedia(m) {
  const job = jobs.get(m.id);
  return {
    id: m.id, messageId: m.messageId, type: m.type, status: m.status, hint: m.hint || '', prompt: m.prompt || '',
    level: m.level || null, levelText: m.level ? `${LEVEL_LABEL[m.level]}${m.levelReason ? ` · ${m.levelReason}` : ''}` : '',
    url: m.file ? `/media/${m.file}` : null, width: m.width, height: m.height, seconds: m.totalSeconds || m.seconds || null, sourceId: m.sourceId || null,
    mode: m.mode || null, auto: !!m.auto, autoWhy: m.autoWhy || '', storyId: m.storyId, shot: m.shot || null, shotText: SHOTS[m.shot]?.label || '',
    error: m.error || null, createdAt: m.createdAt,
    progress: job?.progress || null, phase: job?.phase || '', wait: job?.wait || '',
  };
}

export const listMedia = (storyId) => db.mediaOfStory(storyId).map(publicMedia);

/** Foto e video riusciti di tutte le tue storie con un personaggio (galleria), dal più recente. */
export const characterMedia = (ownerId, characterId) => db.mediaOfCharacter(ownerId, characterId).map(publicMedia);

// ---- Copertine degli scenari ----
/**
 * Una foto del personaggio dentro lo scenario, fatta una volta e poi riusata nella galleria degli scenari.
 * Sempre in filtro Normale: la galleria si guarda anche davanti ad altri.
 */
export async function requestCover(ownerId, character, scenario) {
  if (!(await status()).photo) throw httpError(503, (await status()).reason || 'Foto non disponibili', 'media_disabled');
  const old = db.getCover(ownerId, character.id, scenario.id);
  if (old?.jobId && jobs.has(old.jobId)) return publicCover(old);
  const story = { ownerId, characterId: character.id, level: 'soft', scenario, options: {} };
  const card = cardOf(story);
  const w = getWorkflow(INSTANT[card.style] || INSTANT.krea, 'image');
  const md = { id: `cover-${randomUUID()}`, type: 'image', status: 'engineering', workflow: w.id, aspect: '3:4', ...dimensions(w, '3:4'), seed: randomSeed(), prompt: '' };
  db.putCover(ownerId, character.id, scenario.id, { status: 'engineering', jobId: md.id, file: old?.file || null });
  start(md, async () => {
    const job = jobs.get(md.id);
    const coverShot = Math.random() < 0.5 ? 'wide' : 'candid';
    const description = `the opening moment of this story, ${card.name} alone in the scene: ${clip([scenario.place, scenario.setting].filter(Boolean).join(' - '), 600)} ${costumeLine(scenario)}`;
    const r = await llm.withGpu(`copertina (${card.name})`, () => engineerPhoto({
      workflow: w, card, state: { ...stateOf(story), scene: { ...stateOf(story).scene, place: scenario.place || '' } },
      media: { ...md, description }, user: profile(source.getUser(ownerId)), model: modelOf(ownerId), signal: job.ctrl.signal,
      level: { level: 'neutral', reason: 'copertina' }, shot: SHOTS[coverShot].text,
    }), { priority: 'low', onWait: (t) => { job.wait = t; } });
    Object.assign(md, { prompt: withLead(r.prompt, coverShot, card.lora?.trigger), level: 'neutral', charLora: !!r.charLora, lenovo: r.lenovo, status: 'queued' });
    db.putCover(ownerId, character.id, scenario.id, { status: 'queued', jobId: md.id, file: old?.file || null });
    await render(story, md, card);
  }, { saveAs: (m) => {
    db.putCover(ownerId, character.id, scenario.id, m.status === 'done'
      ? { status: 'done', file: m.file, prompt: m.prompt }
      : { status: m.status, error: m.error, file: old?.file || null });
    if (m.status === 'done' && old?.file && old.file !== m.file) fs.rm(mediaPath(old.file), { force: true }).catch(() => {});
  } });
  return publicCover(db.getCover(ownerId, character.id, scenario.id));
}

export function publicCover(c) {
  if (!c) return null;
  const running = c.jobId && jobs.has(c.jobId);
  // in corso ma senza lavoro (Dreamz riavviato): si mostra la copertina di prima, se c'era
  const status = running ? c.status : ['engineering', 'queued', 'running'].includes(c.status) ? (c.file ? 'done' : 'error') : c.status;
  return { status, url: c.file ? `/media/${c.file}` : null, error: c.error || null };
}

/** Copertine di un personaggio: { scenarioId: { status, url } }. */
export function coversOf(ownerId, characterId) {
  return Object.fromEntries(db.coversOf(ownerId, characterId).map((c) => [c.scenarioId, publicCover(c)]));
}

/** Ferma un media in corso, o toglie uno finito (con il suo file). */
export async function removeMedia(story, id) {
  const m = db.getMedia(id);
  if (!m || m.storyId !== story.id) throw httpError(404, 'Media non trovato');
  const job = jobs.get(m.id);
  if (job) {
    job.ctrl.abort();
    await job.done.catch(() => {});
  }
  await removeFiles([db.getMedia(id) || m]);
  db.deleteMedia(m.id);
  return { ok: true };
}

/** Cancella i file (riavvolgi, storia eliminata) e ferma i lavori ancora in corso. */
export async function removeFiles(list) {
  for (const m of list) {
    jobs.get(m.id)?.ctrl.abort();
    if (m.file) await fs.rm(mediaPath(m.file), { force: true }).catch(() => {});
  }
}

/** Percorso sicuro di un file di un utente, o null. */
export function fileOf(ownerId, name) {
  const base = path.resolve(config.paths.media, ownerId);
  const file = path.resolve(base, String(name || ''));
  return file.startsWith(base + path.sep) ? file : null;
}

/** All'avvio: i lavori rimasti a metà (Dreamz riavviato) diventano interrotti. */
export function recoverInterrupted() {
  for (const m of db.unfinishedMedia()) {
    if (jobs.has(m.id)) continue;
    db.saveMedia({ ...m, status: 'error', error: 'Interrotto (Dreamz riavviato)' });
  }
}
