import * as db from './db.js';
import * as llm from './llm.js';
import { judgePrompt } from './prompt.js';

/**
 * Modalità sfida (idea presa da giochi come Suck Up!, 2026-12-09): il personaggio non dice sempre di sì.
 * Un giudice nascosto (Gemma, JSON) valuta ogni messaggio dell'utente: l'interesse sale o scende, e
 * l'obiettivo del capitolo si raggiunge solo con la mossa giusta e abbastanza interesse. A zero il
 * personaggio se ne va; l'obiettivo dell'ultimo capitolo è il finale conquistato (la storia continua).
 *
 * Il registro sta in options.challenge.log, una voce per messaggio dell'utente: lo stato si ricava da lì,
 * così riavvolgere la storia riporta indietro anche l'interesse.
 */
export const DIFFICULTY = {
  facile: { label: 'Facile', start: 50, up: 1.4, down: 0.7, need: 40, hint: 'Si lascia conquistare in fretta' },
  normale: { label: 'Normale', start: 40, up: 1, down: 1, need: 55, hint: 'Devi meritartela' },
  difficile: { label: 'Difficile', start: 30, up: 0.7, down: 1.3, need: 70, hint: 'Ogni passo falso pesa' },
};
/** Sotto questa soglia il personaggio si sta stancando (si vede nell'interfaccia). */
export const WARN = 20;
/** Le foto spontanee arrivano solo da qui in su. */
export const PHOTO_MIN = 60;

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
export const fill = (text, character) => String(text || '').replaceAll('{name}', String(character?.name || '').split(/\s+/)[0] || 'lei');

/** Nuova sfida (o null per spegnerla). */
export function initial(difficulty) {
  return DIFFICULTY[difficulty] ? { difficulty, log: [] } : null;
}

/** Stato della sfida per questa storia, o null se la storia è libera. */
export function state(story, messages = db.messages(story.id)) {
  const c = story.options?.challenge;
  if (!c) return null;
  const d = DIFFICULTY[c.difficulty] || DIFFICULTY.normale;
  const ids = new Set(messages.map((m) => m.id));
  const log = (c.log || []).filter((e) => ids.has(e.u));
  const last = log.at(-1);
  const chapter = story.options.chapter || 0;
  return {
    difficulty: DIFFICULTY[c.difficulty] ? c.difficulty : 'normale',
    interest: last ? last.interest : d.start,
    need: d.need,
    met: log.some((e) => e.chapter === chapter && e.met),
    won: log.some((e) => e.end === 'win'),
    lost: last?.end === 'lose',
    last: last || null,
    log,
  };
}

/** Quello che vede il browser (senza il registro). */
export function publicState(story, character) {
  const s = state(story);
  if (!s) return null;
  const ch = story.scenario.chapters?.[story.options.chapter || 0];
  const { log, last, ...rest } = s;
  return { ...rest, label: DIFFICULTY[s.difficulty].label, warn: s.interest <= WARN, objective: ch?.objective ? fill(ch.objective, character) : '',
    last: last && { delta: last.delta, why: last.why, near: !!last.near, met: last.met } };
}

/**
 * Il giudice: valuta il messaggio nuovo dell'utente (l'ultimo della cronologia) e scrive la voce nel registro.
 * Restituisce la voce: { delta, why, interest, met, near, end }.
 */
export async function judge(story, { character, history, model }) {
  const st = state(story, history);
  const d = DIFFICULTY[st.difficulty];
  const user = history.at(-1);
  const chapters = story.scenario.chapters || [];
  const chapter = story.options.chapter || 0;
  const objective = !st.met && chapters[chapter]?.objective ? fill(chapters[chapter].objective, character) : '';
  const name = character.name.toUpperCase();
  const text = `${history.slice(-7, -1).map((m) => `${m.role === 'user' ? 'USER' : name}: ${m.content.slice(0, 1200)}`).join('\n\n')}\n\n>>> USER'S NEW MESSAGE: ${user.content.slice(0, 2000)}`;
  const out = await llm.withGpu('giudice della sfida', () => llm.complete({
    model, format: 'json', options: { temperature: 0.2 },
    messages: [{ role: 'system', content: judgePrompt({ character, scenario: story.scenario, objective, interest: st.interest, difficulty: st.difficulty }) }, { role: 'user', content: text }],
  }));
  const j = llm.parseJson(out) || {};
  let delta = clamp(Math.round(Number(j.delta) || 0), -10, 10);
  delta = Math.round(delta * (delta > 0 ? d.up : d.down));
  const interest = clamp(st.interest + delta, 0, 100);
  const claims = !!objective && j.objective_met === true;
  const met = claims && interest >= d.need;
  const end = interest <= 0 ? 'lose' : met && chapter === chapters.length - 1 && !st.won ? 'win' : null;
  const entry = { u: user.id, chapter, delta, why: String(j.why || '').replace(/\s+/g, ' ').trim().slice(0, 80), interest, met, near: claims && !met, end };
  db.setOptions(story.id, { challenge: { ...story.options.challenge, log: [...st.log.filter((e) => e.u !== user.id), entry] } });
  return entry;
}

/** La voce del registro per un messaggio dell'utente (per rigenerare la risposta con lo stesso esito). */
export const entryFor = (story, userMessageId) => state(story)?.log.find((e) => e.u === userMessageId) || null;
