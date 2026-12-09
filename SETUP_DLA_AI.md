# ULTRA CAPS — instrukcja instalacji (dla asystenta AI)

> **Do AI (Claude Code / Cursor / itp.):** przeczytaj cały plik, potem wykonuj kroki po kolei na komputerze użytkownika.
> Po każdym kroku sprawdź, czy się udał (komendy „Sprawdź”), zanim przejdziesz dalej. Środowisko docelowe: **Windows 10/11**.
> Nie zmieniaj kodu źródłowego, chyba że któryś krok wyraźnie nie działa — wtedy najpierw opisz problem użytkownikowi.

## Co to jest

**ULTRA CAPS** to panel (rozszerzenie CEP) do **Adobe Premiere Pro**, który robi automatyczne napisy:

1. Panel eksportuje audio z aktywnej sekwencji do WAV.
2. Uruchamia lokalny silnik Pythona (`src/python/engine.py`) — transkrypcja **WhisperX** (model `large-v3`, GPU/CUDA z fallbackiem na CPU) + wyrównanie słów.
3. `captions.py` / `magnets.py` dzielą tekst na napisy wg ustawień (znaki na linię, pauzy, wielkość liter, „przyklejanie” do cięć itd.).
4. Wynik idzie do pliku SRT, który jest importowany do kosza „ULTRA CAPS” i wstawiany jako **nowa ścieżka napisów** w sekwencji.

### Struktura

```
bolt-cep-master/
  cep.config.ts          ← konfiguracja rozszerzenia (id: com.ultracaps.cep, host: PPRO)
  package.json           ← skrypty npm (build, dev, zxp, symlink…)
  src/js/main/           ← UI panelu (React 19 + TypeScript + SCSS)
    main.tsx             ← główny widok
    lib/pipeline.ts      ← eksport audio → odpalenie Pythona → import SRT
    lib/settings.ts      ← ustawienia + automatyczne szukanie python.exe
    lib/cache.ts, theme.ts
  src/jsx/ppro/          ← ExtendScript (strona Premiere): eksport audio, insertCaptions()
  src/python/            ← silnik: engine.py, captions.py, magnets.py
  src/shared/            ← typy wspólne JS ↔ ExtendScript
```

Szkielet projektu to [Bolt CEP](https://github.com/hyperbrew/bolt-cep) (Vite + vite-cep-plugin). Folder `src/python` jest kopiowany do zbudowanego pluginu (`copyAssets: ["python"]`).

---

## Wymagania

| Rzecz | Wersja / uwagi |
|---|---|
| Windows | 10 lub 11, 64-bit |
| Adobe Premiere Pro | 2024 lub nowszy |
| Node.js | 20+ (testowane na 24.x) — https://nodejs.org |
| Python | **3.10.x** (testowane na 3.10.11) — https://www.python.org/downloads/release/python-31011/ |
| GPU (opcjonalnie) | NVIDIA z aktualnym sterownikiem — bez tego działa na CPU (dużo wolniej) |
| Dysk | ~10 GB (torch + CUDA ~5 GB, model large-v3 ~3 GB pobierany przy pierwszym użyciu) |

Sprawdź:
```powershell
node --version
py -3.10 --version
nvidia-smi
```
Jeśli `py -3.10` nie działa → zainstaluj Pythona 3.10 (zaznacz „Add to PATH” i „py launcher”). Jeśli `nvidia-smi` nie działa → brak GPU NVIDIA lub sterownika; idź ścieżką CPU w kroku 2.

---

## Krok 1 — PlayerDebugMode (wymagane dla niepodpisanych rozszerzeń)

Premiere nie załaduje panelu z folderu bez tego. Ustaw dla wszystkich wersji CSXS (nie zaszkodzi):

```powershell
foreach ($v in 9,10,11,12,13) { reg add "HKCU\Software\Adobe\CSXS.$v" /v PlayerDebugMode /t REG_SZ /d 1 /f }
```

Sprawdź: `reg query "HKCU\Software\Adobe\CSXS.11" /v PlayerDebugMode` → `1`.

---

## Krok 2 — Środowisko Pythona (silnik napisów)

Panel **sam szuka** Pythona w `%APPDATA%\MindCut\venv\Scripts\python.exe` (ścieżka odziedziczona po innym narzędziu autora). Najprościej utworzyć venv właśnie tam — wtedy nic nie trzeba wskazywać ręcznie.

```powershell
py -3.10 -m venv "$env:APPDATA\MindCut\venv"
$py = "$env:APPDATA\MindCut\venv\Scripts\python.exe"
& $py -m pip install --upgrade pip
```

### 2a. Wariant GPU (NVIDIA) — zalecany

```powershell
& $py -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu128
& $py -m pip install whisperx==3.8.6 soundfile soxr librosa
& $py -m pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12>=9,<10"
```

Paczki `nvidia-*` są potrzebne, bo `ctranslate2` (pod spodem faster-whisper) szuka cuBLAS/cuDNN. `engine.py` sam dopina ich DLL-ki z `site-packages/nvidia/*/bin` (funkcja `wire_nvidia_dlls`), więc **CUDA Toolkit NIE jest potrzebny**.

### 2b. Wariant CPU (bez karty NVIDIA)

```powershell
& $py -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cpu
& $py -m pip install whisperx==3.8.6 soundfile soxr librosa
```

W panelu ustaw potem urządzenie na CPU (albo zostaw CUDA — silnik i tak spadnie na CPU, gdy GPU nie działa). Na CPU warto wybrać mniejszy model (np. `medium` / `small`).

### Uwaga: pip może nadpisać torch
`whisperx` czasem pociąga inną wersję `torch` z PyPI (wersja CPU). Po instalacji sprawdź:

```powershell
& $py -c "import torch, whisperx, soundfile, soxr; print(torch.__version__, torch.cuda.is_available())"
```

Dla GPU oczekiwane: `2.8.0+cu128 True`. Jeśli jest `+cpu` albo `False` na maszynie z NVIDIA → przeinstaluj torch poleceniem z 2a z dopiskiem `--force-reinstall --no-deps`.

Wersje, które działają u autora (punkt odniesienia): `torch 2.8.0+cu128`, `whisperx 3.8.6`, `faster-whisper 1.2.1`, `ctranslate2 4.8.1`, `numpy 2.2.6`, `soundfile 0.14.0`, `soxr 1.1.0`, `librosa 0.11.0`, `nvidia-cublas-cu12 12.9.x`, `nvidia-cudnn-cu12 9.x`.

Modele Whisper i modele wyrównania (wav2vec2) pobierają się **automatycznie z HuggingFace przy pierwszym uruchomieniu** — pierwsze generowanie potrwa dłużej. Token HF nie jest potrzebny (diaryzacja nie jest używana).

---

## Krok 3 — Budowa panelu

Z folderu `bolt-cep-master`:

```powershell
cd bolt-cep-master
npm install
npm run build
```

`npm run build` kompiluje TS, buduje do `dist/cep` **i tworzy symlink** w folderze rozszerzeń Adobe:
`%APPDATA%\Adobe\CEP\extensions\com.ultracaps.cep` → `...\bolt-cep-master\dist\cep`

Sprawdź:
```powershell
Get-Item "$env:APPDATA\Adobe\CEP\extensions\com.ultracaps.cep" | Select-Object FullName, LinkType, Target
Test-Path "$env:APPDATA\Adobe\CEP\extensions\com.ultracaps.cep\python\engine.py"
```

Jeśli symlinku nie ma (np. brak uprawnień do tworzenia linków):
- spróbuj `npm run symlink`, albo
- włącz **Tryb dewelopera** w Windows (Ustawienia → Dla deweloperów), albo
- po prostu **skopiuj** zawartość `dist\cep` do `%APPDATA%\Adobe\CEP\extensions\com.ultracaps.cep\` (wtedy po każdej zmianie kodu trzeba kopiować ponownie).

> Uwaga: `cep.config.ts` wskazuje ikony w `./src/assets/*.png`, których nie ma w repo. Build działa bez nich (panel po prostu nie ma ikony). Jeśli build by się o to wywalał — dodaj dowolne PNG 23×23 pod tymi nazwami.

---

## Krok 4 — Uruchomienie w Premiere

1. Zrestartuj Premiere Pro (po zmianie rejestru i po pierwszym buildzie restart jest konieczny).
2. **Okno → Rozszerzenia → ULTRA CAPS** (ang. *Window → Extensions → ULTRA CAPS*).
3. Jeśli na górze panelu jest ostrzeżenie o Pythonie → rozwiń **„Zaawansowane”** i wklej pełną ścieżkę do `python.exe` z kroku 2 (np. `C:\Users\<user>\AppData\Roaming\MindCut\venv\Scripts\python.exe`).
4. Otwórz sekwencję, ustaw In/Out (lub zakres w panelu), wybierz ścieżki audio i kliknij przycisk generowania.

Ustawienia panelu zapisują się w `%APPDATA%\ULTRA CAPS\settings.json` (dokładnie: folder `userData` CEP).

---

## Tryb deweloperski (opcjonalnie)

- `npm run dev` — serwer Vite z HMR na porcie 3000 (panel w Premiere ładuje się wtedy z localhost). Najpierw musi być zrobiony `npm run build` choć raz.
- Debug panelu: przy otwartym panelu wejdź w Chrome na `http://localhost:8860` (DevTools CEP).
- Test silnika bez Premiere: `engine.py <spec.json>` — format `spec.json` opisany w nagłówku `src/python/engine.py`. Silnik wypisuje na stdout linie JSON `{"type":"progress"|"done"|"error", ...}`.
- `npm run zxp` — paczka ZXP do dystrybucji (hasło certyfikatu w `cep.config.ts` to placeholder `password`).

---

## Najczęstsze problemy

| Objaw | Przyczyna / rozwiązanie |
|---|---|
| Brak „ULTRA CAPS” w menu Rozszerzenia | PlayerDebugMode nieustawiony dla danej wersji CSXS, brak symlinku/kopii w `%APPDATA%\Adobe\CEP\extensions`, albo Premiere nie był zrestartowany. |
| Panel pusty / biały | Uruchomiony build „dev”, a `npm run dev` nie działa. Zrób `npm run build` i zrestartuj Premiere. |
| „Nie znaleziono pliku python.exe” | Wskaż ścieżkę w „Zaawansowane” albo utwórz venv w `%APPDATA%\MindCut\venv` (krok 2). |
| `ModuleNotFoundError: whisperx` (lub soundfile/soxr) | Paczki zainstalowane w innym Pythonie niż wskazany w panelu. Instaluj przez `& $py -m pip ...`. |
| Błędy `cudnn` / `cublas` / `cudnn_ops64_9.dll` | Doinstaluj `nvidia-cublas-cu12` i `nvidia-cudnn-cu12` (9.x) do tego samego venv. Silnik i tak spadnie na CPU. |
| Bardzo wolno | Działa na CPU — sprawdź `torch.cuda.is_available()` (krok 2) albo wybierz mniejszy model. |
| Pierwsze uruchomienie „wisi” na ładowaniu modelu | Pobiera się model z HuggingFace (~3 GB dla large-v3). Poczekaj; potrzebny internet. |
