"use client";

import { WorkbenchFooterHint } from "./workbench-footer-hint";
import { AnnouncementCard } from "./announcement-card";
import { BatchPerformanceSettings } from "./batch-performance-settings";
import { nativeExportBatches } from "./native-export-batches";
import { createZipBlob } from "./zip-export";
import { BATCH_MEMORY_QUEUE_KEY, readBatchConcurrency, runCompressionBatch, summarizeBatchMemory, type SystemMemory } from "./batch-compression";
import { UpdateButton } from "../desktop/update-button";
import type { DesktopUpdateBridge, UpdateInfo } from "../desktop/update-types";

import { ClipboardSourceControls } from "../desktop/clipboard-source-controls";
import { DEFAULT_CLIPBOARD_SOURCE_SETTINGS, normalizeClipboardExcludedApps } from "../desktop/clipboard-source-settings";
import { clipboardImageFile, type ClipboardImageMetadata, type ClipboardImagePayload } from "./clipboard-image";
import { compressApng, isAnimatedPng } from "./apng";
import { shortcutFromEvent, shortcutLabel } from "../desktop/shortcuts";
import type { ShortcutKeyEvent } from "../desktop/shortcuts";
import { loadLibraryFolders, chooseFolderForWrite, LIBRARY_FOLDERS_KEY } from "./library-organization";
import "./library-organization.css";
import "./workspace-chrome.css";
import { ToolNavigation } from "./tool-navigation";
import { TOOL_ORDER_KEY, readToolOrder, mergeToolOrder, reorderTool } from "./tool-order";
import { InterfaceTypographyControls, useInterfaceTypography } from "./interface-typography-controls";
import { DEFAULT_INTERFACE_TYPOGRAPHY, loadInterfaceTypography, normalizeInterfaceTypography, TYPOGRAPHY_EVENT } from "./interface-typography";
import type { InterfaceTypography } from "./interface-typography";
import "./interface-typography.css";
import { AppearanceMenu } from "./appearance-menu";
import { useLiquidGlassTheme } from "./liquid-glass-theme";
/* eslint-disable @next/next/no-img-element -- Blob URLs are created and revoked locally. */

import {
  ChangeEvent,
  CSSProperties,
  DragEvent,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInterfaceStyle } from "./interface-style";
import { StudioWelcome, StudioStatus } from "./studio-ui";
import { applyPalette, GIFEncoder, quantize } from "gifenc";
import { getLaunchAtLogin, setLaunchAtLogin } from "../desktop/launch-at-login";
import { cachedOutputMatchesFormat, isRequestedMimeType, isSmartCompressionWorthwhile, minimumSmartSavingsBytes, smartCandidateOutputFormats } from "./compression-policy";
import packageManifest from "../package.json";
import { Icon as HeaderIcon } from "../desktop/clop-icons";
import { loadSettings as loadDesktopSettings, saveSettings as saveDesktopSettings } from "../desktop/clop-store";
import { FormatConverterPlugin, ResizePlugin, type NativeOutputFormat } from "./builtin-image-tools";
import { BannerMaker } from "./banner-maker";
import { BrowserImageTool, type BrowserToolOptions } from "./browser-image-tool";
import { sampleSvgAnimation } from "./svg-animation";
import { editImageMetadata, htmlImageSnippet, type ImageMetadata } from "./image-metadata";

type CompressionMode = "lossless" | "balanced" | "small" | "manual";
import { IMAGE_INPUT_ACCEPT, SUPPORTED_IMAGE_PATH, imageExtension, imageMime, isSvg, preservesSvg, type ImageOutputFormat } from "./image-formats";
import {
  DEFAULT_VIDEO_PRESET,
  formatDuration,
  isVideoPath,
  normalizeVideoPreset,
  videoMimeFromPath,
  videoModeQuality,
  type ExportCachedVideoRequest,
  type FfmpegStatus,
  type VideoAudioMode,
  type VideoCompressMode,
  type VideoCompressRequest,
  type VideoCompressResult,
  type VideoExportMode,
  type VideoOutputFormat,
  type VideoPreset,
  type VideoProbeResult,
  type VideoProgressEvent,
} from "./video-formats";
import { browserImagePreview, needsExtendedDecoder, optimizeSvg, runExtendedImage } from "./extended-images";
type OutputFormat = ImageOutputFormat;
type ViewName = "workspace" | "banner" | "watcher" | "rename" | "convert" | "resize" | "gallery" | "preferences" | `plugin:${string}`;
type PreviewMode = "compare" | "original" | "result";
type ItemStatus = "ready" | "processing" | "done" | "error";
type ExportMode = "download" | "overwrite" | "same-folder" | "fixed-folder";
type WatermarkLayout = "tile" | "single";
type WatermarkKind = "text" | "image" | "blind";
type ThemeMode = "system" | "light" | "dark";
type ColorTheme = "graphite" | "mist" | "violet" | "green" | "white";
type UpdateCheckFrequency = "startup" | "daily" | "weekly" | "never";
type UiDensity = "auto" | "comfortable" | "compact";
type ShortcutPreferenceKey = "shortcutShow" | "shortcutPaste" | "shortcutDock" | "shortcutGallery" | "shortcutUpload";
type DockLayout = "compact" | "full";
type PreferenceSection = "rename" | "general" | "clipboard" | "files" | "images" | "video" | "dropzone" | "floating" | "hosting" | "plugins" | "shortcuts" | "about" | "sponsor";

const APP_VERSION = packageManifest.version;
const APP_RELEASE_DATE = packageManifest.releaseDate;
const LAST_UPDATE_CHECK_KEY = "piclite.update.last-checked.v1";
const GITHUB_RELEASES_URL = "https://github.com/amiaoapp/PicLite/releases/latest";

type WritableFileLike = {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
};

type FileHandleLike = {
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<WritableFileLike>;
  requestPermission?: (options: { mode: "readwrite" }) => Promise<"granted" | "denied" | "prompt">;
};

type DirectoryHandleLike = {
  name: string;
  getFileHandle: (name: string, options: { create: boolean }) => Promise<FileHandleLike>;
};

type NativeImage = { name: string; type: string; path: string; data: Uint8Array; previewData?: Uint8Array; previewType?: string; width?: number; height?: number };
type NativeImageEntry = {
  name: string;
  type: string;
  path: string;
  originalBytes: number;
  width: number;
  height: number;
  animated?: boolean;
  thumbnailType: string;
  thumbnailData: Uint8Array;
};
type NativeExportItem = { sourcePath?: string; outputName: string; data: Uint8Array };
type ImageSourceInput = { file: File; fileHandle?: FileHandleLike; sourcePath?: string };

async function imageFingerprint(file: Blob) {
  const bytes = await file.arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  // Self-hosted HTTP pages do not have SubtleCrypto.
  let forward = 0x811c9dc5, reverse = 0x811c9dc5;
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) {
    forward = Math.imul(forward ^ view[i], 0x01000193);
    reverse = Math.imul(reverse ^ view[view.length - 1 - i], 0x01000193);
  }
  return `${file.size}:${forward}:${reverse}`;
}

function pathFingerprint(path: string) {
  return /^([a-z]:[\\/]|\\\\)/i.test(path) ? `path:${path.replaceAll("\\", "/").toLowerCase()}` : `path:${path}`;
}
type UploadProvider = "webdav" | "s3" | "r2" | "oss" | "ftp" | "sftp";

type UploadSettings = {
  provider: UploadProvider;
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
};

type StoredUploadProfile = UploadSettings & { secret: string };

type NativeUploadPayload = UploadSettings & {
  secret: string;
  fileName: string;
  mimeType: string;
  data: Uint8Array;
};

type SystemFontInfo = {
  family: string;
  path: string;
  faceIndex: number;
};

type WatcherEvent = {
  id: string;
  type: "success" | "error" | "started" | "stopped";
  file?: string;
  output?: string;
  originalBytes?: number;
  outputBytes?: number;
  message?: string;
  time: number;
};

type WatcherSettings = {
  profiles?: WatcherSettings[];
  folderRename?: BatchRenameRequest;
  onlyWhenNeeded?: boolean;
  notifyOnComplete?: boolean;
  showFloatingResult?: boolean;
  inputFolder: string;
  inputFolders: string[];
  outputFolder: string;
  outputSuffix?: string;
  mode: CompressionMode;
  quality: number;
  scale: number;
  format: NativeOutputFormat;
  resize: boolean;
  resizeMode?: "shrink" | "fit" | "exact";
  maxWidth: number;
  maxHeight: number;
  stripMetadata: boolean;
  preventLarger: boolean;
  includeVideos?: boolean;
  videoFormat?: "preset" | VideoOutputFormat;
};

type WatchProfile = WatcherSettings & { id: string; name: string; enabled: boolean };

type BatchRenameRequest = {
  rootFolder: string;
  folderPattern: string;
  renameTemplate: string;
  firstPadding: number;
  secondPadding: number;
  wordSeparator: string;
  preserveOriginal: boolean;
  outputFormat: OutputFormat;
  quality: number;
};

type BatchRenameResult = {
  entries: Array<{ source: string; target: string; sourceName: string; targetName: string; matchedFolder?: string; code?: string; ready: boolean; unchanged: boolean; error?: string }>;
  matched: number;
  renamed: number;
  skipped: number;
  failed: number;
};

type NativeBridge = DesktopUpdateBridge & {
  getSystemMemory?: () => Promise<SystemMemory | null>;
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
  copyImagePath: (path: string, asFile?: boolean) => Promise<void>;
  copyText: (text: string) => Promise<void>;
  selectImages: () => Promise<NativeImage[]>;
  selectMediaPaths?: () => Promise<string[]>;
  selectImageEntries: () => Promise<NativeImageEntry[]>;
  selectImageFolderEntries: () => Promise<NativeImageEntry[]>;
  selectMediaFolder?: () => Promise<{ images: NativeImageEntry[]; videoPaths: string[] }>;
  readImagesFromPaths: (paths: string[]) => Promise<NativeImage[]>;
  readImageEntriesFromPaths: (paths: string[]) => Promise<NativeImageEntry[]>;
  selectFolder: (kind: "input" | "output" | "export") => Promise<string | null>;
  suggestScreenshotFolder: () => Promise<string | null>;
  exportImages: (payload: { mode: Exclude<ExportMode, "download">; suffix: string; fixedFolder?: string; items: NativeExportItem[] }) => Promise<{ ok: boolean; paths?: string[]; error?: string }>;
  validateWatcher: (settings: import("../desktop/clop-types").WatcherSettings) => Promise<{ ok: boolean; error?: string }>;
  startWatcher: (settings: WatcherSettings, scanExisting?: boolean) => Promise<{ ok: boolean; error?: string }>;
  stopWatcher: () => Promise<{ ok: boolean }>;
  getWatcherState: () => Promise<{ active: boolean; settings?: WatcherSettings }>;
  quickCompressPaths: (paths: string[], settings: QuickCompressSettings) => Promise<QuickCompressResult[]>;
  compressImageData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings) => Promise<{ data: Uint8Array; mimeType: string; extension: string; width: number; height: number; keptOriginal: boolean }>;
  compressImageWithWatermarkData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings, watermark: { data: string; imageScale: number; opacity: number; rotation: number; layout: WatermarkLayout; density: number; positionX: number; positionY: number }) => Promise<{ data: Uint8Array; mimeType: string; extension: string; width: number; height: number; keptOriginal: boolean }>;
  compressAnimationData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings) => Promise<{ data: Uint8Array; mimeType: string; extension: string; width: number; height: number; keptOriginal: boolean }>;
  compressAnimationWithWatermarkData: (data: Uint8Array, fileName: string, settings: QuickCompressSettings, watermark: { kind: "visible" | "blind"; data: Uint8Array; opacity: number; text: string; blindStrength: number }) => Promise<{ data: Uint8Array; mimeType: string; extension: string; width: number; height: number; keptOriginal: boolean }>;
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
  uploadImage: (payload: NativeUploadPayload) => Promise<{ url: string; remotePath: string }>;
  loadUploadProfile: () => Promise<StoredUploadProfile | null>;
  saveUploadProfile: (profile: StoredUploadProfile) => Promise<void>;
  loadAppProfile: () => Promise<NativeAppProfile | null>;
  saveAppProfile: (profile: NativeAppProfile) => Promise<void>;
  loadImportedFonts: () => Promise<Array<{ family: string; data: Uint8Array }>>;
  saveImportedFont: (family: string, data: Uint8Array) => Promise<void>;
  listSystemFonts: () => Promise<SystemFontInfo[]>;
  readSystemFont: (path: string, faceIndex: number) => Promise<{ data: Uint8Array }>;
  updateDesktopPreferences: (preferences: { minimizeToTray: boolean; showInTaskbarDock: boolean; clipboardWatcherEnabled: boolean; clipboardExcludeOffice: boolean; clipboardExcludedApps: string[]; clipboardVideoEnabled?: boolean; clipboardVideoMaxMb?: number; customFfmpegPath?: string; videoPreset?: VideoPreset; language?: "zh" | "en" }) => Promise<void>;
  setWindowTheme: (theme: ThemeMode) => Promise<void>;
  setWindowMaterial?: (options: { enabled: boolean; radius?: number }) => Promise<import("../desktop/clop-types").WindowMaterialState>;
  startDragging: () => Promise<void>;
  startResizeDragging: (direction: "East" | "North" | "NorthEast" | "NorthWest" | "South" | "SouthEast" | "SouthWest" | "West") => Promise<void>;
  showMainWindow: () => Promise<void>;
  showGalleryWindow: () => Promise<void>;
  showPreferencesWindow: (section?: PreferenceSection) => Promise<void>;
  showDropzoneWindow: () => Promise<void>;
  submitCornerDrop: (paths: string[]) => Promise<void>;
  takePendingCornerDrop: () => Promise<string[]>;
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
  onCornerDrop: (callback: () => void) => () => void;
  onTrayAction: (callback: (action: string) => void) => () => void;
  onImageImportProgress: (callback: (progress: { current: number; total: number } | null) => void) => () => void;
  onWatcherEvent: (callback: (event: WatcherEvent) => void) => () => void;
  onVideoProgress: (callback: (event: VideoProgressEvent) => void) => () => void;
  onClipboardImage: (callback: (data: Uint8Array, metadata?: ClipboardImageMetadata) => void) => () => void;
  onClipboardPaths: (callback: (paths: string[]) => void) => () => void;
  onWindowResized: (callback: (size: { width: number; height: number }) => void) => () => void;
  fetchPluginSource: (url: string) => Promise<string>;
};

declare global {
  interface Window {
    picLite?: NativeBridge;
    showOpenFilePicker?: (options: { multiple: boolean; types: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<FileHandleLike[]>;
    showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
    queryLocalFonts?: () => Promise<Array<{ family: string; fullName: string; postscriptName: string }>>;
  }
}

type ImageItem = {
  id: string;
  file: File;
  name: string;
  type: string;
  width: number;
  height: number;
  originalBytes: number;
  sourceUrl: string;
  outputUrl?: string;
  outputBlob?: Blob;
  outputBytes?: number;
  outputType?: string;
  outputWidth?: number;
  outputHeight?: number;
  status: ItemStatus;
  error?: string;
  keptOriginal?: boolean;
  sizeGuardQuality?: number;
  strategy?: string;
  fileHandle?: FileHandleLike;
  sourcePath?: string;
  sourceIsThumbnail?: boolean;
  thumbnailUrl?: string;
  sourceFingerprint?: string;
  animated?: boolean;
  mediaKind?: "image" | "video";
  durationSecs?: number;
  fps?: number;
  bitrateBps?: number;
  videoCodec?: string;
  audioCodec?: string;
  hasAudio?: boolean;
  videoJobId?: string;
  videoProgress?: VideoProgressEvent;
  outputPath?: string;
  cachedOutputPath?: string;
  encoderUsed?: string;
  videoFormatUsed?: string;
  videoConfigKey?: string;
  outputExportMode?: VideoExportMode;
  videoPreviewUrl?: string;
  outputVideoUrl?: string;
};

type WatermarkSettings = {
  enabled: boolean;
  kind: WatermarkKind;
  text: string;
  imageDataUrl: string;
  imageName: string;
  imageScale: number;
  blindStrength: number;
  layout: WatermarkLayout;
  fontFamily: string;
  fontScale: number;
  color: string;
  opacity: number;
  rotation: number;
  density: number;
  positionX: number;
  positionY: number;
  shadow: boolean;
  shadowBlur: number;
  shadowColor: string;
};

type CompressionSettings = {
  mode: CompressionMode;
  quality: number;
  scale: number;
  targetSizeKb: number;
  format: OutputFormat;
  resize: boolean;
  width: number;
  height: number;
  lockRatio: boolean;
  stripMetadata: boolean;
  preventLarger: boolean;
  watermark: WatermarkSettings;
};

type DesktopPreferences = InterfaceTypography & {
  exportPackaging: "individual" | "zip";
  exportMode: Exclude<ExportMode, "download">;
  exportSuffix: string;
  exportFolder: string;
  renameTemplate: string;
  confirmOverwrite: boolean;
  preventLarger: boolean;
  theme: ThemeMode;
  colorTheme: ColorTheme;
  dockTheme: ThemeMode;
  density: UiDensity;
  minimizeToTray: boolean;
  showInTaskbarDock: boolean;
  allowFloatingCapture: boolean;
  launchAtStartup: boolean;
  shortcutsEnabled: boolean;
  shortcutShow: string;
  shortcutPaste: string;
  shortcutDock: string;
  shortcutGallery: string;
  shortcutUpload: string;
  dockLayout: DockLayout;
  floatingStyle: "immersive";
  floatingResultSeconds: number;
  clipboardWatcherEnabled: boolean;
  clipboardExcludeOffice: boolean;
  clipboardExcludedApps: string[];
  clipboardVideoEnabled: boolean;
  clipboardVideoMaxMb: number;
  customFfmpegPath: string;
  videoPreset: VideoPreset;
  autoCopyDropResults: boolean;
  autoCheckUpdates: boolean;
  updateCheckFrequency: UpdateCheckFrequency;
  language: "zh" | "en";
};

type SavedPreset = {
  id: string;
  name: string;
  settings: CompressionSettings;
  custom?: boolean;
};

type NativeAppProfile = {
  settings: CompressionSettings;
  customPresets: SavedPreset[];
  activePresetId: string;
  localFonts: string[];
  desktopPreferences?: DesktopPreferences;
};

type QuickCompressSettings = {
  mode?: "auto" | "balanced" | "small" | "lossless" | "manual";
  quality: number;
  scale: number;
  format: NativeOutputFormat;
  stripMetadata: boolean;
  preventLarger: boolean;
  exportMode: Exclude<ExportMode, "download">;
  exportSuffix: string;
  renameTemplate?: string;
  fixedFolder?: string;
  targetSizeKb?: number;
  resize?: boolean;
  resizeMode?: "shrink" | "fit" | "exact";
  maxWidth?: number;
  maxHeight?: number;
};

type QuickCompressResult = {
  source: string;
  output?: string;
  originalBytes?: number;
  outputBytes?: number;
  keptOriginal: boolean;
  error?: string;
};

type GalleryRecord = {
  folderId?: string;
  id: string;
  name: string;
  createdAt: number;
  originalBytes: number;
  outputBytes: number;
  width: number;
  height: number;
  mimeType: string;
  blob: Blob;
  previewBlob?: Blob;
  sourcePath?: string;
  outputPath?: string;
  remoteUrl?: string;
  altText?: string;
};

type GalleryViewItem = GalleryRecord & { previewUrl: string };
type GalleryMetadataDraft = Omit<ImageMetadata, "keywords"> & { keywords: string };

type WorkspacePlugin = {
  id: string;
  nameZh: string;
  nameEn: string;
  kind: "builtin" | "html" | "url";
  enabled: boolean;
  source?: string;
  url?: string;
};

const BUILTIN_WORKSPACE_PLUGINS: WorkspacePlugin[] = [
  { id: "watcher", nameZh: "文件夹监测", nameEn: "Folder watch", kind: "builtin", enabled: false },
  { id: "rename", nameZh: "图片批量重命名", nameEn: "Batch image rename", kind: "builtin", enabled: false },
  { id: "convert", nameZh: "格式转换", nameEn: "Format converter", kind: "builtin", enabled: false },
  { id: "resize", nameZh: "尺寸调整与扩图", nameEn: "Resize & enlarge", kind: "builtin", enabled: false },
  { id: "gallery", nameZh: "图库", nameEn: "Library", kind: "builtin", enabled: false },
];

const WORKSPACE_PLUGINS_KEY = "piclite.workspacePlugins.v2";
const LEGACY_WORKSPACE_PLUGINS_KEY = "piclite.workspacePlugins.v1";

function loadWorkspacePlugins(): WorkspacePlugin[] {
  if (typeof window === "undefined") return BUILTIN_WORKSPACE_PLUGINS;
  try {
    const current = window.localStorage.getItem(WORKSPACE_PLUGINS_KEY);
    const saved = JSON.parse(current || "[]") as WorkspacePlugin[];
    const legacy = current ? [] : JSON.parse(window.localStorage.getItem(LEGACY_WORKSPACE_PLUGINS_KEY) || "[]") as WorkspacePlugin[];
    const builtins = BUILTIN_WORKSPACE_PLUGINS.map((plugin) => ({ ...plugin, enabled: saved.find((item) => item.id === plugin.id)?.enabled ?? false }));
    const all = [...builtins, ...(current ? saved : legacy).filter((plugin) => plugin.kind !== "builtin")];
    return all.sort((a,b) => { const ai=saved.findIndex(p=>p.id===a.id), bi=saved.findIndex(p=>p.id===b.id); return (ai<0?999:ai)-(bi<0?999:bi); });
  } catch { return BUILTIN_WORKSPACE_PLUGINS; }
}

function jsPluginDocument(script: string) {
  const safeScript = script.replace(/<[/]script/gi, "<" + "\\/" + "script");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#piclite-plugin-root{height:100%;margin:0;font-family:system-ui;color:#172033;background:#f7f9fc}</style></head><body><main id="piclite-plugin-root"></main><script>${safeScript}</script></body></html>`;
}

function absolutisePluginUrl(value: string, baseUrl?: string) {
  if (!baseUrl || !value || value.startsWith("#") || value.startsWith("data:") || value.startsWith("blob:") || value.startsWith("javascript:")) return value;
  try { return new URL(value, baseUrl).toString(); } catch { return value; }
}

function rewritePluginCss(css: string, baseUrl?: string) {
  if (!baseUrl) return css;
  return css.replace(/url\((['"]?)([^)'"\s]+)\1\)/g, (_match, quote: string, value: string) => `url(${quote}${absolutisePluginUrl(value, baseUrl)}${quote})`);
}

async function loadPluginText(url: string, bridge?: NativeBridge) {
  if (bridge) return bridge.fetchPluginSource(url);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

function PluginRuntime({ plugin, bridge, language, theme }: { plugin: WorkspacePlugin; bridge?: NativeBridge; language: "zh" | "en"; theme: "light" | "dark" }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let disposed = false;
    let activeApi: unknown;
    let activeHost: HTMLDivElement | null = null;
    const boot = async () => {
      try {
        setError("");
        const source = plugin.source || (plugin.url ? await loadPluginText(plugin.url, bridge) : "");
        if (!source) throw new Error(language === "en" ? "The plugin has no page source." : "插件没有可运行的页面内容。");
        if (disposed || !hostRef.current) return;

        const parsed = new DOMParser().parseFromString(source, "text/html");
        activeHost = hostRef.current;
        activeHost.dataset.theme = theme;
        const shadow = activeHost.shadowRoot || activeHost.attachShadow({ mode: "open" });
        shadow.replaceChildren();
        const runtimeStyle = document.createElement("style");
        runtimeStyle.textContent = ":host{display:block;width:100%;min-height:100%;background:#fff;color:#172033}:host([data-theme='dark']){background:#0b1220;color:#e6eef8}.piclite-plugin-page{width:100%;min-height:100%;height:auto;overflow:visible;box-sizing:border-box}";
        shadow.append(runtimeStyle);

        for (const style of Array.from(parsed.querySelectorAll("style"))) {
          const element = document.createElement("style");
          element.textContent = rewritePluginCss(style.textContent || "", plugin.url);
          shadow.append(element);
        }
        for (const link of Array.from(parsed.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]'))) {
          const href = absolutisePluginUrl(link.getAttribute("href") || "", plugin.url);
          if (!href) continue;
          const element = document.createElement("style");
          element.textContent = rewritePluginCss(await loadPluginText(href, bridge), href);
          shadow.append(element);
        }

        const page = document.createElement("div");
        page.className = "piclite-plugin-page";
        page.dataset.theme = theme;
        const body = parsed.body.cloneNode(true) as HTMLBodyElement;
        body.querySelectorAll("script").forEach((script) => script.remove());
        page.innerHTML = body.innerHTML;
        for (const element of Array.from(page.querySelectorAll<HTMLElement>("[src],[href],[action],[poster]"))) {
          for (const attribute of ["src", "href", "action", "poster"]) {
            const value = element.getAttribute(attribute);
            if (value) element.setAttribute(attribute, absolutisePluginUrl(value, plugin.url));
          }
        }
        page.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
          anchor.target = "_blank";
          anchor.rel = "noreferrer noopener";
        });
        shadow.append(page);

        const api = {
          version: "1.0.0",
          root: page.querySelector<HTMLElement>("#piclite-plugin-root") || page,
          theme,
          post(type: string, payload?: unknown) {
            window.dispatchEvent(new CustomEvent("piclite:plugin-message", { detail: { pluginId: plugin.id, type, payload } }));
          },
        };
        activeApi = api;
        (window as unknown as { PicLitePlugin?: unknown }).PicLitePlugin = api;
        const scopedStorage = new Proxy(window.localStorage, {
          get(target, key) {
            if (key === "getItem") return (name: string) => /theme/i.test(name) ? theme : target.getItem(name);
            if (key === "setItem") return (name: string, value: string) => { if (!/theme/i.test(name)) target.setItem(name, value); };
            if (key === "removeItem") return (name: string) => { if (!/theme/i.test(name)) target.removeItem(name); };
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const scopedDocument = new Proxy(document, {
          get(target, key) {
            if (key === "documentElement" || key === "body") return page;
            if (key === "querySelector") return shadow.querySelector.bind(shadow);
            if (key === "querySelectorAll") return shadow.querySelectorAll.bind(shadow);
            if (key === "getElementById") return (id: string) => shadow.querySelector(`#${CSS.escape(id)}`);
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const scopedWindow = new Proxy(window, {
          get(target, key) {
            if (key === "document") return scopedDocument;
            if (key === "localStorage") return scopedStorage;
            if (key === "PicLitePlugin") return api;
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        for (const [index, script] of Array.from(parsed.querySelectorAll("script")).entries()) {
          if ((script.type || "").toLowerCase() === "module") throw new Error(language === "en" ? "Module scripts are not supported by the trusted plugin runtime. Bundle the plugin into one classic JavaScript file." : "可信插件运行容器暂不支持 module 脚本，请把插件打包为单个普通 JavaScript 文件。");
          const src = script.getAttribute("src");
          const code = src ? await loadPluginText(absolutisePluginUrl(src, plugin.url), bridge) : script.textContent || "";
          if (disposed) return;
          new Function("window", "document", "PicLitePlugin", "localStorage", `${code}\n//# sourceURL=piclite-plugin-${plugin.id}-${index}.js`)(scopedWindow, scopedDocument, api, scopedStorage);
        }
      } catch (reason) {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      }
    };
    void boot();
    return () => {
      disposed = true;
      const target = window as unknown as { PicLitePlugin?: unknown };
      if (target.PicLitePlugin === activeApi) delete target.PicLitePlugin;
      activeHost?.shadowRoot?.replaceChildren();
    };
  }, [bridge, language, plugin, theme]);

  return <div className="plugin-runtime-shell">{error && <div className="plugin-runtime-error"><strong>{language === "en" ? "Plugin could not be loaded" : "插件载入失败"}</strong><p>{error}</p></div>}<div className="plugin-runtime" ref={hostRef} /></div>;
}

type RenameRulePreset = { id: string; name: string; custom?: boolean; values: Omit<BatchRenameRequest, "rootFolder"> };
const RENAME_RULES_KEY = "piclite.renameRules.v1";
const RENAME_LAST_REQUEST_KEY = "piclite.renameLastRequest.v1";
const DEFAULT_RENAME_RULES: RenameRulePreset[] = [
  { id: "numbers", name: "【1-1】 → 0101", values: { folderPattern: String.raw`[【\[]\s*(\d+)\s*-\s*(\d+)\s*[】\]]`, renameTemplate: "{code}_{name}", firstPadding: 2, secondPadding: 2, wordSeparator: "", preserveOriginal: false, outputFormat: "keep", quality: 86 } },
  { id: "chinese", name: "风景 / 人物", values: { folderPattern: "(风景|人物)", renameTemplate: "{1}_{name}", firstPadding: 2, secondPadding: 2, wordSeparator: "", preserveOriginal: false, outputFormat: "keep", quality: 86 } },
  { id: "english", name: "English word", values: { folderPattern: "([A-Za-z]+)", renameTemplate: "{1}_{name}", firstPadding: 2, secondPadding: 2, wordSeparator: "", preserveOriginal: false, outputFormat: "keep", quality: 86 } },
  { id: "initials", name: "New York → NY", values: { folderPattern: "([A-Za-z]+(?:[ _-]+[A-Za-z]+)*)", renameTemplate: "{1:initials}_{name}", firstPadding: 2, secondPadding: 2, wordSeparator: "", preserveOriginal: false, outputFormat: "keep", quality: 86 } },
];

function defaultRenameRequest(): BatchRenameRequest {
  const fallback: BatchRenameRequest = { rootFolder: "", ...DEFAULT_RENAME_RULES[0].values };
  if (typeof window === "undefined") return fallback;
  try { return { ...fallback, ...JSON.parse(window.localStorage.getItem(RENAME_LAST_REQUEST_KEY) || "{}"), rootFolder: "" }; }
  catch { return fallback; }
}

function loadRenameRules() {
  if (typeof window === "undefined") return DEFAULT_RENAME_RULES;
  try {
    const custom = JSON.parse(window.localStorage.getItem(RENAME_RULES_KEY) || "[]") as RenameRulePreset[];
    return [...DEFAULT_RENAME_RULES, ...custom.filter((preset) => preset.custom)];
  } catch { return DEFAULT_RENAME_RULES; }
}

function BatchRenamePage({ bridge, language, onCreateMonitor }: { bridge?: NativeBridge; language: "zh" | "en"; onCreateMonitor: (patch: Partial<WatcherSettings>, suggestedName: string) => Promise<string> }) {
  const t = useCallback((zh: string, en: string) => language === "en" ? en : zh, [language]);
  const [request, setRequest] = useState<BatchRenameRequest>(defaultRenameRequest);
  const [rulePresets, setRulePresets] = useState<RenameRulePreset[]>(loadRenameRules);
  const [selectedRuleId, setSelectedRuleId] = useState("");
  const [newRuleName, setNewRuleName] = useState("");
  const [preview, setPreview] = useState<BatchRenameResult | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const patch = (value: Partial<BatchRenameRequest>) => { setRequest((current) => ({ ...current, ...value })); setPreview(null); };
  const chooseRoot = async () => {
    const rootFolder = await bridge?.selectFolder("input");
    if (rootFolder) { patch({ rootFolder }); setStatus(""); }
  };
  const scan = async () => {
    if (!bridge || !request.rootFolder) { setStatus(t("请先选择根目录", "Choose a root folder first")); return; }
    setBusy(true); setStatus(t("正在递归扫描图片…", "Scanning images recursively…"));
    try {
      const result = await bridge.previewBatchRename(request);
      setPreview(result);
      setStatus(t(`找到 ${result.entries.length} 张图片，${result.matched} 张匹配规则`, `${result.entries.length} ${result.entries.length === 1 ? "image" : "images"} found; ${result.matched} matched`));
    } catch (error) { setPreview(null); setStatus(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (!bridge || !preview?.entries.some((entry) => entry.ready)) return;
    setBusy(true); setStatus(t("正在批量重命名…", "Renaming images…"));
    try {
      const result = await bridge.applyBatchRename(request);
      setPreview(result);
      setStatus(t(`已处理 ${result.renamed} 张，跳过 ${result.skipped} 张`, `Processed ${result.renamed}; skipped ${result.skipped}`));
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    const { rootFolder: _rootFolder, ...values } = request;
    window.localStorage.setItem(RENAME_LAST_REQUEST_KEY, JSON.stringify(values));
  }, [request]);
  useEffect(() => {
    window.localStorage.setItem(RENAME_RULES_KEY, JSON.stringify(rulePresets.filter((preset) => preset.custom)));
  }, [rulePresets]);
  const applyPreset = (value: string) => {
    setSelectedRuleId(value);
    const preset = rulePresets.find((candidate) => candidate.id === value);
    if (preset) patch(preset.values);
  };
  const currentRuleValues = (): Omit<BatchRenameRequest, "rootFolder"> => {
    const { rootFolder: _rootFolder, ...values } = request;
    return values;
  };
  const saveNewRule = () => {
    const name = newRuleName.trim();
    if (!name) { setStatus(t("先填写规则名称", "Enter a rule name first")); return; }
    const preset: RenameRulePreset = { id: `custom-${uid()}`, name, custom: true, values: currentRuleValues() };
    setRulePresets((current) => [...current, preset]);
    setSelectedRuleId(preset.id); setNewRuleName(""); setStatus(t("规则已保存", "Rule saved"));
  };
  const updateRule = () => {
    const preset = rulePresets.find((candidate) => candidate.id === selectedRuleId);
    if (!preset?.custom) { setStatus(t("内置规则请使用“另存为”保存修改", "Save a modified built-in rule as a new rule")); return; }
    setRulePresets((current) => current.map((candidate) => candidate.id === preset.id ? { ...candidate, values: currentRuleValues() } : candidate));
    setStatus(t("已覆盖保存当前规则", "Current rule updated"));
  };
  const deleteRule = () => {
    const preset = rulePresets.find((candidate) => candidate.id === selectedRuleId);
    if (!preset?.custom) return;
    setRulePresets((current) => current.filter((candidate) => candidate.id !== preset.id)); setSelectedRuleId(""); setStatus(t("自定义规则已删除", "Custom rule deleted"));
  };
  return <section className="rename-page">
    <header className="rename-hero"><span className="section-index">BUILT-IN PLUGIN / RENAME</span><h1>{t("从目录里提取，", "Extract from folders,")}<br /><span>{t("批量命名。", "rename in batches.")}</span></h1><p>{t("向上查找第一个匹配的父目录，先预览，再安全重命名或转换格式。不会覆盖已有文件。", "Find the first matching parent, preview every change, then rename or convert safely without overwriting existing files.")}</p></header>
    <div className="rename-console">
      <div className="rename-console-head"><div><i className={preview ? "active" : ""} /><strong>{busy ? t("处理中", "WORKING") : t("规则编辑器", "RULE EDITOR")}</strong></div><small>{status || t("所有处理都在本机完成", "Everything stays on this device")}</small></div>
      <div className="rename-root"><button type="button" onClick={() => void chooseRoot()}><span>⌑</span><small>{t("扫描根目录", "Root folder")}</small><strong>{request.rootFolder || t("选择包含多级子目录的文件夹", "Choose a folder with nested images")}</strong><b>{t("选择", "Choose")}</b></button></div>
      <div className="rename-fields">
        <label><span>{t("已保存规则", "Saved rule")}</span><select value={selectedRuleId} onChange={(event) => applyPreset(event.target.value)}><option value="">{t("沿用上次设置", "Last-used settings")}</option>{rulePresets.map((preset) => <option value={preset.id} key={preset.id}>{preset.custom ? `★ ${preset.name}` : preset.name}</option>)}</select></label>
        <div className="rename-rule-save"><label><span>{t("新规则名称", "New rule name")}</span><input value={newRuleName} maxLength={40} placeholder={t("例如：短横线编号", "For example: Hyphen codes")} onChange={(event) => setNewRuleName(event.target.value)} /></label><button type="button" onClick={saveNewRule}>{t("另存为", "Save as")}</button><button type="button" disabled={!rulePresets.find((preset) => preset.id === selectedRuleId)?.custom} onClick={updateRule}>{t("覆盖保存", "Update")}</button><button className="danger" type="button" disabled={!rulePresets.find((preset) => preset.id === selectedRuleId)?.custom} onClick={deleteRule}>{t("删除", "Delete")}</button></div>
        <label className="rename-pattern"><span>{t("父目录匹配规则（正则）", "Parent-folder pattern (regex)")}</span><input value={request.folderPattern} onChange={(event) => patch({ folderPattern: event.target.value })} /></label>
        <label className="rename-template"><span>{t("新文件名模板", "New filename template")}</span><input value={request.renameTemplate} onChange={(event) => patch({ renameTemplate: event.target.value })} /><small>{"{code} {name} {name:words} {name:initials} {ext} {folder} {match} {1} {2} {1:words} {1:initials} {index:03}"}</small></label>
        <label><span>{t("数字补齐位数", "Numeric padding")}</span><div className="rename-padding"><input aria-label="First padding" type="number" min="1" max="12" value={request.firstPadding} onChange={(event) => patch({ firstPadding: Math.max(1, Math.min(12, Number(event.target.value) || 1)) })} /><b>+</b><input aria-label="Second padding" type="number" min="1" max="12" value={request.secondPadding} onChange={(event) => patch({ secondPadding: Math.max(1, Math.min(12, Number(event.target.value) || 1)) })} /></div></label>
        <label><span>{t("词语连接符", "Word separator")}</span><input value={request.wordSeparator} maxLength={12} placeholder={t("可填 -、_ 或空格，留空保留原文件名", "Try -, _, or a space; leave empty to keep the original name")} onChange={(event) => patch({ wordSeparator: event.target.value })} /><small>{t("填写后会替换 {name} 中原有的空格、横线、下划线等连接符，也适用于 words 和 initials 占位符", "Replaces spaces, hyphens, underscores and other connectors in {name}; also applies to words and initials placeholders")}</small></label>
        <label><span>{t("输出格式", "Output format")}</span><select value={request.outputFormat} onChange={(event) => patch({ outputFormat: event.target.value as OutputFormat })}><option value="keep">{t("保持原格式", "Keep original format")}</option><option value="image/jpeg">JPEG</option><option value="image/webp">WebP</option><option value="image/png">PNG</option></select><small>{t("可与重命名在同一个任务中完成", "Convert and rename in one task")}</small></label>
        {request.outputFormat !== "keep" && <label><span>{t("转换质量", "Conversion quality")}</span><input type="number" min="1" max="100" value={request.quality} onChange={(event) => patch({ quality: Math.max(1, Math.min(100, Number(event.target.value) || 1)) })} /></label>}
        <label className="rename-preserve"><span>{t("原图处理", "Original files")}</span><select value={request.preserveOriginal ? "copy" : "move"} onChange={(event) => patch({ preserveOriginal: event.target.value === "copy" })}><option value="move">{t("移动原图（仅保留处理结果）", "Move originals (keep results only)")}</option><option value="copy">{t("保留原图并生成新文件", "Keep originals and create new files")}</option></select><small>{t("已有目标文件始终跳过，不会覆盖", "Existing destination files are always skipped")}</small></label>
        <p className="rename-monitor-note">{t("需要持续自动处理时，可在“文件夹监测”中同时设置输出格式和父文件夹命名规则。", "For continuous automation, configure both output format and parent-folder naming in Folder Watch.")}</p>
      </div>
      <div className="rename-actions"><button type="button" onClick={async () => setStatus(await onCreateMonitor({ inputFolder: request.rootFolder, folderRename: request, format: request.outputFormat, quality: request.quality, mode: request.outputFormat === "keep" ? "lossless" : "manual" }, t("批量重命名", "Batch rename")))}>◎ {t("按此配置添加监控任务", "Add watch task with these settings")}</button><button type="button" disabled={busy || !request.rootFolder} onClick={() => void scan()}>{busy ? "···" : "⌕"} {t("扫描并预览", "Scan and preview")}</button><button className="primary" type="button" disabled={busy || !preview?.entries.some((entry) => entry.ready)} onClick={() => void apply()}>{t("执行处理", "Apply changes")}</button></div>
      {preview && <div className="rename-preview"><header><strong>{t("重命名预览", "Rename preview")}</strong><span>{t(`${preview.matched} 个匹配 · ${preview.failed} 个冲突`, `${preview.matched} matches · ${preview.failed} conflicts`)}</span></header>{preview.entries.slice(0, 200).map((entry) => <div className={entry.ready ? "ready" : "blocked"} key={entry.source}><span title={entry.source}>{entry.sourceName}</span><b>→</b><span title={entry.target}>{entry.targetName || entry.error}</span><small>{entry.error || entry.code}</small></div>)}</div>}
    </div>
  </section>;
}

const DEFAULT_SETTINGS: CompressionSettings = {
  mode: "lossless",
  quality: 92,
  scale: 100,
  targetSizeKb: 0,
  format: "keep",
  resize: false,
  width: 1920,
  height: 1080,
  lockRatio: true,
  stripMetadata: true,
  preventLarger: true,
  watermark: {
    enabled: false,
    kind: "text",
    text: "PicLite",
    imageDataUrl: "",
    imageName: "",
    imageScale: 18,
    blindStrength: 3,
    layout: "tile",
    fontFamily: "Microsoft YaHei",
    fontScale: 4.5,
    color: "#ffffff",
    opacity: 28,
    rotation: -28,
    density: 55,
    positionX: 82,
    positionY: 88,
    shadow: true,
    shadowBlur: 7,
    shadowColor: "#000000",
  },
};

const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
  ...DEFAULT_INTERFACE_TYPOGRAPHY,
  exportMode: "same-folder",
  exportPackaging: "individual",
  exportSuffix: "-piclite",
  exportFolder: "",
  renameTemplate: "{name}{suffix}",
  confirmOverwrite: true,
  preventLarger: true,
  theme: "system",
  colorTheme: "graphite",
  dockTheme: "system",
  density: "auto",
  minimizeToTray: true,
  showInTaskbarDock: true,
  allowFloatingCapture: false,
  launchAtStartup: false,
  shortcutsEnabled: true,
  shortcutShow: "CommandOrControl+Alt+P",
  shortcutPaste: "CommandOrControl+Alt+V",
  shortcutDock: "CommandOrControl+Alt+D",
  shortcutGallery: "CommandOrControl+Alt+L",
  shortcutUpload: "CommandOrControl+Alt+U",
  dockLayout: "compact",
  floatingStyle: "immersive",
  floatingResultSeconds: 10,
  clipboardWatcherEnabled: true,
  ...DEFAULT_CLIPBOARD_SOURCE_SETTINGS,
  clipboardVideoEnabled: false,
  clipboardVideoMaxMb: 200,
  customFfmpegPath: "",
  videoPreset: DEFAULT_VIDEO_PRESET,
  autoCopyDropResults: false,
  autoCheckUpdates: true,
  updateCheckFrequency: "startup",
  language: "zh",
};

const DEFAULT_UPLOAD_SETTINGS: UploadSettings = {
  provider: "webdav",
  endpoint: "",
  bucket: "",
  region: "auto",
  accessKey: "",
  username: "",
  port: 22,
  remotePath: "piclite",
  publicBaseUrl: "",
  keyPath: "",
  pathStyle: true,
};

function loadStoredDesktopPreferences(): DesktopPreferences {
  if (typeof window === "undefined") return DEFAULT_DESKTOP_PREFERENCES;
  try {
    const saved = window.localStorage.getItem("piclite.desktopPreferences.v1");
    const stored = saved ? JSON.parse(saved) as Partial<DesktopPreferences> : {};
    let clipboardWatcherEnabled = stored.clipboardWatcherEnabled ?? DEFAULT_DESKTOP_PREFERENCES.clipboardWatcherEnabled;
    let autoCopyDropResults = stored.autoCopyDropResults ?? false;
    let sourceSettings = { clipboardExcludeOffice: stored.clipboardExcludeOffice ?? true, clipboardExcludedApps: normalizeClipboardExcludedApps(stored.clipboardExcludedApps) };
    let videoPrefs = {
      clipboardVideoEnabled: stored.clipboardVideoEnabled ?? DEFAULT_DESKTOP_PREFERENCES.clipboardVideoEnabled,
      clipboardVideoMaxMb: stored.clipboardVideoMaxMb ?? DEFAULT_DESKTOP_PREFERENCES.clipboardVideoMaxMb,
      customFfmpegPath: stored.customFfmpegPath ?? DEFAULT_DESKTOP_PREFERENCES.customFfmpegPath,
      videoPreset: normalizeVideoPreset(stored.videoPreset),
    };
    try {
      const desktop = loadDesktopSettings();
      // Older builds saved a false main-window default beside the actual
      // enabled desktop optimiser. Prefer that dedicated setting during the
      // migration so startup does not silently disable clipboard monitoring.
      clipboardWatcherEnabled = desktop.clipboardOptimiser;
      autoCopyDropResults = desktop.autoCopyDropResults;
      sourceSettings = { clipboardExcludeOffice: desktop.clipboardExcludeOffice, clipboardExcludedApps: desktop.clipboardExcludedApps };
      videoPrefs = {
        clipboardVideoEnabled: desktop.clipboardVideoEnabled,
        clipboardVideoMaxMb: desktop.clipboardVideoMaxMb,
        customFfmpegPath: desktop.customFfmpegPath,
        videoPreset: normalizeVideoPreset(desktop.videoPreset),
      };
    } catch { /* keep the main-window value when the old desktop key is malformed */ }
    const preferences = { ...DEFAULT_DESKTOP_PREFERENCES, ...stored, clipboardWatcherEnabled, autoCopyDropResults, ...sourceSettings, ...videoPrefs } as DesktopPreferences & { dockLayout?: string };
    // 0.11 之前的“桌宠”偏好自动迁移到紧凑压缩坞。
    const colorTheme: ColorTheme = ["graphite", "mist", "violet", "green", "white"].includes(preferences.colorTheme)
      ? preferences.colorTheme
      : "graphite";
    const updateCheckFrequency: UpdateCheckFrequency = ["startup", "daily", "weekly", "never"].includes(preferences.updateCheckFrequency)
      ? preferences.updateCheckFrequency
      : preferences.autoCheckUpdates === false ? "never" : "startup";
    return { ...preferences, ...normalizeInterfaceTypography(preferences), floatingStyle: "immersive", colorTheme, updateCheckFrequency, autoCheckUpdates: updateCheckFrequency !== "never", dockLayout: preferences.dockLayout === "full" ? "full" : "compact", language: preferences.language === "en" ? "en" : "zh" };
  } catch {
    return DEFAULT_DESKTOP_PREFERENCES;
  }
}

function loadUploadSettings(): UploadSettings {
  if (typeof window === "undefined") return DEFAULT_UPLOAD_SETTINGS;
  try {
    const saved = window.localStorage.getItem("piclite.uploadSettings.v1");
    return saved ? { ...DEFAULT_UPLOAD_SETTINGS, ...JSON.parse(saved) } as UploadSettings : DEFAULT_UPLOAD_SETTINGS;
  } catch {
    return DEFAULT_UPLOAD_SETTINGS;
  }
}

function resolveTheme(theme: ThemeMode) {
  return theme === "system"
    ? (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    : theme;
}

function presetSettings(mode: CompressionMode, quality: number, scale = 100): CompressionSettings {
  return { ...DEFAULT_SETTINGS, mode, quality, scale, watermark: { ...DEFAULT_SETTINGS.watermark } };
}

const BUILT_IN_PRESETS: SavedPreset[] = [
  { id: "lossless", name: "无损优先", settings: presetSettings("lossless", 92) },
  { id: "balanced", name: "智能平衡", settings: presetSettings("balanced", 82) },
  { id: "small", name: "更小体积", settings: presetSettings("small", 45, 75) },
];

function loadStoredSettings() {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const saved = window.localStorage.getItem("piclite.compressionSettings.v2");
    if (!saved) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(saved) as Partial<CompressionSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed, watermark: { ...DEFAULT_SETTINGS.watermark, ...parsed.watermark } };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadStoredPresets() {
  if (typeof window === "undefined") return BUILT_IN_PRESETS;
  try {
    const saved = window.localStorage.getItem("piclite.customPresets.v1");
    const custom = saved ? JSON.parse(saved) as SavedPreset[] : [];
    return [...BUILT_IN_PRESETS, ...custom.filter((preset) => preset.custom)];
  } catch {
    return BUILT_IN_PRESETS;
  }
}

const DEFAULT_WATCHER_SETTINGS: WatcherSettings = {
  inputFolder: "",
  inputFolders: [],
  outputFolder: "",
  mode: "lossless",
  quality: 92,
  scale: 100,
  format: "keep",
  resize: false,
  resizeMode: "shrink",
  maxWidth: 2560,
  maxHeight: 2560,
  stripMetadata: true,
  preventLarger: true,
  onlyWhenNeeded: false,
  notifyOnComplete: true,
  showFloatingResult: false,
  includeVideos: false,
  videoFormat: "preset",
};

const VIDEO_PLACEHOLDER_THUMB = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#1b2621"/><rect x="108" y="54" width="104" height="72" rx="14" fill="#293d34"/><polygon points="148,74 148,106 178,90" fill="#c8ff5c"/></svg>`,
)}`;

function revokeIfBlob(url?: string) {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

function videoResolutionOption(maxWidth: number, maxHeight: number) {
  if (maxWidth >= 3840 || maxHeight >= 2160) return "2160";
  if (maxWidth >= 1920 || maxHeight >= 1080) return "1080";
  if (maxWidth >= 1280 || maxHeight >= 720) return "720";
  if (maxWidth >= 854 || maxHeight >= 480) return "480";
  return "0";
}

function videoResolutionDimensions(choice: string): { maxWidth: number; maxHeight: number } {
  if (choice === "2160") return { maxWidth: 3840, maxHeight: 2160 };
  if (choice === "1080") return { maxWidth: 1920, maxHeight: 1080 };
  if (choice === "720") return { maxWidth: 1280, maxHeight: 720 };
  if (choice === "480") return { maxWidth: 854, maxHeight: 480 };
  return { maxWidth: 0, maxHeight: 0 };
}

function workbenchVideoProgressText(t: (zh: string, en: string) => string, progress?: VideoProgressEvent) {
  if (!progress) return t("排队等待压缩…", "Queued…");
  if (progress.stage === "probing") return t("正在分析视频…", "Probing…");
  if (progress.stage === "finalising") return t("正在封装输出…", "Finalising…");
  const percent = Math.round(Math.max(0, Math.min(100, progress.percent)));
  const parts = [`${percent}%`];
  if (progress.speed) parts.push(progress.speed);
  if (progress.pass) parts.push(t(`第 ${progress.pass} 遍`, `Pass ${progress.pass}`));
  return parts.join(" · ");
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const GALLERY_DB_NAME = "piclite-gallery";
const GALLERY_STORE_NAME = "images";

function openGalleryDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(GALLERY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(GALLERY_STORE_NAME)) request.result.createObjectStore(GALLERY_STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("图库无法打开"));
  });
}

async function galleryPut(record: GalleryRecord) {
  const database = await openGalleryDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(GALLERY_STORE_NAME, "readwrite");
    const store = transaction.objectStore(GALLERY_STORE_NAME);
    const previous = store.get(record.id);
    previous.onsuccess = () => store.put({ ...record, folderId: chooseFolderForWrite(record.folderId, previous.result, loadLibraryFolders().defaultFolderId) });
    previous.onerror = () => reject(previous.error);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("图库写入失败"));
  });
  database.close();
}

async function galleryList() {
  const database = await openGalleryDb();
  const records = await new Promise<GalleryRecord[]>((resolve, reject) => {
    const request = database.transaction(GALLERY_STORE_NAME, "readonly").objectStore(GALLERY_STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as GalleryRecord[]);
    request.onerror = () => reject(request.error || new Error("图库读取失败"));
  });
  database.close();
  return records.sort((left, right) => right.createdAt - left.createdAt);
}

async function galleryDelete(id: string) {
  const database = await openGalleryDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(GALLERY_STORE_NAME, "readwrite");
    transaction.objectStore(GALLERY_STORE_NAME).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("图库删除失败"));
  });
  database.close();
}

async function galleryDeleteMany(ids: string[]) {
  if (!ids.length) return;
  const database = await openGalleryDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(GALLERY_STORE_NAME, "readwrite");
    const store = transaction.objectStore(GALLERY_STORE_NAME);
    ids.forEach((id) => store.delete(id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("图库批量删除失败"));
  });
  database.close();
}

function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; value >= 1024 && index < units.length; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

function savedPercent(original = 0, output = 0) {
  if (!original || !output) return 0;
  return Math.round((1 - output / original) * 100);
}

function sizeChangeLabel(original = 0, output = 0) {
  const saved = savedPercent(original, output);
  if (saved > 0) return `−${saved}%`;
  if (saved < 0) return `+${Math.abs(saved)}%`;
  return "0%";
}

function modeFromQuality(quality: number): CompressionMode {
  if (quality >= 100) return "lossless";
  return "manual";
}

function formatScale(scale: number) {
  return `${scale < 1 ? scale.toFixed(1) : Math.round(scale)}%`;
}

function outputExtension(type: string, originalName: string) {
  // JFIF uses JPEG bytes but retains the explicitly requested extension.
  return imageExtension(type) || originalName.split(".").pop()?.toLowerCase() || "png";
}
function mimeFromName(name: string) { return imageMime(name); }

async function isAnimatedWebPFile(file: File) {
  if (file.type !== "image/webp" && !/\.webp$/i.test(file.name)) return false;
  const bytes = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
  if (bytes.length < 21) return false;
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return false;
  if (ascii(12, 4) === "VP8X" && (bytes[20] & 0x02) !== 0) return true;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const chunk = ascii(offset, 4);
    if (chunk === "ANIM" || chunk === "ANMF") return true;
    const size = bytes[offset + 4] | (bytes[offset + 5] << 8) | (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24);
    if (size < 0) return false;
    const next = offset + 8 + size + (size & 1);
    if (next <= offset || next > bytes.length) return false;
    offset = next;
  }
  return false;
}

async function isBatchAnimation(file: File) {
  const type = file.type || mimeFromName(file.name);
  if (type === "image/gif" || /\.gif$/i.test(file.name)) return true;
  if (/^image\/(?:a?png)$/.test(type) || /\.a?png$/i.test(file.name)) return isAnimatedPng(file);
  return isAnimatedWebPFile(file);
}

function outputName(item: ImageItem, suffix = "-piclite", template = "{name}{suffix}") {
  const base = item.name.replace(/\.[^.]+$/, "");
  const extension = outputExtension(item.outputType || item.type, item.name);
  const now = new Date();
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((value) => String(value).padStart(2, "0")).join("-");
  let value = (template.trim() || "{name}{suffix}")
    .replaceAll("{name}", base)
    .replaceAll("{suffix}", suffix)
    .replaceAll("{date}", date)
    .replaceAll("{time}", time)
    .replaceAll("{datetime}", `${date}_${time}`)
    .replaceAll("{size}", String(item.outputBytes || item.originalBytes))
    .replaceAll("{width}", String(item.outputWidth || item.width))
    .replaceAll("{height}", String(item.outputHeight || item.height))
    .replaceAll("{ext}", extension);
  if (!template.includes("{ext}")) value += `.${extension}`;
  return Array.from(value, (character) => '<>:"/\\|?*'.includes(character) || character.charCodeAt(0) < 32 ? "-" : character).join("");
}

function cleanSuffix(value: string) {
  const forbidden = '<>:"/\\|?*';
  const safe = Array.from(value.trim(), (character) => character.charCodeAt(0) < 32 || forbidden.includes(character) ? "-" : character).join("").replace(/\.+$/g, "");
  if (!safe) return "-piclite";
  return safe.startsWith("-") || safe.startsWith("_") ? safe : `-${safe}`;
}

async function getDimensions(file: File) {
  const { width, height } = await browserImagePreview(file);
  return { width, height };
}

async function stripPngMetadata(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 12 || !signature.every((value, index) => bytes[index] === value)) return file;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [bytes.slice(0, 8)];
  const removable = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const end = offset + 12 + length;
    if (end > bytes.length) return file;
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
    if (!removable.has(type)) chunks.push(bytes.slice(offset, end));
    offset = end;
    if (type === "IEND") break;
  }
  return new Blob(chunks.map((chunk) => chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer), { type: "image/png" });
}

async function stripJpegMetadata(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return file;
  const segments: Uint8Array[] = [bytes.slice(0, 2)];
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return file;
    const marker = bytes[offset + 1];
    if (marker === 0xda) {
      segments.push(bytes.slice(offset));
      break;
    }
    if (marker === 0xd9) {
      segments.push(bytes.slice(offset, offset + 2));
      break;
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return file;
    const removable = marker === 0xfe || marker === 0xe1 || marker === 0xed;
    if (!removable) {
      segments.push(bytes.slice(offset, end));
    } else if (marker === 0xe1) {
      const orientation = readExifOrientation(bytes, offset, end);
      if (orientation > 1) segments.push(minimalOrientationSegment(orientation));
    }
    offset = end;
  }
  return new Blob(segments.map((segment) => segment.buffer.slice(segment.byteOffset, segment.byteOffset + segment.byteLength) as ArrayBuffer), { type: "image/jpeg" });
}

function readExifOrientation(bytes: Uint8Array, offset: number, end: number) {
  const payload = offset + 4;
  if (payload + 14 > end || String.fromCharCode(...bytes.slice(payload, payload + 6)) !== "Exif\0\0") return 1;
  const tiff = payload + 6;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const count = view.getUint16(ifd, little);
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > end) break;
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
  }
  return 1;
}

function minimalOrientationSegment(orientation: number) {
  const segment = new Uint8Array(36);
  segment.set([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0);
  const view = new DataView(segment.buffer);
  const tiff = 10;
  view.setUint16(tiff, 0x4d4d, false);
  view.setUint16(tiff + 2, 42, false);
  view.setUint32(tiff + 4, 8, false);
  view.setUint16(tiff + 8, 1, false);
  view.setUint16(tiff + 10, 0x0112, false);
  view.setUint16(tiff + 12, 3, false);
  view.setUint32(tiff + 14, 1, false);
  view.setUint16(tiff + 18, Math.min(8, Math.max(1, orientation)), false);
  view.setUint32(tiff + 22, 0, false);
  return segment;
}

async function optimizeLosslessly(file: File) {
  if (file.type === "image/jpeg") return stripJpegMetadata(file);
  if (file.type === "image/png") return stripPngMetadata(file);
  return file;
}

function getTargetDimensions(item: Pick<ImageItem, "width" | "height">, settings: CompressionSettings) {
  let ratio = Math.min(1, Math.max(0.001, settings.scale / 100));
  if (settings.resize && settings.lockRatio) {
    const maxWidth = Math.max(1, settings.width || item.width);
    const maxHeight = Math.max(1, settings.height || item.height);
    ratio = Math.min(ratio, maxWidth / item.width, maxHeight / item.height);
  }

  if (settings.resize && !settings.lockRatio) {
    return {
      width: Math.max(1, Math.round(Math.min(item.width * ratio, settings.width || item.width))),
      height: Math.max(1, Math.round(Math.min(item.height * ratio, settings.height || item.height))),
    };
  }

  return {
    width: Math.max(1, Math.round(item.width * ratio)),
    height: Math.max(1, Math.round(item.height * ratio)),
  };
}

function hasWatermark(watermark: WatermarkSettings) {
  if (!watermark.enabled) return false;
  if (watermark.kind === "image") return Boolean(watermark.imageDataUrl);
  return Boolean(watermark.text.trim());
}

async function createWatermarkLayer(width: number, height: number, watermark: WatermarkSettings) {
  if (!hasWatermark(watermark) || watermark.kind === "blind") return null;

  const layer = document.createElement("canvas");
  layer.width = width;
  layer.height = height;
  const layerContext = layer.getContext("2d", { alpha: true });
  if (!layerContext) return null;

  let markWidth = 0;
  let markHeight = 0;
  let drawMark: (context: CanvasRenderingContext2D) => void;
  if (watermark.kind === "image") {
    const response = await fetch(watermark.imageDataUrl);
    const bitmap = await createImageBitmap(await response.blob());
    const maxSide = Math.max(12, Math.min(width, height) * watermark.imageScale / 100);
    const ratio = Math.min(maxSide / bitmap.width, maxSide / bitmap.height);
    markWidth = Math.max(1, bitmap.width * ratio);
    markHeight = Math.max(1, bitmap.height * ratio);
    drawMark = (context) => context.drawImage(bitmap, -markWidth / 2, -markHeight / 2, markWidth, markHeight);
  } else {
    const text = watermark.text.trim();
    const fontSize = Math.max(8, Math.min(width, height) * (watermark.fontScale / 100));
    layerContext.fillStyle = watermark.color;
    layerContext.font = `${fontSize}px "${watermark.fontFamily.replaceAll('"', "")}", sans-serif`;
    layerContext.textAlign = "center";
    layerContext.textBaseline = "middle";
    if (watermark.shadow) {
      layerContext.shadowColor = watermark.shadowColor;
      layerContext.shadowBlur = watermark.shadowBlur;
      layerContext.shadowOffsetX = Math.max(1, watermark.shadowBlur * 0.2);
      layerContext.shadowOffsetY = Math.max(1, watermark.shadowBlur * 0.2);
    }
    markWidth = Math.max(fontSize * 2, layerContext.measureText(text).width);
    markHeight = fontSize;
    drawMark = (context) => context.fillText(text, 0, 0);
  }

  const angle = watermark.rotation * Math.PI / 180;
  if (watermark.layout === "single") {
    layerContext.translate(width * watermark.positionX / 100, height * watermark.positionY / 100);
    layerContext.rotate(angle);
    drawMark(layerContext);
  } else {
    const diagonal = Math.hypot(width, height);
    const density = Math.min(1, Math.max(0, watermark.density / 100));
    // A non-linear curve gives the low end real breathing room: 0% is deliberately
    // sparse enough for one or two marks on ordinary photos, while 100% stays dense.
    const sparse = (1 - density) ** 2;
    const stepX = markWidth + markHeight * (1.05 + sparse * 18);
    const stepY = markHeight * (1.45 + sparse * 14);
    layerContext.translate(width / 2, height / 2);
    layerContext.rotate(angle);
    let row = 0;
    for (let y = -diagonal; y <= diagonal; y += stepY) {
      const offset = row % 2 ? stepX / 2 : 0;
      for (let x = -diagonal - offset; x <= diagonal; x += stepX) {
        layerContext.save();
        layerContext.translate(x + offset, y);
        drawMark(layerContext);
        layerContext.restore();
      }
      row += 1;
    }
  }
  return layer;
}

function applyWatermark(context: CanvasRenderingContext2D, width: number, height: number, watermark: WatermarkSettings, layer: HTMLCanvasElement | null) {
  if (!layer) return;
  // Composite once so the opacity applies equally to the glyph and shadow.
  context.save();
  context.globalAlpha = Math.min(1, Math.max(0.01, watermark.opacity / 100));
  context.drawImage(layer, 0, 0);
  context.restore();
}

function applyBlindWatermark(context: CanvasRenderingContext2D, width: number, height: number, watermark: WatermarkSettings) {
  if (!watermark.enabled || watermark.kind !== "blind" || !watermark.text.trim()) return;
  const payload = new TextEncoder().encode(`PicLite:${watermark.text.trim()}`);
  const bits = Array.from(payload).flatMap((byte) => Array.from({ length: 8 }, (_, bit) => (byte >> (7 - bit)) & 1));
  if (!bits.length) return;
  const image = context.getImageData(0, 0, width, height);
  const strength = Math.max(1, Math.min(8, Math.round(watermark.blindStrength)));
  const block = 8;
  const blocksAcross = Math.ceil(width / block);
  for (let y = 0; y < height; y += block) {
    for (let x = 0; x < width; x += block) {
      const bit = bits[((y / block) * blocksAcross + x / block) % bits.length] ? 1 : -1;
      const samples = [[1, 1, 1], [2, 1, -1], [5, 5, 1], [6, 5, -1]] as const;
      for (const [dx, dy, carrier] of samples) {
        const px = x + dx;
        const py = y + dy;
        if (px >= width || py >= height) continue;
        const offset = (py * width + px) * 4;
        const delta = bit * carrier * strength;
        image.data[offset] = Math.max(0, Math.min(255, image.data[offset] + delta));
        image.data[offset + 1] = Math.max(0, Math.min(255, image.data[offset + 1] + delta));
        image.data[offset + 2] = Math.max(0, Math.min(255, image.data[offset + 2] + delta));
      }
    }
  }
  context.putImageData(image, 0, 0);
}

type DecodedGifFrame = {
  image: {
    duration?: number | null;
    close: () => void;
  };
};

type GifDecoder = {
  tracks: { ready: Promise<void>; selectedTrack?: { frameCount?: number; repetitionCount?: number } | null };
  decode: (options: { frameIndex: number }) => Promise<DecodedGifFrame>;
  close: () => void;
};

type GifDecoderConstructor = new (options: { data: ArrayBuffer; type: string }) => GifDecoder;

async function animatedGifCompress(item: ImageItem, settings: CompressionSettings, inputType: "image/gif" | "image/webp" = "image/gif") {
  const Decoder = (window as unknown as { ImageDecoder?: GifDecoderConstructor }).ImageDecoder;
  if (!Decoder) throw new Error("动态 GIF 实时压缩需要最新版 Chrome、Edge 或桌面客户端");

  const { width, height } = getTargetDimensions(item, settings);
  const decoder = new Decoder({ data: await item.file.arrayBuffer(), type: inputType });
  await decoder.tracks.ready;
  const frameCount = decoder.tracks.selectedTrack?.frameCount || 1;
  const webp = inputType === "image/webp";
  const repetitionCount = decoder.tracks.selectedTrack?.repetitionCount;
  const repeat = !webp || repetitionCount === Infinity ? 0 : repetitionCount ? Math.min(65535, repetitionCount) : -1;
  const encoder = GIFEncoder();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: true, willReadFrequently: true });
  if (!context) {
    decoder.close();
    throw new Error("当前浏览器无法创建 GIF 画布");
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const colors = Math.max(2, Math.min(256, Math.round(2 + 254 * (settings.quality / 100) ** 1.45)));
  const watermarkLayer = await createWatermarkLayer(width, height, settings.watermark);

  try {
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
      const { image } = await decoder.decode({ frameIndex });
      context.clearRect(0, 0, width, height);
      context.drawImage(image as unknown as CanvasImageSource, 0, 0, width, height);
      applyWatermark(context, width, height, settings.watermark, watermarkLayer);
      applyBlindWatermark(context, width, height, settings.watermark);
      const rgba = context.getImageData(0, 0, width, height).data;
      const palette = quantize(rgba, colors, { format: "rgba4444", oneBitAlpha: true });
      const indexed = stochasticDitherToPalette(rgba, palette, width, height, settings.quality);
      const transparentIndex = palette.findIndex((color) => color[3] === 0);
      encoder.writeFrame(indexed, width, height, {
        palette,
        delay: webp
          ? Math.min(655350, Math.max(10, Math.round((image.duration ?? 100_000) / 1000)))
          : Math.max(20, Math.round((image.duration || 100_000) / 1000)),
        repeat,
        ...(webp && { dispose: 2 }),
        transparent: transparentIndex >= 0,
        transparentIndex: Math.max(0, transparentIndex),
      });
      image.close();
    }
    encoder.finish();
    return { blob: new Blob([new Uint8Array(encoder.bytes())], { type: "image/gif" }), width, height };
  } finally {
    decoder.close();
  }
}

async function animatedSvgCompress(item: ImageItem, settings: CompressionSettings, type: "image/gif" | "image/webp"): Promise<CompressionResult | null> {
  const { width, height } = getTargetDimensions(item, settings);
  const sampled = await sampleSvgAnimation(item.file, { width: item.width, height: item.height }, { width, height });
  if (!sampled) return null;
  const result = await runExtendedImage({
    operation: "animation", frames: sampled.frames, type, width, height,
    quality: settings.mode === "lossless" ? 100 : settings.quality,
    lossless: settings.mode === "lossless", loop: sampled.loop,
    targetBytes: Math.max(0, settings.targetSizeKb * 1000),
  });
  return {
    blob: new Blob([new Uint8Array(result.data)], { type: result.type }),
    width: result.width, height: result.height,
    strategy: type === "image/gif" ? "GIF · 保留 SVG 动画" : "WebP · 保留 SVG 动画",
  };
}

async function canvasCompress(item: ImageItem, settings: CompressionSettings, nativeBridge?: NativeBridge) {
  const bitmapFile = nativeBridge && /\.hei[cf]$/i.test(item.name)
    ? await nativeBridge.compressImageData(new Uint8Array(await item.file.arrayBuffer()), item.name, { mode: "manual", quality: 100, scale: 100, format: "image/png", stripMetadata: false, preventLarger: false, exportMode: "same-folder", exportSuffix: "-piclite" }).then((result) => new Blob([new Uint8Array(result.data)], { type: result.mimeType }))
    : item.file;
  const bitmap = await createImageBitmap(bitmapFile);
  const { width, height } = getTargetDimensions(item, settings);

  const sameSize = width === item.width && height === item.height;
  if (settings.quality >= 100 && settings.format === "keep" && sameSize && !hasWatermark(settings.watermark)) {
    bitmap.close();
    const blob = settings.stripMetadata ? await optimizeLosslessly(item.file) : item.file;
    return { blob, width, height };
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) throw new Error("当前浏览器无法创建图片画布");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";

  let outputType = settings.format === "keep" ? item.type : settings.format;
  if (/^image\/hei[cf]$/i.test(outputType)) outputType = "image/webp";
  if (!["image/jpeg", "image/png", "image/webp"].includes(outputType)) outputType = "image/png";
  if (outputType === "image/jpeg") {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const watermarkLayer = await createWatermarkLayer(width, height, settings.watermark);
  applyWatermark(context, width, height, settings.watermark, watermarkLayer);
  applyBlindWatermark(context, width, height, settings.watermark);

  const quality = Math.min(1, Math.max(0.01, settings.quality / 100));
  // Canvas ignores the quality argument for PNG. At 100% we deliberately keep
  // true-colour lossless output; below 100% we write an indexed PNG so that the
  // shared quality control has a real, predictable effect while retaining alpha.
  let result: Blob | null;
  if (outputType === "image/webp" && nativeBridge) {
    // WKWebView cannot encode WebP. Generate the composited PNG once and pass
    // it to Rust as compact Base64; avoid a failed WebP encode and millions of
    // JSON array entries on every preview.
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("当前桌面环境无法编码图片水印");
    const converted = await nativeBridge.compressImageData(
      new Uint8Array(await png.arrayBuffer()),
      item.name.replace(/\.[^.]+$/, ".png"),
      { mode: "manual", quality: settings.quality, scale: 100, format: "image/webp", stripMetadata: true, preventLarger: false, exportMode: "same-folder", exportSuffix: "-piclite" },
    );
    result = new Blob([new Uint8Array(converted.data)], { type: converted.mimeType });
  } else {
    result = outputType === "image/png" && settings.quality < 100
      ? await encodeIndexedPng(context, width, height, settings.quality)
      : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outputType, quality));
  }
  if (!result) throw new Error("当前浏览器不支持所选输出格式");
  if (!isRequestedMimeType(result.type, outputType)) {
    throw new Error(`当前浏览器把 ${outputType} 回退成了 ${result.type || "未知格式"}，已阻止错误格式结果`);
  }
  if (settings.quality >= 100 && settings.format === "keep" && sameSize && !hasWatermark(settings.watermark) && result.size >= item.originalBytes) {
    const blob = settings.stripMetadata ? await optimizeLosslessly(item.file) : item.file;
    return { blob, width, height };
  }
  return { blob: result, width, height };
}

function pngPaletteSize(quality: number) {
  const normalized = Math.min(0.99, Math.max(0.01, quality / 100));
  return Math.max(64, Math.min(256, Math.round(64 + 192 * normalized ** 1.35)));
}

function stochasticDitherToPalette(
  rgba: Uint8ClampedArray,
  palette: number[][],
  width: number,
  height: number,
  quality: number,
) {
  const dithered = new Uint8ClampedArray(rgba);
  const strength = Math.max(2, Math.min(12, Math.ceil((100 - Math.max(1, Math.min(99, quality))) / 6)));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixelOffset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        let hash = (Math.imul(x & 63, 374761393) + Math.imul(y & 63, 668265263) + Math.imul(channel, -2048144777)) >>> 0;
        hash = Math.imul(hash ^ (hash >>> 13), 1274126177) >>> 0;
        hash ^= hash >>> 16;
        const triangular = (hash & 255) - ((hash >>> 8) & 255);
        dithered[pixelOffset + channel] = Math.max(0, Math.min(255, rgba[pixelOffset + channel] + triangular * strength / 255));
      }
    }
  }
  return applyPalette(dithered, palette, "rgba4444");
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function pngChunk(type: string, data: Uint8Array) {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  let crc = 0xffffffff;
  for (let index = 4; index < 8 + data.length; index += 1) crc = PNG_CRC_TABLE[(crc ^ chunk[index]) & 0xff] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return chunk;
}

async function encodeIndexedPng(context: CanvasRenderingContext2D, width: number, height: number, quality: number) {
  if (typeof CompressionStream === "undefined") {
    return new Promise<Blob | null>((resolve) => context.canvas.toBlob(resolve, "image/png"));
  }
  const rgba = context.getImageData(0, 0, width, height).data;
  const palette = quantize(rgba, pngPaletteSize(quality), { format: "rgba4444", oneBitAlpha: false });
  const indexed = stochasticDitherToPalette(rgba, palette, width, height, quality);
  const scanlines = new Uint8Array((width + 1) * height);
  for (let row = 0; row < height; row += 1) scanlines.set(indexed.subarray(row * width, (row + 1) * width), row * (width + 1) + 1);

  const compressed = new Uint8Array(await new Response(
    new Blob([scanlines.buffer]).stream().pipeThrough(new CompressionStream("deflate")),
  ).arrayBuffer());
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 3, 0, 0, 0], 8);
  const paletteRgb = new Uint8Array(palette.length * 3);
  const paletteAlpha = new Uint8Array(palette.length);
  palette.forEach((color, index) => {
    paletteRgb.set(color.slice(0, 3), index * 3);
    paletteAlpha[index] = color[3] ?? 255;
  });
  let alphaLength = paletteAlpha.length;
  while (alphaLength > 0 && paletteAlpha[alphaLength - 1] === 255) alphaLength -= 1;
  const chunks = [PNG_SIGNATURE, pngChunk("IHDR", header), pngChunk("PLTE", paletteRgb)];
  if (alphaLength > 0) chunks.push(pngChunk("tRNS", paletteAlpha.subarray(0, alphaLength)));
  chunks.push(pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array()));
  return new Blob(chunks.map((chunk) => chunk.buffer as ArrayBuffer), { type: "image/png" });
}

type CompressionResult = { blob: Blob; width: number; height: number; keptOriginal?: boolean; sizeGuardQuality?: number; strategy?: string };

function smartCandidates(item: ImageItem, settings: CompressionSettings) {
  if (settings.mode === "manual" || settings.format !== "keep" || item.type === "image/gif" || hasWatermark(settings.watermark)) return [settings];

  // Desktop uses native JPEG/WebP/PNG encoders in parallel. The browser path
  // mirrors the important part of that policy with the source format and WebP,
  // which preserves transparency and avoids the old 6–27 pass delay.
  const quality = settings.mode === "lossless"
    ? Math.min(settings.quality, 92)
    : settings.mode === "balanced"
      ? Math.min(settings.quality, 82)
      : Math.min(settings.quality, 48);
  return smartCandidateOutputFormats<OutputFormat>(settings.format).map((format) => ({
    ...settings,
    quality,
    format,
  }));
}

function strategyLabel(settings: CompressionSettings) {
  const format = settings.format === "keep" ? "原格式" : settings.format.split("/")[1].toUpperCase();
  return `${format} · ${Math.round(settings.quality)}% · ${formatScale(settings.scale)} 尺寸`;
}

async function compressImageBase(item: ImageItem, settings: CompressionSettings, nativeBridge?: NativeBridge): Promise<CompressionResult> {
  const animatedWebP = await isAnimatedWebPFile(item.file);
  if (!nativeBridge && animatedWebP && settings.format === "image/gif") {
    if (hasWatermark(settings.watermark)) throw new Error("请先转换为 GIF，再添加水印");
    const result = await animatedGifCompress(item, settings, "image/webp");
    return { ...result, strategy: "GIF · 保留动画帧" };
  }
  const extendedOutput = !["keep", "image/jpeg", "image/png", "image/webp"].includes(settings.format);
  if (!nativeBridge && (extendedOutput || isSvg(item.file) || needsExtendedDecoder(item.file))) {
    if (item.type === "image/gif" || animatedWebP) throw new Error("此动画转换请使用桌面客户端，避免丢失动画帧");
    if (hasWatermark(settings.watermark)) throw new Error("新增格式请先转换为 PNG 或 WebP 后再添加水印");
    const { width, height } = getTargetDimensions(item, settings);
    let input = item.file as Blob;
    if (isSvg(item.file)) {
      const image = new Image(), url = URL.createObjectURL(new Blob([item.file], { type: "image/svg+xml" }));
      try {
        image.src = url; await image.decode();
        const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
        const context = canvas.getContext("2d"); if (!context) throw new Error("无法创建 SVG 画布");
        context.drawImage(image, 0, 0, width, height);
        input = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("SVG 渲染失败")), "image/png"));
      } finally { URL.revokeObjectURL(url); }
    }
    const type = settings.format === "keep" ? (isSvg(item.file) ? "image/png" : item.type || imageMime(item.name)) : settings.format;
    const result = await runExtendedImage({ operation: "convert", data: new Uint8Array(await input.arrayBuffer()), inputType: input === item.file ? imageMime(item.name) : "image/png", type, quality: settings.quality, stripMetadata: settings.stripMetadata, width, height });
    if (settings.preventLarger && settings.format === "keep" && width === item.width && height === item.height && result.data.byteLength >= item.originalBytes) {
      return { blob: item.file, width: item.width, height: item.height, strategy: "保留较小原图" };
    }
    return { blob: new Blob([new Uint8Array(result.data)], { type: result.type }), width: result.width, height: result.height, strategy: `${type.split("/")[1].toUpperCase()} · 格式转换` };
  }
  if (animatedWebP && !["keep", "image/webp", "image/gif"].includes(settings.format)) {
    throw new Error("动态 WebP 只能输出 GIF 或动态 WebP");
  }
  if (animatedWebP && !nativeBridge) {
    throw new Error("动态 WebP 压缩需要 PicLite 桌面客户端；网页端不会将动画压成静态图");
  }
  const nativeAnimation = item.type === "image/gif" || animatedWebP;
  if (nativeBridge && hasWatermark(settings.watermark) && (animatedWebP || item.type === "image/gif")) {
    const { width, height } = getTargetDimensions(item, settings);
    let layerBytes = new Uint8Array();
    if (settings.watermark.kind !== "blind") {
      const layer = await createWatermarkLayer(width, height, settings.watermark);
      if (!layer) throw new Error("无法生成动图水印图层");
      const layerBlob = await new Promise<Blob | null>((resolve) => layer.toBlob(resolve, "image/png"));
      if (!layerBlob) throw new Error("无法编码动图水印图层");
      layerBytes = new Uint8Array(await layerBlob.arrayBuffer());
    }
    const result = await nativeBridge.compressAnimationWithWatermarkData(
      new Uint8Array(await item.file.arrayBuffer()),
      item.name,
      {
        mode: settings.mode,
        quality: settings.quality,
        scale: settings.scale,
        format: settings.format,
        stripMetadata: settings.stripMetadata,
        preventLarger: false,
        exportMode: "same-folder",
        exportSuffix: "-piclite",
      },
      {
        kind: settings.watermark.kind === "blind" ? "blind" : "visible",
        data: layerBytes,
        opacity: settings.watermark.opacity,
        text: settings.watermark.text.trim(),
        blindStrength: settings.watermark.blindStrength,
      },
    );
    return {
      blob: new Blob([new Uint8Array(result.data)], { type: result.mimeType }),
      width: result.width,
      height: result.height,
      keptOriginal: result.keptOriginal,
      strategy: `${result.extension === "webp" ? "动态 WebP" : "动态 GIF"} · ${Math.round(settings.quality)}% · ${settings.watermark.kind === "blind" ? "盲水印" : settings.watermark.kind === "image" ? "图片水印" : "文字水印"}`,
    };
  }
  if (nativeAnimation && nativeBridge && !hasWatermark(settings.watermark) && (settings.format === "keep" || settings.format === "image/webp" || (animatedWebP && settings.format === "image/gif"))) {
    const result = await nativeBridge.compressAnimationData(
      new Uint8Array(await item.file.arrayBuffer()),
      item.name,
      {
        mode: settings.mode,
        quality: settings.quality,
        scale: settings.scale,
        format: settings.format,
        stripMetadata: settings.stripMetadata,
        preventLarger: settings.preventLarger,
        exportMode: "same-folder",
        exportSuffix: "-piclite",
      },
    );
    return {
      blob: new Blob([new Uint8Array(result.data)], { type: result.mimeType }),
      width: result.width,
      height: result.height,
      keptOriginal: result.keptOriginal,
      strategy: result.extension === "webp" ? `动态 WebP · ${Math.round(settings.quality)}%` : `动态 GIF · ${Math.round(settings.quality)}%`,
    };
  }
  if (item.type === "image/gif" && settings.format === "image/webp") {
    throw new Error("动态 WebP 转换需要 PicLite 桌面客户端；网页端会保留 GIF 动画");
  }
  if (nativeBridge && item.type !== "image/gif" && settings.watermark.enabled && settings.watermark.kind === "image" && settings.watermark.imageDataUrl) {
    const result = await nativeBridge.compressImageWithWatermarkData(
      new Uint8Array(await item.file.arrayBuffer()),
      item.name,
      { mode: "manual", quality: settings.quality, scale: settings.scale, format: settings.format, stripMetadata: settings.stripMetadata, preventLarger: false, exportMode: "same-folder", exportSuffix: "-piclite" },
      {
        data: settings.watermark.imageDataUrl.split(",", 2)[1] || "",
        imageScale: settings.watermark.imageScale,
        opacity: settings.watermark.opacity,
        rotation: settings.watermark.rotation,
        layout: settings.watermark.layout,
        density: settings.watermark.density,
        positionX: settings.watermark.positionX,
        positionY: settings.watermark.positionY,
      },
    );
    return {
      blob: new Blob([new Uint8Array(result.data)], { type: result.mimeType }),
      width: result.width,
      height: result.height,
      strategy: `${result.extension.toUpperCase()} · ${Math.round(settings.quality)}% · ${formatScale(settings.scale)} · 图片水印`,
    };
  }
  if (nativeBridge && item.type !== "image/gif" && !hasWatermark(settings.watermark)) {
    // A requested format change may legitimately be larger than the original.
    const convertingFormat = settings.format !== "keep" && !isRequestedMimeType(item.type, settings.format);
    const result = await nativeBridge.compressImageData(
      new Uint8Array(await item.file.arrayBuffer()),
      item.name,
      {
        mode: settings.mode,
        quality: settings.quality,
        scale: settings.scale,
        format: settings.format,
        stripMetadata: settings.stripMetadata,
        preventLarger: settings.preventLarger && !convertingFormat,
        exportMode: "same-folder",
        exportSuffix: "-piclite",
      },
    );
    return {
      blob: new Blob([new Uint8Array(result.data)], { type: result.mimeType }),
      width: result.width,
      height: result.height,
      keptOriginal: result.keptOriginal,
      strategy: `${result.extension.toUpperCase()} · ${settings.mode === "manual" ? `${Math.round(settings.quality)}%` : settings.mode}`,
    };
  }
  const encodeCandidate = (candidateSettings: CompressionSettings) => item.type === "image/gif" && candidateSettings.format === "keep"
    ? animatedGifCompress(item, candidateSettings)
    : canvasCompress(item, candidateSettings, nativeBridge);

  const candidates = smartCandidates(item, settings);
  if (candidates.length > 1) {
    let best: (Awaited<ReturnType<typeof encodeCandidate>> & { settings: CompressionSettings }) | null = null;
    for (const candidateSettings of candidates) {
      const result = await encodeCandidate(candidateSettings);
      if (!best || result.blob.size < best.blob.size) best = { ...result, settings: candidateSettings };
    }
    if (!best) throw new Error("未生成可用的智能优化结果");
    const smartMode = settings.mode === "small" ? "small" : "balanced";
    if (!isSmartCompressionWorthwhile(item.originalBytes, best.blob.size, smartMode)) {
      const minimum = minimumSmartSavingsBytes(item.originalBytes, smartMode);
      return {
        blob: item.file,
        width: item.width,
        height: item.height,
        keptOriginal: true,
        strategy: best.blob.size >= item.originalBytes
          ? "所有高质量候选都更大"
          : `候选仅节省 ${formatBytes(item.originalBytes - best.blob.size)}，低于 ${formatBytes(minimum)} 的保真门槛`,
      };
    }
    return { blob: best.blob, width: best.width, height: best.height, strategy: strategyLabel(best.settings) };
  }

  const candidate = await encodeCandidate(settings);
  const hasVisualTransform = candidate.width !== item.width
    || candidate.height !== item.height
    || settings.format !== "keep"
    || hasWatermark(settings.watermark);

  // A watermark is an explicit visual output. It is already expensive to
  // composite and, for desktop WebP, cross the native bridge once. Do not run
  // the size-guard quality ladder after that single requested encode.
  if (hasWatermark(settings.watermark)) return candidate;

  if ((settings.preventLarger || hasWatermark(settings.watermark)) && candidate.blob.size >= item.originalBytes) {
    const mayReduceQuality = settings.mode !== "lossless" && settings.quality < 100;
    if (hasVisualTransform && mayReduceQuality) {
      let smallest = { ...candidate, quality: settings.quality };
      const qualitySteps = Array.from(new Set([
        settings.quality - 4,
        settings.quality - 8,
        settings.quality - 14,
        settings.quality - 22,
        settings.quality - 32,
        settings.quality - 44,
        settings.quality - 58,
        settings.quality - 72,
        1,
      ].map((quality) => Math.max(1, Math.round(quality))))).filter((quality) => quality < settings.quality);

      for (const quality of qualitySteps) {
        const guardedCandidate = await encodeCandidate({ ...settings, quality });
        if (guardedCandidate.blob.size < smallest.blob.size) smallest = { ...guardedCandidate, quality };
        if (guardedCandidate.blob.size < item.originalBytes) {
          return { ...guardedCandidate, sizeGuardQuality: quality };
        }
      }
      // A requested resize/format/watermark is a hard output constraint. Return
      // the smallest valid transformed result instead of silently restoring the
      // original dimensions or format and making the controls appear frozen.
      return { blob: smallest.blob, width: smallest.width, height: smallest.height, sizeGuardQuality: smallest.quality };
    }
    if (hasVisualTransform) return candidate;
    return { blob: item.file, width: item.width, height: item.height, keptOriginal: true };
  }
  return candidate;
}

async function compressImage(item: ImageItem, settings: CompressionSettings, nativeBridge?: NativeBridge): Promise<CompressionResult> {
  if (item.sourceIsThumbnail) {
    if (!nativeBridge || !item.sourcePath) throw new Error("无法读取原始图片");
    const [source] = await nativeBridge.readImagesFromPaths([item.sourcePath]);
    if (!source) throw new Error("原始图片已移动或无法读取");
    const file = new File([new Uint8Array(source.data)], source.name || item.name, { type: source.type || item.type });
    // Keep the full source bytes after the first read. Subsequent slider and
    // watermark changes can then re-encode immediately without reopening the
    // same file through the native bridge every time.
    item.thumbnailUrl = item.sourceUrl;
    item.sourceUrl = source.previewData ? URL.createObjectURL(new Blob([new Uint8Array(source.previewData)], { type: source.previewType || "image/webp" })) : URL.createObjectURL(file);
    item.file = file;
    item.sourceIsThumbnail = false;
    return compressImage(item, settings, nativeBridge);
  }

  if ((/^image\/(?:a?png)$/.test(item.type) || /\.a?png$/i.test(item.name)) && await isAnimatedPng(item.file)) {
    if (hasWatermark(settings.watermark)) throw new Error("APNG 暂不支持水印 / APNG watermarking is not supported");
    if (settings.format !== "keep" && settings.format !== "image/png") throw new Error("APNG 目前只支持保留 PNG 动画格式 / APNG output must stay PNG to preserve animation");
    const { width, height } = getTargetDimensions(item, settings);
    const quality = settings.mode === "lossless" ? 100 : settings.quality;
    const targetSizeKb = Math.max(0, Math.round(settings.targetSizeKb || 0));
    const fixedDimensions = settings.resize || settings.scale !== 100;
    const output = await (async () => {
      if (!nativeBridge) return compressApng(item.file, {
        originalWidth: item.width, originalHeight: item.height, width, height, quality,
        stripMetadata: settings.stripMetadata, targetBytes: targetSizeKb * 1000, preventLarger: settings.preventLarger,
      });
      const result = await nativeBridge.compressImageData(new Uint8Array(await item.file.arrayBuffer()), item.name, {
        mode: settings.mode, quality, scale: 100, format: settings.format, targetSizeKb,
        resize: fixedDimensions, resizeMode: "exact", maxWidth: width, maxHeight: height,
        stripMetadata: settings.stripMetadata, preventLarger: settings.preventLarger,
        exportMode: "same-folder", exportSuffix: "-piclite",
      });
      return { blob: new Blob([new Uint8Array(result.data)], { type: result.mimeType }), width: result.width, height: result.height, keptOriginal: result.keptOriginal };
    })();
    const lossless = !targetSizeKb && quality === 100 && width === item.width && height === item.height;
    const target = targetSizeKb ? ` · ${output.blob.size <= targetSizeKb * 1000 ? "≤" : ">"} ${targetSizeKb} KB` : "";
    return { ...output, strategy: `APNG · ${lossless ? "Lossless · " : ""}${output.width} × ${output.height}${target}` };
  }

  if (nativeBridge && isSvg(item.file) && !hasWatermark(settings.watermark)) {
    const result = await nativeBridge.compressImageData(new Uint8Array(await item.file.arrayBuffer()), item.name, {
      mode: settings.mode, quality: settings.quality, scale: settings.scale, format: settings.format,
      stripMetadata: settings.stripMetadata, preventLarger: settings.preventLarger,
      resize: settings.resize, resizeMode: settings.lockRatio ? "fit" : "exact", maxWidth: settings.width, maxHeight: settings.height,
      targetSizeKb: settings.targetSizeKb, exportMode: "same-folder", exportSuffix: "-piclite",
    });
    return { blob: new Blob([new Uint8Array(result.data)], { type: result.mimeType }), width: result.width, height: result.height, keptOriginal: result.keptOriginal, strategy: result.extension === "svg" ? "SVG · 保留矢量 · 保守优化" : `${result.extension.toUpperCase()} · SVG 转换` };
  }
  if (isSvg(item.file) && ["keep", "image/svg+xml"].includes(settings.format)) {
    if (hasWatermark(settings.watermark)) throw new Error("SVG 保留矢量时不支持水印，请先选择 PNG 或 WebP 输出");
    const { width, height } = getTargetDimensions(item, settings);
    const optimized = await optimizeSvg(item.file, width, height, item.width, item.height, settings.stripMetadata);
    const keptOriginal = settings.preventLarger && width === item.width && height === item.height && optimized.size >= item.file.size;
    return { blob: keptOriginal ? new Blob([item.file], { type: "image/svg+xml" }) : optimized, width, height, keptOriginal, strategy: "SVG · 保留矢量 · 保守优化" };
  }
  if (settings.format === "image/svg+xml") throw new Error("SVG 输出仅支持已有 SVG 矢量图；位图请选 PNG、WebP 等格式");

  if (!nativeBridge && isSvg(item.file) && (settings.format === "image/gif" || settings.format === "image/webp")) {
    if (hasWatermark(settings.watermark)) throw new Error("SVG 转换暂不支持水印");
    const animation = await animatedSvgCompress(item, settings, settings.format);
    if (animation) return animation;
  }

  const targetSizeKb = Math.max(0, Math.round(settings.targetSizeKb || 0));
  if (!targetSizeKb) return compressImageBase(item, settings, nativeBridge);

  // Use decimal kilobytes and a small safety margin because many application
  // portals reject a file at exactly their documented limit.
  const targetBytes = Math.max(1000, Math.floor(targetSizeKb * 1000 * .98));
  const hasExplicitTransform = settings.format !== "keep"
    || settings.scale < 100
    || settings.resize
    || hasWatermark(settings.watermark);
  if (item.originalBytes <= targetBytes && !hasExplicitTransform) {
    return {
      blob: item.file,
      width: item.width,
      height: item.height,
      keptOriginal: true,
      strategy: `原图已低于 ${targetSizeKb} KB`,
    };
  }

  let quality = Math.max(1, Math.min(88, Math.round(settings.quality)));
  let scale = Math.max(.1, Math.min(100, settings.scale));
  let best: (CompressionResult & { quality: number; scale: number }) | null = null;

  // A bounded adaptive search avoids running a large fixed candidate ladder
  // for every image in a batch. It first spends quality, then reduces pixels
  // while restoring a sensible quality level. Every pass is measured using
  // the real encoder, so the result is not an estimate.
  for (let pass = 0; pass < 9; pass += 1) {
    const attemptSettings: CompressionSettings = {
      ...settings,
      targetSizeKb: 0,
      mode: "manual",
      quality,
      scale,
      preventLarger: false,
    };
    const result = await compressImageBase(item, attemptSettings, nativeBridge);
    if (!best || result.blob.size < best.blob.size) best = { ...result, quality, scale };
    if (result.blob.size <= targetBytes) {
      return {
        ...result,
        strategy: `≤ ${targetSizeKb} KB · ${quality}% · ${formatScale(scale)} 尺寸`,
      };
    }

    const ratio = targetBytes / Math.max(1, result.blob.size);
    if (pass < 3 && quality > 38) {
      const adaptiveQuality = Math.max(38, Math.floor(quality * Math.max(.58, Math.min(.86, ratio * 1.15))));
      quality = adaptiveQuality < quality ? adaptiveQuality : Math.max(38, quality - 8);
    } else {
      const reduction = Math.max(.42, Math.min(.86, Math.sqrt(ratio) * .96));
      const nextScale = Math.max(.1, Math.round(scale * reduction * 10) / 10);
      scale = nextScale < scale ? nextScale : Math.max(.1, Math.round((scale - .1) * 10) / 10);
      quality = Math.min(70, Math.max(46, quality + 14));
    }
  }

  if (!best) throw new Error("未生成可用的目标体积结果");
  return {
    blob: best.blob,
    width: best.width,
    height: best.height,
    strategy: `最接近 ${targetSizeKb} KB · ${best.quality}% · ${formatScale(best.scale)} 尺寸`,
  };
}

async function createDemoFile() {
  const canvas = document.createElement("canvas");
  canvas.width = 1800;
  canvas.height = 1125;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建演示图片");
  const gradient = context.createLinearGradient(0, 0, 1800, 1125);
  gradient.addColorStop(0, "#16271f");
  gradient.addColorStop(0.48, "#397865");
  gradient.addColorStop(1, "#d7ff72");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 1800, 1125);
  context.globalAlpha = 0.22;
  for (let index = 0; index < 18; index += 1) {
    context.beginPath();
    context.arc(180 + index * 110, 160 + (index % 4) * 230, 96 + (index % 3) * 26, 0, Math.PI * 2);
    context.fillStyle = index % 2 ? "#ffffff" : "#07140f";
    context.fill();
  }
  context.globalAlpha = 1;
  context.fillStyle = "#f5ffe0";
  context.font = "700 138px Arial";
  context.fillText("PicLite", 120, 860);
  context.fillStyle = "#132119";
  context.font = "600 46px Arial";
  context.fillText("清晰，轻一点。", 125, 945);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("无法生成演示图片");
  return new File([blob], "piclite-demo.png", { type: "image/png" });
}

function IconButton({ label, symbol, onClick, disabled }: { label: string; symbol: string; onClick?: () => void; disabled?: boolean }) {
  return <button className="icon-button" type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}><span aria-hidden="true">{symbol}</span></button>;
}

function fileNameFromPath(path: string) {
  return path.split(/[\\/]/).pop() || path;
}


function supportedImagePaths(paths: string[]) {
  return [...new Set(paths.filter((path) => SUPPORTED_IMAGE_PATH.test(fileNameFromPath(path))))];
}

type BrowserPlatform = "generic" | "windows" | "macos" | "linux";

function detectBrowserPlatform(): BrowserPlatform {
  const agent = navigator.userAgent.toLowerCase();
  if (agent.includes("windows")) return "windows";
  if (agent.includes("macintosh") || agent.includes("mac os")) return "macos";
  if (agent.includes("linux")) return "linux";
  return "generic";
}

function browserDownloadLabel(language: "zh" | "en", platform: BrowserPlatform) {
  if (platform === "windows") return language === "en" ? "Download for Windows" : "下载 Windows 版";
  if (platform === "macos") return language === "en" ? "Download for macOS" : "下载 macOS 版";
  if (platform === "linux") return language === "en" ? "Download for Linux" : "下载 Linux 版";
  return language === "en" ? "Download desktop app" : "下载桌面版";
}

function TrayDropDock({ bridge }: { bridge: NativeBridge }) {
  const initialSettings = useMemo(loadStoredSettings, []);
  const initialPreferences = useMemo(loadStoredDesktopPreferences, []);
  const [quality, setQuality] = useState(initialSettings.quality);
  const [scale, setScale] = useState(initialSettings.scale);
  const [format, setFormat] = useState<OutputFormat>(initialSettings.format);
  const [dockTheme, setDockTheme] = useState<ThemeMode>(initialPreferences.dockTheme);
  const [colorTheme, setColorTheme] = useState<ColorTheme>(initialPreferences.colorTheme);
  const [dockLayout, setDockLayout] = useState<DockLayout>(initialPreferences.dockLayout);
  const [floatingResultSeconds, setFloatingResultSeconds] = useState(initialPreferences.floatingResultSeconds);
  const [clipboardWatcherEnabled, setClipboardWatcherEnabled] = useState(initialPreferences.clipboardWatcherEnabled);
  const [dockLanguage, setDockLanguage] = useState<"zh" | "en">(initialPreferences.language);
  const [dockToolsOpen, setDockToolsOpen] = useState(false);
  const [dockParametersOpen, setDockParametersOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [results, setResults] = useState<QuickCompressResult[]>([]);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState(initialPreferences.language === "en" ? "Reprocesses from the original every time" : "每次都从原图重算");
  const lastPathsRef = useRef<string[]>([]);
  const historyRef = useRef<Array<{ quality: number; scale: number; format: OutputFormat; results: QuickCompressResult[] }>>([]);
  const resultSettingsRef = useRef({ quality: initialSettings.quality, scale: initialSettings.scale, format: initialSettings.format });
  const autoHideTimerRef = useRef<number | null>(null);
  const previewUrlsRef = useRef<Record<string, string>>({});
  const clipboardBusyRef = useRef(false);
  const compressionRunRef = useRef(0);
  const dt = useCallback((zh: string, en: string) => dockLanguage === "en" ? en : zh, [dockLanguage]);

  useEffect(() => {
    document.documentElement.classList.add("dropzone-root");
    return () => {
      document.documentElement.classList.remove("dropzone-root");
      Object.values(previewUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      if (autoHideTimerRef.current) window.clearTimeout(autoHideTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    void bridge.loadAppProfile().then((profile) => {
      if (disposed || !profile?.settings) return;
      setQuality(profile.settings.quality);
      setScale(profile.settings.scale);
      setFormat(profile.settings.format);
      if (profile.desktopPreferences) {
        const preferences = { ...DEFAULT_DESKTOP_PREFERENCES, ...profile.desktopPreferences };
        setDockTheme(preferences.dockTheme);
        setColorTheme(preferences.colorTheme);
        setDockLayout(preferences.dockLayout === "full" ? "full" : "compact");
        setFloatingResultSeconds(preferences.floatingResultSeconds);
        setClipboardWatcherEnabled(preferences.clipboardWatcherEnabled);
        setDockLanguage(preferences.language === "en" ? "en" : "zh");
      }
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [bridge]);

  const saveDockResults = useCallback(async (next: QuickCompressResult[]) => {
    const completed = next.filter((result) => result.output && !result.error);
    if (!completed.length) return;
    try {
      const images = await bridge.readImagesFromPaths(completed.map((result) => result.output!));
      const nextPreviews: Record<string, string> = {};
      for (const image of images) {
        const result = completed.find((candidate) => candidate.output === image.path);
        const blob = new Blob([new Uint8Array(image.data)], { type: image.type || mimeFromName(image.name) });
        const previewBlob = image.previewData ? new Blob([new Uint8Array(image.previewData)], { type: image.previewType || "image/webp" }) : undefined;
        if (result) nextPreviews[result.source] = URL.createObjectURL(previewBlob || blob);
        const dimensions = image.width && image.height ? { width: image.width, height: image.height } : await getDimensions(new File([blob], image.name, { type: blob.type }));
        await galleryPut({
          id: `dock:${result?.source || image.path}`,
          name: image.name,
          createdAt: Date.now(),
          originalBytes: result?.originalBytes || blob.size,
          outputBytes: result?.outputBytes || blob.size,
          width: dimensions.width,
          height: dimensions.height,
          mimeType: blob.type,
          blob,
          previewBlob,
          sourcePath: result?.source,
          outputPath: image.path,
        });
      }
      Object.values(previewUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      previewUrlsRef.current = nextPreviews;
      setPreviewUrls(nextPreviews);
    } catch { /* 图库失败不影响快速压缩 */ }
  }, [bridge]);

  const runCompression = useCallback(async (paths: string[], nextQuality = quality, nextScale = scale, nextFormat = format, remember = true) => {
    const imagePaths = supportedImagePaths(paths);
    if (!imagePaths.length) {
      setIsDragging(false);
      setNotice(dt("请选择 SVG、JPG、PNG、WebP、GIF、TIFF 等支持的图片", "Choose supported images such as SVG, JPG, PNG, WebP, GIF or TIFF"));
      return;
    }
    const runId = ++compressionRunRef.current;
    if (remember && results.length) {
      historyRef.current.push({ ...resultSettingsRef.current, results });
      historyRef.current = historyRef.current.slice(-12);
    }
    lastPathsRef.current = imagePaths;
    setIsProcessing(true);
    setNotice(dt("正在从原图重新计算…", "Reprocessing from the original…"));
    Object.values(previewUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    previewUrlsRef.current = {};
    setPreviewUrls({});
    setResults(imagePaths.map((source) => ({ source, keptOriginal: false })));
    try {
      let preferences = DEFAULT_DESKTOP_PREFERENCES;
      try {
        const stored = window.localStorage.getItem("piclite.desktopPreferences.v1");
        if (stored) preferences = { ...preferences, ...JSON.parse(stored) };
      } catch { /* 使用安全默认值 */ }
      const next = await bridge.quickCompressPaths(imagePaths, {
        quality: nextQuality,
        scale: nextScale,
        format: nextFormat,
        stripMetadata: initialSettings.stripMetadata,
        preventLarger: preferences.preventLarger,
        exportMode: preferences.exportMode === "overwrite" ? "same-folder" : preferences.exportMode,
        exportSuffix: preferences.exportSuffix,
        renameTemplate: preferences.renameTemplate,
        fixedFolder: preferences.exportFolder || undefined,
      });
      if (runId !== compressionRunRef.current) return;
      setResults(next);
      resultSettingsRef.current = { quality: nextQuality, scale: nextScale, format: nextFormat };
      setNotice(dt(`已按 ${nextQuality}% 画质 · ${formatScale(nextScale)} 尺寸 · ${nextFormat === "keep" ? "原格式" : nextFormat.split("/")[1].toUpperCase()} 生成`, `Generated at ${nextQuality}% quality · ${formatScale(nextScale)} scale · ${nextFormat === "keep" ? "original format" : nextFormat.split("/")[1].toUpperCase()}`));
      void saveDockResults(next);
    } catch (error) {
      if (runId === compressionRunRef.current) setResults(imagePaths.map((source) => ({ source, keptOriginal: false, error: error instanceof Error ? error.message : dt("压缩失败", "Optimisation failed") })));
    } finally {
      if (runId === compressionRunRef.current) setIsProcessing(false);
    }
  }, [bridge, dt, format, initialSettings.stripMetadata, quality, results, saveDockResults, scale]);

  const clearAutoHide = useCallback(() => {
    if (autoHideTimerRef.current) window.clearTimeout(autoHideTimerRef.current);
    autoHideTimerRef.current = null;
  }, []);

  const scheduleAutoHide = useCallback(() => {
    clearAutoHide();
    if (!floatingResultSeconds || isProcessing || !results.some((result) => result.output || result.error)) return;
    autoHideTimerRef.current = window.setTimeout(() => {
      void bridge.hideCurrentWindow();
    }, floatingResultSeconds * 1000);
  }, [bridge, clearAutoHide, floatingResultSeconds, isProcessing, results]);

  useEffect(() => {
    // Keep the result card sized to its real content.  A tall window made the
    // controls appear detached from the result, especially at 125–150% DPI.
    const width = results.length ? (dockLayout === "full" ? 378 : 308) : 290;
    const height = results.length
      ? (dockLayout === "full" ? 326 : 273) + (dockToolsOpen ? 48 : 0) + (dockParametersOpen ? 95 : 0)
      : 202;
    void bridge.configureDropzoneWindow(width, height);
  }, [bridge, dockLayout, dockParametersOpen, dockToolsOpen, results.length]);

  useEffect(() => {
    scheduleAutoHide();
    return clearAutoHide;
  }, [clearAutoHide, scheduleAutoHide]);

  const chooseDockImages = useCallback(async () => {
    clearAutoHide();
    try {
      const images = await bridge.selectImages();
      if (images.length) await runCompression(images.map((image) => image.path));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : dt("选择图片失败", "Could not choose images"));
    }
  }, [bridge, clearAutoHide, dt, runCompression]);

  useEffect(() => bridge.onFileDrop((event) => {
    if (event.type === "error") {
      setResults([{ source: dt("悬浮压缩坞", "Floating result"), keptOriginal: false, error: event.error || dt("文件拖放监听不可用", "File-drop listener is unavailable") }]);
      return;
    }
    setIsDragging(event.type === "over");
    if (event.type === "drop" && event.paths?.length) void runCompression(event.paths);
  }), [bridge, dt, runCompression]);

  useEffect(() => {
    let disposed = false;
    const consumePendingDrop = async () => {
      const paths = await bridge.takePendingCornerDrop().catch(() => [] as string[]);
      if (!disposed && paths.length) await runCompression(paths);
    };
    // Covers a drop that opened this webview before its listener was ready.
    void consumePendingDrop();
    const stop = bridge.onCornerDrop(() => void consumePendingDrop());
    return () => {
      disposed = true;
      stop();
    };
  }, [bridge, runCompression]);

  useEffect(() => bridge.onWatcherEvent((event) => {
    if (event.type !== "success" || !event.output || !event.file) return;
    const next: QuickCompressResult = {
      source: event.file,
      output: event.output,
      originalBytes: event.originalBytes,
      outputBytes: event.outputBytes,
      keptOriginal: event.originalBytes === event.outputBytes,
    };
    lastPathsRef.current = [event.file];
    setResults([next]);
    setNotice(dt("文件夹监控已完成压缩", "Folder-watch optimisation complete"));
    void saveDockResults([next]);
  }), [bridge, dt, saveDockResults]);

  const compressClipboardImage = useCallback(async (data: Uint8Array, metadata?: ClipboardImageMetadata) => {
    if (clipboardBusyRef.current || isProcessing) return;
    clipboardBusyRef.current = true;
    setIsProcessing(true);
    setNotice(dt("检测到剪贴板图片，正在自动压缩…", "Clipboard image detected; optimising…"));
    try {
      const file = clipboardImageFile(data, metadata);
      const dimensions = await getDimensions(file);
      const item: ImageItem = {
        id: uid(),
        file,
        name: file.name,
        type: file.type,
        width: dimensions.width,
        height: dimensions.height,
        originalBytes: file.size,
        sourceUrl: "",
        status: "ready",
      };
      const current = loadStoredSettings();
      const preferences = loadStoredDesktopPreferences();
      const compression = await compressImage(item, {
        ...current,
        quality,
        scale,
        format,
        preventLarger: preferences.preventLarger,
      }, bridge);
      const extension = outputExtension(compression.blob.type || file.type, file.name);
      const fileName = `clipboard${cleanSuffix(preferences.exportSuffix)}.${extension}`;
      const output = await bridge.copyCompressedData(new Uint8Array(await compression.blob.arrayBuffer()), fileName);
      const next: QuickCompressResult = {
        source: file.name,
        output,
        originalBytes: file.size,
        outputBytes: compression.blob.size,
        keptOriginal: Boolean(compression.keptOriginal),
      };
      lastPathsRef.current = [];
      setResults([next]);
      resultSettingsRef.current = { quality, scale, format };
      setNotice(dt(`剪贴板图片已自动压缩并复制 · ${formatBytes(file.size)} → ${formatBytes(compression.blob.size)}`, `Clipboard image optimised and copied · ${formatBytes(file.size)} → ${formatBytes(compression.blob.size)}`));
      void saveDockResults([next]);
      await bridge.showDropzoneWindow();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : dt("剪贴板自动压缩失败", "Clipboard optimisation failed"));
    } finally {
      clipboardBusyRef.current = false;
      setIsProcessing(false);
    }
  }, [bridge, dt, format, isProcessing, quality, saveDockResults, scale]);

  useEffect(() => bridge.onClipboardImage((data, metadata) => {
    if (clipboardWatcherEnabled) void compressClipboardImage(data, metadata);
  }), [bridge, clipboardWatcherEnabled, compressClipboardImage]);

  useEffect(() => bridge.onClipboardPaths((paths) => {
    if (!clipboardWatcherEnabled || !paths.length || clipboardBusyRef.current || isProcessing) return;
    clipboardBusyRef.current = true;
    setNotice(dt(`检测到剪贴板中的 ${paths.length} 张图片，正在自动压缩…`, `${paths.length} clipboard images detected; optimising…`));
    void runCompression(paths).finally(() => {
      clipboardBusyRef.current = false;
      void bridge.showDropzoneWindow();
    });
  }), [bridge, clipboardWatcherEnabled, dt, isProcessing, runCompression]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyDockTheme = () => {
      document.documentElement.dataset.theme = resolveTheme(dockTheme);
      document.documentElement.dataset.palette = colorTheme;
      document.documentElement.style.colorScheme = resolveTheme(dockTheme);
    };
    applyDockTheme();
    document.documentElement.dataset.density = "comfortable";
    media.addEventListener("change", applyDockTheme);
    return () => media.removeEventListener("change", applyDockTheme);
  }, [colorTheme, dockTheme]);

  useEffect(() => {
    const syncPreferences = (event: StorageEvent) => {
      if (event.key === "piclite.desktopPreferences.v1") {
        const preferences = loadStoredDesktopPreferences();
        setDockTheme(preferences.dockTheme);
        setColorTheme(preferences.colorTheme);
        setDockLayout(preferences.dockLayout);
        setFloatingResultSeconds(preferences.floatingResultSeconds);
        setClipboardWatcherEnabled(preferences.clipboardWatcherEnabled);
        setDockLanguage(preferences.language === "en" ? "en" : "zh");
      }
      if (event.key === "piclite.compressionSettings.v2") {
        const current = loadStoredSettings();
        setQuality(current.quality);
        setScale(current.scale);
        setFormat(current.format);
      }
    };
    window.addEventListener("storage", syncPreferences);
    return () => window.removeEventListener("storage", syncPreferences);
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("piclite.compressionSettings.v2");
      const current = saved ? JSON.parse(saved) as Partial<CompressionSettings> : {};
      window.localStorage.setItem("piclite.compressionSettings.v2", JSON.stringify({ ...DEFAULT_SETTINGS, ...current, quality, scale, format, watermark: { ...DEFAULT_SETTINGS.watermark, ...current.watermark } }));
    } catch { /* 本次悬浮窗仍可继续使用 */ }
  }, [format, quality, scale]);

  const toggleDockTheme = useCallback(() => {
    const next = resolveTheme(dockTheme) === "dark" ? "light" : "dark";
    setDockTheme(next);
    try {
      const preferences = loadStoredDesktopPreferences();
      window.localStorage.setItem("piclite.desktopPreferences.v1", JSON.stringify({ ...preferences, dockTheme: next }));
    } catch { /* 主题至少对当前窗口立即生效 */ }
  }, [dockTheme]);

  const undoCompression = useCallback(() => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    setQuality(previous.quality);
    setScale(previous.scale);
    setFormat(previous.format);
    setResults(previous.results);
    resultSettingsRef.current = { quality: previous.quality, scale: previous.scale, format: previous.format };
    setNotice(dt("已撤回到上一次结果", "Restored the previous result"));
  }, [dt]);

  const copyLatestResult = useCallback(async () => {
    const result = results.find((candidate) => candidate.output && !candidate.error);
    if (!result?.output) return;
    try {
      await bridge.copyImagePath(result.output);
      setNotice(dt("结果图已复制，可直接粘贴", "Result copied and ready to paste"));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : dt("复制失败", "Copy failed"));
    }
  }, [bridge, dt, results]);

  const startDockDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    void bridge.startDragging();
  }, [bridge]);

  const startDockResize = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    void bridge.startResizeDragging("SouthEast");
  }, [bridge]);

  const latestOutput = results.find((result) => result.output && !result.error)?.output;
  const primaryResult = results[0];
  const reprocessDock = useCallback((nextQuality = quality, nextScale = scale, nextFormat = format) => {
    if (lastPathsRef.current.length) void runCompression(lastPathsRef.current, nextQuality, nextScale, nextFormat);
  }, [format, quality, runCompression, scale]);

  return (
    <main className={`drop-dock clop-dock layout-${dockLayout} ${results.length ? "has-results" : "is-idle"} ${isDragging ? "dragging" : ""}`} onPointerEnter={clearAutoHide} onPointerLeave={scheduleAutoHide}>
      <header onPointerDown={startDockDrag}>
        <span className="dock-brand"><i>✦</i><b>{results.length ? dt("压缩结果", "Result") : "PicLite"}</b></span>
        <span className="dock-actions" onPointerDown={(event) => event.stopPropagation()}>
          <button type="button" title={dt("切换明暗主题", "Toggle appearance")} onClick={toggleDockTheme}>{resolveTheme(dockTheme) === "dark" ? "☀" : "☾"}</button>
          <button type="button" title={dt("打开主窗口", "Open main window")} onClick={() => void bridge.showMainWindow()}>↗</button>
          <button type="button" title={dt("隐藏悬浮结果", "Hide floating result")} onClick={() => void bridge.hideCurrentWindow()}>×</button>
        </span>
      </header>
      <section className="dock-body">
        {!results.length ? (
          <button className="dock-empty clop-drop-zone" type="button" onClick={() => void chooseDockImages()} title={dt("点击选图，也可从系统拖入", "Click to choose, or drop files here")}>
            <strong>{isDragging ? dt("松开即可优化", "Drop to optimise") : dt("拖到这里优化", "Drop to optimise")}</strong>
            <span className="drop-target-glyph"><i /><b>◎</b></span>
            <small>{dt("也可以点击选择图片", "or click to choose images")}</small>
          </button>
        ) : (
          <div className={`dock-result-stack ${dockToolsOpen ? "tools-open" : ""}`}>
            <article className={`dock-result-card ${primaryResult?.error ? "error" : primaryResult?.output ? "done" : "working"}`}>
              {primaryResult && previewUrls[primaryResult.source] ? <img src={previewUrls[primaryResult.source]} alt="" /> : <div className="dock-result-placeholder">{primaryResult?.error ? "!" : "···"}</div>}
              <div className="dock-result-top-actions">
                <button type="button" title={dt("清除此结果", "Dismiss result")} onClick={() => { setResults([]); setDockToolsOpen(false); setDockParametersOpen(false); }}>×</button>
                <button type="button" title={dt("更多操作", "More actions")} onClick={() => setDockToolsOpen((open) => !open)}>•••</button>
              </div>
              {isProcessing && <div className="dock-progress"><span>{dt("正在优化", "Optimising")}</span><i /></div>}
              <div className="dock-result-caption">
                <strong title={primaryResult?.source}>{fileNameFromPath(primaryResult?.source || dt("图片", "Image"))}</strong>
                <span>{primaryResult?.error || (primaryResult?.outputBytes ? <><b>{formatBytes(primaryResult.originalBytes)}</b><i>→</i><em>{formatBytes(primaryResult.outputBytes)}</em></> : dt("正在读取图片…", "Reading image…"))}</span>
                {primaryResult?.originalBytes && primaryResult?.outputBytes ? <small>{sizeChangeLabel(primaryResult.originalBytes, primaryResult.outputBytes)}</small> : null}
              </div>
              <nav className="dock-format-tabs" aria-label={dt("输出格式", "Output format")}>
                {([['keep', 'AUTO'], ['image/jpeg', 'JPEG'], ['image/webp', 'WEBP'], ['image/png', 'PNG']] as const).map(([value, label]) => <button type="button" key={value} className={format === value ? "active" : ""} disabled={isProcessing} onClick={() => { setFormat(value); reprocessDock(quality, scale, value); }}>{label}</button>)}
              </nav>
            </article>
            {results.length > 1 && <div className="dock-result-count">+{results.length - 1} {dt("张图片", "more images")}</div>}
            {dockToolsOpen && <div className="dock-action-panel">
              <button type="button" title={dt("减少尺寸", "Downscale")} onClick={() => { const next = Math.max(.1, scale / 2); setScale(next); reprocessDock(quality, next, format); }}>−</button>
              <button type="button" title={dt("撤销上次重压", "Undo last recompression")} disabled={!historyRef.current.length} onClick={undoCompression}>↶</button>
              <button type="button" className={dockParametersOpen ? "active" : ""} title={dt("调整参数", "Adjust parameters")} onClick={() => setDockParametersOpen((open) => !open)}>☷</button>
              <button type="button" title={dt("复制结果图", "Copy result")} disabled={!latestOutput} onClick={() => void copyLatestResult()}>⧉</button>
              <button type="button" title={dt("在文件夹中显示", "Reveal in folder")} disabled={!latestOutput} onClick={() => latestOutput && void bridge.revealPath(latestOutput)}>⌑</button>
              <button type="button" title={dt("打开图库", "Open library")} onClick={() => void bridge.showGalleryWindow()}>▦</button>
            </div>}
            {dockParametersOpen && <div className="dock-parameter-panel">
              <label><span>{dt("画质", "Quality")}</span><input type="range" min="1" max="100" value={quality} onInput={(event) => setQuality(Number(event.currentTarget.value))} onPointerUp={(event) => reprocessDock(Number(event.currentTarget.value), scale, format)} /><b>{quality}%</b></label>
              <label><span>{dt("尺寸", "Scale")}</span><input type="range" min="0.1" max="100" step="0.1" value={scale} onInput={(event) => setScale(Number(event.currentTarget.value))} onPointerUp={(event) => reprocessDock(quality, Number(event.currentTarget.value), format)} /><b>{formatScale(scale)}</b></label>
              <button type="button" disabled={isProcessing || !lastPathsRef.current.length} onClick={() => void runCompression(lastPathsRef.current, quality, scale, format)}>{dt("按当前参数重新优化", "Re-optimise with these settings")}</button>
            </div>}
          </div>
        )}
      </section>
      <footer onPointerDown={(event) => event.stopPropagation()}>
        <span className="dock-status" title={notice}>{isProcessing ? dt("正在优化…", "Optimising…") : notice}</span>
        <button className="dock-add-more" type="button" title={dt("添加图片", "Add images")} onClick={() => void chooseDockImages()}>＋</button>
      </footer>
      <button className="dock-resize-handle" type="button" aria-label={dt("调整悬浮窗大小", "Resize floating result")} title={dt("拖动调整大小", "Drag to resize")} onPointerDown={startDockResize}><i /><i /><i /></button>
    </main>
  );
}

function CornerDropTarget({ bridge }: { bridge: NativeBridge }) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    document.documentElement.classList.add("dropzone-root");
    return () => document.documentElement.classList.remove("dropzone-root");
  }, []);

  useEffect(() => bridge.onFileDrop((event) => {
    if (event.type === "over") setDragging(true);
    if (event.type === "leave") setDragging(false);
    if (event.type === "drop") {
      setDragging(false);
      if (event.paths?.length) void bridge.submitCornerDrop(event.paths);
    }
  }), [bridge]);

  return <button
    className={`corner-drop-target ${dragging ? "dragging" : ""}`}
    type="button"
    aria-label="Drop images here to optimise / 将图片拖到这里压缩"
    title="Drop images to optimise / 拖入图片即可压缩"
    onClick={() => void bridge.showDropzoneWindow()}
  ><span><b>{dragging ? "◎" : "＋"}</b>{dragging && <em>Drop to optimise</em>}</span></button>;
}

export function PicLiteApp() {
  useLiquidGlassTheme();
  const bridge = typeof window !== "undefined" ? window.picLite : undefined;
  if (bridge?.windowLabel === "dropzone") return <TrayDropDock bridge={bridge} />;
  if (bridge?.windowLabel === "corner-drop-target") return <CornerDropTarget bridge={bridge} />;
  return <PicLiteWorkbench nativeBridge={bridge} initialView={bridge?.windowLabel === "preferences" ? "preferences" : "workspace"} standalonePreferences={bridge?.windowLabel === "preferences"} />;
}

function PicLiteWorkbench({ nativeBridge, initialView = "workspace", standalonePreferences = false }: { nativeBridge?: NativeBridge; initialView?: ViewName; standalonePreferences?: boolean }) {
  useInterfaceTypography(nativeBridge);
  const [view, setView] = useState<ViewName>(initialView);
  const [browserToolItems, setBrowserToolItems] = useState<ImageItem[]>([]);
  const [browserToolBusy, setBrowserToolBusy] = useState(false);
  const browserToolItemsRef = useRef<ImageItem[]>([]);
  useEffect(() => { browserToolItemsRef.current = browserToolItems; }, [browserToolItems]);
  useEffect(() => () => { browserToolItemsRef.current.forEach(item => { URL.revokeObjectURL(item.sourceUrl); if (item.outputUrl) URL.revokeObjectURL(item.outputUrl); }); }, []);
  const [interfaceStyle, setInterfaceStyle] = useInterfaceStyle();
  const [items, setItems] = useState<ImageItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settings, setSettings] = useState<CompressionSettings>(loadStoredSettings);
  const settingsRef = useRef(settings);
  const [videoSettings, setVideoSettings] = useState<VideoPreset>(() => normalizeVideoPreset(loadStoredDesktopPreferences().videoPreset));
  const videoSettingsRef = useRef(videoSettings);
  const videoSerialQueueRef = useRef<Promise<void>>(Promise.resolve());
  const cancelledVideoJobsRef = useRef(new Set<string>());
  const [videoPlaybackFallback, setVideoPlaybackFallback] = useState(false);
  const [videoTargetSizeDraft, setVideoTargetSizeDraft] = useState<string | null>(null);
  const batchMemoryQueue = useMemo(() => summarizeBatchMemory(items.filter((item) => item.mediaKind !== "video")), [items]);
  const [presets, setPresets] = useState<SavedPreset[]>(loadStoredPresets);
  const [activePresetId, setActivePresetId] = useState(() => typeof window === "undefined" ? "current" : window.localStorage.getItem("piclite.activePreset.v1") || "current");
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [pendingTrayAction, setPendingTrayAction] = useState<string | null>(null);
  const [compare, setCompare] = useState(52);
  const [previewMode, setPreviewMode] = useState<PreviewMode>("compare");
  const [previewZoom, setPreviewZoom] = useState(100);
  const [previewFit, setPreviewFit] = useState(true);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [processingAll, setProcessingAll] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [desktopPreferences, setDesktopPreferences] = useState<DesktopPreferences>(loadStoredDesktopPreferences);
  const autoUpdateCheckStartedRef = useRef(false);
  const [recordingShortcut, setRecordingShortcut] = useState<ShortcutPreferenceKey | null>(null);
  const [preferenceSection, setPreferenceSection] = useState<PreferenceSection>("general");
  const [workspacePlugins, setWorkspacePlugins] = useState<WorkspacePlugin[]>(loadWorkspacePlugins);
  const [pluginName, setPluginName] = useState("");
  const [pluginUrl, setPluginUrl] = useState("https://banner.xmit.dev/");
  const [exportMode, setExportMode] = useState<ExportMode>(() => typeof window !== "undefined" && window.picLite ? loadStoredDesktopPreferences().exportMode : "download");
  const [exportSuffix, setExportSuffix] = useState(() => loadStoredDesktopPreferences().exportSuffix);
  const [exportFolderName, setExportFolderName] = useState(() => loadStoredDesktopPreferences().exportFolder);
  const [localFonts, setLocalFonts] = useState<string[]>(["Microsoft YaHei", "PingFang SC", "Arial", "SimSun"]);
  const [toast, setToast] = useState<string | null>(null);
  const [operationHint, setOperationHint] = useState<string | null>(null);
  const [watcherSettings, setWatcherSettings] = useState<WatcherSettings>(() => {
    if (typeof window === "undefined") return DEFAULT_WATCHER_SETTINGS;
    try {
      const firstProfile = loadDesktopSettings().watchProfiles[0];
      if (firstProfile) return { ...DEFAULT_WATCHER_SETTINGS, ...firstProfile };
      const saved = window.localStorage.getItem("piclite.watcherSettings.v1");
      return saved ? { ...DEFAULT_WATCHER_SETTINGS, ...JSON.parse(saved) } : DEFAULT_WATCHER_SETTINGS;
    } catch {
      return DEFAULT_WATCHER_SETTINGS;
    }
  });
  const [watchProfiles, setWatchProfiles] = useState<WatchProfile[]>(() => typeof window === "undefined" ? [] : loadDesktopSettings().watchProfiles as WatchProfile[]);
  const [selectedWatchProfileId, setSelectedWatchProfileId] = useState<string | null>(() => typeof window === "undefined" ? null : (loadDesktopSettings().watchProfiles[0]?.id || null));
  const [watchProfileName, setWatchProfileName] = useState(() => typeof window === "undefined" ? "" : (loadDesktopSettings().watchProfiles[0]?.name || ""));
  const [watcherActive, setWatcherActive] = useState(false);
  const [watcherEvents, setWatcherEvents] = useState<WatcherEvent[]>([]);
  const [libraryFolders, setLibraryFolders] = useState(loadLibraryFolders);
  const [activeFolder, setActiveFolder] = useState("all");
  const [newFolderName, setNewFolderName] = useState("");
  const [galleryItems, setGalleryItems] = useState<GalleryViewItem[]>([]);
  const [galleryRevision, setGalleryRevision] = useState(0);
  const [gallerySelectedId, setGallerySelectedId] = useState<string | null>(null);
  const [galleryPreviewId, setGalleryPreviewId] = useState<string | null>(null);
  const [galleryCheckedIds, setGalleryCheckedIds] = useState<string[]>([]);
  const [galleryAltTemplate, setGalleryAltTemplate] = useState("{name}");
  const [galleryMetadataDraft, setGalleryMetadataDraft] = useState<GalleryMetadataDraft>({ title: "", description: "", creator: "", copyright: "", keywords: "", altText: "" });
  const [galleryMetadataBusy, setGalleryMetadataBusy] = useState(false);
  const [galleryBatchUploadBusy, setGalleryBatchUploadBusy] = useState(false);
  const [galleryDeleteScope, setGalleryDeleteScope] = useState<"selected" | "day" | "week" | "month" | "all">("selected");
  const [uploadSettings, setUploadSettings] = useState<UploadSettings>(loadUploadSettings);
  const [uploadSecret, setUploadSecret] = useState("");
  const [uploadProfileSaved, setUploadProfileSaved] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [downloadGuideVisible, setDownloadGuideVisible] = useState(true);
  const [browserPlatform, setBrowserPlatform] = useState<BrowserPlatform>("generic");
  const [nativeProfileReady, setNativeProfileReady] = useState(() => !nativeBridge);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const fontInputRef = useRef<HTMLInputElement>(null);
  const watermarkImageInputRef = useRef<HTMLInputElement>(null);
  const pluginInputRef = useRef<HTMLInputElement>(null);
  const exportDirectoryRef = useRef<DirectoryHandleLike | null>(null);
  const compareRef = useRef<HTMLDivElement>(null);
  const previewDragRef = useRef<{ pointerId: number; x: number; y: number; panX: number; panY: number } | null>(null);
  const itemsRef = useRef<ImageItem[]>([]);
  const appendUniqueItems = useCallback((incoming: ImageItem[]) => {
    const known = new Set(itemsRef.current.map((item) => item.sourceFingerprint).filter((value): value is string => Boolean(value)));
    const accepted: ImageItem[] = [];
    for (const item of incoming) {
      if (item.sourceFingerprint && known.has(item.sourceFingerprint)) {
        revokeIfBlob(item.sourceUrl);
        revokeIfBlob(item.thumbnailUrl);
        continue;
      }
      if (item.sourceFingerprint) known.add(item.sourceFingerprint);
      accepted.push(item);
    }
    if (!accepted.length) return accepted;
    itemsRef.current = [...itemsRef.current, ...accepted];
    setItems((current) => [...current, ...accepted]);
    setSelectedId((current) => current ?? accepted[0].id);
    return accepted;
  }, []);
  const settingsReadyRef = useRef(false);
  const desktopPreferencesReadyRef = useRef(false);
  const livePreviewGenerationRef = useRef(0);
  const livePreviewRunningRef = useRef<Promise<void> | null>(null);
  const batchRunningRef = useRef(false);
  const livePreviewPendingRef = useRef<{ id: string; generation: number; settings: CompressionSettings } | null>(null);
  const galleryUrlsRef = useRef<string[]>([]);
  const savedUploadProfileRef = useRef<string | null>(null);
  const loadedSystemFontsRef = useRef<Set<string>>(new Set());
  const systemFontFilesRef = useRef<Map<string, SystemFontInfo>>(new Map());
  const hydratedWatermarkFontRef = useRef<string | null>(null);
  const importedFontsHydratedRef = useRef(false);
  // Filesystem automation requires native IPC; browser image tools have their own pages.
  const availableWorkspacePlugins = workspacePlugins.filter(plugin => nativeBridge || plugin.kind !== "builtin" || !["watcher", "rename"].includes(plugin.id));
  useEffect(() => {
    try { window.localStorage.setItem(WORKSPACE_PLUGINS_KEY, JSON.stringify(workspacePlugins)); window.dispatchEvent(new Event("piclite:plugins-changed")); }
    catch (error) { console.warn("Could not persist PicLite plugins", error); }
  }, [workspacePlugins]);
  useEffect(() => {
    const syncPlugins = (event: StorageEvent) => {
      if (event.key === WORKSPACE_PLUGINS_KEY) setWorkspacePlugins(loadWorkspacePlugins());
    };
    window.addEventListener("storage", syncPlugins);
    return () => window.removeEventListener("storage", syncPlugins);
  }, []);
  useEffect(() => {
    const builtin = workspacePlugins.find((plugin) => plugin.id === view);
    if (builtin && !builtin.enabled) setView("workspace");
    if (view.startsWith("plugin:") && !workspacePlugins.some((plugin) => `plugin:${plugin.id}` === view && plugin.enabled)) setView("workspace");
  }, [view, workspacePlugins]);
  const movePluginInSettings = (id: string, direction: number) => {
    const all=mergeToolOrder(readToolOrder(), ["workspace","banner",...workspacePlugins.map(p=>p.id)]);
    const pluginIds=all.filter(item=>availableWorkspacePlugins.some(p=>p.id===item));
    const target=pluginIds[pluginIds.indexOf(id)+direction];
    if(!target)return;
    const order=reorderTool(all,id,target);
    window.localStorage.setItem(TOOL_ORDER_KEY,JSON.stringify(order));
    window.dispatchEvent(new Event("piclite:tool-order"));
    setWorkspacePlugins(items=>[...items].sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id)));
  };
  useEffect(() => {
    if(view!=="preferences"||preferenceSection!=="plugins")return;
    const ids=mergeToolOrder(readToolOrder(),workspacePlugins.map(p=>p.id));
    if(ids.join("|")!==workspacePlugins.map(p=>p.id).join("|"))setWorkspacePlugins(items=>[...items].sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id)));
  },[view,preferenceSection,workspacePlugins]);
  const desktopPlatform = nativeBridge
    ? ({ win32: "Windows", darwin: "macOS", linux: "Linux" }[nativeBridge.platform] || "Desktop")
    : "Desktop";
  const t = useCallback((zh: string, en: string) => desktopPreferences.language === "en" ? en : zh, [desktopPreferences.language]);
  const pluginLabel = (plugin: WorkspacePlugin) => !nativeBridge && plugin.kind === "builtin" && plugin.id === "resize"
    ? t("尺寸调整", "Resize images")
    : desktopPreferences.language === "zh" ? plugin.nameZh : plugin.nameEn;
  const toggleHeaderLanguage = useCallback(() => {
    setDesktopPreferences((current) => ({ ...current, language: current.language === "zh" ? "en" : "zh" }));
  }, []);

  useEffect(() => {
    document.documentElement.lang = desktopPreferences.language === "en" ? "en" : "zh-CN";
  }, [desktopPreferences.language]);

  useEffect(() => {
    if (!nativeBridge) return;
    document.documentElement.classList.add("desktop-root");
    return () => document.documentElement.classList.remove("desktop-root");
  }, [nativeBridge]);

  useEffect(() => {
    if (!nativeBridge && window.localStorage.getItem("piclite.desktopDownloadGuide.dismissed") === "1") {
      setDownloadGuideVisible(false);
    }
  }, [nativeBridge]);

  useEffect(() => {
    if (!nativeBridge) setBrowserPlatform(detectBrowserPlatform());
  }, [nativeBridge]);

  useEffect(() => {
    if (!nativeBridge) return;
    let disposed = false;
    setNativeProfileReady(false);
    void nativeBridge.loadAppProfile()
      .then((profile) => {
        if (disposed || !profile) return;
        const nextSettings = profile.settings && typeof profile.settings === "object"
          ? { ...DEFAULT_SETTINGS, ...profile.settings, watermark: { ...DEFAULT_SETTINGS.watermark, ...profile.settings.watermark } }
          : null;
        if (nextSettings) setSettings(nextSettings);
        if (Array.isArray(profile.customPresets)) setPresets([...BUILT_IN_PRESETS, ...profile.customPresets.filter((preset) => preset?.custom && preset.settings)]);
        if (typeof profile.activePresetId === "string") setActivePresetId(profile.activePresetId);
        if (Array.isArray(profile.localFonts)) setLocalFonts((current) => Array.from(new Set([...current, ...profile.localFonts.filter((font) => typeof font === "string" && font.trim())])));
        if (profile.desktopPreferences && typeof profile.desktopPreferences === "object") {
          const hasStoredDesktop = Boolean(window.localStorage.getItem("piclite.desktop.clop-settings.v1"));
          let desktopVideoPrefs: Partial<DesktopPreferences> = {};
          if (hasStoredDesktop) {
            try {
              const desktop = loadDesktopSettings();
              desktopVideoPrefs = {
                clipboardVideoEnabled: desktop.clipboardVideoEnabled,
                clipboardVideoMaxMb: desktop.clipboardVideoMaxMb,
                customFfmpegPath: desktop.customFfmpegPath,
                videoPreset: normalizeVideoPreset(desktop.videoPreset),
              };
            } catch { /* ignore malformed desktop settings */ }
          }
          const mergedPrefs: DesktopPreferences = {
            ...DEFAULT_DESKTOP_PREFERENCES,
            ...profile.desktopPreferences,
            ...loadInterfaceTypography(),
            videoPreset: normalizeVideoPreset(profile.desktopPreferences.videoPreset),
            ...desktopVideoPrefs,
            dockLayout: profile.desktopPreferences.dockLayout === "full" ? "full" : "compact",
            language: profile.desktopPreferences.language === "en" ? "en" : "zh",
          };
          setDesktopPreferences(mergedPrefs);
          setVideoSettings(mergedPrefs.videoPreset);
        }
      })
      .catch(() => undefined)
      .finally(() => { if (!disposed) setNativeProfileReady(true); });
    return () => { disposed = true; };
  }, [nativeBridge]);

  useEffect(() => {
    const syncDesktopPreferences = (event: StorageEvent) => {
      if (event.key === "piclite.desktopPreferences.v1" || event.key === "piclite.desktop.clop-settings.v1") {
        const next = loadStoredDesktopPreferences();
        setDesktopPreferences(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
        setVideoSettings(current => JSON.stringify(current) === JSON.stringify(next.videoPreset) ? current : next.videoPreset);
      }
    };
    window.addEventListener("storage", syncDesktopPreferences);
    return () => window.removeEventListener("storage", syncDesktopPreferences);
  }, [nativeBridge]);

  useEffect(() => {
    const sync = () => setDesktopPreferences(current => ({ ...current, ...loadInterfaceTypography() }));
    window.addEventListener(TYPOGRAPHY_EVENT, sync);
    return () => window.removeEventListener(TYPOGRAPHY_EVENT, sync);
  }, []);

  const selected = useMemo(() => items.find((item) => item.id === selectedId) || items[0] || null, [items, selectedId]);
  const selectedIsVideo = selected?.mediaKind === "video";
  const vectorOutput = !!selected && !selectedIsVideo && preservesSvg(selected.file, settings.format);
  const apngOutput = !selectedIsVideo && selected?.strategy?.startsWith("APNG ·") === true;
  const selectedTarget = useMemo(() => selected && !selectedIsVideo ? getTargetDimensions(selected, settings) : null, [selected, selectedIsVideo, settings]);
  const setExactDimension = useCallback((axis: "width" | "height", value: number) => {
    if (!selected || !Number.isFinite(value) || value < 1) return;
    const original = axis === "width" ? selected.width : selected.height;
    const scale = Math.max(0.1, Math.min(100, value / original * 100));
    setSettings((current) => ({ ...current, scale, resize: false }));
  }, [selected]);
  const visibleGalleryItems = useMemo(() => galleryItems.filter(item => activeFolder === "all" || (item.folderId || "") === activeFolder), [galleryItems, activeFolder]);
  useEffect(() => { window.localStorage.setItem(LIBRARY_FOLDERS_KEY, JSON.stringify(libraryFolders)); }, [libraryFolders]);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === LIBRARY_FOLDERS_KEY) setLibraryFolders(loadLibraryFolders()); };
    window.addEventListener("storage", sync); return () => window.removeEventListener("storage", sync);
  }, []);
  async function moveGalleryToFolder(ids: string[], folderId: string) {
    try { await Promise.all(galleryItems.filter(item => ids.includes(item.id)).map(async item => {
      const record = { ...item };
      Reflect.deleteProperty(record, "previewUrl");
      await galleryPut({ ...record, folderId });
    })); await refreshGallery(); } catch (error) { showToast(error instanceof Error ? error.message : String(error)); }
  }
  const galleryPreview = useMemo(() => galleryItems.find((item) => item.id === galleryPreviewId) || null, [galleryItems, galleryPreviewId]);
  const selectedMetrics = useMemo(() => {
    const original = selected?.originalBytes || 0;
    const hasOutput = selected?.outputBytes != null;
    const output = hasOutput ? selected.outputBytes! : original;
    return { original, output, hasOutput, saved: savedPercent(original, output) };
  }, [selected]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  const checkForUpdates = useCallback(async (manual = false) => {
    if (!nativeBridge) return;
    setCheckingUpdate(true);
    try {
      const next = await nativeBridge.checkForUpdates();
      window.localStorage.setItem(LAST_UPDATE_CHECK_KEY, String(Date.now()));
      setUpdateInfo(next);
      if (next.available) showToast(t(`发现 PicLite ${next.latestVersion}，可以更新了`, `PicLite ${next.latestVersion} is available`));
      else if (manual) showToast(t(`当前 ${APP_VERSION} 已是最新版`, `PicLite ${APP_VERSION} is up to date`));
    } catch (error) {
      if (manual) showToast(error instanceof Error ? error.message : t("暂时无法检查更新", "Could not check for updates"));
    } finally {
      setCheckingUpdate(false);
    }
  }, [nativeBridge, showToast, t]);

  const openReleasePage = useCallback((url = updateInfo?.releaseUrl || GITHUB_RELEASES_URL) => {
    if (nativeBridge) void nativeBridge.openExternal(url).catch(() => showToast(t("无法打开下载页面", "Could not open the download page")));
    else window.open(url, "_blank", "noopener,noreferrer");
  }, [nativeBridge, showToast, t, updateInfo?.releaseUrl]);

  const openAnnouncementLink = useCallback((url: string) => {
    if (nativeBridge) void nativeBridge.openExternal(url).catch(() => showToast(t("无法打开公告链接", "Could not open the announcement link")));
  }, [nativeBridge, showToast, t]);

  const dismissDownloadGuide = useCallback(() => {
    setDownloadGuideVisible(false);
    window.localStorage.setItem("piclite.desktopDownloadGuide.dismissed", "1");
  }, []);

  useEffect(() => {
    if (!nativeBridge || autoUpdateCheckStartedRef.current) return;
    const frequency = desktopPreferences.updateCheckFrequency;
    if (frequency === "never") return;
    const lastChecked = Number(window.localStorage.getItem(LAST_UPDATE_CHECK_KEY) || 0);
    const elapsed = Date.now() - lastChecked;
    const due = frequency === "startup"
      || (frequency === "daily" && elapsed >= 24 * 60 * 60 * 1000)
      || (frequency === "weekly" && elapsed >= 7 * 24 * 60 * 60 * 1000);
    if (!due) return;
    autoUpdateCheckStartedRef.current = true;
    const timer = window.setTimeout(() => void checkForUpdates(false), 1400);
    return () => window.clearTimeout(timer);
  }, [checkForUpdates, desktopPreferences.updateCheckFrequency, nativeBridge]);

  const refreshGallery = useCallback(async () => {
    try {
      const records = await galleryList();
      galleryUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      const next = records.map((record) => ({ ...record, previewUrl: URL.createObjectURL(record.previewBlob || record.blob) }));
      galleryUrlsRef.current = next.map((record) => record.previewUrl);
      setGalleryItems(next);
    } catch {
      showToast(t("图库读取失败", "Could not open the library"));
    }
  }, [showToast, t]);

  useEffect(() => {
    if (view === "gallery") void refreshGallery();
  }, [galleryRevision, refreshGallery, view]);

  useEffect(() => {
    if (!galleryItems.length) {
      setGallerySelectedId(null);
      setGalleryPreviewId(null);
      setGalleryCheckedIds([]);
      return;
    }
    setGalleryCheckedIds((current) => current.filter((id) => galleryItems.some((item) => item.id === id)));
    if (!gallerySelectedId || !galleryItems.some((item) => item.id === gallerySelectedId)) setGallerySelectedId(galleryItems[0].id);
    if (galleryPreviewId && !galleryItems.some((item) => item.id === galleryPreviewId)) setGalleryPreviewId(null);
  }, [galleryItems, galleryPreviewId, gallerySelectedId]);

  useEffect(() => {
    const onGalleryShortcut = (event: globalThis.KeyboardEvent) => {
      if (view !== "gallery") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      const index = galleryItems.findIndex((item) => item.id === (galleryPreviewId || gallerySelectedId));
      if (event.key === " ") {
        if (!galleryPreviewId && gallerySelectedId) {
          event.preventDefault();
          setGalleryPreviewId(gallerySelectedId);
        }
        return;
      }
      if (event.key === "Escape" && galleryPreviewId) {
        event.preventDefault();
        setGalleryPreviewId(null);
        return;
      }
      if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && galleryItems.length) {
        event.preventDefault();
        const offset = event.key === "ArrowLeft" ? -1 : 1;
        const next = galleryItems[(Math.max(0, index) + offset + galleryItems.length) % galleryItems.length];
        setGallerySelectedId(next.id);
        if (galleryPreviewId) setGalleryPreviewId(next.id);
      }
    };
    window.addEventListener("keydown", onGalleryShortcut);
    return () => window.removeEventListener("keydown", onGalleryShortcut);
  }, [galleryItems, galleryPreviewId, gallerySelectedId, view]);

  useEffect(() => () => galleryUrlsRef.current.forEach((url) => URL.revokeObjectURL(url)), []);

  useEffect(() => {
    try {
      window.localStorage.setItem("piclite.uploadSettings.v1", JSON.stringify(uploadSettings));
    } catch { /* 非敏感上传配置仅用于本机偏好 */ }
  }, [uploadSettings]);

  useEffect(() => {
    if (!nativeBridge) return;
    void nativeBridge.loadUploadProfile()
      .then((profile) => {
        if (!profile) return;
        const { secret, ...storedSettings } = profile;
        savedUploadProfileRef.current = JSON.stringify({ ...DEFAULT_UPLOAD_SETTINGS, ...storedSettings, secret });
        setUploadSettings({ ...DEFAULT_UPLOAD_SETTINGS, ...storedSettings });
        setUploadSecret(secret);
        setUploadProfileSaved(true);
      })
      .catch(() => showToast(t("本机上传配置读取失败", "Could not load local hosting settings")));
  }, [nativeBridge, showToast, t]);

  useEffect(() => {
    if (!savedUploadProfileRef.current) return;
    setUploadProfileSaved(savedUploadProfileRef.current === JSON.stringify({ ...uploadSettings, secret: uploadSecret }));
  }, [uploadSecret, uploadSettings]);

  const saveItemToGallery = useCallback(async (item: ImageItem, blob: Blob, outputPath?: string, remoteUrl?: string) => {
    const previewBlob = /^image\/hei[cf]$/i.test(blob.type)
      ? await fetch(item.sourceUrl).then((response) => response.blob())
      : needsExtendedDecoder(new File([], outputName(item), { type: blob.type }))
        ? (await browserImagePreview(new File([blob], outputName(item), { type: blob.type }))).blob
        : undefined;
    await galleryPut({
      id: item.id,
      name: outputName(item, cleanSuffix(exportSuffix), desktopPreferences.renameTemplate),
      createdAt: Date.now(),
      originalBytes: item.originalBytes,
      outputBytes: blob.size,
      width: item.outputWidth || item.width,
      height: item.outputHeight || item.height,
      mimeType: blob.type || item.type,
      blob,
      previewBlob,
      sourcePath: item.sourcePath,
      outputPath,
      remoteUrl,
    });
    setGalleryRevision((current) => current + 1);
  }, [desktopPreferences.renameTemplate, exportSuffix]);

  const addSources = useCallback(async (sources: ImageSourceInput[], onProgress?: (current: number, total: number) => void) => {
    const imageSources = sources.filter(({ file }) => file.type.startsWith("image/") || SUPPORTED_IMAGE_PATH.test(file.name));
    if (!imageSources.length) {
      showToast(t("没有找到可处理的图片", "No supported images were found"));
      return;
    }
    onProgress?.(0, imageSources.length);
    const nextItems: Array<ImageItem | null> = new Array(imageSources.length).fill(null);
    let cursor = 0;
    let completed = 0;
    const workers = Array.from({ length: Math.min(3, imageSources.length) }, async () => {
      while (cursor < imageSources.length) {
        const index = cursor++;
        const { file: sourceFile, fileHandle, sourcePath } = imageSources[index];
        const file = /\.jfif$/i.test(sourceFile.name) ? new File([sourceFile], sourceFile.name, { type: "image/jpeg", lastModified: sourceFile.lastModified }) : sourceFile;
        try {
          const decoded = nativeBridge && /\.hei[cf]$/i.test(file.name)
            ? await nativeBridge.compressImageData(new Uint8Array(await file.arrayBuffer()), file.name, { mode: "manual", quality: 100, scale: 100, format: "image/png", stripMetadata: false, preventLarger: false, exportMode: "same-folder", exportSuffix: "-piclite" })
            : undefined;
          const preview = decoded ? { blob: new Blob([new Uint8Array(decoded.data)], { type: decoded.mimeType }), width: decoded.width, height: decoded.height } : await browserImagePreview(file);
          const dimensions = preview;
          const previewFile = preview.blob;
          const sourceFingerprint = sourcePath ? pathFingerprint(sourcePath) : await imageFingerprint(file);
          const animated = await isBatchAnimation(file).catch(() => true);
          nextItems[index] = { id: uid(), file, name: file.name || `clipboard-${Date.now()}.png`, type: file.type || mimeFromName(file.name), width: dimensions.width, height: dimensions.height, originalBytes: file.size, sourceUrl: URL.createObjectURL(previewFile), status: "ready", fileHandle, sourcePath, sourceFingerprint, animated };
        } catch {
          nextItems[index] = null;
        } finally {
          completed += 1;
          onProgress?.(completed, imageSources.length);
        }
      }
    });
    await Promise.all(workers);
    const validItems = nextItems.filter((item): item is ImageItem => Boolean(item));
    const added = appendUniqueItems(validItems);
    const skipped = validItems.length - added.length;
    showToast(added.length === validItems.length
      ? t(`已加入 ${added.length} 张图片`, `Added ${added.length} ${added.length === 1 ? "image" : "images"}`)
      : t(`已加入 ${added.length} 张，跳过 ${skipped} 张重复图片`, `Added ${added.length}; skipped ${skipped} ${skipped === 1 ? "duplicate" : "duplicates"}`));
  }, [appendUniqueItems, nativeBridge, showToast, t]);

  const addNativeEntries = useCallback((entries: NativeImageEntry[]) => {
    const validEntries = entries.filter((entry) => entry.type.startsWith("image/") || SUPPORTED_IMAGE_PATH.test(entry.name));
    if (!validEntries.length) {
      showToast(t("没有找到可处理的图片", "No supported images were found"));
      return;
    }
    const nextItems = validEntries.map((entry): ImageItem => {
      const previewBytes = entry.thumbnailData.length
        ? new Uint8Array(entry.thumbnailData)
        : new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240"><rect width="100%" height="100%" fill="#e7ece8"/><path d="M125 155l38-44 29 32 20-22 34 34z" fill="#91a99b"/><circle cx="220" cy="84" r="14" fill="#c8ff5a"/></svg>`);
      const previewType = entry.thumbnailData.length ? entry.thumbnailType || "image/webp" : "image/svg+xml";
      const previewFile = new File([previewBytes], entry.name, { type: previewType });
      return {
        id: uid(),
        file: previewFile,
        name: entry.name,
        type: entry.type || mimeFromName(entry.name),
        width: entry.width,
        height: entry.height,
        originalBytes: entry.originalBytes,
        animated: entry.animated ?? /\.(?:gif|a?png|webp)$/i.test(entry.name),
        sourceUrl: URL.createObjectURL(previewFile),
        sourcePath: entry.path,
        sourceFingerprint: pathFingerprint(entry.path),
        sourceIsThumbnail: true,
        status: "ready",
      };
    });
    const added = appendUniqueItems(nextItems);
    const skipped = nextItems.length - added.length;
    showToast(added.length === nextItems.length
      ? t(`已加入 ${added.length} 张图片`, `Added ${added.length} ${added.length === 1 ? "image" : "images"}`)
      : t(`已加入 ${added.length} 张，跳过 ${skipped} 张重复图片`, `Added ${added.length}; skipped ${skipped} ${skipped === 1 ? "duplicate" : "duplicates"}`));
  }, [appendUniqueItems, showToast, t]);

  const addFiles = useCallback((files: File[], onProgress?: (current: number, total: number) => void) => addSources(files.map((file) => ({ file })), onProgress), [addSources]);

  const addProbedVideos = useCallback((probes: VideoProbeResult[]) => {
    if (!probes.length) {
      showToast(t("没有找到可处理的视频", "No supported videos were found"));
      return;
    }
    const nextItems = probes.map((probe): ImageItem => {
      const mime = videoMimeFromPath(probe.name || probe.path);
      return {
        id: uid(),
        mediaKind: "video",
        file: new File([], probe.name, { type: mime }),
        name: probe.name,
        type: mime,
        width: probe.width || 0,
        height: probe.height || 0,
        originalBytes: probe.sizeBytes,
        sourceUrl: probe.thumbnailDataUrl || VIDEO_PLACEHOLDER_THUMB,
        thumbnailUrl: probe.thumbnailDataUrl,
        sourcePath: probe.path,
        sourceFingerprint: pathFingerprint(probe.path),
        durationSecs: probe.durationSecs,
        fps: probe.fps,
        bitrateBps: probe.bitrateBps,
        videoCodec: probe.videoCodec,
        audioCodec: probe.audioCodec,
        hasAudio: probe.hasAudio,
        videoPreviewUrl: nativeBridge?.toAssetUrl?.(probe.path) || undefined,
        status: "ready",
      };
    });
    const added = appendUniqueItems(nextItems);
    showToast(added.length === nextItems.length
      ? t(`已加入 ${added.length} 个视频`, `Added ${added.length} ${added.length === 1 ? "video" : "videos"}`)
      : t(`已加入 ${added.length} 个，跳过 ${nextItems.length - added.length} 个重复视频`, `Added ${added.length}; skipped ${nextItems.length - added.length} duplicate videos`));
  }, [appendUniqueItems, nativeBridge, showToast, t]);

  const addVideoPaths = useCallback(async (paths: string[], onProgress?: (current: number, total: number) => void) => {
    if (!nativeBridge?.probeVideo) return;
    const unique = [...new Set(paths.filter(isVideoPath))];
    if (!unique.length) return;
    onProgress?.(0, unique.length);
    const probes: VideoProbeResult[] = [];
    let failed = 0;
    let firstError = "";
    for (let index = 0; index < unique.length; index += 1) {
      try {
        const probe = await nativeBridge.probeVideo(unique[index], desktopPreferences.customFfmpegPath.trim() || undefined);
        if (probe) probes.push(probe);
      } catch (error) {
        failed += 1;
        if (!firstError) firstError = error instanceof Error ? error.message : String(error);
      } finally {
        onProgress?.(index + 1, unique.length);
      }
    }
    if (probes.length) addProbedVideos(probes);
    if (failed > 0) showToast(firstError || t(`有 ${failed} 个视频读取失败`, `Failed to read ${failed} video(s)`));
  }, [addProbedVideos, desktopPreferences.customFfmpegPath, nativeBridge, showToast, t]);

  const runImport = useCallback(async (operation: (onProgress: (current: number, total: number) => void) => Promise<void>) => {
    setImportProgress({ current: 0, total: 0 });
    try {
      await operation((current, total) => setImportProgress({ current, total }));
    } finally {
      setImportProgress(null);
    }
  }, []);

  useEffect(() => nativeBridge?.onImageImportProgress(setImportProgress), [nativeBridge]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    if (nativeBridge?.windowLabel !== "main") return;
    window.localStorage.setItem(BATCH_MEMORY_QUEUE_KEY, JSON.stringify(batchMemoryQueue));
  }, [batchMemoryQueue, nativeBridge]);

  useEffect(() => {
    if (!nativeBridge) return;
    setExportMode(desktopPreferences.exportMode);
    setExportSuffix(desktopPreferences.exportSuffix);
    setExportFolderName(desktopPreferences.exportFolder);
    setSettings((current) => ({ ...current, preventLarger: desktopPreferences.preventLarger }));
    desktopPreferencesReadyRef.current = true;
    // 桌面偏好已经通过 useState 同步初始化，这里只建立原生窗口状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeBridge]);

  useEffect(() => {
    if (!nativeBridge || !("__TAURI_INTERNALS__" in window)) return;
    void getLaunchAtLogin()
      .then((enabled) => setDesktopPreferences((current) => current.launchAtStartup === enabled ? current : { ...current, launchAtStartup: enabled }))
      .catch(() => showToast(t("无法读取系统开机启动状态", "Could not read the launch-at-login setting")));
  }, [nativeBridge, showToast, t]);

  useEffect(() => {
    if (!nativeBridge) {
      window.localStorage.setItem("piclite.desktopPreferences.v1", JSON.stringify(desktopPreferences));
      const key = "piclite.desktop.clop-settings.v1";
      try {
        const stored = JSON.parse(window.localStorage.getItem(key) || "{}");
        window.localStorage.setItem(key, JSON.stringify({ ...stored, floatingStyle: desktopPreferences.floatingStyle }));
      } catch { /* malformed legacy settings must not block browser preferences */ }
      return;
    }
    if (!desktopPreferencesReadyRef.current) return;
    window.localStorage.setItem("piclite.desktopPreferences.v1", JSON.stringify(desktopPreferences));
    setExportMode(desktopPreferences.exportMode);
    setExportSuffix(desktopPreferences.exportSuffix);
    setExportFolderName(desktopPreferences.exportFolder);
    setSettings((current) => current.preventLarger === desktopPreferences.preventLarger ? current : { ...current, preventLarger: desktopPreferences.preventLarger });
  }, [desktopPreferences, nativeBridge]);

  useEffect(() => {
    if (!nativeBridge || !desktopPreferencesReadyRef.current) return;
    void nativeBridge.updateDesktopPreferences({
      minimizeToTray: desktopPreferences.minimizeToTray,
      showInTaskbarDock: desktopPreferences.showInTaskbarDock,
      clipboardWatcherEnabled: desktopPreferences.clipboardWatcherEnabled,
      clipboardExcludeOffice: desktopPreferences.clipboardExcludeOffice,
      clipboardExcludedApps: desktopPreferences.clipboardExcludedApps,
      clipboardVideoEnabled: desktopPreferences.clipboardVideoEnabled,
      clipboardVideoMaxMb: desktopPreferences.clipboardVideoMaxMb,
      customFfmpegPath: desktopPreferences.customFfmpegPath.trim() || undefined,
      videoPreset: videoSettings,
      language: desktopPreferences.language,
    });
  }, [desktopPreferences.clipboardWatcherEnabled, desktopPreferences.clipboardExcludeOffice, desktopPreferences.clipboardExcludedApps, desktopPreferences.clipboardVideoEnabled, desktopPreferences.clipboardVideoMaxMb, desktopPreferences.customFfmpegPath, desktopPreferences.language, desktopPreferences.minimizeToTray, desktopPreferences.showInTaskbarDock, nativeBridge, videoSettings]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyAppearance = () => {
      const resolvedTheme = desktopPreferences.theme === "system"
        ? (media.matches ? "dark" : "light")
        : desktopPreferences.theme;
      const resolvedDensity = desktopPreferences.density === "auto"
        ? (window.innerWidth <= 860 || window.innerHeight <= 540 ? "compact" : "comfortable")
        : desktopPreferences.density;
      document.documentElement.dataset.theme = resolvedTheme;
      document.documentElement.dataset.palette = desktopPreferences.colorTheme;
      document.documentElement.dataset.density = resolvedDensity;
      document.documentElement.style.colorScheme = resolvedTheme;
    };
    applyAppearance();
    media.addEventListener("change", applyAppearance);
    window.addEventListener("resize", applyAppearance);
    return () => {
      media.removeEventListener("change", applyAppearance);
      window.removeEventListener("resize", applyAppearance);
    };
  }, [desktopPreferences.colorTheme, desktopPreferences.density, desktopPreferences.theme]);

  useEffect(() => {
    if (!nativeBridge) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const syncTrayTheme = () => {
      void nativeBridge.setWindowTheme(desktopPreferences.theme).catch(() =>
        showToast(t("系统主题同步失败，已保留应用内主题", "Could not sync the system appearance; the in-app theme is still active")),
      );
    };
    syncTrayTheme();
    if (desktopPreferences.theme !== "system") return;
    media.addEventListener("change", syncTrayTheme);
    return () => media.removeEventListener("change", syncTrayTheme);
  }, [desktopPreferences.theme, nativeBridge, showToast, t]);

  useEffect(() => {
    window.localStorage.setItem("piclite.customPresets.v1", JSON.stringify(presets.filter((preset) => preset.custom)));
  }, [presets]);

  useEffect(() => {
    if (!nativeBridge || !nativeProfileReady) return;
    void nativeBridge.saveAppProfile({
      settings,
      customPresets: presets.filter((preset) => preset.custom),
      activePresetId,
      localFonts,
      desktopPreferences,
    }).catch(() => showToast(t("本机应用配置保存失败", "Could not save the local app profile")));
  }, [activePresetId, desktopPreferences, localFonts, nativeBridge, nativeProfileReady, presets, settings, showToast, t]);

  useEffect(() => {
    const active = presets.find((preset) => preset.id === activePresetId);
    if (!active || JSON.stringify(active.settings) !== JSON.stringify(settings)) {
      if (activePresetId !== "current") setActivePresetId("current");
    }
    window.localStorage.setItem("piclite.activePreset.v1", activePresetId);
  }, [activePresetId, presets, settings]);

  useEffect(() => {
    window.localStorage.setItem("piclite.watcherSettings.v1", JSON.stringify(watcherSettings));
  }, [watcherSettings]);

  useEffect(() => {
    setPreviewPan({ x: 0, y: 0 });
    setPreviewZoom(100);
    setPreviewFit(true);
    setVideoPlaybackFallback(false);
  }, [selectedId, previewMode]);

  useEffect(() => {
    setVideoPlaybackFallback(false);
  }, [selected?.outputPath]);

  useEffect(() => {
    videoSettingsRef.current = videoSettings;
  }, [videoSettings]);

  const updateVideoSettings = useCallback((updater: VideoPreset | ((current: VideoPreset) => VideoPreset)) => {
    const next = normalizeVideoPreset(
      typeof updater === "function" ? updater(videoSettingsRef.current) : updater,
    );
    videoSettingsRef.current = next;
    setVideoSettings(next);
    setDesktopPreferences((prefs) => ({ ...prefs, videoPreset: next }));
    try {
      const stored = loadDesktopSettings();
      saveDesktopSettings({ ...stored, videoPreset: next });
    } catch { /* ignore storage errors */ }
  }, []);

  useEffect(() => {
    if (!nativeBridge?.onVideoProgress) return;
    return nativeBridge.onVideoProgress((event) => {
      setItems((current) => {
        let changed = false;
        const next = current.map((item) => {
          if (item.videoJobId !== event.jobId) return item;
          changed = true;
          return { ...item, videoProgress: event };
        });
        return changed ? next : current;
      });
    });
  }, [nativeBridge]);

  useEffect(() => () => {
    itemsRef.current.forEach((item) => {
      revokeIfBlob(item.sourceUrl);
      revokeIfBlob(item.thumbnailUrl);
      revokeIfBlob(item.outputUrl);
    });
  }, []);

  useEffect(() => {
    settingsRef.current = settings;
    if (!settingsReadyRef.current) {
      settingsReadyRef.current = true;
      window.localStorage.setItem("piclite.compressionSettings.v2", JSON.stringify(settings));
      return;
    }
    window.localStorage.setItem("piclite.compressionSettings.v2", JSON.stringify(settings));
    setItems((current) => current.map((item) => {
      if (item.mediaKind === "video") return item;
      revokeIfBlob(item.outputUrl);
      return { ...item, outputUrl: undefined, outputBlob: undefined, outputBytes: undefined, outputType: undefined, outputWidth: undefined, outputHeight: undefined, keptOriginal: undefined, sizeGuardQuality: undefined, strategy: undefined, status: "ready", error: undefined };
    }));
  }, [settings]);

  useEffect(() => {
    if (!nativeBridge || view === "convert" || view === "resize") return;
    return nativeBridge.onFileDrop((event) => {
      if (event.type === "error") {
        showToast(event.error || t("系统文件拖放监听不可用", "The system file-drop listener is unavailable"));
        return;
      }
      setDragging(event.type === "over");
      if (event.type !== "drop" || !event.paths?.length) return;
      const imagePaths = event.paths.filter((path) => !isVideoPath(path));
      const videoPaths = event.paths.filter((path) => isVideoPath(path));
      if (imagePaths.length) void nativeBridge.readImageEntriesFromPaths(imagePaths).then(addNativeEntries);
      if (videoPaths.length) void runImport((onProgress) => addVideoPaths(videoPaths, onProgress));
    });
  }, [addNativeEntries, addVideoPaths, nativeBridge, runImport, showToast, t, view]);

  useEffect(() => nativeBridge?.onTrayAction(setPendingTrayAction), [nativeBridge]);

  useEffect(() => {
    const id = selectedId || itemsRef.current[0]?.id;
    if (!id || processingAll || exporting) return;
    const generation = ++livePreviewGenerationRef.current;
    const timer = window.setTimeout(() => {
      if (batchRunningRef.current) return;
      livePreviewPendingRef.current = { id, generation, settings };
      if (livePreviewRunningRef.current) return;
      const run = async () => {
        while (livePreviewPendingRef.current) {
          const job = livePreviewPendingRef.current;
          livePreviewPendingRef.current = null;
          const item = itemsRef.current.find((candidate) => candidate.id === job.id);
          if (!item || item.mediaKind === "video" || item.outputBlob || job.generation !== livePreviewGenerationRef.current) continue;
          setItems((current) => current.map((candidate) => candidate.id === job.id ? { ...candidate, status: "processing", error: undefined } : candidate));
          try {
            const result = await compressImage(item, job.settings, nativeBridge);
            if (job.generation !== livePreviewGenerationRef.current) continue;
            const outputUrl = result.keptOriginal ? undefined : URL.createObjectURL(result.blob);
            setItems((current) => current.map((candidate) => {
              if (candidate.id !== job.id) return candidate;
              if (candidate.outputUrl) URL.revokeObjectURL(candidate.outputUrl);
              return {
                ...candidate,
                file: item.file,
                sourceUrl: item.sourceUrl,
                sourceIsThumbnail: item.sourceIsThumbnail,
                thumbnailUrl: item.thumbnailUrl,
                outputBlob: result.blob,
                outputUrl,
                outputBytes: result.blob.size,
                outputType: result.blob.type || candidate.type,
                outputWidth: result.width,
                outputHeight: result.height,
                keptOriginal: result.keptOriginal,
                sizeGuardQuality: result.sizeGuardQuality,
                strategy: result.strategy,
                status: "done",
              };
            }));
          } catch (error) {
            if (job.generation !== livePreviewGenerationRef.current) continue;
            setItems((current) => current.map((candidate) => candidate.id === job.id ? {
              ...candidate,
              file: item.file,
              sourceUrl: item.sourceUrl,
              sourceIsThumbnail: item.sourceIsThumbnail,
              thumbnailUrl: item.thumbnailUrl,
              status: "error",
              error: error instanceof Error ? error.message : t("预览失败", "Preview failed"),
            } : candidate));
          }
        }
      };
      livePreviewRunningRef.current = run().finally(() => { livePreviewRunningRef.current = null; });
    }, itemsRef.current.find((item) => item.id === id)?.type === "image/gif" ? 500 : 300);

    return () => {
      window.clearTimeout(timer);
      if (livePreviewPendingRef.current?.generation === generation) livePreviewPendingRef.current = null;
      if (livePreviewGenerationRef.current === generation) livePreviewGenerationRef.current += 1;
    };
  }, [exporting, nativeBridge, processingAll, selectedId, settings, t]);

  const addBrowserToolFiles = useCallback(async (files: File[]) => {
    const next: ImageItem[] = [];
    for (const file of files) {
      try {
        const preview = await browserImagePreview(file);
        next.push({ id: uid(), file, name: file.name, type: file.type || mimeFromName(file.name), width: preview.width, height: preview.height, originalBytes: file.size, sourceUrl: URL.createObjectURL(preview.blob), status: "ready" });
      } catch { showToast(t("无法读取图片：", "Could not read image: ") + file.name); }
    }
    setBrowserToolItems(current => [...current, ...next]);
  }, [showToast, t]);
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files || []);
      const hasImageFile = files.some((file) => file.type.startsWith("image/"));
      if (nativeBridge && view === "workspace") {
        const target = event.target as HTMLElement | null;
        const inEditable = Boolean(target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)));
        if (inEditable && !hasImageFile) return;
        if (hasImageFile) event.preventDefault();
        void nativeBridge.readClipboardPaths().then(async (paths) => {
          const videoPaths = paths.filter(isVideoPath);
          const imagePaths = paths.filter((path) => !isVideoPath(path));
          if (videoPaths.length || imagePaths.length) {
            await runImport(async (onProgress) => {
              if (imagePaths.length) {
                const entries = await nativeBridge.readImageEntriesFromPaths(imagePaths);
                if (entries.length) addNativeEntries(entries);
              }
              if (videoPaths.length) await addVideoPaths(videoPaths, onProgress);
            });
            return;
          }
          if (hasImageFile) {
            const image = await nativeBridge.readClipboardImage();
            await addFiles(image ? [clipboardImageFile(image.data, image)] : files);
          }
        }).catch((error) => {
          if (hasImageFile) showToast(String(error));
        });
        return;
      }
      if (hasImageFile) {
        event.preventDefault();
        if (!nativeBridge && (view === "convert" || view === "resize")) void addBrowserToolFiles(files);
        else if (nativeBridge) void nativeBridge.readClipboardImage().then(image =>
          addFiles(image ? [clipboardImageFile(image.data, image)] : files)
        ).catch(error => showToast(String(error)));
        else void addFiles(files);
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [addFiles, addBrowserToolFiles, addNativeEntries, addVideoPaths, nativeBridge, runImport, showToast, view]);

  useEffect(() => {
    if (!nativeBridge) return;
    void nativeBridge.getWatcherState().then((state) => {
      setWatcherActive(state.active);
    });
    return nativeBridge.onWatcherEvent((event) => {
      setWatcherEvents((current) => [event, ...current].slice(0, 30));
      if (event.type === "started") setWatcherActive(true);
      if (event.type === "stopped") setWatcherActive(false);
      if (event.type === "success" && event.output && !isVideoPath(event.output)) {
        void nativeBridge.readImagesFromPaths([event.output]).then(async ([image]) => {
          if (!image) return;
          const blob = new Blob([new Uint8Array(image.data)], { type: image.type || mimeFromName(image.name) });
          const previewBlob = image.previewData ? new Blob([new Uint8Array(image.previewData)], { type: image.previewType || "image/webp" }) : undefined;
          const dimensions = image.width && image.height ? { width: image.width, height: image.height } : await getDimensions(new File([blob], image.name, { type: blob.type }));
          await galleryPut({
            id: `watcher:${event.output}`,
            name: image.name,
            createdAt: event.time,
            originalBytes: event.originalBytes || blob.size,
            outputBytes: event.outputBytes || blob.size,
            width: dimensions.width,
            height: dimensions.height,
            mimeType: blob.type,
            blob,
            previewBlob,
            outputPath: event.output,
          });
          setGalleryRevision((current) => current + 1);
        }).catch(() => undefined);
      }
    });
  }, [nativeBridge]);

  const processOne = useCallback(async (item: ImageItem) => {
    if (settingsRef.current !== settings || !itemsRef.current.some(candidate => candidate.id === item.id)) return;
    const { id } = item;
    setItems((current) => current.map((candidate) => candidate.id === id ? { ...candidate, status: "processing", error: undefined } : candidate));
    try {
      const result = await compressImage(item, settings, nativeBridge);
      if (settingsRef.current !== settings || !itemsRef.current.some(candidate => candidate.id === id)) return;
      const outputUrl = result.keptOriginal ? undefined : URL.createObjectURL(result.blob);
      const completed: ImageItem = { ...item, outputBlob: result.blob, outputUrl, outputBytes: result.blob.size, outputType: result.blob.type || item.type, outputWidth: result.width, outputHeight: result.height, keptOriginal: result.keptOriginal, sizeGuardQuality: result.sizeGuardQuality, strategy: result.strategy, status: "done" };
      setItems((current) => current.map((candidate) => {
        if (candidate.id !== id) return candidate;
        if (candidate.outputUrl) URL.revokeObjectURL(candidate.outputUrl);
        return { ...completed, fileHandle: candidate.fileHandle, sourcePath: candidate.sourcePath };
      }));
      await saveItemToGallery(completed, result.blob);
    } catch (error) {
      if (settingsRef.current === settings) setItems((current) => current.map((candidate) => candidate.id === id ? { ...candidate, status: "error", error: error instanceof Error ? error.message : t("压缩失败", "Optimisation failed") } : candidate));
    }
  }, [nativeBridge, saveItemToGallery, settings, t]);

  const cancelVideoItem = useCallback((item: ImageItem) => {
    if (!item.videoJobId) return;
    cancelledVideoJobsRef.current.add(item.videoJobId);
    void nativeBridge?.cancelVideoJob?.(item.videoJobId).catch(() => undefined);
  }, [nativeBridge]);

  const compressVideoItem = useCallback((item: ImageItem, targetExportMode: VideoExportMode = "cache", fixedFolderOverride?: string): Promise<VideoCompressResult | null> => {
    if (!nativeBridge?.compressVideo || !item.sourcePath) return Promise.resolve(null);
    const preset = normalizeVideoPreset(videoSettingsRef.current);
    const configKey = JSON.stringify(preset);
    const jobId = `wb-vid-${uid()}`;
    const resolvedFixedFolder = targetExportMode === "fixed-folder"
      ? (fixedFolderOverride ?? (exportFolderName || undefined))
      : undefined;
    const request: VideoCompressRequest = {
      jobId,
      sourcePath: item.sourcePath,
      ...preset,
      exportMode: targetExportMode,
      exportSuffix: cleanSuffix(exportSuffix),
      fixedFolder: resolvedFixedFolder,
      customFfmpegPath: desktopPreferences.customFfmpegPath.trim() || undefined,
    };
    setItems((current) => current.map((candidate) => candidate.id === item.id ? {
      ...candidate,
      videoJobId: jobId,
      videoProgress: undefined,
      status: "processing",
      error: undefined,
    } : candidate));
    const task = videoSerialQueueRef.current.then(async (): Promise<VideoCompressResult | null> => {
      if (cancelledVideoJobsRef.current.has(jobId) || !itemsRef.current.some((candidate) => candidate.id === item.id)) {
        cancelledVideoJobsRef.current.delete(jobId);
        setItems((current) => current.map((candidate) => candidate.id === item.id ? {
          ...candidate,
          status: candidate.outputPath ? "done" : "ready",
          videoJobId: undefined,
          videoProgress: undefined,
          error: undefined,
        } : candidate));
        return null;
      }
      try {
        const result = await nativeBridge.compressVideo(request);
        const wasCancelled = result.cancelled || cancelledVideoJobsRef.current.has(jobId);
        cancelledVideoJobsRef.current.delete(jobId);
        if (wasCancelled) {
          setItems((current) => current.map((candidate) => candidate.id === item.id ? {
            ...candidate,
            status: candidate.outputPath ? "done" : "ready",
            videoJobId: undefined,
            videoProgress: undefined,
            error: undefined,
          } : candidate));
          showToast(t("已取消视频压缩", "Video compression cancelled"));
          return result;
        }
        if (result.error || !result.output) {
          const message = result.error || t("视频压缩失败", "Video compression failed");
          setItems((current) => current.map((candidate) => candidate.id === item.id ? {
            ...candidate,
            status: "error",
            videoJobId: undefined,
            videoProgress: undefined,
            error: message,
          } : candidate));
          return result;
        }
        const outputAssetUrl = nativeBridge.toAssetUrl?.(result.output) || undefined;
        const nextCachedPath = targetExportMode === "cache" && !result.keptOriginal ? result.output : undefined;
        let staleCachedPath: string | undefined;
        setItems((current) => current.map((candidate) => {
          if (candidate.id !== item.id) return candidate;
          if (
            candidate.cachedOutputPath
            && candidate.cachedOutputPath !== nextCachedPath
            && candidate.cachedOutputPath !== candidate.sourcePath
          ) {
            staleCachedPath = candidate.cachedOutputPath;
          }
          return {
            ...candidate,
            outputPath: result.output,
            cachedOutputPath: nextCachedPath,
            outputVideoUrl: outputAssetUrl,
            outputBytes: result.outputBytes,
            outputWidth: result.width || candidate.width,
            outputHeight: result.height || candidate.height,
            durationSecs: result.durationSecs || candidate.durationSecs,
            keptOriginal: result.keptOriginal,
            encoderUsed: result.encoderUsed,
            videoFormatUsed: result.format,
            videoConfigKey: configKey,
            outputExportMode: targetExportMode,
            thumbnailUrl: result.thumbnailDataUrl || candidate.thumbnailUrl,
            sourceUrl: result.thumbnailDataUrl && candidate.sourceUrl === VIDEO_PLACEHOLDER_THUMB ? result.thumbnailDataUrl : candidate.sourceUrl,
            videoJobId: undefined,
            videoProgress: undefined,
            error: undefined,
            status: "done",
          };
        }));
        if (staleCachedPath) {
          void nativeBridge.deleteCachedVideo?.(staleCachedPath).catch(() => undefined);
        }
        return result;
      } catch (error) {
        cancelledVideoJobsRef.current.delete(jobId);
        const message = error instanceof Error ? error.message : t("视频压缩失败", "Video compression failed");
        setItems((current) => current.map((candidate) => candidate.id === item.id ? {
          ...candidate,
          status: "error",
          videoJobId: undefined,
          videoProgress: undefined,
          error: message,
        } : candidate));
        return null;
      }
    });
    videoSerialQueueRef.current = task.then(() => undefined, () => undefined);
    return task;
  }, [desktopPreferences.customFfmpegPath, exportFolderName, exportSuffix, nativeBridge, showToast, t]);

  const processAll = useCallback(async () => {
    if (!itemsRef.current.length || batchRunningRef.current) return;
    if (itemsRef.current.some((item) => item.mediaKind === "video" && item.status === "processing")) return;
    const sourceItems = itemsRef.current.slice();
    const imageItems = sourceItems.filter((item) => item.mediaKind !== "video");
    const videoItems = sourceItems.filter((item) => item.mediaKind === "video");
    batchRunningRef.current = true;
    livePreviewGenerationRef.current += 1;
    setProcessingAll(true);
    try {
      await livePreviewRunningRef.current;
      await Promise.all([
        imageItems.length ? runCompressionBatch(imageItems, readBatchConcurrency(), processOne) : Promise.resolve(),
        (async () => {
          for (const video of videoItems) {
            await compressVideoItem(video, "cache");
          }
        })(),
      ]);
      if (settingsRef.current === settings) {
        showToast(videoItems.length
          ? t("全部媒体已处理完成", "All media items have been processed")
          : t("全部图片已处理完成", "All images have been processed"));
      }
    } finally {
      batchRunningRef.current = false;
      setProcessingAll(false);
    }
  }, [compressVideoItem, processOne, settings, showToast, t]);

  const processBrowserTool = useCallback(async (options: BrowserToolOptions) => {
    if (browserToolBusy) return;
    setBrowserToolBusy(true);
    const toolSettings: CompressionSettings = { ...settings, mode: "manual", quality: options.quality, format: options.format, scale: options.scale, resize: options.resize, width: options.width, height: options.height, lockRatio: options.lockRatio, targetSizeKb: 0, preventLarger: false, watermark: { ...settings.watermark, enabled: false } };
    try {
      for (const item of browserToolItemsRef.current) {
        setBrowserToolItems(current => current.map(candidate => candidate.id === item.id ? { ...candidate, status: "processing", error: undefined } : candidate));
        try {
          const result = await compressImage(item, toolSettings);
          const outputFile = new File([result.blob], `result.${imageExtension(options.format) || imageExtension(result.blob.type) || "png"}`, { type: result.blob.type });
          const preview = await browserImagePreview(outputFile);
          const completed: ImageItem = { ...item, outputBlob: result.blob, outputUrl: URL.createObjectURL(preview.blob), outputBytes: result.blob.size, outputType: options.format === "image/jfif" ? options.format : result.blob.type, outputWidth: result.width, outputHeight: result.height, status: "done", keptOriginal: result.keptOriginal };
          setBrowserToolItems(current => current.map(candidate => { if (candidate.id !== item.id) return candidate; if (candidate.outputUrl) URL.revokeObjectURL(candidate.outputUrl); return completed; }));
          await saveItemToGallery(completed, result.blob);
        } catch (error) { setBrowserToolItems(current => current.map(candidate => candidate.id === item.id ? { ...candidate, status: "error", error: error instanceof Error ? error.message : String(error) } : candidate)); }
      }
    } finally { setBrowserToolBusy(false); }
  }, [browserToolBusy, saveItemToGallery, settings]);
  const removeBrowserToolItem = useCallback((id: string) => setBrowserToolItems(current => current.filter(item => { if (item.id !== id) return true; URL.revokeObjectURL(item.sourceUrl); if (item.outputUrl) URL.revokeObjectURL(item.outputUrl); return false; })), []);

  const downloadItem = useCallback((item: ImageItem, blob = item.outputBlob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = outputName(item, cleanSuffix(exportSuffix), desktopPreferences.renameTemplate);
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  }, [desktopPreferences.renameTemplate, exportSuffix]);

  const copyBlobToClipboard = useCallback(async (blob: Blob, fileName: string) => {
    if (nativeBridge) {
      await nativeBridge.copyCompressedData(new Uint8Array(await blob.arrayBuffer()), fileName);
      return;
    }
    const clipboardItem = ClipboardItem as unknown as { new(items: Record<string, Blob>): ClipboardItem; supports?: (type: string) => boolean };
    if (clipboardItem.supports?.(blob.type)) {
      await navigator.clipboard.write([new clipboardItem({ [blob.type]: blob })]);
      return;
    }
    const clipboardBlob = blob.type === "image/png" ? blob : await (async () => {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法创建剪贴板图片");
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!png) throw new Error("无法转换剪贴板图片");
      return png;
    })();
    await navigator.clipboard.write([new ClipboardItem({ "image/png": clipboardBlob })]);
  }, [nativeBridge]);

  const copyResult = useCallback(async (item: ImageItem) => {
    try {
      const blob = item.outputBlob || item.file;
      await copyBlobToClipboard(blob, outputName(item, cleanSuffix(exportSuffix), desktopPreferences.renameTemplate));
      await saveItemToGallery(item, blob);
      showToast(nativeBridge ? t(`已复制压缩文件 · ${formatBytes(blob.size)}`, `Optimised file copied · ${formatBytes(blob.size)}`) : t("结果图已复制，可直接粘贴到其他软件", "Result copied and ready to paste"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("复制结果图失败", "Could not copy the result"));
    }
  }, [copyBlobToClipboard, desktopPreferences.renameTemplate, exportSuffix, nativeBridge, saveItemToGallery, showToast, t]);
  const copySelectedResult = useCallback(async () => {
    if (!selected) return;
    if (selected.mediaKind === "video") {
      if (!nativeBridge || !selected.outputPath) return;
      try {
        await nativeBridge.copyImagePath(selected.outputPath, true);
        showToast(t(`已复制压缩视频 · ${formatBytes(selected.outputBytes)}`, `Compressed video copied · ${formatBytes(selected.outputBytes)}`));
      } catch (error) {
        showToast(error instanceof Error ? error.message : t("复制视频失败", "Could not copy the video"));
      }
      return;
    }
    await copyResult(selected);
  }, [copyResult, nativeBridge, selected, showToast, t]);

  const copyGalleryResult = useCallback(async (record: GalleryRecord) => {
    try {
      await copyBlobToClipboard(record.blob, record.name);
      showToast(nativeBridge ? t(`已复制压缩文件 · ${formatBytes(record.blob.size)}`, `Optimised file copied · ${formatBytes(record.blob.size)}`) : t("图库图片已复制", "Library image copied"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("复制失败", "Copy failed"));
    }
  }, [copyBlobToClipboard, nativeBridge, showToast, t]);

  const downloadGalleryResult = useCallback((record: GalleryRecord) => {
    const url = URL.createObjectURL(record.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = record.name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  }, []);

  const uploadGalleryResult = useCallback(async (record: GalleryRecord) => {
    if (!nativeBridge) {
      showToast(t("云端上传只在桌面客户端提供", "Cloud upload is available in the desktop app"));
      return;
    }
    if (!uploadSettings.endpoint.trim()) {
      showToast(t("请先在应用设置中填写上传服务地址", "Enter an upload endpoint in Preferences first"));
      void nativeBridge.showPreferencesWindow();
      return;
    }
    setUploadingId(record.id);
    try {
      const result = await nativeBridge.uploadImage({
        ...uploadSettings,
        secret: uploadSecret,
        fileName: record.name,
        mimeType: record.mimeType,
        data: new Uint8Array(await record.blob.arrayBuffer()),
      });
      const altText = record.altText?.trim() || record.name.replace(/\.[^.]+$/, "");
      await galleryPut({ ...record, altText, remoteUrl: result.url });
      setGalleryRevision((current) => current + 1);
      await navigator.clipboard.writeText(result.url).catch(() => undefined);
      showToast(t("上传完成，图片链接已复制", "Upload complete; image URL copied"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("上传失败", "Upload failed"));
    } finally {
      setUploadingId(null);
    }
  }, [nativeBridge, showToast, t, uploadSecret, uploadSettings]);

  const applyGalleryAltTemplate = useCallback(async () => {
    const selected = galleryItems.filter((item) => galleryCheckedIds.includes(item.id));
    if (!selected.length) {
      showToast(t("请先勾选图库图片", "Select library images first"));
      return;
    }
    const template = galleryAltTemplate.trim();
    if (!template) {
      showToast(t("请填写 Alt 文本或文件名模板", "Enter Alt text or a filename template"));
      return;
    }
    for (const item of selected) {
      const baseName = item.name.replace(/\.[^.]+$/, "");
      const altText = template.replaceAll("{name}", baseName).replaceAll("{filename}", item.name);
      const record = { ...item };
      Reflect.deleteProperty(record, "previewUrl");
      await galleryPut({ ...record, altText });
    }
    setGalleryRevision((current) => current + 1);
    showToast(t(`已为 ${selected.length} 张图片设置 Alt 文本`, `Alt text set for ${selected.length} images`));
  }, [galleryAltTemplate, galleryCheckedIds, galleryItems, showToast, t]);

  const applyGalleryMetadata = useCallback(async () => {
    const selected = galleryItems.filter((item) => galleryCheckedIds.includes(item.id));
    if (!selected.length) {
      showToast(t("请先勾选图库图片", "Select library images first"));
      return;
    }
    const metadata: ImageMetadata = {
      title: galleryMetadataDraft.title?.trim(),
      description: galleryMetadataDraft.description?.trim(),
      creator: galleryMetadataDraft.creator?.trim(),
      copyright: galleryMetadataDraft.copyright?.trim(),
      keywords: galleryMetadataDraft.keywords.split(/[,，;；]/).map((value) => value.trim()).filter(Boolean),
      altText: galleryMetadataDraft.altText?.trim(),
    };
    if (!Object.values(metadata).some((value) => Array.isArray(value) ? value.length > 0 : !!value)) {
      showToast(t("至少填写一项元数据", "Enter at least one metadata value"));
      return;
    }
    setGalleryMetadataBusy(true);
    let edited = 0;
    const failed: string[] = [];
    try {
      for (const item of selected) {
        try {
          const bytes = editImageMetadata(new Uint8Array(await item.blob.arrayBuffer()), item.mimeType, metadata);
          const blob = new Blob([bytes], { type: item.mimeType });
          const record = { ...item };
          Reflect.deleteProperty(record, "previewUrl");
          await galleryPut({
            ...record,
            blob,
            outputBytes: blob.size,
            outputPath: undefined,
            remoteUrl: undefined,
            altText: metadata.altText || item.altText,
          });
          edited += 1;
        } catch (error) {
          failed.push(`${item.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      setGalleryRevision((current) => current + 1);
      showToast(failed.length
        ? t(`已更新 ${edited} 张，${failed.length} 张失败`, `${edited} updated; ${failed.length} failed`)
        : t(`已更新 ${edited} 张图片元数据`, `Updated metadata on ${edited} images`));
      if (failed.length) console.warn("PicLite metadata updates failed", failed);
    } finally {
      setGalleryMetadataBusy(false);
    }
  }, [galleryCheckedIds, galleryItems, galleryMetadataDraft, showToast, t]);

  const uploadSelectedGalleryImages = useCallback(async () => {
    if (!nativeBridge) return;
    const selected = galleryItems.filter((item) => galleryCheckedIds.includes(item.id));
    if (!selected.length) {
      showToast(t("请先勾选图库图片", "Select library images first"));
      return;
    }
    if (!uploadSettings.endpoint.trim()) {
      showToast(t("请先在应用设置中填写上传服务地址", "Enter an upload endpoint in Preferences first"));
      void nativeBridge.showPreferencesWindow();
      return;
    }
    setGalleryBatchUploadBusy(true);
    const snippets: string[] = [];
    let uploaded = 0;
    try {
      for (const item of selected) {
        setUploadingId(item.id);
        try {
          const result = await nativeBridge.uploadImage({
            ...uploadSettings,
            secret: uploadSecret,
            fileName: item.name,
            mimeType: item.mimeType,
            data: new Uint8Array(await item.blob.arrayBuffer()),
          });
          const altText = item.altText?.trim() || item.name.replace(/\.[^.]+$/, "");
          const record = { ...item };
          Reflect.deleteProperty(record, "previewUrl");
          await galleryPut({ ...record, altText, remoteUrl: result.url });
          snippets.push(htmlImageSnippet(result.url, altText));
          uploaded += 1;
        } catch (error) {
          console.warn(`PicLite image upload failed for ${item.name}`, error);
        }
      }
      setGalleryRevision((current) => current + 1);
      if (snippets.length) await navigator.clipboard.writeText(snippets.join("\n")).catch(() => undefined);
      showToast(uploaded === selected.length
        ? t(`已上传 ${uploaded} 张，HTML 图片标签已复制`, `${uploaded} uploaded; HTML image tags copied`)
        : t(`已上传 ${uploaded}/${selected.length} 张`, `Uploaded ${uploaded} of ${selected.length}`));
    } finally {
      setUploadingId(null);
      setGalleryBatchUploadBusy(false);
    }
  }, [galleryCheckedIds, galleryItems, nativeBridge, showToast, t, uploadSecret, uploadSettings]);

  const saveUploadProfile = useCallback(async () => {
    if (!nativeBridge) {
      showToast(t("图床上传配置只在桌面客户端保存", "Hosting settings are saved by the desktop app"));
      return;
    }
    if (!uploadSettings.endpoint.trim()) {
      showToast(t("请先填写服务地址", "Enter the provider endpoint first"));
      return;
    }
    try {
      await nativeBridge.saveUploadProfile({ ...uploadSettings, secret: uploadSecret });
      savedUploadProfileRef.current = JSON.stringify({ ...uploadSettings, secret: uploadSecret });
      setUploadProfileSaved(true);
      showToast(t("图床配置与凭证已保存到本机", "Hosting settings and credentials were saved locally"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("图床配置保存失败", "Could not save hosting settings"));
    }
  }, [nativeBridge, showToast, t, uploadSecret, uploadSettings]);

  const uploadSelectedResult = useCallback(async () => {
    if (!selected?.outputBlob) return;
    const record: GalleryRecord = {
      id: selected.id,
      name: outputName(selected, cleanSuffix(exportSuffix), desktopPreferences.renameTemplate),
      createdAt: Date.now(),
      originalBytes: selected.originalBytes,
      outputBytes: selected.outputBlob.size,
      width: selected.outputWidth || selected.width,
      height: selected.outputHeight || selected.height,
      mimeType: selected.outputBlob.type || selected.type,
      blob: selected.outputBlob,
      sourcePath: selected.sourcePath,
    };
    await galleryPut(record);
    setGalleryRevision((current) => current + 1);
    await uploadGalleryResult(record);
  }, [desktopPreferences.renameTemplate, exportSuffix, selected, uploadGalleryResult]);

  const copyRemoteUrl = useCallback(async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast(t("图片链接已复制", "Image URL copied"));
    } catch {
      showToast(t("链接复制失败，请手动复制", "Could not copy the URL; copy it manually"));
    }
  }, [showToast, t]);

  const copyRemoteHtml = useCallback(async (record: GalleryRecord) => {
    if (!record.remoteUrl) return;
    const altText = record.altText?.trim() || record.name.replace(/\.[^.]+$/, "");
    try {
      await navigator.clipboard.writeText(htmlImageSnippet(record.remoteUrl, altText));
      showToast(t("HTML 图片标签已复制", "HTML image tag copied"));
    } catch {
      showToast(t("复制失败，请检查剪贴板权限", "Could not copy; check clipboard permissions"));
    }
  }, [showToast, t]);

  const saveGalleryAltText = useCallback(async (record: GalleryViewItem, altText: string) => {
    const stored = { ...record };
    Reflect.deleteProperty(stored, "previewUrl");
    await galleryPut({ ...stored, altText });
    setGalleryRevision((current) => current + 1);
  }, []);

  const deleteGalleryResult = useCallback(async (id: string) => {
    await galleryDelete(id);
    setGalleryRevision((current) => current + 1);
    showToast(t("已从图库记录中移除，不会删除本地文件", "Removed from the library; the local file was not deleted"));
  }, [showToast, t]);

  const deleteGalleryBatch = useCallback(async () => {
    const cutoff = galleryDeleteScope === "day" ? Date.now() - 86_400_000
      : galleryDeleteScope === "week" ? Date.now() - 7 * 86_400_000
        : galleryDeleteScope === "month" ? Date.now() - 30 * 86_400_000
          : null;
    const ids = galleryDeleteScope === "selected" ? galleryCheckedIds
      : galleryDeleteScope === "all" ? galleryItems.map((item) => item.id)
        : galleryItems.filter((item) => cutoff != null && item.createdAt <= cutoff).map((item) => item.id);
    if (!ids.length) {
      showToast(t("没有符合条件的图库记录", "No library entries match this filter"));
      return;
    }
    await galleryDeleteMany(ids);
    setGalleryCheckedIds((current) => current.filter((id) => !ids.includes(id)));
    setGalleryRevision((current) => current + 1);
    showToast(t(`已移除 ${ids.length} 条图库记录，本地文件不受影响`, `Removed ${ids.length} library entries; local files were not changed`));
  }, [galleryCheckedIds, galleryDeleteScope, galleryItems, showToast, t]);

  const prepareItemsForExport = useCallback(async (sourceItems: ImageItem[], preserveSourceFormat = false) => {
    return runCompressionBatch(sourceItems, readBatchConcurrency(), async (item) => {
      // Never export a stale live preview after the requested output format
      // changed. Windows can otherwise retain a WebP preview while the
      // selected setting requests PNG/JPEG.
      const cachedType = item.outputBlob?.type || item.outputType || item.type;
      const cachedFormatMatches = preserveSourceFormat
        ? isRequestedMimeType(cachedType, item.type)
        : cachedOutputMatchesFormat(cachedType, settings.format);
      if (item.outputBlob && cachedFormatMatches) return { item, blob: item.outputBlob };
      setItems((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, status: "processing", error: undefined } : candidate));
      const sourceType = item.type === "image/jpg" || item.type === "image/jfif" ? "image/jpeg" : item.type;
      const sourceFormat = (["image/jpeg", "image/png", "image/webp"] as string[]).includes(sourceType)
        ? sourceType as OutputFormat
        : "keep";
      const exportSettings = preserveSourceFormat
        ? { ...settings, mode: "manual" as const, format: sourceFormat }
        : settings;
      const result = await compressImage(item, exportSettings, nativeBridge);
      const canPublish = settingsRef.current === settings && itemsRef.current.some(candidate => candidate.id === item.id);
      const outputUrl = canPublish && !result.keptOriginal ? URL.createObjectURL(result.blob) : undefined;
      const completed = { ...item, outputBlob: result.blob, outputUrl, outputBytes: result.blob.size, outputType: result.blob.type || item.type, outputWidth: result.width, outputHeight: result.height, keptOriginal: result.keptOriginal, sizeGuardQuality: result.sizeGuardQuality, strategy: result.strategy, status: "done" as const };
      if (canPublish) setItems((current) => current.map((candidate) => {
        if (candidate.id !== item.id) return candidate;
        if (candidate.outputUrl) URL.revokeObjectURL(candidate.outputUrl);
        return completed;
      }));
      return { item: completed, blob: result.blob };
    });
  }, [nativeBridge, settings]);

  const chooseExportFolder = useCallback(async (): Promise<string | null> => {
    try {
      if (nativeBridge) {
        const folder = await nativeBridge.selectFolder("export");
        if (!folder) return null;
        setExportFolderName(folder);
        setDesktopPreferences((current) => ({ ...current, exportFolder: folder }));
        return folder;
      }
      if (!window.showDirectoryPicker) {
        showToast(t("当前浏览器不支持文件夹写入，请使用 Chrome、Edge 或下载模式", "This browser cannot write to folders. Use Chrome, Edge, or download mode."));
        return null;
      }
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      exportDirectoryRef.current = handle;
      setExportFolderName(handle.name);
      return handle.name;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return null;
      showToast(t("没有获得文件夹写入权限", "Folder write permission was not granted"));
      return null;
    }
  }, [nativeBridge, showToast, t]);

  const exportSingleVideo = useCallback(async (video: ImageItem, videoExportMode: Exclude<VideoExportMode, "cache">, fixedFolderOverride?: string): Promise<{ output?: string; error?: string; cancelled?: boolean }> => {
    const currentConfigKey = JSON.stringify(normalizeVideoPreset(videoSettingsRef.current));
    const resolvedFixedFolder = videoExportMode === "fixed-folder"
      ? (fixedFolderOverride ?? (exportFolderName || undefined))
      : undefined;
    const reusablePath = video.keptOriginal
      ? video.sourcePath
      : (video.cachedOutputPath || (video.outputExportMode === "cache" ? video.outputPath : undefined));
    if (
      nativeBridge?.exportCachedVideo
      && video.status === "done"
      && reusablePath
      && video.sourcePath
      && video.videoConfigKey === currentConfigKey
    ) {
      try {
        const exportedPath = await nativeBridge.exportCachedVideo({
          cachedPath: reusablePath,
          sourcePath: video.sourcePath,
          exportMode: videoExportMode,
          exportSuffix: cleanSuffix(exportSuffix),
          fixedFolder: resolvedFixedFolder,
          keptOriginal: Boolean(video.keptOriginal),
        });
        setItems((current) => current.map((candidate) => candidate.id === video.id ? {
          ...candidate,
          outputPath: exportedPath,
          outputExportMode: videoExportMode,
        } : candidate));
        return { output: exportedPath };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes("no longer available")) {
          return { error: message };
        }
      }
    }
    const result = await compressVideoItem(video, videoExportMode, resolvedFixedFolder);
    if (!result) return { error: t("视频导出失败", "Video export failed") };
    return { output: result.output, error: result.error, cancelled: result.cancelled };
  }, [compressVideoItem, exportFolderName, exportSuffix, nativeBridge, t]);

  const exportItems = useCallback(async (requestedItems: ImageItem[]) => {
    if (!requestedItems.length || batchRunningRef.current) return;
    if (itemsRef.current.some((item) => item.mediaKind === "video" && item.status === "processing")) return;
    const imageItems = requestedItems.filter((item) => item.mediaKind !== "video");
    const videoItems = requestedItems.filter((item) => item.mediaKind === "video");
    let effectiveExportMode = exportMode;

    if (videoItems.length && !imageItems.length) {
      if (!nativeBridge) return;
      const videoExportMode: Exclude<VideoExportMode, "cache"> = effectiveExportMode === "download" ? "same-folder" : effectiveExportMode;
      if (videoExportMode === "overwrite" && desktopPreferences.confirmOverwrite && !window.confirm(t("确认覆盖源视频？该操作无法在 PicLite 中撤销。", "Replace the source video(s)? PicLite cannot undo this action."))) return;
      let resolvedFixedFolder = exportFolderName || undefined;
      if (videoExportMode === "fixed-folder" && !resolvedFixedFolder) {
        const picked = await chooseExportFolder();
        if (!picked) return;
        resolvedFixedFolder = picked;
      }
      batchRunningRef.current = true;
      setExporting(true);
      try {
        let written = 0;
        let failed = 0;
        let firstError = "";
        for (const video of videoItems) {
          const result = await exportSingleVideo(video, videoExportMode, resolvedFixedFolder);
          if (result.output && !result.error && !result.cancelled) written += 1;
          else if (result.error) {
            failed += 1;
            if (!firstError) firstError = result.error;
          }
        }
        if (written > 0 && failed === 0) showToast(t(`已导出 ${written} 个视频`, `Exported ${written} ${written === 1 ? "video" : "videos"}`));
        else if (written > 0 && failed > 0) showToast(t(`已导出 ${written} 个，${failed} 个失败：${firstError}`, `Exported ${written}; ${failed} failed: ${firstError}`));
        else if (failed > 0) showToast(firstError || t("视频导出失败", "Video export failed"));
      } finally {
        batchRunningRef.current = false;
        setExporting(false);
      }
      return;
    }

    if (desktopPreferences.exportPackaging === "zip" && !videoItems.length) {
      batchRunningRef.current = true;
      livePreviewGenerationRef.current += 1;
      setExporting(true);
      try {
        await livePreviewRunningRef.current;
        const prepared = await prepareItemsForExport(imageItems, false);
        const suffix = cleanSuffix(exportSuffix);
        const entries = prepared.map(({ item, blob }) => ({ name: outputName(item, suffix, desktopPreferences.renameTemplate), blob }));
        const archive = await createZipBlob(entries);
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
        const anchor = document.createElement("a");
        const url = URL.createObjectURL(archive);
        anchor.href = url;
        anchor.download = `PicLite-${stamp}.zip`;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        showToast(t(`已打包 ${entries.length} 张图片，ZIP 正在下载`, `Packed ${entries.length} ${entries.length === 1 ? "image" : "images"}; ZIP download started`));
      } catch (error) {
        showToast(error instanceof Error ? error.message : t("ZIP 打包失败", "ZIP packaging failed"));
      } finally {
        batchRunningRef.current = false;
        setExporting(false);
      }
      return;
    }
    if (desktopPreferences.exportPackaging === "zip" && videoItems.length) {
      showToast(t("ZIP 打包仅支持图片，包含视频的批次将直接导出为独立文件", "ZIP packaging is for images only; exporting mixed image and video batches as individual files"));
    }
    if (nativeBridge && videoItems.length && effectiveExportMode === "download") {
      effectiveExportMode = "same-folder";
    }
    if (effectiveExportMode === "overwrite" && imageItems.length && settings.format !== "keep") {
      showToast(t("覆盖源文件时请将输出格式设为“保持原格式”", "Select Keep original format before replacing source files"));
      return;
    }
    if (effectiveExportMode === "overwrite" && (!nativeBridge || desktopPreferences.confirmOverwrite) && !window.confirm(t("确认覆盖源文件？该操作无法在 PicLite 中撤销。", "Replace the source files? PicLite cannot undo this action."))) return;

    batchRunningRef.current = true;
    livePreviewGenerationRef.current += 1;
    setExporting(true);
    try {
      if (!nativeBridge && effectiveExportMode === "overwrite") {
        const handles = imageItems.map((item) => item.fileHandle);
        if (handles.some((handle) => !handle)) throw new Error(t("覆盖需要通过“添加图片”重新选择源文件并授权写入", "To replace originals, import them again with Add images and grant write access"));
        for (const handle of handles) {
          if (handle?.requestPermission && await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error(t("没有获得源文件写入权限", "Source-file write permission was not granted"));
        }
      }
      // Clipboard and browser-imported images have no source folder. They are
      // still valid export targets: quietly switch this batch to the user’s
      // fixed folder instead of refusing the entire export.
      if (nativeBridge && (effectiveExportMode === "overwrite" || effectiveExportMode === "same-folder") && imageItems.some((item) => !item.sourcePath)) {
        effectiveExportMode = "fixed-folder";
        showToast(t("部分图片没有源路径，已改为固定文件夹导出", "Some images have no source path; exporting them to the fixed folder instead"));
      }
      let resolvedFixedFolder = exportFolderName || undefined;
      if (!nativeBridge && (effectiveExportMode === "same-folder" || effectiveExportMode === "fixed-folder") && !exportDirectoryRef.current && !(await chooseExportFolder())) return;
      if (nativeBridge && effectiveExportMode === "fixed-folder" && !resolvedFixedFolder) {
        const picked = await chooseExportFolder();
        if (!picked) return;
        resolvedFixedFolder = picked;
      }

      await livePreviewRunningRef.current;
      const prepared = await prepareItemsForExport(imageItems, effectiveExportMode === "overwrite");
      const suffix = cleanSuffix(exportSuffix);
      if (effectiveExportMode === "download") {
        prepared.forEach(({ item, blob }, index) => window.setTimeout(() => downloadItem(item, blob), index * 160));
        showToast(t(`正在下载 ${prepared.length} 张图片`, `Downloading ${prepared.length} ${prepared.length === 1 ? "image" : "images"}`));
        return;
      }

      if (nativeBridge) {
        if ((effectiveExportMode === "overwrite" || effectiveExportMode === "same-folder") && prepared.some(({ item }) => !item.sourcePath)) {
          throw new Error(t("有图片不是通过“添加图片”导入，无法定位源文件夹", "Some images have no source folder because they were not imported with Add images"));
        }
        let written = 0;
        try {
          for (const batch of nativeExportBatches(prepared, entry => entry.blob.size)) {
            const payloadItems: NativeExportItem[] = [];
            for (const { item, blob } of batch) {
              payloadItems.push({ sourcePath: item.sourcePath, outputName: outputName(item, suffix, desktopPreferences.renameTemplate), data: new Uint8Array(await blob.arrayBuffer()) });
            }
            const result = await nativeBridge.exportImages({ mode: effectiveExportMode, suffix, fixedFolder: resolvedFixedFolder, items: payloadItems });
            if (!result.ok) throw new Error(result.error || t("导出失败", "Export failed"));
            if (result.paths?.length !== batch.length) throw new Error(t("系统返回的导出文件数量不一致", "The system returned an unexpected number of exported files"));
            for (let index = 0; index < batch.length; index += 1) {
              const { item, blob } = batch[index];
              await saveItemToGallery(item, blob, result.paths[index]);
              written += 1;
            }
          }
          for (const video of videoItems) {
            const videoResult = await exportSingleVideo(video, effectiveExportMode as Exclude<VideoExportMode, "cache">, resolvedFixedFolder);
            if (videoResult.output && !videoResult.error && !videoResult.cancelled) {
              written += 1;
            } else if (videoResult.error) {
              throw new Error(videoResult.error);
            }
          }
        } catch (error) {
          if (written > 0) {
            const message = error instanceof Error ? error.message : t("导出失败", "Export failed");
            throw new Error(t(`已写入 ${written} 个文件，后续导出失败：${message}`, `${written} ${written === 1 ? "file was" : "files were"} written before export failed: ${message}`));
          }
          throw error;
        }
        showToast(t(`已写入 ${written} 个文件`, `Wrote ${written} ${written === 1 ? "file" : "files"}`));
        return;
      }

      if (effectiveExportMode === "overwrite") {
        if (prepared.some(({ item }) => !item.fileHandle)) throw new Error(t("覆盖需要通过“添加图片”重新选择源文件并授权写入", "To replace originals, import them again with Add images and grant write access"));
        for (const { item, blob } of prepared) {
          const writable = await item.fileHandle!.createWritable();
          await writable.write(blob);
          await writable.close();
        }
      } else {
        const directory = exportDirectoryRef.current;
        if (!directory) throw new Error(t("请选择输出文件夹", "Choose an output folder"));
        for (const { item, blob } of prepared) {
          const handle = await directory.getFileHandle(outputName(item, suffix), { create: true });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
        }
      }
      showToast(t(`已写入 ${prepared.length} 个文件`, `Wrote ${prepared.length} ${prepared.length === 1 ? "file" : "files"}`));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("导出失败", "Export failed"));
    } finally {
      batchRunningRef.current = false;
      setExporting(false);
    }
  }, [chooseExportFolder, desktopPreferences.confirmOverwrite, desktopPreferences.exportPackaging, desktopPreferences.renameTemplate, downloadItem, exportFolderName, exportMode, exportSingleVideo, exportSuffix, nativeBridge, prepareItemsForExport, saveItemToGallery, settings.format, showToast, t]);

  const exportAll = useCallback(() => void exportItems(itemsRef.current), [exportItems]);
  const exportSelected = useCallback(() => {
    if (selected) void exportItems([selected]);
  }, [exportItems, selected]);

  const removeItem = useCallback((id: string) => {
    const item = items.find((candidate) => candidate.id === id);
    if (item) {
      if (item.mediaKind === "video" && item.status === "processing" && item.videoJobId) {
        cancelledVideoJobsRef.current.add(item.videoJobId);
        void nativeBridge?.cancelVideoJob?.(item.videoJobId).catch(() => undefined);
      }
      if (item.cachedOutputPath && item.cachedOutputPath !== item.sourcePath) {
        void nativeBridge?.deleteCachedVideo?.(item.cachedOutputPath).catch(() => undefined);
      }
      revokeIfBlob(item.sourceUrl);
      revokeIfBlob(item.thumbnailUrl);
      revokeIfBlob(item.outputUrl);
    }
    const remaining = items.filter((candidate) => candidate.id !== id);
    itemsRef.current = remaining;
    setItems((current) => current.filter((candidate) => candidate.id !== id));
    if (selectedId === id) setSelectedId(remaining[0]?.id || null);
  }, [items, nativeBridge, selectedId]);

  const clearAll = useCallback(() => {
    items.forEach((item) => {
      if (item.mediaKind === "video" && item.status === "processing" && item.videoJobId) {
        cancelledVideoJobsRef.current.add(item.videoJobId);
        void nativeBridge?.cancelVideoJob?.(item.videoJobId).catch(() => undefined);
      }
      if (item.cachedOutputPath && item.cachedOutputPath !== item.sourcePath) {
        void nativeBridge?.deleteCachedVideo?.(item.cachedOutputPath).catch(() => undefined);
      }
      revokeIfBlob(item.sourceUrl);
      revokeIfBlob(item.thumbnailUrl);
      revokeIfBlob(item.outputUrl);
    });
    itemsRef.current = [];
    setItems([]);
    setSelectedId(null);
  }, [items, nativeBridge]);

  const importFromClipboard = useCallback(async () => {
    try {
      if (nativeBridge) {
        const nativePaths = await nativeBridge.readClipboardPaths();
        const videoPaths = nativePaths.filter(isVideoPath);
        const imagePaths = nativePaths.filter((path) => !isVideoPath(path));
        if (videoPaths.length || imagePaths.length) {
          await runImport(async (onProgress) => {
            if (imagePaths.length) {
              const entries = await nativeBridge.readImageEntriesFromPaths(imagePaths);
              if (entries.length) addNativeEntries(entries);
            }
            if (videoPaths.length) await addVideoPaths(videoPaths, onProgress);
          });
          return;
        }
        const nativeImage = await nativeBridge.readClipboardImage();
        if (nativeImage) {
          await addFiles([clipboardImageFile(nativeImage.data, nativeImage)]);
          return;
        }
      }
      const clipboardItems = await navigator.clipboard.read();
      const files: File[] = [];
      for (const clipboardItem of clipboardItems) {
        const type = clipboardItem.types.find((candidate) => candidate.startsWith("image/"));
        if (!type) continue;
        const blob = await clipboardItem.getType(type);
        files.push(new File([blob], `clipboard-${Date.now()}.${type.split("/")[1]}`, { type }));
      }
      await addFiles(files);
    } catch {
      showToast(nativeBridge
        ? t("剪贴板中没有可导入的图片或视频，也可直接按 Ctrl + V 粘贴", "No importable image or video in clipboard; you can also press Ctrl + V")
        : t("请直接按 Ctrl + V 粘贴剪贴板图片", "Press Ctrl + V to paste the clipboard image"));
    }
  }, [addFiles, addNativeEntries, addVideoPaths, nativeBridge, runImport, showToast, t]);

  const toggleAutostart = useCallback(async () => {
    if (!nativeBridge) return;
    const next = !desktopPreferences.launchAtStartup;
    try {
      const actual = await setLaunchAtLogin(next);
      setDesktopPreferences((current) => ({ ...current, launchAtStartup: actual }));
      showToast(next ? t("已开启开机自启动，将静默进入系统托盘", "Launch at login enabled; PicLite will start quietly in the tray") : t("已关闭开机自启动", "Launch at login disabled"));
    } catch (error) {
      showToast(String(error) || t("开机自启动设置失败，请检查系统权限", "Could not change launch-at-login settings; check system permissions"));
    }
  }, [desktopPreferences.launchAtStartup, nativeBridge, showToast, t]);

  const captureShortcut = useCallback((event: ShortcutKeyEvent & { preventDefault: () => void; stopPropagation: () => void }, preference: ShortcutPreferenceKey) => {
    event.preventDefault();
    event.stopPropagation();
    const shortcut = shortcutFromEvent(event);
    if (shortcut === null) return;
    if (shortcut === "escape") {
      setRecordingShortcut(null);
      return;
    }
    setDesktopPreferences((current) => ({ ...current, [preference]: shortcut }));
    setRecordingShortcut(null);
    showToast(shortcut ? t("快捷键已更新", "Shortcut updated") : t("快捷键已清除", "Shortcut cleared"));
  }, [showToast, t]);

  useEffect(() => {
    if (!recordingShortcut) return;
    const capture = (event: globalThis.KeyboardEvent) => captureShortcut(event, recordingShortcut);
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [captureShortcut, recordingShortcut]);

  useEffect(() => {
    if (!nativeBridge) return;
    void nativeBridge.configureGlobalShortcuts({
      enabled: desktopPreferences.shortcutsEnabled && !recordingShortcut,
      toggleDropzone: desktopPreferences.shortcutDock,
      optimiseClipboard: desktopPreferences.shortcutPaste,
      showMain: desktopPreferences.shortcutShow,
      showGallery: desktopPreferences.shortcutGallery,
      uploadCurrent: desktopPreferences.shortcutUpload,
    }).catch(() => showToast(t("部分全局快捷键被其他软件占用，请重新设置", "Some global shortcuts are already used by another app")));
  }, [desktopPreferences.shortcutDock, desktopPreferences.shortcutGallery, desktopPreferences.shortcutPaste, desktopPreferences.shortcutShow, desktopPreferences.shortcutUpload, desktopPreferences.shortcutsEnabled, nativeBridge, recordingShortcut, showToast, t]);

  const importImages = useCallback(async () => {
    try {
      if (nativeBridge) {
        await runImport(async () => {
          const nativeImages = await nativeBridge.selectImageEntries();
          addNativeEntries(nativeImages);
        });
        return;
      }
      if (window.showOpenFilePicker) {
        const handles = await window.showOpenFilePicker({
          multiple: true,
          types: [{ description: "图片", accept: { "image/*": [".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".avif", ".heic", ".heif", ".svg", ".bmp", ".tif", ".tiff", ".ico", ".qoi", ".tga", ".ppm", ".pam"] } }],
        });
        await runImport(async (onProgress) => {
          onProgress(0, handles.length);
          const sources = await Promise.all(handles.map(async (fileHandle) => ({ file: await fileHandle.getFile(), fileHandle })));
          await addSources(sources, onProgress);
        });
        return;
      }
      fileInputRef.current?.click();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      fileInputRef.current?.click();
    }
  }, [addNativeEntries, addSources, nativeBridge, runImport]);

  const importImageFolder = useCallback(async () => {
    try {
      if (nativeBridge) {
        await runImport(async (onProgress) => {
          if (nativeBridge.selectMediaFolder) {
            const { images, videoPaths } = await nativeBridge.selectMediaFolder();
            if (images.length) addNativeEntries(images);
            if (videoPaths.length) await addVideoPaths(videoPaths, onProgress);
            return;
          }
          const nativeImages = await nativeBridge.selectImageFolderEntries();
          addNativeEntries(nativeImages);
        });
        return;
      }
      folderInputRef.current?.click();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }, [addNativeEntries, addVideoPaths, nativeBridge, runImport, showToast]);

  const importVideos = useCallback(async () => {
    if (!nativeBridge?.selectVideos) return;
    try {
      await runImport(async () => {
        const probes = await nativeBridge.selectVideos(desktopPreferences.customFfmpegPath.trim() || undefined);
        if (probes.length) addProbedVideos(probes);
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("选择视频失败", "Could not select videos"));
    }
  }, [addProbedVideos, desktopPreferences.customFfmpegPath, nativeBridge, runImport, showToast, t]);

  const loadSystemFonts = useCallback(async (silent = false) => {
    try {
      let families: string[] = [];
      if (nativeBridge) {
        const fonts = await nativeBridge.listSystemFonts();
        systemFontFilesRef.current = new Map(fonts.map((font) => [font.family, font]));
        families = fonts.map((font) => font.family);
      } else if (window.queryLocalFonts) {
        families = Array.from(new Set((await window.queryLocalFonts()).map((font) => font.family).filter(Boolean))).sort((left, right) => left.localeCompare(right));
      }
      if (!families.length) {
        if (!silent) showToast(nativeBridge ? t("没有在系统字体目录中找到可用字体", "No usable fonts were found in the system font folders") : t("当前浏览器不支持读取系统字体，可直接导入字体文件", "This browser cannot read system fonts; import a font file instead"));
        return;
      }
      setLocalFonts((current) => Array.from(new Set([...current, ...families])));
      if (!silent) showToast(t(`已读取 ${families.length} 个本地字体`, `Loaded ${families.length} local fonts`));
    } catch {
      if (!silent) showToast(t("没有获得本地字体读取权限", "Permission to read local fonts was not granted"));
    }
  }, [nativeBridge, showToast, t]);

  const selectSystemFont = useCallback(async (family: string, silent = false) => {
    try {
      if (!loadedSystemFontsRef.current.has(family)) {
        const systemFont = systemFontFilesRef.current.get(family);
        const localName = family.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
        const source = nativeBridge && systemFont
          ? (await nativeBridge.readSystemFont(systemFont.path, systemFont.faceIndex)).data.slice().buffer as ArrayBuffer
          : `local("${localName}")`;
        const face = new FontFace(family, source);
        await face.load();
        document.fonts.add(face);
        await document.fonts.load(`16px "${localName}"`, "PicLite 图轻 123");
        await document.fonts.ready;
        loadedSystemFontsRef.current.add(family);
      }
      setSettings((current) => ({ ...current, watermark: { ...current.watermark, fontFamily: family } }));
      if (!silent) showToast(t(`水印字体已切换为：${family}`, `Watermark font changed to ${family}`));
    } catch {
      setSettings((current) => ({ ...current, watermark: { ...current.watermark, fontFamily: family } }));
      if (!silent) showToast(t(`系统字体 ${family} 无法载入，请尝试导入对应字体文件`, `Could not load the system font ${family}; try importing its font file`));
    }
  }, [nativeBridge, showToast, t]);

  const onFontSelected = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const family = `PicLite ${file.name.replace(/\.[^.]+$/, "")}`;
      const data = new Uint8Array(await file.arrayBuffer());
      const font = new FontFace(family, data.slice().buffer as ArrayBuffer);
      await font.load();
      document.fonts.add(font);
      loadedSystemFontsRef.current.add(family);
      if (nativeBridge) await nativeBridge.saveImportedFont(family, data);
      setLocalFonts((current) => Array.from(new Set([...current, family])));
      setSettings((current) => ({ ...current, watermark: { ...current.watermark, fontFamily: family } }));
      showToast(nativeBridge ? t(`已载入并保存字体：${file.name}`, `Font imported and saved: ${file.name}`) : t(`已载入字体：${file.name}`, `Font imported: ${file.name}`));
    } catch {
      showToast(t("字体文件无法读取，请使用 TTF、OTF、WOFF 或 WOFF2", "Could not read the font. Use a TTF, OTF, WOFF, or WOFF2 file."));
    }
  }, [nativeBridge, showToast, t]);

  const onWatermarkImageSelected = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const ratio = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext("2d", { alpha: true });
      if (!context) throw new Error("canvas unavailable");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const imageDataUrl = canvas.toDataURL("image/png");
      setSettings((current) => ({
        ...current,
        watermark: { ...current.watermark, enabled: true, kind: "image", imageDataUrl, imageName: file.name },
      }));
      showToast(t(`已载入图片水印：${file.name}`, `Image watermark loaded: ${file.name}`));
    } catch {
      showToast(t("图片水印无法读取，请使用 PNG、JPG 或 WebP", "Could not read the watermark image. Use PNG, JPG, or WebP."));
    }
  }, [showToast, t]);

  useEffect(() => {
    if (!nativeBridge || !nativeProfileReady || importedFontsHydratedRef.current) return;
    importedFontsHydratedRef.current = true;
    void nativeBridge.loadImportedFonts().then(async (fonts) => {
      const restored: string[] = [];
      for (const { family, data } of fonts) {
        if (family.startsWith("piclite-ui-")) continue;
        try {
          const font = new FontFace(family, data.slice().buffer as ArrayBuffer);
          await font.load();
          document.fonts.add(font);
          loadedSystemFontsRef.current.add(family);
          restored.push(family);
        } catch { /* Keep a corrupt or removed cached font from blocking startup. */ }
      }
      if (restored.length) setLocalFonts((current) => Array.from(new Set([...current, ...restored])));
    }).catch(() => undefined);
  }, [nativeBridge, nativeProfileReady]);

  useEffect(() => {
    if (!nativeBridge || !nativeProfileReady) return;
    const family = settings.watermark.fontFamily;
    if (!family || hydratedWatermarkFontRef.current === family) return;
    hydratedWatermarkFontRef.current = family;
    void (async () => {
      await loadSystemFonts(true);
      if (systemFontFilesRef.current.has(family)) await selectSystemFont(family, true);
    })();
  }, [loadSystemFonts, nativeBridge, nativeProfileReady, selectSystemFont, settings.watermark.fontFamily]);

  const handleComparePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const layer = event.currentTarget.closest(".preview-pan-layer") as HTMLElement | null;
    const box = layer?.getBoundingClientRect() || compareRef.current?.getBoundingClientRect();
    if (!box) return;
    setCompare(Math.max(0, Math.min(100, ((event.clientX - box.left) / box.width) * 100)));
  }, []);

  const setZoom = useCallback((next: number) => {
    setPreviewFit(false);
    setPreviewZoom(Math.max(10, Math.min(800, Math.round(next))));
  }, []);

  const startPreviewPan = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!selected || target.closest("button, input, select, a, .compare-handle")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    previewDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: previewPan.x, panY: previewPan.y };
  }, [previewPan, selected]);

  const movePreviewPan = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = previewDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setPreviewPan({ x: drag.panX + event.clientX - drag.x, y: drag.panY + event.clientY - drag.y });
  }, []);

  const stopPreviewPan = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (previewDragRef.current?.pointerId === event.pointerId) previewDragRef.current = null;
  }, []);

  const zoomPreviewWithWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    if (!selected) return;
    event.preventDefault();
    setZoom(previewZoom * (event.deltaY > 0 ? 0.9 : 1.1));
  }, [previewZoom, selected, setZoom]);

  const chooseFolder = useCallback(async (kind: "input" | "output") => {
    if (!nativeBridge) return;
    const folder = await nativeBridge.selectFolder(kind);
    if (!folder) return;
    setWatcherSettings((current) => ({ ...current, [kind === "input" ? "inputFolder" : "outputFolder"]: folder }));
  }, [nativeBridge]);

  const setWatcherOutputPlacement = useCallback(async (placement: "subfolder" | "same-folder" | "fixed-folder") => {
    if (placement === "same-folder") {
      setWatcherSettings((current) => ({ ...current, outputFolder: "@same-folder" }));
      return;
    }
    if (placement === "subfolder") {
      setWatcherSettings((current) => ({ ...current, outputFolder: "" }));
      return;
    }
    await chooseFolder("output");
  }, [chooseFolder]);

  const useSuggestedScreenshotFolder = useCallback(async () => {
    if (!nativeBridge) return;
    try {
      const folder = await nativeBridge.suggestScreenshotFolder();
      if (!folder) {
        showToast(t("未找到系统截图目录，请手动选择文件夹", "The screenshot folder was not found; choose it manually"));
        return;
      }
      setWatcherSettings((current) => ({ ...current, inputFolder: folder }));
      showToast(t("已选择系统截图目录，可直接开始监测", "Screenshot folder selected; folder watching is ready"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("无法读取系统截图目录", "Could not read the screenshot folder"));
    }
  }, [nativeBridge, showToast, t]);

  const applyPreset = useCallback((preset: SavedPreset) => {
    setSettings({ ...preset.settings, watermark: { ...preset.settings.watermark } });
    setActivePresetId(preset.id);
    showToast(t(`已应用预设：${preset.name}`, `Preset applied: ${preset.name}`));
  }, [showToast, t]);

  const saveCustomPreset = useCallback(() => {
    const name = presetName.trim();
    if (!name) return;
    const preset: SavedPreset = {
      id: `custom-${uid()}`,
      name,
      custom: true,
      settings: { ...settings, watermark: { ...settings.watermark } },
    };
    setPresets((current) => [...current, preset]);
    setActivePresetId(preset.id);
    setPresetName("");
    setPresetDialogOpen(false);
    showToast(t(`已保存预设：${name}`, `Preset saved: ${name}`));
  }, [presetName, settings, showToast, t]);

  const deleteActivePreset = useCallback(() => {
    const preset = presets.find((candidate) => candidate.id === activePresetId);
    if (!preset?.custom) return;
    setPresets((current) => current.filter((candidate) => candidate.id !== preset.id));
    setActivePresetId("lossless");
    showToast(t(`已删除预设：${preset.name}`, `Preset deleted: ${preset.name}`));
  }, [activePresetId, presets, showToast, t]);

  const persistWatchProfiles = useCallback((profiles: WatchProfile[]) => {
    const current = loadDesktopSettings();
    saveDesktopSettings({ ...current, watchProfiles: profiles, watchFolders: profiles.map((profile) => profile.inputFolder) });
    setWatchProfiles(profiles);
  }, []);

  const saveWatchProfile = useCallback(async () => {
    if (!nativeBridge) return;
    if (!watcherSettings.inputFolder) {
      showToast(t("请先选择要监测的文件夹", "Choose a folder to watch first"));
      return;
    }
    const id = selectedWatchProfileId || `watch-${uid()}`;
    const current = watchProfiles.find((profile) => profile.id === id);
    const profile: WatchProfile = {
      ...watcherSettings,
      id,
      name: watchProfileName.trim() || current?.name || watcherSettings.inputFolder.split(/[\\/]/).filter(Boolean).pop() || t("监控任务", "Watch task"),
      enabled: current?.enabled ?? true,
      inputFolders: [],
    };
    const next = [...watchProfiles.filter((item) => item.id !== id), profile];
    const active = next.filter((item) => item.enabled);
    const validation = await nativeBridge.validateWatcher({ ...profile, profiles: active.length ? active : [profile] });
    if (!validation.ok) { showToast(validation.error || t("监控规则无效", "Invalid watch rules")); return; }
    persistWatchProfiles(next);
    setSelectedWatchProfileId(id);
    setWatchProfileName(profile.name);
    if (active.length) {
      const result = await nativeBridge.startWatcher({ ...profile, profiles: active }, !current);
      if (!result.ok) { showToast(result.error || t("无法启动文件夹监测", "Could not start folder watching")); return; }
    }
    showToast(t("监控任务已保存并启用", "Watch task saved and enabled"));
  }, [nativeBridge, persistWatchProfiles, selectedWatchProfileId, showToast, t, watchProfileName, watchProfiles, watcherSettings]);

  const selectWatchProfile = useCallback((profile: WatchProfile) => {
    setSelectedWatchProfileId(profile.id);
    setWatchProfileName(profile.name);
    setWatcherSettings({ ...DEFAULT_WATCHER_SETTINGS, ...profile });
  }, []);

  const createWatchProfile = useCallback(() => {
    setSelectedWatchProfileId(null);
    setWatchProfileName("");
    setWatcherSettings({ ...DEFAULT_WATCHER_SETTINGS });
  }, []);

  const createMonitorFromTool = useCallback(async (patch: Partial<WatcherSettings>, suggestedName: string) => {
    if (!nativeBridge) return t("此功能需要桌面客户端", "This feature requires the desktop app");
    try {
      const inputFolder = patch.inputFolder || await nativeBridge.selectFolder("input");
      if (!inputFolder) return t("已取消创建监控任务", "Watch task creation cancelled");
      const folderName = inputFolder.split(/[\\/]/).filter(Boolean).pop() || t("文件夹", "Folder");
      const profile: WatchProfile = {
        ...DEFAULT_WATCHER_SETTINGS,
        ...patch,
        id: `watch-${uid()}`,
        name: `${suggestedName} · ${folderName}`,
        enabled: true,
        inputFolder,
        inputFolders: [],
      };
      const next = [...watchProfiles, profile];
      const active = next.filter((item) => item.enabled);
      const validation = await nativeBridge.validateWatcher({ ...profile, profiles: active });
      if (!validation.ok) return validation.error || t("监控规则无效", "Invalid watch rules");
      const result = await nativeBridge.startWatcher({ ...profile, profiles: active }, true);
      if (!result.ok) return result.error || t("无法启动文件夹监测", "Could not start folder watching");
      persistWatchProfiles(next);
      setSelectedWatchProfileId(profile.id);
      setWatchProfileName(profile.name);
      setWatcherSettings(profile);
      return t(`监控任务“${profile.name}”已开始；可在设置中显示“文件夹监测”进行管理`, `Watch task “${profile.name}” is running; show Folder Watch in Settings to manage it`);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [nativeBridge, persistWatchProfiles, t, watchProfiles]);

  const toggleWatchProfile = useCallback(async (profile: WatchProfile) => {
    if (!nativeBridge) return;
    const next = watchProfiles.map((item) => item.id === profile.id ? { ...item, enabled: !item.enabled } : item);
    const active = next.filter((item) => item.enabled);
    if (active.length) {
      const validation = await nativeBridge.validateWatcher({ ...active[0], profiles: active });
      if (!validation.ok) { showToast(validation.error || t("监控规则无效", "Invalid watch rules")); return; }
    }
    persistWatchProfiles(next);
    if (active.length) await nativeBridge.startWatcher({ ...active[0], profiles: active });
    else await nativeBridge.stopWatcher();
  }, [nativeBridge, persistWatchProfiles, showToast, t, watchProfiles]);

  const removeWatchProfile = useCallback(async (profile: WatchProfile) => {
    if (!nativeBridge) return;
    const next = watchProfiles.filter((item) => item.id !== profile.id);
    persistWatchProfiles(next);
    const active = next.filter((item) => item.enabled);
    if (active.length) await nativeBridge.startWatcher({ ...active[0], profiles: active });
    else await nativeBridge.stopWatcher();
    if (selectedWatchProfileId === profile.id) createWatchProfile();
  }, [createWatchProfile, nativeBridge, persistWatchProfiles, selectedWatchProfileId, watchProfiles]);

  useEffect(() => {
    if (!pendingTrayAction) return;
    const action = pendingTrayAction;
    setPendingTrayAction(null);
    if (action === "check_updates") {
      void checkForUpdates(true);
      return;
    }
    if (action === "preferences") {
      void nativeBridge?.showPreferencesWindow();
      return;
    }
    if (action === "watcher_settings") {
      setView("watcher");
      return;
    }
    if (action === "gallery") {
      setView("gallery");
      return;
    }
    if (action.startsWith("theme_")) {
      const theme = action.replace("theme_", "") as ThemeMode;
      setDesktopPreferences((current) => ({ ...current, theme }));
      return;
    }
    if (action.startsWith("density_")) {
      const density = action.replace("density_", "") as UiDensity;
      setDesktopPreferences((current) => ({ ...current, density }));
      return;
    }
    if (action === "toggle_minimize_to_tray") {
      setDesktopPreferences((current) => ({ ...current, minimizeToTray: !current.minimizeToTray }));
      return;
    }
    const presetId = action.startsWith("preset_") ? action.replace("preset_", "") : "";
    if (presetId === "last") {
      showToast(t("已保留上次使用的压缩参数", "Restored the last-used compression settings"));
      return;
    }
    const preset = presets.find((candidate) => candidate.id === presetId);
    if (preset) applyPreset(preset);
  }, [applyPreset, checkForUpdates, nativeBridge, pendingTrayAction, presets, showToast, t]);

  const onDrop = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length) {
      if (!nativeBridge && (view === "convert" || view === "resize")) void addBrowserToolFiles(files);
      else void runImport((onProgress) => addFiles(files, onProgress));
    }
  }, [addFiles, addBrowserToolFiles, nativeBridge, runImport, view]);

  const onFilesSelected = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length) {
      if (!nativeBridge && (view === "convert" || view === "resize")) void addBrowserToolFiles(files);
      else void runImport((onProgress) => addFiles(files, onProgress));
    }
  }, [addFiles, addBrowserToolFiles, nativeBridge, runImport, view]);

  const onFolderFilesSelected = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length) {
      if (!nativeBridge && (view === "convert" || view === "resize")) void addBrowserToolFiles(files);
      else void runImport((onProgress) => addFiles(files, onProgress));
    }
  }, [addFiles, addBrowserToolFiles, nativeBridge, runImport, view]);

  const importPlugin = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      let name = file.name.replace(/\.(html?|js|json)$/i, "");
      let source = raw;
      if (file.name.toLowerCase().endsWith(".js")) source = jsPluginDocument(raw);
      if (file.name.toLowerCase().endsWith(".json")) {
        const manifest = JSON.parse(raw) as { name?: string; nameZh?: string; nameEn?: string; html?: string; script?: string; url?: string };
        name = manifest.name || manifest.nameZh || name;
        const plugin: WorkspacePlugin = { id: `custom-${Date.now()}`, nameZh: manifest.nameZh || name, nameEn: manifest.nameEn || manifest.name || name, kind: manifest.url ? "url" : "html", enabled: true, source: manifest.html || (manifest.script ? jsPluginDocument(manifest.script) : undefined), url: manifest.url };
        setWorkspacePlugins((current) => [...current, plugin]); setView(`plugin:${plugin.id}`); return;
      }
      const plugin: WorkspacePlugin = { id: `custom-${Date.now()}`, nameZh: name, nameEn: name, kind: "html", enabled: true, source };
      setWorkspacePlugins((current) => [...current, plugin]); setView(`plugin:${plugin.id}`);
    } catch (error) { showToast(error instanceof Error ? error.message : String(error)); }
  }, [showToast]);

  const addUrlPlugin = useCallback(async () => {
    try {
      const url = new URL(pluginUrl);
      if (!/^https?:$/.test(url.protocol)) throw new Error(t("只支持 HTTP(S) 插件地址", "Only HTTP(S) plugin URLs are supported"));
      const source = await loadPluginText(url.toString(), nativeBridge);
      const documentTitle = new DOMParser().parseFromString(source, "text/html").title.trim();
      const name = pluginName.trim() || documentTitle || url.hostname;
      const id = `url-${Date.now()}`;
      const plugin: WorkspacePlugin = { id, nameZh: name, nameEn: name, kind: "url", enabled: true, source, url: url.toString() };
      setWorkspacePlugins((current) => [...current, plugin]); setView(`plugin:${id}`);
      setPluginName("");
    } catch (error) { showToast(error instanceof Error ? error.message : String(error)); }
  }, [nativeBridge, pluginName, pluginUrl, showToast, t]);

  const addDemo = useCallback(async () => addFiles([await createDemoFile()]), [addFiles]);

  const finishedResult = selected?.status === "done" && selected.outputBytes != null ? selected : null;
  const targetKb = vectorOutput ? 0 : settings.targetSizeKb;
  const targetMissed = Boolean(!selectedIsVideo && finishedResult && targetKb > 0 && selectedMetrics.output > targetKb * 1000);
  const resultDetails = finishedResult ? (
    selectedIsVideo ? [
      finishedResult.outputWidth && finishedResult.outputHeight ? `${finishedResult.outputWidth} × ${finishedResult.outputHeight} px` : "",
      finishedResult.durationSecs ? formatDuration(finishedResult.durationSecs) : "",
      finishedResult.encoderUsed || "",
      finishedResult.keptOriginal ? t("已保留原视频", "Original kept") : "",
    ].filter(Boolean).join(" · ") : [
      finishedResult.outputWidth && finishedResult.outputHeight ? `${finishedResult.outputWidth} × ${finishedResult.outputHeight} px` : "",
      apngOutput ? "APNG" : finishedResult.keptOriginal ? t("已保留原图", "Original kept") : "",
      targetKb > 0 ? `${targetMissed ? ">" : "≤"} ${targetKb} KB` : "",
    ].filter(Boolean).join(" · ")
  ) : "";
  const videoItemCount = items.filter((item) => item.mediaKind === "video").length;
  const imageItemCount = items.length - videoItemCount;
  const queueSummaryLabel = !items.length
    ? t("等待导入", "Ready to import")
    : videoItemCount === 0
      ? t(`${items.length} 张图片`, `${items.length} ${items.length === 1 ? "image" : "images"}`)
      : imageItemCount === 0
        ? t(`${videoItemCount} 个视频`, `${videoItemCount} ${videoItemCount === 1 ? "video" : "videos"}`)
        : t(`${imageItemCount} 图 · ${videoItemCount} 视频`, `${imageItemCount} img · ${videoItemCount} vid`);
  const videoPreviewTab: "original" | "result" = selectedIsVideo && previewMode !== "original" && Boolean(selected?.outputPath) ? "result" : "original";
  const activeVideoPath = selectedIsVideo
    ? (videoPreviewTab === "result" && selected?.outputPath ? selected.outputPath : selected?.sourcePath)
    : undefined;
  const activeVideoUrl = selectedIsVideo
    ? (videoPreviewTab === "result" && selected?.outputPath ? selected.outputVideoUrl : selected?.videoPreviewUrl)
    : undefined;
  const activeVideoPoster = selectedIsVideo
    ? (videoPreviewTab === "result" ? (selected?.thumbnailUrl || selected?.sourceUrl) : selected?.sourceUrl)
    : undefined;
  const activeVideoIsGif = Boolean(videoPreviewTab === "result" && selected?.outputPath && /\.gif$/i.test(selected.outputPath));
  const hasActiveVideoEncode = useMemo(() => items.some((item) => item.mediaKind === "video" && item.status === "processing"), [items]);
  const currentVideoConfigKey = useMemo(() => JSON.stringify(normalizeVideoPreset(videoSettings)), [videoSettings]);
  const selectedVideoSettingsStale = Boolean(
    selectedIsVideo
    && selected?.status === "done"
    && selected.videoConfigKey
    && selected.videoConfigKey !== currentVideoConfigKey,
  );

  return (
    <main
      className={`app-shell ${interfaceStyle === "studio" ? "studio-shell" : "classic-shell"} ${nativeBridge ? "desktop-app" : "web-app"} ${standalonePreferences ? "preferences-window" : ""}`}
      onDragEnter={(event) => { if(event.dataTransfer.types.includes("Files")){event.preventDefault();setDragging(true);} }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={onDrop}
    >
      <input ref={fileInputRef} className="visually-hidden" type="file" accept={IMAGE_INPUT_ACCEPT} multiple onChange={onFilesSelected} />
      <input ref={(node) => { folderInputRef.current = node; node?.setAttribute("webkitdirectory", ""); }} className="visually-hidden" type="file" accept={IMAGE_INPUT_ACCEPT} multiple onChange={onFolderFilesSelected} />
      <input ref={fontInputRef} className="visually-hidden" type="file" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" onChange={onFontSelected} />
      <input ref={watermarkImageInputRef} className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" onChange={onWatermarkImageSelected} />
      <input ref={pluginInputRef} className="visually-hidden" type="file" accept=".html,.htm,.js,.json,text/html,text/javascript,application/json" onChange={importPlugin} />

      <header className="topbar">
        <div className="brand">
          <button className="brand-home" type="button" onClick={() => standalonePreferences ? void nativeBridge?.hideCurrentWindow() : setView("workspace")}>
            <span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
            <span><strong>PicLite</strong><small>{desktopPreferences.language === "zh" ? "图轻" : "Image Optimiser"}</small></span>
          </button>
          {nativeBridge && <button className="brand-version" type="button" title={t("检查更新并显示结果", "Check for updates and show the result")} aria-label={t(`当前版本 ${APP_VERSION}，检查更新`, `Version ${APP_VERSION}; check for updates`)} disabled={checkingUpdate} onClick={() => void checkForUpdates(true)}>v{APP_VERSION}</button>}
        </div>
        {standalonePreferences ? <div className="standalone-window-title"><span className="eyebrow">PREFERENCES</span><strong>{t("应用设置", "Preferences")}</strong></div> : <ToolNavigation language={desktopPreferences.language} items={[
          { id:"workspace", label:t("工作台", "Workspace"), active:view==="workspace", select:()=>setView("workspace") },
          { id:"banner", label:t("封面制作", "Cover maker"), active:view==="banner", select:()=>setView("banner") },
          ...workspacePlugins.map(plugin=>{
            const destination=(plugin.kind==="builtin"?plugin.id:`plugin:${plugin.id}`) as ViewName;
            const shortZh:Record<string,string>={rename:"批量命名",resize:"尺寸与扩图",convert:"格式转换",watcher:"文件夹监测",gallery:"图库"};
            const shortEn:Record<string,string>={rename:"Rename",resize:"Resize",convert:"Convert",watcher:"Folder watch",gallery:"Library"};
            const label=desktopPreferences.language==="zh"?(!nativeBridge&&plugin.id==="resize"?pluginLabel(plugin):(shortZh[plugin.id]||plugin.nameZh)):(shortEn[plugin.id]||plugin.nameEn);
            return {id:plugin.id,visible:plugin.enabled&&availableWorkspacePlugins.includes(plugin),label,active:view===destination,live:plugin.id==="watcher"&&watcherActive,select:()=>setView(destination)};
          }),
        ]} />}
        <div className="topbar-actions">
          {standalonePreferences ? <IconButton label={t("关闭设置窗口", "Close preferences")} symbol="×" onClick={() => void nativeBridge?.hideCurrentWindow()} /> : <>{!nativeBridge && <span className="privacy-badge"><i /> {t("本地处理，图片不上传", "Local processing")}</span>}<span className="topbar-quick-controls">{!nativeBridge && <button type="button" className="settings-entry-button" title={t("打开设置", "Open settings")} aria-label={t("打开设置", "Open settings")} onClick={() => { setPreferenceSection("general"); setView("preferences"); }}><HeaderIcon name="gear" /></button>}{nativeBridge && <button type="button" className="sponsor-entry-button" title={t("赞助支持", "Support PicLite")} aria-label={t("打开赞助支持", "Open support options")} onClick={() => void nativeBridge.showPreferencesWindow("sponsor")}><HeaderIcon name="heart" /></button>}{nativeBridge && <button type="button" className="settings-entry-button" title={t("打开设置", "Open settings")} aria-label={t("打开设置", "Open settings")} onClick={() => void nativeBridge.showPreferencesWindow("general")}><HeaderIcon name="gear" /></button>}{nativeBridge && <button type="button" className="floating-entry-button" title={t("打开悬浮压缩窗", "Open floating optimiser")} aria-label={t("打开悬浮压缩窗", "Open floating optimiser")} onClick={() => void nativeBridge.showDropzoneWindow()}><HeaderIcon name="floating" /></button>}<AppearanceMenu language={desktopPreferences.language} theme={desktopPreferences.theme} onTheme={theme=>setDesktopPreferences(current=>({...current,theme}))} layout={interfaceStyle} onLayout={setInterfaceStyle} palette={desktopPreferences.colorTheme} onPalette={colorTheme=>setDesktopPreferences(current=>({...current,colorTheme}))}/><button className="language-entry-button" type="button" title={t("切换中文 / English", "Switch Chinese / English")} aria-label={t("切换语言", "Switch language")} onClick={toggleHeaderLanguage}>{desktopPreferences.language === "zh" ? "EN" : "中"}</button></span></>}
        </div>
      </header>

      {!standalonePreferences && <AnnouncementCard language={desktopPreferences.language} openExternal={nativeBridge ? openAnnouncementLink : undefined} />}

      {!nativeBridge && downloadGuideVisible && view === "workspace" && <aside className="desktop-download-guide" aria-label={t("PicLite 桌面端下载引导", "Download PicLite for desktop")}>
        <span className="download-mark brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
        <span><strong>{t("桌面端可以监测文件夹和剪贴板", "Watch folders and the clipboard on desktop")}</strong><small>{t("已识别当前系统，可在本机后台自动压缩图片。", "PicLite can optimise images automatically in the background on this device.")}</small></span>
        <button className="download-guide-primary" type="button" onClick={() => openReleasePage()}>{browserDownloadLabel(desktopPreferences.language, browserPlatform)}</button>
        <button className="download-guide-close" type="button" aria-label={t("关闭桌面端下载引导", "Dismiss desktop download guide")} onClick={dismissDownloadGuide}>×</button>
      </aside>}

      {nativeBridge && updateInfo?.available && <aside className="update-notice" role="status">
        <span>↑</span><p><strong>{t(`PicLite ${updateInfo.latestVersion} 已发布`, `PicLite ${updateInfo.latestVersion} is available`)}</strong><small>{t(`当前版本 ${APP_VERSION}，建议更新后继续使用。`, `You are using ${APP_VERSION}. Update to get the latest fixes.`)}</small></p>
        <UpdateButton key={updateInfo.latestVersion} api={nativeBridge} info={updateInfo} t={t} onError={showToast} />
        <button className="update-notice-close" type="button" aria-label={t("暂时关闭更新提醒", "Dismiss update notice")} onClick={() => setUpdateInfo(null)}>×</button>
      </aside>}

      {view === "workspace" ? (
        <section className="workspace" aria-label={t("图片压缩工作台", "Image compression workspace")}>
          <aside className="queue-panel">
            <div className="panel-heading">
              <div><span className="eyebrow">{t("任务队列", "QUEUE")}</span><strong>{importProgress ? (importProgress.total ? t(`正在导入 ${importProgress.current} / ${importProgress.total}`, `Importing ${importProgress.current} / ${importProgress.total}`) : (nativeBridge ? t("正在扫描媒体…", "Scanning media…") : t("正在扫描图片…", "Scanning images…"))) : queueSummaryLabel}</strong></div>
              {items.length > 0 && <button className="text-button" type="button" onClick={clearAll}>{t("清空", "Clear")}</button>}
            </div>

            <div className="queue-body">
              <div className={`import-actions ${nativeBridge ? "has-video" : ""}`}>
                <button className="import-button" type="button" disabled={Boolean(importProgress)} onClick={importImages}><span aria-hidden="true">＋</span> {t("添加图片", "Add images")}</button>
                <button className="folder-import-button" type="button" disabled={Boolean(importProgress)} onClick={importImageFolder}><span aria-hidden="true">▱</span> {t("导入文件夹", "Import folder")}</button>
                {nativeBridge && <button className="video-import-button" type="button" disabled={Boolean(importProgress)} onClick={() => void importVideos()}><span aria-hidden="true">▶</span> {t("添加视频", "Add video")}</button>}
              </div>

              <div className="queue-list">
                {items.length === 0 ? (
                  <div className="queue-empty">
                    <div className="empty-stack" aria-hidden="true"><i /><i /><i /></div>
                    <strong>{t("队列还是空的", "Your queue is empty")}</strong>
                    <p>{nativeBridge ? t("拖入图片或视频、导入文件夹，或从剪贴板粘贴", "Drop images or videos, import a folder, or paste from the clipboard") : t("拖入图片、导入文件夹，或从剪贴板粘贴", "Drop images, import a folder, or paste from the clipboard")}</p>
                    <button type="button" onClick={addDemo}>{t("载入演示图片", "Load a sample image")}</button>
                  </div>
                ) : items.map((item) => {
                  const isVideo = item.mediaKind === "video";
                  const progressPct = item.videoProgress ? Math.max(0, Math.min(100, Math.round(item.videoProgress.percent))) : 0;
                  return (
                    <button className={`queue-item ${selected?.id === item.id ? "selected" : ""} ${isVideo ? "is-video" : ""}`} type="button" key={item.id} onClick={() => setSelectedId(item.id)}>
                      {isVideo ? (
                        <span className="queue-video-thumb">
                          <img src={item.sourceUrl} alt="" />
                          <span className="queue-video-badge">▶ {formatDuration(item.durationSecs || 0)}</span>
                        </span>
                      ) : <img src={item.sourceUrl} alt="" />}
                      <span className="queue-copy">
                        <strong>{item.name}</strong>
                        <small>
                          {isVideo
                            ? `${item.width && item.height ? `${item.width} × ${item.height} · ` : ""}${formatDuration(item.durationSecs || 0)} · ${formatBytes(item.originalBytes)}`
                            : `${item.width} × ${item.height} · ${formatBytes(item.originalBytes)}`}
                        </small>
                        <span className={`item-status ${item.status}`}>
                          {isVideo ? (
                            <>
                              {item.status === "processing" && (
                                <span className="queue-video-progress-wrap">
                                  <span className="queue-video-progress-row">
                                    <span>{workbenchVideoProgressText(t, item.videoProgress)}</span>
                                    <span
                                      className="queue-cancel-video"
                                      role="button"
                                      tabIndex={0}
                                      onClick={(event) => { event.stopPropagation(); cancelVideoItem(item); }}
                                      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); cancelVideoItem(item); } }}
                                    >{t("取消", "Cancel")}</span>
                                  </span>
                                  <span className="queue-video-bar"><i style={{ width: `${Math.max(5, progressPct)}%` }} /></span>
                                </span>
                              )}
                              {item.status === "ready" && t("等待压缩", "Ready")}
                              {item.status === "error" && (item.error || t("处理失败", "Failed"))}
                              {item.status === "done" && <><b className={savedPercent(item.originalBytes, item.outputBytes) < 0 ? "larger" : ""}>{sizeChangeLabel(item.originalBytes, item.outputBytes)}</b> {item.keptOriginal ? t("已保留原视频", "Original kept") : formatBytes(item.outputBytes)}</>}
                            </>
                          ) : (
                            <>
                              {item.status === "processing" && t("正在实时试压…", "Testing…")}
                              {item.status === "ready" && t("等待实时试压", "Waiting")}
                              {item.status === "error" && (item.error || t("处理失败", "Failed"))}
                              {item.status === "done" && <><b className={savedPercent(item.originalBytes, item.outputBytes) < 0 ? "larger" : ""}>{sizeChangeLabel(item.originalBytes, item.outputBytes)}</b> {item.keptOriginal ? t("已保留原图", "Original kept") : formatBytes(item.outputBytes)}</>}
                            </>
                          )}
                        </span>
                      </span>
                      <span className="remove-item" role="button" aria-label={t(`移除 ${item.name}`, `Remove ${item.name}`)} onClick={(event) => { event.stopPropagation(); removeItem(item.id); }}>×</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="queue-footer">
              <button className="paste-button" type="button" title={t("也可通过粘贴快捷键导入", "You can also use your paste shortcut")} onClick={importFromClipboard}><span aria-hidden="true">⌘</span> {t("从剪贴板粘贴", "Paste clipboard")}</button>
            </div>
          </aside>

          <section className="preview-panel">
            <div className="preview-toolbar">
              <div><span className="eyebrow">{selectedIsVideo ? t("视频预览", "VIDEO PREVIEW") : t("画质对比", "VISUAL COMPARISON")}</span><strong>{selected?.name || t("导入一张图片开始", "Import an image to start")}</strong></div>
              {selected && (selectedIsVideo ? <>
                <div className="preview-mode-tabs" aria-label={t("视频预览切换", "Video preview source")}>
                  <button className={videoPreviewTab === "original" ? "active" : ""} type="button" onClick={() => setPreviewMode("original")}>{t("原视频", "Original")}</button>
                  <button className={videoPreviewTab === "result" ? "active" : ""} type="button" disabled={!selected.outputPath} onClick={() => setPreviewMode("result")}>{t("压缩结果", "Result")}</button>
                </div>
                <div className="preview-tools">
                  <button className="copy-result-button" type="button" disabled={!selected.outputPath} title={t("复制压缩视频文件", "Copy compressed video file")} aria-label={t("复制压缩视频文件", "Copy compressed video file")} onClick={() => void copySelectedResult()}>⧉</button>
                  {nativeBridge && activeVideoPath && <button className="copy-result-button" type="button" title={t("在文件夹中显示", "Show in folder")} aria-label={t("在文件夹中显示", "Show in folder")} onClick={() => void nativeBridge.revealPath(activeVideoPath)}>⌑</button>}
                  {nativeBridge && activeVideoPath && <button className="copy-result-button" type="button" title={t("用系统播放器打开", "Open in system player")} aria-label={t("用系统播放器打开", "Open in system player")} onClick={() => void nativeBridge.openImage(activeVideoPath)}>▶</button>}
                </div>
              </> : <>
                <div className="preview-mode-tabs" aria-label={t("预览方式", "Preview mode")}>
                  <button className={previewMode === "compare" ? "active" : ""} type="button" onClick={() => setPreviewMode("compare")}>{t("对比", "Compare")}</button>
                  <button className={previewMode === "original" ? "active" : ""} type="button" onClick={() => setPreviewMode("original")}>{t("原图", "Original")}</button>
                  <button className={previewMode === "result" ? "active" : ""} type="button" onClick={() => setPreviewMode("result")}>{t("结果", "Result")}</button>
                </div>
                <div className="preview-tools">
                  <button type="button" aria-label={t("缩小预览", "Zoom out")} onClick={() => setZoom(previewZoom / 1.25)}>−</button>
                  <button className="zoom-readout" type="button" aria-label={t("切换 1:1 实际像素", "View at actual pixels")} title={t("按实际像素查看", "View actual pixels")} onClick={() => { setPreviewFit(false); setPreviewZoom(100); setPreviewPan({ x: 0, y: 0 }); }}>{previewFit ? t("适应", "Fit") : `${previewZoom}%`}</button>
                  <button type="button" aria-label={t("放大预览", "Zoom in")} onClick={() => setZoom(previewZoom * 1.25)}>＋</button>
                  <button className="fit-button" type="button" onClick={() => { setPreviewFit(true); setPreviewZoom(100); setPreviewPan({ x: 0, y: 0 }); }}>{t("适应", "Fit")}</button>
                  <button className="copy-result-button" type="button" disabled={!selected.outputBlob} title={t("复制结果图", "Copy result")} aria-label={t("复制结果图", "Copy result")} onClick={() => void copySelectedResult()}>⧉</button>
                  {nativeBridge && <button className="copy-result-button" type="button" disabled={!selected.outputBlob || uploadingId === selected.id} title={t("上传并复制图片链接", "Upload and copy image URL")} aria-label={t("上传并复制图片链接", "Upload and copy image URL")} onClick={() => void uploadSelectedResult()}>{uploadingId === selected.id ? "···" : "⇧"}</button>}
                </div>
              </>)}
            </div>

            <div
              className={`preview-stage ${selectedIsVideo ? "is-video-stage" : ""} ${previewDragRef.current ? "is-panning" : ""}`}
              onPointerDown={selectedIsVideo ? undefined : startPreviewPan}
              onPointerMove={selectedIsVideo ? undefined : movePreviewPan}
              onPointerUp={selectedIsVideo ? undefined : stopPreviewPan}
              onPointerCancel={selectedIsVideo ? undefined : stopPreviewPan}
              onWheel={selectedIsVideo ? undefined : zoomPreviewWithWheel}
            >
              {selected ? (
                selectedIsVideo ? (
                  <div className="video-preview-canvas" aria-label={videoPreviewTab === "original" ? t("原视频预览", "Original video preview") : t("压缩结果视频预览", "Compressed video preview")}>
                    {activeVideoUrl && !videoPlaybackFallback ? (
                      activeVideoIsGif ? (
                        <img className="video-player" src={activeVideoUrl} alt={selected.name} onError={() => setVideoPlaybackFallback(true)} />
                      ) : (
                        <video
                          key={activeVideoUrl}
                          className="video-player"
                          src={activeVideoUrl}
                          poster={activeVideoPoster}
                          controls
                          muted
                          loop
                          playsInline
                          onError={() => setVideoPlaybackFallback(true)}
                        />
                      )
                    ) : (
                      <div className="video-fallback-preview">
                        <img src={activeVideoPoster} alt={selected.name} />
                        <div className="video-fallback-caption">
                          <strong>{selected.name}</strong>
                          <small>{(videoPreviewTab === "result" ? [
                            selected.outputWidth && selected.outputHeight ? `${selected.outputWidth} × ${selected.outputHeight}` : "",
                            selected.durationSecs ? formatDuration(selected.durationSecs) : "",
                            selected.encoderUsed || selected.videoFormatUsed?.toUpperCase() || "",
                          ] : [
                            selected.width && selected.height ? `${selected.width} × ${selected.height}` : "",
                            selected.durationSecs ? formatDuration(selected.durationSecs) : "",
                            selected.videoCodec ? selected.videoCodec.toUpperCase() : "",
                            selected.fps ? `${Math.round(selected.fps)} fps` : "",
                          ]).filter(Boolean).join(" · ")}</small>
                          {nativeBridge && activeVideoPath && (
                            <button type="button" className="video-open-player-button" onClick={() => void nativeBridge.openImage(activeVideoPath)}>▶ {t("用系统播放器打开", "Open in system player")}</button>
                          )}
                        </div>
                      </div>
                    )}
                    <span className="compare-label before-label">
                      {videoPreviewTab === "original" ? t("原视频", "Original") : t("压缩结果", "Result")} · {videoPreviewTab === "original" ? formatBytes(selected.originalBytes) : formatBytes(selected.outputBytes)}
                    </span>
                    <span className="compare-label after-label">
                      {[
                        (videoPreviewTab === "result" ? selected.outputWidth : selected.width) && (videoPreviewTab === "result" ? selected.outputHeight : selected.height)
                          ? `${videoPreviewTab === "result" ? selected.outputWidth : selected.width} × ${videoPreviewTab === "result" ? selected.outputHeight : selected.height}`
                          : "",
                        selected.durationSecs ? formatDuration(selected.durationSecs) : "",
                        videoPreviewTab === "result" && selected.encoderUsed ? selected.encoderUsed : selected.videoCodec?.toUpperCase() || "",
                      ].filter(Boolean).join(" · ")}
                    </span>
                    {selected.status === "processing" && (
                      <div className="processing-overlay video-processing-overlay">
                        <i />
                        <strong>{workbenchVideoProgressText(t, selected.videoProgress)}</strong>
                        <div className="video-stage-progress-track">
                          <span style={{ width: `${Math.max(5, Math.min(100, Math.round(selected.videoProgress?.percent || 0)))}%` }} />
                        </div>
                        <button type="button" className="video-stage-cancel" onClick={() => cancelVideoItem(selected)}>{t("取消编码", "Cancel encoding")}</button>
                      </div>
                    )}
                  </div>
                ) : previewMode === "compare" ? (
                    <div ref={compareRef} className="compare-canvas" aria-label={t("拖动中线查看压缩前后对比", "Drag the divider to compare before and after")}>
                      <div className={`preview-pan-layer ${previewFit ? "fit" : "actual"}`} style={{ transform: `translate3d(${previewPan.x}px, ${previewPan.y}px, 0) scale(${previewZoom / 100})` }}>
                        <img className="compare-after" src={selected.outputUrl || selected.sourceUrl} alt={t("优化后预览", "Optimised preview")} />
                        <div className="compare-before" style={{ clipPath: `inset(0 ${100 - compare}% 0 0)` }}><img src={selected.sourceUrl} alt={t("原图预览", "Original preview")} /></div>
                        <div
                          className="compare-handle"
                          style={{ left: `${compare}%` }}
                          onPointerDown={(event) => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); handleComparePointer(event); }}
                          onPointerMove={(event) => { event.stopPropagation(); if (event.currentTarget.hasPointerCapture(event.pointerId)) handleComparePointer(event); }}
                        ><span>‹ ›</span></div>
                      </div>
                      <span className="compare-label before-label">{t("原图", "Original")} · {formatBytes(selected.originalBytes)}</span>
                      <span className="compare-label after-label">{t("实时结果", "Live result")} · {selected.outputBytes ? formatBytes(selected.outputBytes) : t("计算中", "Calculating")}{vectorOutput && selected.outputWidth && <> · {selected.outputWidth} × {selected.outputHeight}</>}</span>
                    {selected.outputWidth && (selected.outputWidth !== selected.width || selected.outputHeight !== selected.height) && <div className="preview-scale-note">{t("对比模式会对齐显示尺寸；切到“结果”查看缩小后的真实比例", "Compare aligns both images; switch to Result to inspect the true scaled size")}</div>}
                    {selected.status === "processing" && <div className="processing-overlay"><i /><strong>{t("正在计算真实输出体积", "Calculating actual output size")}</strong></div>}
                  </div>
                ) : (
                  <div className="image-inspector" aria-label={previewMode === "original" ? t("原图预览", "Original preview") : t("结果预览", "Result preview")}>
                    <div className={`actual-image-layer ${previewFit ? "fit" : "actual"}`} style={{ transform: `translate3d(${previewPan.x}px, ${previewPan.y}px, 0) scale(${previewZoom / 100})` }}>
                      <img
                        src={previewMode === "original" ? selected.sourceUrl : selected.outputUrl || selected.sourceUrl}
                        alt={previewMode === "original" ? t("原图预览", "Original preview") : t("优化结果预览", "Optimised result preview")}
                        style={previewFit ? undefined : {
                          width: `${previewMode === "original" ? selected.width : selected.outputWidth || selected.width}px`,
                          height: `${previewMode === "original" ? selected.height : selected.outputHeight || selected.height}px`,
                        }}
                      />
                    </div>
                    <span className="actual-size-badge">{previewMode === "original" ? t("原图", "Original") : t("结果", "Result")} · {previewMode === "original" ? `${selected.width} × ${selected.height}` : `${selected.outputWidth || selected.width} × ${selected.outputHeight || selected.height}`} px</span>
                    {!previewFit && previewZoom === 100 && <span className="pixel-badge">{t("1:1 · 一个图像像素对应一个屏幕像素", "1:1 · one image pixel per screen pixel")}</span>}
                    {selected.status === "processing" && <div className="processing-overlay"><i /><strong>{t("正在计算真实输出体积", "Calculating actual output size")}</strong></div>}
                  </div>
                )
              ) : interfaceStyle === "studio" ? (
                <StudioWelcome language={desktopPreferences.language} choose={importImages} sample={() => void addDemo()} />
              ) : (
                <button className="hero-dropzone" type="button" onClick={importImages}>
                  <span className="drop-visual" aria-hidden="true"><i className="drop-card one" /><i className="drop-card two" /><i className="drop-card three" /><b>＋</b></span>
                  <span className="hero-copy"><span className="hero-kicker">DROP · PASTE · COMPRESS</span><strong>{t("把图片放轻一点", "Make images lighter")}</strong><p>{nativeBridge ? t("拖入图片或视频，或从左侧选择文件或文件夹", "Drop images or videos, or choose files or a folder on the left") : t("拖入图片，或从左侧选择图片或文件夹", "Drop images, or choose images or a folder on the left")}</p></span>
                  <span className="supported-formats">{nativeBridge ? "JPG  PNG  WebP  GIF  SVG  MP4  MOV  WebM" : "SVG  JPG  PNG  WebP  GIF"}</span>
                </button>
              )}
            </div>

            <div className="result-strip">
              <div className="result-summary">
                <div className="result-metrics">
                  <div><span>{selectedIsVideo ? t("原视频", "Original") : t("原图", "Original")}</span><strong>{selected ? formatBytes(selectedMetrics.original) : "—"}</strong></div>
                  <span className="result-arrow" aria-hidden="true">→</span>
                  <div><span>{t("结果", "Result")}</span><strong>{selectedMetrics.hasOutput ? formatBytes(selectedMetrics.output) : "—"}</strong></div>
                  <div className={`savings-pill ${selectedMetrics.saved < 0 ? "larger" : ""}`}><span>{selectedMetrics.saved < 0 ? t("体积增加", "Larger") : t("节省", "Saved")}</span><strong>{selectedMetrics.hasOutput ? sizeChangeLabel(selectedMetrics.original, selectedMetrics.output) : "—"}</strong></div>
                </div>
                {resultDetails && <div className="result-details">
                  <span>{resultDetails}</span>
                  {apngOutput && targetMissed && <span className="result-size-warning">{t("保留全部帧，未达到目标体积", "All frames kept; size target not met")}</span>}
                </div>}
              </div>
              <WorkbenchFooterHint message={operationHint} />
              <div className="result-actions">
                <IconButton label={selectedIsVideo ? t("仅导出当前视频", "Export selected video") : t("仅导出当前图片", "Export selected image")} symbol="↓" disabled={!selected || exporting || processingAll || hasActiveVideoEncode || selected.status === "processing"} onClick={exportSelected} />
                <button className="export-button" type="button" disabled={!items.length || exporting || processingAll || hasActiveVideoEncode}
                  onMouseEnter={() => setOperationHint(t("在设置中提高并发，加快批量处理。", "Faster batches: Settings → Concurrency"))}
                  onMouseLeave={() => setOperationHint(null)}
                  onFocus={() => setOperationHint(t("在设置中提高并发，加快批量处理。", "Faster batches: Settings → Concurrency"))}
                  onBlur={() => setOperationHint(null)} onClick={exportAll}><span aria-hidden="true">↓</span> {exporting ? t("正在导出", "Exporting") : t("导出全部", "Export all")}</button>
              </div>
            </div>
          </section>

          <aside className="settings-panel">
            {selectedIsVideo && selected ? (
              <>
                <div className="panel-heading"><div><strong>{t("视频压缩", "Video compression")}</strong></div><button className="reset-button" type="button" onClick={() => { setVideoTargetSizeDraft(null); updateVideoSettings(DEFAULT_VIDEO_PRESET); }}>{t("重置", "Reset")}</button></div>

                <div className="settings-scroll-content">
                  <div className="setting-section quick-mode-section">
                    <label className="setting-label">{t("快速方案", "Quick modes")}</label>
                    <div className="mode-grid">
                      {([
                        ["lossless", t("无损优先", "Lossless"), "eye"],
                        ["balanced", t("智能平衡", "Balanced"), "sliders"],
                        ["smaller", t("更小体积", "Smaller"), "down15"],
                      ] as const).map(([modeValue, label, icon]) => (
                        <button
                          aria-pressed={videoSettings.mode === modeValue}
                          className={videoSettings.mode === modeValue ? "active" : ""}
                          type="button"
                          key={modeValue}
                          onClick={() => updateVideoSettings((current) => ({ ...current, mode: modeValue as VideoCompressMode, quality: videoModeQuality(modeValue) }))}
                        >
                          <span className="quick-mode-icon"><HeaderIcon name={icon} /></span><strong>{label}</strong>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="setting-section">
                    <label className="setting-label" htmlFor="video-output-format">{t("输出格式", "Output format")}</label>
                    <div className="select-wrap">
                      <select id="video-output-format" value={videoSettings.format} onChange={(event) => updateVideoSettings((current) => ({ ...current, format: event.target.value as VideoOutputFormat }))}>
                        <option value="keep">{t("自动 / 保持原格式", "Auto / Keep original")}</option>
                        <option value="mp4">MP4 (H.264 / H.265)</option>
                        <option value="webm">WebM (VP9)</option>
                        <option value="gif">GIF</option>
                      </select>
                    </div>
                  </div>

                  <div className="setting-section slider-section">
                    <div className="slider-heading"><label className="setting-label" htmlFor="video-quality-range">{t("画质", "Quality")}</label><output htmlFor="video-quality-range">{videoSettings.quality}%</output></div>
                    <input
                      id="video-quality-range"
                      className="compression-range"
                      type="range"
                      min="1"
                      max="100"
                      step="1"
                      value={videoSettings.quality}
                      style={{ "--range-progress": `${videoSettings.quality}%` } as CSSProperties}
                      onChange={(event) => updateVideoSettings((current) => ({ ...current, mode: "manual", quality: Number(event.target.value) }))}
                    />
                  </div>

                  <div className="setting-section target-size-section">
                    <div className="slider-heading"><label className="setting-label" htmlFor="video-target-size-input">{t("目标体积（MB）", "Target size (MB)")}</label></div>
                    <div className="target-size-presets" aria-label={t("视频目标大小预设", "Video target size presets")}>
                      {[0, 10, 25, 50].map((mb) => {
                        const label = mb ? `${mb} MB` : t("不限", "No limit");
                        const active = videoSettings.targetSizeMb === mb;
                        return <button aria-label={label} title={label} aria-pressed={active} className={active ? "active" : ""} type="button" key={mb} onClick={() => { setVideoTargetSizeDraft(null); updateVideoSettings((current) => ({ ...current, targetSizeMb: mb })); }}>{mb ? `${mb}` : t("不限", "∞")}</button>;
                      })}
                    </div>
                    <label className="target-size-custom" htmlFor="video-target-size-input"><span>{t("自定义上限", "Custom limit")}</span><input id="video-target-size-input" type="number" inputMode="decimal" min="0" max="10240" step="0.5" value={videoTargetSizeDraft ?? (videoSettings.targetSizeMb ? String(videoSettings.targetSizeMb) : "")} placeholder="—" onChange={(event) => {
                      const raw = event.target.value;
                      setVideoTargetSizeDraft(raw);
                      if (!raw.trim()) {
                        updateVideoSettings((current) => ({ ...current, targetSizeMb: 0 }));
                        return;
                      }
                      const parsed = Number(raw);
                      if (Number.isFinite(parsed) && parsed >= 0) {
                        updateVideoSettings((current) => ({ ...current, targetSizeMb: Math.min(10240, parsed) }));
                      }
                    }} onBlur={() => {
                      setVideoTargetSizeDraft(null);
                      if (videoSettings.targetSizeMb > 0 && videoSettings.targetSizeMb < 0.5) {
                        updateVideoSettings((current) => ({ ...current, targetSizeMb: 0.5 }));
                      }
                    }} /><b>MB</b></label>
                    {videoSettings.targetSizeMb > 0 && <p className="setting-hint">{t("将按时长自动计算码率并执行 2-pass 编码。", "Calculates bitrate from duration and uses 2-pass encoding.")}</p>}
                  </div>

                  <div className="setting-section slider-section">
                    <label className="setting-label" htmlFor="video-max-resolution">{t("最大分辨率", "Max resolution")}</label>
                    <div className="select-wrap">
                      <select
                        id="video-max-resolution"
                        value={videoResolutionOption(videoSettings.maxWidth, videoSettings.maxHeight)}
                        onChange={(event) => updateVideoSettings((current) => ({ ...current, ...videoResolutionDimensions(event.target.value) }))}
                      >
                        <option value="0">{t("不限制", "No limit")}</option>
                        <option value="2160">4K (3840 × 2160)</option>
                        <option value="1080">1080p (1920 × 1080)</option>
                        <option value="720">720p (1280 × 720)</option>
                        <option value="480">480p (854 × 480)</option>
                      </select>
                    </div>
                    <div className="slider-heading video-scale-heading"><label className="setting-label" htmlFor="video-scale-range">{t("等比例缩放", "Scale")}</label><output htmlFor="video-scale-range">{videoSettings.scale}%</output></div>
                    <input
                      id="video-scale-range"
                      className="compression-range scale-range"
                      type="range"
                      min="10"
                      max="100"
                      step="5"
                      value={videoSettings.scale}
                      style={{ "--range-progress": `${videoSettings.scale}%` } as CSSProperties}
                      onChange={(event) => updateVideoSettings((current) => ({ ...current, scale: Number(event.target.value) }))}
                    />
                    <div className="scale-presets video-scale-presets">
                      {[100, 75, 50, 25].map((scale) => <button aria-pressed={videoSettings.scale === scale} className={videoSettings.scale === scale ? "active" : ""} type="button" key={scale} onClick={() => updateVideoSettings((current) => ({ ...current, scale }))}>{scale}%</button>)}
                    </div>
                  </div>

                  <div className="setting-section">
                    <label className="setting-label" htmlFor="video-fps-cap">{t("帧率上限", "Frame rate cap")}</label>
                    <div className="select-wrap">
                      <select id="video-fps-cap" value={String(videoSettings.maxFps)} onChange={(event) => updateVideoSettings((current) => ({ ...current, maxFps: Number(event.target.value) || 0 }))}>
                        <option value="0">{t("保持原帧率", "Keep original")}</option>
                        <option value="60">60 fps</option>
                        <option value="30">30 fps</option>
                        <option value="24">24 fps</option>
                        <option value="15">15 fps</option>
                      </select>
                    </div>
                  </div>

                  <div className="setting-section">
                    <label className="setting-label">{t("音频", "Audio")}</label>
                    <div className="segmented-control" aria-label={t("视频音频模式", "Video audio mode")}>
                      {([
                        ["keep", t("保留", "Keep")],
                        ["compress", t("压缩", "Compress")],
                        ["mute", t("静音", "Mute")],
                      ] as const).map(([audioMode, label]) => (
                        <button
                          key={audioMode}
                          type="button"
                          className={videoSettings.audioMode === audioMode ? "active" : ""}
                          aria-pressed={videoSettings.audioMode === audioMode}
                          onClick={() => updateVideoSettings((current) => ({ ...current, audioMode: audioMode as VideoAudioMode }))}
                        >{label}</button>
                      ))}
                    </div>
                  </div>

                  <div className="setting-section compact">
                    <label className="check-row"><input type="checkbox" checked={videoSettings.hardwareAccel} onChange={(event) => updateVideoSettings((current) => ({ ...current, hardwareAccel: event.target.checked }))} /><strong>{t("硬件加速编码", "Hardware acceleration")}</strong></label>
                    <label className="check-row secondary-check"><input type="checkbox" checked={videoSettings.stripMetadata} onChange={(event) => updateVideoSettings((current) => ({ ...current, stripMetadata: event.target.checked }))} /><strong>{t("移除元数据", "Strip metadata")}</strong></label>
                    <label className="check-row secondary-check"><input type="checkbox" checked={videoSettings.preventLarger} onChange={(event) => updateVideoSettings((current) => ({ ...current, preventLarger: event.target.checked }))} /><strong>{t("常规压缩保留较小文件", "Prevent larger output")}</strong></label>
                  </div>

                  <div className="setting-section export-settings">
                    <label className="setting-label" htmlFor="video-export-mode">{t("导出位置", "Export location")}</label>
                    <div className="select-wrap"><select id="video-export-mode" value={exportMode === "download" ? "same-folder" : exportMode} onChange={(event) => { const mode = event.target.value as ExportMode; setExportMode(mode); if (nativeBridge && mode !== "download") setDesktopPreferences((current) => ({ ...current, exportMode: mode })); }}><option value="same-folder">{t("原文件夹重命名", "Rename in original folder")}</option><option value="fixed-folder">{t("固定文件夹", "Fixed folder")}</option><option value="overwrite">{t("覆盖源文件", "Replace original")}</option></select></div>
                    {exportMode !== "overwrite" && <label className="suffix-input">{t("文件名后缀", "Filename suffix")}<input value={exportSuffix} onChange={(event) => { const value = event.target.value; setExportSuffix(value); if (nativeBridge) setDesktopPreferences((current) => ({ ...current, exportSuffix: value })); }} placeholder="-piclite" /></label>}
                    {exportMode === "fixed-folder" && <button className="folder-picker-button" type="button" onClick={chooseExportFolder}><span>⌑</span><strong>{exportFolderName || t("选择固定文件夹", "Choose fixed folder")}</strong><b>{t("选择", "Choose")}</b></button>}
                    {exportMode === "overwrite" && <p className="setting-hint warning" role="note">{t("覆盖原视频不可撤销，请确认输出效果后再覆盖。", "Replacing the source video cannot be undone.")}</p>}
                  </div>
                </div>

                <div className="settings-footer">
                  <div className="live-size-card" aria-live="polite">
                    <span>{selected.status === "processing" ? t("编码进度", "Encoding") : selectedVideoSettingsStale ? t("参数已更新 · 需重新压缩", "Settings changed · re-compress") : t("压缩结果", "Output size")}</span>
                    <strong>{selected.status === "processing" ? workbenchVideoProgressText(t, selected.videoProgress) : selected.outputBytes != null ? formatBytes(selected.outputBytes) : "—"}</strong>
                  </div>
                  {selected.status === "processing" ? (
                    <button className="compress-button video-cancel-primary" type="button" onClick={() => cancelVideoItem(selected)}>
                      <HeaderIcon name="stop" width={14} height={14} />
                      <span>{t("取消编码", "Cancel encoding")}</span>
                    </button>
                  ) : (
                    <div className="video-footer-actions">
                      <button className="compress-button" type="button" disabled={processingAll || exporting || hasActiveVideoEncode} onClick={() => void compressVideoItem(selected, "cache")}>
                        <HeaderIcon name="video" width={15} height={15} />
                        <span>{selectedVideoSettingsStale ? t("重新压缩视频", "Re-compress video") : t("压缩当前视频", "Compress video")}</span>
                      </button>
                      {items.length > 1 && (
                        <button className="video-apply-all-button" type="button" disabled={processingAll || exporting || hasActiveVideoEncode} onClick={processAll}>
                          {t("全部压缩", "Compress all")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
            <div className="panel-heading"><div><strong>{t("压缩参数", "Compression")}</strong></div><button className="reset-button" type="button" onClick={() => setSettings(DEFAULT_SETTINGS)}>{t("重置", "Reset")}</button></div>

            <div className="settings-scroll-content">
            <div className="preset-toolbar">
              <div className="select-wrap"><select disabled={vectorOutput} aria-label={t("压缩预设", "Compression preset")} value={activePresetId} onChange={(event) => {
                const preset = presets.find((candidate) => candidate.id === event.target.value);
                if (preset) applyPreset(preset);
              }}><option value="current">{t("当前参数", "Current")}</option>{presets.map((preset) => <option value={preset.id} key={preset.id}>{preset.custom ? `${t("自定义", "Custom")} · ${preset.name}` : ({ lossless: t("无损优先", "Lossless"), balanced: t("智能平衡", "Smart balance"), small: t("更小体积", "Smaller files") }[preset.id] || preset.name)}</option>)}</select></div>
              <button type="button" title={t("保存当前参数为预设", "Save current settings as a preset")} onClick={() => setPresetDialogOpen(true)}>＋ {t("保存", "Save")}</button>
              {presets.find((preset) => preset.id === activePresetId)?.custom && <button className="preset-delete" type="button" title={t("删除当前预设", "Delete current preset")} onClick={deleteActivePreset}>{t("删除", "Delete")}</button>}
            </div>

            <div className="setting-section quick-mode-section">
              <label className="setting-label">{vectorOutput ? t("SVG 矢量优化", "SVG vector optimisation") : t("快速方案", "Quick modes")}</label>
              {vectorOutput && <p className="setting-hint svg-vector-hint" role="note">{t("保留矢量，仅清理冗余代码。", "Vector paths are preserved.")}<button type="button" className="settings-button" onClick={() => setSettings(current => ({ ...current, format: "image/webp" }))}>{t("转为 WebP", "Convert to WebP")}</button></p>}
              <div className="mode-grid">
                {([
                  ["lossless", 92, t("无损优先", "Lossless"), "eye"],
                  ["balanced", 82, t("智能平衡", "Balanced"), "sliders"],
                  ["small", 45, t("更小体积", "Smaller"), "down15"],
                ] as const).map(([value, quality, label, icon]) => (
                  <button disabled={vectorOutput} aria-pressed={!vectorOutput && settings.mode === value} className={!vectorOutput && settings.mode === value ? "active" : ""} type="button" key={value} onClick={() => {
                    const preset = BUILT_IN_PRESETS.find((candidate) => candidate.id === value);
                    if (preset) applyPreset({
                      ...preset,
                      settings: {
                        ...settings,
                        mode: value,
                        quality,
                        scale: preset.settings.scale,
                        format: preset.settings.format,
                        resize: preset.settings.resize,
                        watermark: { ...settings.watermark },
                      },
                    });
                  }}>
                    <span className="quick-mode-icon"><HeaderIcon name={icon} /></span><strong>{label}</strong>
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-section">
              <label className="setting-label" htmlFor="output-format">{t("输出格式", "Output format")}</label>
              <div className="select-wrap">
                <select id="output-format" value={settings.format} onChange={(event) => setSettings((current) => ({ ...current, format: event.target.value as OutputFormat }))}>
                  <option value="keep">{selected && isSvg(selected.file) ? t("SVG · 保留矢量", "SVG · Keep vector") : settings.mode === "manual" ? t("保持原格式", "Keep original") : t("自动选择", "Auto")}</option>
                  <option value="image/jpeg">JPG</option>
                  <option value="image/png">PNG</option>
                  <option value="image/webp">WebP</option>
                </select>
              </div>
            </div>

            <div className="setting-section slider-section">
              <div className="slider-heading"><label className="setting-label" htmlFor="quality-range">{t("画质", "Quality")}</label><output htmlFor="quality-range">{vectorOutput ? t("不适用", "N/A") : `${settings.quality}%`}</output></div>
              <input
                id="quality-range"
                disabled={vectorOutput}
                className="compression-range"
                type="range"
                min="1"
                max="100"
                step="1"
                value={settings.quality}
                style={{ "--range-progress": `${settings.quality}%` } as CSSProperties}
                onChange={(event) => {
                  const quality = Number(event.target.value);
                  setSettings((current) => ({ ...current, quality, mode: modeFromQuality(quality) }));
                }}
              />
            </div>

            <div className="setting-section target-size-section">
              <div className="slider-heading"><label className="setting-label" htmlFor="target-size-input">{t("目标体积（KB）", "Target size (KB)")}</label>{vectorOutput && <output htmlFor="target-size-input">{t("不适用", "N/A")}</output>}</div>
              <div className="target-size-presets" aria-label={t("目标文件大小预设", "Target size presets")}>
                {[0, 200, 100, 50].map((size) => {
                  const label = size ? `${size} KB` : t("不限", "No limit");
                  const active = !vectorOutput && settings.targetSizeKb === size;
                  return <button disabled={vectorOutput} aria-label={label} title={label} aria-pressed={active} className={active ? "active" : ""} type="button" key={size} onClick={() => setSettings((current) => ({ ...current, targetSizeKb: size }))}>{size || t("不限", "∞")}</button>;
                })}
              </div>
              <label className="target-size-custom" htmlFor="target-size-input"><span>{t("自定义上限", "Custom limit")}</span><input id="target-size-input" disabled={vectorOutput} type="number" inputMode="numeric" min="1" max="102400" step="1" value={settings.targetSizeKb || ""} placeholder="—" onChange={(event) => setSettings((current) => ({ ...current, targetSizeKb: event.target.value ? Math.max(1, Math.min(102400, Math.round(Number(event.target.value)))) : 0 }))} /><b>KB</b></label>
              {apngOutput && settings.targetSizeKb > 0 && <p className="setting-hint">{t("保留所有帧，必要时缩小尺寸。", "Keeps all frames; may reduce dimensions.")}</p>}
            </div>

            <div className="setting-section slider-section">
              <div className="slider-heading"><label className="setting-label" htmlFor="scale-range">{t("等比例尺寸", "Scale")}</label><output htmlFor="scale-range">{formatScale(settings.scale)}</output></div>
              <input
                id="scale-range"
                className="compression-range scale-range"
                type="range"
                min="0.1"
                max="100"
                step="0.1"
                value={settings.scale}
                style={{ "--range-progress": `${settings.scale}%` } as CSSProperties}
                onChange={(event) => setSettings((current) => ({ ...current, scale: Number(event.target.value) }))}
              />
              <div className="scale-presets">
                {[100, 50, 25, 10].map((scale) => <button aria-pressed={settings.scale === scale} className={settings.scale === scale ? "active" : ""} type="button" key={scale} onClick={() => setSettings((current) => ({ ...current, scale }))}>{scale}%</button>)}
                <button type="button" title={t("将当前比例减半", "Halve the current scale")} onClick={() => setSettings((current) => ({ ...current, scale: Math.max(0.1, Math.round(current.scale * 5) / 10) }))}>{t("减半", "Half")}</button>
              </div>
              <div className="exact-dimension-grid">
                <label><span>{t("宽度", "Width")}</span><b><input aria-label={t("输出宽度", "Output width")} type="number" min="1" max={selected?.width || undefined} disabled={!selected} value={selectedTarget?.width || ""} placeholder="—" onFocus={(event) => event.currentTarget.select()} onChange={(event) => setExactDimension("width", Number(event.target.value))} /> px</b></label>
                <i aria-hidden="true" title={t("保持原始宽高比", "Keeps the original aspect ratio")}>⌁</i>
                <label><span>{t("高度", "Height")}</span><b><input aria-label={t("输出高度", "Output height")} type="number" min="1" max={selected?.height || undefined} disabled={!selected} value={selectedTarget?.height || ""} placeholder="—" onFocus={(event) => event.currentTarget.select()} onChange={(event) => setExactDimension("height", Number(event.target.value))} /> px</b></label>
              </div>
            </div>

            <details className="parameter-advanced">
              <summary>
                <span>{t("高级选项", "Advanced")}</span>
                {(settings.resize || settings.watermark.enabled) && <small>{[settings.resize && t("像素上限", "Size cap"), settings.watermark.enabled && t("水印", "Watermark")].filter(Boolean).join(" · ")}</small>}
              </summary>
            <div className="setting-section">
              <div className="label-row"><label className="setting-label" htmlFor="resize-toggle">{t("批量像素上限", "Batch pixel limit")}</label><button id="resize-toggle" className={`switch ${settings.resize ? "on" : ""}`} type="button" role="switch" aria-checked={settings.resize} onClick={() => setSettings((current) => ({ ...current, resize: !current.resize }))}><i /></button></div>
              {settings.resize && <div className="dimension-grid">
                <label>{t("最大宽度", "Max width")} <span><input type="number" min="1" value={settings.width} disabled={!settings.resize} onChange={(event) => setSettings((current) => ({ ...current, width: Number(event.target.value) }))} /> px</span></label>
                <button className={settings.lockRatio ? "locked" : ""} type="button" aria-pressed={settings.lockRatio} title={t("锁定宽高比", "Lock aspect ratio")} aria-label={t("锁定宽高比", "Lock aspect ratio")} onClick={() => setSettings((current) => ({ ...current, lockRatio: !current.lockRatio }))}>↕</button>
                <label>{t("最大高度", "Max height")} <span><input type="number" min="1" value={settings.height} disabled={!settings.resize} onChange={(event) => setSettings((current) => ({ ...current, height: Number(event.target.value) }))} /> px</span></label>
              </div>}
            </div>

            <div className="setting-section watermark-section">
              <div className="label-row"><label className="setting-label" htmlFor="watermark-toggle">{t("水印", "Watermark")}</label><button id="watermark-toggle" className={`switch ${settings.watermark.enabled ? "on" : ""}`} type="button" role="switch" aria-checked={settings.watermark.enabled} onClick={() => setSettings((current) => ({ ...current, watermark: { ...current.watermark, enabled: !current.watermark.enabled } }))}><i /></button></div>
              {settings.watermark.enabled && <div className="watermark-controls">
                <div className="segmented-control watermark-kind-control" aria-label={t("水印类型", "Watermark type")}>
                  {(["text", "image", "blind"] as WatermarkKind[]).map((kind) => <button className={settings.watermark.kind === kind ? "active" : ""} type="button" key={kind} onClick={() => setSettings((current) => ({ ...current, watermark: { ...current.watermark, kind } }))}>{kind === "text" ? t("文字", "Text") : kind === "image" ? t("图片", "Image") : t("盲水印", "Blind")}</button>)}
                </div>
                {settings.watermark.kind === "text" && <>
                  <input className="watermark-text-input" aria-label={t("水印文字", "Watermark text")} value={settings.watermark.text} placeholder={t("输入水印文字", "Enter watermark text")} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, text: event.target.value } }))} />
                  <div className="font-picker-row"><div className="select-wrap"><select aria-label={t("水印字体", "Watermark font")} value={settings.watermark.fontFamily} onChange={(event) => void selectSystemFont(event.target.value)}>{localFonts.map((font) => <option value={font} key={font} style={{ fontFamily: `"${font.replaceAll('"', "")}"` }}>{font}</option>)}</select></div><button type="button" onClick={() => void loadSystemFonts()}>{t("系统字体", "System fonts")}</button><button type="button" onClick={() => fontInputRef.current?.click()}>{t("导入字体", "Import font")}</button></div>
                  <label className="mini-range"><span>{t("字号", "Font size")} <b>{settings.watermark.fontScale.toFixed(1)}%</b></span><input type="range" min="1" max="20" step="0.5" value={settings.watermark.fontScale} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, fontScale: Number(event.target.value) } }))} /></label>
                </>}
                {settings.watermark.kind === "image" && <>
                  <button className="watermark-image-picker" type="button" onClick={() => watermarkImageInputRef.current?.click()}>{settings.watermark.imageDataUrl ? <img src={settings.watermark.imageDataUrl} alt="" /> : <span>＋</span>}<b>{settings.watermark.imageName || t("选择 PNG、JPG 或 WebP 图片", "Choose a PNG, JPG, or WebP image")}</b><small>{settings.watermark.imageDataUrl ? t("点击替换图片", "Click to replace") : t("透明 PNG 可保留透明区域", "Transparent PNGs keep their alpha")}</small></button>
                  <label className="mini-range"><span>{t("图片尺寸", "Image size")} <b>{settings.watermark.imageScale}%</b></span><input type="range" min="2" max="60" step="1" value={settings.watermark.imageScale} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, imageScale: Number(event.target.value) } }))} /></label>
                </>}
                {settings.watermark.kind === "blind" ? <>
                  <input className="watermark-text-input" aria-label={t("盲水印内容", "Blind watermark payload")} value={settings.watermark.text} placeholder={t("输入版权信息或识别码", "Enter copyright text or an identifier")} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, text: event.target.value } }))} />
                  <label className="mini-range"><span>{t("嵌入强度", "Embedding strength")} <b>{settings.watermark.blindStrength}</b></span><input type="range" min="1" max="8" step="1" value={settings.watermark.blindStrength} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, blindStrength: Number(event.target.value) } }))} /></label>
                  <p className="watermark-note">{t("压缩、裁剪或截图可能影响读取。", "Compression or cropping may affect recovery.")}</p>
                </> : <>
                  <div className="segmented-control" aria-label={t("水印铺设方式", "Watermark layout")}><button className={settings.watermark.layout === "tile" ? "active" : ""} type="button" onClick={() => setSettings((current) => ({ ...current, watermark: { ...current.watermark, layout: "tile" } }))}>{t("全屏重复", "Tile")}</button><button className={settings.watermark.layout === "single" ? "active" : ""} type="button" onClick={() => setSettings((current) => ({ ...current, watermark: { ...current.watermark, layout: "single" } }))}>{t("单点定位", "Position")}</button></div>
                  <label className="mini-range"><span>{t("方向", "Angle")} <b>{settings.watermark.rotation}°</b></span><input type="range" min="-180" max="180" step="1" value={settings.watermark.rotation} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, rotation: Number(event.target.value) } }))} /></label>
                  {settings.watermark.layout === "tile" ? <label className="mini-range"><span>{t("铺设密度（越低越稀疏）", "Tile density (lower is sparser)")} <b>{settings.watermark.density}%</b></span><input type="range" min="0" max="100" step="1" value={settings.watermark.density} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, density: Number(event.target.value) } }))} /></label> : <><label className="mini-range"><span>{t("水平位置", "Horizontal position")} <b>{settings.watermark.positionX}%</b></span><input type="range" min="0" max="100" step="1" value={settings.watermark.positionX} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, positionX: Number(event.target.value) } }))} /></label><label className="mini-range"><span>{t("垂直位置", "Vertical position")} <b>{settings.watermark.positionY}%</b></span><input type="range" min="0" max="100" step="1" value={settings.watermark.positionY} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, positionY: Number(event.target.value) } }))} /></label></>}
                  <div className={`watermark-color-row ${settings.watermark.kind === "image" ? "image-only" : ""}`}>{settings.watermark.kind === "text" && <label>{t("文字色", "Text colour")} <input type="color" value={settings.watermark.color} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, color: event.target.value } }))} /></label>}<label className="mini-range"><span>{t("透明度", "Opacity")} <b>{settings.watermark.opacity}%</b></span><input type="range" min="1" max="100" step="1" value={settings.watermark.opacity} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, opacity: Number(event.target.value) } }))} /></label></div>
                  {settings.watermark.kind === "text" && <div className="shadow-row"><label><input type="checkbox" checked={settings.watermark.shadow} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, shadow: event.target.checked } }))} /> {t("阴影", "Shadow")}</label>{settings.watermark.shadow && <><input aria-label={t("阴影颜色", "Shadow colour")} type="color" value={settings.watermark.shadowColor} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, shadowColor: event.target.value } }))} /><label className="mini-range"><span>{t("模糊", "Blur")} <b>{settings.watermark.shadowBlur}px</b></span><input type="range" min="0" max="40" step="1" value={settings.watermark.shadowBlur} onChange={(event) => setSettings((current) => ({ ...current, watermark: { ...current.watermark, shadowBlur: Number(event.target.value) } }))} /></label></>}</div>}
                </>}
              </div>}
            </div>

            <div className="setting-section compact">
              <label className="check-row" title={t("删除位置、相机与拍摄信息", "Remove location, camera and capture details")}><input type="checkbox" checked={settings.stripMetadata} onChange={(event) => setSettings((current) => ({ ...current, stripMetadata: event.target.checked }))} /><strong>{t("移除隐私元数据", "Strip private metadata")}</strong></label>
              {!nativeBridge && <label className="check-row secondary-check" title={t("改格式、尺寸或水印时除外", "Except with explicit format, resize or watermark changes")}><input type="checkbox" checked={settings.preventLarger} onChange={(event) => setSettings((current) => ({ ...current, preventLarger: event.target.checked }))} /><strong>{t("普通压缩保留较小文件", "Keep smaller file when optimising")}</strong></label>}
            </div>
            </details>

            <div className="setting-section export-settings">
              <label className="setting-label" htmlFor="export-packaging">{t("批量导出方式", "Batch export")}</label>
              <div className="select-wrap"><select id="export-packaging" value={desktopPreferences.exportPackaging} onChange={(event) => { const value = event.target.value as DesktopPreferences["exportPackaging"]; setDesktopPreferences((current) => ({ ...current, exportPackaging: value })); }}><option value="individual">{t("逐张导出", "Separate image files")}</option><option value="zip">{t("打包为 ZIP", "Package as ZIP")}</option></select></div>
              {desktopPreferences.exportPackaging === "zip" && <p className="setting-hint">{t("ZIP 会下载到系统默认下载位置，图片数据不重新压缩；“导出位置”仅用于逐张导出。", "The ZIP downloads to your default Downloads folder. Image data is preserved; Export location applies to separate files only.")}</p>}
              <label className="setting-label" htmlFor="export-mode">{t("导出位置", "Export location")}</label>
              <div className="select-wrap"><select id="export-mode" value={exportMode} onChange={(event) => { const mode = event.target.value as ExportMode; setExportMode(mode); if (nativeBridge && mode !== "download") setDesktopPreferences((current) => ({ ...current, exportMode: mode })); }}>{!nativeBridge && <option value="download">{t("浏览器下载", "Browser download")}</option>}<option value="overwrite">{t("覆盖源文件", "Replace original")}</option><option value="same-folder">{t("原文件夹重命名", "Rename in original folder")}</option><option value="fixed-folder">{t("固定文件夹", "Fixed folder")}</option></select></div>
              {exportMode !== "overwrite" && <label className="suffix-input">{t("文件名后缀", "Filename suffix")}<input value={exportSuffix} onChange={(event) => { const value = event.target.value; setExportSuffix(value); if (nativeBridge) setDesktopPreferences((current) => ({ ...current, exportSuffix: value })); }} placeholder="-piclite" /></label>}
              {(exportMode === "fixed-folder" || (!nativeBridge && exportMode === "same-folder")) && <button className="folder-picker-button" type="button" onClick={chooseExportFolder}><span>⌑</span><strong>{exportFolderName || (exportMode === "same-folder" ? t("授权原文件夹", "Authorise original folder") : t("选择固定文件夹", "Choose fixed folder"))}</strong><b>{t("选择", "Choose")}</b></button>}
              {exportMode === "overwrite" && <p className="setting-hint warning" role="note">{t("覆盖不可撤销。须保留原格式，并用「添加图片」导入。", "Cannot be undone. Keep the original format and import with Add images.")}</p>}
            </div>

            </div>

            <div className="settings-footer">
              {selected && <div className="live-size-card" aria-live="polite">
                <span>{t("实时试压结果", "Live result")}</span>
                <strong>{selected.status === "processing" ? t("计算中…", "Calculating…") : selected.outputBytes != null ? formatBytes(selected.outputBytes) : "—"}</strong>
              </div>}
              <button className="compress-button" type="button" disabled={!items.length || processingAll || exporting || hasActiveVideoEncode} aria-busy={processingAll}
                onMouseEnter={() => setOperationHint(t("在设置中提高并发，加快批量处理。", "Faster batches: Settings → Concurrency"))}
                onMouseLeave={() => setOperationHint(null)}
                onFocus={() => setOperationHint(t("在设置中提高并发，加快批量处理。", "Faster batches: Settings → Concurrency"))}
                onBlur={() => setOperationHint(null)} onClick={processAll}>
                <HeaderIcon name="spark" width={15} height={15} />
                <span>{processingAll ? t("正在应用…", "Applying…") : t("按此参数应用到全部", "Apply to all")} <span className="apply-all-count">· {videoItemCount > 0 ? t(`${items.length} 项`, `${items.length} ${items.length === 1 ? "item" : "items"}`) : t(`${items.length} 张`, `${items.length} ${items.length === 1 ? "image" : "images"}`)}</span></span>
              </button>
            </div>
              </>
            )}
          </aside>
        </section>
      ) : view === "banner" ? (
        <BannerMaker language={desktopPreferences.language} />
      ) : view === "rename" ? (
        <BatchRenamePage bridge={nativeBridge} language={desktopPreferences.language} onCreateMonitor={createMonitorFromTool} />
      ) : view === "convert" || view === "resize" ? (
        nativeBridge ? (view === "convert" ? <FormatConverterPlugin bridge={nativeBridge} language={desktopPreferences.language} onCreateMonitor={createMonitorFromTool} /> : <ResizePlugin bridge={nativeBridge} language={desktopPreferences.language} onCreateMonitor={createMonitorFromTool} />) :
        <BrowserImageTool key={view} kind={view} language={desktopPreferences.language} items={browserToolItems} busy={browserToolBusy} quality={settings.quality} onImport={addBrowserToolFiles} onProcess={processBrowserTool} onDownload={id => { const item = browserToolItems.find(candidate => candidate.id === id); if (item) downloadItem(item); }} onRemove={removeBrowserToolItem} />
      ) : view === "watcher" ? (
        <section className="watcher-page">
          <div className="watcher-intro">
            <span className="section-index">02 / AUTO FLOW</span>
            <h1>{t("放进文件夹，", "Drop into a folder,")}<br />{t("自动", "automatically ")}<span>{t("变轻。", "optimised.")}</span></h1>
            <p>{t("PicLite 会静默监测新图片，优化后写入指定位置，源文件默认保持不变。", "PicLite quietly watches for new images, optimises them and writes results to the chosen location. Originals stay untouched by default.")}</p>
            <div className="watcher-platform"><span className={nativeBridge ? "available" : ""}>{nativeBridge ? t(`● ${desktopPlatform} 客户端已连接`, `● ${desktopPlatform} app connected`) : t("◫ 需要桌面客户端", "◫ Desktop app required")}</span><small>{t("网页端受浏览器安全限制，无法持续读取本地文件夹", "Browsers cannot continuously watch local folders due to security restrictions")}</small></div>
          </div>

          <div className={`watcher-console ${!nativeBridge ? "locked" : ""}`}>
            {!nativeBridge && (
              <div className="console-lock"><span>▣</span><strong>{t("在桌面客户端中启用", "Available in the desktop app")}</strong><p>{t("网页压缩工作台仍可完整使用；文件夹监测需要桌面版。", "The web workbench remains available; folder watching requires the desktop app.")}</p></div>
            )}
            <div className="console-header"><div><i className={watcherActive ? "active" : ""} /><span>{watcherActive ? "MONITORING" : "READY"}</span></div><small>{t("本地自动化", "Local automation")}</small></div>
            <div className="watcher-taskbar">
              <div className="watcher-task-tabs">{watchProfiles.map((profile) => <button className={selectedWatchProfileId === profile.id ? "active" : ""} type="button" key={profile.id} onClick={() => selectWatchProfile(profile)}><i className={profile.enabled ? "on" : ""} />{profile.name}</button>)}<button className={!selectedWatchProfileId ? "active add" : "add"} type="button" onClick={createWatchProfile}>＋ {t("新任务", "New task")}</button></div>
              {selectedWatchProfileId && <div className="watcher-task-actions"><button type="button" onClick={() => { const profile = watchProfiles.find((item) => item.id === selectedWatchProfileId); if (profile) void toggleWatchProfile(profile); }}>{watchProfiles.find((item) => item.id === selectedWatchProfileId)?.enabled ? t("暂停此任务", "Pause task") : t("启用此任务", "Enable task")}</button><button className="danger" type="button" onClick={() => { const profile = watchProfiles.find((item) => item.id === selectedWatchProfileId); if (profile) void removeWatchProfile(profile); }}>{t("移除", "Remove")}</button></div>}
            </div>
            <div className="watcher-quick-action"><button type="button" disabled={!nativeBridge} onClick={useSuggestedScreenshotFolder}>⌁ {t("使用系统截图文件夹", "Use screenshot folder")}</button><small>{t("每个任务可以使用不同目录和处理规则", "Each task can use its own folder and processing rules")}</small></div>
            <div className="folder-route">
              <button type="button" onClick={() => chooseFolder("input")} disabled={!nativeBridge}>
                <span className="folder-icon">⌑</span><small>{t("监测文件夹", "Watch folder")}</small><strong>{watcherSettings.inputFolder || t("选择来源文件夹", "Choose source folder")}</strong><b>{t("选择", "Choose")}</b>
              </button>
              <div className="route-line"><i /><i /><i /><span>{t("自动优化", "Auto optimise")}</span></div>
              <button type="button" onClick={() => chooseFolder("output")} disabled={!nativeBridge}>
                <span className="folder-icon output">⌑</span><small>{t("输出文件夹", "Output folder")}</small><strong>{watcherSettings.outputFolder === "@same-folder" ? t("每张原图所在文件夹", "Each source image folder") : watcherSettings.outputFolder || t("默认：来源/PicLite", "Default: Source/PicLite")}</strong><b>{t("选择", "Choose")}</b>
              </button>
            </div>

            <div className="watcher-options">
              <label className="watcher-task-name"><span>{t("任务名称", "Task name")}</span><input type="text" value={watchProfileName} maxLength={40} disabled={!nativeBridge} placeholder={watcherSettings.inputFolder.split(/[\\/]/).filter(Boolean).pop() || t("例如：桌面截图", "For example: Desktop screenshots")} onChange={(event) => setWatchProfileName(event.target.value)} /></label>
              <label><span>{t("保存位置", "Save results to")}</span><select value={watcherSettings.outputFolder === "@same-folder" ? "same-folder" : watcherSettings.outputFolder ? "fixed-folder" : "subfolder"} disabled={!nativeBridge} onChange={(event) => void setWatcherOutputPlacement(event.target.value as "subfolder" | "same-folder" | "fixed-folder")}><option value="same-folder">{t("每张原图所在文件夹", "Each source image folder")}</option><option value="subfolder">{t("监测根目录下的 PicLite 文件夹", "PicLite folder under the watch root")}</option><option value="fixed-folder">{t("指定固定文件夹", "A fixed folder")}</option></select></label>
              <label><span>{t("压缩方案", "Optimisation mode")}</span><select value={watcherSettings.mode} disabled={!nativeBridge} onChange={(event) => {
                const mode = event.target.value as CompressionMode;
                const quality = mode === "lossless" ? 92 : mode === "balanced" ? 82 : 45;
                setWatcherSettings((current) => ({ ...current, mode, quality }));
              }}><option value="lossless">{t("无损优先", "Lossless")}</option><option value="balanced">{t("智能平衡", "Smart balance")}</option><option value="small">{t("更小体积", "Smaller files")}</option></select></label>
              <label><span>{t("输出格式", "Output format")}</span><select value={watcherSettings.format} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, format: event.target.value as NativeOutputFormat }))}><option value="keep">{watcherSettings.mode === "manual" ? t("保持原格式", "Keep original") : t("智能择优格式", "Auto-select best format")}</option><option value="image/webp">WebP</option><option value="image/jpeg">JPEG</option><option value="image/jfif">JFIF</option><option value="image/png">PNG</option><option value="image/avif">AVIF</option><option value="image/gif">GIF</option><option value="image/bmp">BMP</option><option value="image/tiff">TIFF</option><option value="image/x-icon">ICO (≤ 256px)</option><option value="image/qoi">QOI</option><option value="image/x-tga">TGA</option><option value="image/x-portable-pixmap">PPM</option><option value="image/x-portable-arbitrarymap">PAM</option><option value="image/svg+xml">SVG → SVG</option></select></label>
              <label className="watcher-range"><span>{t("画质", "Quality")} <b>{watcherSettings.quality}%</b></span><input type="range" min="1" max="100" step="1" value={watcherSettings.quality} disabled={!nativeBridge} onChange={(event) => {
                const quality = Number(event.target.value);
                setWatcherSettings((current) => ({ ...current, quality, mode: modeFromQuality(quality) }));
              }} /></label>
              <label className="watcher-range"><span>{t("等比例尺寸", "Scale")} <b>{formatScale(watcherSettings.scale)}</b></span><input type="range" min="0.1" max="400" step="0.1" value={watcherSettings.scale} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, scale: Number(event.target.value) }))} /></label>
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.stripMetadata} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, stripMetadata: event.target.checked }))} /><span>{t("移除隐私元数据", "Strip private metadata")}</span></label>
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.preventLarger} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, preventLarger: event.target.checked }))} /><span>{t("候选更大时保留原图", "Keep original when candidates are larger")}</span></label>
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.resize} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, resize: event.target.checked }))} /><span>{t("按目标尺寸处理（可放大）", "Resize to target dimensions (upscaling allowed)")}</span></label>
              {watcherSettings.resize && <><label><span>{t("尺寸规则", "Resize rule")}</span><select value={watcherSettings.resizeMode || "shrink"} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, resizeMode: event.target.value as "shrink" | "fit" | "exact" }))}><option value="shrink">{t("仅缩小到边界", "Shrink to fit only")}</option><option value="fit">{t("等比适应边界，可放大", "Fit box, allow upscale")}</option><option value="exact">{t("精确宽高，可改变比例", "Exact dimensions")}</option></select></label><div className="watcher-dimensions"><label>{t("宽", "Width")} <input type="number" min="1" value={watcherSettings.maxWidth} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, maxWidth: Number(event.target.value) }))} /></label><span>×</span><label>{t("高", "Height")} <input type="number" min="1" value={watcherSettings.maxHeight} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, maxHeight: Number(event.target.value) }))} /></label><small>px</small></div></>}
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.onlyWhenNeeded ?? false} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, onlyWhenNeeded: event.target.checked }))} /><span>{t("仅格式或尺寸不符合时处理", "Only process format or size mismatches")}</span></label>
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.notifyOnComplete ?? true} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, notifyOnComplete: event.target.checked }))} /><span>{t("处理完成后系统通知", "System notification on completion")}</span></label>
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.showFloatingResult ?? false} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, showFloatingResult: event.target.checked }))} /><span>{t("处理完成后弹出悬浮窗", "Show floating result after processing")}</span></label>
              <label className="watcher-check"><input type="checkbox" checked={watcherSettings.includeVideos ?? false} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({ ...current, includeVideos: event.target.checked }))} /><span>{t("包含视频文件", "Include videos")}</span></label>
              {watcherSettings.includeVideos && (
                <>
                  <label>
                    <span>{t("视频输出格式", "Video output format")}</span>
                    <select
                      value={watcherSettings.videoFormat || "preset"}
                      disabled={!nativeBridge}
                      onChange={(event) => setWatcherSettings((current) => ({ ...current, videoFormat: event.target.value as "preset" | VideoOutputFormat }))}
                    >
                      <option value="preset">{t("跟随“设置 → 视频”默认预设", "Use Preferences → Video preset")}</option>
                      <option value="keep">{t("自动 / 保持原格式", "Auto / Keep original")}</option>
                      <option value="mp4">MP4 (H.264 / H.265)</option>
                      <option value="webm">WebM (VP9)</option>
                      <option value="gif">GIF</option>
                    </select>
                  </label>
                  <small>
                    {t("视频画质、分辨率、帧率与硬件加速使用“设置 → 视频”预设。", "Video quality, resolution, FPS and hardware acceleration use Preferences → Video.")}{" "}
                    <button type="button" className="text-button" onClick={() => void nativeBridge?.showPreferencesWindow("video")}>{t("打开视频设置", "Open video settings")}</button>
                  </small>
                </>
              )}
              <label className="watcher-check watcher-rename-toggle"><input type="checkbox" checked={Boolean(watcherSettings.folderRename)} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => ({
                ...current,
                folderRename: event.target.checked ? {
                  rootFolder: current.inputFolder,
                  folderPattern: String.raw`[【\[]\s*(\d+)\s*-\s*(\d+)\s*[】\]]`,
                  renameTemplate: "{code}_{name}",
                  firstPadding: 2,
                  secondPadding: 2,
                  wordSeparator: "",
                  preserveOriginal: true,
                  outputFormat: "keep",
                  quality: 86,
                } : undefined,
              }))} /><span>{t("按父文件夹内容命名输出图片", "Name outputs from parent-folder content")}</span></label>
              {watcherSettings.folderRename && <div className="watcher-rename-options">
                <label><span>{t("父目录匹配规则（正则）", "Parent-folder pattern (regex)")}</span><input value={watcherSettings.folderRename.folderPattern} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => current.folderRename ? ({ ...current, folderRename: { ...current.folderRename, folderPattern: event.target.value } }) : current)} /></label>
                <label><span>{t("输出文件名模板", "Output filename template")}</span><input value={watcherSettings.folderRename.renameTemplate} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => current.folderRename ? ({ ...current, folderRename: { ...current.folderRename, renameTemplate: event.target.value } }) : current)} /><small>{"{code} {name} {name:words} {folder} {match} {1} {2} {1:words} {1:initials}"}</small></label>
                <label><span>{t("词语连接符", "Word separator")}</span><input value={watcherSettings.folderRename.wordSeparator || ""} maxLength={12} placeholder={t("留空、-、_ 或空格", "Empty, -, _, or a space")} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => current.folderRename ? ({ ...current, folderRename: { ...current.folderRename, wordSeparator: event.target.value } }) : current)} /></label>
                <label className="watcher-padding"><span>{t("数字补齐", "Numeric padding")}</span><div><input aria-label={t("第一组补齐位数", "First capture padding")} type="number" min="1" max="12" value={watcherSettings.folderRename.firstPadding} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => current.folderRename ? ({ ...current, folderRename: { ...current.folderRename, firstPadding: Math.max(1, Math.min(12, Number(event.target.value) || 1)) } }) : current)} /><b>+</b><input aria-label={t("第二组补齐位数", "Second capture padding")} type="number" min="1" max="12" value={watcherSettings.folderRename.secondPadding} disabled={!nativeBridge} onChange={(event) => setWatcherSettings((current) => current.folderRename ? ({ ...current, folderRename: { ...current.folderRename, secondPadding: Math.max(1, Math.min(12, Number(event.target.value) || 1)) } }) : current)} /></div></label>
                <small>{t("会向上递归到监控根目录，使用第一个匹配的父文件夹；可与上方格式转换在同一个监测任务中同时执行。", "Searches upward to the watch root and uses the first matching parent; output conversion runs in the same watch task.")}</small>
              </div>}
            </div>

            <button className="watcher-toggle" type="button" disabled={!nativeBridge || !watcherSettings.inputFolder} onClick={() => void saveWatchProfile()}><span>✓</span>{selectedWatchProfileId ? t("保存并更新监控", "Save and update task") : t("保存并启用任务", "Save and enable task")}</button>
          </div>

          <div className="watcher-log">
            <div className="watcher-log-heading"><span>{t("最近活动", "Recent activity")}</span><small>{watcherEvents.length ? t(`${watcherEvents.length} 条记录`, `${watcherEvents.length} records`) : (watcherSettings.includeVideos ? t("等待新图片或视频", "Waiting for new images or videos") : t("等待新图片", "Waiting for new images"))}</small></div>
            {watcherEvents.length ? watcherEvents.map((event) => (
              <div className="log-row" key={event.id}>
                <span className={`log-icon ${event.type}`}>{event.type === "success" ? "✓" : event.type === "error" ? "!" : "•"}</span>
                <span><strong>{event.file || event.message || (event.type === "started" ? t("文件夹监测已启动", "Folder watch started") : t("文件夹监测已停止", "Folder watch stopped"))}</strong><small>{new Date(event.time).toLocaleTimeString(desktopPreferences.language === "en" ? "en-US" : "zh-CN", { hour: "2-digit", minute: "2-digit" })}{event.originalBytes && event.outputBytes ? ` · ${formatBytes(event.originalBytes)} → ${formatBytes(event.outputBytes)}` : ""}</small></span>
                {event.originalBytes && event.outputBytes ? <b className={savedPercent(event.originalBytes, event.outputBytes) < 0 ? "larger" : ""}>{sizeChangeLabel(event.originalBytes, event.outputBytes)}</b> : null}
              </div>
            )) : <div className="log-empty"><span>⌁</span><p>{t("启动监测后，处理记录会出现在这里", "Processing history will appear here after folder watching starts")}</p></div>}
          </div>
        </section>
      ) : view === "gallery" ? (
        <section className="gallery-page" aria-label={t("压缩结果图库", "Optimised image library")}>
          <header className="gallery-hero">
            <div>
              <span className="section-index">03 / RESULT LIBRARY</span>
              <h1>{t("压过的图，", "Your results,")}<br />{t("随手就能", "ready to ")}<span>{t("再用。", "reuse.")}</span></h1>
              <p>{t("优化结果保存在本机图库中；可直接复制图片、定位文件或复制图床链接。", "Optimised results stay in the local library, ready to copy, reveal or upload.")}</p>
            </div>
            <div className="gallery-summary"><strong>{galleryItems.length}</strong><span>{t("张结果图", "results")}</span><button type="button" onClick={() => void refreshGallery()}>↻ {t("刷新", "Refresh")}</button></div>
          </header>

          <div className="library-folder-toolbar">
            <div className="library-folder-tabs" role="group" aria-label={t("图库文件夹", "Library folders")}>
              {[{id:"all",name:t("全部图片", "All images")},{id:"",name:t("未分类", "Uncategorized")},...libraryFolders.folders].map(folder => <button key={folder.id} type="button" aria-pressed={activeFolder === folder.id} onClick={()=>{setActiveFolder(folder.id);setGalleryCheckedIds([]);}}>{folder.name}<small>{galleryItems.filter(item=>folder.id==="all"||(item.folderId||"")===folder.id).length}</small></button>)}
            </div>
            <form onSubmit={event=>{event.preventDefault();const name=newFolderName.trim();if(!name||libraryFolders.folders.some(f=>f.name===name))return;const id=crypto.randomUUID();setLibraryFolders(current=>({...current,folders:[...current.folders,{id,name}]}));setNewFolderName("");setActiveFolder(id);}}>
              <input aria-label={t("新文件夹名称", "New folder name")} placeholder={t("新文件夹名称", "New folder name")} value={newFolderName} maxLength={60} onChange={event=>setNewFolderName(event.target.value)}/><button type="submit" disabled={!newFolderName.trim()}>{t("新建文件夹", "Create folder")}</button>
            </form>
            <label>{t("新压缩结果自动归入", "Automatically file new results in")}<select value={libraryFolders.defaultFolderId} onChange={event=>setLibraryFolders(current=>({...current,defaultFolderId:event.target.value}))}><option value="">{t("未分类", "Uncategorized")}</option>{libraryFolders.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>
            {activeFolder!=="all"&&activeFolder!==""&&<button type="button" onClick={async()=>{ const id=activeFolder;await moveGalleryToFolder(galleryItems.filter(i=>i.folderId===id).map(i=>i.id),"");setLibraryFolders(current=>({folders:current.folders.filter(f=>f.id!==id),defaultFolderId:current.defaultFolderId===id?"":current.defaultFolderId}));setActiveFolder("all");}}>{t("移除文件夹（图片保留）", "Remove folder (keep images)")}</button>}
          </div>
          {galleryItems.length ? (
            <>
            <div className="gallery-bulk-toolbar">
              <button type="button" onClick={() => setGalleryCheckedIds((current) => current.length === visibleGalleryItems.length ? [] : visibleGalleryItems.map((item) => item.id))}>{galleryCheckedIds.length === visibleGalleryItems.length ? t("取消全选", "Clear selection") : t("全选", "Select all")}</button>
              <span>{t(`已选择 ${galleryCheckedIds.length} 张`, `${galleryCheckedIds.length} selected`)}</span>
              <select aria-label={t("批量删除范围", "Bulk delete range")} value={galleryDeleteScope} onChange={(event) => setGalleryDeleteScope(event.target.value as typeof galleryDeleteScope)}>
                <option value="selected">{t("删除勾选项", "Selected entries")}</option>
                <option value="day">{t("删除 24 小时以前", "Older than 24 hours")}</option>
                <option value="week">{t("删除 7 天以前", "Older than 7 days")}</option>
                <option value="month">{t("删除 30 天以前", "Older than 30 days")}</option>
                <option value="all">{t("删除全部记录", "All entries")}</option>
              </select>
              <button className="danger" type="button" onClick={() => void deleteGalleryBatch()}>{t("批量移除", "Remove batch")}</button>
              <small>{t("只删除图库记录，不删除本地图片", "Library records only; local images are kept")}</small>
              <select aria-label={t("将勾选图片移到文件夹", "Move selected images to folder")} value="" disabled={!galleryCheckedIds.length} onChange={event=>{if(event.target.value)void moveGalleryToFolder(galleryCheckedIds,event.target.value==="uncategorized"?"":event.target.value);}}><option value="">{t("移动到文件夹…", "Move to folder…")}</option><option value="uncategorized">{t("未分类", "Uncategorized")}</option>{libraryFolders.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select>
              <label className="gallery-metadata-field"><span>{t("Alt 文本模板", "Alt text template")}</span><input value={galleryAltTemplate} onChange={(event) => setGalleryAltTemplate(event.target.value)} placeholder={t("{name} 使用文件名", "{name} uses the filename")} /></label>
              <button type="button" disabled={!galleryCheckedIds.length} onClick={() => void applyGalleryAltTemplate()}>{t("应用 Alt 文本", "Apply Alt text")}</button>
              {nativeBridge && <button type="button" disabled={!galleryCheckedIds.length || galleryBatchUploadBusy} onClick={() => void uploadSelectedGalleryImages()}>{galleryBatchUploadBusy ? t("上传中…", "Uploading…") : t("批量上传并复制 HTML", "Upload batch and copy HTML")}</button>}
              <details className="gallery-metadata-editor">
                <summary>{t("编辑 EXIF / XMP", "Edit EXIF / XMP")}</summary>
                <div className="gallery-metadata-fields">
                  <label>{t("标题", "Title")}<input value={galleryMetadataDraft.title} onChange={(event) => setGalleryMetadataDraft((current) => ({ ...current, title: event.target.value }))} /></label>
                  <label>{t("描述", "Description")}<input value={galleryMetadataDraft.description} onChange={(event) => setGalleryMetadataDraft((current) => ({ ...current, description: event.target.value }))} /></label>
                  <label>{t("作者", "Creator")}<input value={galleryMetadataDraft.creator} onChange={(event) => setGalleryMetadataDraft((current) => ({ ...current, creator: event.target.value }))} /></label>
                  <label>{t("版权", "Copyright")}<input value={galleryMetadataDraft.copyright} onChange={(event) => setGalleryMetadataDraft((current) => ({ ...current, copyright: event.target.value }))} /></label>
                  <label>{t("关键词（逗号分隔）", "Keywords (comma separated)")}<input value={galleryMetadataDraft.keywords} onChange={(event) => setGalleryMetadataDraft((current) => ({ ...current, keywords: event.target.value }))} /></label>
                  <label>{t("Alt 文本", "Alt text")}<input value={galleryMetadataDraft.altText} onChange={(event) => setGalleryMetadataDraft((current) => ({ ...current, altText: event.target.value }))} /></label>
                  <button type="button" disabled={!galleryCheckedIds.length || galleryMetadataBusy} onClick={() => void applyGalleryMetadata()}>{galleryMetadataBusy ? t("处理中…", "Updating…") : t("应用到勾选图片", "Apply to selected")}</button>
                </div>
                <small>{t("支持 JPEG、PNG 与 APNG。会更新图库副本，不改动原文件。", "Supports JPEG, PNG and APNG. Updates the library copy and leaves source files untouched.")}</small>
              </details>
            </div>
            <div className="gallery-grid">
              {visibleGalleryItems.map((record) => (
                <article className={`gallery-card ${gallerySelectedId === record.id ? "selected" : ""} ${galleryCheckedIds.includes(record.id) ? "checked" : ""}`} key={record.id} tabIndex={0} onClick={() => setGallerySelectedId(record.id)} onDoubleClick={() => { setGallerySelectedId(record.id); setGalleryPreviewId(record.id); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setGallerySelectedId(record.id); setGalleryPreviewId(record.id); } }}>
                  <label className="gallery-check" onClick={(event) => event.stopPropagation()}><input type="checkbox" checked={galleryCheckedIds.includes(record.id)} onChange={(event) => setGalleryCheckedIds((current) => event.target.checked ? [...new Set([...current, record.id])] : current.filter((id) => id !== record.id))} /><span>{t("选择", "Select")}</span></label>
                  <button className="gallery-preview" type="button" tabIndex={-1} onClick={() => setGallerySelectedId(record.id)} onDoubleClick={() => setGalleryPreviewId(record.id)} aria-label={t(`预览 ${record.name}`, `Preview ${record.name}`)}><img src={record.previewUrl} alt={record.name} /><span>{record.width} × {record.height}</span><em>{t("双击预览", "Double-click to preview")}</em></button>
                  <div className="gallery-card-body">
                    <strong title={record.name}>{record.name}</strong>
                    <small>{new Date(record.createdAt).toLocaleString(desktopPreferences.language === "en" ? "en-US" : "zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })} · {formatBytes(record.outputBytes)} · {sizeChangeLabel(record.originalBytes, record.outputBytes)}</small>
                    <label className="gallery-alt-field" onClick={(event) => event.stopPropagation()}><span>{t("Alt 文本", "Alt text")}</span><input key={`${record.id}:${record.altText || ""}`} defaultValue={record.altText || ""} placeholder={record.name.replace(/\.[^.]+$/, "")} onBlur={(event) => void saveGalleryAltText(record, event.currentTarget.value)} /></label>
                    {record.remoteUrl && <button className="gallery-link" type="button" title={record.remoteUrl} onClick={() => void copyRemoteUrl(record.remoteUrl!)}><span>↗</span><b>{record.remoteUrl}</b><em>{t("复制链接", "Copy URL")}</em></button>}
                    {record.remoteUrl && <button className="gallery-copy-html" type="button" onClick={() => void copyRemoteHtml(record)}>{t("复制 HTML 图片标签", "Copy HTML image tag")}</button>}
                    <label className="gallery-folder-picker">{t("文件夹", "Folder")}<select aria-label={t(`分类 ${record.name}`, `Folder for ${record.name}`)} value={record.folderId || ""} onClick={event=>event.stopPropagation()} onChange={event=>void moveGalleryToFolder([record.id],event.target.value)}><option value="">{t("未分类", "Uncategorized")}</option>{libraryFolders.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>
                    <div className="gallery-actions">
                      <button type="button" onClick={() => void copyGalleryResult(record)}>⧉ {t("复制图片", "Copy image")}</button>
                      <button type="button" onClick={() => downloadGalleryResult(record)}>↓ {t("保存文件", "Save file")}</button>
                      {nativeBridge && <button type="button" disabled={uploadingId === record.id} onClick={() => void uploadGalleryResult(record)}>{uploadingId === record.id ? t("上传中…", "Uploading…") : record.remoteUrl ? t("重新上传", "Upload again") : t("⇧ 上传图床", "⇧ Upload")}</button>}
                      {nativeBridge && (record.outputPath || record.sourcePath) && <button type="button" onClick={() => void nativeBridge.revealPath(record.outputPath || record.sourcePath!)}>⌑ {t("定位文件", "Reveal file")}</button>}
                      <button className="danger" type="button" title={t("只删除图库记录，不删除本地文件", "Remove only the library entry, not the local file")} onClick={() => void deleteGalleryResult(record.id)}>{t("移除", "Remove")}</button>
                    </div>
                  </div>
                </article>
              ))}
              {!visibleGalleryItems.length && <p className="gallery-empty">{t("此文件夹尚无图片，可将现有图片移入，或将它设为自动归类目标。", "This folder is empty. Move images here or select it as the automatic destination.")}</p>}
            </div>
            </>
          ) : (
            <div className="gallery-empty"><span>◫</span><strong>{t("图库还是空的", "The library is empty")}</strong><p>{nativeBridge ? t("工作台、导出或悬浮结果生成的图片会出现在这里。", "Images created by the workbench, exports or floating results will appear here.") : t("工作台压缩或导出的图片会出现在这里。", "Images optimised or exported from the workbench will appear here.")}</p><button type="button" onClick={() => setView("workspace")}>{t("去压缩图片", "Optimise images")}</button></div>
          )}
        </section>
      ) : view.startsWith("plugin:") ? (
        <section className="plugin-workspace" aria-label={t("插件工作台", "Plugin workbench")}>
          {(() => { const plugin = workspacePlugins.find((item) => `plugin:${item.id}` === view); if (!plugin) return null; return <><header><div><span className="section-index">PLUGIN / TRUSTED RUNTIME</span><h1>{desktopPreferences.language === "zh" ? plugin.nameZh : plugin.nameEn}</h1></div><button type="button" onClick={() => { if (nativeBridge) void nativeBridge.showPreferencesWindow("plugins"); else { setPreferenceSection("plugins"); setView("preferences"); } }}>{t("管理插件", "Manage plugins")}</button></header><PluginRuntime plugin={plugin} bridge={nativeBridge} language={desktopPreferences.language} theme={resolveTheme(desktopPreferences.theme)} /></>; })()}
        </section>
      ) : (
        <section className="preferences-page clop-preferences" aria-label={t("PicLite 应用设置", "PicLite preferences")}>
          <aside className="preferences-sidebar">
            <div className="preferences-sidebar-title"><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span><strong>{t("设置", "Settings")}</strong></div>
            <nav aria-label={t("设置分类", "Preference categories")}>
              {([
                ["general", "⚙", t("通用", "General")],
                ["clipboard", "▣", t("剪贴板", "Clipboard")],
                ["files", "▱", t("文件处理", "File handling")],
                ["images", "▧", t("图片", "Images")],
                ["dropzone", "◫", t("拖放区域", "Drop Zone")],
                ["floating", "▤", t("悬浮结果", "Floating Results")],
                ["hosting", "⇧", t("图床上传", "Image Hosting")],
                ["plugins", "◇", t("插件", "Plugins")],
                ["shortcuts", "⌘", t("快捷键", "Keyboard Shortcuts")],
                ["about", "ⓘ", t("关于", "About")],
              ] as const).filter(([value]) => nativeBridge || !["clipboard", "files", "dropzone", "floating", "hosting", "shortcuts"].includes(value)).map(([value, icon, label]) => <button type="button" key={value} className={preferenceSection === value ? "active" : ""} onClick={() => setPreferenceSection(value)}><span>{icon}</span>{label}</button>)}
            </nav>
            <small>PicLite {APP_VERSION}<br />{nativeBridge ? "Tauri 2 · Rust" : t("浏览器 · 本地处理", "Browser · local processing")}</small>
          </aside>

          <div className="preferences-content clop-preferences-content">
            {nativeBridge && preferenceSection === "files" && <section className="preference-card">
              <div className="preference-card-heading"><span>{t("图片文件处理", "Image file handling")}</span><small>{t("默认保存规则", "Default placement")}</small></div>
              <div className="preference-row column">
                <div><strong>{t("优化后文件位置", "Optimised file placement")}</strong><small>{t("工作台、拖放区和监测任务统一使用", "Used by the workbench, drop zone and folder watch")}</small></div>
                <div className="preference-segments">
                  <button className={desktopPreferences.exportMode === "same-folder" ? "active" : ""} type="button" onClick={() => setDesktopPreferences((current) => ({ ...current, exportMode: "same-folder" }))}>{t("源文件旁重命名", "Rename beside original")}</button>
                  <button className={desktopPreferences.exportMode === "fixed-folder" ? "active" : ""} type="button" onClick={() => setDesktopPreferences((current) => ({ ...current, exportMode: "fixed-folder" }))}>{t("固定文件夹", "Fixed folder")}</button>
                  <button className={desktopPreferences.exportMode === "overwrite" ? "danger active" : "danger"} type="button" onClick={() => setDesktopPreferences((current) => ({ ...current, exportMode: "overwrite" }))}>{t("覆盖源文件", "Replace original")}</button>
                </div>
              </div>
              {desktopPreferences.exportMode !== "overwrite" && <div className="preference-row">
                <div><strong>{t("文件名后缀", "Filename suffix")}</strong><small>{t("例如 photo-piclite.jpg", "For example photo-piclite.jpg")}</small></div>
                <input className="preference-input" value={desktopPreferences.exportSuffix} onChange={(event) => setDesktopPreferences((current) => ({ ...current, exportSuffix: event.target.value }))} />
              </div>}
              {desktopPreferences.exportMode !== "overwrite" && <div className="preference-row">
                <div><strong>{t("重命名模板", "Rename template")}</strong><small>{t("支持 {name} {suffix} {date} {time} {datetime} {size} {width} {height} {ext}", "Supports {name} {suffix} {date} {time} {datetime} {size} {width} {height} {ext}")}</small></div>
                <input className="preference-input" value={desktopPreferences.renameTemplate} onChange={(event) => setDesktopPreferences((current) => ({ ...current, renameTemplate: event.target.value }))} placeholder="{name}{suffix}" />
              </div>}
              {desktopPreferences.exportMode === "fixed-folder" && <div className="preference-row">
                <div><strong>{t("固定输出文件夹", "Fixed output folder")}</strong><small>{desktopPreferences.exportFolder || t("尚未选择", "Not selected")}</small></div>
                <button className="preference-action" type="button" onClick={chooseExportFolder}>{t("选择文件夹", "Choose folder")}</button>
              </div>}
              {desktopPreferences.exportMode === "overwrite" && <label className="preference-row clickable"><div><strong>{t("覆盖前再次确认", "Confirm before replacing")}</strong><small>{t("覆盖操作无法撤销", "Replacing a file cannot be undone")}</small></div><button className={`switch ${desktopPreferences.confirmOverwrite ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.confirmOverwrite} onClick={() => setDesktopPreferences((current) => ({ ...current, confirmOverwrite: !current.confirmOverwrite }))}><i /></button></label>}
            </section>}

            {preferenceSection === "images" && <section className="preference-card">
              <div className="preference-card-heading"><span>{t("工作台性能", "Workbench performance")}</span></div>
              <BatchPerformanceSettings language={desktopPreferences.language} queue={batchMemoryQueue} readMemory={nativeBridge?.getSystemMemory} />
            </section>}

            {(preferenceSection === "clipboard" || preferenceSection === "images") && <section className="preference-card">
              <div className="preference-card-heading"><span>{preferenceSection === "clipboard" ? t("剪贴板优化", "Clipboard optimiser") : t("图片优化", "Image optimisation")}</span><small>{t("全局保护策略", "Global safeguards")}</small></div>
              <label className="preference-row clickable">
                <div><strong>{t("避免无意义地变大", "Avoid unnecessary size increases")}</strong><small>{t("普通优化会保留更小的原图；明确改格式、尺寸或水印时始终按设置输出", "Keep the smaller original for ordinary optimisation; explicit format, resize, or watermark changes are always honoured")}</small></div>
                <button className={`switch ${(nativeBridge ? desktopPreferences.preventLarger : settings.preventLarger) ? "on" : ""}`} type="button" role="switch" aria-checked={nativeBridge ? desktopPreferences.preventLarger : settings.preventLarger} onClick={() => { const preventLarger = !(nativeBridge ? desktopPreferences.preventLarger : settings.preventLarger); setDesktopPreferences((current) => ({ ...current, preventLarger })); if (!nativeBridge) setSettings((current) => ({ ...current, preventLarger })); }}><i /></button>
              </label>
              {nativeBridge && <label className="preference-row clickable">
                <div><strong>{t("监听剪贴板图片", "Enable clipboard optimiser")}</strong><small>{t("复制新图片后按当前参数自动优化，并把结果放回剪贴板", "Optimise newly copied images with the current settings and copy the result back")}</small></div>
                <button className={`switch ${desktopPreferences.clipboardWatcherEnabled ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.clipboardWatcherEnabled} onClick={() => setDesktopPreferences((current) => ({ ...current, clipboardWatcherEnabled: !current.clipboardWatcherEnabled }))}><i /></button>
              </label>}
              {nativeBridge && preferenceSection === "clipboard" && <ClipboardSourceControls language={desktopPreferences.language} office={desktopPreferences.clipboardExcludeOffice} apps={desktopPreferences.clipboardExcludedApps} onOfficeChange={value => setDesktopPreferences(current => ({ ...current, clipboardExcludeOffice: value }))} onAppsChange={apps => setDesktopPreferences(current => ({ ...current, clipboardExcludedApps: apps }))} />}
              {nativeBridge && preferenceSection === "clipboard" && <label className="preference-row clickable"><div><strong>{t("自动复制压缩结果到剪贴板", "Automatically copy compressed results")}</strong><small>{t("悬浮窗压缩后自动复制最终图片；批量复制最后一张成功结果", "Copy the final floating result; batches copy the last successful image")}</small></div><button className={`switch ${desktopPreferences.autoCopyDropResults ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.autoCopyDropResults} onClick={() => setDesktopPreferences(current => ({ ...current, autoCopyDropResults: !current.autoCopyDropResults }))}><i /></button></label>}
            </section>}

            {(preferenceSection === "general" || (nativeBridge && preferenceSection === "floating")) && <section className="preference-card">
              <div className="preference-card-heading"><span>{preferenceSection === "floating" ? t("悬浮结果", "Floating Results") : t("外观与通用", "Appearance and general")}</span><small>{preferenceSection === "floating" ? t("外观与交互", "Appearance and behaviour") : t("窗口、系统与界面偏好", "Window, system and appearance preferences")}</small></div>
              {preferenceSection === "general" && <>
                <InterfaceTypographyControls language={desktopPreferences.language} bridge={nativeBridge}/>
                {nativeBridge && <>
                <label className="preference-row clickable"><div><strong>{t("在任务栏 / Dock 显示", "Show in taskbar / Dock")}</strong><small>{desktopPreferences.showInTaskbarDock ? t("开启后主窗口失焦不隐藏，可从任务栏或 Dock 随时切换回来", "Keep the main window visible after focus changes and return from the taskbar or Dock") : t("关闭后不占用任务栏或 Dock，主窗口失焦时隐藏到托盘 / 菜单栏", "Hide the main window to the tray or menu bar when it loses focus")}</small></div><button className={`switch ${desktopPreferences.showInTaskbarDock ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.showInTaskbarDock} onClick={() => setDesktopPreferences((current) => ({ ...current, showInTaskbarDock: !current.showInTaskbarDock }))}><i /></button></label>
                <div className="preference-row"><div><strong>{t("自动检查更新", "Automatic update checks")}</strong><small>{t("按设定频率检查 GitHub Releases；手动检查始终显示结果", "Check GitHub Releases at the selected interval; manual checks always show a result")}</small></div><select value={desktopPreferences.updateCheckFrequency} onChange={(event) => { const updateCheckFrequency = event.target.value as UpdateCheckFrequency; setDesktopPreferences((current) => ({ ...current, updateCheckFrequency, autoCheckUpdates: updateCheckFrequency !== "never" })); }}><option value="startup">{t("打开软件时", "When PicLite opens")}</option><option value="daily">{t("每天", "Daily")}</option><option value="weekly">{t("每周", "Weekly")}</option><option value="never">{t("不自动检查", "Never")}</option></select></div>
                </>}
              </>}
              <div className="preference-row column">
                <div><strong>{t("主题", "Appearance")}</strong><small>{t("可跟随 Windows / macOS 系统外观", "Can follow the Windows or macOS appearance")}</small></div>
                <div className="preference-segments">
                  {([['system', t('跟随系统', 'System')], ['light', t('浅色', 'Light')], ['dark', t('深色', 'Dark')]] as const).map(([value, label]) => <button className={desktopPreferences.theme === value ? "active" : ""} type="button" key={value} onClick={() => setDesktopPreferences((current) => ({ ...current, theme: value }))}>{label}</button>)}
                </div>
              </div>
              <div className="preference-row column">
                <div><strong>{t("界面配色", "Colour theme")}</strong><small>{t("纯白与多种配色可选；液态玻璃使用中性透明材质", "Choose pure white or a colour palette; Liquid Glass stays neutral")}</small></div>
                <div className="palette-picker">
                  {([
                    ['white', t('纯白', 'Pure white'), t('纯净 · 中性', 'Clean · neutral')],
                    ['graphite', t('石墨蓝', 'Graphite'), t('克制 · 清晰', 'Neutral · crisp')],
                    ['mist', t('雾蓝', 'Mist blue'), t('轻盈 · 通透', 'Light · airy')],
                    ['violet', t('紫晶', 'Violet'), t('柔和 · 现代', 'Soft · modern')],
                    ['green', t('经典绿', 'Classic green'), t('原有品牌色', 'Original palette')],
                  ] as const).map(([value, label, note]) => <button className={`palette-choice ${value} ${desktopPreferences.colorTheme === value ? "active" : ""}`} type="button" key={value} aria-pressed={desktopPreferences.colorTheme === value} onClick={() => setDesktopPreferences((current) => ({ ...current, colorTheme: value }))}><span className="palette-swatch" aria-hidden="true"><i /><i /><i /></span><span><strong>{label}</strong><small>{note}</small></span></button>)}
                </div>
              </div>
              <div className="preference-row column">
                <div><strong>{t("语言 / Language", "Language / 语言")}</strong><small>{t("切换全部界面和常用操作的显示语言", "Switch the language used throughout PicLite")}</small></div>
                <div className="preference-segments">
                  <button className={desktopPreferences.language === "zh" ? "active" : ""} type="button" onClick={() => setDesktopPreferences((current) => ({ ...current, language: "zh" }))}>中文</button>
                  <button className={desktopPreferences.language === "en" ? "active" : ""} type="button" onClick={() => setDesktopPreferences((current) => ({ ...current, language: "en" }))}>English</button>
                </div>
              </div>
              <div className="preference-row column">
                <div><strong>{t("界面密度", "Interface density")}</strong><small>{t("自动模式优先保证字号清晰", "Auto keeps text readable and tightens only when necessary")}</small></div>
                <div className="preference-segments">
                  {([['auto', t('自动', 'Auto')], ['comfortable', t('标准', 'Comfortable')], ['compact', t('紧凑', 'Compact')]] as const).map(([value, label]) => <button className={desktopPreferences.density === value ? "active" : ""} type="button" key={value} onClick={() => setDesktopPreferences((current) => ({ ...current, density: value }))}>{label}</button>)}
                </div>
              </div>
              {nativeBridge && <><div className="preference-row column">
                <div><strong>{t("悬浮结果主题", "Floating result appearance")}</strong><small>{t("可以独立于主窗口选择主题", "Can use a different appearance from the main window")}</small></div>
                <div className="preference-segments">
                  {([['system', t('跟随系统', 'System')], ['light', t('浅色', 'Light')], ['dark', t('深色', 'Dark')]] as const).map(([value, label]) => <button className={desktopPreferences.dockTheme === value ? "active" : ""} type="button" key={value} onClick={() => setDesktopPreferences((current) => ({ ...current, dockTheme: value }))}>{label}</button>)}
                </div>
              </div>
              {preferenceSection === "floating" && <label className="preference-row clickable"><div><strong>{t("允许截图 / 录屏捕获", "Allow screenshot / recording capture")}</strong><small>{desktopPreferences.allowFloatingCapture ? t("悬浮窗会出现在系统截图和录屏中", "The floating window can appear in screenshots and recordings") : t("系统截图和录屏会隐藏悬浮窗；部分第三方工具可能不遵守", "OS screenshots and recordings hide the floating window; some third-party tools may ignore this")}</small></div><button className={`switch ${desktopPreferences.allowFloatingCapture ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.allowFloatingCapture} onClick={() => setDesktopPreferences((current) => ({ ...current, allowFloatingCapture: !current.allowFloatingCapture }))}><i /></button></label>}
              <label className="preference-row"><div><strong>{t("结果自动收起", "Dismiss result after")}</strong><small>{t("设为 0 秒则不自动收起", "Set to 0 to keep results visible")}</small></div><span className="preference-number"><input type="number" min="0" max="120" step="1" value={desktopPreferences.floatingResultSeconds} onChange={(event) => setDesktopPreferences((current) => ({ ...current, floatingResultSeconds: Math.max(0, Math.min(120, Number(event.target.value) || 0)) }))} /> {t("秒", "sec")}</span></label>
              </>}
            </section>}

            {nativeBridge && preferenceSection === "hosting" && <section className="preference-card upload-preference-card">
              <div className="preference-card-heading"><span>{t("图床上传", "Image hosting")}</span><small>WebDAV · S3 · R2 · OSS · FTP · SFTP</small></div>
              <div className="preference-row column">
                <div><strong>{t("服务类型", "Provider")}</strong><small>{t("从工作台或图库直接上传并复制链接", "Upload from the workbench or library and copy the URL")}</small></div>
                <div className="preference-segments upload-provider-segments">
                  {([['webdav', 'WebDAV'], ['s3', 'S3 / MinIO'], ['r2', 'Cloudflare R2'], ['oss', t('阿里云 OSS', 'Alibaba Cloud OSS')], ['ftp', 'FTP'], ['sftp', 'SFTP']] as const).map(([value, label]) => <button className={uploadSettings.provider === value ? "active" : ""} type="button" key={value} onClick={() => setUploadSettings((current) => ({ ...current, provider: value, region: value === "r2" ? "auto" : value === "s3" && current.region === "auto" ? "us-east-1" : current.region, port: value === "ftp" ? 21 : value === "sftp" ? 22 : current.port }))}>{label}</button>)}
                </div>
              </div>
              <div className="upload-grid">
                <label className="upload-field wide"><span>{t("服务地址", "Endpoint")}</span><input type="text" value={uploadSettings.endpoint} placeholder={uploadSettings.provider === "webdav" ? "https://dav.example.com/remote.php/dav/files/user" : uploadSettings.provider === "r2" ? "https://ACCOUNT_ID.r2.cloudflarestorage.com" : uploadSettings.provider === "s3" ? "https://s3.amazonaws.com / https://minio.example.com" : uploadSettings.provider === "oss" ? "https://oss-cn-hangzhou.aliyuncs.com" : "server.example.com"} onChange={(event) => setUploadSettings((current) => ({ ...current, endpoint: event.target.value }))} /></label>
                {(uploadSettings.provider === "s3" || uploadSettings.provider === "r2" || uploadSettings.provider === "oss") && <label className="upload-field"><span>Bucket</span><input type="text" value={uploadSettings.bucket} placeholder="images" onChange={(event) => setUploadSettings((current) => ({ ...current, bucket: event.target.value }))} /></label>}
                {(uploadSettings.provider === "s3" || uploadSettings.provider === "r2") && <label className="upload-field"><span>Region</span><input type="text" value={uploadSettings.region} placeholder={uploadSettings.provider === "r2" ? "auto" : "us-east-1"} onChange={(event) => setUploadSettings((current) => ({ ...current, region: event.target.value }))} /></label>}
                {(uploadSettings.provider === "s3" || uploadSettings.provider === "r2" || uploadSettings.provider === "oss") && <label className="upload-field"><span>Access Key ID</span><input type="text" value={uploadSettings.accessKey} autoComplete="off" onChange={(event) => setUploadSettings((current) => ({ ...current, accessKey: event.target.value }))} /></label>}
                {(uploadSettings.provider === "webdav" || uploadSettings.provider === "ftp" || uploadSettings.provider === "sftp") && <label className="upload-field"><span>{t("用户名", "Username")}</span><input type="text" value={uploadSettings.username} autoComplete="username" onChange={(event) => setUploadSettings((current) => ({ ...current, username: event.target.value }))} /></label>}
                {(uploadSettings.provider === "ftp" || uploadSettings.provider === "sftp") && <label className="upload-field"><span>{t("端口", "Port")}</span><input type="number" min="1" max="65535" value={uploadSettings.port} onChange={(event) => setUploadSettings((current) => ({ ...current, port: Number(event.target.value) }))} /></label>}
                {uploadSettings.provider === "sftp" && <label className="upload-field wide"><span>{t("SSH 私钥路径（可选）", "SSH private key path (optional)")}</span><input type="text" value={uploadSettings.keyPath} placeholder={t("留空时使用密码", "Leave blank to use a password")} onChange={(event) => setUploadSettings((current) => ({ ...current, keyPath: event.target.value }))} /></label>}
                <label className="upload-field"><span>{uploadSettings.provider === "s3" || uploadSettings.provider === "r2" || uploadSettings.provider === "oss" ? "Secret Access Key" : t("密码", "Password")}</span><input type="password" value={uploadSecret} autoComplete="new-password" placeholder={t("保存后下次自动读取", "Saved securely for next launch")} onChange={(event) => setUploadSecret(event.target.value)} /></label>
                {uploadSettings.provider === "s3" && <label className="upload-field upload-check"><input type="checkbox" checked={uploadSettings.pathStyle} onChange={(event) => setUploadSettings((current) => ({ ...current, pathStyle: event.target.checked }))} /><span>{t("使用 Path-style（MinIO / 自建 S3 常用）", "Use path-style URLs (common for MinIO/self-hosted S3)")}</span></label>}
                <label className="upload-field"><span>{t("远端目录", "Remote folder")}</span><input type="text" value={uploadSettings.remotePath} placeholder="piclite" onChange={(event) => setUploadSettings((current) => ({ ...current, remotePath: event.target.value }))} /></label>
                <label className="upload-field wide"><span>{t("公开访问地址（可选）", "Public base URL (optional)")}</span><input type="text" value={uploadSettings.publicBaseUrl} placeholder="https://img.example.com" onChange={(event) => setUploadSettings((current) => ({ ...current, publicBaseUrl: event.target.value }))} /><small>{t("用于生成最终图片链接；留空则返回服务地址。", "Used to build the final image URL; leave blank to use the provider URL.")}</small></label>
              </div>
              <div className="upload-save-row"><p className="upload-security-note"><span>◉</span> {t("配置和凭证保存在当前系统用户的 PicLite 配置目录，不会同步到云端。", "Configuration and credentials stay in the current user's PicLite config directory and are never synced.")}</p><button className="preference-action" type="button" disabled={!nativeBridge} onClick={() => void saveUploadProfile()}>{uploadProfileSaved ? t("✓ 已保存 · 再次保存", "✓ Saved · Save again") : t("保存到本机", "Save locally")}</button></div>
            </section>}

            {nativeBridge && (preferenceSection === "general" || preferenceSection === "dropzone") && <section className="preference-card">
              <div className="preference-card-heading"><span>{preferenceSection === "dropzone" ? t("拖放区域", "Drop Zone") : t("系统托盘", "System tray")}</span><small>{t("后台常驻行为", "Background behaviour")}</small></div>
              <label className="preference-row clickable"><div><strong>{t("开机自启动", "Launch at login")}</strong><small>{t("登录系统后静默进入托盘", "Start quietly in the tray after login")}</small></div><button className={`switch ${desktopPreferences.launchAtStartup ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.launchAtStartup} onClick={() => void toggleAutostart()}><i /></button></label>
              <div className="preference-row"><div><strong>{t("全局拖放区与悬浮结果", "Global drop zone and floating results")}</strong><small>{t("把图片拖到右下角热区，优化结果会继续显示可调操作", "Drop images on the bottom-right target and continue editing the result")}</small></div><button className="preference-action" type="button" onClick={() => void nativeBridge?.showDropzoneWindow()}>{t("立即打开", "Open now")}</button></div>
            </section>}

            {preferenceSection === "plugins" && <section className="preference-card plugin-preference-card">
              <div className="preference-card-heading"><span>{t("工作台插件", "Workbench plugins")}</span><small>{t("HTML / JavaScript 直接在可信插件容器中运行，不再使用 iframe", "HTML / JavaScript runs directly in a trusted plugin container, without iframes")}</small></div>
              {availableWorkspacePlugins.map((plugin) => <div className="preference-row plugin-row" key={plugin.id}><div>{plugin.kind === "builtin" ? <strong>{pluginLabel(plugin)}</strong> : <input className="plugin-name-input" aria-label={t("插件名称", "Plugin name")} value={desktopPreferences.language === "zh" ? plugin.nameZh : plugin.nameEn} onChange={(event) => { const name = event.target.value; setWorkspacePlugins((current) => current.map((item) => item.id === plugin.id ? { ...item, nameZh: name, nameEn: name } : item)); }} />}<small>{plugin.kind === "builtin" ? t("内置插件", "Built-in plugin") : plugin.kind === "url" ? plugin.url : t("本地可信插件", "Local trusted plugin")}</small></div><div className="plugin-row-actions"><button type="button" aria-label={t("上移插件", "Move plugin up")} disabled={availableWorkspacePlugins[0]?.id===plugin.id} onClick={()=>movePluginInSettings(plugin.id,-1)}>↑</button><button type="button" aria-label={t("下移插件", "Move plugin down")} disabled={availableWorkspacePlugins[availableWorkspacePlugins.length-1]?.id===plugin.id} onClick={()=>movePluginInSettings(plugin.id,1)}>↓</button><button className={`switch ${plugin.enabled ? "on" : ""}`} type="button" role="switch" aria-checked={plugin.enabled} onClick={() => setWorkspacePlugins((current) => current.map((item) => item.id === plugin.id ? { ...item, enabled: !item.enabled } : item))}><i /></button>{plugin.kind !== "builtin" && <button className="preference-action danger" type="button" onClick={() => setWorkspacePlugins((current) => current.filter((item) => item.id !== plugin.id))}>{t("移除", "Remove")}</button>}</div></div>)}
              <div className="plugin-import-panel"><button className="preference-action" type="button" onClick={() => pluginInputRef.current?.click()}>{t("导入 HTML / JS / manifest.json", "Import HTML / JS / manifest.json")}</button><span>{t("或添加网页插件", "or add a web plugin")}</span><input value={pluginName} onChange={(event) => setPluginName(event.target.value)} placeholder={t("自定义插件名称", "Custom plugin name")} /><input value={pluginUrl} onChange={(event) => setPluginUrl(event.target.value)} placeholder="https://banner.xmit.dev/" /><button className="preference-action" type="button" onClick={() => void addUrlPlugin()}>{t("读取并添加", "Fetch and add")}</button></div>
              <p className="plugin-security-note">{t("非 iframe 插件拥有页面脚本执行能力，只安装你信任的 HTML / JavaScript。插件需要宿主能力时可调用 window.PicLitePlugin.post()。", "Non-iframe plugins can execute page scripts. Install only HTML / JavaScript you trust. Plugins can request host capabilities with window.PicLitePlugin.post().")}</p>
            </section>}

            {nativeBridge && preferenceSection === "shortcuts" && <section className="preference-card">
              <div className="preference-card-heading"><span>{t("全局快捷键", "Keyboard shortcuts")}</span><small>{t("窗口隐藏后仍然有效", "Available while windows are hidden")}</small></div>
              <label className="preference-row clickable"><div><strong>{t("启用全局快捷键", "Enable global shortcuts")}</strong><small>{t("发生冲突时可以关闭或重新录制", "Disable or record another combination if a shortcut conflicts")}</small></div><button className={`switch ${desktopPreferences.shortcutsEnabled ? "on" : ""}`} type="button" role="switch" aria-checked={desktopPreferences.shortcutsEnabled} onClick={() => setDesktopPreferences((current) => ({ ...current, shortcutsEnabled: !current.shortcutsEnabled }))}><i /></button></label>
              {([
                ["shortcutShow", t("显示主窗口", "Show main window"), t("从任何软件快速唤起 PicLite", "Open PicLite from any application")],
                ["shortcutPaste", t("压缩剪贴板图片", "Optimise clipboard image"), t("不启用剪贴板监听也能立即压缩当前图片，并在悬浮窗显示结果", "Optimise the current image and show the result without enabling clipboard monitoring")],
                ["shortcutDock", t("打开 / 关闭悬浮窗", "Toggle floating window"), t("用同一快捷键显示或隐藏图片优化悬浮窗", "Use the same shortcut to show or hide the floating optimiser")],
                ["shortcutGallery", t("打开图库", "Open library"), t("直接打开本地压缩结果图库", "Open the local result library")],
                ["shortcutUpload", t("上传当前悬浮结果", "Upload current floating result"), t("使用已保存的图床配置上传并复制链接", "Upload with the saved image-host profile and copy the URL")],
              ] as const).map(([preference, title, note]) => <div className="preference-row shortcut-row" key={preference}><div><strong>{title}</strong><small>{note}</small></div><button className={`shortcut-recorder ${recordingShortcut === preference ? "recording" : ""}`} type="button" disabled={!desktopPreferences.shortcutsEnabled} aria-pressed={recordingShortcut === preference} onClick={() => setRecordingShortcut((current) => current === preference ? null : preference)}>{recordingShortcut === preference ? t("请按快捷键…", "Press shortcut…") : shortcutLabel(desktopPreferences[preference], nativeBridge?.platform || "win32")}</button></div>)}
              <p className="shortcut-help">{t("点击组合键后直接按新的按键；Delete 清除，Esc 取消。快捷键必须包含 Ctrl/⌘ 或 Alt。", "Click a shortcut and press a new combination. Delete clears it, Esc cancels. Shortcuts must include Ctrl/⌘ or Alt.")}</p>
            </section>}

            {preferenceSection === "about" && <section className="preference-card about-card">
              <div className="preference-card-heading"><span>{t("关于 PicLite", "About PicLite")}</span><small>{t("版本与运行环境", "Version and runtime")}</small></div>
              <div className="about-product"><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span><div><strong>{t("PicLite 图轻", "PicLite")} · v{APP_VERSION}</strong><small>{t(`更新日期 ${APP_RELEASE_DATE}`, `Updated ${APP_RELEASE_DATE}`)} · Tauri 2 + Rust</small></div><em>OPEN SOURCE</em></div>
              <p>{t("图片在本机处理，不上传到 PicLite 服务器。桌面端使用系统 WebView，因此安装包不携带完整浏览器内核。", "Images are processed locally and are never uploaded to PicLite. The desktop app uses the system WebView instead of bundling a browser engine.")}</p>
              <p className="license-note">{t("PicLite 以 GPL-3.0-or-later 开源；自动化工作流参考 FuzzyIdeas 的 Clop，PicLite 保留独立品牌和跨平台实现。", "PicLite is open source under GPL-3.0-or-later. Its automation workflow is inspired by FuzzyIdeas' Clop while retaining independent branding and a cross-platform implementation.")}</p>
              <div className="about-links"><button type="button" onClick={() => openReleasePage("https://github.com/amiaoapp/PicLite")}>{t("GitHub 项目", "GitHub project")}</button><button type="button" onClick={() => openReleasePage("https://github.com/amiaoapp/PicLite/blob/main/LICENSE")}>{t("GPLv3 许可", "GPLv3 license")}</button><button type="button" onClick={() => showToast(`PicLite ${APP_VERSION} · Tauri 2 + Rust`)}>{t("版本信息", "Version information")}</button>{nativeBridge && (updateInfo?.available ? <UpdateButton key={updateInfo.latestVersion} api={nativeBridge} info={updateInfo} t={t} onError={showToast} /> : <button type="button" disabled={checkingUpdate} onClick={() => void checkForUpdates(true)}>{checkingUpdate ? t("检查中…", "Checking…") : t("检查更新", "Check for updates")}</button>)}</div>
            </section>}
          </div>
        </section>
      )}

      {interfaceStyle === "studio" && <StudioStatus count={items.length} saving={selected?.outputBytes ? formatBytes(selected.outputBytes) : t("等待图片", "Waiting for images")} language={desktopPreferences.language} />}
      {presetDialogOpen && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPresetDialogOpen(false); }}><form className="preset-dialog" onSubmit={(event) => { event.preventDefault(); saveCustomPreset(); }}><span className="eyebrow">SAVE PRESET</span><h2>{t("保存当前压缩参数", "Save current compression settings")}</h2><p>{t("目标大小、画质、尺寸、格式、元数据和水印会一起保存，下次启动仍然可用。", "Target size, quality, dimensions, format, metadata and watermark settings are saved for future launches.")}</p><input autoFocus value={presetName} maxLength={24} placeholder={t("例如：报名照 200 KB", "For example: application photo 200 KB")} onChange={(event) => setPresetName(event.target.value)} /><div><button type="button" onClick={() => setPresetDialogOpen(false)}>{t("取消", "Cancel")}</button><button className="primary" type="submit" disabled={!presetName.trim()}>{t("保存预设", "Save preset")}</button></div></form></div>}
      {galleryPreview && <div className="gallery-lightbox" role="dialog" aria-modal="true" aria-label={t(`预览 ${galleryPreview.name}`, `Preview ${galleryPreview.name}`)} onMouseDown={(event) => { if (event.target === event.currentTarget) setGalleryPreviewId(null); }}>
        <header><div><span>QUICK LOOK</span><strong title={galleryPreview.name}>{galleryPreview.name}</strong></div><button type="button" aria-label={t("关闭预览", "Close preview")} title={t("关闭（Esc）", "Close (Esc)")} onClick={() => setGalleryPreviewId(null)}>×</button></header>
        <div className="gallery-lightbox-image"><img src={galleryPreview.previewUrl} alt={galleryPreview.name} /></div>
        <footer><span>{galleryPreview.width} × {galleryPreview.height} · {formatBytes(galleryPreview.outputBytes)} <b>{sizeChangeLabel(galleryPreview.originalBytes, galleryPreview.outputBytes)}</b></span><div><button type="button" title={t("上一张（←）", "Previous (←)")} onClick={() => { const index = galleryItems.findIndex((item) => item.id === galleryPreview.id); const next = galleryItems[(index - 1 + galleryItems.length) % galleryItems.length]; setGallerySelectedId(next.id); setGalleryPreviewId(next.id); }}>←</button><button type="button" onClick={() => void copyGalleryResult(galleryPreview)}>⧉ {t("复制结果图", "Copy result")}</button>{nativeBridge && (galleryPreview.outputPath || galleryPreview.sourcePath) && <button type="button" onClick={() => void nativeBridge.revealPath(galleryPreview.outputPath || galleryPreview.sourcePath!)}>⌑ {t("定位", "Reveal")}</button>}<button type="button" title={t("下一张（→）", "Next (→)")} onClick={() => { const index = galleryItems.findIndex((item) => item.id === galleryPreview.id); const next = galleryItems[(index + 1) % galleryItems.length]; setGallerySelectedId(next.id); setGalleryPreviewId(next.id); }}>→</button></div></footer>
      </div>}
      {dragging && <div className="drag-overlay" onDragLeave={() => setDragging(false)}><div><span>＋</span><strong>{nativeBridge ? t("松开即可加入图片或视频", "Drop to add images or videos") : t("松开即可加入图片", "Drop to add images")}</strong><small>{nativeBridge ? t("支持同时导入多个文件", "Multiple files supported") : t("支持同时导入多张", "Multiple images supported")}</small></div></div>}
      {toast && <div className="toast" role="status"><span>✓</span>{toast}</div>}
    </main>
  );
}
