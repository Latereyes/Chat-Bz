import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/**
 * Dreamz da capo a fondo, senza GPU: dati di ChatBz finti in una cartella temporanea e un finto Ollama
 * che risponde in streaming. Il database di ChatBz non deve mai cambiare.
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dreamz-'));
const chatbzData = path.join(tmp, 'chatbz');
fs.mkdirSync(path.join(chatbzData, 'media', 'u1'), { recursive: true });

const hash = (pw) => { const salt = randomBytes(16); return `scrypt:${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`; };
fs.writeFileSync(path.join(chatbzData, 'users.json'), JSON.stringify([
  { id: 'u1', username: 'andrea', displayName: 'Andrea', role: 'admin', passwordHash: hash('segreta1'), mustChangePassword: false, profile: { name: 'Andrea', gender: 'uomo' } },
  { id: 'u2', username: 'nuovo', displayName: 'Nuovo', role: 'user', passwordHash: hash('1234'), mustChangePassword: true },
]));
fs.writeFileSync(path.join(chatbzData, 'media', 'u1', 'ava.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
{
  const d = new DatabaseSync(path.join(chatbzData, 'chatbz.sqlite'));
  d.exec('CREATE TABLE characters (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, card TEXT NOT NULL, avatar TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)');
  const ins = d.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?, ?)');
  ins.run('char-giulia-0001', 'u1', JSON.stringify({ name: 'Giulia', age: 27, gender: 'donna', personality: 'Ironica e veloce. Tiene alla sua indipendenza.', intimacy: 'aperta', look: 'Italian woman' }), 'u1/ava.png', 1, 2);
  ins.run('char-sam-000002', 'u1', JSON.stringify({ name: 'Sam', age: 29, gender: 'altro', personality: 'Gentile, sognatrice.', intimacy: 'mai' }), null, 1, 1);
  ins.run('char-other-0003', 'u2', JSON.stringify({ name: 'Altro', age: 30 }), null, 1, 1);
  d.close();
}
const chatbzBytes = () => fs.readFileSync(path.join(chatbzData, 'chatbz.sqlite'));
const before0 = chatbzBytes();

// Finto Ollama: ricorda le richieste e risponde a pezzi
const seen = [];
const ollama = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const j = body ? JSON.parse(body) : {};
    if (req.url === '/api/version') return res.end('{"version":"0"}');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'gemma4-12b-uncensored:latest', details: {} }, { name: 'qwen3.8-coder:latest' }] }));
    if (req.url !== '/api/chat') { res.statusCode = 404; return res.end('{}'); }
    seen.push(j);
    const sys = j.messages[0].content;
    if (j.format === 'json') {
      // giudice della sfida: «WIN» raggiunge l'obiettivo, «BOOM» è un disastro
      const said = String(j.messages.at(-1)?.content || '');
      const content = sys.includes('hidden referee') ? JSON.stringify(said.includes('WIN') ? { delta: 10, why: 'mossa perfetta', objective_met: true } : said.includes('BOOM') ? { delta: -10, why: 'pessima idea', objective_met: false } : { delta: 2, why: 'ok', objective_met: false })
        : sys.includes('You design roleplay scenarios')
        ? JSON.stringify({ scenarios: [{ title: 'Festival', tagline: 'Fango e musica.', category: 'Avventura', level: 'explicit', relation: 'amici', place: 'un festival', setting: 'A summer festival.', charRole: 'You are...', userRole: 'The user is...', emoji: '🎪' }] })
        : JSON.stringify({ replies: ['*sorrido* ciao', 'Dimmi tutto', 'E adesso?'] });
      return res.end(JSON.stringify({ message: { content }, done: true }));
    }
    const words = ['Giulia: *si', ' sistema i capelli*', ' Ciao, finalmente.'];
    res.setHeader('Content-Type', 'application/x-ndjson');
    for (const w of words) res.write(JSON.stringify({ message: { content: w }, done: false }) + '\n');
    res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
  });
});

let base;
let server;
let cookie = '';
before(async () => {
  await new Promise((r) => ollama.listen(0, '127.0.0.1', r));
  process.env.CHATBZ_DATA_DIR = chatbzData;
  process.env.DREAMZ_DATA_DIR = path.join(tmp, 'dreamz');
  process.env.OLLAMA_URL = `http://127.0.0.1:${ollama.address().port}`;
  process.env.GPU_ARBITER = '0';
  process.env.COMFY_URL = 'http://127.0.0.1:9';   // nessun ComfyUI: i test non toccano mai la GPU vera
  const { app } = await import('../server.js');
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); ollama.close(); });

async function call(p, { method = 'GET', body } = {}) {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
  return { status: res.status, data };
}

test('scenari: lo scenario vince sulla scheda, anche sull\'intimità', async () => {
  const { effectiveLevel, CATALOG, normalizeScenario } = await import('../src/scenarios.js');
  assert.equal(effectiveLevel('explicit', { intimacy: 'mai' }), 'explicit');
  assert.equal(effectiveLevel('explicit', { intimacy: 'aperta' }), 'explicit');
  assert.equal(effectiveLevel('boh', { intimacy: 'aperta' }), 'hot');
  assert.equal(new Set(CATALOG.map((s) => s.id)).size, CATALOG.length);
  for (const s of CATALOG) assert.deepEqual(normalizeScenario(s).setting, s.setting);
  assert.equal(normalizeScenario({ cover: { colors: ['red', 'x'] } }).cover.colors.length, 2);
});

test('prompt: scenario, intensità e cronologia tagliata dal fondo', async () => {
  const { systemPrompt, buildMessages, cleanReply, takePhotoTag } = await import('../src/prompt.js');
  const sys = systemPrompt({ character: { name: 'Sam', age: 29, gender: 'altro', personality: 'x', intimacy: 'mai' }, scenario: { title: 'Treno', setting: 'A night train.', relation: 'sconosciuti' }, level: 'soft', user: { name: 'Andrea', gender: 'uomo' }, options: { autoPhoto: false } });
  assert.match(sys, /A night train\./);
  assert.match(sys, /Intensity: romantic/);
  assert.match(sys, /Andrea is a man/);
  assert.match(sys, /Never say you are sending a photo/);
  assert.doesNotMatch(sys, /Chapter/);
  // foto spontanee, capitolo in corso e ricordo della scena
  const scenario = { title: 'Treno', setting: 'A night train.', relation: 'sconosciuti', chapters: [{ title: 'Il viaggio', goal: 'Meet.' }, { title: 'La notte', goal: 'Get close.' }] };
  const sys2 = systemPrompt({ character: { name: 'Sam', age: 29, gender: 'altro', personality: 'x' }, scenario, level: 'hot', user: {}, options: { autoPhoto: true, chapter: 1, scene: { place: 'the dining car', outfit: 'a red dress' } } });
  assert.match(sys2, /\[photo: /);
  assert.match(sys2, /Chapter 2 of 2: La notte\nGet close\./);
  assert.match(sys2, /last chapter/);
  assert.match(sys2, /Place: the dining car/);
  assert.match(sys2, /wearing: a red dress/);
  assert.match(sys, /Before every reply/);
  assert.match(sys, /neutral, the same way every time/);
  assert.deepEqual(takePhotoTag('*sorride* Guarda qui.\n[photo: a selfie on the train]'), { text: '*sorride* Guarda qui.', photo: 'a selfie on the train' });
  assert.deepEqual(takePhotoTag('niente foto'), { text: 'niente foto', photo: null });
  const history = [{ role: 'assistant', content: 'apertura' }, ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i} `.repeat(50) }))];
  const msgs = buildMessages({ system: 'S', history, budget: 1000 });
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs[1].content, 'apertura');
  assert.match(msgs[2].content, /not shown/);
  assert.match(msgs.at(-1).content, /m19/);
  assert.ok(msgs.length < history.length);
  assert.equal(cleanReply('**Giulia:** *ride* ciao ((nota))', 'Giulia Ferraris'), '*ride* ciao');
  assert.equal(cleanReply('*sbadiglia* Che notte.\n\n[Chapter 2: Sotto le stelle]', 'Giulia'), '*sbadiglia* Che notte.');
});

test('accesso con gli utenti di ChatBz', async () => {
  assert.equal((await call('/api/characters')).status, 401);
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { username: 'andrea', password: 'sbagliata' } })).status, 401);
  const nuovo = await call('/api/auth/login', { method: 'POST', body: { username: 'nuovo', password: '1234' } });
  assert.equal(nuovo.status, 403);
  assert.match(nuovo.data.error, /ChatBz/);
  const ok = await call('/api/auth/login', { method: 'POST', body: { username: 'Andrea', password: 'segreta1' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.profile.name, 'Andrea');
});

test('galleria: solo i propri personaggi, con avatar', async () => {
  const { data } = await call('/api/characters');
  assert.deepEqual(data.map((c) => c.name).sort(), ['Giulia', 'Sam']);
  const giulia = data.find((c) => c.name === 'Giulia');
  assert.equal(giulia.tagline, 'Ironica e veloce.');
  const img = await fetch(base + giulia.avatarUrl, { headers: { cookie } });
  assert.equal(img.status, 200);
  assert.equal((await call('/api/characters/char-other-0003')).status, 404);
  const sam = await call('/api/characters/char-sam-000002');
  assert.equal(sam.data.character.cap, 'explicit');   // intimità «mai» nella scheda, ma qui vince lo scenario
  assert.ok(sam.data.scenarios.some((s) => s.level === 'explicit'));
});

test('storia: apertura, risposta in streaming, rigenera, continua, riavvolgi', async () => {
  const created = await call('/api/stories', { method: 'POST', body: { characterId: 'char-giulia-0001', scenarioId: 'ufficio-tardi', level: 'explicit' } });
  assert.equal(created.status, 200);
  const id = created.data.id;
  assert.equal(created.data.level, 'explicit');

  const open = await call(`/api/stories/${id}/opening`, { method: 'POST' });
  assert.deepEqual(open.data.map((e) => e.type), ['text', 'text', 'text', 'done']);
  assert.equal(open.data.at(-1).message.content, '*si sistema i capelli* Ciao, finalmente.');   // nome in testa tolto
  assert.match(seen.at(-1).messages[0].content, /Straordinari/);
  assert.match(seen.at(-1).messages[0].content, /Intensity: explicit/);
  assert.equal((await call(`/api/stories/${id}/opening`, { method: 'POST' })).status, 400);

  const reply = await call(`/api/stories/${id}/messages`, { method: 'POST', body: { content: '*mi siedo accanto a te*' } });
  assert.equal(reply.data[0].type, 'user');
  assert.equal(reply.data.at(-1).type, 'done');
  assert.deepEqual(seen.at(-1).messages.slice(1).map((m) => m.role), ['assistant', 'user']);

  const regen = await call(`/api/stories/${id}/regenerate`, { method: 'POST' });
  assert.equal(regen.data.at(-1).message.variants.length, 2);
  const cont = await call(`/api/stories/${id}/continue`, { method: 'POST' });
  assert.match(seen.at(-1).messages.at(-1).content, /Continue the scene/);
  assert.equal(cont.data.at(-1).type, 'done');

  let story = (await call(`/api/stories/${id}`)).data;
  assert.equal(story.messages.length, 4);
  const pick = await call(`/api/stories/${id}/messages/${story.messages[2].id}/variant`, { method: 'POST', body: { index: 0 } });
  assert.equal(pick.status, 200);
  await call(`/api/stories/${id}/messages/${story.messages[1].id}`, { method: 'DELETE' });
  story = (await call(`/api/stories/${id}`)).data;
  assert.equal(story.messages.length, 1);

  const notes = await call(`/api/stories/${id}`, { method: 'PATCH', body: { notes: 'Si chiama Luca il capo', level: 'soft' } });
  assert.equal(notes.data.level, 'soft');
  await call(`/api/stories/${id}/continue`, { method: 'POST' });
  assert.match(seen.at(-1).messages[0].content, /Si chiama Luca il capo/);

  const list = (await call('/api/stories')).data;
  assert.equal(list[0].id, id);
  assert.equal(list[0].scenario.title, 'Straordinari');
});

test('capitoli e foto spontanee', async () => {
  const s = (await call('/api/stories', { method: 'POST', body: { characterId: 'char-giulia-0001', scenarioId: 'treno-notte', level: 'hot' } })).data;
  await call(`/api/stories/${s.id}/opening`, { method: 'POST' });
  let story = (await call(`/api/stories/${s.id}`)).data;
  assert.equal(story.scenario.chapters.length, 3);
  assert.equal(story.options.chapter, 0);
  assert.match(seen.at(-1).messages[0].content, /Chapter 1 of 3/);
  const next = await call(`/api/stories/${s.id}/chapter`, { method: 'POST' });
  assert.equal(next.data.at(-1).type, 'done');
  assert.match(seen.at(-1).messages[0].content, /Chapter 2 of 3/);
  assert.match(seen.at(-1).messages.at(-1).content, /next chapter/);
  await call(`/api/stories/${s.id}/chapter`, { method: 'POST' });
  assert.equal((await call(`/api/stories/${s.id}/chapter`, { method: 'POST' })).status, 400);   // già all'ultimo
  const on = await call(`/api/stories/${s.id}`, { method: 'PATCH', body: { autoPhoto: true } });
  assert.equal(on.data.options.autoPhoto, true);
  await call(`/api/stories/${s.id}/continue`, { method: 'POST' });
  assert.match(seen.at(-1).messages[0].content, /\[photo: /);
  story = (await call(`/api/stories/${s.id}`)).data;
  assert.equal(story.options.chapter, 2);
  assert.ok(story.scenario.chapters.every((c) => c.title && c.goal));
});

test('modalità sfida: interesse, obiettivo, finale e riprova', async () => {
  const lines = async (r) => r.data;
  // facile: si parte da 50, «WIN» vale +14 e raggiunge l'obiettivo
  const s = (await call('/api/stories', { method: 'POST', body: { characterId: 'char-giulia-0001', scenarioId: 'treno-notte', level: 'hot', challenge: 'facile' } })).data;
  assert.equal(s.ending, 'playing');
  await call(`/api/stories/${s.id}/opening`, { method: 'POST' });
  let st = (await call(`/api/stories/${s.id}`)).data;
  assert.equal(st.options.challenge.interest, 50);
  assert.match(st.options.challenge.objective, /Scopri perché Giulia va davvero a Parigi/);
  assert.match(seen.at(-1).messages[0].content, /not easy to win over/);
  assert.equal((await call(`/api/stories/${s.id}/chapter`, { method: 'POST' })).status, 400);   // obiettivo non ancora raggiunto
  const judged = seen.length;
  const win = await lines(await call(`/api/stories/${s.id}/messages`, { method: 'POST', body: { content: 'WIN *ti racconto un segreto*' } }));
  const v = win.find((e) => e.type === 'challenge').verdict;
  assert.deepEqual([v.delta, v.interest, v.met], [14, 64, true]);
  assert.match(seen.at(-1).messages.at(-1).content, /just earned this/);
  assert.equal(seen.length, judged + 2);   // giudice + risposta
  await call(`/api/stories/${s.id}/regenerate`, { method: 'POST' });
  assert.equal(seen.length, judged + 3);   // rigenerare non chiama di nuovo il giudice
  assert.match(seen.at(-1).messages.at(-1).content, /just earned this/);
  st = (await call(`/api/stories/${s.id}`)).data;
  assert.equal(st.options.challenge.met, true);
  const next = await call(`/api/stories/${s.id}/chapter`, { method: 'POST' });
  assert.equal(next.data.at(-1).type, 'done');
  st = (await call(`/api/stories/${s.id}`)).data;
  assert.equal(st.options.challenge.met, false);   // capitolo nuovo, obiettivo nuovo
  assert.match(st.options.challenge.objective, /passare la notte/);

  // difficile: si parte da 30, «BOOM» vale -13; a zero se ne va
  const h = (await call('/api/stories', { method: 'POST', body: { characterId: 'char-giulia-0001', scenarioId: 'treno-notte', level: 'hot', challenge: 'difficile' } })).data;
  await call(`/api/stories/${h.id}/opening`, { method: 'POST' });
  for (const n of [17, 4, 0]) {
    const r = await call(`/api/stories/${h.id}/messages`, { method: 'POST', body: { content: 'BOOM' } });
    assert.equal(r.data.find((e) => e.type === 'challenge').verdict.interest, n);
  }
  assert.match(seen.at(-1).messages.at(-1).content, /had enough/);
  st = (await call(`/api/stories/${h.id}`)).data;
  assert.equal(st.options.challenge.lost, true);
  assert.equal(st.ending, 'lose');
  const blocked = await call(`/api/stories/${h.id}/messages`, { method: 'POST', body: { content: 'ciao' } });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /riavvolgi/);
  st = (await call(`/api/stories/${h.id}`)).data;
  const lastUser = st.messages.findLast((m) => m.role === 'user' && m.content === 'BOOM');
  await call(`/api/stories/${h.id}/messages/${lastUser.id}`, { method: 'DELETE' });
  st = (await call(`/api/stories/${h.id}`)).data;
  assert.equal(st.options.challenge.lost, false);   // riprova: l'interesse torna com'era
  assert.equal(st.options.challenge.interest, 4);
  assert.equal(st.options.challenge.warn, true);
  // spegnerla
  const off = await call(`/api/stories/${h.id}`, { method: 'PATCH', body: { challenge: null } });
  assert.equal(off.data.options.challenge, null);
});

test('l\'intensità scelta per la storia vale anche oltre la scheda', async () => {
  const s = await call('/api/stories', { method: 'POST', body: { characterId: 'char-sam-000002', scenarioId: 'domenica', level: 'explicit' } });
  assert.equal(s.data.level, 'explicit');
  const other = await call('/api/stories', { method: 'POST', body: { characterId: 'char-other-0003', scenarioId: 'domenica' } });
  assert.equal(other.status, 404);
});

test('scenari tuoi e su misura, suggerimenti', async () => {
  const mine = await call('/api/scenarios', { method: 'POST', body: { characterId: 'char-giulia-0001', title: 'Lezione di guida', setting: 'Parcheggio vuoto.', level: 'hot' } });
  assert.equal(mine.data.source, 'custom');
  const invented = await call('/api/characters/char-sam-000002/scenarios/invent', { method: 'POST' });
  assert.equal(invented.data[0].title, 'Festival');
  assert.equal(invented.data[0].level, 'explicit');   // Sam: intimità chiusa nella scheda, ma vince lo scenario
  const page = (await call('/api/characters/char-giulia-0001')).data;
  assert.ok(page.scenarios.some((s) => s.title === 'Lezione di guida'));
  assert.ok(!page.scenarios.some((s) => s.title === 'Festival'));   // inventato per Sam, non per Giulia
  const story = (await call('/api/stories', { method: 'POST', body: { characterId: 'char-giulia-0001', scenarioId: mine.data.id } })).data;
  const sug = await call(`/api/stories/${story.id}/suggest`, { method: 'POST' });
  assert.equal(sug.data.replies.length, 3);
  assert.equal((await call(`/api/scenarios/${mine.data.id}`, { method: 'DELETE' })).status, 200);
  // da un'idea in una riga: bozza completa, non salvata
  const draft = await call('/api/characters/char-giulia-0001/scenarios/draft', { method: 'POST', body: { idea: 'bloccati in ascensore a Natale' } });
  assert.equal(draft.status, 200);
  assert.equal(draft.data.title, 'Festival');
  assert.match(seen.at(-1).messages[0].content, /USER'S IDEA: "bloccati in ascensore a Natale"/);
  assert.match(seen.at(-1).messages[0].content, /exactly one scenario/);
  assert.ok(!(await call('/api/characters/char-giulia-0001')).data.scenarios.some((s) => s.title === 'Festival'));
  assert.equal((await call('/api/characters/char-giulia-0001/scenarios/draft', { method: 'POST', body: { idea: '' } })).status, 400);
  const saved = await call('/api/scenarios', { method: 'POST', body: { ...draft.data, characterId: 'char-giulia-0001', chapters: [{ title: 'Uno', goal: 'Meet.', objective: 'Fai ridere {name}' }] } });
  assert.equal(saved.data.chapters[0], 'Uno');
});

test('senza ComfyUI: foto e video non disponibili e nessuna chiamata alla GPU', async () => {
  const story = (await call('/api/stories')).data[0];
  const photo = await call(`/api/stories/${story.id}/photo`, { method: 'POST' });
  assert.equal(photo.status, 503);
  assert.equal(photo.data.code, 'media_disabled');
  assert.match(photo.data.error, /ComfyUI/);
  const meta = (await call('/api/meta')).data.media;
  assert.equal(meta.photo, false);
  assert.equal(meta.video, false);
  assert.deepEqual((await call(`/api/stories/${story.id}`)).data.media, []);
  const models = (await call('/api/models')).data.models.map((m) => m.name);
  assert.deepEqual(models, ['gemma4-12b-uncensored:latest']);   // Qwen Coder nascosto
  assert.equal((await call('/media/u1/..%2F..%2Fchatbz%2Fchatbz.sqlite')).status, 404);
});

test('filtro delle foto: segue la scena, mai oltre l’intensità della storia', async () => {
  const { levelOf } = await import('../src/media.js');
  const card = { name: 'Giulia', gender: 'donna', intimacy: 'aperta' };
  const story = (level) => ({ level, scenario: { place: 'un bar' } });
  const naked = { userText: 'mandami una foto nuda', reply: '' };
  assert.equal(levelOf(story('soft'), card, naked).level, 'neutral');
  assert.match(levelOf(story('soft'), card, naked).reason, /intensità della storia/);
  assert.equal(levelOf(story('hot'), card, naked).level, 'sensual');
  assert.equal(levelOf(story('hot'), card, { userText: 'ciao' }).level, 'sensual');   // scena di flirt
  assert.equal(levelOf(story('explicit'), card, naked).level, 'explicit');
  assert.equal(levelOf(story('explicit'), card, { userText: 'ciao' }).level, 'sensual');
  assert.equal(levelOf(story('hot'), card, { wanted: 'explicit' }).level, 'sensual');
  assert.equal(levelOf(story('explicit'), card, { wanted: 'neutral' }).level, 'neutral');
  assert.equal(levelOf(story('explicit'), card, { userText: 'ciao', floor: 'explicit' }).level, 'explicit');
});

test('inquadrature: lei sola, mai chi guarda, e senza scelta tutto come in ChatBz', async () => {
  const { photoRequest } = await import('../../src/photo.js');
  const { SHOTS } = await import('../src/media.js');
  const base = { card: { name: 'Giulia', gender: 'donna', age: 30, look: 'brown hair' }, state: { scene: { presence: 'together' } }, media: { description: 'x', width: 768, height: 1024 }, level: 'neutral' };
  const wide = photoRequest({ ...base, shot: SHOTS.wide.text });
  assert.match(wide, /wide shot/);
  assert.match(wide, /is not in it/);
  assert.match(SHOTS.pov.text, /his face is never visible/);
  assert.doesNotMatch(wide, /taken a moment ago with a phone/);
  assert.match(photoRequest(base), /taken a moment ago with a phone/);
  const { withLead } = await import('../src/media.js');
  assert.equal(withLead('G1ul1a, A photo of her.', 'wide', 'G1ul1a'), 'G1ul1a, wide shot from across the room, full body, she is small in the frame, A photo of her.');
  assert.equal(withLead('HMNSFW cowgirl, x', 'wide', 'G1ul1a'), 'HMNSFW cowgirl, x');
  assert.equal(withLead('A photo.', null, 'G1ul1a'), 'A photo.');
});

test('il database di ChatBz resta com\'era', () => {
  assert.ok(chatbzBytes().equals(before0));
});

test('foto: baci con una persona sola dal tuo sguardo; inquadrature in esplicito con il partner; momenti chiave', async () => {
  const { touchMoment, shotText } = await import('../src/media.js');
  const { sceneChanged } = await import('../src/stories.js');
  assert.equal(touchMoment('*ti bacio*'), true);
  assert.equal(touchMoment('le mani sul bacino'), false);
  assert.equal(touchMoment('ciao', 'She hugs you tight'), true);
  assert.match(shotText('angle', 'neutral'), /never a second woman/);
  assert.match(shotText('angle', 'explicit'), /parts of his body that fit the shot/);
  assert.match(shotText('angle', 'explicit'), /his face is never visible/);
  assert.equal(shotText(null, 'explicit'), '');
  assert.equal(sceneChanged({ place: 'near the fireplace in the tavern', outfit: 'a silk blouse' }, { place: 'by the tavern fireplace', outfit: 'silk blouse, open' }), false);
  assert.equal(sceneChanged({ place: 'near the fireplace in the tavern', outfit: 'a silk blouse' }, { place: 'her bedroom upstairs', outfit: 'a silk blouse' }), true);
  assert.equal(sceneChanged(null, { place: 'x' }), false);
});

test('costumi dallo scenario: della scheda restano viso e corpo, i vestiti li decide il mondo della storia', async () => {
  const { bodyLook } = await import('../../src/photo.js');
  const { scenePrompt, systemPrompt } = await import('../src/prompt.js');
  const { costumeLine } = await import('../src/media.js');
  const look = 'A candid phone selfie of a 26-year-old East Asian woman with a heart-shaped face. She has thick black hair in a low ponytail. She is wearing a cozy, oversized grey sweater. She is sitting at a cluttered desk in her apartment. The shot is a bit informal.';
  assert.equal(bodyLook(look), 'A 26-year-old East Asian woman with a heart-shaped face. She has thick black hair in a low ponytail.');
  assert.equal(bodyLook('Italian man, 34, short dark beard, light skin. Usually wears an apron.'), 'Italian man, 34, short dark beard, light skin.');
  const scenario = { title: 'Sospiri nello Spazio', category: 'Sci-fi', place: 'Luxury spaceship suite', setting: 'x', relation: 'sconosciuti' };
  assert.match(scenePrompt({ character: { name: 'Hitomi' }, scenario }), /Sci-fi, Sospiri nello Spazio, Luxury spaceship suite[\s\S]*never generic words/);
  assert.match(costumeLine(scenario), /world of this story \(Sci-fi, Sospiri nello Spazio, Luxury spaceship suite\)/);
  const sys = systemPrompt({ character: { name: 'Hitomi', age: 26, gender: 'donna', personality: 'x', look }, scenario, level: 'hot', user: {} });
  assert.doesNotMatch(sys, /grey sweater/);
  assert.match(sys, /like a doll dressed for a new set/);
});
