export interface AudioTrackInfo {
  index: number;
  /** A1, A2… */
  name: string;
  /** Nazwa nadana przez użytkownika (może być pusta). */
  label: string;
  clipCount: number;
  muted: boolean;
}

export interface VideoTrackInfo {
  index: number;
  /** V1, V2… */
  name: string;
  label: string;
  clipCount: number;
}

export interface SequenceInfo {
  /** Stały identyfikator sekwencji (GUID) — klucz pamięci ustawień. */
  id: string;
  name: string;
  /** Długość w sekundach, liczona od początku sekwencji (bez zero point). */
  durationSec: number;
  /** Dokładne kl/s z sequence.timebase (np. 29.97002997). */
  fps: number;
  inPointSec: number | null;
  outPointSec: number | null;
  audioTracks: AudioTrackInfo[];
  videoTracks: VideoTrackInfo[];
  /** Folder projektu .prproj albo "" gdy niezapisany. */
  projectDir: string;
  appVersion: string;
}

export interface SequenceResult {
  ok: boolean;
  message: string;
  sequence: SequenceInfo | null;
}

export interface OpResult {
  ok: boolean;
  message: string;
}

export interface TimelineScan {
  ok: boolean;
  message: string;
  /** Opis klipów audio w zakresie — zmienia się przy każdej zmianie montażu dźwięku. */
  audioFingerprint: string;
  /** Cięcia (początki/końce klipów) na wybranych ścieżkach wideo, w sekundach od początku sekwencji. */
  cutsSec: number[];
  /** Przecięcia bez zmiany obrazu, które pominięto. */
  skippedEdits: number;
}
