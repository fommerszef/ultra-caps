import { fs, os, path } from "../../lib/cep/node";
import { csi } from "../../lib/utils/bolt";
import { writeFileAtomic } from "./cache";

export type CaseMode = "sentence" | "lower" | "upper" | "asis";

export interface Settings {
  scope: "inout" | "all";
  language: string;
  model: string;
  device: "cuda" | "cpu";
  initialPrompt: string;

  maxCharsPerLine: number;
  maxLines: number;
  maxWordsPerSegment: number;
  minSegmentFrames: number;
  pauseThresholdMs: number;
  maxHoldSec: number;
  maxDurationSec: number;
  wordStartDelayMs: number;
  wordEndTrimMs: number;

  caseMode: CaseMode;
  keepCommas: boolean;
  keepPeriods: boolean;
  keepExclamation: boolean;
  keepQuestion: boolean;
  fillerWords: string;

  snapToCuts: boolean;
  snapThresholdMs: number;

  pythonPath: string;
  openSections: Record<string, boolean>;
  /** Wybrane ścieżki zapamiętane osobno dla każdej sekwencji (klucz: ID sekwencji). */
  trackMemory: Record<string, TrackChoice>;
  /** Ostatni wybór — punkt wyjścia dla nowej sekwencji. */
  lastTracks: TrackChoice | null;
}

export interface TrackChoice {
  audio: number[];
  cut: number[];
}

/** %APPDATA% (Roaming). W panelu CEP nie ma globalnego `process`, więc pytamy CEP. */
const roamingDir = () => {
  try {
    const dir = csi.getSystemPath("userData");
    if (dir) return dir;
  } catch {
    // brak
  }
  try {
    return path.join(os.homedir(), "AppData", "Roaming");
  } catch {
    return "";
  }
};

/** Python z MIND CUT: najpierw z jego config.json, potem standardowa ścieżka venv. */
export const findMindCutPython = () => {
  if (!window.cep) return "";
  const roaming = roamingDir();
  if (!roaming) return "";
  const candidates: string[] = [];
  try {
    const config = JSON.parse(
      fs.readFileSync(path.join(roaming, "MindCut", "config.json"), "utf8").replace(/^\uFEFF/, "")
    );
    if (typeof config.pythonPath === "string") candidates.push(config.pythonPath);
  } catch {
    // brak configu MIND CUT
  }
  candidates.push(path.join(roaming, "MindCut", "venv", "Scripts", "python.exe"));
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      // dalej
    }
  }
  return candidates[candidates.length - 1];
};

const defaultPython = findMindCutPython;

export const DEFAULT_SETTINGS: Settings = {
  scope: "inout",
  language: "auto",
  model: "large-v3",
  device: "cuda",
  initialPrompt: "",

  maxCharsPerLine: 42,
  maxLines: 2,
  maxWordsPerSegment: 1,
  minSegmentFrames: 10,
  pauseThresholdMs: 300,
  maxHoldSec: 2,
  maxDurationSec: 5,
  wordStartDelayMs: 0,
  wordEndTrimMs: 120,

  caseMode: "sentence",
  keepCommas: true,
  keepPeriods: true,
  keepExclamation: true,
  keepQuestion: true,
  fillerWords: "yyy,eee,hmm,yyyy,eeee,mhm,eem,yy",

  snapToCuts: true,
  snapThresholdMs: 200,

  pythonPath: "",
  openSections: { layout: false, text: false, advanced: false },
  trackMemory: {},
  lastTracks: null,
};

const settingsPath = () => {
  let base = "";
  try {
    base = csi.getSystemPath("userData");
  } catch {
    base = "";
  }
  if (!base) base = os.homedir();
  return path.join(base, "ULTRA CAPS", "settings.json");
};

export const loadSettings = (): Settings => {
  const fallback = { ...DEFAULT_SETTINGS, pythonPath: defaultPython() };
  if (!window.cep) return fallback;
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    const merged: any = { ...fallback };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      const value = raw[key];
      const def = (DEFAULT_SETTINGS as any)[key];
      if (value !== undefined && value !== null && typeof value === typeof def) merged[key] = value;
      else if (key === "lastTracks" && value && Array.isArray(value.audio)) merged[key] = value;
    }
    // Pusta albo nieistniejąca ścieżka → szukamy Pythona od nowa.
    if (!merged.pythonPath || !fs.existsSync(merged.pythonPath)) merged.pythonPath = fallback.pythonPath;
    merged.openSections = { ...DEFAULT_SETTINGS.openSections, ...(raw.openSections || {}) };
    return merged as Settings;
  } catch {
    return fallback;
  }
};

export const saveSettings = (settings: Settings) => {
  if (!window.cep) return;
  try {
    const file = settingsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Przez plik tymczasowy — przerwany zapis nie skasuje ustawień.
    writeFileAtomic(file, JSON.stringify(settings, null, 2));
  } catch (e) {
    console.error("Nie zapisałem ustawień", e);
  }
};

/** Klucze, których oczekuje python/captions.py i engine.py. */
export const toEngineSettings = (s: Settings) => ({
  model_size: s.model,
  language: s.language,
  device: s.device,
  initial_prompt: s.initialPrompt,
  condition_on_previous_text: false,
  max_chars_per_line: s.maxCharsPerLine,
  max_lines_per_segment: s.maxLines,
  max_words_per_segment: s.maxWordsPerSegment,
  min_segment_frames: s.minSegmentFrames,
  pause_threshold_ms: s.pauseThresholdMs,
  max_hold_sec: s.maxHoldSec,
  max_duration_sec: s.maxDurationSec,
  word_start_delay_ms: s.wordStartDelayMs,
  word_end_trim_ms: s.wordEndTrimMs,
  break_on_punctuation: true,
  strip_filler_words: s.fillerWords,
  capitalize_sentences: s.caseMode === "sentence",
  all_lowercase: s.caseMode === "lower",
  all_caps: s.caseMode === "upper",
  punctuation_commas: s.keepCommas,
  punctuation_periods: s.keepPeriods,
  punctuation_exclamation: s.keepExclamation,
  punctuation_question: s.keepQuestion,
  snap_to_cuts: s.snapToCuts,
  snap_threshold_ms: s.snapThresholdMs,
});
