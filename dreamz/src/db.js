import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import config from './config.js';
import { normalizeScenario } from './scenarios.js';

/**
 * Database di Dreamz (separato da quello di ChatBz): storie, messaggi, scenari creati, preferenze.
 * I personaggi non si copiano: si leggono da ChatBz con il loro id (src/source.js).
 */
fs.mkdirSync(config.paths.data, { recursive: true });
export const db = new DatabaseSync(config.paths.db);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
  -- Una storia: un personaggio di ChatBz dentro uno scenario (copia dello scenario al momento della scelta)
  CREATE TABLE IF NOT EXISTS stories (
    id           TEXT PRIMARY KEY,
    owner_id     TEXT NOT NULL,
    character_id TEXT NOT NULL,
    scenario     TEXT NOT NULL,           -- JSON
    level        TEXT NOT NULL,           -- soft | hot | explicit
    notes        TEXT NOT NULL DEFAULT '',-- cose da ricordare, scritte dall'utente
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_stories_owner ON stories(owner_id, updated_at);

  -- variants: le risposte rigenerate (si scorrono con le frecce); content è quella scelta
  CREATE TABLE IF NOT EXISTS story_messages (
    id           TEXT PRIMARY KEY,
    story_id     TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    seq          INTEGER NOT NULL,
    role         TEXT NOT NULL,           -- user | assistant
    content      TEXT NOT NULL,
    variants     TEXT NOT NULL DEFAULT '[]',
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_story_msgs ON story_messages(story_id, seq);

  -- Scenari scritti dall'utente o proposti da Gemma (character_id NULL = per tutti i personaggi)
  CREATE TABLE IF NOT EXISTS scenarios (
    id           TEXT PRIMARY KEY,
    owner_id     TEXT NOT NULL,
    character_id TEXT,
    source       TEXT NOT NULL,           -- custom | suggested
    data         TEXT NOT NULL,           -- JSON
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_scenarios_owner ON scenarios(owner_id, created_at);

  -- Foto e video della storia, attaccati a un messaggio del personaggio (riavvolgere li toglie con lui)
  CREATE TABLE IF NOT EXISTS story_media (
    id           TEXT PRIMARY KEY,
    story_id     TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    message_id   TEXT NOT NULL REFERENCES story_messages(id) ON DELETE CASCADE,
    data         TEXT NOT NULL,           -- JSON: tipo, stato, prompt, filtro, file…
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_story_media ON story_media(story_id, created_at);

  CREATE TABLE IF NOT EXISTS settings (
    owner_id     TEXT PRIMARY KEY,
    data         TEXT NOT NULL            -- JSON: { model }
  );
`);

// Colonne aggiunte dopo: options (foto spontanee, capitolo, ricordo della scena)
if (!db.prepare('PRAGMA table_info(stories)').all().some((c) => c.name === 'options')) {
  db.exec("ALTER TABLE stories ADD COLUMN options TEXT NOT NULL DEFAULT '{}'");
}
// Copertine degli scenari: una foto per personaggio e scenario, fatta una volta e riusata
db.exec(`CREATE TABLE IF NOT EXISTS covers (
  owner_id     TEXT NOT NULL,
  character_id TEXT NOT NULL,
  scenario_id  TEXT NOT NULL,
  data         TEXT NOT NULL,           -- JSON: stato, file, prompt, errore
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (owner_id, character_id, scenario_id)
)`);

const q = {
  insertStory: db.prepare('INSERT INTO stories (id, owner_id, character_id, scenario, level, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  story: db.prepare('SELECT * FROM stories WHERE id = ?'),
  storiesOwner: db.prepare('SELECT * FROM stories WHERE owner_id = ? ORDER BY updated_at DESC'),
  touchStory: db.prepare('UPDATE stories SET updated_at = ? WHERE id = ?'),
  updateStory: db.prepare('UPDATE stories SET notes = ?, level = ?, updated_at = ? WHERE id = ?'),
  setOptions: db.prepare('UPDATE stories SET options = ? WHERE id = ?'),
  cover: db.prepare('SELECT * FROM covers WHERE owner_id = ? AND character_id = ? AND scenario_id = ?'),
  coversOf: db.prepare('SELECT * FROM covers WHERE owner_id = ? AND character_id = ?'),
  putCover: db.prepare(`INSERT INTO covers (owner_id, character_id, scenario_id, data, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, character_id, scenario_id) DO UPDATE SET data = excluded.data`),
  deleteCover: db.prepare('DELETE FROM covers WHERE owner_id = ? AND character_id = ? AND scenario_id = ?'),
  mediaOfCharacter: db.prepare(`SELECT m.* FROM story_media m JOIN stories s ON s.id = m.story_id
    WHERE s.owner_id = ? AND s.character_id = ? AND json_extract(m.data, '$.status') = 'done' ORDER BY m.created_at DESC`),
  deleteStory: db.prepare('DELETE FROM stories WHERE id = ?'),
  messages: db.prepare('SELECT * FROM story_messages WHERE story_id = ? ORDER BY seq'),
  lastMessage: db.prepare('SELECT * FROM story_messages WHERE story_id = ? ORDER BY seq DESC LIMIT 1'),
  countMessages: db.prepare('SELECT COUNT(*) AS n FROM story_messages WHERE story_id = ?'),
  message: db.prepare('SELECT * FROM story_messages WHERE id = ? AND story_id = ?'),
  maxSeq: db.prepare('SELECT COALESCE(MAX(seq), -1) AS s FROM story_messages WHERE story_id = ?'),
  insertMessage: db.prepare('INSERT INTO story_messages (id, story_id, seq, role, content, variants, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  updateMessage: db.prepare('UPDATE story_messages SET content = ?, variants = ? WHERE id = ?'),
  deleteFrom: db.prepare('DELETE FROM story_messages WHERE story_id = ? AND seq >= ?'),
  insertScenario: db.prepare('INSERT INTO scenarios (id, owner_id, character_id, source, data, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  scenario: db.prepare('SELECT * FROM scenarios WHERE id = ?'),
  scenariosFor: db.prepare('SELECT * FROM scenarios WHERE owner_id = ? AND (character_id IS NULL OR character_id = ?) ORDER BY created_at DESC'),
  deleteScenario: db.prepare('DELETE FROM scenarios WHERE id = ?'),
  insertMedia: db.prepare('INSERT INTO story_media (id, story_id, message_id, data, created_at) VALUES (?, ?, ?, ?, ?)'),
  updateMedia: db.prepare('UPDATE story_media SET data = ? WHERE id = ?'),
  media: db.prepare('SELECT * FROM story_media WHERE id = ?'),
  mediaOfStory: db.prepare('SELECT * FROM story_media WHERE story_id = ? ORDER BY created_at'),
  mediaFrom: db.prepare(`SELECT m.* FROM story_media m JOIN story_messages s ON s.id = m.message_id WHERE m.story_id = ? AND s.seq >= ?`),
  deleteMedia: db.prepare('DELETE FROM story_media WHERE id = ?'),
  unfinished: db.prepare(`SELECT * FROM story_media WHERE json_extract(data, '$.status') IN ('engineering', 'queued', 'running')`),
  getSettings: db.prepare('SELECT data FROM settings WHERE owner_id = ?'),
  setSettings: db.prepare('INSERT INTO settings (owner_id, data) VALUES (?, ?) ON CONFLICT(owner_id) DO UPDATE SET data = excluded.data'),
};

const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

// ---- Storie ----
const story = (r) => r && ({
  id: r.id, ownerId: r.owner_id, characterId: r.character_id, scenario: json(r.scenario, {}), level: r.level,
  notes: r.notes, options: json(r.options, {}), createdAt: r.created_at, updatedAt: r.updated_at,
});
/** Cambia alcune opzioni della storia (le altre restano). */
export function setOptions(id, patch) {
  const s = getStory(id);
  if (!s) return null;
  const next = { ...s.options, ...patch };
  q.setOptions.run(JSON.stringify(next), id);
  return next;
}

export function createStory(ownerId, characterId, scenario, level) {
  const now = Date.now();
  const id = randomUUID();
  q.insertStory.run(id, ownerId, characterId, JSON.stringify(scenario), level, '', now, now);
  return getStory(id);
}
export const getStory = (id) => story(q.story.get(String(id || '')));
export const listStories = (ownerId) => q.storiesOwner.all(ownerId).map(story);
export function updateStory(s, { notes, level }) {
  q.updateStory.run(notes ?? s.notes, level ?? s.level, Date.now(), s.id);
  return getStory(s.id);
}
export const deleteStory = (id) => q.deleteStory.run(id);
export const countMessages = (id) => q.countMessages.get(id).n;

// ---- Messaggi ----
const message = (r) => r && ({ id: r.id, role: r.role, content: r.content, variants: json(r.variants, []), createdAt: r.created_at });

export const messages = (storyId) => q.messages.all(storyId).map(message);
export const lastMessage = (storyId) => message(q.lastMessage.get(storyId));
export const getMessage = (storyId, id) => message(q.message.get(String(id || ''), storyId));

export function addMessage(storyId, role, content) {
  const now = Date.now();
  const id = randomUUID();
  q.insertMessage.run(id, storyId, q.maxSeq.get(storyId).s + 1, role, content, '[]', now);
  q.touchStory.run(now, storyId);
  return getMessage(storyId, id);
}

/** Nuovo testo per un messaggio (e, se indicate, le versioni da scorrere). */
export function setMessage(storyId, id, content, { variants } = {}) {
  const m = getMessage(storyId, id);
  if (!m) return null;
  q.updateMessage.run(content, JSON.stringify(variants ?? m.variants), id);
  q.touchStory.run(Date.now(), storyId);
  return getMessage(storyId, id);
}

/** Toglie un messaggio e tutti quelli dopo («riavvolgi da qui»). */
export function rewind(storyId, id) {
  const r = q.message.get(String(id || ''), storyId);
  if (!r) return 0;
  return Number(q.deleteFrom.run(storyId, r.seq).changes);
}

// ---- Foto e video ----
const media = (r) => r && ({ ...json(r.data, {}), id: r.id, storyId: r.story_id, messageId: r.message_id, createdAt: r.created_at });

export function addMedia(storyId, messageId, data) {
  const id = randomUUID();
  q.insertMedia.run(id, storyId, messageId, JSON.stringify(data), Date.now());
  return getMedia(id);
}
export const getMedia = (id) => media(q.media.get(String(id || '')));
export const mediaOfStory = (storyId) => q.mediaOfStory.all(storyId).map(media);
/** Salva i campi di un media (se nel frattempo è stato tolto con il suo messaggio, non fa niente). */
export function saveMedia(m) {
  const { id, storyId, messageId, createdAt, ...data } = m;
  q.updateMedia.run(JSON.stringify(data), id);
}
export const deleteMedia = (id) => q.deleteMedia.run(id);
/** Media dei messaggi da quello indicato in poi (per cancellarne i file quando si riavvolge). */
export function mediaFrom(storyId, messageId) {
  const r = q.message.get(String(messageId || ''), storyId);
  return r ? q.mediaFrom.all(storyId, r.seq).map(media) : [];
}
export const unfinishedMedia = () => q.unfinished.all().map(media);
export const mediaOfCharacter = (ownerId, characterId) => q.mediaOfCharacter.all(ownerId, characterId).map(media);

// ---- Copertine ----
const cover = (r) => r && ({ ...json(r.data, {}), ownerId: r.owner_id, characterId: r.character_id, scenarioId: r.scenario_id, createdAt: r.created_at });
export const getCover = (ownerId, characterId, scenarioId) => cover(q.cover.get(ownerId, characterId, String(scenarioId || '')));
export const coversOf = (ownerId, characterId) => q.coversOf.all(ownerId, characterId).map(cover);
export function putCover(ownerId, characterId, scenarioId, data) {
  q.putCover.run(ownerId, characterId, scenarioId, JSON.stringify(data), Date.now());
  return getCover(ownerId, characterId, scenarioId);
}
export const deleteCover = (ownerId, characterId, scenarioId) => q.deleteCover.run(ownerId, characterId, scenarioId);

// ---- Scenari creati ----
const scenario = (r) => r && ({ ...normalizeScenario(json(r.data, {})), id: r.id, source: r.source, characterId: r.character_id, ownerId: r.owner_id });

export function addScenario(ownerId, characterId, source, data) {
  const id = `${source === 'suggested' ? 'sug' : 'my'}-${randomUUID()}`;
  q.insertScenario.run(id, ownerId, characterId || null, source, JSON.stringify(normalizeScenario(data)), Date.now());
  return scenario(q.scenario.get(id));
}
export const getScenario = (id) => scenario(q.scenario.get(String(id || '')));
export const scenariosFor = (ownerId, characterId) => q.scenariosFor.all(ownerId, characterId || '').map(scenario);
export const deleteScenario = (id) => q.deleteScenario.run(id);

// ---- Preferenze ----
export const getSettings = (ownerId) => json(q.getSettings.get(ownerId)?.data, {});
export function setSettings(ownerId, patch) {
  const next = { ...getSettings(ownerId), ...patch };
  q.setSettings.run(ownerId, JSON.stringify(next));
  return next;
}
