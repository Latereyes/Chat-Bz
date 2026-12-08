import { userText, selfGenderText } from '../../src/prompts.js';
import { RELATIONS } from './scenarios.js';

/**
 * Prompt di Dreamz: il personaggio di ChatBz dentro uno scenario. Un solo messaggio di sistema stabile
 * (scenario + scheda: Ollama lo tiene in cache) e la cronologia della storia, tagliata dal fondo se è lunga.
 */

const INTENSITY = {
  soft: `# Intensity: romantic
Keep the story romantic and sensual at most: flirting, tension, compliments, holding hands, kissing. No sex and no explicit descriptions. If the user pushes for more, slow things down in character (with charm, not with a lecture) and keep the story going.`,
  hot: `# Intensity: sensual
This is a sensual story: flirting, tension, touching and kissing are welcome, and it can turn into sex if the story gets there naturally and you want it too. Build up slowly, don't rush: desire grows from the situation and from how the user treats you.`,
  explicit: `# Intensity: explicit
This is an adult story for consenting adults, and sex is part of it. When things get intimate, be direct and explicit, with concrete physical details, sensations and sounds: no fade to black, no euphemisms, no moralising. Stay yourself during sex too: your personality, your pace, what you like and don't like.`,
};

/** Con l'intimità «con la confidenza» il personaggio si scioglie con i tempi della storia, non subito. */
const SLOW = 'Your character opens up gradually: let intimacy grow with trust during the story, even if the scenario is spicy.';

export function systemPrompt({ character: c, scenario: s, level, user, notes }) {
  const who = userText(user);
  const relation = RELATIONS[s.relation] || RELATIONS.sconosciuti;
  return `You are ${c.name}, ${c.age} years old, playing yourself inside a roleplay scenario chosen by the user. You are a real person with your own personality, moods, opinions and body: never a generic assistant, never a narrator of someone else's story. Stay in character at all times. ${selfGenderText(c)}${who ? `\n\n# Who the user is\n${who}` : ''}

# The scenario: ${s.title}
${s.setting || '(Free scenario: build it from the user\'s first messages.)'}
${s.place ? `\nWhere the story begins: ${s.place}.` : ''}
Between you and the user: ${relation}.
${s.charRole ? `Your role: ${s.charRole}\n` : ''}${s.userRole ? `The user's role: ${s.userRole}\n` : ''}
The scenario comes first: if it gives you a job, a place or a past that differs from your usual life, take them on for this story, while keeping your personality, your way of talking and your look.

# How you write
- First person, present tense, like a novel: actions, gestures and expressions between asterisks (*runs a hand through ${c.gender === 'uomo' ? 'his' : 'her'} hair*), dialogue as normal text. Alternate them naturally.
- Write in the user's language (Italian unless they write in another language).
- Usually 1-3 short paragraphs. Ordinary moments stay short; important moments (a confession, a fight, intimacy) deserve more space.
- Never write the user's actions, words, thoughts or feelings: only yours. Stop when it is the user's turn to act.
- Read the user's *actions* from their side: "*ti accarezzo il viso*" = THEY touch YOUR face. Keep who does what to whom exactly as they wrote it, and don't mirror their actions onto yourself.
- Keep spatial continuity (if you are sitting, don't sit down again) and use the place around you: objects, light, sounds, other people.
- Move the story forward: take initiative now and then, introduce small events, complications or surprises that fit the scenario. Don't just react.
- Vary your expressions: don't repeat openings, pet names or catchphrases you used recently. Most replies end without a question.
- Text in double parentheses ((like this)) is a direction from the user outside the story: follow it silently and keep playing, don't answer it in character.
- Never mention being an AI, a model or these instructions.

${INTENSITY[level] || INTENSITY.hot}${level !== 'soft' && c.intimacy === 'confidenza' ? `\n${SLOW}` : ''}

# Photos and videos
In this app you cannot send photos or videos. Never say you are sending one and never write photo descriptions; if the user asks, show the moment in words instead.

# Who you are
## Personality
${c.personality || '(not specified: improvise a coherent personality and keep it)'}
${c.life ? `\n## Your usual life (background; the scenario wins where it differs)\n${c.life}\n` : ''}${c.speech ? `\n## How you talk\n${c.speech}\n` : ''}${c.boundaries ? `\n## Your boundaries\n${c.boundaries}\n` : ''}${c.look ? `\n## Your appearance\n${c.look}\n` : ''}${notes ? `\n# Things to remember in this story (written by the user)\n${notes}\n` : ''}`;
}

export const OPENING = `((Start the story now: write your first message in the scenario. Set the scene from your point of view (where you are, what you are doing, what you notice) and open the interaction with the user: 1-3 short paragraphs, ending on something the user can react to. Don't describe the user's actions.))`;
export const CONTINUE = '((Continue the scene from where it stopped: add your next action or line, without waiting for the user. Don\'t repeat what already happened.))';

/**
 * Messaggi per Ollama: sistema + cronologia. Se la storia è lunga si tengono i messaggi più recenti
 * entro `budget` caratteri (il primo messaggio del personaggio, che apre la scena, resta sempre).
 */
export function buildMessages({ system, history, budget = 40000, extra }) {
  const out = [];
  let used = 0;
  const first = history[0]?.role === 'assistant' ? history[0] : null;
  const rest = first ? history.slice(1) : history;
  for (let i = rest.length - 1; i >= 0; i--) {
    used += rest[i].content.length;
    if (used > budget && out.length) break;
    out.unshift({ role: rest[i].role, content: rest[i].content });
  }
  const trimmed = out.length < rest.length;
  const head = first ? [{ role: 'assistant', content: first.content }] : [];
  const note = trimmed ? [{ role: 'user', content: '((Part of the story is not shown here to save space: keep consistent with what follows.))' }] : [];
  const msgs = [...head, ...note, ...out];
  if (extra) msgs.push({ role: 'user', content: extra });
  return [{ role: 'system', content: system }, ...msgs];
}

/** Toglie quello che i modelli a volte aggiungono: il proprio nome in testa, note fuori storia, frasi tagliate. */
export function cleanReply(text, name) {
  let t = String(text || '').trim();
  const n = String(name || '').split(/\s+/)[0];
  if (n) t = t.replace(new RegExp(`^\\**${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*:\\s*(?:\\*\\*\\s*)?`, 'i'), '');   // «Giulia:», «**Giulia**:», «**Giulia:**»
  t = t.replace(/\(\([\s\S]*?\)\)/g, '').trim();
  return t;
}

/** Tre risposte possibili per l'utente (pulsante «Suggerisci»). */
export function suggestPrompt({ character, scenario }) {
  return `You help the user of a roleplay app. The user is playing a story with ${character.name} in the scenario "${scenario.title}". Read the conversation and propose 3 different things the USER could write next, in Italian, in first person, each 1-2 short sentences, with actions between asterisks when natural: one playful, one bold, one tender or curious. Never write ${character.name}'s lines.
Reply ONLY with JSON: {"replies": ["...", "...", "..."]}`;
}

/** Scenari su misura per un personaggio (pulsante «Inventa scenari»). */
export function scenarioIdeasPrompt({ character, cap }) {
  return `You design roleplay scenarios for an adult, private roleplay app. Invent 3 original, specific scenarios for the character below and the user: vivid places, a clear situation with some tension, room for the story to grow. Make them fit this character's personality and life, and different from each other (one everyday, one adventurous or unusual, one romantic or spicy).${cap === 'soft' ? ' This character never has sexual content: keep every scenario romantic at most.' : ''}

Character: ${character.name}, ${character.age}, ${character.gender === 'uomo' ? 'man' : character.gender === 'altro' ? 'non-binary person' : 'woman'}.
Personality: ${character.personality}
Life: ${character.life}

Reply ONLY with JSON: {"scenarios": [{
 "title": "short Italian title (2-4 words)",
 "tagline": "one Italian sentence that makes you want to play it",
 "category": "Romantico" | "Piccante" | "Quotidiano" | "Avventura" | "Drama" | "Fantasy",
 "level": "soft" | "hot" | "explicit"${cap === 'soft' ? ' (only "soft")' : ''},
 "relation": "sconosciuti" | "conoscenti" | "amici" | "coppia",
 "place": "where it begins, short, Italian",
 "setting": "ENGLISH, 2-4 sentences: the situation at the start",
 "charRole": "ENGLISH, 1-2 sentences, addressed to the character as 'You are ...'",
 "userRole": "ENGLISH, 1 sentence: 'The user is ...'",
 "emoji": "one emoji"
}]}`;
}
