import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import config from './config.js';

/**
 * Personaggi e utenti di ChatBz, letti in sola lettura: Dreamz non scrive mai nel database di ChatBz.
 * Il database si rilegge a ogni richiesta, così un personaggio creato o cambiato in ChatBz compare subito.
 */
let db = null;
function open() {
  if (db) return db;
  if (!fs.existsSync(config.paths.chatbzDb)) return null;
  db = new DatabaseSync(config.paths.chatbzDb, { readOnly: true });
  return db;
}

const str = (v, max = 4000) => String(v ?? '').trim().slice(0, max);
const INTIMACY = new Set(['mai', 'confidenza', 'aperta']);

/** Scheda di ChatBz → personaggio di Dreamz (solo i campi che servono qui). */
export function fromCard(row) {
  let card = {};
  try { card = JSON.parse(row.card); } catch {}
  const age = Math.round(Number(card.age) || 0);
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: str(card.name, 60) || 'Senza nome',
    age: age >= 18 ? Math.min(age, 99) : 25,   // solo personaggi adulti, come in ChatBz
    gender: ['donna', 'uomo', 'altro'].includes(card.gender) ? card.gender : 'donna',
    personality: str(card.personality),
    life: str(card.life),
    speech: str(card.speech, 1500),
    boundaries: str(card.boundaries, 1500),
    look: str(card.look, 1500),
    relation: str(card.relation, 30),
    intimacy: INTIMACY.has(card.intimacy) ? card.intimacy : 'confidenza',
    avatar: row.avatar || null,
    updatedAt: row.updated_at,
  };
}

/** Personaggi di un utente, dal più recente. */
export function listCharacters(ownerId) {
  const d = open();
  if (!d) return [];
  return d.prepare('SELECT id, owner_id, card, avatar, updated_at FROM characters WHERE owner_id = ? ORDER BY updated_at DESC')
    .all(ownerId).map(fromCard);
}

export function getCharacter(id) {
  const d = open();
  if (!d) return null;
  const row = d.prepare('SELECT id, owner_id, card, avatar, updated_at FROM characters WHERE id = ?').get(String(id || ''));
  return row ? fromCard(row) : null;
}

/** Scheda completa di ChatBz (aspetto, LoRA, fisico…), per le foto: si normalizza con characters.js di ChatBz. */
export function rawCard(id) {
  const d = open();
  const row = d?.prepare('SELECT card FROM characters WHERE id = ?').get(String(id || ''));
  try { return row ? JSON.parse(row.card) : null; } catch { return null; }
}

/** Modelli scelti in ChatBz per i lavori (es. { explicit: 'Qwen…' }), o {}: Dreamz usa lo stesso per i prompt espliciti. */
export function chatbzModels(ownerId) {
  try { return JSON.parse(open()?.prepare('SELECT models FROM social_settings WHERE owner_id = ?').get(ownerId)?.models || '{}'); } catch { return {}; }
}

/** Percorso su disco dell'avatar (dentro data/media di ChatBz), o null. */
export function avatarPath(character) {
  if (!character?.avatar) return null;
  const base = path.resolve(config.paths.chatbzMedia);
  const file = path.resolve(base, character.avatar);
  return file.startsWith(base + path.sep) && fs.existsSync(file) ? file : null;
}

// ---- Utenti: data/users.json di ChatBz (le password si cambiano lì) ----
let usersCache = { mtime: 0, list: [] };
export function users() {
  try {
    const st = fs.statSync(config.paths.chatbzUsers);
    if (st.mtimeMs !== usersCache.mtime) {
      usersCache = { mtime: st.mtimeMs, list: JSON.parse(fs.readFileSync(config.paths.chatbzUsers, 'utf8')) || [] };
    }
  } catch { usersCache = { mtime: 0, list: [] }; }
  return usersCache.list;
}

export const getUser = (id) => users().find((u) => u.id === id) || null;

/** Chiude il database (per i test). */
export function close() { db?.close(); db = null; }
