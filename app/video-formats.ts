// Shared video format definitions, helpers, and Tauri IPC contract types.
// Keep this module free of browser/Tauri runtime imports so Node unit tests
// using `--experimental-strip-types` can import it via `desktop/clop-store.ts`.

export const SUPPORTED_VIDEO_PATH = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/i;

export const VIDEO_INPUT_ACCEPT =
  "video/mp4,video/quicktime,video/x-matroska,video/webm,video/x-m4v,video/x-msvideo,.mp4,.mov,.mkv,.webm,.m4v,.avi";

export type VideoCompressMode = "lossless" | "balanced" | "smaller" | "manual";
export type VideoOutputFormat = "keep" | "mp4" | "webm" | "gif";
export type VideoAudioMode = "keep" | "compress" | "mute";
export type VideoExportMode = "same-folder" | "fixed-folder" | "overwrite" | "cache";
export type VideoProgressStage = "probing" | "encoding" | "finalising";

export type FfmpegStatus = {
  available: boolean;
  ffmpegPath?: string;
  ffprobePath?: string;
  version?: string;
  hwEncoders: string[];
  error?: string;
};

export type VideoProbeResult = {
  path: string;
  name: string;
  sizeBytes: number;
  width: number;
  height: number;
  durationSecs: number;
  fps: number;
  bitrateBps: number;
  videoCodec: string;
  audioCodec?: string;
  hasAudio: boolean;
  formatName: string;
  thumbnailDataUrl?: string;
};

export type VideoPreset = {
  mode: VideoCompressMode;
  format: VideoOutputFormat;
  quality: number;
  targetSizeMb: number;
  maxWidth: number;
  maxHeight: number;
  scale: number;
  maxFps: number;
  audioMode: VideoAudioMode;
  stripMetadata: boolean;
  hardwareAccel: boolean;
  preventLarger: boolean;
};

export type VideoCompressRequest = VideoPreset & {
  jobId: string;
  sourcePath: string;
  exportMode: VideoExportMode;
  exportSuffix?: string;
  fixedFolder?: string;
  customFfmpegPath?: string;
};

export type VideoCompressResult = {
  jobId: string;
  source: string;
  output?: string;
  originalBytes: number;
  outputBytes: number;
  width: number;
  height: number;
  durationSecs: number;
  format: string;
  encoderUsed: string;
  keptOriginal: boolean;
  cancelled: boolean;
  thumbnailDataUrl?: string;
  error?: string;
};

export type VideoProgressEvent = {
  jobId: string;
  sourcePath: string;
  percent: number;
  outTimeSecs: number;
  durationSecs: number;
  speed?: string;
  pass?: number;
  stage: VideoProgressStage;
};

export type ExportCachedVideoRequest = {
  cachedPath: string;
  sourcePath: string;
  exportMode: Exclude<VideoExportMode, "cache">;
  exportSuffix?: string;
  fixedFolder?: string;
  keptOriginal?: boolean;
};

export const DEFAULT_VIDEO_PRESET: VideoPreset = {
  mode: "balanced",
  format: "keep",
  quality: 75,
  targetSizeMb: 0,
  maxWidth: 0,
  maxHeight: 0,
  scale: 100,
  maxFps: 0,
  audioMode: "compress",
  stripMetadata: true,
  hardwareAccel: true,
  preventLarger: true,
};

export function isVideoPath(path: string): boolean {
  const base = path.split(/[\\/]/).pop() || path;
  return SUPPORTED_VIDEO_PATH.test(base);
}

export function formatDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "0:00";
  const rounded = Math.round(secs);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function videoModeQuality(mode: VideoCompressMode): number {
  if (mode === "lossless") return 90;
  if (mode === "smaller") return 55;
  return 75;
}

export function videoMimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "mp4" || ext === "m4v") return "video/mp4";
  if (ext === "webm") return "video/webm";
  if (ext === "mov") return "video/quicktime";
  if (ext === "mkv") return "video/x-matroska";
  if (ext === "avi") return "video/x-msvideo";
  if (ext === "gif") return "image/gif";
  return "video/mp4";
}

function validVideoMode(value: unknown): value is VideoCompressMode {
  return value === "lossless" || value === "balanced" || value === "smaller" || value === "manual";
}

function validVideoFormat(value: unknown): value is VideoOutputFormat {
  return value === "keep" || value === "mp4" || value === "webm" || value === "gif";
}

function validVideoAudioMode(value: unknown): value is VideoAudioMode {
  return value === "keep" || value === "compress" || value === "mute";
}

export function normalizeVideoPreset(input?: Partial<VideoPreset> | null): VideoPreset {
  const raw = input && typeof input === "object" ? input : {};
  const clamp = (value: unknown, min: number, max: number, fallback: number) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, parsed));
  };
  return {
    mode: validVideoMode(raw.mode) ? raw.mode : DEFAULT_VIDEO_PRESET.mode,
    format: validVideoFormat(raw.format) ? raw.format : DEFAULT_VIDEO_PRESET.format,
    quality: Math.round(clamp(raw.quality, 1, 100, DEFAULT_VIDEO_PRESET.quality)),
    targetSizeMb: Math.round(clamp(raw.targetSizeMb, 0, 10_240, DEFAULT_VIDEO_PRESET.targetSizeMb) * 10) / 10,
    maxWidth: Math.round(clamp(raw.maxWidth, 0, 7680, DEFAULT_VIDEO_PRESET.maxWidth)),
    maxHeight: Math.round(clamp(raw.maxHeight, 0, 4320, DEFAULT_VIDEO_PRESET.maxHeight)),
    scale: Math.round(clamp(raw.scale, 10, 100, DEFAULT_VIDEO_PRESET.scale)),
    maxFps: Math.round(clamp(raw.maxFps, 0, 120, DEFAULT_VIDEO_PRESET.maxFps)),
    audioMode: validVideoAudioMode(raw.audioMode) ? raw.audioMode : DEFAULT_VIDEO_PRESET.audioMode,
    stripMetadata: typeof raw.stripMetadata === "boolean" ? raw.stripMetadata : DEFAULT_VIDEO_PRESET.stripMetadata,
    hardwareAccel: typeof raw.hardwareAccel === "boolean" ? raw.hardwareAccel : DEFAULT_VIDEO_PRESET.hardwareAccel,
    preventLarger: typeof raw.preventLarger === "boolean" ? raw.preventLarger : DEFAULT_VIDEO_PRESET.preventLarger,
  };
}
