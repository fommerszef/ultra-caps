import React, { useCallback, useEffect, useRef, useState } from "react";
import { evalTS } from "../lib/utils/bolt";
import { fs } from "../lib/cep/node";
import type { SequenceInfo } from "../../shared/types";
import {
  ActionButton,
  AlertIcon,
  Button,
  CheckCircleIcon,
  Checkbox,
  Field,
  NumberField,
  ProgressBar,
  RefreshIcon,
  Row,
  Section,
  Segmented,
  Select,
  TextField,
  ToggleChip,
} from "./components/ui";
import { CaseMode, DEFAULT_SETTINGS, loadSettings, saveSettings, Settings, TrackChoice } from "./lib/settings";
import { CancelledError, generateCaptions, RunResult } from "./lib/pipeline";
import "./main.scss";

const LANGUAGES = [
  { value: "auto", label: "Wykryj automatycznie" },
  { value: "pl", label: "Polski" },
  { value: "en", label: "Angielski" },
  { value: "de", label: "Niemiecki" },
  { value: "es", label: "Hiszpański" },
  { value: "fr", label: "Francuski" },
  { value: "it", label: "Włoski" },
  { value: "pt", label: "Portugalski" },
  { value: "uk", label: "Ukraiński" },
  { value: "ru", label: "Rosyjski" },
  { value: "cs", label: "Czeski" },
  { value: "nl", label: "Niderlandzki" },
];

const MODELS = [
  { value: "large-v3", label: "Large v3 (najlepsza jakość)" },
  { value: "large-v2", label: "Large v2" },
  { value: "medium", label: "Medium (szybszy)" },
];

const CASE_MODES: { value: CaseMode; label: string }[] = [
  { value: "sentence", label: "Jak w zdaniu" },
  { value: "asis", label: "Bez zmian" },
  { value: "lower", label: "małe litery" },
  { value: "upper", label: "WIELKIE LITERY" },
];

const timecode = (sec: number, fps: number) => {
  const rate = Math.round(fps) || 30;
  const total = Math.round(sec * fps);
  const f = total % rate;
  const s = Math.floor(total / rate);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}:${p(f)}`;
};

const duration = (sec: number) => {
  // Najpierw zaokrąglenie całości — inaczej 119,6 s dałoby „1 min 60 s”.
  const total = Math.max(0, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  return m > 0 ? `${m} min ${s} s` : `${s} s`;
};

/** Polska odmiana: 1 napis, 2 napisy, 5 napisów. */
const plural = (n: number, one: string, few: string, many: string) => {
  if (n === 1) return one;
  const d = n % 10;
  const t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
};

/** Domyślne nazwy ścieżek z Premiere — takich nie powtarzamy na przycisku. */
const DEFAULT_TRACK_NAME = /^(audio|video|dźwięk|dzwiek|wideo|obraz)\s*\d+$/i;

const trackLabel = (t: { name: string; label: string }) => {
  const label = (t.label || "").trim();
  if (!label || label === t.name || DEFAULT_TRACK_NAME.test(label)) return t.name;
  return `${t.name} · ${label}`;
};

const fpsLabel = (fps: number) => {
  const r = Math.round(fps * 100) / 100;
  return `${r % 1 === 0 ? r.toFixed(0) : r.toFixed(2)} kl/s`;
};

type Status =
  | { kind: "idle" }
  | { kind: "running"; pct: number; message: string }
  | { kind: "done"; result: RunResult }
  | { kind: "error"; message: string };

export const App = () => {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [info, setInfo] = useState<SequenceInfo | null>(null);
  const [infoMessage, setInfoMessage] = useState("Wczytuję sekwencję…");
  const [tracks, setTracks] = useState<number[]>([]);
  const [cutTracks, setCutTracks] = useState<number[]>([]);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const signal = useRef<{ cancelled: boolean; kill?: () => void }>({ cancelled: false });
  const sequenceKey = useRef("");
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      settingsRef.current = next;
      return next;
    });
  }, []);

  /** Wybór ścieżek dla sekwencji: zapamiętany → ostatni użyty → domyślny. */
  const pickTracks = (seq: SequenceInfo): TrackChoice => {
    const audioValid = (list: number[]) => list.filter((i) => i < seq.audioTracks.length);
    const videoValid = (list: number[]) => list.filter((i) => i < seq.videoTracks.length);
    const s = settingsRef.current;
    const remembered = s.trackMemory[seq.id];
    if (remembered) return { audio: audioValid(remembered.audio), cut: videoValid(remembered.cut) };
    const fallbackAudio = seq.audioTracks.filter((t) => !t.muted && t.clipCount > 0).map((t) => t.index);
    const firstVideo = seq.videoTracks.find((t) => t.clipCount > 0);
    const fallbackCut = firstVideo ? [firstVideo.index] : [];
    if (s.lastTracks) {
      const audio = audioValid(s.lastTracks.audio);
      const cut = videoValid(s.lastTracks.cut);
      return { audio: audio.length ? audio : fallbackAudio, cut: cut.length ? cut : fallbackCut };
    }
    return { audio: fallbackAudio, cut: fallbackCut };
  };

  const rememberTracks = (choice: TrackChoice) => {
    if (!info) return;
    const memory = { ...settingsRef.current.trackMemory, [info.id]: choice };
    // Nie trzymamy w nieskończoność — ostatnie 100 sekwencji wystarczy.
    const keys = Object.keys(memory);
    if (keys.length > 100) delete memory[keys[0]];
    update({ trackMemory: memory, lastTracks: choice });
  };

  const toggleSection = (key: string) =>
    update({ openSections: { ...settings.openSections, [key]: !settings.openSections[key] } });

  const lastInfoJson = useRef("");
  const refreshing = useRef(false);

  const refresh = useCallback(async () => {
    if (!window.cep) {
      setInfoMessage("Panel działa tylko w Premiere Pro.");
      return;
    }
    if (refreshing.current) return; // poprzednie zapytanie jeszcze trwa
    refreshing.current = true;
    try {
      const res = await evalTS("getSequenceInfo");
      // Bez zmian → bez przerysowania panelu.
      const json = JSON.stringify(res);
      if (json === lastInfoJson.current) return;
      lastInfoJson.current = json;
      setInfo(res.sequence);
      setInfoMessage(res.ok ? "" : res.message);
      const seq = res.sequence;
      if (seq) {
        const key = `${seq.id}|${seq.audioTracks.length}|${seq.videoTracks.length}`;
        if (key !== sequenceKey.current) {
          sequenceKey.current = key;
          const choice = pickTracks(seq);
          setTracks(choice.audio);
          setCutTracks(choice.cut);
        }
      }
    } catch (e: any) {
      lastInfoJson.current = "";
      setInfo(null);
      setInfoMessage(`Nie mogę odczytać sekwencji: ${e?.message || e}`);
    } finally {
      refreshing.current = false;
    }
  }, []);

  const runningRef = useRef(false);
  runningRef.current = status.kind === "running";

  // Panel sam śledzi zmiany In/Out, sekwencji i ścieżek (co 1,5 s, tylko gdy jest widoczny i nic nie trwa).
  useEffect(() => {
    refresh();
    const tick = () => {
      if (!runningRef.current && document.visibilityState !== "hidden") refresh();
    };
    const timer = window.setInterval(tick, 1500);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [refresh]);

  const openPythonSettings = () => {
    update({ openSections: { ...settingsRef.current.openSections, advanced: true } });
    window.setTimeout(() => document.getElementById("uc-python")?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  };

  const hasInOut = !!info && info.inPointSec !== null && info.outPointSec !== null;
  const scope = settings.scope === "inout" && hasInOut ? "inout" : "all";
  const rangeStart = scope === "inout" && info ? (info.inPointSec as number) : 0;
  const rangeEnd = scope === "inout" && info ? (info.outPointSec as number) : info?.durationSec ?? 0;
  const running = status.kind === "running";
  const pythonOk = !!window.cep && !!settings.pythonPath && fs.existsSync(settings.pythonPath);

  const start = async (force = false) => {
    if (!info) return;
    signal.current = { cancelled: false };
    setStatus({ kind: "running", pct: 0, message: "Przygotowuję…" });
    try {
      const fresh = await evalTS("getSequenceInfo");
      if (!fresh.ok || !fresh.sequence) throw new Error(fresh.message || "Brak aktywnej sekwencji.");
      if (fresh.sequence.id !== info.id) {
        // Użytkownik przełączył sekwencję — odśwież wybór ścieżek zamiast zgadywać.
        await refresh();
        throw new Error("Zmieniła się aktywna sekwencja. Sprawdź ścieżki i kliknij ponownie.");
      }
      setInfo(fresh.sequence);
      const result = await generateCaptions(
        {
          // Zakres decyduje świeży odczyt sekwencji (In/Out mógł się właśnie zmienić).
          settings,
          info: fresh.sequence,
          audioTracks: tracks,
          cutTracks,
          force,
        },
        (pct, message) => setStatus({ kind: "running", pct, message }),
        signal.current
      );
      setStatus({ kind: "done", result });
    } catch (e: any) {
      if (e instanceof CancelledError || signal.current.cancelled) setStatus({ kind: "idle" });
      else setStatus({ kind: "error", message: e?.message || String(e) });
    }
  };

  const cancel = () => {
    signal.current.cancelled = true;
    signal.current.kill?.();
  };

  const toggleIn = (list: number[], index: number) =>
    list.includes(index) ? list.filter((t) => t !== index) : [...list, index].sort((a, b) => a - b);

  const toggleTrack = (index: number) => {
    const next = toggleIn(tracks, index);
    setTracks(next);
    rememberTracks({ audio: next, cut: cutTracks });
  };

  const toggleCutTrack = (index: number) => {
    const next = toggleIn(cutTracks, index);
    setCutTracks(next);
    rememberTracks({ audio: tracks, cut: next });
  };

  return (
    <div className="uc-app">
      <header className="uc-header">
        <div className="uc-header__info">
          <span className="uc-header__title">{info ? info.name : "Brak sekwencji"}</span>
          {info && <span className="uc-header__meta">{fpsLabel(info.fps)} · {duration(info.durationSec)}</span>}
        </div>
        <ActionButton title="Odśwież sekwencję" onClick={refresh} disabled={running}>
          <RefreshIcon />
        </ActionButton>
      </header>

      <main className="uc-scroll">
        {infoMessage && (
          <div className="uc-inline-alert">
            <AlertIcon />
            <span>{infoMessage}</span>
          </div>
        )}
        {window.cep && !pythonOk && (
          <div className="uc-inline-alert">
            <AlertIcon />
            <div className="uc-inline-alert__body">
              <span>Nie znaleziono Pythona ze środowiska MIND CUT.</span>
              <button type="button" className="uc-link" onClick={openPythonSettings}>
                Wskaż python.exe w „Zaawansowane”
              </button>
            </div>
          </div>
        )}

        <Section title="Zakres">
          <Segmented
            value={scope}
            onChange={(v) => update({ scope: v })}
            options={[
              { value: "inout", label: "In / Out", disabled: !hasInOut },
              { value: "all", label: "Cała sekwencja" },
            ]}
          />
          {info && (
            <p className="uc-help">
              {timecode(rangeStart, info.fps)} – {timecode(rangeEnd, info.fps)} · {duration(Math.max(0, rangeEnd - rangeStart))}
              {!hasInOut && " · ustaw In i Out na osi czasu, żeby wybrać fragment"}
            </p>
          )}
        </Section>

        <Section title="Ścieżki audio">
          <div className="uc-chips">
            {info?.audioTracks.map((t) => (
              <ToggleChip
                key={t.index}
                selected={tracks.includes(t.index)}
                muted={t.clipCount === 0}
                title={`${t.label || t.name}${t.clipCount === 0 ? " (pusta)" : ""}${t.muted ? " (wyciszona)" : ""}`}
                onClick={() => toggleTrack(t.index)}
              >
                {trackLabel(t)}
              </ToggleChip>
            ))}
          </div>
          <p className="uc-help">Zaznacz ścieżki z głosem. Pozostałe (np. muzyka) zostaną pominięte.</p>
        </Section>

        <Section title="Cięcia">
          <Checkbox checked={settings.snapToCuts} onChange={(v) => update({ snapToCuts: v })}>
            Dopasuj napisy do cięć
          </Checkbox>
          {settings.snapToCuts && (
            <>
              <div className="uc-chips">
                {info?.videoTracks.map((t) => (
                  <ToggleChip
                    key={t.index}
                    selected={cutTracks.includes(t.index)}
                    muted={t.clipCount === 0}
                    title={`${t.label || t.name}${t.clipCount === 0 ? " (pusta)" : ""}`}
                    onClick={() => toggleCutTrack(t.index)}
                  >
                    {trackLabel(t)}
                  </ToggleChip>
                ))}
              </div>
              <Field label="Zasięg przyciągania">
                <NumberField
                  value={settings.snapThresholdMs}
                  min={0}
                  max={1000}
                  step={10}
                  unit="ms"
                  onChange={(v) => update({ snapThresholdMs: v })}
                />
              </Field>
              <p className="uc-help">
                Napis nie przechodzi przez cięcie na zaznaczonych ścieżkach. Start bliżej cięcia niż zasięg przesuwa się
                dokładnie na cięcie.
              </p>
            </>
          )}
        </Section>

        <Section title="Rozpoznawanie mowy">
          <Row>
            <Field label="Język">
              <Select value={settings.language} options={LANGUAGES} onChange={(v) => update({ language: v })} />
            </Field>
            <Field label="Model">
              <Select value={settings.model} options={MODELS} onChange={(v) => update({ model: v })} />
            </Field>
          </Row>
          <Field label="Słownik" hint="Nazwy własne i trudne słowa, np. nicki, nazwy gier. Poprawia pisownię.">
            <TextField
              multiline
              value={settings.initialPrompt}
              placeholder="Bedwars, Minecraft, …"
              onChange={(v) => update({ initialPrompt: v })}
            />
          </Field>
        </Section>

        <Section title="Układ napisów" open={settings.openSections.layout} onToggle={() => toggleSection("layout")}>
          <Row>
            <Field label="Znaki na linię">
              <NumberField value={settings.maxCharsPerLine} min={10} max={80} onChange={(v) => update({ maxCharsPerLine: v })} />
            </Field>
            <Field label="Maks. linii">
              <NumberField value={settings.maxLines} min={1} max={3} onChange={(v) => update({ maxLines: v })} />
            </Field>
          </Row>
          <Row>
            <Field label="Min. długość napisu">
              <NumberField value={settings.minSegmentFrames} min={0} max={60} unit="kl." onChange={(v) => update({ minSegmentFrames: v })} />
            </Field>
            <Field label="Słowa na napis">
              <NumberField value={settings.maxWordsPerSegment} min={1} max={8} onChange={(v) => update({ maxWordsPerSegment: v })} />
            </Field>
          </Row>
          <Row>
            <Field label="Pauza = nowy napis">
              <NumberField value={settings.pauseThresholdMs} min={100} max={2000} step={50} unit="ms" onChange={(v) => update({ pauseThresholdMs: v })} />
            </Field>
            <Field label="Napis po ciszy znika po">
              <NumberField value={settings.maxHoldSec} min={0} max={10} step={0.5} unit="s" onChange={(v) => update({ maxHoldSec: v })} />
            </Field>
          </Row>
          <p className="uc-help">
            Krótsze napisy niż „Min. długość” łączą się z sąsiadem. 0 s przy „znika po” = napis wisi aż do następnego.
          </p>
        </Section>

        <Section title="Tekst" open={settings.openSections.text} onToggle={() => toggleSection("text")}>
          <Field label="Wielkość liter">
            <Select value={settings.caseMode} options={CASE_MODES} onChange={(v) => update({ caseMode: v })} />
          </Field>
          <div className="uc-checks">
            <Checkbox checked={settings.keepCommas} onChange={(v) => update({ keepCommas: v })}>Przecinki</Checkbox>
            <Checkbox checked={settings.keepPeriods} onChange={(v) => update({ keepPeriods: v })}>Kropki</Checkbox>
            <Checkbox checked={settings.keepQuestion} onChange={(v) => update({ keepQuestion: v })}>Pytajniki</Checkbox>
            <Checkbox checked={settings.keepExclamation} onChange={(v) => update({ keepExclamation: v })}>Wykrzykniki</Checkbox>
          </div>
          <Field label="Wycinane wtrącenia" hint="Oddzielone przecinkami.">
            <TextField value={settings.fillerWords} onChange={(v) => update({ fillerWords: v })} />
          </Field>
        </Section>

        <Section title="Zaawansowane" open={settings.openSections.advanced} onToggle={() => toggleSection("advanced")}>
          <Row>
            <Field label="Przesunięcie startu">
              <NumberField value={settings.wordStartDelayMs} min={-200} max={300} step={10} unit="ms" onChange={(v) => update({ wordStartDelayMs: v })} />
            </Field>
            <Field label="Obcięcie końca słowa">
              <NumberField value={settings.wordEndTrimMs} min={0} max={300} step={10} unit="ms" onChange={(v) => update({ wordEndTrimMs: v })} />
            </Field>
          </Row>
          <Row>
            <Field label="Maks. czas napisu">
              <NumberField value={settings.maxDurationSec} min={1} max={15} step={0.5} unit="s" onChange={(v) => update({ maxDurationSec: v })} />
            </Field>
            <Field label="Liczenie na">
              <Select
                value={settings.device}
                options={[
                  { value: "cuda", label: "GPU (CUDA)" },
                  { value: "cpu", label: "CPU" },
                ]}
                onChange={(v) => update({ device: v })}
              />
            </Field>
          </Row>
          <div id="uc-python">
            <Field
              label="Python (środowisko MIND CUT)"
              hint={pythonOk ? undefined : <span className="uc-negative">Nie znaleziono pliku python.exe</span>}
            >
              <TextField value={settings.pythonPath} onChange={(v) => update({ pythonPath: v })} />
            </Field>
          </div>
          <Button
            variant="quiet"
            onClick={() => {
              const keep = {
                pythonPath: settings.pythonPath,
                openSections: settings.openSections,
                trackMemory: settings.trackMemory,
                lastTracks: settings.lastTracks,
              };
              const next = { ...DEFAULT_SETTINGS, ...keep };
              saveSettings(next);
              setSettings(next);
            }}
          >
            Przywróć domyślne
          </Button>
        </Section>
      </main>

      <footer className="uc-footer">
        {status.kind === "running" && (
          <div className="uc-status">
            <div className="uc-status__row">
              <span>{status.message}</span>
              <span className="uc-status__pct">{Math.round(status.pct)}%</span>
            </div>
            <ProgressBar value={status.pct} />
          </div>
        )}
        {status.kind === "done" && (
          <div className="uc-status uc-status--positive">
            <CheckCircleIcon />
            <div className="uc-status__body">
              <span>
                Dodano {status.result.count} {plural(status.result.count, "napis", "napisy", "napisów")} ·{" "}
                {status.result.language.toUpperCase()}
                {status.result.cutCount > 0 &&
                  ` · ${status.result.cutCount} ${plural(status.result.cutCount, "cięcie", "cięcia", "cięć")}`}
              </span>
              {status.result.skippedEdits > 0 && (
                <span className="uc-status__sub">
                  Pominięto {status.result.skippedEdits}{" "}
                  {plural(status.result.skippedEdits, "przecięcie", "przecięcia", "przecięć")} bez zmiany ujęcia.
                </span>
              )}
              <span className="uc-status__sub">
                {status.result.source === "transcript-cache"
                  ? "Transkrypcja z pamięci — bez renderu i rozpoznawania."
                  : status.result.source === "audio-cache"
                  ? `Audio z pamięci — rozpoznano na ${status.result.device === "cuda" ? "GPU" : "CPU"}.`
                  : `Rozpoznano na ${status.result.device === "cuda" ? "GPU" : "CPU"}. Zmiana ustawień przeliczy się od razu.`}
              </span>
              {status.result.source !== "fresh" && (
                <button type="button" className="uc-link" onClick={() => start(true)}>
                  Rozpoznaj od nowa
                </button>
              )}
            </div>
          </div>
        )}
        {status.kind === "error" && (
          <div className="uc-status uc-status--negative">
            <AlertIcon />
            <span className="uc-status__text">{status.message}</span>
          </div>
        )}
        {running ? (
          <Button variant="secondary" wide onClick={cancel}>
            Anuluj
          </Button>
        ) : (
          <Button wide onClick={() => start()} disabled={!info || tracks.length === 0 || !pythonOk}>
            Generuj napisy
          </Button>
        )}
      </footer>
    </div>
  );
};
