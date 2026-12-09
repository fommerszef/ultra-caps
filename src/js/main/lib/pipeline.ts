import { child_process, fs, os, path } from "../../lib/cep/node";
import { csi, evalTS } from "../../lib/utils/bolt";
import type { SequenceInfo } from "../../../shared/types";
import { Settings, toEngineSettings } from "./settings";
import {
  audioCachePath,
  CachedWord,
  dropAudio,
  hasAudio,
  hashKey,
  pruneCache,
  readTranscript,
  writeTranscript,
} from "./cache";

export interface Caption {
  start_frame: number;
  end_frame: number;
  text: string;
}

/** Skąd wzięła się transkrypcja. */
export type RunSource = "fresh" | "audio-cache" | "transcript-cache";

export interface RunResult {
  count: number;
  language: string;
  device: string;
  srtPath: string;
  source: RunSource;
  cutCount: number;
  /** Przecięcia bez zmiany obrazu, które nie dzielą napisów. */
  skippedEdits: number;
}

interface EngineResult {
  segments: Caption[];
  language: string;
  device: string;
  words: CachedWord[] | null;
  /** Koniec zakresu z długości audio (tylko tryb „full”). */
  range_end_sec?: number;
}

export type ProgressFn = (pct: number, message: string) => void;

export class CancelledError extends Error {
  constructor() {
    super("Anulowano");
    this.name = "CancelledError";
  }
}

const WAV_PRESET_NAME = "Waveform Audio 48kHz 16-bit.epr";

const findWavPreset = (): string | null => {
  try {
    const appDir = path.dirname(csi.getSystemPath("hostApplication"));
    const direct = path.join(appDir, "MediaIO", "systempresets", "3F3F3F3F_57415645", WAV_PRESET_NAME);
    if (fs.existsSync(direct)) return direct;
    // Inny układ instalacji — szukamy po nazwie.
    const root = path.join(appDir, "MediaIO", "systempresets");
    for (const dir of fs.readdirSync(root)) {
      const candidate = path.join(root, dir, WAV_PRESET_NAME);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    // brak
  }
  return null;
};

/** Zmienne środowiskowe Node (w panelu CEP `process` nie jest globalny). */
const nodeEnv = (): Record<string, string> => {
  try {
    return { ...require("process").env };
  } catch {
    try {
      return { ...(window as any).cep_node.process.env };
    } catch {
      return {};
    }
  }
};

const enginePath = () => path.join(csi.getSystemPath("extension"), "python", "engine.py");

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/**
 * Klatka → czas SRT. Zaokrąglamy w górę (≤1 ms po początku klatki), więc
 * Premiere trafia w tę samą klatkę, czy przy imporcie zaokrągla, czy obcina.
 */
const srtTime = (frame: number, fps: number) => {
  const totalMs = Math.ceil((frame * 1000) / fps - 1e-6);
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
};

/** Format 1:1 jak w MIND CUT (UTF-8 bez BOM, końce linii \n) — sprawdzony w Premiere. */
export const buildSrt = (captions: Caption[], fps: number) =>
  captions
    .map((c, i) => `${i + 1}\n${srtTime(c.start_frame, fps)} --> ${srtTime(c.end_frame, fps)}\n${c.text}\n`)
    .join("\n");

const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "Sekwencja";

const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

/** Folder na SRT: obok projektu, a gdy się nie da (brak zapisu, dysk tylko do odczytu) — Dokumenty. */
const ensureOutputDir = (info: SequenceInfo) => {
  const candidates = [
    info.projectDir ? path.join(info.projectDir, "ULTRA CAPS") : "",
    path.join(os.homedir(), "Documents", "ULTRA CAPS"),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {
      // następny
    }
  }
  throw new Error("Nie mogę utworzyć folderu na plik SRT (ani obok projektu, ani w Dokumentach).");
};

/** Nazwa pliku, która jeszcze nie istnieje (dwa uruchomienia w tej samej sekundzie). */
const uniquePath = (dir: string, base: string, ext: string) => {
  let candidate = path.join(dir, `${base}${ext}`);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
};

const runEngine = (
  pythonPath: string,
  specPath: string,
  onProgress: ProgressFn,
  signal: { cancelled: boolean; kill?: () => void }
): Promise<EngineResult> =>
  new Promise((resolve, reject) => {
    const script = enginePath();
    const child = child_process.spawn(pythonPath, ["-X", "utf8", script, specPath], {
      cwd: path.dirname(script),
      windowsHide: true,
      // ULTRACAPS_WATCH_STDIN: silnik kończy pracę sam, gdy panel/Premiere zniknie
      // (stdin zostaje otwarte przez cały czas życia procesu — nie zamykamy go).
      env: { ...nodeEnv(), PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", ULTRACAPS_WATCH_STDIN: "1" },
    });
    signal.kill = () => {
      try {
        child.kill();
      } catch {
        // już zamknięty
      }
    };

    let buffer = "";
    const stderr: string[] = [];
    let done: any = null;
    let error: string | null = null;

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.type === "progress") onProgress(msg.pct, msg.msg);
          else if (msg.type === "done") done = msg.data;
          else if (msg.type === "error") error = msg.msg;
        } catch {
          // nie-JSON z bibliotek
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      console.log("[engine]", text);
      stderr.push(text);
      if (stderr.length > 200) stderr.shift();
    });
    child.on("error", (e: Error) => reject(new Error(`Nie mogę uruchomić Pythona: ${e.message}`)));
    child.on("close", (code: number | null) => {
      if (signal.cancelled) return reject(new CancelledError());
      if (done) return resolve(done);
      const tail = stderr.join("").trim().split(/\r?\n/).slice(-6).join("\n");
      reject(new Error(error || `Silnik zakończył się kodem ${code}.${tail ? "\n" + tail : ""}`));
    });
  });

export interface GenerateOptions {
  settings: Settings;
  info: SequenceInfo;
  audioTracks: number[];
  cutTracks: number[];
  /** Pomija pamięć: renderuje audio i rozpoznaje mowę od nowa. */
  force: boolean;
}

export const generateCaptions = async (
  { settings, info, audioTracks, cutTracks, force }: GenerateOptions,
  onProgress: ProgressFn,
  signal: { cancelled: boolean; kill?: () => void }
): Promise<RunResult> => {
  if (!settings.pythonPath || !fs.existsSync(settings.pythonPath)) {
    throw new Error("Nie znaleziono Pythona. Ustaw ścieżkę w sekcji Zaawansowane.");
  }
  if (!fs.existsSync(enginePath())) throw new Error("Brak silnika napisów w folderze pluginu.");
  if (audioTracks.length === 0) throw new Error("Zaznacz co najmniej jedną ścieżkę audio.");

  const useInOut = settings.scope === "inout" && info.inPointSec !== null && info.outPointSec !== null;
  const rangeStart = useInOut ? (info.inPointSec as number) : 0;
  const rangeEnd = useInOut ? (info.outPointSec as number) : info.durationSec;

  onProgress(1, "Sprawdzam montaż…");
  const scan = await evalTS("scanTimeline", audioTracks, settings.snapToCuts ? cutTracks : [], rangeStart, rangeEnd);
  if (!scan.ok) throw new Error(scan.message);
  const cuts = settings.snapToCuts ? scan.cutsSec : [];

  // Klucze pamięci: montaż audio + zakres (audio) oraz + model/język/słownik (transkrypcja).
  const audioKey = hashKey({
    v: 2, // podbić przy zmianie formatu pamięci
    seq: info.id,
    fps: Math.round(info.fps * 1000),
    range: [Math.round(rangeStart * 1000), Math.round(rangeEnd * 1000)],
    tracks: audioTracks,
    fingerprint: scan.audioFingerprint,
  });
  const transcriptKey = hashKey({
    audioKey,
    model: settings.model,
    language: settings.language,
    prompt: settings.initialPrompt.trim(),
  });

  const jobDir = path.join(os.tmpdir(), "ULTRA CAPS", stamp());
  fs.mkdirSync(jobDir, { recursive: true });
  const specPath = path.join(jobDir, "spec.json");
  const base = {
    offset_sec: rangeStart,
    range_end_sec: rangeEnd,
    fps: info.fps,
    cuts_sec: cuts,
    settings: toEngineSettings(settings),
  };

  try {
    let result: EngineResult;
    let source: RunSource;
    const cached = force ? null : readTranscript(transcriptKey);

    if (cached) {
      source = "transcript-cache";
      onProgress(60, "Montaż bez zmian — układam napisy z pamięci…");
      fs.writeFileSync(
        specPath,
        JSON.stringify({
          ...base,
          // Koniec zakresu zapamiętany z długości audio (dokładniejszy niż wyliczenie z osi czasu).
          range_end_sec: cached.rangeEnd ?? rangeEnd,
          mode: "layout",
          words: cached.words,
          language: cached.language,
        }),
        "utf8"
      );
      result = await runEngine(settings.pythonPath, specPath, onProgress, signal);
      result.language = cached.language;
    } else {
      let audioPath: string;
      let audioCacheOut: string | null = null;
      if (!force && hasAudio(audioKey)) {
        source = "audio-cache";
        audioPath = audioCachePath(audioKey);
        onProgress(3, "Audio bez zmian — pomijam eksport…");
      } else {
        source = "fresh";
        const preset = findWavPreset();
        if (!preset) throw new Error("Nie znaleziono presetu WAV w instalacji Premiere.");
        audioPath = path.join(jobDir, "audio.wav");
        audioCacheOut = audioCachePath(audioKey);
        onProgress(1, "Eksportuję dźwięk z sekwencji…");
        // Premiere jest zajęty na czas eksportu — to normalne.
        const exported = await evalTS("exportSequenceAudio", audioPath, preset, useInOut, audioTracks);
        if (!exported.ok) throw new Error(exported.message);
      }
      if (signal.cancelled) throw new CancelledError();

      fs.writeFileSync(
        specPath,
        JSON.stringify({ ...base, mode: "full", audio_path: audioPath, audio_cache_out: audioCacheOut }),
        "utf8"
      );
      try {
        result = await runEngine(settings.pythonPath, specPath, onProgress, signal);
      } catch (e) {
        // Kopia audio mogła być uszkodzona — usuwamy ją, następne kliknięcie wyrenderuje od nowa.
        if (source === "audio-cache" && !(e instanceof CancelledError)) {
          dropAudio(audioKey);
          const message = e instanceof Error ? e.message : String(e);
          throw new Error(`${message}\nUsunąłem zapamiętane audio — kliknij „Generuj” ponownie, żeby wyrenderować je od nowa.`);
        }
        throw e;
      }
      if (result.words) writeTranscript(transcriptKey, result.words, result.language, result.range_end_sec);
      pruneCache();
    }

    if (signal.cancelled) throw new CancelledError();
    if (!result.segments.length) throw new Error("Nie wykryto mowy w wybranym zakresie.");

    onProgress(98, "Wstawiam napisy do sekwencji…");
    const dir = ensureOutputDir(info);
    const srtPath = uniquePath(dir, `${safeName(info.name)} ${stamp()}`, ".srt");
    fs.writeFileSync(srtPath, buildSrt(result.segments, info.fps), "utf8");

    const inserted = await evalTS("insertCaptions", srtPath);
    if (!inserted.ok) throw new Error(`${inserted.message}\nPlik SRT: ${srtPath}`);

    onProgress(100, "Gotowe");
    return {
      count: result.segments.length,
      language: result.language,
      device: result.device,
      srtPath,
      source,
      cutCount: cuts.length,
      skippedEdits: settings.snapToCuts ? scan.skippedEdits : 0,
    };
  } finally {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // tymczasowy folder zostanie
    }
  }
};
