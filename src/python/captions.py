"""Logika napisów ULTRA CAPS (bez WhisperX — da się testować samodzielnie).

Idea przeniesiona z MIND CUT 4.0:
  1. każde słowo to osobny napis ("atom"),
  2. napisy stykają się bez szpar (koniec = start następnego),
  3. napis krótszy niż N klatek scala się z sąsiadem
     (krótszy sąsiad wygrywa, magnesy językowe wymuszają kierunek).

Poprawki względem MIND CUT:
  - słowa bez czasu (liczby typu „10”, „2024”) dostają czas z interpolacji
    zamiast znikać,
  - scalanie pilnuje limitu znaków i łamie linie od nowa,
  - scalanie woli nie łączyć przez koniec zdania ani przez pauzę,
  - magnesy działają też w lewo („się”) i patrzą na ostatnie słowo napisu,
  - napis nie wisi w nieskończoność nad ciszą (max_hold_sec),
  - wielka litera tylko na początku zdania, a nie każdego napisu,
  - usuwanie przecinków/kropek nie psuje liczb („1,5”, „3.5”),
  - wszystko liczone w całych klatkach sekwencji.
"""

import bisect
import re
from typing import Dict, List, Optional

from magnets import (
    clean_token,
    ends_with_right_magnet,
    right_magnets,
    starts_with_left_magnet,
)

SENTENCE_END = ".!?…"

DEFAULTS: Dict = {
    "max_words_per_segment": 1,
    "max_chars_per_line": 42,
    "max_lines_per_segment": 2,
    "max_duration_sec": 5.0,
    "pause_threshold_ms": 300,
    "break_on_punctuation": True,
    "strip_filler_words": "yyy,eee,hmm,yyyy,eeee,mhm,eem,yy",
    "word_start_delay_ms": 0,
    "word_end_trim_ms": 120,
    "min_segment_frames": 10,
    "max_hold_sec": 2.0,
    "snap_to_cuts": True,
    "snap_threshold_ms": 200,
    "capitalize_sentences": True,
    "all_lowercase": False,
    "all_caps": False,
    "punctuation_commas": True,
    "punctuation_periods": True,
    "punctuation_exclamation": True,
    "punctuation_question": True,
}


def cfg_get(cfg: Dict, key: str):
    value = cfg.get(key)
    return DEFAULTS[key] if value is None else value


# ---------------------------------------------------------------------------
# 1. Słowa z WhisperX
# ---------------------------------------------------------------------------

def _has_time(w: Dict) -> bool:
    return w.get("start") is not None and w.get("end") is not None


def fill_missing_times(items: List[Dict], seg_start: Optional[float], seg_end: Optional[float]) -> None:
    """Słowa bez czasu (WhisperX nie umie wyrównać cyfr i symboli) dostają czas
    z luki między sąsiadami, proporcjonalnie do długości słowa."""
    n = len(items)
    i = 0
    while i < n:
        if _has_time(items[i]):
            i += 1
            continue
        j = i
        while j < n and not _has_time(items[j]):
            j += 1
        left = items[i - 1]["end"] if i > 0 else seg_start
        right = items[j]["start"] if j < n else seg_end
        if left is None and right is None:
            left = right = 0.0
        elif left is None:
            left = right
        elif right is None:
            right = left
        run = items[i:j]
        weights = [max(1, len(w["word"])) for w in run]
        total = float(sum(weights))
        span = right - left
        min_dur = 0.02
        if span < min_dur * len(run):
            t = left
            for w in run:
                w["start"], w["end"] = t, t + min_dur
                t += min_dur
        else:
            t = left
            for w, weight in zip(run, weights):
                d = span * weight / total
                w["start"], w["end"] = t, t + d
                t += d
        i = j


def collect_words(segments: List[Dict]) -> List[Dict]:
    """Zbiera słowa z wyrównanych segmentów WhisperX. Nic nie ginie:
    słowa bez czasu są interpolowane, a segment bez wyrównania dzielony równo."""
    words: List[Dict] = []
    for seg in segments or []:
        seg_start = seg.get("start")
        seg_end = seg.get("end")
        items: List[Dict] = []
        raw_words = seg.get("words")
        if raw_words:
            for w in raw_words:
                text = str(w.get("word", w.get("text", ""))).strip()
                if not text:
                    continue
                start, end = w.get("start"), w.get("end")
                items.append({
                    "word": text,
                    "start": float(start) if start is not None else None,
                    "end": float(end) if end is not None else None,
                })
        else:
            for token in str(seg.get("text", "")).split():
                items.append({"word": token, "start": None, "end": None})
        fill_missing_times(items, seg_start, seg_end)
        words.extend(items)

    # Czas musi rosnąć — interpolacja i wyrównanie potrafią lekko się nałożyć.
    # Bez sortowania: kolejność słów z transkrypcji jest pewna, a sortowanie
    # po czasie potrafiło zamienić słowa miejscami na styku segmentów.
    prev_start = None
    for w in words:
        if prev_start is not None and w["start"] < prev_start:
            w["start"] = prev_start
        if w["end"] < w["start"] + 0.01:
            w["end"] = w["start"] + 0.01
        prev_start = w["start"]
    return words


def apply_word_timing(words: List[Dict], cfg: Dict) -> List[Dict]:
    start_delay = float(cfg_get(cfg, "word_start_delay_ms")) / 1000.0
    end_trim = float(cfg_get(cfg, "word_end_trim_ms")) / 1000.0
    out = []
    for w in words:
        start = max(0.0, w["start"] + start_delay)
        end = max(start + 0.04, w["end"] - end_trim)
        out.append({**w, "start": start, "end": end})
    return out


# ---------------------------------------------------------------------------
# 2. Cięcie na atomy (sekundy)
# ---------------------------------------------------------------------------

def segment_words(words: List[Dict], cfg: Dict, cuts_sec: Optional[List[float]] = None) -> List[Dict]:
    maxw = max(1, int(cfg_get(cfg, "max_words_per_segment")))
    maxc = int(cfg_get(cfg, "max_chars_per_line"))
    maxl = max(1, int(cfg_get(cfg, "max_lines_per_segment")))
    maxd = float(cfg_get(cfg, "max_duration_sec"))
    pause_sec = float(cfg_get(cfg, "pause_threshold_ms")) / 1000.0
    punct = bool(cfg_get(cfg, "break_on_punctuation"))
    fillers = {clean_token(f) for f in str(cfg_get(cfg, "strip_filler_words")).split(",") if clean_token(f)}
    budget = maxc * maxl
    cuts = sorted(cuts_sec or [])

    def cut_between(a: float, b: float) -> bool:
        k = bisect.bisect_right(cuts, a)
        return k < len(cuts) and cuts[k] <= b

    segs: List[Dict] = []
    buf: List[Dict] = []
    chars = 0

    def flush():
        segs.append({
            "start": buf[0]["start"],
            "speech_end": buf[-1]["end"],
            "text": " ".join(w["word"] for w in buf),
        })

    for w in words:
        token = clean_token(w["word"])
        if not token or token in fillers:
            continue
        add = len(w["word"]) + (1 if buf else 0)
        if buf:
            last = buf[-1]["word"]
            if (
                w["start"] - buf[-1]["end"] >= pause_sec
                or len(buf) >= maxw
                or chars + add > budget
                or (w["end"] - buf[0]["start"]) > maxd
                or (punct and last and last[-1] in SENTENCE_END)
                or (cuts and cut_between(buf[-1]["start"], w["start"]))
            ):
                flush()
                buf, chars = [], 0
                add = len(w["word"])
        buf.append(w)
        chars += add
    if buf:
        flush()
    return segs


# ---------------------------------------------------------------------------
# 3. Klatki: bez szpar, z limitem wiszenia nad ciszą
# ---------------------------------------------------------------------------

def to_frames(segs: List[Dict], fps: float, cfg: Dict, range_start: float, range_end: float) -> List[Dict]:
    max_hold = float(cfg_get(cfg, "max_hold_sec"))
    hold_f = int(round(max_hold * fps)) if max_hold > 0 else None
    first_f = int(round(range_start * fps))
    last_f = int(round(range_end * fps))

    out: List[Dict] = []
    for s in segs:
        sf = max(first_f, int(round(s["start"] * fps)))
        spe = max(sf, int(round(s["speech_end"] * fps)))
        out.append({**s, "sf": sf, "spe": spe})

    for i, s in enumerate(out):
        if i + 1 < len(out):
            ef = out[i + 1]["sf"]
            if hold_f is not None:
                ef = min(ef, s["spe"] + hold_f)
        else:
            ef = s["spe"] + (hold_f if hold_f is not None else int(round(5.0 * fps)))
            ef = min(ef, last_f)
        s["ef"] = max(ef, s["sf"])  # 0 klatek = do scalenia
    return out


def thin_cuts(cuts_f: List[int], min_gap: int) -> List[int]:
    """Cięcia bliżej siebie niż min. długość napisu (flash, glitch) liczymy
    jako jedno — i tak nie zmieścimy między nimi napisu bez migania."""
    out: List[int] = []
    for c in sorted(set(cuts_f)):
        if out and c - out[-1] < min_gap:
            continue
        out.append(c)
    return out


def _any_cut(cuts: List[int], lo: int, hi: int, lo_incl: bool, hi_incl: bool, exclude: int) -> bool:
    i = bisect.bisect_left(cuts, lo)
    while i < len(cuts) and cuts[i] <= hi:
        x = cuts[i]
        if x != exclude and (x > lo or lo_incl) and (x < hi or hi_incl):
            return True
        i += 1
    return False


def end_at_cuts(segs: List[Dict], cuts_f: List[int]) -> List[Dict]:
    """Bezpiecznik: napis z cięciem w środku kończy się na tym cięciu."""
    cuts = sorted(cuts_f)
    for s in segs:
        k = bisect.bisect_right(cuts, s["sf"])
        if k < len(cuts) and cuts[k] < s["ef"]:
            s["ef"] = cuts[k]
            s["spe"] = min(s["spe"], s["ef"])
    return segs


def snap_to_cuts(segs: List[Dict], cuts_f: List[int], threshold_f: int) -> List[Dict]:
    """Napis nie przechodzi przez cięcie.

    - start napisu blisko cięcia (± próg) → start dokładnie na cięciu,
      a poprzedni napis kończy się na nim,
    - cięcie w trakcie napisu → napis kończy się na cięciu.
    """
    if not segs or not cuts_f:
        return segs
    out = [dict(s) for s in segs]
    cuts_sorted = sorted(cuts_f)
    for c in cuts_sorted:
        starts = [s["sf"] for s in out]
        k = bisect.bisect_left(starts, c)
        nearest = None
        for j in (k - 1, k):
            if 0 <= j < len(out) and abs(out[j]["sf"] - c) <= threshold_f:
                if nearest is None or abs(out[j]["sf"] - c) < abs(out[nearest]["sf"] - c):
                    nearest = j
        if nearest is not None:
            j = nearest
            old_sf = out[j]["sf"]
            prev_ok = j == 0 or out[j - 1]["sf"] < c
            # Nie przeskakujemy innego cięcia — inaczej napis przez nie przechodzi.
            if c > old_sf:
                jumps = _any_cut(cuts_sorted, old_sf, c, True, False, c)
            else:
                jumps = _any_cut(cuts_sorted, c, old_sf, False, True, c)
            if prev_ok and not jumps and c < out[j]["ef"]:
                out[j]["sf"] = c
                out[j]["spe"] = max(out[j]["spe"], c)
                if j > 0 and (out[j - 1]["ef"] >= old_sf or out[j - 1]["ef"] > c):
                    out[j - 1]["ef"] = c
                continue
        # Cięcie w środku napisu → koniec na cięciu.
        for s in out:
            if s["sf"] < c < s["ef"]:
                s["ef"] = c
                s["spe"] = min(s["spe"], c)
                break
    return out


def pull_magnets_across_cuts(segs: List[Dict], cuts_f: List[int], threshold_f: int,
                             lang: Optional[str]) -> List[Dict]:
    """Przyimek/spójnik tuż przed cięciem („przy | pomocy”) przechodzi do
    napisu za cięciem, żeby nie wisiał sam na końcu ujęcia."""
    if not segs or not cuts_f:
        return segs
    cut_set = set(cuts_f)
    out = [dict(s) for s in segs]
    i = 0
    while i < len(out) - 1:
        s, nxt = out[i], out[i + 1]
        c = s["ef"]
        if (
            c in cut_set
            and nxt["sf"] == c
            and s["sf"] not in cut_set  # sam wypełnia ujęcie — zostaje, inaczej ujęcie byłoby puste
            and c - s["sf"] <= threshold_f
            and ends_with_right_magnet(s["text"], lang)
        ):
            nxt["text"] = s["text"] + " " + nxt["text"]
            nxt["start"] = s["start"]
            if i > 0 and out[i - 1]["ef"] >= s["sf"]:
                out[i - 1]["ef"] = c
            del out[i]
            continue  # nowy napis też może zaczynać się od magnesu
        i += 1
    return out


# ---------------------------------------------------------------------------
# 4. Scalanie krótkich napisów
# ---------------------------------------------------------------------------

def _frames(s: Dict) -> int:
    return s["ef"] - s["sf"]


def _merge(chunk: List[Dict]) -> Dict:
    return {
        "start": chunk[0]["start"],
        "speech_end": chunk[-1]["speech_end"],
        "sf": chunk[0]["sf"],
        "spe": chunk[-1]["spe"],
        "ef": chunk[-1]["ef"],
        "text": " ".join(c["text"] for c in chunk),
    }


def _right_merge_end(segs: List[Dict], i: int, min_f: int) -> int:
    """Krótkie napisy po drodze zbierają się razem, aż dobiją do progu
    albo trafią na pełny napis (kotwicę)."""
    acc = _frames(segs[i])
    for j in range(i + 1, len(segs)):
        f = _frames(segs[j])
        if f < min_f:
            acc += f
            if acc >= min_f:
                return j
        else:
            return j
    return len(segs) - 1


def _right_anchor(segs: List[Dict], i: int, min_f: int) -> int:
    for j in range(i + 1, len(segs)):
        if _frames(segs[j]) >= min_f:
            return j
    return len(segs) - 1


def merge_short_segments(segs: List[Dict], cfg: Dict, fps: float, lang: Optional[str],
                         cuts_f: Optional[List[int]] = None) -> List[Dict]:
    min_f = max(1, int(cfg_get(cfg, "min_segment_frames")))  # 0 klatek scalamy zawsze
    budget = int(cfg_get(cfg, "max_chars_per_line")) * max(1, int(cfg_get(cfg, "max_lines_per_segment")))
    pause_sec = float(cfg_get(cfg, "pause_threshold_ms")) / 1000.0
    cuts = sorted(cuts_f or [])

    # Napisy, których nie da się scalić bez złamania limitu, dostają flagę
    # "_locked" (scalony napis to nowy słownik, więc flaga sama znika).
    out = [{k: v for k, v in s.items() if k != "_locked"} for s in segs]
    scan_from = 0

    def crosses_cut(chunk: List[Dict]) -> bool:
        """Scalony napis nie może przechodzić przez cięcie."""
        if not cuts:
            return False
        a, b = chunk[0]["sf"], chunk[-1]["ef"]
        k = bisect.bisect_right(cuts, a)
        return k < len(cuts) and cuts[k] < b

    def fits(chunk: List[Dict]) -> bool:
        return len(" ".join(c["text"] for c in chunk)) <= budget and not crosses_cut(chunk)

    def hard_between(a: int, b: int) -> bool:
        """Koniec zdania albo pauza między a i b — tam scalamy niechętnie."""
        text = out[a]["text"].rstrip()
        if text and text[-1] in SENTENCE_END:
            return True
        return (out[b]["start"] - out[a]["speech_end"]) >= pause_sec

    while True:
        idx = None
        for k in range(scan_from, len(out)):
            if _frames(out[k]) < min_f and not out[k].get("_locked"):
                idx = k
                break
        if idx is None or len(out) < 2:
            break

        left = (idx - 1, idx) if idx > 0 and fits(out[idx - 1 : idx + 1]) else None
        right = None
        if idx + 1 < len(out):
            end = _right_merge_end(out, idx, min_f)
            while end > idx and not fits(out[idx : end + 1]):
                end -= 1
            if end > idx:
                right = (idx, end)

        if left is None and right is None:
            out[idx]["_locked"] = True
            scan_from = idx + 1
            continue

        text = out[idx]["text"]
        if right and ends_with_right_magnet(text, lang):
            choice = right
        elif left and starts_with_left_magnet(text, lang):
            choice = left
        elif left and ends_with_right_magnet(out[idx - 1]["text"], lang):
            choice = left
        elif right and starts_with_left_magnet(out[idx + 1]["text"], lang):
            choice = right
        elif left and right:
            hard_left = hard_between(idx - 1, idx)
            hard_right = hard_between(idx, idx + 1)
            if hard_left != hard_right:
                choice = right if hard_left else left
            else:
                lf = _frames(out[idx - 1])
                rf = _frames(out[_right_anchor(out, idx, min_f)])
                if rf != lf:
                    choice = right if rf < lf else left
                else:
                    lc = len(out[idx - 1]["text"])
                    rc = len(out[_right_anchor(out, idx, min_f)]["text"])
                    choice = left if lc < rc else right
        else:
            choice = left or right

        a, b = choice
        out = out[:a] + [_merge(out[a : b + 1])] + out[b + 1 :]
        scan_from = max(0, a - 1)

    return out


# ---------------------------------------------------------------------------
# 5. Tekst: wielkość liter, interpunkcja, łamanie linii
# ---------------------------------------------------------------------------

def _capitalize(text: str, cap_next: bool):
    result = []
    for ch in text:
        if cap_next and ch.isalpha():
            result.append(ch.upper())
            cap_next = False
        else:
            result.append(ch)
            if ch in SENTENCE_END:
                cap_next = True
    return "".join(result), cap_next


def _strip_punct(text: str, cfg: Dict) -> str:
    # Tylko znak przed spacją/końcem — „1,5” i „3.5” zostają.
    if not cfg_get(cfg, "punctuation_commas"):
        text = re.sub(r",+(?=\s|$)", "", text)
    if not cfg_get(cfg, "punctuation_periods"):
        text = re.sub(r"(\.+|…)(?=\s|$)", "", text)
    if not cfg_get(cfg, "punctuation_exclamation"):
        text = re.sub(r"!+(?=\s|$)", "", text)
    if not cfg_get(cfg, "punctuation_question"):
        text = re.sub(r"\?+(?=\s|$)", "", text)
    return re.sub(r"\s{2,}", " ", text).strip()


def wrap_text(text: str, maxc: int, maxl: int, lang: Optional[str]) -> str:
    words = text.split()
    if len(text) <= maxc or maxl <= 1 or len(words) < 2:
        return text
    magnets = right_magnets(lang)
    best = None
    for k in range(1, len(words)):
        l1 = " ".join(words[:k])
        l2 = " ".join(words[k:])
        over = max(0, len(l1) - maxc) + max(0, len(l2) - maxc)
        last = words[k - 1]
        dangling = 1 if (clean_token(last) in magnets and last[-1] not in ".,!?;:") else 0
        bonus = 6 if last[-1] in ".,!?;:…" else 0
        score = (over, dangling, abs(len(l1) - len(l2)) - bonus)
        if best is None or score < best[0]:
            best = (score, l1, l2)
    _, l1, l2 = best
    if len(l2) > maxc and maxl > 2:
        l2 = wrap_text(l2, maxc, maxl - 1, lang)
    return l1 + "\n" + l2


def format_texts(segs: List[Dict], cfg: Dict, lang: Optional[str]) -> None:
    maxc = int(cfg_get(cfg, "max_chars_per_line"))
    maxl = max(1, int(cfg_get(cfg, "max_lines_per_segment")))
    cap_next = True
    for s in segs:
        text = s["text"]
        if cfg_get(cfg, "all_caps"):
            text = text.upper()
        elif cfg_get(cfg, "all_lowercase"):
            text = text.lower()
        elif cfg_get(cfg, "capitalize_sentences"):
            text, cap_next = _capitalize(text, cap_next)
        text = _strip_punct(text, cfg)
        s["text"] = wrap_text(text, maxc, maxl, lang)


# ---------------------------------------------------------------------------
# 6. Całość
# ---------------------------------------------------------------------------

def build_captions(words: List[Dict], fps: float, cfg: Dict, lang: Optional[str],
                   range_start: float, range_end: float,
                   cuts_sec: Optional[List[float]] = None) -> List[Dict]:
    """words: czasy w sekundach od początku sekwencji.
    cuts_sec: cięcia z wybranych ścieżek wideo (sekundy od początku sekwencji).
    Zwraca [{start_frame, end_frame, text}] w klatkach sekwencji."""
    if not words:
        return []
    use_cuts = bool(cfg_get(cfg, "snap_to_cuts")) and bool(cuts_sec)
    cuts_sec = sorted(c for c in (cuts_sec or []) if range_start < c < range_end) if use_cuts else []
    min_gap = max(2, int(cfg_get(cfg, "min_segment_frames")))
    cuts_f = thin_cuts([int(round(c * fps)) for c in cuts_sec], min_gap)
    cuts_sec = [c / fps for c in cuts_f]
    threshold_f = max(0, int(round(float(cfg_get(cfg, "snap_threshold_ms")) / 1000.0 * fps)))

    words = [w for w in words if w["end"] > range_start and w["start"] < range_end]
    words = apply_word_timing(words, cfg)
    segs = segment_words(words, cfg, cuts_sec)
    segs = to_frames(segs, fps, cfg, range_start, range_end)
    if cuts_f:
        segs = snap_to_cuts(segs, cuts_f, threshold_f)
        segs = end_at_cuts(segs, cuts_f)
        segs = pull_magnets_across_cuts(segs, cuts_f, threshold_f, lang)
        segs = end_at_cuts(segs, cuts_f)
    segs = merge_short_segments(segs, cfg, fps, lang, cuts_f)
    format_texts(segs, cfg, lang)

    # Bezpiecznik: rosnące, niepuste, bez nakładania.
    result: List[Dict] = []
    for s in segs:
        if not s["text"].strip():
            continue
        sf, ef = s["sf"], s["ef"]
        if result and sf < result[-1]["end_frame"]:
            sf = result[-1]["end_frame"]
        if ef <= sf:
            ef = sf + 1
        result.append({"start_frame": sf, "end_frame": ef, "text": s["text"]})
    return result
