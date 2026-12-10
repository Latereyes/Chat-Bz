import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const dataDir = env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(root, 'data');
// "1-7" → { from: 1, to: 7 } (ore locali); vuoto → nessuna pausa notturna
const parseHours = (v) => { const m = String(v || '').match(/^(\d{1,2})-(\d{1,2})$/); return m ? { from: Number(m[1]), to: Number(m[2]) } : null; };

export default {
  root,
  port: Number(env.PORT || 3100),
  host: env.HOST || '0.0.0.0',

  // Oggi Ollama e ComfyUI girano sullo stesso PC; quando torneranno su un altro PC basta
  // impostare OLLAMA_URL e COMFY_URL (es. http://192.168.1.12:11434), senza toccare il codice.
  ollama: {
    url: env.OLLAMA_URL || 'http://127.0.0.1:11434',
    model: env.OLLAMA_MODEL || 'gemma4-12b-uncensored:latest',
    numCtx: Number(env.OLLAMA_CTX || 24576),
    // Tempo per cui Ollama tiene il modello in VRAM tra un messaggio e l'altro
    keepAlive: env.OLLAMA_KEEP_ALIVE || '30m',
    // Nomi da mostrare nel menu dei modelli, per nome Ollama senza ":latest" (come in LocalAI)
    // Modelli predefiniti per lavoro (si cambiano dal menu dei modelli; se mancano si usa `model`)
    roles: {
      chat: 'gemma4-12b-uncensored:latest',
      social: 'hf.co/HauhauCS/Gemma4-26B-A4B-Uncensored-HauhauCS-Balanced:IQ4_XS',
      explicit: 'orcarouter/Qwen3.8-27B-Uncensored:iq3_m',
    },
    // Modelli installati che l'app non mostra (Qwen Coder serve a Claude per il codice)
    hidden: ['qwen3.8-coder'],
    labels: {
      'gemma4-12b-uncensored': 'Gemma 12B',
      'hf.co/HauhauCS/Gemma4-26B-A4B-Uncensored-HauhauCS-Balanced:IQ4_XS': 'Gemma 26B',
      'orcarouter/Qwen3.8-27B-Uncensored:iq3_m': 'Qwen 27B',
      // stesso Qwen 27B, con contesto 40k e temperatura 0.6 nel Modelfile (quello che usa Claude per delegare)
      'qwen3.8-coder': 'Qwen Coder',
      'qwen3.8-aggressive': 'Qwen Aggressive',
    },
  },

  comfy: {
    url: env.COMFY_URL || 'http://127.0.0.1:8188',
  },

  // Arbitro della GPU condiviso con LocalAI: sta nell'agent del PC (remote-app-controller, porta 7070).
  // Se l'agent è spento si usa l'arbitro interno come prima. GPU_ARBITER=0 lo ignora del tutto.
  agent: {
    enabled: (env.GPU_ARBITER ?? '1') !== '0',
    url: env.AGENT_URL || 'http://127.0.0.1:7070',
    token: env.AGENT_TOKEN || '',   // serve solo se l'agent gira su un altro PC
    app: 'chatbz',
  },

  // Riflessione a riposo: quando una conversazione è ferma da REFLECT_IDLE_MIN minuti
  // (e la GPU è libera) il personaggio aggiorna rapporto, memorie e pensieri per la prossima volta.
  reflect: {
    idleMs: Number(env.REFLECT_IDLE_MIN || 3) * 60 * 1000,
    minMessages: Number(env.REFLECT_MIN_MESSAGES || 4),
    // Anche con la chat in corso, ogni tanti messaggi (10 = 5 tuoi e 5 risposte), senza aspettare la pausa
    activeMessages: Number(env.REFLECT_ACTIVE_MESSAGES || 10),
  },

  // Iniziativa: alla riaccensione un personaggio può scriverti per primo (max un messaggio).
  initiative: {
    enabled: (env.INITIATIVE ?? '1') !== '0',
    minHours: Number(env.INITIATIVE_MIN_HOURS || 6),
  },

  // Coda a goccia del social: un pezzo alla volta, solo con la GPU libera e quando non stai chattando
  drip: {
    idleMs: Number(env.DRIP_IDLE_SEC || 90) * 1000,          // pausa dalla chat prima di lavorare
    postsPerDay: Number(env.DRIP_POSTS_DAY || 8),             // post automatici nelle ultime 24 ore (tutti i personaggi)
    storiesPerDay: Number(env.DRIP_STORIES_DAY || 12),        // storie automatiche nelle ultime 24 ore
    gapMinutes: Number(env.DRIP_GAP_MIN || 20),               // distanza minima tra due contenuti automatici
    postEveryHours: Number(env.SOCIAL_POST_HOURS || 12),      // ogni quanto, in media, posta lo stesso personaggio
    storyEveryHours: Number(env.SOCIAL_STORY_HOURS || 5),
    night: parseHours(env.DRIP_NIGHT ?? '1-7'),               // ore in cui i personaggi dormono (niente contenuti nuovi)
    meetEveryDays: Number(env.DRIP_MEET_DAYS || 3),           // foto insieme tra due personaggi: al massimo una ogni N giorni
    catchupHours: Number(env.LIFE_CATCHUP_HOURS || 2),        // server spento più di così: alla riaccensione raccontano cosa hanno fatto
  },

  // Tetto delle foto del feed: neutral, sensual o explicit. I post osé (sensuali o espliciti) escono ogni tanto,
  // secondo il personaggio (scheda: «Post osé sul social»); qui si può abbassare il tetto per tutti.
  social: {
    level: ['neutral', 'sensual'].includes(env.SOCIAL_LEVEL) ? env.SOCIAL_LEVEL : 'explicit',
    // Caroselli con lo stesso volto della foto profilo (Qwen "stessa persona, nuova scena"), solo stile Krea
    identity: (env.SOCIAL_IDENTITY ?? '1') !== '0',
  },

  paths: {
    workflows: path.join(root, 'workflows'),
    data: dataDir,
    db: path.join(dataDir, 'chatbz.sqlite'),
    media: path.join(dataDir, 'media'),
    voices: path.join(dataDir, 'voci'),       // voci dei personaggi (riferimenti e audio caricati), condivise con Dreamz
    users: path.join(dataDir, 'users.json'),
    sessions: path.join(dataDir, 'sessions.json'),
    public: path.join(root, 'public'),
  },
};
