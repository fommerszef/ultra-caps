/**
 * ULTRA CAPS — warstwa Premiere Pro (ExtendScript, ES3).
 *
 * Wszystko, co rozmawia z Premiere, jest tutaj. Bez Array.forEach/map/filter
 * i bez Object.keys — tylko zwykłe pętle.
 *
 * Odczyt czasu sekwencji (zero point, In/Out, wartownik Out) przeniesiony
 * ze sprawdzonego ULTRA CUT V4.
 */

import type {
  AudioTrackInfo,
  OpResult,
  SequenceInfo,
  SequenceResult,
  TimelineScan,
  VideoTrackInfo,
} from "../../shared/types";

const TICKS_PER_SECOND = 254016000000;

const ticksToSeconds = (ticks: string | number) => {
  const value = typeof ticks === "number" ? ticks : parseFloat(ticks);
  return isNaN(value) ? 0 : value / TICKS_PER_SECOND;
};

/** Czas z API Premiere: obiekt Time, sekundy albo ticki jako string. */
const toSeconds = (value: any): number => {
  if (value === null || typeof value === "undefined") return NaN;
  try {
    if (typeof value.seconds === "number") return value.seconds;
  } catch (e) {}
  const parsed = parseFloat(String(value));
  if (isNaN(parsed)) return NaN;
  if (Math.abs(parsed) > 1e7) return parsed / TICKS_PER_SECOND;
  return parsed;
};

const normPath = (p: string) => String(p || "").replace(/\\/g, "/").toLowerCase();

const getActiveSequence = (): Sequence | null => {
  const project = app.project;
  if (!project) return null;
  return project.activeSequence ? project.activeSequence : null;
};

const getAudioTracks = (sequence: Sequence): AudioTrackInfo[] => {
  const tracks: AudioTrackInfo[] = [];
  const count = sequence.audioTracks.numTracks;
  for (let i = 0; i < count; i++) {
    const track = sequence.audioTracks[i];
    let label = "";
    let clipCount = 0;
    let muted = false;
    try {
      label = track.name ? String(track.name) : "";
    } catch (e) {}
    try {
      clipCount = track.clips.numItems;
    } catch (e) {}
    try {
      muted = track.isMuted();
    } catch (e) {}
    tracks.push({ index: i, name: "A" + (i + 1), label: label, clipCount: clipCount, muted: muted });
  }
  return tracks;
};

const getVideoTracks = (sequence: Sequence): VideoTrackInfo[] => {
  const tracks: VideoTrackInfo[] = [];
  const count = sequence.videoTracks.numTracks;
  for (let i = 0; i < count; i++) {
    const track = sequence.videoTracks[i];
    let label = "";
    let clipCount = 0;
    try {
      label = track.name ? String(track.name) : "";
    } catch (e) {}
    try {
      clipCount = track.clips.numItems;
    } catch (e) {}
    tracks.push({ index: i, name: "V" + (i + 1), label: label, clipCount: clipCount });
  }
  return tracks;
};

/**
 * Jak sekwencja podaje czas (z ULTRA CUT V4): czasy klipów zwykle liczą się
 * od zera, ale część wersji dolicza do nich timecode startowy (zero point).
 * Decydujemy raz na sekwencję, na podstawie ułożenia klipów.
 */
interface TimeBase {
  zeroPointSec: number;
  durationSec: number;
  clipsAbsolute: boolean;
}

const getTimeBase = (sequence: Sequence): TimeBase => {
  let zeroPointSec = 0;
  try {
    zeroPointSec = ticksToSeconds(sequence.zeroPoint);
  } catch (e) {}
  let rawEnd = 0;
  try {
    rawEnd = ticksToSeconds(sequence.end);
  } catch (e) {}
  if (zeroPointSec <= 1) return { zeroPointSec: zeroPointSec, durationSec: rawEnd, clipsAbsolute: false };

  let lastClipEnd = -1;
  let firstClipStart = -1;
  const scan = (tracks: TrackCollection) => {
    for (let t = 0; t < tracks.numTracks; t++) {
      try {
        const clips = tracks[t].clips;
        const n = clips.numItems;
        if (n === 0) continue;
        const s = clips[0].start.seconds;
        const e = clips[n - 1].end.seconds;
        if (firstClipStart < 0 || s < firstClipStart) firstClipStart = s;
        if (e > lastClipEnd) lastClipEnd = e;
      } catch (e) {}
    }
  };
  try {
    scan(sequence.videoTracks);
  } catch (e) {}
  try {
    scan(sequence.audioTracks);
  } catch (e) {}
  if (lastClipEnd < 0) {
    return {
      zeroPointSec: zeroPointSec,
      durationSec: rawEnd > zeroPointSec ? rawEnd - zeroPointSec : rawEnd,
      clipsAbsolute: false,
    };
  }
  const clipsAbsolute = firstClipStart >= zeroPointSec - 0.5;
  const lastRel = clipsAbsolute ? lastClipEnd - zeroPointSec : lastClipEnd;
  const endIsAbsolute =
    Math.abs(rawEnd - zeroPointSec - lastRel) < Math.abs(rawEnd - lastRel);
  return {
    zeroPointSec: zeroPointSec,
    durationSec: endIsAbsolute ? rawEnd - zeroPointSec : rawEnd,
    clipsAbsolute: clipsAbsolute,
  };
};

const clipTimeToRelative = (base: TimeBase, sec: number) =>
  base.clipsAbsolute && !isNaN(sec) ? sec - base.zeroPointSec : sec;

export const getSequenceInfo = (): SequenceResult => {
  if (!app.project) {
    return { ok: false, message: "Brak otwartego projektu.", sequence: null };
  }
  const sequence = getActiveSequence();
  if (!sequence) {
    return { ok: false, message: "Otwórz sekwencję na osi czasu.", sequence: null };
  }

  const timeBase = getTimeBase(sequence);
  const zeroPointSec = timeBase.zeroPointSec;
  const durationSec = timeBase.durationSec;

  // Dokładne kl/s z ticków na klatkę (29.97 = 30000/1001, a nie 29.97).
  let fps = 0;
  try {
    const frameTicks = parseFloat(String(sequence.timebase));
    if (frameTicks > 0) fps = TICKS_PER_SECOND / frameTicks;
  } catch (e) {}
  if (!(fps > 0)) {
    try {
      const sec = sequence.getSettings().videoFrameRate.seconds;
      if (sec > 0) fps = 1 / sec;
    } catch (e) {}
  }

  const toRelative = (sec: number) => {
    if (isNaN(sec)) return sec;
    if (zeroPointSec > 1 && sec >= zeroPointSec - 0.5) return sec - zeroPointSec;
    return sec;
  };

  let inSec: number | null = null;
  let outSec: number | null = null;
  let outWasSentinel = false;
  try {
    inSec = toRelative(toSeconds(sequence.getInPointAsTime()));
    outSec = toRelative(toSeconds(sequence.getOutPointAsTime()));
  } catch (e) {
    try {
      inSec = toRelative(toSeconds(sequence.getInPoint()));
      outSec = toRelative(toSeconds(sequence.getOutPoint()));
    } catch (e2) {}
  }
  // Nieustawiony Out bywa zwracany jako wartość daleko za końcem sekwencji.
  if (outSec !== null && !isNaN(outSec) && outSec > durationSec + 1) {
    outWasSentinel = true;
    outSec = durationSec;
  }
  if (outSec !== null && !isNaN(outSec) && outSec > durationSec) outSec = durationSec;
  if (inSec !== null && !isNaN(inSec) && inSec < 0) inSec = 0;

  const isDefaultUnset =
    inSec !== null &&
    outSec !== null &&
    !isNaN(inSec) &&
    !isNaN(outSec) &&
    inSec <= 0.001 &&
    (outWasSentinel || outSec >= durationSec - 0.001);
  const usable =
    inSec !== null &&
    outSec !== null &&
    !isNaN(inSec) &&
    !isNaN(outSec) &&
    outSec - inSec > 0.001 &&
    !isDefaultUnset;
  if (!usable) {
    inSec = null;
    outSec = null;
  }

  let projectDir = "";
  try {
    const projectPath = String(app.project.path || "");
    if (projectPath) projectDir = new File(projectPath).parent.fsName;
  } catch (e) {}

  let id = "";
  try {
    id = String(sequence.sequenceID || "");
  } catch (e) {}

  const info: SequenceInfo = {
    id: id || String(sequence.name),
    name: sequence.name,
    durationSec: durationSec,
    fps: fps,
    inPointSec: inSec,
    outPointSec: outSec,
    audioTracks: getAudioTracks(sequence),
    videoTracks: getVideoTracks(sequence),
    projectDir: projectDir,
    appVersion: String(app.version),
  };
  if (info.audioTracks.length === 0) {
    return { ok: false, message: "Sekwencja nie ma ścieżek audio.", sequence: info };
  }
  return { ok: true, message: "", sequence: info };
};

const r4 = (n: number) => Math.round(n * 10000) / 10000;

interface VideoClipInfo {
  start: number;
  end: number;
  /** ID elementu projektu — ten sam materiał po obu stronach przecięcia. */
  node: string;
  inSec: number;
  outSec: number;
  speed: number;
  reversed: boolean;
  multicam: boolean;
  disabled: boolean;
  clip: TrackItem;
}

const readVideoClip = (clip: TrackItem, rel: (sec: number) => number): VideoClipInfo => {
  let node = "";
  let multicam = false;
  let speed = 1;
  let reversed = false;
  let disabled = false;
  try {
    const item = clip.projectItem;
    if (item) {
      node = String(item.nodeId || "");
      try {
        multicam = item.isMulticamClip() ? true : false;
      } catch (e) {}
    }
  } catch (e) {}
  try {
    speed = clip.getSpeed();
  } catch (e) {}
  try {
    reversed = clip.isSpeedReversed() ? true : false;
  } catch (e) {}
  try {
    disabled = clip.disabled === true;
  } catch (e) {}
  return {
    start: rel(clip.start.seconds),
    end: rel(clip.end.seconds),
    node: node,
    inSec: clip.inPoint.seconds,
    outSec: clip.outPoint.seconds,
    speed: speed,
    reversed: reversed,
    multicam: multicam,
    disabled: disabled,
    clip: clip,
  };
};

/**
 * Wartość parametru efektu do porównania. null = animowany (klatki kluczowe)
 * albo nieczytelny — wtedy nie wiemy, czy obraz się zmienia, więc to cięcie.
 */
const paramValue = (param: any): string | null => {
  try {
    if (param.isTimeVarying()) return null;
  } catch (e) {}
  try {
    const v = param.getValue();
    if (v === null || typeof v === "undefined") return "";
    if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
    if (typeof v === "boolean" || typeof v === "string") return String(v);
    if (typeof v.length === "number") {
      const out: string[] = [];
      for (let i = 0; i < v.length; i++) out.push(String(Math.round(Number(v[i]) * 1000) / 1000));
      return out.join(",");
    }
    return String(v);
  } catch (e) {
    return null;
  }
};

const MAX_PARAM_READS = 400;

/** Czy oba klipy mają te same efekty z tymi samymi ustawieniami (zoom, pozycja, kolor…). */
const sameEffects = (a: TrackItem, b: TrackItem): boolean => {
  try {
    const ca = a.components;
    const cb = b.components;
    if (ca.numItems !== cb.numItems) return false;
    let reads = 0;
    for (let i = 0; i < ca.numItems; i++) {
      const compA: any = ca[i];
      const compB: any = cb[i];
      if (String(compA.matchName || compA.displayName) !== String(compB.matchName || compB.displayName)) return false;
      const pa = compA.properties;
      const pb = compB.properties;
      if (pa.numItems !== pb.numItems) return false;
      for (let j = 0; j < pa.numItems; j++) {
        reads++;
        if (reads > MAX_PARAM_READS) return false; // za dużo do sprawdzenia — bezpieczniej uznać za cięcie
        const va = paramValue(pa[j]);
        if (va === null) return false;
        const vb = paramValue(pb[j]);
        if (vb === null || va !== vb) return false;
      }
    }
    return true;
  } catch (e) {
    return false;
  }
};

/**
 * Przecięcie żyletką bez zmiany obrazu: ten sam materiał, styk, ciągłość
 * źródła, ta sama prędkość i te same efekty. Multicam (zmiana kąta) i jump cut
 * (przeskok w źródle) to prawdziwe cięcia.
 */
const isThroughEdit = (a: VideoClipInfo, b: VideoClipInfo, frameSec: number): boolean => {
  if (!a.node || a.node !== b.node || a.multicam || b.multicam) return false;
  if (a.reversed || b.reversed) return false;
  if (Math.abs(a.end - b.start) > frameSec / 2) return false;
  if (Math.abs(a.speed - b.speed) > 0.0001) return false;
  const sourceTolerance = frameSec * 0.75 * Math.max(1, Math.abs(a.speed));
  if (Math.abs(b.inSec - a.outSec) > sourceTolerance) return false;
  return sameEffects(a.clip, b.clip);
};

const contains = (list: number[], value: number) => {
  for (let k = 0; k < list.length; k++) if (list[k] === value) return true;
  return false;
};

/**
 * Jedno przejście po osi czasu:
 *  - odcisk klipów audio w zakresie (do pamięci transkrypcji — jeśli się nie
 *    zmienił, nie trzeba renderować ani rozpoznawać mowy od nowa),
 *  - cięcia na wybranych ścieżkach wideo (początki i końce klipów).
 */
export const scanTimeline = (
  audioTrackIndices: number[],
  videoTrackIndices: number[],
  rangeStartSec: number,
  rangeEndSec: number
): TimelineScan => {
  const sequence = getActiveSequence();
  if (!sequence) {
    return { ok: false, message: "Brak aktywnej sekwencji.", audioFingerprint: "", cutsSec: [], skippedEdits: 0 };
  }
  const base = getTimeBase(sequence);
  const rel = (sec: number) => clipTimeToRelative(base, sec);

  const parts: string[] = [];
  for (let t = 0; t < sequence.audioTracks.numTracks; t++) {
    if (!contains(audioTrackIndices, t)) continue;
    parts.push("A" + t);
    let clips: TrackItemCollection;
    try {
      clips = sequence.audioTracks[t].clips;
    } catch (e) {
      continue;
    }
    for (let c = 0; c < clips.numItems; c++) {
      try {
        const clip = clips[c];
        const start = rel(clip.start.seconds);
        const end = rel(clip.end.seconds);
        if (end <= rangeStartSec || start >= rangeEndSec) continue;
        let media = "";
        let speed = 1;
        let reversed = false;
        let disabled = false;
        try {
          media = String(clip.projectItem ? clip.projectItem.getMediaPath() : "");
        } catch (e) {}
        try {
          speed = clip.getSpeed();
        } catch (e) {}
        try {
          reversed = clip.isSpeedReversed() ? true : false;
        } catch (e) {}
        try {
          disabled = clip.disabled === true;
        } catch (e) {}
        parts.push(
          [r4(start), r4(end), r4(clip.inPoint.seconds), r4(clip.outPoint.seconds), r4(speed), reversed ? 1 : 0, disabled ? 1 : 0, media].join("|")
        );
      } catch (e) {}
    }
  }

  let frameSec = 1 / 30;
  try {
    const frameTicks = parseFloat(String(sequence.timebase));
    if (frameTicks > 0) frameSec = frameTicks / TICKS_PER_SECOND;
  } catch (e) {}

  const cuts: number[] = [];
  let skippedEdits = 0;
  const eps = 0.0005;
  const pushCut = (sec: number) => {
    if (sec > rangeStartSec + eps && sec < rangeEndSec - eps) cuts.push(sec);
  };
  for (let t = 0; t < sequence.videoTracks.numTracks; t++) {
    if (!contains(videoTrackIndices, t)) continue;
    let clips: TrackItemCollection;
    try {
      clips = sequence.videoTracks[t].clips;
    } catch (e) {
      continue;
    }
    // Wyłączone klipy nie są widoczne, więc ich krawędzie nie są cięciami.
    const list: VideoClipInfo[] = [];
    for (let c = 0; c < clips.numItems; c++) {
      try {
        const info = readVideoClip(clips[c], rel);
        if (!info.disabled) list.push(info);
      } catch (e) {}
    }
    // Przecięcie bez zmiany obrazu (ten sam materiał ciągnie się dalej) to nie cięcie.
    const through: boolean[] = [];
    for (let i = 0; i + 1 < list.length; i++) {
      const same = isThroughEdit(list[i], list[i + 1], frameSec);
      through.push(same);
      if (same) skippedEdits++;
    }
    for (let i = 0; i < list.length; i++) {
      if (i === 0 || !through[i - 1]) pushCut(list[i].start);
      if (i === list.length - 1 || !through[i]) pushCut(list[i].end);
    }
  }
  cuts.sort(function (a, b) {
    return a - b;
  });
  const unique: number[] = [];
  for (let i = 0; i < cuts.length; i++) {
    if (unique.length === 0 || cuts[i] - unique[unique.length - 1] > 0.001) unique.push(r4(cuts[i]));
  }

  return {
    ok: true,
    message: "",
    audioFingerprint: parts.join(";"),
    cutsSec: unique,
    skippedEdits: skippedEdits,
  };
};

/**
 * Renderuje dźwięk sekwencji do WAV — dokładnie to, co słychać
 * (prędkość, efekty, głośność). Ścieżki spoza `trackIndices` są na czas
 * eksportu wyciszane, a potem wracają do poprzedniego stanu.
 */
export const exportSequenceAudio = (
  outPath: string,
  presetPath: string,
  useInOut: boolean,
  trackIndices: number[]
): OpResult => {
  const sequence = getActiveSequence();
  if (!sequence) return { ok: false, message: "Brak aktywnej sekwencji." };
  if (!new File(presetPath).exists) {
    return { ok: false, message: "Nie znaleziono presetu WAV: " + presetPath };
  }

  const tracks = sequence.audioTracks;
  const original: boolean[] = [];
  for (let i = 0; i < tracks.numTracks; i++) {
    let muted = false;
    try {
      muted = tracks[i].isMuted();
    } catch (e) {}
    original.push(muted);
  }

  const wanted = (index: number) => {
    for (let k = 0; k < trackIndices.length; k++) if (trackIndices[k] === index) return true;
    return false;
  };

  let ok = false;
  let message = "";
  try {
    for (let i = 0; i < tracks.numTracks; i++) {
      const mute = !wanted(i);
      if (mute !== original[i]) {
        try {
          tracks[i].setMute(mute ? 1 : 0);
        } catch (e) {}
      }
    }
    const existing = new File(outPath);
    if (existing.exists) existing.remove();
    //@ts-ignore — exportAsMediaDirect brakuje w części typów
    const res = sequence.exportAsMediaDirect(outPath, presetPath, useInOut ? 1 : 0);
    ok = new File(outPath).exists;
    if (!ok) message = "Premiere nie wyeksportował audio (wynik: " + String(res) + ").";
  } catch (e: any) {
    message = "Eksport audio nie wyszedł: " + String(e && e.message ? e.message : e);
  } finally {
    for (let i = 0; i < tracks.numTracks; i++) {
      try {
        if (tracks[i].isMuted() !== original[i]) tracks[i].setMute(original[i] ? 1 : 0);
      } catch (e) {}
    }
  }
  return { ok: ok, message: message };
};

const BIN_NAME = "ULTRA CAPS";

const findOrCreateBin = (): ProjectItem => {
  const root = app.project.rootItem;
  for (let i = 0; i < root.children.numItems; i++) {
    const child = root.children[i];
    if (child.name === BIN_NAME && child.type === 2 /* BIN */) return child;
  }
  root.createBin(BIN_NAME);
  for (let i = 0; i < root.children.numItems; i++) {
    const child = root.children[i];
    if (child.name === BIN_NAME && child.type === 2) return child;
  }
  return root;
};

const findItemByPath = (bin: ProjectItem, filePath: string): ProjectItem | null => {
  const wanted = normPath(filePath);
  for (let i = bin.children.numItems - 1; i >= 0; i--) {
    const child = bin.children[i];
    try {
      if (normPath(child.getMediaPath()) === wanted) return child;
    } catch (e) {}
  }
  return null;
};

/**
 * Importuje SRT do kosza „ULTRA CAPS” i tworzy z niego nową ścieżkę napisów.
 * Czasy w SRT liczone są od początku sekwencji, więc startAtTime = 0.
 */
export const insertCaptions = (srtPath: string): OpResult => {
  const sequence = getActiveSequence();
  if (!sequence) return { ok: false, message: "Brak aktywnej sekwencji." };
  if (!new File(srtPath).exists) return { ok: false, message: "Brak pliku SRT: " + srtPath };

  const bin = findOrCreateBin();
  // Wynik importFiles bywa pusty mimo sukcesu — sprawdzamy, czy plik jest w projekcie.
  app.project.importFiles([srtPath], true, bin, false);
  const item = findItemByPath(bin, srtPath) || findItemByPath(app.project.rootItem, srtPath);
  if (!item) return { ok: false, message: "Premiere nie zaimportował pliku SRT." };

  //@ts-ignore — stała nie ma jej w części typów
  const format = typeof Sequence !== "undefined" && Sequence.CAPTION_FORMAT_SUBTITLE !== undefined
    ? //@ts-ignore
      Sequence.CAPTION_FORMAT_SUBTITLE
    : undefined;
  //@ts-ignore
  const created = format !== undefined ? sequence.createCaptionTrack(item, 0, format) : sequence.createCaptionTrack(item, 0);
  // Tylko jawne false to błąd — część wersji zwraca undefined przy sukcesie.
  if (created === false) return { ok: false, message: "Premiere nie utworzył ścieżki napisów." };
  return { ok: true, message: "" };
};
