# Servizio voce di ChatBz e Dreamz: Qwen3-TTS dietro un piccolo server HTTP locale (solo 127.0.0.1).
# Lo avvia src/voice.js con il Python di C:\AI\tts-prova (venv con il pacchetto qwen-tts), da solo, quando serve.
#
#   POST /design  {text, instruct, language, out}           VoiceDesign: inventa la voce dalla descrizione → wav di riferimento
#   POST /speak   {segments: [{text, ref_audio, ref_text}], language, out}
#                                                          Base: ripete la voce del riferimento (una per pezzo, per le chat a due)
#   POST /unload                                           libera la VRAM (prima di ComfyUI o di un modello grande di Ollama;
#                                                          da solo dopo VOICE_IDLE_SEC secondi senza letture)
#   GET  /health
#
# Prova sul PC 2026-12-10: VoiceDesign e Base 1.7B ~2,8 s per ogni secondo di audio, caricamento 6-8 s, Base ~4,8 GB di VRAM.
# Italiano ritrascritto da Whisper parola per parola. Il primo download su Windows può fallire per i symlink (WinError 1314).
# Per questo i testi lunghi si spezzano in frasi e si generano insieme (in lotti): è il modo per andare più veloci
# con Transformers. I due modelli (Design e Base) non si tengono insieme: si carica quello che serve.
import json, os, re, sys, threading, time, traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

PORT = int(os.environ.get("VOICE_PORT", "8190"))
MODELS = {
    "design": os.environ.get("VOICE_DESIGN_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"),
    "base": os.environ.get("VOICE_BASE_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-Base"),
}
BATCH = int(os.environ.get("VOICE_BATCH", "6"))      # frasi generate insieme
IDLE = int(os.environ.get("VOICE_IDLE_SEC", "180"))   # dopo tanti secondi senza letture il modello si scarica da solo
CHUNK = 220                                          # caratteri massimi per pezzo

lock = threading.Lock()   # una generazione alla volta
state = {"kind": None, "model": None, "prompts": {}, "used": 0.0}


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def load(kind):
    if state["kind"] == kind:
        return state["model"]
    unload()
    t = time.time()
    state["model"] = Qwen3TTSModel.from_pretrained(MODELS[kind], device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
    state["kind"] = kind
    log(f"modello {kind} caricato in {time.time() - t:.0f} s")
    return state["model"]


def unload():
    if state["model"] is None:
        return False
    state["model"] = None
    state["kind"] = None
    state["prompts"] = {}
    import gc
    gc.collect()
    torch.cuda.empty_cache()
    log("modello scaricato, VRAM libera")
    return True


def chunks(text):
    """Frasi intere fino a CHUNK caratteri: pezzi corti vengono meglio e si generano in parallelo."""
    parts = re.split(r"(?<=[.!?…])\s+", text.strip())
    out, cur = [], ""
    for p in parts:
        while len(p) > CHUNK:   # frase lunghissima: si taglia a una virgola o a uno spazio
            cut = max(p.rfind(",", 0, CHUNK), p.rfind(" ", 0, CHUNK))
            cut = cut if cut > 40 else CHUNK
            if cur:
                out.append(cur)
                cur = ""
            out.append(p[:cut + 1].strip())
            p = p[cut + 1:].strip()
        if cur and len(cur) + 1 + len(p) > CHUNK:
            out.append(cur)
            cur = p
        else:
            cur = f"{cur} {p}".strip()
    if cur:
        out.append(cur)
    return [c for c in out if re.search(r"\w", c)]


def save(out, wav, sr):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    tmp = out + ".tmp.wav"
    sf.write(tmp, wav, sr, subtype="PCM_16")
    os.replace(tmp, out)
    return round(len(wav) / sr, 2)


def design(body):
    model = load("design")
    t = time.time()
    wavs, sr = model.generate_voice_design(text=body["text"], instruct=body.get("instruct", ""), language=body.get("language", "Italian"))
    sec = save(body["out"], wavs[0], sr)
    log(f"voce inventata: {sec} s di audio in {time.time() - t:.1f} s")
    return {"seconds": sec}


def clone_prompt(model, ref_audio, ref_text):
    key = (ref_audio, ref_text or "", os.path.getmtime(ref_audio))
    if key not in state["prompts"]:
        # Senza trascrizione (audio caricato dall'utente) si usa solo l'impronta della voce
        state["prompts"][key] = model.create_voice_clone_prompt(ref_audio=ref_audio, ref_text=ref_text or None, x_vector_only_mode=not ref_text)
    return state["prompts"][key]


def speak(body):
    model = load("base")
    lang = body.get("language", "Italian")
    t = time.time()
    jobs = []   # (testo, prompt) nell'ordine in cui si ascoltano
    for seg in body["segments"]:
        prompt = clone_prompt(model, seg["ref_audio"], seg.get("ref_text"))
        jobs += [(c, prompt) for c in chunks(seg["text"])]
    if not jobs:
        raise ValueError("niente da leggere")
    pieces, sr = [], 24000
    for i in range(0, len(jobs), BATCH):
        part = jobs[i:i + BATCH]
        wavs, sr = model.generate_voice_clone(text=[p[0] for p in part], language=[lang] * len(part), voice_clone_prompt=[p[1][0] for p in part])
        pieces += wavs
    pause = np.zeros(int(sr * 0.25), dtype=np.float32)
    wav = np.concatenate([x for w in pieces for x in (np.asarray(w, dtype=np.float32), pause)][:-1])
    sec = save(body["out"], wav, sr)
    log(f"letti {len(jobs)} pezzi: {sec} s di audio in {time.time() - t:.1f} s")
    return {"seconds": sec}


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, data):
        raw = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, {"ok": True, "loaded": state["kind"], "busy": lock.locked()})
        self.reply(404, {"error": "sconosciuto"})

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}")
            with lock:
                try:
                    if self.path == "/design":
                        return self.reply(200, design(body))
                    if self.path == "/speak":
                        return self.reply(200, speak(body))
                    if self.path == "/unload":
                        return self.reply(200, {"unloaded": unload()})
                finally:
                    state["used"] = time.time()   # il conto per lo scaricamento automatico parte dalla fine
            self.reply(404, {"error": "sconosciuto"})
        except Exception as e:
            traceback.print_exc()
            self.reply(500, {"error": f"{type(e).__name__}: {e}"})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--prova":
        # Prova senza server: python server.py --prova "descrizione" "testo" → prova-voce.wav e prova-ripetuta.wav
        desc, text = sys.argv[2], sys.argv[3]
        ref = os.path.abspath("prova-voce.wav")
        intro = "Ciao, finalmente ci sentiamo! Oggi è stata una giornata lunghissima, sai? Ma adesso sono qui, e ho proprio voglia di parlare con te."   # = REF_TEXT di voice.js
        print(design({"text": intro, "instruct": desc, "out": ref}))
        print(speak({"segments": [{"text": text, "ref_audio": ref, "ref_text": intro}], "out": os.path.abspath("prova-ripetuta.wav")}))
        sys.exit(0)
    def idle_unload():
        # La voce resta caricata tra un «Ascolta» e l'altro (accanto a Gemma 12B ci sta), ma non per sempre
        while True:
            time.sleep(15)
            if state["model"] is not None and time.time() - state["used"] > IDLE and lock.acquire(blocking=False):
                try:
                    if time.time() - state["used"] > IDLE:
                        unload()
                finally:
                    lock.release()
    threading.Thread(target=idle_unload, daemon=True).start()
    log(f"servizio voce su http://127.0.0.1:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
