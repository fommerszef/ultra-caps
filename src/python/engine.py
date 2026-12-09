#!/usr/bin/env python3
"""ULTRA CAPS — transkrypcja WhisperX + budowa napisów.

Usage: engine.py <spec.json>

spec.json:
  audio_path   — WAV wyeksportowany z sekwencji
  offset_sec   — czas sekwencji (od jej początku), w którym zaczyna się audio
  range_end_sec— koniec zakresu w czasie sekwencji (w trybie „full” liczony
                 z długości audio; w trybie „layout” z pamięci)
  fps          — klatki/s sekwencji (dokładne, np. 29.97002997)
  settings     — ustawienia (model, język, słownik + reguły z captions.DEFAULTS)

Na stdout idą linie JSON: {"type":"progress"|"done"|"error", ...}.
"""
import json
import os
import sys
import traceback

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def emit(obj: dict) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def progress(pct: float, msg: str) -> None:
    emit({"type": "progress", "pct": round(max(0.0, min(100.0, pct)), 1), "msg": msg})


def wire_nvidia_dlls() -> None:
    """Dopina site-packages/nvidia/*/bin, żeby ctranslate2 znalazł cuBLAS/cuDNN
    z pipowych paczek bez CUDA Toolkitu (sprawdzone w MIND CUT)."""
    try:
        import site

        roots = set()
        for fn in ("getsitepackages", "getusersitepackages"):
            try:
                v = getattr(site, fn)()
                roots.update([v] if isinstance(v, str) else (v or []))
            except Exception:
                pass
        roots.add(os.path.join(os.path.dirname(sys.executable), "..", "Lib", "site-packages"))
        roots.add(os.path.join(os.path.dirname(sys.executable), "Lib", "site-packages"))
        added = []
        for root in roots:
            nvidia = os.path.join(root, "nvidia")
            if not os.path.isdir(nvidia):
                continue
            for pkg in sorted(os.listdir(nvidia)):
                bindir = os.path.join(nvidia, pkg, "bin")
                if os.path.isdir(bindir):
                    try:
                        os.add_dll_directory(bindir)
                    except Exception:
                        pass
                    added.append(bindir)
        if added:
            os.environ["PATH"] = os.pathsep.join(added) + os.pathsep + os.environ.get("PATH", "")
    except Exception as exc:
        log(f"[cuda] DLL wiring: {exc}")


def resolve_device(requested: str) -> str:
    if (requested or "cuda").lower() != "cuda":
        return "cpu"
    try:
        import torch

        if torch.cuda.is_available():
            log(f"[cuda] GPU: {torch.cuda.get_device_name(0)}")
            return "cuda"
    except Exception as exc:
        log(f"[cuda] {exc}")
    return "cpu"


def watch_parent() -> None:
    """Panel trzyma otwarte stdin. Gdy panel albo Premiere zniknie, stdin się
    zamyka — wtedy kończymy od razu, zamiast liczyć na próżno i trzymać GPU."""
    if os.environ.get("ULTRACAPS_WATCH_STDIN") != "1":
        return
    import threading

    if os.name == "nt":
        # NIE czytamy stdin blokująco: na Windowsie wiszący ReadFile na pipe
        # w drugim wątku zakleszcza ładowanie DLL (import numpy/torch wisiał
        # na zawsze na „Wczytuję audio… 2%”). Zamiast tego co sekundę
        # podglądamy pipe przez PeekNamedPipe — nie blokuje, a po zamknięciu
        # drugiego końca zwraca błąd (ERROR_BROKEN_PIPE).
        import ctypes
        import msvcrt
        import time
        from ctypes import wintypes

        try:
            handle = msvcrt.get_osfhandle(sys.stdin.fileno())
        except Exception:
            return
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        peek = kernel32.PeekNamedPipe
        peek.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                         wintypes.LPVOID, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        peek.restype = wintypes.BOOL
        avail = wintypes.DWORD(0)
        if not peek(handle, None, 0, None, ctypes.byref(avail), None):
            return  # stdin to nie pipe (np. konsola) — nie ma czego pilnować

        def poll_pipe() -> None:
            while True:
                avail.value = 0
                if not peek(handle, None, 0, None, ctypes.byref(avail), None):
                    os._exit(3)
                if avail.value:
                    try:
                        os.read(sys.stdin.fileno(), avail.value)  # dane są — nie zablokuje
                    except Exception:
                        pass
                time.sleep(1.0)

        threading.Thread(target=poll_pipe, daemon=True).start()
        return

    def wait_for_eof() -> None:
        try:
            while sys.stdin.buffer.read(4096):
                pass
        except Exception:
            pass
        os._exit(3)

    threading.Thread(target=wait_for_eof, daemon=True).start()


def load_audio_16k(path: str):
    """WAV z Premiere (48 kHz, stereo) → mono 16 kHz float32. Bez ffmpeg.

    Czytamy kawałkami i przepróbkowujemy strumieniowo: w pamięci ląduje tylko
    wynik 16 kHz (~230 MB na godzinę), a nie cały plik 48 kHz stereo (>1 GB)."""
    import numpy as np
    import soundfile as sf

    info = sf.info(path)
    sr = int(info.samplerate)
    block = sr * 20

    def mono_blocks():
        for chunk in sf.blocks(path, blocksize=block, dtype="float32", always_2d=True):
            yield np.ascontiguousarray(chunk.mean(axis=1), dtype=np.float32)

    if sr == 16000:
        parts = list(mono_blocks())
    else:
        try:
            import soxr

            stream = soxr.ResampleStream(sr, 16000, 1, dtype="float32", quality="HQ")
            parts = [stream.resample_chunk(chunk) for chunk in mono_blocks()]
            parts.append(stream.resample_chunk(np.zeros(0, dtype=np.float32), last=True))
        except ImportError:
            import librosa

            mono = np.concatenate(list(mono_blocks()) or [np.zeros(0, dtype=np.float32)])
            parts = [librosa.resample(mono, orig_sr=sr, target_sr=16000)]
    audio = np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
    return np.ascontiguousarray(audio, dtype=np.float32)


def run(spec_path: str) -> None:
    watch_parent()
    wire_nvidia_dlls()
    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)

    from captions import build_captions, collect_words

    fps = float(spec["fps"])
    offset = float(spec.get("offset_sec") or 0.0)
    cfg = spec.get("settings") or {}
    cuts = [float(c) for c in (spec.get("cuts_sec") or [])]

    # Tryb „layout”: słowa są już w pamięci — tylko układamy napisy (bez Whispera).
    if spec.get("mode") == "layout":
        words = spec.get("words") or []
        range_end = float(spec.get("range_end_sec") or (words[-1]["end"] if words else offset))
        caps = build_captions(words, fps, cfg, spec.get("language"), offset, range_end, cuts)
        emit({"type": "done", "data": {"segments": caps, "language": spec.get("language") or "",
                                       "device": "cache", "words": None}})
        return

    audio_path = spec["audio_path"]
    if not os.path.isfile(audio_path):
        emit({"type": "error", "msg": f"Brak pliku audio: {audio_path}"})
        return

    progress(2, "Wczytuję audio…")
    audio = load_audio_16k(audio_path)
    duration = len(audio) / 16000.0
    # Koniec zakresu bierzemy z długości audio — to dokładnie to, co wyrenderował
    # Premiere. Wyliczenia z osi czasu (zero point itp.) potrafią się rozjechać.
    range_end = offset + duration
    spec_end = spec.get("range_end_sec")
    if spec_end and abs(float(spec_end) - range_end) > 0.5:
        log(f"Uwaga: koniec zakresu z osi czasu {float(spec_end):.3f}s, z audio {range_end:.3f}s — używam audio")
    log(f"audio {duration:.2f}s, offset {offset:.3f}s, fps {fps}")

    # Zapis lekkiej kopii (16 kHz mono) — przy zmianie modelu/języka/słownika
    # nie trzeba będzie renderować audio z Premiere od nowa. Najpierw do pliku
    # tymczasowego, potem podmiana — przerwany zapis nie zostawi uszkodzonej kopii.
    cache_out = spec.get("audio_cache_out")
    if cache_out:
        tmp = cache_out + ".part"
        try:
            import soundfile as sf

            os.makedirs(os.path.dirname(cache_out), exist_ok=True)
            sf.write(tmp, audio, 16000, subtype="PCM_16", format="WAV")
            os.replace(tmp, cache_out)
        except Exception as exc:
            log(f"Nie zapisałem kopii audio ({exc})")
            try:
                os.remove(tmp)
            except Exception:
                pass

    import whisperx

    model_size = cfg.get("model_size") or "large-v3"
    lang = cfg.get("language") or None
    if lang == "auto":
        lang = None
    device = resolve_device(str(cfg.get("device") or "cuda"))
    prompt = (cfg.get("initial_prompt") or "").strip() or None
    asr_options = {
        "beam_size": int(cfg.get("beam_size") or 5),
        "condition_on_previous_text": bool(cfg.get("condition_on_previous_text", False)),
        "initial_prompt": prompt,  # słownik — w WhisperX 3.8 tylko tutaj działa
    }

    def load(dev: str):
        compute = "float16" if dev == "cuda" else "int8"
        progress(5, f"Ładuję model {model_size} ({'GPU' if dev == 'cuda' else 'CPU'})…")
        return whisperx.load_model(model_size, dev, compute_type=compute, language=lang,
                                   asr_options=asr_options), compute

    def transcribe(model, dev: str):
        batch = int(cfg.get("batch_size") or (16 if dev == "cuda" else 8))
        return model.transcribe(
            audio, batch_size=batch, language=lang, task="transcribe",
            progress_callback=lambda p: progress(10 + 0.6 * float(p), "Rozpoznaję mowę…"),
        )

    try:
        model, compute = load(device)
        progress(10, "Rozpoznaję mowę…")
        result = transcribe(model, device)
    except Exception as exc:
        if device != "cuda":
            raise
        log(f"[cuda] nie działa ({exc}) — przechodzę na CPU")
        progress(5, "GPU nie dało rady — liczę na CPU…")
        try:
            del model
        except Exception:
            pass
        device = "cpu"
        model, compute = load(device)
        result = transcribe(model, device)

    det_lang = result.get("language") or lang or "en"
    segments = result.get("segments") or []
    del model
    try:
        import gc

        gc.collect()
        if device == "cuda":
            import torch

            torch.cuda.empty_cache()
    except Exception:
        pass

    if not segments:
        emit({"type": "done", "data": {"segments": [], "language": det_lang, "device": device, "words": [],
                                       "range_end_sec": range_end}})
        return

    progress(72, f"Dopasowuję słowa do dźwięku ({det_lang})…")
    try:
        align_model, meta = whisperx.load_align_model(language_code=det_lang, device=device)
        aligned = whisperx.align(
            segments, align_model, meta, audio, device, return_char_alignments=False,
            progress_callback=lambda p: progress(72 + 0.2 * float(p), "Dopasowuję słowa do dźwięku…"),
        )
        aligned_segments = aligned.get("segments") or []
    except Exception as exc:
        log(f"Wyrównanie nie wyszło ({exc}) — używam czasów segmentów")
        aligned_segments = segments

    progress(94, "Układam napisy…")
    words = collect_words(aligned_segments)
    for w in words:
        w["start"] += offset
        w["end"] += offset
    raw_words = [dict(w) for w in words]  # do pamięci — przed jakimikolwiek regułami
    caps = build_captions(words, fps, cfg, det_lang, offset, range_end, cuts)

    emit({
        "type": "done",
        "data": {
            "segments": caps,
            "language": det_lang,
            "device": device,
            "compute_type": compute,
            "word_count": len(words),
            "words": raw_words,
            "range_end_sec": range_end,
        },
    })


if __name__ == "__main__":
    exit_code = 0
    if len(sys.argv) < 2:
        emit({"type": "error", "msg": "Usage: engine.py <spec.json>"})
        exit_code = 1
    else:
        try:
            run(sys.argv[1])
        except Exception as exc:
            log(traceback.format_exc())
            emit({"type": "error", "msg": str(exc)})
            exit_code = 1
    sys.stdout.flush()
    sys.stderr.flush()
    # Wyjście bez sprzątania interpretera: wątek czekający na stdin
    # (watch_parent) wywracał Pythona przy normalnym zamykaniu na Windows.
    # Pliki są już zamknięte, a wyjście opróżnione.
    os._exit(exit_code)
