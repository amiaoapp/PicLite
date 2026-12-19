import type { DesktopUpdateBridge } from "./update-types";
import type { ClipboardImageMetadata, ClipboardImagePayload } from "../app/clipboard-image";
import type {
  ExportCachedVideoRequest,
  FfmpegStatus,
  VideoCompressRequest,
  VideoCompressResult,
  VideoOutputFormat,
  VideoPreset,
  VideoProbeResult,
  VideoProgressEvent,
} from "../app/video-formats";
export type Language = "zh" | "en";
export type Appearance = "system" | "light" | "dark";
export type ColorTheme = "graphite" | "mist" | "violet" | "green" | "white";
export type UpdateCheckFrequency = "startup" | "daily" | "weekly" | "never";
export type ResultLayout = "compact" | "full";
export type ResultDisplayMode = "stack" | "list";
export type FilePlacement = "same-folder" | "fixed-folder";
export type ImageFormat = "keep" | "jpeg" | "png" | "webp";
export type CleanupUnit = "hours" | "days" | "months";
export type FloatingAction = "cover" | "quality" | "save" | "downscale" | "watermark" | "undo" | "copy" | "copy-file" | "preview" | "reveal" | "gallery" | "upload" | "clipboard-monitor";

export type FloatingWatermark = {
  text: string;
  fontFamily: string;
  fontScale: number;
  color: string;
  opacity: number;
  rotation: number;
  density: number;
  shadow: boolean;
  shadowBlur: number;
  shadowColor: string;
};

export type StoredUploadProfile = {
  provider: "webdav" | "s3" | "r2" | "oss" | "ftp" | "sftp";
  endpoint: string;
  bucket: string;
  region: string;
  accessKey: string;
  username: string;
  port: number;
  remotePath: string;
  publicBaseUrl: string;
  keyPath: string;
  pathStyle: boolean;
  secret: string;
};

export type OptimisationPreset = {
  mode: "auto" | "manual";
  quality: number;
  scale: number;
  format: ImageFormat;
  stripMetadata: boolean;
  preventLarger: boolean;
  targetSizeKb: number;
};

export type DesktopSettings = {
  language: Language;
  appearance: Appearance;
  colorTheme: ColorTheme;
  interfaceFontScale: number;
  interfaceFontFamily: string;
  interfaceFontId: string;
  updateCheckFrequency: UpdateCheckFrequency;
  launchAtLogin: boolean;
  showMenubarIcon: boolean;
  showInTaskbarDock: boolean;
  clipboardOptimiser: boolean;
  clipboardExcludeOffice: boolean;
  clipboardExcludedApps: string[];
  clipboardImageData: boolean;
  clipboardImageFiles: boolean;
  clipboardVideoEnabled: boolean;
  clipboardVideoMaxMb: number;
  customFfmpegPath: string;
  keepClipboardResults: boolean;
  filePlacement: FilePlacement;
  outputFolder: string;
  outputSuffix: string;
  renameTemplate: string;
  preserveDates: boolean;
  autoCleanupEnabled: boolean;
  autoCleanupAmount: number;
  autoCleanupUnit: CleanupUnit;
  stripMetadata: boolean;
  preserveColorProfile: boolean;
  enableDropZone: boolean;
  dropZoneAtCursor: boolean;
  autoCopyDropResults: boolean;
  batchThreshold: number;
  enableFloatingResults: boolean;
  allowFloatingCapture: boolean;
  floatingStyle: "immersive";
  floatingLayout: ResultLayout;
  floatingDisplayMode: ResultDisplayMode;
  floatingMaxResults: number;
  floatingClickThrough: boolean;
  floatingCorner: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  floatingWidth: number;
  floatingHeight: number;
  floatingCornerRadius: number;
  floatingSurfaceVersion: number;
  floatingActions: FloatingAction[];
  floatingWatermark: FloatingWatermark;
  autoHideResults: boolean;
  autoHideSeconds: number;
  followCursorScreen: boolean;
  showCopyClearButtons: boolean;
  hideTooltips: boolean;
  watchFolders: string[];
  watchProfiles: WatchProfile[];
  pauseAutomaticOptimisations: boolean;
  shortcutsEnabled: boolean;
  shortcutToggleDropzone: string;
  shortcutOptimiseClipboard: string;
  shortcutShowMain: string;
  shortcutShowGallery: string;
  shortcutUploadCurrent: string;
  preset: OptimisationPreset;
  videoPreset: VideoPreset;
};

export type QuickCompressSettings = {
  mode?: "auto" | "balanced" | "small" | "lossless" | "manual";
  quality: number;
  scale: number;
  format: string;
  stripMetadata: boolean;
  preventLarger: boolean;
  exportMode: string;
  exportSuffix: string;
  renameTemplate?: string;
  fixedFolder?: string;
  targetSizeKb?: number;
  resize?: boolean;
  resizeMode?: "shrink" | "fit" | "exact";
  maxWidth?: number;
  maxHeight?: number;
};

export type QuickCompressResult = {
  source: string;
  output?: string;
  originalBytes?: number;
  outputBytes?: number;
  width?: number;
  height?: number;
  keptOriginal: boolean;
  error?: string;
};

export type BatchRenameRequest = {
  rootFolder: string;
  folderPattern: string;
  renameTemplate: string;
  firstPadding: number;
  secondPadding: number;
  wordSeparator: string;
  preserveOriginal: boolean;
  outputFormat: string;
  quality: number;
};

export type BatchRenameEntry = {
  source: string;
  target: string;
  sourceName: string;
  targetName: string;
  matchedFolder?: string;
  code?: string;
  ready: boolean;
  unchanged: boolean;
  error?: string;
};

export type BatchRenameResult = {
  entries: BatchRenameEntry[];
  matched: number;
  renamed: number;
  skipped: number;
  failed: number;
};

export type CompressedAnimationData = {
  data: Uint8Array;
  mimeType: string;
  extension: string;
  width: number;
  height: number;
  keptOriginal: boolean;
};

export type NativeImageWatermark = {
  data: string;
  imageScale: number;
  opacity: number;
  rotation: number;
  layout: "tile" | "single";
  density: number;
  positionX: number;
  positionY: number;
};

export type NativeAnimationWatermark = {
  kind: "visible" | "blind";
  data: Uint8Array;
  opacity: number;
  text: string;
  blindStrength: number;
};

export type WatchProfile = WatcherSettings & { id: string; name: string; enabled: boolean };

export type WatcherSettings = {
  profiles?: WatcherSettings[];
  folderRename?: BatchRenameRequest;
  onlyWhenNeeded?: boolean;
  notifyOnComplete?: boolean;
  showFloatingResult?: boolean;
  inputFolder: string;
  inputFolders: string[];
  outputFolder: string;
  outputSuffix?: string;
  renameTemplate?: string;
  mode: string;
  quality: number;
  scale: number;
  format: string;
  resize: boolean;
  resizeMode?: "shrink" | "fit" | "exact";
  maxWidth: number;
  maxHeight: number;
  stripMetadata: boolean;
  preventLarger: boolean;
  includeVideos?: boolean;
  videoFormat?: "preset" | VideoOutputFormat;
};

export type NativeImage = { name: string; type: string; path: string; data: Uint8Array; previewData?: Uint8Array; previewType?: string; width?: number; height?: number };

export type WindowMaterialState = {
  backend: "nsglass-regular" | "nsglass-clear" | "nsvisualeffect" | "opaque" | "unsupported";
  enabled: boolean;
  reducedTransparency: boolean;
  radius: number;
};

export type PicLiteBridge = DesktopUpdateBridge & {
  getSystemMemory?: () => Promise<import("../app/batch-compression").SystemMemory | null>;
  platform: string;
  windowLabel: string;
  readClipboardImage: () => Promise<ClipboardImagePayload | null>;
  readClipboardPaths: () => Promise<string[]>;
  getClipboardMonitorPaused: () => Promise<boolean>;
  setClipboardMonitorPaused: (paused: boolean) => Promise<boolean>;
  onClipboardMonitorPaused: (callback: (paused: boolean) => void) => () => void;
  takePendingClipboard: () => Promise<{ kind: "paths"; paths: string[] } | ({ kind: "image" } & ClipboardImagePayload) | null>;
  copyImageData: (data: Uint8Array) => Promise<void>;
  copyCompressedData: (data: Uint8Array, fileName: string) => Promise<string>;
  cacheImageData: (data: Uint8Array, fileName: string) => Promise<string>;
  editFloatingImage: (path: string, edit: { x: number; y: number; width: number; height: number; outputWidth: number; outputHeight: number }) => Promise<string>;
  saveFloatingResult: (path: string, folder: string) => Promise<string>;
  openCropEditor: (path: string) => Promise<string | null>;
  getCropEditorSource: (request: string) => Promise<{ path: string; name: string; width: number; height: number; preview: string }>;
  finishCropEditor: (request: string, edit: { x: number; y: number; width: number; height: number; outputWidth: number; outputHeight: number } | null) => Promise<void>;
  copyImagePath: (path: string, asFile?: boolean) => Promise<void>;
  selectImages: () => Promise<NativeImage[]>;
  selectMediaPaths?: () => Promise<string[]>;
  readImagesFromPaths: (paths: string[]) => Promise<NativeImage[]>;
  selectFolder: (kind: "input" | "output" | "export") => Promise<string | null>;
  validateWatcher: (settings: WatcherSettings) => Promise<{ ok: boolean; error?: string }>;
  startWatcher: (settings: WatcherSettings, scanExisting?: boolean) => Promise<{ ok: boolean; error?: string }>;
  stopWatcher: () => Promise<{ ok: boolean }>;
  getWatcherState: () => Promise<{ active: boolean; settings?: WatcherSettings }>;
  quickCompressPaths: (paths: string[], settings: QuickCompressSettings) => Promise<QuickCompressResult[]>;
  compressImageData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings) => Promise<CompressedAnimationData>;
  compressImageWithWatermarkData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings, watermark: NativeImageWatermark) => Promise<CompressedAnimationData>;
  compressAnimationData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings) => Promise<CompressedAnimationData>;
  compressAnimationWithWatermarkData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings, watermark: NativeAnimationWatermark) => Promise<CompressedAnimationData>;
  getFfmpegStatus: (customPath?: string, forceRefresh?: boolean) => Promise<FfmpegStatus>;
  probeVideo: (path: string, customFfmpegPath?: string) => Promise<VideoProbeResult>;
  compressVideo: (request: VideoCompressRequest) => Promise<VideoCompressResult>;
  cancelVideoJob: (jobId: string) => Promise<boolean>;
  exportCachedVideo?: (request: ExportCachedVideoRequest) => Promise<string>;
  deleteCachedVideo?: (path: string) => Promise<boolean>;
  selectVideos: (customFfmpegPath?: string) => Promise<VideoProbeResult[]>;
  toAssetUrl?: (path: string) => string;
  configureGlobalShortcuts: (bindings: { enabled: boolean; toggleDropzone: string; optimiseClipboard: string; showMain: string; showGallery?: string; uploadCurrent?: string }) => Promise<void>;
  cleanupOptimisedFiles: (payload: { folder: string; suffix: string; olderThanSeconds: number }) => Promise<{ deleted: number }>;
  previewBatchRename: (request: BatchRenameRequest) => Promise<BatchRenameResult>;
  applyBatchRename: (request: BatchRenameRequest) => Promise<BatchRenameResult>;
  revealPath: (path: string) => Promise<void>;
  openImage: (path: string) => Promise<void>;
  uploadImage: (payload: StoredUploadProfile & { fileName: string; mimeType: string; data: Uint8Array }) => Promise<{ url: string; remotePath: string }>;
  loadUploadProfile: () => Promise<StoredUploadProfile | null>;
  saveUploadProfile: (profile: StoredUploadProfile) => Promise<void>;
  copyText: (text: string) => Promise<void>;
  loadImportedFonts: () => Promise<Array<{ family: string; data: Uint8Array }>>;
  saveImportedFont: (family: string, data: Uint8Array) => Promise<void>;
  listSystemFonts: () => Promise<Array<{ family: string; path: string; faceIndex: number }>>;
  readSystemFont: (path: string, faceIndex: number) => Promise<{ data: Uint8Array }>;
  updateDesktopPreferences: (preferences: { minimizeToTray: boolean; showInTaskbarDock?: boolean; clipboardWatcherEnabled: boolean; clipboardExcludeOffice: boolean; clipboardExcludedApps: string[]; clipboardVideoEnabled?: boolean; clipboardVideoMaxMb?: number; customFfmpegPath?: string; videoPreset?: VideoPreset; language?: Language }) => Promise<void>;
  setWindowTheme: (theme: Appearance) => Promise<void>;
  setWindowMaterial?: (options: { enabled: boolean; radius?: number }) => Promise<WindowMaterialState>;
  startDragging: () => Promise<void>;
  startResizeDragging: (direction: "SouthEast") => Promise<void>;
  showMainWindow: () => Promise<void>;
  showGalleryWindow: () => Promise<void>;
  showPreferencesWindow: (section?: "general" | "clipboard" | "files" | "images" | "video" | "dropzone" | "zones" | "floating" | "hosting" | "plugins" | "shortcuts" | "about" | "sponsor") => Promise<void>;
  showDropzoneWindow: () => Promise<void>;
  setFloatingToggleRegion: (region: { x: number; y: number; width: number; height: number } | null, control?: "click-through" | "collapse") => Promise<void>;
  setFloatingCollapsed: (collapsed: boolean) => Promise<void>;
  getFloatingCollapsed: () => Promise<boolean>;
  getFloatingPointerPosition?: () => Promise<{ x: number; y: number; focused: boolean } | null>;
  moveFloatingIcon: (deltaX: number, deltaY: number) => Promise<void>;
  configureFloatingBehavior: (corner: string, clickThrough: boolean) => Promise<void>;
  configureDropzoneWindow: (width: number, height: number) => Promise<void>;
  resizeDropzoneWindow: (width: number, height: number) => Promise<void>;
  setAlwaysOnTop: (enabled: boolean) => Promise<void>;
  setContentProtected: (protected_: boolean) => Promise<void>;
  hideCurrentWindow: () => Promise<void>;
  quitApplication: () => Promise<void>;
  onFileDrop: (callback: (event: { type: "over" | "drop" | "leave" | "error"; paths?: string[]; error?: string }) => void) => () => void;
  onTrayAction: (callback: (action: string) => void) => () => void;
  onImageImportProgress: (callback: (progress: { current: number; total: number } | null) => void) => () => void;
  onClipboardImage: (callback: (data: Uint8Array, metadata?: ClipboardImageMetadata) => void) => () => void;
  onClipboardPaths: (callback: (paths: string[]) => void) => () => void;
  onWatcherEvent: (callback: (event: { type: string; message?: string; file?: string; output?: string; originalBytes?: number; outputBytes?: number; time: number }) => void) => () => void;
  onVideoProgress: (callback: (event: VideoProgressEvent) => void) => () => void;
  onWindowResized: (callback: (size: { width: number; height: number }) => void) => () => void;
};
