"""Magnesy językowe.

RIGHT: słowa, które nie mogą zostać same na końcu napisu (przyimki, spójniki,
rodzajniki) — ciągną scalanie w prawo.
LEFT: słowa, które nie mogą zaczynać napisu (enklityki typu „się”) — ciągną
scalanie w lewo.
"""

import re
from typing import Optional, Set

RIGHT_MAGNETS = {
    "pl": {"w", "we", "z", "ze", "o", "na", "do", "pod", "za", "u", "i", "a", "że", "bo", "ale",
           "dla", "ku", "nad", "przez", "przy", "od", "po", "nie", "oraz", "albo", "lub", "czy"},
    "en": {"a", "an", "the", "in", "on", "at", "to", "for", "with", "by", "of", "and", "but", "my",
           "your", "his", "her", "its", "our", "their", "as", "if", "or", "from"},
    "es": {"el", "la", "los", "las", "un", "una", "unos", "unas", "en", "de", "con", "por", "para",
           "y", "o", "que", "mi", "tu", "su", "del", "al"},
    "ru": {"в", "с", "о", "на", "до", "под", "за", "у", "и", "а", "что", "но", "для", "к", "над",
           "из", "от", "по", "через", "не"},
    "pt": {"o", "a", "os", "as", "um", "uma", "uns", "umas", "em", "de", "com", "por", "para", "e",
           "ou", "que", "meu", "teu", "seu", "do", "da", "no", "na", "ao"},
    "id": {"di", "ke", "dari", "yang", "dan", "atau", "untuk", "dengan", "pada", "dalam", "sebagai",
           "oleh", "bagi", "karena"},
}

LEFT_MAGNETS = {
    "pl": {"się", "mi", "ci", "go", "mu"},
    "ru": {"ли", "же", "бы", "ся"},
}

_PUNCT = re.compile(r"[.,!?;:…\"'“”„()\[\]-]+")


def normalize_lang(lang: Optional[str]) -> str:
    if not lang or lang == "?":
        return ""
    return lang.lower().split("-")[0].split("_")[0]


def clean_token(word: str) -> str:
    return _PUNCT.sub("", word or "").strip().lower()


def _words(text: str):
    return [clean_token(w) for w in (text or "").replace("\n", " ").split() if clean_token(w)]


def right_magnets(lang: Optional[str]) -> Set[str]:
    return RIGHT_MAGNETS.get(normalize_lang(lang), set())


def ends_with_right_magnet(text: str, lang: Optional[str]) -> bool:
    """Ostatnie słowo to przyimek/spójnik — napis nie może się na nim kończyć."""
    words = _words(text)
    if not words:
        return False
    # Słowo zakończone interpunkcją („i.”) nie ciągnie dalej.
    raw_last = (text or "").replace("\n", " ").split()[-1]
    if raw_last and raw_last[-1] in ".,!?;:…":
        return False
    return words[-1] in right_magnets(lang)


def starts_with_left_magnet(text: str, lang: Optional[str]) -> bool:
    """Pierwsze słowo to enklityka („się”) — napis nie może się od niej zaczynać."""
    words = _words(text)
    if not words:
        return False
    return words[0] in LEFT_MAGNETS.get(normalize_lang(lang), set())
