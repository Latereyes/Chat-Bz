import fs from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import config from './config.js';
import * as source from './source.js';

/**
 * Accesso a Dreamz con gli stessi utenti e le stesse password di ChatBz (data/users.json, in sola lettura).
 * Le sessioni sono di Dreamz (cookie e file diversi), così entrare o uscire da un'app non tocca l'altra.
 */
const COOKIE = 'dreamz_sid';
const SESSION_DAYS = 30;

fs.mkdirSync(config.paths.data, { recursive: true });
let sessions = load();

function load() {
  try { return JSON.parse(fs.readFileSync(config.paths.sessions, 'utf8')); } catch { return {}; }
}
function save() {
  fs.writeFileSync(config.paths.sessions + '.tmp', JSON.stringify(sessions, null, 2));
  fs.renameSync(config.paths.sessions + '.tmp', config.paths.sessions);
}

const httpError = (status, message) => Object.assign(new Error(message), { status });
const tokenHash = (t) => createHash('sha256').update(t).digest('hex');

/** Stesso formato di ChatBz: scrypt:salt:hash. */
export function checkPassword(pw, stored) {
  const [, salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const a = scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Come i personaggi chiamano l'utente (profilo di ChatBz). */
export function profile(u) {
  const p = u?.profile || {};
  return {
    name: p.name || u?.displayName || '',
    gender: ['uomo', 'donna', 'altro'].includes(p.gender) ? p.gender : '',
    about: p.about || '',
    look: p.look || '',
  };
}

export const publicUser = (u) => u && ({ id: u.id, username: u.username, displayName: u.displayName, role: u.role, profile: profile(u) });

const failures = new Map();   // ip -> { count, until }
export function login(username, password, ip) {
  const f = failures.get(ip);
  if (f && f.until > Date.now()) throw httpError(429, 'Troppi tentativi, riprova tra un minuto');
  const u = source.users().find((x) => x.username === String(username || '').trim().toLowerCase());
  if (!u || !checkPassword(password, u.passwordHash)) {
    const n = (f?.count || 0) + 1;
    failures.set(ip, n >= 5 ? { count: 0, until: Date.now() + 60_000 } : { count: n, until: 0 });
    throw httpError(401, 'Nome utente o password non corretti');
  }
  if (u.mustChangePassword) throw httpError(403, 'Prima cambia la password in ChatBz (http://localhost:3100), poi entra qui con quella nuova');
  failures.delete(ip);
  const token = randomBytes(32).toString('base64url');
  sessions[tokenHash(token)] = { userId: u.id, expires: Date.now() + SESSION_DAYS * 86400_000 };
  save();
  return { token, user: u };
}

export function logout(token) {
  if (!token) return;
  delete sessions[tokenHash(token)];
  save();
}

function readCookie(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function setCookie(res, token) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}
export function clearCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

/** Popola req.user / req.token. Se in ChatBz la password è stata reimpostata, si esce anche da qui. */
export function session(req, res, next) {
  const token = readCookie(req);
  const s = token && sessions[tokenHash(token)];
  if (s && s.expires > Date.now()) {
    const u = source.getUser(s.userId);
    if (u && !u.mustChangePassword) { req.user = u; req.token = token; }
  } else if (s) {
    delete sessions[tokenHash(token)];
    save();
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Accesso richiesto', code: 'auth_required' });
  next();
}
