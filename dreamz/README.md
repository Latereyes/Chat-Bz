# Dreamz

Una versione alternativa di ChatBz, a **scenari**: scegli un personaggio dalla galleria, scegli una situazione (un primo appuntamento, un treno di notte, un blackout nel palazzo…) e giochi la storia. Con lo stesso personaggio puoi avere tante storie diverse, ognuna con il suo scenario.

Rispetto a ChatBz:

- **Stessi personaggi**: Dreamz legge personaggi, foto profilo e utenti di ChatBz in **sola lettura** (`data/chatbz.sqlite`, `data/media`, `data/users.json`). Un personaggio creato o cambiato in ChatBz compare subito anche qui. Non scrive mai nel database di ChatBz.
- **Niente social**, niente relazione continua, niente appuntamento: solo storie a scenari.
- **Niente foto né video per ora**: Dreamz non usa la GPU per creare contenuti. I pulsanti «Foto» e «Video» ci sono ma sono spenti; l'aggancio è `src/media.js`.
- Le risposte le scrive Ollama (solo testo). Se l'agent del PC è acceso, Dreamz chiede a lui il turno sulla GPU come ChatBz; senza agent chiama Ollama e basta, senza mai scaricare ComfyUI.

## Avvio

```bash
npm run dreamz
```

Oppure doppio clic su `dreamz/start.bat`. L'interfaccia è su `http://localhost:3200` (ChatBz resta su 3100, possono girare insieme). Si entra con lo stesso nome utente e password di ChatBz.

## Come funziona

- **Esplora**: la galleria dei tuoi personaggi, con filtro e ricerca.
- **Pagina del personaggio**: la sua descrizione, le storie già iniziate con lui o lei e gli scenari da scegliere, per categoria. Gli scenari sono di tre tipi:
  - del **catalogo** (`src/scenarios.js`, una dozzina);
  - **tuoi**: «Scrivi il tuo scenario», per un personaggio o per tutti;
  - **su misura**: «Inventa scenari su misura» chiede a Gemma tre scenari adatti a quel personaggio.
- **Intensità**: Romantica, Sensuale o Esplicita, scelta all'inizio e cambiabile dal menu della storia. Mai oltre il limite di intimità della scheda di ChatBz: con «Mai» le storie restano romantiche e gli scenari piccanti non compaiono.
- **La storia**: il personaggio apre la scena, poi si gioca. *Tra asterischi* le azioni, ((tra doppie parentesi)) le indicazioni fuori storia. Sotto ogni messaggio: rigenera (con le frecce per scegliere la versione), correggi, riavvolgi da qui. Sopra il campo di testo: «Continua» (il personaggio va avanti senza aspettarti) e «Suggerisci» (tre idee per la tua mossa). Nel menu ⋯: cose da ricordare in questa storia, intensità, elimina.
- **Impostazioni**: il modello di Ollama che scrive le storie (predefinito Gemma 12B).

## Configurazione

| Variabile | Default | Note |
|---|---|---|
| `DREAMZ_PORT` | `3200` | |
| `DREAMZ_MODEL` | `gemma4-12b-uncensored:latest` | modello predefinito (ognuno può sceglierne un altro nelle impostazioni) |
| `DREAMZ_CTX` | `16384` | contesto |
| `DREAMZ_HISTORY_CHARS` | `40000` | quanta storia si manda al modello; oltre, si tengono l'apertura e i messaggi più recenti |
| `CHATBZ_DATA_DIR` | `./data` | dove leggere personaggi e utenti di ChatBz |
| `DREAMZ_DATA_DIR` | `./data/dreamz` | storie, scenari, sessioni di Dreamz (`dreamz.sqlite`) |
| `OLLAMA_URL`, `AGENT_URL`, `GPU_ARBITER` | come ChatBz | |

## File

- `server.js`: rotte.
- `src/source.js`: lettura di personaggi e utenti di ChatBz (sola lettura).
- `src/scenarios.js`: catalogo degli scenari, intensità e tetto del personaggio.
- `src/prompt.js`: prompt del personaggio nello scenario (in inglese), taglio della cronologia, suggerimenti, scenari su misura.
- `src/stories.js`: un turno della storia (apertura, risposta, continua, rigenera).
- `src/llm.js`: Ollama (solo testo) e turno sulla GPU tramite l'agent.
- `src/media.js`: foto e video, **spenti**.
- `src/db.js`: database di Dreamz.
- `test/dreamz.test.js`: prova tutto con un finto Ollama e dati finti (`npm test`).
