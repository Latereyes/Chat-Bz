import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spokenText, speakerTurns, voiceDescription, voiceKey, audioName, samplePath, once, fitsWith, roomForVoice, makeRoomFor } from '../src/voice.js';
import { normalizeCard } from '../src/characters.js';

test('voce: si leggono solo le parole dette, non le azioni né le emoji', () => {
  assert.equal(spokenText('*mi siedo accanto a te* Ciao! Come stai? 😊\n\n*sorrido*'), 'Ciao! Come stai?');
  assert.equal(spokenText('*ti guardo a lungo, in silenzio*'), '');
  assert.equal(spokenText('Guarda qui https://esempio.it **davvero**'), 'Guarda qui davvero');
  assert.equal(spokenText('Primo paragrafo.\n\n*pausa*\n\nSecondo.'), 'Primo paragrafo.\nSecondo.');
});

test('voce: chat a due, ogni turno con la voce di chi parla', () => {
  const t = speakerTurns('**Giulia:** *ride* Ma dai!\n**Marco:** Te l\'avevo detto.\n**Giulia:** Va bene, hai vinto.', ['Giulia', 'Marco']);
  assert.deepEqual(t, [{ who: 0, text: 'Ma dai!' }, { who: 1, text: 'Te l\'avevo detto.' }, { who: 0, text: 'Va bene, hai vinto.' }]);
  // senza nomi: tutto al primo
  assert.deepEqual(speakerTurns('Ciao a tutti', ['Giulia', 'Marco']), [{ who: 0, text: 'Ciao a tutti' }]);
  // nome con i due punti dentro o fuori dal grassetto
  assert.deepEqual(speakerTurns('**Marco**: Eccomi', ['Giulia', 'Marco']), [{ who: 1, text: 'Eccomi' }]);
});

test('voce: descrizione di base da età e genere, quella della scheda se c\'è', () => {
  assert.match(voiceDescription({ age: 31, gender: 'uomo' }), /31-year-old Italian man/);
  assert.match(voiceDescription({ age: 22, gender: 'donna' }), /22-year-old Italian woman/);
  assert.equal(voiceDescription({ voice: 'Low husky voice' }), 'Low husky voice');
});

test('voce: la chiave cambia con descrizione, audio e personaggio (stessa descrizione, voci diverse)', () => {
  const card = { age: 25, gender: 'donna', voice: 'Bright voice' };
  assert.equal(voiceKey('a', card), voiceKey('a', { ...card }));
  assert.notEqual(voiceKey('a', card), voiceKey('b', card));
  assert.notEqual(voiceKey('a', card), voiceKey('a', { ...card, voice: 'Dark voice' }));
  assert.notEqual(voiceKey('a', card), voiceKey('a', { ...card, voiceSample: 'campione-a-1.wav' }));
  assert.match(voiceKey('a', card), /^[0-9a-f]{10}$/);
});

test('voce: il file del messaggio cambia se cambia il testo o la voce', () => {
  const a = audioName('voce', 'm1', [{ key: 'k1', text: 'Ciao' }]);
  assert.match(a, /^voce-m1-[0-9a-f]{10}\.wav$/);
  assert.equal(a, audioName('voce', 'm1', [{ key: 'k1', text: 'Ciao' }]));
  assert.notEqual(a, audioName('voce', 'm1', [{ key: 'k1', text: 'Ciao!' }]));
  assert.notEqual(a, audioName('voce', 'm1', [{ key: 'k2', text: 'Ciao' }]));
  assert.equal(audioName('voce', '../x', []).includes('/'), false);
});

test('voce: la scheda tiene descrizione e audio (solo nomi di file validi)', () => {
  const c = normalizeCard({ name: 'Ada', voice: '  Warm voice  ', voiceSample: 'campione-x-1.mp3' });
  assert.equal(c.voice, 'Warm voice');
  assert.equal(c.voiceSample, 'campione-x-1.mp3');
  assert.equal(normalizeCard({ voiceSample: '../../segreto.wav' }).voiceSample, '');
  assert.equal(normalizeCard({ voiceSample: 'x.exe' }).voiceSample, '');
  assert.equal(normalizeCard({}).voice, '');
});

test('voce: audio caricato solo se esiste nella cartella delle voci', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voci-'));
  fs.writeFileSync(path.join(dir, 'campione-a-1.wav'), 'x');
  assert.equal(samplePath(dir, { voiceSample: 'campione-a-1.wav' }), path.join(dir, 'campione-a-1.wav'));
  assert.equal(samplePath(dir, { voiceSample: 'manca.wav' }), null);
  assert.equal(samplePath(dir, { voiceSample: '../campione-a-1.wav' }), null);
  assert.equal(samplePath(dir, {}), null);
});

test('voce: due richieste dello stesso audio aspettano lo stesso lavoro; se tarda si risponde «pending»', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voci-'));
  const out = path.join(dir, 'a.wav');
  let runs = 0;
  let finish;
  const make = () => { runs++; return new Promise((r) => { finish = () => { fs.writeFileSync(out, 'x'); r(); }; }); };
  const first = once(out, make, 50);
  const second = once(out, make, 1000);
  assert.deepEqual(await first, { done: false });
  finish();
  assert.deepEqual(await second, { done: true });
  assert.equal(runs, 1);
  assert.deepEqual(await once(out, make), { done: true });   // già pronto: niente lavoro
  assert.equal(runs, 1);
});

test('voce: l\'errore arriva anche a chi richiede dopo un «pending»', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voci-'));
  const out = path.join(dir, 'b.wav');
  let fail;
  const make = () => new Promise((_, rej) => { fail = () => rej(new Error('GPU piena')); });
  assert.deepEqual(await once(out, make, 20), { done: false });
  fail();
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(once(out, make, 20), /GPU piena/);
});

const GB = 1024 ** 3;

test('voce e Gemma 12B insieme: la voce ci sta accanto a Gemma 12B, non a Gemma 26B', () => {
  assert.equal(fitsWith(9.5 * GB), true);     // Gemma 12B con il contesto
  assert.equal(fitsWith(13.9 * GB), false);   // Gemma 26B
  assert.equal(fitsWith(Infinity), false);
});

test('posto per la voce: via ComfyUI, Ollama solo se il modello è grande', async () => {
  const run = async (models) => {
    const done = [];
    await roomForVoice({ ollamaLoaded: async () => models, unloadOllama: async () => done.push('ollama'), freeComfy: async () => done.push('comfy') });
    return done;
  };
  assert.deepEqual(await run([{ size_vram: 9 * GB }]), ['comfy']);
  assert.deepEqual(await run([{ size_vram: 14 * GB }]), ['comfy', 'ollama']);
  assert.deepEqual(await run([]), ['comfy']);
});

test('prima di ComfyUI o di un modello grande la voce caricata si scarica', async (t) => {
  const calls = [];
  let loaded = 'base';
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ ok: true, loaded }) };
  });
  const said = [];
  t.mock.method(console, 'log', (m) => said.push(m));
  await makeRoomFor('ollama', { model: 'gemma4-12b', size: async () => 9 * GB });
  assert.equal(said.length, 0);   // Gemma 12B ci sta: la voce resta
  await makeRoomFor('ollama', { model: 'gemma-26b', size: async () => 14 * GB });
  assert.match(said.at(-1), /far posto a gemma-26b/);
  await makeRoomFor('comfy');
  assert.match(said.at(-1), /far posto a ComfyUI/);
  loaded = null;
  await makeRoomFor('comfy');     // voce non caricata: niente da fare
  assert.equal(said.length, 2);
  assert.ok(calls.every((u) => u.endsWith('/health')));
});
