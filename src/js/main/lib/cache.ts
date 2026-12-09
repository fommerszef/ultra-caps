import { crypto, fs, os, path } from "../../lib/cep/node";
import { csi } from "../../lib/utils/bolt";

/**
 * Pamięć między uruchomieniami:
 *  - transkrypcja (słowa z czasami) — klucz: montaż audio + zakres + model/język/słownik,
 *  - audio 16 kHz — klucz: montaż audio + zakres (przy zmianie modelu nie renderujemy od nowa).
 * Wszystko w %APPDATA%/ULTRA CAPS/cache, najstarsze pliki są usuwane.
 */

const KEEP_TRANSCRIPTS = 40;
const KEEP_AUDIO = 3;

export interface CachedWord {
  word: string;
  start: number;
  end: number;
}

export interface CachedTranscript {
  words: CachedWord[];
  language: string;
  createdAt: number;
  /** Koniec zakresu z długości wyrenderowanego audio (sekundy od początku sekwencji). */
  rangeEnd?: number;
}

/** Zapis przez plik tymczasowy — przerwany zapis nie zostawia uszkodzonego pliku. */
export const writeFileAtomic = (file: string, content: string) => {
  const tmp = `${file}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, file);
};

const root = () => {
  let base = "";
  try {
    base = csi.getSystemPath("userData");
  } catch {
    base = "";
  }
  if (!base) base = path.join(os.homedir(), "AppData", "Roaming");
  return path.join(base, "ULTRA CAPS", "cache");
};

const dir = (kind: "transcripts" | "audio") => {
  const d = path.join(root(), kind);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

export const hashKey = (value: unknown) =>
  crypto.createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 24);

export const audioCachePath = (audioKey: string) => path.join(dir("audio"), `${audioKey}.wav`);

export const hasAudio = (audioKey: string) => {
  try {
    const file = audioCachePath(audioKey);
    if (fs.statSync(file).size <= 44) return false;
    const now = new Date();
    fs.utimesSync(file, now, now); // używane — czyszczenie usuwa najdawniej używane
    return true;
  } catch {
    return false;
  }
};

/** Usuwa kopię audio (np. gdy okazała się uszkodzona). */
export const dropAudio = (audioKey: string) => {
  try {
    fs.unlinkSync(audioCachePath(audioKey));
  } catch {
    // już nie ma
  }
};

const transcriptPath = (key: string) => path.join(dir("transcripts"), `${key}.json`);

export const readTranscript = (key: string): CachedTranscript | null => {
  try {
    const data = JSON.parse(fs.readFileSync(transcriptPath(key), "utf8"));
    if (!Array.isArray(data.words)) return null;
    // „Dotknij” pliku, żeby czyszczenie usuwało najdawniej używane.
    const now = new Date();
    fs.utimesSync(transcriptPath(key), now, now);
    return data as CachedTranscript;
  } catch {
    return null;
  }
};

export const writeTranscript = (key: string, words: CachedWord[], language: string, rangeEnd?: number) => {
  try {
    const data: CachedTranscript = { words, language, createdAt: Date.now(), rangeEnd };
    writeFileAtomic(transcriptPath(key), JSON.stringify(data));
  } catch (e) {
    console.error("Nie zapisałem transkrypcji", e);
  }
};

const prune = (kind: "transcripts" | "audio", keep: number) => {
  try {
    const d = dir(kind);
    const files = fs
      .readdirSync(d)
      .map((name) => {
        const full = path.join(d, name);
        return { full, time: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.time - a.time);
    for (const f of files.slice(keep)) {
      try {
        fs.unlinkSync(f.full);
      } catch {
        // plik w użyciu
      }
    }
  } catch {
    // brak folderu
  }
};

export const pruneCache = () => {
  prune("transcripts", KEEP_TRANSCRIPTS);
  prune("audio", KEEP_AUDIO);
};
