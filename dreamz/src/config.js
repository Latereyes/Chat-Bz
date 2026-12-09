import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Configurazione di Dreamz. Gira accanto a ChatBz (che resta su :3100) e ne legge personaggi e utenti
 * in sola lettura; i suoi dati (storie, scenari, sessioni) stanno in una cartella a parte.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');   // cartella dreamz/
const repo = path.resolve(root, '..');                                              // cartella di ChatBz
const env = process.env;
const chatbzData = env.CHATBZ_DATA_DIR ? path.resolve(env.CHATBZ_DATA_DIR) : path.join(repo, 'data');
const data = env.DREAMZ_DATA_DIR ? path.resolve(env.DREAMZ_DATA_DIR) : path.join(chatbzData, 'dreamz');

export default {
  root,
  repo,
  port: Number(env.DREAMZ_PORT || 3200),
  host: env.HOST || '0.0.0.0',

  ollama: {
    url: (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
    model: env.DREAMZ_MODEL || 'gemma4-12b-uncensored:latest',
    numCtx: Number(env.DREAMZ_CTX || 16384),
    keepAlive: env.OLLAMA_KEEP_ALIVE || '30m',
    // modelli installati che il menu non mostra (Qwen Coder serve a Claude per il codice)
    hidden: ['qwen3.8-coder'],
  },

  // Foto e video della storia su ComfyUI (src/media.js), con le stesse regole delle foto di ChatBz.
  // DREAMZ_MEDIA=0 li spegne (i pulsanti restano, disattivati).
  media: { enabled: env.DREAMZ_MEDIA !== '0' },
  comfy: { url: (env.COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '') },

  // Caratteri di cronologia mandati al modello (circa 4 caratteri per token: ~10k token con 16k di contesto)
  historyChars: Number(env.DREAMZ_HISTORY_CHARS || 40000),

  paths: {
    chatbzData,
    chatbzDb: path.join(chatbzData, 'chatbz.sqlite'),
    chatbzMedia: path.join(chatbzData, 'media'),
    chatbzUsers: path.join(chatbzData, 'users.json'),
    data,
    db: path.join(data, 'dreamz.sqlite'),
    sessions: path.join(data, 'sessions.json'),
    media: path.join(data, 'media'),            // foto e video delle storie: data/dreamz/media/<utente>/
    public: path.join(root, 'public'),
    vendor: [path.join(repo, 'node_modules', 'marked', 'lib'), path.join(repo, 'node_modules', 'dompurify', 'dist')],
  },
};
