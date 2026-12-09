# Dreamz

Una versione alternativa di ChatBz, a **scenari**: scegli un personaggio dalla galleria, scegli una situazione (un primo appuntamento, un treno di notte, un blackout nel palazzo…) e giochi la storia. Con lo stesso personaggio puoi avere tante storie diverse, ognuna con il suo scenario.

Rispetto a ChatBz:

- **Stessi personaggi**: Dreamz legge personaggi, foto profilo e utenti di ChatBz in **sola lettura** (`data/chatbz.sqlite`, `data/media`, `data/users.json`). Un personaggio creato o cambiato in ChatBz compare subito anche qui. Non scrive mai nel database di ChatBz.
- **Niente social**, niente relazione continua, niente appuntamento: solo storie a scenari.
- **Foto e video della scena** su ComfyUI, con le regole delle foto di ChatBz (`src/photo.js`: filtro, LoRA del personaggio e del corpo, ritocco del volto; `src/minimax.js` per i video). «📷 Foto» fa una foto del momento (puoi dire cosa vuoi vedere e scegliere il filtro), «🎬 Video» anima l'ultima foto (o ne scatta prima una) in 5 o 10 secondi; ogni foto ha anche «🎬» per animarla. Il filtro segue la scena ma **non supera mai l'intensità della storia** (Romantica → Normale, Sensuale → fino a Sensuale, Esplicita → fino a Esplicito). I file stanno in `data/dreamz/media/<utente>/`; riavvolgere o eliminare la storia li cancella.
- **Foto spontanee** (menu ⋯ della storia): il personaggio chiude il messaggio con `[photo: …]` quando un momento merita una foto; il server toglie l'etichetta e scatta la foto (mai due risposte di fila).
- **Ricordo della scena**: ogni 3 risposte (e prima di ogni foto) Gemma riassume luogo, vestiti e cosa succede; va nel prompt della storia e nelle foto. Si vede nel menu ⋯ («Dove siete adesso»).
- **Capitoli**: ogni scenario del catalogo ha 3 tappe; il pulsante «⏭» passa alla successiva e il personaggio scrive il passaggio. Anche gli scenari inventati da Gemma ne hanno.
- **Copertine**: «🎨 Crea le copertine» nella pagina del personaggio fa una foto (sempre Normale) per ogni scenario; 🎨 nella finestra dello scenario la rifà.
- **Scenario da un'idea** («✍️ Scrivi il tuo scenario» → «✨ Crea con Gemma»): scrivi l'idea in una riga e Gemma scrive tutto lo scenario (ruoli, situazione, 3 capitoli con gli obiettivi della sfida); lo rileggi e lo correggi nel modulo, e salvando parte la copertina.
- **Modalità sfida** (finestra dello scenario, o menu ⋯ della storia): il personaggio non dice sempre di sì. Prima di ogni risposta un giudice nascosto (Gemma, JSON, `src/challenge.js`) valuta il tuo messaggio: l'interesse sale o scende (barra sotto la testata), ogni capitolo ha un obiettivo (`objective` nei capitoli, con `{name}`) che si raggiunge con la mossa giusta e abbastanza interesse, e solo allora compare «⏭». A zero il personaggio chiude l'incontro: «Riprova» riavvolge il tuo ultimo messaggio e l'interesse torna com'era. L'obiettivo dell'ultimo capitolo è il finale conquistato (la storia continua). Tre difficoltà: Facile, Normale, Difficile. Idea presa da giochi come Suck Up!.
- **Galleria**: le foto e i video di tutte le storie con il personaggio (pagina del personaggio) e quelli della storia (menu ⋯). «⏩» su un video lo continua di 5 o 10 secondi.
- Testo, foto e video passano da una sola fila (`src/llm.js`). Se l'agent del PC è acceso, Dreamz chiede a lui il turno sulla GPU come ChatBz (lui scarica Ollama o ComfyUI quando serve l'altro); senza agent Dreamz scarica Ollama prima di ComfyUI e libera ComfyUI solo se l'aveva usato lui.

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
- **Intensità**: Romantica, Sensuale o Esplicita, scelta all'inizio e cambiabile dal menu della storia. Lo scenario vince sulla scheda di ChatBz, anche sul limite di intimità (scelta di Andrea, 2026-12-09): la scheda dà aspetto, modo di parlare e carattere di base, lo scenario tutto il resto.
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
| `OLLAMA_URL`, `COMFY_URL`, `AGENT_URL`, `GPU_ARBITER` | come ChatBz | |
| `DREAMZ_MEDIA` | acceso | `0` spegne foto e video |

## File

- `server.js`: rotte.
- `src/source.js`: lettura di personaggi e utenti di ChatBz (sola lettura).
- `src/scenarios.js`: catalogo degli scenari, intensità (`capOf` è il punto unico se un giorno servisse di nuovo un tetto).
- `src/prompt.js`: prompt del personaggio nello scenario (in inglese), taglio della cronologia, suggerimenti, scenari su misura.
- `src/stories.js`: un turno della storia (apertura, risposta, continua, rigenera).
- `src/llm.js`: Ollama (solo testo) e turno sulla GPU tramite l'agent.
- `src/media.js`: foto e video della storia (coda, ComfyUI, salvataggio). Non importa `jobs.js` né `store.js` di ChatBz, che aprirebbero il suo database in scrittura.
- `src/db.js`: database di Dreamz.
- `test/dreamz.test.js`: prova tutto con un finto Ollama e dati finti (`npm test`).
