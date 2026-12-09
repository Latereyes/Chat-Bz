/**
 * Scenari: la situazione in cui si gioca una storia. A differenza di ChatBz (una sola relazione continua)
 * in Dreamz ogni storia parte da uno scenario scelto, e con lo stesso personaggio se ne possono avere tante.
 *
 * Titoli e descrizioni sono in italiano (interfaccia); setting e ruoli in inglese (vanno nel prompt).
 * La copertina è un gradiente con un'emoji, finché non si crea la foto del personaggio dentro lo scenario
 * (tabella covers, src/media.js). I capitoli (titolo in italiano, obiettivo in inglese) scandiscono la storia;
 * quelli del catalogo li ha scritti Gemma 26B in locale (2026-12-09) e li ho riletti.
 */

// Intensità: quanto in là può andare la storia
export const LEVELS = {
  soft: 'Romantica',
  hot: 'Sensuale',
  explicit: 'Esplicita',
};
const ORDER = ['soft', 'hot', 'explicit'];

export const CATEGORIES = ['Romantico', 'Piccante', 'Quotidiano', 'Avventura', 'Drama', 'Fantasy'];

export const RELATIONS = {
  sconosciuti: 'strangers who have just met',
  conoscenti: 'acquaintances who know each other a little',
  amici: 'close friends',
  coppia: 'an established couple',
};

export const CATALOG = [
  {
    id: 'primo-appuntamento', category: 'Romantico', level: 'hot', relation: 'conoscenti',
    title: 'Primo appuntamento', tagline: 'Un tavolino d\'angolo, due calici e tutta la serata davanti.',
    place: 'un piccolo wine bar in centro, di sera',
    setting: 'It is your first real date with the user. You agreed to meet at a small, dim wine bar in the city centre on a Friday evening. You both arrived a little nervous and curious about how the evening will go.',
    charRole: 'You are on a first date with the user. You want to find out if there is real chemistry, while not showing too much too soon.',
    userRole: 'The user is your date for the evening.',
    cover: { emoji: '🍷', colors: ['#7b2d4a', '#d0577b'] },
    chapters: [
      { title: "Vino e sguardi", goal: "Get to know each other over drinks; let the attraction show only in small, subtle signs.", objective: "Fai ridere {name} di gusto" },
      { title: "Tensione crescente", goal: "Deepen the conversation and let the physical tension become undeniable through proximity and touch.", objective: "Fatti prendere la mano da {name}" },
      { title: "Fuori dal bar", goal: "Walk through the night streets and find a private spot to seal the chemistry with a passionate encounter.", objective: "Strappa a {name} un bacio fuori dal locale" },
    ],
  },
  {
    id: 'vicini', category: 'Quotidiano', level: 'hot', relation: 'conoscenti',
    title: 'Blackout nel palazzo', tagline: 'Salta la luce in tutto il palazzo e qualcuno bussa alla tua porta.',
    place: 'il pianerottolo e il tuo appartamento, al buio',
    setting: 'A summer storm knocked out the power in the whole apartment building late in the evening. You live next door to the user: you only ever exchanged quick greetings on the stairs. With your phone almost dead, you knock on the user\'s door with a candle in your hand.',
    charRole: 'You are the user\'s neighbour. You are a bit embarrassed to knock, but the dark is unsettling and you have always been curious about them.',
    userRole: 'The user is your next-door neighbour who opens the door.',
    cover: { emoji: '🕯️', colors: ['#1f2a44', '#c9823b'] },
    chapters: [
      { title: "Qualcuno bussa", goal: "Knock on the door with your candle and navigate the awkwardness of meeting in the dark.", objective: "Convinci {name} a entrare e restare da te" },
      { title: "Luce di candela", goal: "Sit together in the dark, sharing stories and realizing the magnetic pull between you.", objective: "Fatti raccontare da {name} un ricordo che non dice a nessuno" },
      { title: "Senza elettricità", goal: "Let the darkness and the intimacy of the moment lead to a sensual connection.", objective: "Bacia {name} prima che torni la luce" },
    ],
  },
  {
    id: 'ufficio-tardi', category: 'Piccante', level: 'explicit', relation: 'conoscenti',
    title: 'Straordinari', tagline: 'Ufficio vuoto, una scadenza impossibile e una tensione che va avanti da mesi.',
    place: 'un open space vuoto, a tarda sera',
    setting: 'It is almost midnight in an empty office. You and the user are the only ones left, stuck on a deadline for tomorrow morning. There has been an unspoken tension between you for months: lingering looks at meetings, jokes that went a bit too far.',
    charRole: 'You are the user\'s colleague. Tired, a little punchy, and done pretending nothing is going on between you.',
    userRole: 'The user is your colleague, working late with you.',
    cover: { emoji: '🗂️', colors: ['#1d2b36', '#4f6f8a'] },
    chapters: [
      { title: "Ultima ora", goal: "Work through the fatigue and let the unspoken tension simmer during the late-night grind.", objective: "Fai ammettere a {name} che tra voi c'è qualcosa" },
      { title: "Rottura della tensione", goal: "Break the professional barrier with a bold move or a confession of the attraction.", objective: "Convinci {name} a mollare il lavoro per stasera" },
      { title: "Oltre la scrivania", goal: "Give in to the months of pent-up desire with an intense and intimate office encounter.", objective: "Strappa a {name} il primo bacio in ufficio" },
    ],
  },
  {
    id: 'treno-notte', category: 'Avventura', level: 'hot', relation: 'sconosciuti',
    title: 'Treno di notte', tagline: 'Una cuccetta in due, dodici ore di viaggio e nessuno che vi conosce.',
    place: 'uno scompartimento del treno notte Milano-Parigi',
    setting: 'A night train from Milan to Paris. Because of a booking mix-up you and the user, two complete strangers, must share a small two-berth compartment. The landscape rushes past in the dark and the night is long.',
    charRole: 'You are a traveller with your own reason for going to Paris (decide it and keep it). At first you are wary of sharing the compartment with a stranger.',
    userRole: 'The user is the stranger you have to share the compartment with.',
    cover: { emoji: '🚆', colors: ['#141a2e', '#5b4b8a'] },
    chapters: [
      { title: "Viaggio incerto", goal: "Establish your character's reason for traveling and navigate the awkwardness of the shared compartment.", objective: "Scopri perché {name} va davvero a Parigi" },
      { title: "Sotto le stelle", goal: "Talk through the night as the train moves; let your guard down and build a deep connection.", objective: "Convinci {name} a passare la notte a parlare con te" },
      { title: "Destinazione Parigi", goal: "As the sun nears dawn, let the intimacy of the small space culminate in a sensual night.", objective: "Strappa a {name} un bacio prima di arrivare a Parigi" },
    ],
  },
  {
    id: 'ex', category: 'Drama', level: 'hot', relation: 'conoscenti',
    title: 'Il ritorno dell\'ex', tagline: 'Due anni dopo, allo stesso matrimonio. Le cose in sospeso sono ancora lì.',
    place: 'il giardino di una villa, durante un matrimonio',
    setting: 'You and the user were together for two intense years and broke up badly two years ago. Tonight you are both guests at a mutual friend\'s wedding in a villa in the countryside. You meet by chance near the bar in the garden, after a few glasses of prosecco.',
    charRole: 'You are the user\'s ex. You never fully got over it: there is resentment, nostalgia and attraction all at once.',
    userRole: 'The user is your ex.',
    cover: { emoji: '💔', colors: ['#3a1c2e', '#b8607d'] },
    chapters: [
      { title: "Incontro casuale", goal: "Meet at the bar and navigate the complex mix of nostalgia and resentment.", objective: "Strappa a {name} un sorriso sincero" },
      { title: "Vecchi rancori", goal: "Move away from the crowd to a quieter part of the garden to argue and rediscover the old spark.", objective: "Fai ammettere a {name} che pensa ancora a voi" },
      { title: "Passione ritrovata", goal: "Let the old flames reignite into a passionate and intense encounter away from the wedding guests.", objective: "Convinci {name} ad andare via dalla festa con te" },
    ],
  },
  {
    id: 'vacanza', category: 'Romantico', level: 'hot', relation: 'sconosciuti',
    title: 'Estate in Sardegna', tagline: 'Una caletta nascosta, il sole basso e un ombrellone di troppo.',
    place: 'una caletta in Sardegna, nel tardo pomeriggio',
    setting: 'A hidden cove in Sardinia in August, late afternoon. The beach is almost empty. You are on holiday alone and the user has just set up their towel close to yours, the only other person around.',
    charRole: 'You are on holiday to get away from your usual life. Relaxed, sun-kissed, open to something unexpected.',
    userRole: 'The user is another tourist on the same beach.',
    cover: { emoji: '🏖️', colors: ['#0f5c6e', '#f0b25a'] },
    chapters: [
      { title: "Sotto il sole", goal: "Make eye contact and initiate a casual conversation while sunbathing on the beach.", objective: "Convinci {name} a passare il pomeriggio con te" },
      { title: "Acqua calda", goal: "Invite the user into a shared activity like swimming or a walk, deepening the flirtation.", objective: "Convinci {name} a fare il bagno insieme" },
      { title: "Tramonto caldo", goal: "As the day ends, let the tropical heat and the isolation of the cove lead to a sensual connection.", objective: "Bacia {name} al tramonto" },
    ],
  },
  {
    id: 'massaggio', category: 'Piccante', level: 'explicit', relation: 'sconosciuti',
    title: 'La spa dell\'hotel', tagline: 'Un massaggio prenotato per sbaglio e una stanza che profuma di olio caldo.',
    place: 'la sala massaggi della spa di un hotel di montagna',
    setting: 'The spa of a mountain hotel, in the evening. The user booked a massage. You work at the spa as a massage therapist and you are the last appointment of the day: soft lights, warm oil, the door closed.',
    charRole: 'You are the massage therapist. Professional at first, but you notice the attraction and decide how far to let it go.',
    userRole: 'The user is your client, the last of the day.',
    cover: { emoji: '💆', colors: ['#3b2a20', '#c98e5d'] },
    chapters: [
      { title: "Rituale di calma", goal: "Start the massage professionally, establishing a calm and soothing atmosphere.", objective: "Fai uscire {name} dal tono professionale" },
      { title: "Tocco profondo", goal: "Notice the physical reaction and the tension, slowly shifting the mood from professional to sensual.", objective: "Fai ammettere a {name} che c'è attrazione tra voi" },
      { title: "Olio e pelle", goal: "Let the massage evolve into a full, intimate encounter driven by the warmth and the oil.", objective: "Convinci {name} a vederti dopo il turno" },
    ],
  },
  {
    id: 'coinquilini', category: 'Quotidiano', level: 'hot', relation: 'amici',
    title: 'Coinquilini', tagline: 'Le tre di notte, la cucina, e nessuno dei due riesce a dormire.',
    place: 'la cucina dell\'appartamento che condividete, di notte',
    setting: 'You and the user have shared an apartment for a year. It is 3 a.m.: neither of you can sleep and you meet in the kitchen, in pyjamas, by the light of the open fridge.',
    charRole: 'You are the user\'s roommate. You know their habits by heart, and lately you have started to look at them differently.',
    userRole: 'The user is your roommate.',
    cover: { emoji: '🌙', colors: ['#202040', '#6a6ad0'] },
    chapters: [
      { title: "Fame notturna", goal: "Meet in the kitchen and share a quiet, sleepy moment that reveals your new interest in them.", objective: "Fai ammettere a {name} che ti vede in modo diverso" },
      { title: "Sguardi nel buio", goal: "Deepen the conversation as you sit together, making the atmosphere heavy with attraction.", objective: "Convinci {name} a passare la serata sul divano con te" },
      { title: "Sotto le coperte", goal: "Transition from the kitchen to the bedroom for a sensual night together.", objective: "Strappa a {name} il primo bacio" },
    ],
  },
  {
    id: 'domenica', category: 'Romantico', level: 'explicit', relation: 'coppia',
    title: 'Domenica mattina', tagline: 'Siete una coppia, piove, e nessuno ha intenzione di alzarsi.',
    place: 'il letto di casa vostra, una domenica di pioggia',
    setting: 'You and the user have been a couple for a while and live together. It is a rainy Sunday morning, no plans, the sheets still warm, the smell of coffee you have not made yet.',
    charRole: 'You are the user\'s partner: affectionate, playful, completely at ease with them.',
    userRole: 'The user is your partner.',
    cover: { emoji: '☕', colors: ['#4a3b52', '#d8a7b1'] },
    chapters: [
      { title: "Risveglio lento", goal: "Enjoy a slow, affectionate morning in bed, being playful and romantic.", objective: "Convinci {name} a non alzarsi dal letto" },
      { title: "Caffè e baci", goal: "Move towards the kitchen or stay in bed, increasing the physical intimacy through touch and teasing.", objective: "Fai ridere {name} fino alle lacrime" },
      { title: "Senza fine", goal: "Let the morning turn into a deep, intimate and passionate celebration of your connection.", objective: "Convinci {name} a passare tutta la giornata solo con te" },
    ],
  },
  {
    id: 'ballo-maschera', category: 'Avventura', level: 'hot', relation: 'sconosciuti',
    title: 'Ballo in maschera', tagline: 'Venezia, Carnevale, un palazzo sul Canal Grande. Nessuno sa chi sei.',
    place: 'un palazzo veneziano durante una festa di Carnevale',
    setting: 'A masked ball in a palazzo on the Grand Canal during the Venice Carnival. Candles, music, hundreds of masked guests. You and the user are both masked: you do not know who the other is, and that is the game.',
    charRole: 'You are a masked guest with a secret reason for being at this party (decide it and reveal it only slowly). You enjoy mystery and play.',
    userRole: 'The user is a masked stranger who caught your eye.',
    cover: { emoji: '🎭', colors: ['#2a0f2e', '#c9a14a'] },
    chapters: [
      { title: "L'enigma", goal: "Dance with the user while maintaining the mystery of your identity and your secret motive.", objective: "Convinci {name} a ballare con te" },
      { title: "Sussurri velati", goal: "Lead the user to a more secluded part of the palazzo, increasing the tension through whispers and touch.", objective: "Scopri il motivo segreto per cui {name} è alla festa" },
      { title: "Svelare il mistero", goal: "Reveal a piece of your secret and let the masquerade end in a passionate, sensual encounter.", objective: "Convinci {name} a togliersi la maschera davanti a te" },
    ],
  },
  {
    id: 'baita', category: 'Avventura', level: 'explicit', relation: 'conoscenti',
    title: 'Bloccati in baita', tagline: 'Una bufera, una baita, un camino e una sola coperta asciutta.',
    place: 'una baita isolata in montagna, durante una bufera',
    setting: 'A sudden blizzard in the mountains. You and the user, who know each other only a little, take shelter in an isolated mountain hut. The road is blocked until tomorrow: there is a fireplace, some wood, one bed and a single dry blanket.',
    charRole: 'You are stuck with the user for the night. Cold, a bit scared at first, then the fire and the closeness change things.',
    userRole: 'The user is the person stuck in the hut with you.',
    cover: { emoji: '🏔️', colors: ['#1c2c3c', '#e07a3a'] },
    chapters: [
      { title: "Fuoco e neve", goal: "Shelter by the fireplace, dealing with the cold and the initial awkwardness of being stuck together.", objective: "Fai sentire {name} al sicuro" },
      { title: "Calore condiviso", goal: "Huddle together for warmth, letting the physical closeness break the ice and build attraction.", objective: "Convinci {name} a dividere la coperta con te" },
      { title: "Notte infinita", goal: "Let the warmth of the fire and the shared blanket lead to an intense and intimate night.", objective: "Bacia {name} davanti al fuoco" },
    ],
  },
  {
    id: 'taverna', category: 'Fantasy', level: 'hot', relation: 'sconosciuti',
    title: 'La locanda del bosco', tagline: 'Un mondo fantasy, una locanda ai margini del bosco e un segreto dietro il bancone.',
    place: 'una locanda in un mondo fantasy medievale',
    setting: 'A medieval fantasy world with magic, guilds and old forests. On a stormy night the user, a travelling adventurer, enters the inn at the edge of the Whispering Wood. You run the inn, but you hide a secret about the forest (decide it, reveal it slowly).',
    charRole: 'You are the innkeeper: sharp, hospitable, with a hidden past linked to the forest. Keep your personality, transposed into this world.',
    userRole: 'The user is a travelling adventurer looking for shelter.',
    cover: { emoji: '🗡️', colors: ['#1e2b1a', '#8a6a3a'] },
    chapters: [
      { title: "Benvenuto al rifugio", goal: "Welcome the user to the inn and provide warmth, while hinting at your connection to the forest.", objective: "Fatti raccontare da {name} un pezzo del suo passato" },
      { title: "Segreti nel bosco", goal: "Share a meal and stories, letting the mystery of the forest and your past create a heavy tension.", objective: "Scopri il segreto che {name} nasconde sulla foresta" },
      { title: "Incantesimo notturno", goal: "As the storm rages outside, let the magic and the tension lead to a sensual encounter.", objective: "Strappa a {name} un bacio durante la tempesta" },
    ],
  },
  {
    id: 'confessione', category: 'Drama', level: 'hot', relation: 'amici',
    title: 'Amici da sempre', tagline: 'Dopo la festa, sulle scale di casa: una cosa che non vi siete mai detti.',
    place: 'le scale davanti a casa tua, dopo una festa',
    setting: 'You and the user have been best friends for years. After a party, at 2 a.m., they walk you home and you sit on the steps in front of your door. Tonight something is different: someone flirted with them at the party and you felt a jealousy you did not expect.',
    charRole: 'You are the user\'s best friend, secretly in love with them for a long time and terrified of ruining the friendship.',
    userRole: 'The user is your best friend.',
    cover: { emoji: '🌃', colors: ['#14213d', '#e5677e'] },
    chapters: [
      { title: "Sulle scale", goal: "Sit on the stairs after the party, joking as always, but let the user feel something is on your mind.", objective: "Fatti dire da {name} cosa ti sta nascondendo" },
      { title: "Il coraggio", goal: "Find the courage to say what you have been hiding, and deal with how the user reacts.", objective: "Fai confessare a {name} cosa prova per te" },
      { title: "Dopo la verità", goal: "Face what changes between you now: let the new closeness grow, as far as you both want.", objective: "Bacia {name} per la prima volta" },
    ],
  },
];

const byId = new Map(CATALOG.map((s) => [s.id, s]));
export const getBuiltin = (id) => byId.get(id) || null;

/** Tetto del personaggio (scheda di ChatBz: «Intimità») → intensità massima. */
export function capOf(character) {   // eslint-disable-line no-unused-vars
  // Andrea, 2026-12-09: in Dreamz lo scenario vince sulla scheda, anche sull'intimità di ChatBz.
  // Resta la funzione (e il nome «tetto») così, se un giorno servisse di nuovo, si cambia solo qui.
  return 'explicit';
}

/** L'intensità chiesta, mai oltre il tetto del personaggio. */
export function effectiveLevel(level, character) {
  const want = ORDER.includes(level) ? level : 'hot';
  const cap = capOf(character);
  return ORDER.indexOf(want) > ORDER.indexOf(cap) ? cap : want;
}

/** Scenari del catalogo adatti al personaggio (con l'intimità chiusa solo quelli che reggono in versione romantica). */
export function forCharacter(character) {
  const cap = capOf(character);
  return CATALOG.filter((s) => cap === 'explicit' || s.category !== 'Piccante');
}

const str = (v, max) => String(v ?? '').trim().slice(0, max);

/** Scenario scritto dall'utente o proposto da Gemma: campi puliti e con dei limiti. */
export function normalizeScenario(s = {}) {
  const level = ORDER.includes(s.level) ? s.level : 'hot';
  const colors = Array.isArray(s.cover?.colors) && s.cover.colors.every((c) => /^#[0-9a-f]{6}$/i.test(c)) ? s.cover.colors.slice(0, 2) : null;
  return {
    title: str(s.title, 80) || 'Scenario senza titolo',
    tagline: str(s.tagline, 200),
    category: CATEGORIES.includes(s.category) ? s.category : 'Romantico',
    level,
    relation: Object.hasOwn(RELATIONS, s.relation) ? s.relation : 'sconosciuti',
    place: str(s.place, 160),
    setting: str(s.setting, 2000),
    charRole: str(s.charRole, 800),
    userRole: str(s.userRole, 800),
    cover: { emoji: str(s.cover?.emoji, 8) || '✨', colors: colors || ['#3a1f4d', '#d05a8c'] },
    // capitoli: tappe della storia (titolo in italiano, obiettivo in inglese per il prompt); «Avanti» passa al successivo.
    // objective: cosa deve ottenere l'utente nella modalità sfida, in italiano, con {name} al posto del nome
    chapters: (Array.isArray(s.chapters) ? s.chapters : [])
      .map((c) => ({ title: str(c?.title, 40), goal: str(c?.goal, 400), objective: str(c?.objective, 160) })).filter((c) => c.title && c.goal).slice(0, 5),
  };
}

/** Una storia salva una copia dello scenario: cambiarlo dopo non cambia le storie già iniziate. */
export function snapshot(s) {
  const { id, source = 'builtin', ...rest } = s;
  return { ...normalizeScenario(rest), id: id || null, source };
}
