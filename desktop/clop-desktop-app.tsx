import { BatchPerformanceSettings } from "../app/batch-performance-settings";
import { UpdateButton } from "./update-button";
import type { UpdateInfo } from "./update-types";
import { ClipboardSourceControls } from "./clipboard-source-controls";
import { clipboardImageFile, type ClipboardImageMetadata } from "../app/clipboard-image";
import { shortcutFromEvent, shortcutLabel } from "./shortcuts";
import type { ShortcutKeyEvent } from "./shortcuts";
import { InterfaceTypographyControls, useInterfaceTypography } from "../app/interface-typography-controls";
import "../app/interface-typography.css";
import { useLiquidGlassTheme } from "../app/liquid-glass-theme";
import { PointerEvent as ReactPointerEvent, createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getLaunchAtLogin, setLaunchAtLogin } from "./launch-at-login";
import { useClipboardMonitor } from "./use-clipboard-monitor";
import { Icon } from "./clop-icons";
import { copyImageWithFeedback } from "./operation-feedback";
import type { OperationFeedbackTone } from "./operation-feedback";
import { nextReencodeSource } from "./result-source";
import { FloatingResultEditor } from "./floating-result-editor";
import { renderSavedCover } from "../app/cover-preset";
import { useFloatingTone } from "./use-floating-tone";
import { useFloatingPointer } from "./use-floating-pointer";
import { promoteFloatingResult } from "./floating-result-order";
import { floatingRadius, floatingAlphaMask } from "./floating-appearance";
import { createAutomaticResultCopier } from "./automatic-result-copy";
import { FloatingIconDrag, rememberFloatingSize } from "./floating-window-state";
import { fileName, formatBytes, loadSettings, nativePathIdentity, resolveOptimisationPreset, saveSettings, subscribeSettings, toNativeFormat, tr } from "./clop-store";
import type { DesktopSettings, FloatingAction, FloatingWatermark, ImageFormat, Language, OptimisationPreset, PicLiteBridge, QuickCompressResult, QuickCompressSettings, StoredUploadProfile } from "./clop-types";
import {
  DEFAULT_VIDEO_PRESET,
  formatDuration,
  isVideoPath,
  videoModeQuality,
  type FfmpegStatus,
  type VideoAudioMode,
  type VideoCompressMode,
  type VideoCompressRequest,
  type VideoOutputFormat,
  type VideoPreset,
  type VideoProgressEvent,
} from "../app/video-formats";
import packageManifest from "../package.json";

type ResultItem = QuickCompressResult & {
  id: string;
  kind?: "image" | "video";
  jobId?: string;
  originalSource?: string;
  reencodeSource?: string;
  editorQuality?: number;
  preview?: string;
  width?: number;
  height?: number;
  durationSecs?: number;
  encoderUsed?: string;
  videoProgress?: VideoProgressEvent;
  videoFormat?: VideoOutputFormat;
  videoScale?: number;
  history?: ResultItem[];
  smartCompression?: boolean;
  formatChoice?: ImageFormat | "auto";
  status: "working" | "done" | "error";
};

const bridge = window.picLite as unknown as PicLiteBridge | undefined;

type SystemFontInfo = { family: string; path: string; faceIndex: number };
type WorkspacePlugin = { id: string; nameZh: string; nameEn: string; kind: "builtin" | "html" | "url"; enabled: boolean; source?: string; url?: string };
const WORKSPACE_PLUGINS_KEY = "piclite.workspacePlugins.v2";
const LEGACY_WORKSPACE_PLUGINS_KEY = "piclite.workspacePlugins.v1";
const REQUESTED_SETTINGS_SECTION_KEY = "piclite.preferences.requested-section";
const APP_VERSION = packageManifest.version;
const APP_RELEASE_DATE = packageManifest.releaseDate;
const LAST_UPDATE_CHECK_KEY = "piclite.update.last-checked.v1";
const loadedFontFaces = new Set<string>();
const BUILTIN_WORKSPACE_PLUGINS: WorkspacePlugin[] = [
  { id: "watcher", nameZh: "文件夹监测", nameEn: "Folder watch", kind: "builtin", enabled: false },
  { id: "rename", nameZh: "图片批量重命名", nameEn: "Batch image rename", kind: "builtin", enabled: false },
  { id: "convert", nameZh: "格式转换", nameEn: "Format converter", kind: "builtin", enabled: false },
  { id: "resize", nameZh: "尺寸调整与扩图", nameEn: "Resize & enlarge", kind: "builtin", enabled: false },
  { id: "gallery", nameZh: "图库", nameEn: "Library", kind: "builtin", enabled: false },
];
const SPONSOR_METHODS = [
  { id: "alipay", image: "/sponsor/alipay.png", zh: "支付宝", en: "Alipay" },
  { id: "wechat-pay", image: "/sponsor/wechat-pay.png", zh: "微信支付", en: "WeChat Pay" },
  { id: "wechat-reward", image: "/sponsor/wechat-reward.png", zh: "微信赞赏码", en: "WeChat Reward" },
  { id: "tron", image: "/sponsor/tron.png", zh: "USDT (TRC20)", en: "USDT (TRC20)" },
] as const;
const CREATOR_LINKS = [
  { id: "website", icon: "globe", label: "appmiao.com", url: "https://www.appmiao.com" },
  { id: "bilibili", icon: "bilibili", label: "Bilibili", url: "https://space.bilibili.com/6623126" },
  { id: "douyin", icon: "douyin", label: "抖音", url: "https://v.douyin.com/qmJBSlpdlgs/" },
  { id: "youtube", icon: "youtube", label: "YouTube", url: "https://www.youtube.com/@amiaoapp" },
  { id: "x", icon: "x-social", label: "X", url: "https://x.com/amiaoapp" },
  { id: "telegram", icon: "telegram", label: "Telegram", url: "https://t.me/miaoaaaaa" },
] as const;
import { SUPPORTED_IMAGE_PATH } from "../app/image-formats";

function supportedImagePaths(paths: string[]) {
  return [...new Set(paths.filter((path) => SUPPORTED_IMAGE_PATH.test(fileName(path))))];
}

function supportedVideoPaths(paths: string[]) {
  return [...new Set(paths.filter((path) => isVideoPath(path)))];
}

function revokePreview(url?: string) {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

function nextVideoJobId() {
  return `vid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function buildVideoRequest(
  sourcePath: string,
  jobId: string,
  settings: DesktopSettings,
  overrides: Partial<VideoPreset> = {},
): VideoCompressRequest {
  const preset: VideoPreset = { ...DEFAULT_VIDEO_PRESET, ...settings.videoPreset, ...overrides };
  return {
    jobId,
    sourcePath,
    ...preset,
    exportMode: settings.filePlacement,
    exportSuffix: settings.outputSuffix,
    fixedFolder: settings.outputFolder || undefined,
    customFfmpegPath: settings.customFfmpegPath.trim() || undefined,
  };
}

function videoProgressLabel(language: Language, progress?: VideoProgressEvent) {
  if (!progress) return tr(language, "等待视频压缩…", "Queued for video compression…");
  if (progress.stage === "probing") return tr(language, "正在分析视频…", "Probing video…");
  if (progress.stage === "finalising") return tr(language, "正在封装视频…", "Finalising video…");
  const percent = Math.round(Math.max(0, Math.min(100, progress.percent)));
  const parts = [`${percent}%`];
  if (progress.speed) parts.push(progress.speed);
  if (progress.pass) parts.push(tr(language, `第 ${progress.pass} 遍`, `Pass ${progress.pass}`));
  return parts.join(" · ");
}

function videoResolutionValue(maxWidth: number, maxHeight: number) {
  if (maxWidth >= 3840 || maxHeight >= 2160) return "2160";
  if (maxWidth >= 1920 || maxHeight >= 1080) return "1080";
  if (maxWidth >= 1280 || maxHeight >= 720) return "720";
  if (maxWidth >= 854 || maxHeight >= 480) return "480";
  return "0";
}

function videoResolutionBounds(choice: string): { maxWidth: number; maxHeight: number } {
  if (choice === "2160") return { maxWidth: 3840, maxHeight: 2160 };
  if (choice === "1080") return { maxWidth: 1920, maxHeight: 1080 };
  if (choice === "720") return { maxWidth: 1280, maxHeight: 720 };
  if (choice === "480") return { maxWidth: 854, maxHeight: 480 };
  return { maxWidth: 0, maxHeight: 0 };
}

function loadWorkspacePlugins() {
  try {
    const current = localStorage.getItem(WORKSPACE_PLUGINS_KEY);
    const saved = JSON.parse(current || "[]") as WorkspacePlugin[];
    const legacy = current ? [] : JSON.parse(localStorage.getItem(LEGACY_WORKSPACE_PLUGINS_KEY) || "[]") as WorkspacePlugin[];
    return [
      ...BUILTIN_WORKSPACE_PLUGINS.map((plugin) => ({ ...plugin, enabled: saved.find((item) => item.id === plugin.id)?.enabled ?? false })),
      ...(current ? saved : legacy).filter((plugin) => plugin.kind !== "builtin"),
    ];
  } catch {
    return BUILTIN_WORKSPACE_PLUGINS;
  }
}

function jsPluginDocument(script: string) {
  const safeScript = script.replace(/<[/]script/gi, "<" + "\\/" + "script");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#piclite-plugin-root{height:100%;margin:0;font-family:system-ui;color:#172033;background:#f7f9fc}</style></head><body><main id="piclite-plugin-root"></main><script>window.PicLitePlugin={version:'1.0.0',root:document.getElementById('piclite-plugin-root'),post:function(type,payload){parent.postMessage({source:'piclite-plugin',type:type,payload:payload},'*')}};</script><script>${safeScript}</script></body></html>`;
}

async function installFontFace(family: string, data: Uint8Array) {
  if (loadedFontFaces.has(family)) return;
  const font = new FontFace(family, data.slice().buffer as ArrayBuffer);
  await font.load();
  document.fonts.add(font);
  loadedFontFaces.add(family);
}

async function ensureFontLoaded(api: PicLiteBridge, family: string, systemFonts?: SystemFontInfo[]) {
  if (!family || loadedFontFaces.has(family)) return;
  const imported = await api.loadImportedFonts();
  const importedFont = imported.find((font) => font.family === family);
  if (importedFont) return installFontFace(family, importedFont.data);
  const fonts = systemFonts || await api.listSystemFonts();
  const systemFont = fonts.find((font) => font.family === family);
  if (!systemFont) return;
  const { data } = await api.readSystemFont(systemFont.path, systemFont.faceIndex);
  await installFontFace(family, data);
}

function useDesktopSettings() {
  useInterfaceTypography(bridge);
  const [settings, setSettingsState] = useState(loadSettings);
  useEffect(() => subscribeSettings(setSettingsState), []);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = settings.appearance === "system" ? (media.matches ? "dark" : "light") : settings.appearance;
      document.documentElement.lang = settings.language === "en" ? "en" : "zh-CN";
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.palette = settings.colorTheme;
      document.documentElement.style.colorScheme = theme;
    };
    apply(); media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings.appearance, settings.colorTheme, settings.language]);
  const setSettings = useCallback((next: DesktopSettings | ((current: DesktopSettings) => DesktopSettings)) => {
    setSettingsState((current) => {
      const value = typeof next === "function" ? next(current) : next;
      saveSettings(value);
      return value;
    });
  }, []);
  return [settings, setSettings] as const;
}

function T({ language, zh, en }: { language: Language; zh: string; en: string }) {
  return <>{tr(language, zh, en)}</>;
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return <button type="button" className={`clop-switch ${checked ? "on" : ""}`} role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}><i /></button>;
}

function Select<T extends string>({ value, onChange, children, label, disabled = false }: { value: T; onChange: (value: T) => void; children: React.ReactNode; label: string; disabled?: boolean }) {
  return <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as T)}>{children}</select>;
}

function percentage(item: QuickCompressResult) {
  if (!item.originalBytes || item.outputBytes == null) return null;
  return Math.round((1 - item.outputBytes / item.originalBytes) * 100);
}

function cleanupSeconds(settings: DesktopSettings) {
  const unit = settings.autoCleanupUnit === "hours" ? 3_600 : settings.autoCleanupUnit === "days" ? 86_400 : 2_592_000;
  return Math.max(1, settings.autoCleanupAmount) * unit;
}

function nativeSettings(settings: DesktopSettings): QuickCompressSettings {
  const preset = resolveOptimisationPreset(settings.preset);
  return {
    mode: preset.mode,
    quality: preset.quality,
    scale: preset.scale,
    format: toNativeFormat(preset.format),
    stripMetadata: preset.stripMetadata,
    preventLarger: preset.preventLarger,
    exportMode: settings.filePlacement,
    exportSuffix: settings.outputSuffix,
    renameTemplate: settings.renameTemplate,
    fixedFolder: settings.outputFolder || undefined,
    targetSizeKb: preset.targetSizeKb,
  };
}

async function attachPreviews(items: ResultItem[], api: PicLiteBridge) {
  const paths = items.flatMap((item) => item.output ? [item.output] : []);
  if (!paths.length) return items;
  try {
    const images = await api.readImagesFromPaths(paths);
    // Windows canonical paths can come back as `\\?\C:\...` while the
    // compression result uses `C:\...`. Compare their native identities so a
    // valid output is not mistaken for a missing preview.
    const byPath = new Map(images.map((image) => [nativePathIdentity(image.path, api.platform), image]));
    return await Promise.all(items.map(async (item) => {
      const image = item.output ? byPath.get(nativePathIdentity(item.output, api.platform)) : undefined;
      if (!image) return item;
      const blob = new Blob([(image.previewData || image.data).slice().buffer as ArrayBuffer], { type: image.previewType || image.type });
      const preview = URL.createObjectURL(blob);
      try {
        // Decode directly from the blob. Fetching the freshly-created object
        // URL made a second full image copy and caused large transient spikes.
        const bitmap = await createImageBitmap(blob);
        const detailed = { ...item, preview, width: image.width ?? bitmap.width, height: image.height ?? bitmap.height };
        bitmap.close();
        return detailed;
      } catch {
        return { ...item, preview };
      }
    }));
  } catch {
    return items;
  }
}

function useOptimiser(api: PicLiteBridge | undefined, settings: DesktopSettings, onFocus?: (id:string)=>void, onCopyError?: (error: unknown)=>void, maxResultsOverride?: number) {
  const copyState = useRef({ enabled: settings.autoCopyDropResults, onCopyError });
  const videoOutputPathsRef = useRef(new Set<string>());
  useEffect(() => { copyState.current = { enabled: settings.autoCopyDropResults, onCopyError }; }, [settings.autoCopyDropResults, onCopyError]);
  const copier = useRef<ReturnType<typeof createAutomaticResultCopier> | null>(null);
  useEffect(() => {
    if (!api) return;
    copier.current = createAutomaticResultCopier(
      path => api.copyImagePath(path, isVideoPath(path) || videoOutputPathsRef.current.has(path)),
      () => copyState.current.enabled,
      error => copyState.current.onCopyError?.(error),
    );
    return () => { copyState.current.enabled = false; copier.current = null; };
  }, [api]);
  const [results, setResults] = useState<ResultItem[]>([]);
  const resultsRef = useRef<ResultItem[]>([]);
  const [workingCount, setWorkingCount] = useState(0);
  const working = workingCount > 0;
  const videoQueueRef = useRef<Promise<void>>(Promise.resolve());
  const cancelledJobsRef = useRef(new Set<string>());
  const removedIdsRef = useRef(new Set<string>());

  const resultLimit = maxResultsOverride ?? Math.max(1, Math.min(20, settings.floatingMaxResults || 5));

  useEffect(() => { resultsRef.current = results; }, [results]);
  useEffect(() => () => {
    resultsRef.current.forEach((item) => revokePreview(item.preview));
  }, []);

  useEffect(() => {
    if (!api?.onVideoProgress) return;
    return api.onVideoProgress((event) => {
      setResults((current) => {
        let changed = false;
        const next = current.map((item) => {
          if (item.jobId !== event.jobId) return item;
          changed = true;
          return { ...item, videoProgress: event };
        });
        return changed ? next : current;
      });
    });
  }, [api]);

  useEffect(() => {
    const timer = window.setTimeout(() => setResults((current) => {
      if (current.length <= resultLimit) return current;
      current.slice(resultLimit).forEach((item) => revokePreview(item.preview));
      return current.slice(0, resultLimit);
    }), 0);
    return () => window.clearTimeout(timer);
  }, [resultLimit]);

  const enqueueVideoJob = useCallback((
    id: string,
    jobId: string,
    source: string,
    effectiveSettings: DesktopSettings,
    overrides: Partial<VideoPreset> = {},
    previousSnapshot?: ResultItem,
  ) => {
    if (!api?.compressVideo) return Promise.resolve(false);
    const request = buildVideoRequest(source, jobId, effectiveSettings, overrides);
    setWorkingCount((count) => count + 1);
    const task = videoQueueRef.current.then(async () => {
      try {
        if (cancelledJobsRef.current.has(jobId)) {
          cancelledJobsRef.current.delete(jobId);
          setResults((current) => current.map((candidate) => {
            if (candidate.id !== id) return candidate;
            return previousSnapshot
              ? { ...previousSnapshot, history: candidate.history }
              : { ...candidate, status: "error", videoProgress: undefined, error: tr(effectiveSettings.language, "已取消", "Cancelled") };
          }));
          return false;
        }
        if (api.probeVideo && !previousSnapshot?.preview) {
          try {
            const probe = await api.probeVideo(source, request.customFfmpegPath);
            if (probe) {
              setResults((current) => current.map((candidate) => candidate.id === id ? {
                ...candidate,
                originalBytes: candidate.originalBytes ?? probe.sizeBytes,
                width: probe.width || candidate.width,
                height: probe.height || candidate.height,
                durationSecs: probe.durationSecs || candidate.durationSecs,
                preview: probe.thumbnailDataUrl || candidate.preview,
              } : candidate));
            }
          } catch {
            // Probe failure should not block FFmpeg error reporting from compressVideo.
          }
        }
        if (cancelledJobsRef.current.has(jobId)) {
          cancelledJobsRef.current.delete(jobId);
          setResults((current) => current.map((candidate) => {
            if (candidate.id !== id) return candidate;
            return previousSnapshot
              ? { ...previousSnapshot, history: candidate.history }
              : { ...candidate, status: "error", videoProgress: undefined, error: tr(effectiveSettings.language, "已取消", "Cancelled") };
          }));
          return false;
        }
        const result = await api.compressVideo(request);
        const wasCancelled = result.cancelled || cancelledJobsRef.current.has(jobId);
        cancelledJobsRef.current.delete(jobId);
        if (wasCancelled) {
          setResults((current) => current.map((candidate) => {
            if (candidate.id !== id) return candidate;
            return previousSnapshot
              ? { ...previousSnapshot, history: candidate.history }
              : { ...candidate, status: "error", videoProgress: undefined, error: tr(effectiveSettings.language, "已取消", "Cancelled") };
          }));
          return false;
        }
        if (result.error || !result.output) {
          const message = result.error || tr(effectiveSettings.language, "没有生成压缩视频", "No compressed video was created");
          setResults((current) => current.map((candidate) => candidate.id === id ? {
            ...candidate,
            status: "error",
            videoProgress: undefined,
            error: message,
          } : candidate));
          return false;
        }
        const existing = resultsRef.current.find((candidate) => candidate.id === id);
        const buildFinished = (candidate: ResultItem): ResultItem => ({
          ...candidate,
          kind: "video",
          source: candidate.originalSource || source,
          originalSource: candidate.originalSource || source,
          output: result.output,
          originalBytes: candidate.originalBytes ?? result.originalBytes,
          outputBytes: result.outputBytes,
          width: result.width || candidate.width,
          height: result.height || candidate.height,
          durationSecs: result.durationSecs || candidate.durationSecs,
          encoderUsed: result.encoderUsed,
          keptOriginal: result.keptOriginal,
          preview: result.thumbnailDataUrl || candidate.preview,
          editorQuality: request.quality,
          videoFormat: request.format,
          videoScale: request.scale,
          videoProgress: undefined,
          error: undefined,
          status: "done",
          history: previousSnapshot ? [...(candidate.history || []), previousSnapshot] : candidate.history,
        });
        const finishedItem: ResultItem = existing
          ? buildFinished(existing)
          : {
              id,
              kind: "video",
              source,
              originalSource: source,
              output: result.output,
              originalBytes: result.originalBytes,
              outputBytes: result.outputBytes,
              width: result.width,
              height: result.height,
              durationSecs: result.durationSecs,
              encoderUsed: result.encoderUsed,
              keptOriginal: result.keptOriginal,
              preview: result.thumbnailDataUrl,
              editorQuality: request.quality,
              videoFormat: request.format,
              videoScale: request.scale,
              status: "done",
              history: previousSnapshot ? [previousSnapshot] : undefined,
            };
        setResults((current) => {
          if (!current.some((candidate) => candidate.id === id)) return current;
          return promoteFloatingResult(
            current.map((candidate) => candidate.id === id ? buildFinished(candidate) : candidate),
            id,
          );
        });
        if (!removedIdsRef.current.has(id)) {
          if (finishedItem.output) videoOutputPathsRef.current.add(finishedItem.output);
          onFocus?.(id);
          void copier.current?.([finishedItem]);
        }
        return true;
      } catch (error) {
        cancelledJobsRef.current.delete(jobId);
        const message = error instanceof Error ? error.message : String(error);
        setResults((current) => current.map((candidate) => candidate.id === id ? {
          ...candidate,
          status: "error",
          videoProgress: undefined,
          error: message,
        } : candidate));
        return false;
      } finally {
        setWorkingCount((count) => Math.max(0, count - 1));
      }
    });
    videoQueueRef.current = task.then(() => undefined, () => undefined);
    return task;
  }, [api, onFocus]);

  const cancelVideo = useCallback((item: ResultItem) => {
    if (!item.jobId) return;
    cancelledJobsRef.current.add(item.jobId);
    void api?.cancelVideoJob?.(item.jobId).catch(() => undefined);
  }, [api]);

  const optimise = useCallback(async (
    paths: string[],
    replace = false,
    overrides: Partial<OptimisationPreset> = {},
    videoOverrides: Partial<VideoPreset> = {},
  ) => {
    const imagePaths = supportedImagePaths(paths);
    const videoPaths = supportedVideoPaths(paths);
    if (!api || (!imagePaths.length && !videoPaths.length)) return [] as ResultItem[];
    const effectiveSettings = { ...settings, preset: { ...settings.preset, ...overrides } };
    const effectiveVideoFormat = videoOverrides.format ?? effectiveSettings.videoPreset.format;
    const effectiveVideoScale = videoOverrides.scale ?? effectiveSettings.videoPreset.scale;
    const effectiveVideoQuality = videoOverrides.quality ?? effectiveSettings.videoPreset.quality;
    const smartCompression = effectiveSettings.preset.mode === "auto";
    const imagePlaceholders: ResultItem[] = imagePaths.map((source) => ({
      id: `${source}-${Date.now()}-${Math.random()}`,
      kind: "image",
      source,
      originalSource: source,
      keptOriginal: false,
      smartCompression,
      formatChoice: smartCompression ? "auto" : undefined,
      status: "working",
    }));
    const videoPlaceholders: ResultItem[] = videoPaths.map((source) => ({
      id: `${source}-${Date.now()}-${Math.random()}`,
      kind: "video",
      jobId: nextVideoJobId(),
      source,
      originalSource: source,
      keptOriginal: false,
      videoFormat: effectiveVideoFormat,
      videoScale: effectiveVideoScale,
      editorQuality: effectiveVideoQuality,
      status: "working",
    }));
    const allPlaceholders = [...videoPlaceholders, ...imagePlaceholders];
    const activeVideoPlaceholders = videoPlaceholders.slice(0, resultLimit);
    onFocus?.(allPlaceholders[0].id);
    setResults((current) => {
      const next = (replace ? allPlaceholders : [...allPlaceholders, ...current]).slice(0, resultLimit);
      if (!replace) current.filter((item) => !next.some((candidate) => candidate.id === item.id)).forEach((item) => revokePreview(item.preview));
      return next;
    });

    const videoPromise = Promise.all(
      activeVideoPlaceholders.map((placeholder) =>
        enqueueVideoJob(placeholder.id, placeholder.jobId!, placeholder.source, effectiveSettings, videoOverrides),
      ),
    );

    let finishedImages: ResultItem[] = [];
    if (imagePlaceholders.length) {
      setWorkingCount((count) => count + 1);
      try {
        const output = await api.quickCompressPaths(imagePaths, nativeSettings(effectiveSettings));
        finishedImages = imagePlaceholders.map((placeholder, index) => {
          const item = output[index];
          const error = item?.error || (!item?.output ? tr(settings.language, "没有生成压缩结果", "No optimised result was created") : undefined);
          return { ...placeholder, ...item, originalSource: placeholder.source, error, status: error ? "error" : "done" };
        });
        // Native completion is independent of preview I/O and WebView decoding.
        // Keep the exact output and metrics usable even if its preview stalls.
        setResults(current=>current.map(item=>finishedImages.find(candidate=>candidate.id===item.id)||item));
        void copier.current?.(finishedImages);
        const latest=finishedImages.slice(0,resultLimit).filter(item=>item.status==="done").at(-1);
        if(latest){onFocus?.(latest.id);setResults(current=>promoteFloatingResult(current,latest.id));}
        void attachPreviews(finishedImages, api).then((previewed) => {
          setResults(current => current.map(item => {
            const index = finishedImages.indexOf(item);
            return index < 0 ? item : previewed[index];
          }));
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setResults((current) => current.map((item) => imagePlaceholders.some((candidate) => candidate.id === item.id) ? { ...item, status: "error", error: message } : item));
      } finally {
        setWorkingCount((count) => Math.max(0, count - 1));
      }
    }

    await videoPromise;
    return finishedImages;
  }, [api, enqueueVideoJob, resultLimit, settings, onFocus]);

  const reoptimise = useCallback(async (item: ResultItem, overrides: Partial<OptimisationPreset> = {}, sourceOverride?: string, exportOverrides: Partial<QuickCompressSettings> = {}) => {
    if (!api || item.status === "working" || item.kind === "video") return;
    const originalSource = item.originalSource || item.source;
    const source = sourceOverride || item.reencodeSource || originalSource;
    const effectiveSettings = { ...settings, preset: { ...settings.preset, ...overrides } };
    const smartCompression = effectiveSettings.preset.mode === "auto";
    setWorkingCount((count) => count + 1);
    onFocus?.(item.id);
    setResults((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, smartCompression, status: "working", error: undefined } : candidate));
    try {
      const [output] = await api.quickCompressPaths([source], { ...nativeSettings(effectiveSettings), ...exportOverrides });
      if (!output || output.error || !output.output) throw new Error(output?.error || tr(settings.language, "没有生成压缩结果", "No optimised result was created"));
      const snapshot: ResultItem = { ...item, history: undefined };
      const history = [...(item.history || []), snapshot];
      const provisional: ResultItem = {
        ...item,
        ...output,
        source: originalSource,
        originalSource,
        editorQuality: overrides.quality ?? item.editorQuality,
        // A structural edit (resize/watermark) becomes the baseline for every
        // later format switch. Keeping the pre-edit source here caused the UI
        // to re-encode the larger image and made the result grow again.
        reencodeSource: nextReencodeSource(sourceOverride, output.output, item.reencodeSource),
        originalBytes: item.originalBytes ?? output.originalBytes,
        smartCompression,
        formatChoice: smartCompression ? "auto" : undefined,
        id: item.id,
        status: output.error ? "error" : "done",
        history,
      };
      onFocus?.(item.id);
      // Native compression already knows the exact byte size. Publish those
      // metrics immediately instead of keeping the old result visible while
      // the new preview image is read and decoded.
      setResults((current) => current.map((candidate) => candidate.id === item.id ? provisional : candidate));
      void copier.current?.([provisional]);
      const [previewed] = await attachPreviews([{
        ...provisional,
        preview: undefined,
        width: undefined,
        height: undefined,
      }], api);
      const finished: ResultItem = {
        ...previewed,
        preview: previewed.preview || provisional.preview,
        width: previewed.width ?? provisional.width,
        height: previewed.height ?? provisional.height,
        history,
      };
      setResults((current) => current.map((candidate) => {
        if (candidate.id !== item.id || candidate.output !== provisional.output) return candidate;
        return finished;
      }));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setResults((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, status: "error", error: message } : candidate));
      return false;
    } finally {
      setWorkingCount((count) => Math.max(0, count - 1));
    }
  }, [api, settings, onFocus]);

  const reoptimiseVideo = useCallback(async (item: ResultItem, overrides: Partial<VideoPreset> = {}) => {
    if (!api || item.status === "working") return false;
    const originalSource = item.originalSource || item.source;
    const jobId = nextVideoJobId();
    const snapshot: ResultItem = { ...item, history: undefined };
    onFocus?.(item.id);
    setResults((current) => current.map((candidate) => candidate.id === item.id ? {
      ...candidate,
      jobId,
      status: "working",
      videoProgress: undefined,
      error: undefined,
    } : candidate));
    return enqueueVideoJob(item.id, jobId, originalSource, settings, {
      format: item.videoFormat ?? settings.videoPreset.format,
      scale: item.videoScale ?? settings.videoPreset.scale,
      quality: item.editorQuality ?? settings.videoPreset.quality,
      ...overrides,
    }, snapshot);
  }, [api, enqueueVideoJob, onFocus, settings]);

  const remove = useCallback((id: string) => setResults((current) => {
    removedIdsRef.current.add(id);
    const target = current.find((item) => item.id === id);
    if (target?.kind === "video" && target.status === "working" && target.jobId) {
      cancelledJobsRef.current.add(target.jobId);
      void api?.cancelVideoJob?.(target.jobId).catch(() => undefined);
    }
    revokePreview(target?.preview);
    return current.filter((item) => item.id !== id);
  }), [api]);

  const clear = useCallback(() => setResults((current) => {
    current.forEach((item) => {
      removedIdsRef.current.add(item.id);
      if (item.kind === "video" && item.status === "working" && item.jobId) {
        cancelledJobsRef.current.add(item.jobId);
        void api?.cancelVideoJob?.(item.jobId).catch(() => undefined);
      }
      revokePreview(item.preview);
    });
    return [];
  }), [api]);

  return { results, setResults, optimise, reoptimise, reoptimiseVideo, cancelVideo, remove, clear, working };
}

function useFloatingControlRegion(api: PicLiteBridge, ref: React.RefObject<HTMLButtonElement | null>, control: "click-through" | "collapse") {
  const syncRegion = useCallback(() => {
      const rect = ref.current?.getBoundingClientRect();
      if (rect) void api.setFloatingToggleRegion({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }, control).catch(() => undefined);
  }, [api, control, ref]);
  useEffect(syncRegion);
  useEffect(() => {
    syncRegion();
    const observer = new ResizeObserver(syncRegion);
    observer.observe(document.documentElement);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", syncRegion);
    return () => { observer.disconnect(); window.removeEventListener("resize", syncRegion); void api.setFloatingToggleRegion(null, control).catch(() => undefined); };
  }, [api, control, ref, syncRegion]);
}

function FloatingClickThroughToggle({ api, language, enabled, toggle }: { api: PicLiteBridge; language: Language; enabled: boolean; toggle: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useFloatingControlRegion(api, ref, "click-through");
  const label = tr(language, enabled ? "关闭鼠标穿透" : "开启鼠标穿透", enabled ? "Disable click through" : "Enable click through");
  return <button ref={ref} className={`click-through-toggle ${enabled ? "active" : ""}`} aria-label={label} title={label} aria-pressed={enabled} onPointerDown={(event) => event.stopPropagation()} onClick={toggle}><Icon name="pointer-through" /></button>;
}

function FloatingCollapseButton({ api, language, busy, collapse }: { api: PicLiteBridge; language: Language; busy: boolean; collapse: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useFloatingControlRegion(api, ref, "collapse");
  const label = tr(language, "折叠为小图标", "Collapse to a small icon");
  return <button ref={ref} className="floating-collapse-button" title={label} aria-label={label} disabled={busy} onPointerDown={(event) => event.stopPropagation()} onClick={collapse}><Icon name="minus" /></button>;
}

function FloatingCollapsedLogo({ api, language, busy, expand }: { api: PicLiteBridge; language: Language; busy: boolean; expand: () => void }) {
  const press = useRef<FloatingIconDrag | null>(null);
  const pending = useRef({ x: 0, y: 0 });
  const moving = useRef(false);
  const move = (delta: { x: number; y: number } | null) => {
    if (!delta) return;
    pending.current.x += delta.x;
    pending.current.y += delta.y;
    if (moving.current) return;
    moving.current = true;
    void (async () => {
      try {
        while (pending.current.x || pending.current.y) {
          const next = pending.current;
          pending.current = { x: 0, y: 0 };
          await api.moveFloatingIcon(next.x, next.y);
        }
      } catch (error) {
        pending.current = { x: 0, y: 0 };
        console.error("Could not move the floating icon", error);
      } finally { moving.current = false; }
    })();
  };
  const label = tr(language, "展开悬浮窗", "Expand floating window");
  return <button className="floating-collapsed-logo" aria-label={label} title={tr(language, "点击展开，拖动图标可移动", "Click to expand; drag to move")} disabled={busy}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      press.current = new FloatingIconDrag(event.screenX, event.screenY);
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      if (press.current && (event.buttons & 1)) move(press.current.move(event.screenX, event.screenY));
    }}
    onPointerUp={(event) => {
      // Also inspect the release point: some native input paths deliver only
      // a down/up pair. A moved release still must not count as an expand click.
      if (press.current) move(press.current.move(event.screenX, event.screenY));
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") press.current = null; }}
    onClick={(event) => {
      const dragged = press.current?.dragged;
      press.current = null;
      if (!dragged) expand();
    }}><span aria-hidden="true"><Brand compact /></span></button>;
}

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={`piclite-brand ${compact ? "compact" : ""}`}><span className="piclite-symbol"><i /><i /><i /><i /></span>{!compact && <strong>PicLite</strong>}</div>;
}

function DropSurface({ language, active, compact = false }: { language: Language; active: boolean; compact?: boolean }) {
  return <div className={`drop-surface ${active ? "active" : ""} ${compact ? "compact" : ""}`}>
    <span className="drop-rings"><i /><i /><i /></span>
    {!compact && <><strong><T language={language} zh="拖到这里优化" en="Drop to optimise" /></strong><small><T language={language} zh="图片与视频将在本机处理" en="Images & videos stay on this device" /></small></>}
  </div>;
}

const ClipboardMonitorContext = createContext({ paused: false, toggle: () => {} });

function ResultActions({ item, api, settings, notify, onDownscale, onWatermark, onUndo, onUpload, onQuality, onSave, onCover, menu = false }: { item: ResultItem; api: PicLiteBridge; settings: DesktopSettings; notify: (text: string, tone?: OperationFeedbackTone) => void; onDownscale: () => void; onWatermark: () => void; onUndo: () => void; onUpload: () => void; onQuality?: () => void; onSave?: () => void; onCover?: () => void; menu?: boolean }) {
  const language = settings.language;
  const clipboardMonitor = useContext(ClipboardMonitorContext);
  const copy = () => copyImageWithFeedback(api.copyImagePath, item.output, language, notify);
  const runWithNotice = async (operation: () => Promise<unknown>, success: string) => {
    try {
      await operation();
      notify(success);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      notify(detail, "error");
    }
  };
  const preview = async () => {
    const output = item.output;
    if (!output) return;
    await runWithNotice(() => api.openImage(output), tr(language, "已打开预览", "Preview opened"));
  };
  const reveal = async () => {
    const output = item.output;
    if (!output) return;
    await runWithNotice(() => api.revealPath(output), tr(language, "已在文件夹中定位", "Shown in folder"));
  };
  const isVideo = item.kind === "video";
  const actions: Record<FloatingAction, { title: string; icon: string; disabled?: boolean; independent?: boolean; run: () => void }> = {
    "clipboard-monitor": { title: clipboardMonitor.paused ? tr(language, "恢复剪贴板检测", "Resume clipboard monitoring") : tr(language, "临时关闭剪贴板检测", "Temporarily disable clipboard monitoring"), icon: clipboardMonitor.paused ? "clipboard-paused" : "clipboard", independent: true, run: clipboardMonitor.toggle },
    cover: { title: tr(language,"按封面预设生成并压缩","Make and compress cover with saved preset"), icon: "image", disabled: !onCover || isVideo, run: () => onCover?.() },
    quality: { title: tr(language,"调整压缩质量","Compression quality"), icon: "sliders", disabled:!onQuality, run:()=>onQuality?.() },
    save: { title: tr(language,"保存副本","Save copy"), icon: "save", disabled:!onSave, run:()=>onSave?.() },
    downscale: { title: tr(language, "再缩小一半", "Downscale by half again"), icon: "minus", run: onDownscale },
    watermark: { title: tr(language, "按已保存参数添加水印", "Apply the saved watermark"), icon: "watermark", disabled: isVideo, run: onWatermark },
    undo: { title: tr(language, "撤销上一次处理", "Undo last operation"), icon: "undo", disabled: !item.history?.length, run: onUndo },
    copy: { title: tr(language, "兼容复制（用于不支持 WebP 粘贴的软件）", "Copy compatible image (for apps that cannot paste WebP)"), icon: "copy", disabled: isVideo, run: () => void copy() },
    "copy-file": { title: tr(language, "复制压缩文件（保留格式和大小）", "Copy compressed file (keep format and size)"), icon: "document", run: () => { const path = item.output; if (path) void runWithNotice(() => api.copyImagePath(path, true), tr(language, "已复制压缩文件", "Compressed file copied")); } },
    preview: { title: tr(language, isVideo ? "用默认播放器打开" : "在新窗口预览", isVideo ? "Open video in default player" : "Open image in a new window"), icon: "eye", run: () => void preview() },
    reveal: { title: tr(language, "在文件夹中显示", "Show in folder"), icon: "folder", run: () => void reveal() },
    gallery: { title: tr(language, "打开图库", "Open library"), icon: "gallery", disabled: isVideo, run: () => void runWithNotice(() => api.showGalleryWindow(), tr(language, "已打开图库", "Library opened")) },
    upload: { title: tr(language, "上传图床并复制链接", "Upload and copy URL"), icon: "upload", disabled: isVideo, run: onUpload },
  };
  const configured = [...new Set(settings.floatingActions)].slice(0, 6);
  const ids = menu ? (Object.keys(actions) as FloatingAction[]).filter(id => !configured.includes(id)) : configured;
  return <div className={menu ? "floating-menu-actions" : "result-actions"}>{ids.map((id) => { const action = actions[id]; return <button key={id} data-action={id} role={menu ? "menuitem" : undefined} aria-pressed={id === "clipboard-monitor" ? clipboardMonitor.paused : undefined} disabled={(!action.independent && (!item.output || item.status !== "done")) || action.disabled} title={action.title} aria-label={action.title} onClick={(event) => { if (!menu) event.stopPropagation(); action.run(); }}><Icon name={action.icon} />{menu && <span>{floatingActionLabel(language, id)}</span>}</button>; })}</div>;
}

async function makeWatermarkedImage(api: PicLiteBridge, item: ResultItem, watermark: FloatingWatermark) {
  const source = item.output || item.source;
  const [image] = await api.readImagesFromPaths([source]);
  if (!image) throw new Error("Image data is unavailable");
  const blob = new Blob([image.data.slice().buffer as ArrayBuffer], { type: image.type || "image/png" });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");
  context.drawImage(bitmap, 0, 0); bitmap.close();
  const watermarkLayer = document.createElement("canvas");
  watermarkLayer.width = canvas.width; watermarkLayer.height = canvas.height;
  const watermarkContext = watermarkLayer.getContext("2d", { alpha: true });
  if (!watermarkContext) throw new Error("Watermark canvas is unavailable");
  const fontSize = Math.max(8, Math.round(Math.min(canvas.width, canvas.height) * watermark.fontScale / 100));
  watermarkContext.font = `700 ${fontSize}px ${JSON.stringify(watermark.fontFamily)}, sans-serif`;
  watermarkContext.fillStyle = watermark.color;
  watermarkContext.textAlign = "center"; watermarkContext.textBaseline = "middle";
  if (watermark.shadow) { watermarkContext.shadowColor = watermark.shadowColor; watermarkContext.shadowBlur = watermark.shadowBlur; }
  const textWidth = Math.max(watermarkContext.measureText(watermark.text).width, fontSize * 2);
  const gap = Math.max(fontSize * 1.6, textWidth * (0.7 + (100 - watermark.density) / 25));
  watermarkContext.save();
  watermarkContext.translate(canvas.width / 2, canvas.height / 2); watermarkContext.rotate(watermark.rotation * Math.PI / 180);
  for (let y = -canvas.height * 1.5; y <= canvas.height * 1.5; y += gap) for (let x = -canvas.width * 1.5; x <= canvas.width * 1.5; x += gap) watermarkContext.fillText(watermark.text, x, y);
  watermarkContext.restore();
  const bytes = image.data;
  const animated = image.type === "image/gif" || /\.gif$/i.test(source) || (image.type === "image/webp" && bytes.some((_, index) => index >= 12 && bytes[index] === 65 && bytes[index + 1] === 78 && bytes[index + 2] === 73 && bytes[index + 3] === 77));
  if (animated) {
    const layer = await new Promise<Blob>((resolve, reject) => watermarkLayer.toBlob((value) => value ? resolve(value) : reject(new Error("Watermark encoding failed")), "image/png"));
    const result = await api.compressAnimationWithWatermarkData(bytes, source.split(/[\\/]/).pop() || "animation.gif", {
      mode: "manual", quality: 100, scale: 100, format: "keep", stripMetadata: false, preventLarger: false, exportMode: "same-folder", exportSuffix: "-piclite",
    }, { kind: "visible", data: new Uint8Array(await layer.arrayBuffer()), opacity: watermark.opacity, text: "", blindStrength: 1 });
    return api.cacheImageData(result.data, `watermark-${Date.now()}.${result.extension}`);
  }
  context.save();
  context.globalAlpha = Math.max(0.01, Math.min(1, watermark.opacity / 100));
  context.drawImage(watermarkLayer, 0, 0);
  context.restore();
  const output = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("Watermark encoding failed")), "image/png"));
  return api.cacheImageData(new Uint8Array(await output.arrayBuffer()), `watermark-${Date.now()}.png`);
}

function resultFormat(item: ResultItem) {
  const extension = fileName(item.output || item.source).split(".").pop()?.toLowerCase();
  return extension === "jpg" ? "jpeg" : extension;
}

export function ResultCard({ item, api, settings, active, allowWindowDrag = true, notify, remove, select, downscale, watermark, undo, upload, cover, onCancel, pageControl, updateFormat, updateVideoFormat, process, processVideo }: { item: ResultItem; api: PicLiteBridge; settings: DesktopSettings; active: boolean; allowWindowDrag?: boolean; notify?: (text: string, tone?: OperationFeedbackTone) => void; remove: () => void; select: () => void; downscale: () => void; watermark: () => void; undo: () => void; upload: () => void; cover?: () => void; onCancel?: () => void; pageControl?: React.ReactNode; updateFormat: (format: ImageFormat) => void; updateVideoFormat?: (format: VideoOutputFormat) => void; process?: (settings: Partial<OptimisationPreset>, source?: string) => Promise<void>; processVideo?: (quality: number, format: VideoOutputFormat) => Promise<void> }) {
  const [focusInside, setFocusInside] = useState(false);
  const cardRoot = useRef<HTMLElement>(null);
  useEffect(() => {
    const refresh = () => setFocusInside(document.hasFocus() && !!cardRoot.current?.querySelector(":focus-visible"));
    const observer = new MutationObserver(refresh);
    if (cardRoot.current) observer.observe(cardRoot.current, { childList: true, subtree: true });
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", refresh);
    return () => { observer.disconnect(); window.removeEventListener("focus", refresh); window.removeEventListener("blur", refresh); };
  }, []);
  const controlsInteraction = {
    ref: cardRoot,
    "data-controls-visible": focusInside,
    onFocusCapture: () => setFocusInside(!!cardRoot.current?.querySelector(":focus-visible")),
    onBlurCapture: (event: React.FocusEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusInside(false); },
  };
  const saved = percentage(item);
  const tone = useFloatingTone(item.preview);
  const format = resultFormat(item);
  const isVideo = item.kind === "video";
  const feedback = notify || (() => undefined);
  const actionProps = {item, api, settings, notify: feedback, onDownscale: downscale, onWatermark: watermark, onUndo: undo, onUpload: upload, onCover: cover};
  const startWindowDrag = (event: React.PointerEvent<HTMLElement>) => {
    // Mouse dragging moves either layout; touch gestures keep scrolling the
    // expanded history. Editor panels and controls retain their own input.
    if (event.button !== 0 || event.pointerType === "touch" || (event.target as HTMLElement).closest("button, input, select, textarea, a, [contenteditable], .floating-editor-panel, .floating-overflow-menu")) return;
    event.preventDefault();
    event.stopPropagation();
    void api.startDragging();
  };
  const videoPercent = item.videoProgress ? Math.max(0, Math.min(100, item.videoProgress.percent)) : 0;
  const hasDeterminateProgress = isVideo && item.videoProgress?.stage === "encoding" && videoPercent > 0;
  const dimensionSummary = isVideo
    ? [
        item.width && item.height ? `${item.width.toLocaleString()} × ${item.height.toLocaleString()}` : "",
        item.durationSecs ? formatDuration(item.durationSecs) : "",
      ].filter(Boolean).join(" · ")
    : item.width && item.height ? `${item.width.toLocaleString()} × ${item.height.toLocaleString()}` : "";
  const preview = (controls: {quality:()=>void;save:()=>void}) => <div className="result-preview">
    {!item.preview && <Icon name={item.status === "working" ? (isVideo ? "video" : "spark") : (isVideo ? "video" : "image")} />}
    <div className="result-overlay">
      {item.status === "working" ? (
        isVideo ? <>
          <span className="result-state">{videoProgressLabel(settings.language, item.videoProgress)}</span>
          <div className={`progress ${hasDeterminateProgress ? "determinate" : ""}`}>
            <i style={hasDeterminateProgress ? { width: `${Math.max(4, videoPercent)}%` } : undefined} />
          </div>
          {onCancel && <button type="button" className="result-cancel-button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onCancel(); }}><T language={settings.language} zh="取消" en="Cancel" /></button>}
        </> : <><span className="result-state">{item.smartCompression ? <T language={settings.language} zh="正在智能选择最优结果…" en="Choosing the best result…" /> : <T language={settings.language} zh="正在按自定义设置压缩…" en="Compressing with custom settings…" />}</span><div className="progress"><i /></div></>
      ) : item.error ? <span className="result-error">{item.error}</span> : <>
        {saved != null && <em className={`result-saving ${saved < 0 ? "bad" : ""}`}>{saved > 0 ? `−${saved}%` : saved === 0 ? "0%" : `+${Math.abs(saved)}%`}</em>}
        <div className="result-metrics"><b>{formatBytes(item.originalBytes)}</b><span>→</span><b>{formatBytes(item.outputBytes)}</b></div>
        {dimensionSummary ? <small className="result-dimensions">{dimensionSummary}</small> : null}
      </>}
    </div>
    {item.status === "done" && <div className="result-hover-actions"><ResultActions {...actionProps} onQuality={controls.quality} onSave={controls.save} /></div>}
  </div>;
  return <article {...controlsInteraction} data-image-tone={tone} className={`result-card integrated-result-card ${settings.floatingLayout} ${item.status} ${isVideo ? "is-video" : ""} ${active ? "active" : ""}`} style={{"--floating-radius": `${floatingRadius(settings.floatingCornerRadius)}px`} as React.CSSProperties} onPointerDownCapture={allowWindowDrag ? startWindowDrag : undefined} onClick={select}>
    <FloatingResultEditor mediaKind={isVideo ? "video" : "image"} videoFormat={item.videoFormat || "keep"} onCover={isVideo ? undefined : cover} pageControl={pageControl} key={item.output || item.id} api={api} path={item.output} preview={item.preview} width={item.width} height={item.height} filename={fileName(item.output || item.source)} language={settings.language} format={item.formatChoice === "auto" ? "keep" : format} quality={isVideo ? (item.editorQuality ?? settings.videoPreset.quality) : (item.editorQuality ?? (settings.preset.quality || 86))} disabled={item.status !== "done"} dismiss={remove} renderPreview={preview} renderMenu={controls=><ResultActions {...actionProps} onQuality={controls.quality} onSave={controls.save} menu />} process={isVideo ? undefined : process} processVideo={isVideo ? processVideo : undefined} updateFormat={updateFormat} updateVideoFormat={isVideo ? updateVideoFormat : undefined} notify={feedback} />
  </article>;
}

export function FloatingResults({ api }: { api: PicLiteBridge }) {
  const windowRoot = useRef<HTMLElement>(null);
  const [settings, setSettings] = useDesktopSettings();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [collapseBusy, setCollapseBusy] = useState(false);
  const collapsedRef = useRef(false);
  const collapseTransition = useRef(false);
  useLayoutEffect(() => {
    const root = windowRoot.current;
    if (!root || collapsed) return;
    const measure = () => {
      const { width, height } = root.getBoundingClientRect();
      if (width && height) {
        root.style.setProperty('--floating-window-aspect', `${width} / ${height}`);
        if (api.platform === "win32") root.style.setProperty('--floating-alpha-mask', floatingAlphaMask(width, height, settings.floatingCornerRadius));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [collapsed, api.platform, settings.floatingCornerRadius]);

  const [updateNotice, setUpdateNotice] = useState<{ text: string; updateAvailable?: boolean } | null>(null);
  const [operationNotice, setOperationNotice] = useState<{ text: string; tone: OperationFeedbackTone } | null>(null);
  const timer = useRef<number | null>(null);
  const operationNoticeTimer = useRef<number | null>(null);
  const resizeTimer = useRef<number | null>(null);

  const autoUpdateCheckStartedRef = useRef(false);
  const cleanupRetentionSeconds = cleanupSeconds(settings);
  const watcherArrival = useRef(0);

  const showOperationNotice = useCallback((text: string, tone: OperationFeedbackTone = "success") => {
    if (operationNoticeTimer.current) window.clearTimeout(operationNoticeTimer.current);
    setOperationNotice({ text, tone });
    operationNoticeTimer.current = window.setTimeout(() => {
      setOperationNotice(null);
      operationNoticeTimer.current = null;
    }, 2400);
  }, []);

  const copyFailed = useCallback((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    showOperationNotice(tr(settings.language, `压缩已完成，自动复制失败：${detail}`, `Compression finished; automatic copy failed: ${detail}`), "error");
  }, [settings.language, showOperationNotice]);
  const { results, setResults, optimise, reoptimise, reoptimiseVideo, cancelVideo, remove, clear, working } = useOptimiser(api, settings, setSelectedId, copyFailed);

  useEffect(() => () => {
    if (operationNoticeTimer.current) window.clearTimeout(operationNoticeTimer.current);
  }, []);
  useEffect(() => {
    if (!updateNotice) return;
    const noticeTimer = window.setTimeout(() => setUpdateNotice(null), 4000);
    return () => window.clearTimeout(noticeTimer);
  }, [updateNotice]);

  const startEmptyWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, input, select, a")) return;
    event.preventDefault();
    void api.startDragging();
  };
  const chooseLocalImages = async () => {
    if (settings.floatingClickThrough) return;
    try {
      const paths = api.selectMediaPaths
        ? await api.selectMediaPaths()
        : (await api.selectImages()).map((image) => image.path);
      if (paths.length) await optimise(paths);
    } catch (error) {
      showOperationNotice(String(error), "error");
    }
  };
  const addLocalImagesLabel = tr(settings.language, "选择本地图片或视频", "Choose local images or videos");
  const addLocalImages = <button type="button" title={addLocalImagesLabel} aria-label={addLocalImagesLabel} disabled={settings.floatingClickThrough} onPointerDown={(event) => event.stopPropagation()} onClick={() => void chooseLocalImages()}><Icon name="plus" /></button>;

  useEffect(() => {
    let disposed = false;
    void api.getFloatingCollapsed().then((value) => {
      if (disposed) return;
      collapsedRef.current = value;
      setCollapsed(value);
      if (!value) void api.configureDropzoneWindow(settings.floatingWidth, settings.floatingHeight);
    });
    return () => { disposed = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    document.documentElement.style.setProperty('--floating-radius', `${floatingRadius(settings.floatingCornerRadius)}px`);
    return () => { document.documentElement.style.removeProperty('--floating-radius'); };
  }, [settings.floatingCornerRadius, settings.floatingStyle]);
  useEffect(() => {
    document.documentElement.dataset.floatingCollapsed = String(collapsed);
    window.dispatchEvent(new Event('piclite:floating-collapsed'));
  }, [collapsed]);
  useEffect(() => { void api.configureFloatingBehavior(settings.floatingCorner, settings.floatingClickThrough).catch(() => undefined); }, [api, settings.floatingCorner, settings.floatingClickThrough]);
  useEffect(() => { void api.setContentProtected(!settings.allowFloatingCapture).catch(() => undefined); }, [api, settings.allowFloatingCapture]);
  useEffect(() => { void ensureFontLoaded(api, settings.floatingWatermark.fontFamily).catch(() => undefined); }, [api, settings.floatingWatermark.fontFamily]);
  useEffect(() => api.onWindowResized((size) => {
    if (resizeTimer.current) window.clearTimeout(resizeTimer.current);
    if (collapsedRef.current || collapseTransition.current) return;
    resizeTimer.current = window.setTimeout(() => setSettings((current) => rememberFloatingSize(current, size, collapsedRef.current || collapseTransition.current)), 220);
  }), [api, setSettings]);
  useEffect(() => {
    if (!settings.autoCleanupEnabled || settings.filePlacement !== "fixed-folder" || !settings.outputFolder) return;
    const cleanup = () => api.cleanupOptimisedFiles({ folder: settings.outputFolder, suffix: settings.outputSuffix, olderThanSeconds: cleanupRetentionSeconds }).catch(() => undefined);
    void cleanup();
    const interval = window.setInterval(() => void cleanup(), Math.min(30 * 60 * 1000, Math.max(5 * 60 * 1000, cleanupRetentionSeconds * 250)));
    return () => window.clearInterval(interval);
  }, [api, cleanupRetentionSeconds, settings.autoCleanupEnabled, settings.filePlacement, settings.outputFolder, settings.outputSuffix]);
  useEffect(() => api.onFileDrop((event) => {
    setDragging(event.type === "over");
    if (event.type === "drop" && event.paths?.length) void optimise(event.paths);
  }), [api, optimise]);
  const handleClipboardPaths = useCallback((paths: string[]) => {
    if (!settings.clipboardOptimiser || settings.pauseAutomaticOptimisations) return;
    const allowed = paths.filter((path) =>
      isVideoPath(path) ? settings.clipboardVideoEnabled : settings.clipboardImageFiles,
    );
    if (!allowed.length) return;
    void api.showDropzoneWindow().then(() => optimise(allowed));
  }, [api, optimise, settings.clipboardImageFiles, settings.clipboardOptimiser, settings.clipboardVideoEnabled, settings.pauseAutomaticOptimisations]);
  const handleClipboardImage = useCallback((data: Uint8Array, metadata?: ClipboardImageMetadata) => {
    if (!settings.clipboardOptimiser || !settings.clipboardImageData || settings.pauseAutomaticOptimisations) return;
    void api.cacheImageData(data, clipboardImageFile(data, metadata).name).then((path) => api.showDropzoneWindow().then(() => optimise([path])));
  }, [api, optimise, settings.clipboardImageData, settings.clipboardOptimiser, settings.pauseAutomaticOptimisations]);
  useEffect(() => api.onClipboardPaths(handleClipboardPaths), [api, handleClipboardPaths]);
  useEffect(() => api.onClipboardImage(handleClipboardImage), [api, handleClipboardImage]);
  useEffect(() => {
    let disposed = false;
    void api.takePendingClipboard().then((pending) => {
      if (disposed || !pending) return;
      if (pending.kind === "paths") handleClipboardPaths(pending.paths);
      else handleClipboardImage(pending.data, pending);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [api, handleClipboardImage, handleClipboardPaths]);
  useEffect(() => api.onWatcherEvent((event) => {
    if (event.type !== "success" || !event.file || !event.output) return;
    const video = isVideoPath(event.output) || isVideoPath(event.file);
    const item: ResultItem = {
      id: `watch-${event.time}-${event.output}`,
      kind: video ? "video" : "image",
      source: event.file,
      output: event.output,
      originalBytes: event.originalBytes,
      originalSource: event.file,
      outputBytes: event.outputBytes,
      keptOriginal: false,
      status: "done",
    };
    const arrival=++watcherArrival.current;
    const maxFloating = Math.max(1, Math.min(20, settings.floatingMaxResults || 5));
    if (video) {
      void (api.probeVideo ? api.probeVideo(event.output, settings.customFfmpegPath).catch(() => null) : Promise.resolve(null)).then((probe) => {
        const enriched: ResultItem = probe ? {
          ...item,
          preview: probe.thumbnailDataUrl,
          width: probe.width || item.width,
          height: probe.height || item.height,
          durationSecs: probe.durationSecs || item.durationSecs,
        } : item;
        setResults((current) => [enriched, ...current].slice(0, maxFloating));
        if (arrival === watcherArrival.current) setSelectedId(item.id);
      });
      return;
    }
    void attachPreviews([item], api).then((items) => {setResults((current) => [...items, ...current].slice(0, maxFloating));if(arrival===watcherArrival.current)setSelectedId(item.id);});
  }), [api, setResults, settings.customFfmpegPath, settings.floatingMaxResults]);
  const checkUpdates = useCallback(async (showResult: boolean) => {
    try {
      const info = await api.checkForUpdates();
      localStorage.setItem(LAST_UPDATE_CHECK_KEY, String(Date.now()));
      setUpdateNotice(info.available
        ? { text: tr(settings.language, `发现 PicLite ${info.latestVersion}`, `PicLite ${info.latestVersion} available`), updateAvailable: true }
        : showResult ? { text: tr(settings.language, `PicLite ${info.currentVersion} 已是最新版`, `PicLite ${info.currentVersion} is up to date`) } : null);
    } catch {
      if (showResult) {
        setUpdateNotice({ text: tr(settings.language, "检查更新失败，请稍后重试", "Update check failed. Try again later.") });
      }
    }
  }, [api, settings.language]);
  const uploadResult = useCallback(async (item: ResultItem) => {
    if (!item.output) return;
    if (item.kind === "video") {
      setUpdateNotice({ text: tr(settings.language, "暂不支持将视频上传到图床", "Image-host upload is not available for videos") });
      return;
    }
    try {
      const profile = await api.loadUploadProfile();
      if (!profile) { setUpdateNotice({ text: tr(settings.language, "请先在设置中保存图床配置", "Save an image-host profile in Settings first") }); await api.showPreferencesWindow(); return; }
      const [image] = await api.readImagesFromPaths([item.output]);
      if (!image) throw new Error(tr(settings.language, "无法读取当前结果图", "Could not read the current result"));
      const uploaded = await api.uploadImage({ ...profile, fileName: image.name, mimeType: image.type, data: image.data });
      await api.copyText(uploaded.url);
      setUpdateNotice({ text: tr(settings.language, "图床链接已复制", "Image URL copied") });
    } catch (error) { setUpdateNotice({ text: error instanceof Error ? error.message : String(error) }); }
  }, [api, settings.language]);
  useEffect(() => {
    if (autoUpdateCheckStartedRef.current || settings.updateCheckFrequency === "never") return;
    const lastChecked = Number(localStorage.getItem(LAST_UPDATE_CHECK_KEY) || 0);
    const elapsed = Date.now() - lastChecked;
    const due = settings.updateCheckFrequency === "startup"
      || (settings.updateCheckFrequency === "daily" && elapsed >= 24 * 60 * 60 * 1000)
      || (settings.updateCheckFrequency === "weekly" && elapsed >= 7 * 24 * 60 * 60 * 1000);
    if (!due) return;
    autoUpdateCheckStartedRef.current = true;
    const timer = window.setTimeout(() => void checkUpdates(false), 0);
    return () => window.clearTimeout(timer);
  }, [checkUpdates, settings.updateCheckFrequency]);
  useEffect(() => api.onTrayAction((action) => {
    if (action === "about") {
      void api.openExternal("https://github.com/amiaoapp/PicLite");
      return;
    }
    if (action === "dropzone") { void api.showDropzoneWindow(); return; }
    if (action === "gallery") { void api.showGalleryWindow(); return; }
    if (action === "image_host_settings") { void api.showPreferencesWindow(); return; }
    if (action === "upload_current") {
      const current = results.find((item) => item.id === selectedId) || results[0];
      if (current) void uploadResult(current);
      return;
    }
    if (action !== "optimise_clipboard" && action !== "optimise_clipboard_aggressive" && action !== "downscale_clipboard") return;
    void api.readClipboardPaths().then(async (clipboardPaths) => {
      const image = clipboardPaths.length ? null : await api.readClipboardImage();
      if (!image && !clipboardPaths.length) return;
      const paths = clipboardPaths.length
        ? clipboardPaths
        : [await api.cacheImageData(image!.data, clipboardImageFile(image!.data, image!).name)];
      const hasImages = Boolean(image) || supportedImagePaths(paths).length > 0;
      const overrides: Partial<OptimisationPreset> = action === "optimise_clipboard_aggressive"
        ? { mode: "manual", quality: 45 }
        : action === "downscale_clipboard"
          ? { mode: "manual", scale: Math.max(10, Math.round(settings.preset.scale / 2)) }
          : {};
      const videoOverrides: Partial<VideoPreset> = action === "optimise_clipboard_aggressive"
        ? { mode: "smaller", quality: 55 }
        : action === "downscale_clipboard"
          ? { mode: "manual", scale: Math.max(25, Math.round(settings.videoPreset.scale / 2)), preventLarger: false }
          : {};
      if (hasImages && Object.keys(overrides).length) setSettings((current) => ({ ...current, preset: { ...current.preset, ...overrides } }));
      await optimise(paths, false, overrides, videoOverrides);
    });
  }), [api, checkUpdates, optimise, results, selectedId, setSettings, settings.preset.scale, settings.videoPreset.scale, uploadResult]);
  const [editorInteracting, setEditorInteracting] = useState(false);
  const [pointerInside, setPointerInside] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  useFloatingPointer(windowRoot, api, !collapsed, setPointerInside);
  useEffect(() => {
    const leaveWindow = () => { setPointerInside(false); setFocusInside(false); };
    window.addEventListener("blur", leaveWindow);
    return () => window.removeEventListener("blur", leaveWindow);
  }, []);
  useEffect(() => {
    const refresh = () => {
      setEditorInteracting(!!document.querySelector('.floating-card-content[data-interacting="true"]'));
      // Removing a focused control does not reliably emit blur in a WebView.
      setFocusInside(document.hasFocus() && !!document.querySelector('.floating-results :focus-visible'));
    };
    const observer = new MutationObserver(refresh);
    observer.observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ["data-interacting"]});
    refresh();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (collapsed || pointerInside || focusInside || editorInteracting || !settings.autoHideResults || !results.length || working) return;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void api.hideCurrentWindow(); }, Math.max(1, settings.autoHideSeconds) * 1000);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [api, collapsed, pointerInside, focusInside, editorInteracting, results.length, settings.autoHideResults, settings.autoHideSeconds, working]);

  const updateFormat = async (item: ResultItem, format: ImageFormat) => {
    const smartCompression = format === "keep";
    await reoptimise(item, {
      mode: smartCompression ? "auto" : "manual",
      format,
      scale: 100,
      preventLarger: smartCompression,
    });
  };
  const undo = (item: ResultItem) => setResults((current) => current.map((candidate) => {
    if (candidate.id !== item.id || !candidate.history?.length) return candidate;
    const restored = candidate.history[candidate.history.length - 1];
    if (candidate.preview && candidate.preview !== restored.preview) revokePreview(candidate.preview);
    return { ...restored, history: candidate.history.slice(0, -1) };
  }));
  const applySavedWatermark = async (item: ResultItem) => {
    try {
      const path = await makeWatermarkedImage(api, item, settings.floatingWatermark);
      const currentFormat = resultFormat(item);
      const format: ImageFormat = currentFormat === "jpeg" || currentFormat === "webp" || currentFormat === "png" ? currentFormat : "keep";
      // Preserve the displayed format. The old path forced every watermarked
      // result through lossless PNG, turning small WebP files into multi-MB PNGs.
      await reoptimise(item, {
        mode: format === "keep" ? "auto" : "manual",
        format,
        scale: 100,
        quality: format === "png" ? Math.min(90, settings.preset.quality || 86) : settings.preset.mode === "auto" ? 86 : settings.preset.quality,
        preventLarger: false,
      }, path);
    } catch (error) {
      setUpdateNotice({ text: error instanceof Error ? error.message : String(error) });
    }
  };
  const coverRunning = useRef(new Set<string>());
  const applyCover = useCallback(async (item: ResultItem) => {
    if (coverRunning.current.has(item.id) || item.status !== "done") return;
    coverRunning.current.add(item.id);
    showOperationNotice(tr(settings.language, "正在生成封面…", "Making cover…"));
    try {
      const [image] = await api.readImagesFromPaths([item.output || item.source]);
      if (!image) throw new Error(tr(settings.language, "无法读取当前图片", "Could not read the current image"));
      const cover = await renderSavedCover(new Blob([image.data.slice().buffer as ArrayBuffer], { type: image.type }));
      const path = await api.cacheImageData(new Uint8Array(await cover.blob.arrayBuffer()), `cover-${Date.now()}.png`);
      const original = item.originalSource || item.source;
      const separator = Math.max(original.lastIndexOf("/"), original.lastIndexOf("\\"));
      const destination = settings.filePlacement === "fixed-folder" ? settings.outputFolder : separator >= 0 ? original.slice(0, separator + 1) : "";
      const succeeded = await reoptimise(item, { mode: "manual", format: cover.format, quality: cover.quality, scale: 100, targetSizeKb: 0, preventLarger: false }, path, destination ? { exportMode: "fixed-folder", fixedFolder: destination } : {});
      if (!succeeded) throw new Error(tr(settings.language, "封面压缩失败，请查看当前结果提示", "Cover compression failed; see the result for details"));
      showOperationNotice(tr(settings.language, "封面已生成并压缩，可撤销", "Cover made and compressed; undo is available"));
    } catch (error) { showOperationNotice(error instanceof Error ? error.message : String(error), "error"); }
    finally { coverRunning.current.delete(item.id); }
  }, [api, reoptimise, settings.language, settings.filePlacement, settings.outputFolder, showOperationNotice]);
  const rotateResults = (fromId: string) => {
    if (results.length < 2) return;
    const index = Math.max(0, results.findIndex(item => item.id === fromId));
    const next = results[(index + 1) % results.length];
    setSelectedId(next.id);
    const slot = Array.from(windowRoot.current?.querySelectorAll<HTMLElement>(".floating-result-slot") || []).find(element => element.dataset.resultId === next.id);
    slot?.scrollIntoView({ block: "start", behavior: "instant" });
  };
  useLayoutEffect(() => {
    if (!selectedId || collapsed) return;
    const slot = Array.from(windowRoot.current?.querySelectorAll<HTMLElement>(".floating-result-slot") || []).find(element => element.dataset.resultId === selectedId);
    slot?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [selectedId, collapsed]);
  const currentResult = results.find(item => item.id === selectedId) || results[0];
  const clipboardMonitor = useClipboardMonitor(api);
  const toggleClipboardMonitor = () => {
    void clipboardMonitor.update(!clipboardMonitor.paused).then(() => showOperationNotice(clipboardMonitor.paused ? tr(settings.language, "已恢复剪贴板检测", "Clipboard monitoring resumed") : tr(settings.language, "已临时关闭剪贴板检测", "Clipboard monitoring temporarily disabled"))).catch(error => showOperationNotice(String(error), "error"));
  };
  const imageTone = useFloatingTone(currentResult?.preview);
  const compressionNotice = operationNotice?.text || updateNotice?.text;
  const updateNoticeActive = !operationNotice && !!updateNotice?.updateAvailable;
  const smartCompressionEnabled = settings.preset.mode === "auto";
  const toggleCompressionMode = () => {
    if (updateNoticeActive) {
      void api.showPreferencesWindow("about").catch(error => showOperationNotice(String(error), "error"));
      return;
    }
    if (compressionNotice) return;
    setSettings((current) => ({
      ...current,
      preset: { ...current.preset, mode: current.preset.mode === "auto" ? "manual" : "auto" },
    }));
  };
  const toggleClickThrough = async () => {
    const enabled = !settings.floatingClickThrough;
    try {
      await api.configureFloatingBehavior(settings.floatingCorner, enabled);
      setSettings((current) => ({ ...current, floatingClickThrough: enabled }));
    } catch (error) { showOperationNotice(error instanceof Error ? error.message : String(error), "error"); }
  };
  const clickThroughToggle = <FloatingClickThroughToggle api={api} language={settings.language} enabled={settings.floatingClickThrough} toggle={() => void toggleClickThrough()} />;
  const changeCollapsed = async (value: boolean) => {
    if (collapseTransition.current) return;
    collapseTransition.current = true;
    collapsedRef.current = value;
    setCollapseBusy(true);
    if (timer.current) window.clearTimeout(timer.current);
    if (resizeTimer.current) window.clearTimeout(resizeTimer.current);
    try {
      await api.setFloatingCollapsed(value);
      setPointerInside(false);
      setFocusInside(false);
      setEditorInteracting(false);
      setCollapsed(value);
    } catch (error) {
      collapsedRef.current = collapsed;
      showOperationNotice(error instanceof Error ? error.message : String(error), "error");
    } finally { collapseTransition.current = false; setCollapseBusy(false); }
  };
  if (collapsed) {
    return <main className="floating-results is-collapsed"><FloatingCollapsedLogo api={api} language={settings.language} busy={collapseBusy} expand={() => void changeCollapsed(false)} /></main>;
  }
  return <ClipboardMonitorContext.Provider value={{ paused: clipboardMonitor.paused, toggle: toggleClipboardMonitor }}><main ref={windowRoot} data-floating-alpha-clip={api.platform === "win32" || undefined} data-controls-visible={focusInside || editorInteracting} data-image-tone={imageTone} data-floating-style="immersive" style={{"--floating-radius": `${floatingRadius(settings.floatingCornerRadius)}px`} as React.CSSProperties} className={`floating-results ${settings.floatingLayout} display-list ${!results.length ? "is-empty" : "has-image"} ${settings.floatingClickThrough ? "is-click-through" : ""}`} onMouseEnter={() => setPointerInside(true)} onMouseLeave={() => setPointerInside(false)} onFocusCapture={() => setFocusInside(!!document.querySelector(".floating-results :focus-visible"))} onBlurCapture={(event) => {if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusInside(false);}}>
    {!results.length ? <section className="floating-empty" onPointerDown={startEmptyWindowDrag}>
      <DropSurface language={settings.language} active={dragging} />
      <div className="floating-empty-footer">
        <span><T language={settings.language} zh="拖动空白区域可移动悬浮窗" en="Drag empty area to move" /></span>
        <div>
          {clickThroughToggle}
          <FloatingCollapseButton api={api} language={settings.language} busy={collapseBusy} collapse={() => void changeCollapsed(true)} />
          {addLocalImages}
          <button title={tr(settings.language, "打开工作台", "Open workbench")} onPointerDown={(event) => event.stopPropagation()} onClick={() => void api.showMainWindow()}><Icon name="workbench" /></button>
          <button title={tr(settings.language, "关闭悬浮窗", "Close floating window")} onPointerDown={(event) => event.stopPropagation()} onClick={() => void api.hideCurrentWindow()}><Icon name="close" /></button>
        </div>
      </div>
    </section> : <>
      <div className="floating-list list">{results.map((item) => {
        const active = currentResult?.id === item.id;
        return <div className="floating-result-slot" key={item.id} data-result-id={item.id}><ResultCard item={item} api={api} settings={settings} active={active} allowWindowDrag notify={showOperationNotice} select={() => setSelectedId(item.id)} remove={() => remove(item.id)} downscale={() => {
          if (item.kind === "video") {
            const nextScale = Math.max(10, Math.round((item.videoScale || 100) / 2));
            void reoptimiseVideo(item, { mode: "manual", scale: nextScale, preventLarger: false });
          } else {
            void reoptimise(item, { mode: "manual", scale: 50, preventLarger: false }, item.output || item.source);
          }
        }} watermark={() => void applySavedWatermark(item)} upload={() => void uploadResult(item)} cover={() => void applyCover(item)} onCancel={item.kind === "video" ? () => { cancelVideo(item); showOperationNotice(tr(settings.language, "正在取消视频压缩…", "Cancelling video compression…")); } : undefined} pageControl={<button className="floating-result-next" title={tr(settings.language,"下一张结果","Next result")} aria-label={tr(settings.language,"下一张结果","Next result")} disabled={results.length < 2} onClick={event => { event.stopPropagation(); rotateResults(item.id); }}>{results.findIndex(result=>result.id===item.id)+1}/{results.length}</button>} undo={() => { undo(item); showOperationNotice(tr(settings.language, "已撤销上一次处理", "Last operation undone")); }} updateFormat={(format) => void updateFormat(item, format)} updateVideoFormat={(format) => { const hasCustomQuality = item.editorQuality != null && item.editorQuality !== settings.videoPreset.quality; void reoptimiseVideo(item, hasCustomQuality ? { mode: "manual", quality: item.editorQuality, targetSizeMb: 0, format, preventLarger: format === "keep" } : { format, preventLarger: format === "keep" }); }} process={async (overrides, source) => { await reoptimise(item, overrides, source || item.reencodeSource || item.output); }} processVideo={async (quality, format) => { await reoptimiseVideo(item, { mode: "manual", quality, format, targetSizeMb: 0, preventLarger: false }); }} /></div>;
      })}</div>
      <footer className="floating-footer" onPointerDown={startEmptyWindowDrag}>
        <button className={`automatic-badge mode-${smartCompressionEnabled ? "auto" : "custom"} ${operationNotice ? `operation-${operationNotice.tone}` : updateNotice ? "has-notice" : ""}`} title={compressionNotice || tr(settings.language, smartCompressionEnabled ? "点击切换为自定义压缩" : "点击切换为智能压缩", smartCompressionEnabled ? "Switch to custom compression" : "Switch to smart compression")} aria-live="polite" aria-pressed={smartCompressionEnabled} aria-disabled={Boolean(compressionNotice) && !updateNoticeActive} onClick={toggleCompressionMode}><Icon name={operationNotice ? operationNotice.tone === "success" ? "check" : "info" : updateNotice ? "info" : smartCompressionEnabled ? "spark" : "sliders"} /><span>{compressionNotice || (smartCompressionEnabled ? <T language={settings.language} zh="智能压缩" en="Smart compression" /> : <T language={settings.language} zh="自定义压缩" en="Custom compression" />)}</span></button>
        <div>{clickThroughToggle}<FloatingCollapseButton api={api} language={settings.language} busy={collapseBusy} collapse={() => void changeCollapsed(true)} />{addLocalImages}<button title={tr(settings.language, "打开完整工作台", "Open full workbench")} onClick={() => void api.showMainWindow()}><Icon name="workbench" /></button>{settings.showCopyClearButtons && <button title={tr(settings.language, "清空", "Clear all")} onClick={clear}><Icon name="trash" /></button>}<button title={tr(settings.language, "关闭悬浮窗", "Close floating window")} onClick={() => void api.hideCurrentWindow()}><Icon name="close" /></button></div>
      </footer>
    </>}
    <button className="floating-resize-handle" aria-label={tr(settings.language, "调整悬浮窗大小", "Resize floating window")} title={tr(settings.language, "拖动调整大小", "Drag to resize")} onPointerDown={(event) => { event.preventDefault(); void api.startResizeDragging("SouthEast"); }} />
  </main></ClipboardMonitorContext.Provider>;
}

function BatchOptimiser({ api }: { api: PicLiteBridge }) {
  const [settings] = useDesktopSettings();
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyFailed = useCallback((error: unknown) => setCopyError(tr(settings.language, `压缩已完成，自动复制失败：${String(error)}`, `Compression finished; automatic copy failed: ${String(error)}`)), [settings.language]);
  const { results, optimise, cancelVideo, remove, clear, working } = useOptimiser(api, settings, undefined, copyFailed, Number.POSITIVE_INFINITY);
  const [dragging, setDragging] = useState(false);
  useEffect(() => api.onFileDrop((event) => {
    setDragging(event.type === "over");
    if (event.type === "drop" && event.paths?.length) void optimise(event.paths);
  }), [api, optimise]);
  useEffect(() => api.onTrayAction((action) => {
    if (action === "preferences") void api.showPreferencesWindow();
    if (action === "dropzone") void api.showDropzoneWindow();
  }), [api]);
  const choose = async () => {
    const paths = api.selectMediaPaths
      ? await api.selectMediaPaths()
      : (await api.selectImages()).map((file) => file.path);
    if (paths.length) await optimise(paths);
  };
  return <main className="batch-window">
    <header className="batch-toolbar"><Brand /><div className="window-title"><T language={settings.language} zh="批量优化器" en="Batch optimiser" /></div><div className="toolbar-actions"><button title={tr(settings.language, "设置", "Settings")} onClick={() => void api.showPreferencesWindow()}><Icon name="gear" /></button></div></header>
    {copyError && <p role="alert">{copyError}</p>}
    <section className={`batch-drop ${dragging ? "active" : ""}`} onDoubleClick={() => void choose()}>
      <DropSurface language={settings.language} active={dragging} />
      <button className="primary" onClick={() => void choose()}><Icon name="plus" /><T language={settings.language} zh="选择图片或视频" en="Choose images or videos" /></button>
    </section>
    <section className="batch-table">
      <header><span><T language={settings.language} zh="文件" en="File" /></span><span><T language={settings.language} zh="原始" en="Original" /></span><span><T language={settings.language} zh="结果" en="Result" /></span><span><T language={settings.language} zh="节省" en="Saved" /></span><span /></header>
      {!results.length ? <div className="batch-empty"><Icon name="image" /><T language={settings.language} zh="拖入图片或视频开始" en="Drop images or videos to begin" /></div> : results.map((item) => <div className="batch-row" key={item.id}>
        <span className="batch-name">{item.preview ? <img src={item.preview} alt="" /> : <Icon name={item.kind === "video" ? "video" : "image"} />}<span><strong>{fileName(item.source)}</strong><small>{item.status === "working" ? (item.kind === "video" ? videoProgressLabel(settings.language, item.videoProgress) : tr(settings.language, "正在优化", "Optimising")) : item.error || fileName(item.output || "")}</small></span></span>
        <span>{formatBytes(item.originalBytes)}</span><span>{formatBytes(item.outputBytes)}</span><span className="saved">{percentage(item) == null ? "—" : `${percentage(item)}%`}</span><span className="row-actions">{item.kind === "video" && item.status === "working" ? <button title={tr(settings.language, "取消", "Cancel")} onClick={() => cancelVideo(item)}><Icon name="stop" /></button> : <button disabled={!item.output} title={tr(settings.language, "显示文件", "Reveal")} onClick={() => item.output && void api.revealPath(item.output)}><Icon name="folder" /></button>}<button title={tr(settings.language, "移除", "Remove")} onClick={() => remove(item.id)}><Icon name="close" /></button></span>
      </div>)}
    </section>
    <footer className="batch-status"><span>{working ? tr(settings.language, "正在处理…", "Working…") : tr(settings.language, `完成 ${results.filter((item) => item.status === "done").length} / ${results.length}`, `Done ${results.filter((item) => item.status === "done").length} / ${results.length}`)}</span><div className="progress"><i style={{ width: results.length ? `${results.filter((item) => item.status !== "working").length / results.length * 100}%` : "0%" }} /></div><button disabled={!results.length} onClick={clear}><T language={settings.language} zh="停止并清空" en="Stop and clear" /></button></footer>
  </main>;
}

type SettingsSection = "general" | "workbench" | "clipboard" | "files" | "images" | "video" | "dropzone" | "zones" | "floating" | "hosting" | "plugins" | "shortcuts" | "about" | "sponsor";

const SETTINGS_SECTIONS = new Set<SettingsSection>(["general", "workbench", "clipboard", "files", "images", "video", "dropzone", "zones", "floating", "hosting", "plugins", "shortcuts", "about", "sponsor"]);

const MAIN_DESKTOP_PREFERENCES_KEY = "piclite.desktopPreferences.v1";
type WorkbenchFileSettings = { exportPackaging: "individual" | "zip"; exportMode: "same-folder" | "fixed-folder" | "overwrite"; exportSuffix: string; exportFolder: string; renameTemplate: string; confirmOverwrite: boolean };
const DEFAULT_WORKBENCH_FILE_SETTINGS: WorkbenchFileSettings = { exportPackaging: "individual", exportMode: "same-folder", exportSuffix: "-piclite", exportFolder: "", renameTemplate: "{name}{suffix}", confirmOverwrite: true };
function loadWorkbenchFileSettings(): WorkbenchFileSettings {
  try { return { ...DEFAULT_WORKBENCH_FILE_SETTINGS, ...JSON.parse(localStorage.getItem(MAIN_DESKTOP_PREFERENCES_KEY) || "{}") }; }
  catch { return DEFAULT_WORKBENCH_FILE_SETTINGS; }
}

function requestedSettingsSection(): SettingsSection {
  const requested = localStorage.getItem(REQUESTED_SETTINGS_SECTION_KEY);
  localStorage.removeItem(REQUESTED_SETTINGS_SECTION_KEY);
  if (requested && SETTINGS_SECTIONS.has(requested as SettingsSection)) return requested as SettingsSection;
  return "general";
}

const settingsNav: Array<{ id: SettingsSection; icon: string; zh: string; en: string; group?: string }> = [
  { id: "general", icon: "gear", zh: "外观与通用", en: "Appearance & General" },
  { id: "workbench", icon: "folder", zh: "导出与文件", en: "Export & Files", group: "workbench" },
  { id: "images", icon: "image", zh: "压缩规则", en: "Compression Rules", group: "floating" },
  { id: "video", icon: "video", zh: "视频压缩", en: "Video" },
  { id: "files", icon: "folder", zh: "文件保存", en: "File Saving" },
  { id: "clipboard", icon: "clipboard", zh: "剪贴板", en: "Clipboard" },
  { id: "dropzone", icon: "drop", zh: "拖放区", en: "Drop Zone" },
  { id: "zones", icon: "zones", zh: "悬浮按钮", en: "Action Buttons" },
  { id: "floating", icon: "results", zh: "悬浮结果", en: "Floating Results" },
  { id: "hosting", icon: "upload", zh: "图床上传", en: "Image Hosting", group: "tools" },
  { id: "plugins", icon: "zones", zh: "插件", en: "Plugins" },
  { id: "shortcuts", icon: "shortcut", zh: "键盘快捷键", en: "Keyboard Shortcuts", group: "automation" },
  { id: "about", icon: "info", zh: "更新与关于", en: "Updates & About", group: "support" },
  { id: "sponsor", icon: "heart", zh: "赞助支持", en: "Support PicLite" },
];

const FLOATING_ACTION_OPTIONS: FloatingAction[] = ["downscale", "undo", "quality", "copy-file", "copy", "upload", "save", "cover", "watermark", "preview", "reveal", "gallery", "clipboard-monitor"];

function floatingActionLabel(language: Language, action: FloatingAction) {
  return ({
    cover: tr(language,"自动封面","Auto cover"),
    quality: tr(language,"压缩质量","Quality"),
    save: tr(language,"保存副本","Save copy"),
    downscale: tr(language, "减半", "Half"),
    watermark: tr(language, "水印", "Watermark"),
    undo: tr(language, "撤销", "Undo"),
    copy: tr(language, "兼容复制", "Copy compatible image"),
    "copy-file": tr(language, "复制压缩文件", "Copy compressed file"),
    preview: tr(language, "预览", "Preview"),
    reveal: tr(language, "定位", "Reveal"),
    "clipboard-monitor": tr(language, "剪贴板检测开关", "Clipboard monitoring"),
    gallery: tr(language, "图库", "Library"),
    upload: tr(language, "图床", "Upload"),
  } as Record<FloatingAction, string>)[action];
}

function floatingActionIcon(action: FloatingAction) {
  return ({ "clipboard-monitor":"clipboard", cover:"image", quality:"sliders", save:"save", downscale: "minus", watermark: "watermark", undo: "undo", copy: "copy", "copy-file": "document", preview: "eye", reveal: "folder", gallery: "gallery", upload: "upload" } as Record<FloatingAction, string>)[action];
}

function SettingsRow({ title, note, children }: { title: React.ReactNode; note?: React.ReactNode; children: React.ReactNode }) {
  return <div className="settings-row"><div><strong>{title}</strong>{note && <small>{note}</small>}</div><div className="settings-control">{children}</div></div>;
}

function SettingsCard({ title, note, children }: { title?: React.ReactNode; note?: React.ReactNode; children: React.ReactNode }) {
  return <section className="settings-block">{title && <header><h2>{title}</h2>{note && <p>{note}</p>}</header>}<div className="settings-card">{children}</div></section>;
}

function Preferences({ api }: { api: PicLiteBridge }) {
  const [settings, setSettings] = useDesktopSettings();
  const [workbenchFiles, setWorkbenchFiles] = useState<WorkbenchFileSettings>(loadWorkbenchFileSettings);
  const [section, setSection] = useState<SettingsSection>(requestedSettingsSection);
  const [updateText, setUpdateText] = useState("");
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [autostartStatus, setAutostartStatus] = useState("");
  const clipboardMonitor = useClipboardMonitor(api);
  const [recordingShortcut, setRecordingShortcut] = useState<"shortcutToggleDropzone" | "shortcutOptimiseClipboard" | "shortcutShowMain" | "shortcutShowGallery" | "shortcutUploadCurrent" | null>(null);
  const [shortcutStatus, setShortcutStatus] = useState("");
  const [cleanupText, setCleanupText] = useState("");
  const [systemFonts, setSystemFonts] = useState<SystemFontInfo[]>([]);
  const [fontStatus, setFontStatus] = useState("");
  const fontInputRef = useRef<HTMLInputElement>(null);
  const pluginInputRef = useRef<HTMLInputElement>(null);
  const [workspacePlugins, setWorkspacePlugins] = useState<WorkspacePlugin[]>(loadWorkspacePlugins);
  const [pluginUrl, setPluginUrl] = useState("https://banner.xmit.dev/");
  const [pluginStatus, setPluginStatus] = useState("");
  const [uploadProfile, setUploadProfile] = useState<StoredUploadProfile>({ provider: "webdav", endpoint: "", bucket: "", region: "auto", accessKey: "", username: "", port: 22, remotePath: "piclite", publicBaseUrl: "", keyPath: "", pathStyle: true, secret: "" });
  const [uploadSaved, setUploadSaved] = useState("");
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [checkingFfmpeg, setCheckingFfmpeg] = useState(false);
  const language = settings.language;
  const patch = <K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) => setSettings((current) => ({ ...current, [key]: value }));
  const patchPreset = (value: Partial<DesktopSettings["preset"]>) => setSettings((current) => ({ ...current, preset: { ...current.preset, ...value } }));
  const patchVideoPreset = (value: Partial<VideoPreset>) => setSettings((current) => ({ ...current, videoPreset: { ...current.videoPreset, ...value } }));
  const refreshFfmpeg = useCallback(async (customPath?: string, forceRefresh = false) => {
    if (!api.getFfmpegStatus) {
      setFfmpegStatus({ available: false, hwEncoders: [], error: tr(language, "当前环境不支持 FFmpeg 检测", "FFmpeg detection is unavailable here") });
      return;
    }
    setCheckingFfmpeg(true);
    try {
      const status = await api.getFfmpegStatus(customPath, forceRefresh);
      if (status && typeof status === "object") {
        setFfmpegStatus({
          available: Boolean(status.available),
          ffmpegPath: status.ffmpegPath,
          ffprobePath: status.ffprobePath,
          version: status.version,
          hwEncoders: Array.isArray(status.hwEncoders) ? status.hwEncoders : [],
          error: status.error,
        });
      } else {
        setFfmpegStatus({ available: false, hwEncoders: [], error: tr(language, "未检测到 FFmpeg", "FFmpeg not detected") });
      }
    } catch (error) {
      setFfmpegStatus({ available: false, hwEncoders: [], error: error instanceof Error ? error.message : String(error) });
    } finally {
      setCheckingFfmpeg(false);
    }
  }, [api, language]);
  const patchWorkbenchFiles = (value: Partial<WorkbenchFileSettings>) => setWorkbenchFiles((current) => {
    const next = { ...current, ...value };
    const existing = (() => { try { return JSON.parse(localStorage.getItem(MAIN_DESKTOP_PREFERENCES_KEY) || "{}"); } catch { return {}; } })();
    localStorage.setItem(MAIN_DESKTOP_PREFERENCES_KEY, JSON.stringify({ ...existing, ...next }));
    return next;
  });
  useEffect(() => { void getLaunchAtLogin().then((value) => patch("launchAtLogin", value)).catch(error => setAutostartStatus(String(error))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void api.setWindowTheme(settings.appearance);
    void api.updateDesktopPreferences({
      minimizeToTray: true,
      showInTaskbarDock: settings.showInTaskbarDock,
      clipboardWatcherEnabled: settings.clipboardOptimiser,
      clipboardExcludeOffice: settings.clipboardExcludeOffice,
      clipboardExcludedApps: settings.clipboardExcludedApps,
      clipboardVideoEnabled: settings.clipboardVideoEnabled,
      clipboardVideoMaxMb: settings.clipboardVideoMaxMb,
      customFfmpegPath: settings.customFfmpegPath.trim() || undefined,
      videoPreset: settings.videoPreset,
      language: settings.language,
    });
  }, [api, settings.appearance, settings.clipboardOptimiser, settings.clipboardExcludeOffice, settings.clipboardExcludedApps, settings.clipboardVideoEnabled, settings.clipboardVideoMaxMb, settings.customFfmpegPath, settings.language, settings.showInTaskbarDock, settings.videoPreset]);
  useEffect(() => {
    if (section !== "video") return;
    const timer = window.setTimeout(() => void refreshFfmpeg(settings.customFfmpegPath), 0);
    return () => window.clearTimeout(timer);
  }, [section, refreshFfmpeg]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void api.configureFloatingBehavior(settings.floatingCorner, settings.floatingClickThrough).catch(() => undefined); }, [api, settings.floatingCorner, settings.floatingClickThrough]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyAppearance = () => {
      const resolved = settings.appearance === "system" ? (media.matches ? "dark" : "light") : settings.appearance;
      document.documentElement.lang = settings.language === "en" ? "en" : "zh-CN";
      document.documentElement.dataset.theme = resolved;
      document.documentElement.dataset.palette = settings.colorTheme;
      document.documentElement.style.colorScheme = resolved;
    };
    applyAppearance();
    media.addEventListener("change", applyAppearance);
    return () => media.removeEventListener("change", applyAppearance);
  }, [settings.appearance, settings.colorTheme, settings.language]);
  const refreshFonts = useCallback(async () => {
    setFontStatus(tr(language, "正在读取本地字体…", "Reading local fonts…"));
    try {
      const [fonts, imported] = await Promise.all([api.listSystemFonts(), api.loadImportedFonts()]);
      setSystemFonts([...fonts, ...imported.filter(font => !font.family.startsWith("piclite-ui-")).map((font) => ({ family: font.family, path: "", faceIndex: 0 }))]);
      await Promise.all(imported.map((font) => installFontFace(font.family, font.data).catch(() => undefined)));
      const fontCount = new Set([...fonts.map((font) => font.family), ...imported.map((font) => font.family)]).size;
      setFontStatus(tr(language, `已读取 ${fontCount} 个字体`, `${fontCount} ${fontCount === 1 ? "font" : "fonts"} available`));
    } catch (error) {
      setFontStatus(error instanceof Error ? error.message : String(error));
    }
  }, [api, language]);
  useEffect(() => {
    const timer = window.setTimeout(() => void Promise.all([refreshFonts(), api.loadUploadProfile()]).then(([, profile]) => { if (profile) setUploadProfile(profile); }), 0);
    return () => window.clearTimeout(timer);
  }, [api, refreshFonts]);
  useEffect(() => { localStorage.setItem(WORKSPACE_PLUGINS_KEY, JSON.stringify(workspacePlugins)); }, [workspacePlugins]);
  useEffect(() => api.onTrayAction((action) => {
    if (action === "image_host_settings") setSection("hosting");
    if (action.startsWith("preferences_section:")) {
      const requested = action.slice("preferences_section:".length) as SettingsSection;
      if (SETTINGS_SECTIONS.has(requested)) setSection(requested);
    }
  }), [api]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== REQUESTED_SETTINGS_SECTION_KEY || !event.newValue) return;
      const requested = event.newValue as SettingsSection;
      if (SETTINGS_SECTIONS.has(requested)) {
        setSection(requested);
        localStorage.removeItem(REQUESTED_SETTINGS_SECTION_KEY);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);


  const toggleAutostart = async (value: boolean) => {
    try {
      const actual = await setLaunchAtLogin(value);
      patch("launchAtLogin", actual);
      setAutostartStatus(tr(language, actual ? "已启用，登录后静默进入菜单栏" : "已关闭登录时启动", actual ? "Enabled; starts quietly in the menu bar" : "Launch at login disabled"));
    } catch (error) { setAutostartStatus(String(error)); }
  };
  const chooseOutput = async () => {
    const path = await api.selectFolder("export");
    if (path) patch("outputFolder", path);
  };
  const chooseWorkbenchOutput = async () => {
    const path = await api.selectFolder("export");
    if (path) patchWorkbenchFiles({ exportFolder: path, exportMode: "fixed-folder" });
  };
  const captureShortcut = useCallback((event: ShortcutKeyEvent & { preventDefault: () => void; stopPropagation: () => void }, key: "shortcutToggleDropzone" | "shortcutOptimiseClipboard" | "shortcutShowMain" | "shortcutShowGallery" | "shortcutUploadCurrent") => {
    event.preventDefault();
    event.stopPropagation();
    const shortcut = shortcutFromEvent(event);
    if (shortcut === null) return;
    if (shortcut === "escape") {
      setRecordingShortcut(null);
      return;
    }
    setSettings((current) => ({ ...current, [key]: shortcut }));
    setRecordingShortcut(null);
  }, [setSettings]);
  useEffect(() => {
    if (!recordingShortcut) return;
    const capture = (event: globalThis.KeyboardEvent) => captureShortcut(event, recordingShortcut);
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [captureShortcut, recordingShortcut]);
  useEffect(() => {
    void api.configureGlobalShortcuts({
      enabled: settings.shortcutsEnabled && !recordingShortcut,
      toggleDropzone: settings.shortcutToggleDropzone,
      optimiseClipboard: settings.shortcutOptimiseClipboard,
      showMain: settings.shortcutShowMain,
      showGallery: settings.shortcutShowGallery,
      uploadCurrent: settings.shortcutUploadCurrent,
    }).then(() => setShortcutStatus(""), (error) => setShortcutStatus(error instanceof Error ? error.message : String(error)));
  }, [api, recordingShortcut, settings.shortcutOptimiseClipboard, settings.shortcutShowGallery, settings.shortcutShowMain, settings.shortcutToggleDropzone, settings.shortcutUploadCurrent, settings.shortcutsEnabled]);
  const cleanNow = async () => {
    if (!settings.outputFolder) return;
    setCleanupText(tr(language, "正在清理…", "Cleaning…"));
    try {
      const result = await api.cleanupOptimisedFiles({ folder: settings.outputFolder, suffix: settings.outputSuffix, olderThanSeconds: cleanupSeconds(settings) });
      setCleanupText(tr(language, `已删除 ${result.deleted} 张到期结果图`, `Deleted ${result.deleted} expired result(s)`));
    } catch (error) {
      setCleanupText(error instanceof Error ? error.message : String(error));
    }
  };
  const checkUpdates = useCallback(async () => {
    setCheckingUpdate(true);
    setUpdateText(tr(language, "正在检查…", "Checking…"));
    setAvailableUpdate(null);
    try {
      const info = await api.checkForUpdates();
      setAvailableUpdate(info.available ? info : null);
      localStorage.setItem(LAST_UPDATE_CHECK_KEY, String(Date.now()));
      setUpdateText(info.available ? tr(language, `发现新版本 ${info.latestVersion}`, `Version ${info.latestVersion} is available`) : tr(language, `已经是最新版 ${info.currentVersion}`, `PicLite ${info.currentVersion} is up to date`));
    } catch (error) {
      setUpdateText(tr(language, `检查更新失败：${error}`, `Update check failed: ${error}`));
    } finally {
      setCheckingUpdate(false);
    }
  }, [api, language]);
  useEffect(() => {
    if (section !== "about" || updateText) return;
    const timer = window.setTimeout(() => void checkUpdates(), 80);
    return () => window.clearTimeout(timer);
  }, [checkUpdates, section, updateText]);
  const selectWatermarkFont = async (family: string) => {
    patch("floatingWatermark", { ...settings.floatingWatermark, fontFamily: family });
    setFontStatus(tr(language, `正在载入 ${family}…`, `Loading ${family}…`));
    try {
      await ensureFontLoaded(api, family, systemFonts);
      setFontStatus(tr(language, `已应用 ${family}`, `${family} applied`));
    } catch (error) {
      setFontStatus(error instanceof Error ? error.message : String(error));
    }
  };
  const importFont = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const family = file.name.replace(/\.(ttf|otf|ttc|woff2?)$/i, "");
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      await api.saveImportedFont(family, data);
      await installFontFace(family, data);
      await selectWatermarkFont(family);
      await refreshFonts();
    } catch (error) {
      setFontStatus(error instanceof Error ? error.message : String(error));
    }
  };
  const importPlugin = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      let name = file.name.replace(/\.(html?|js|json)$/i, "");
      let source = file.name.toLowerCase().endsWith(".js") ? jsPluginDocument(raw) : raw;
      if (file.name.toLowerCase().endsWith(".json")) {
        const manifest = JSON.parse(raw) as { name?: string; nameZh?: string; nameEn?: string; html?: string; script?: string; url?: string };
        name = manifest.name || manifest.nameZh || name;
        source = manifest.html || (manifest.script ? jsPluginDocument(manifest.script) : "");
        setWorkspacePlugins((current) => [...current, { id: `custom-${Date.now()}`, nameZh: manifest.nameZh || name, nameEn: manifest.nameEn || manifest.name || name, kind: manifest.url ? "url" : "html", enabled: true, source, url: manifest.url }]);
      } else {
        setWorkspacePlugins((current) => [...current, { id: `custom-${Date.now()}`, nameZh: name, nameEn: name, kind: "html", enabled: true, source }]);
      }
      setPluginStatus(tr(language, "插件已添加到工作台", "Plugin added to the workbench"));
    } catch (error) {
      setPluginStatus(error instanceof Error ? error.message : String(error));
    }
  };
  const addUrlPlugin = () => {
    try {
      const url = new URL(pluginUrl);
      if (!/^https?:$/.test(url.protocol)) throw new Error(tr(language, "只支持 HTTP(S) 地址", "Only HTTP(S) URLs are supported"));
      setWorkspacePlugins((current) => [...current, { id: `url-${Date.now()}`, nameZh: url.hostname, nameEn: url.hostname, kind: "url", enabled: true, url: url.toString() }]);
      setPluginStatus(tr(language, "网页插件已添加到工作台", "Web plugin added to the workbench"));
    } catch (error) {
      setPluginStatus(error instanceof Error ? error.message : String(error));
    }
  };

  return <main className="preferences-window">
    <input ref={fontInputRef} className="visually-hidden" type="file" accept=".ttf,.otf,.ttc,.woff,.woff2,font/ttf,font/otf" onChange={(event) => void importFont(event)} />
    <input ref={pluginInputRef} className="visually-hidden" type="file" accept=".html,.htm,.js,.json,text/html,text/javascript,application/json" onChange={(event) => void importPlugin(event)} />
    <aside className="settings-sidebar"><Brand />
      <nav>{settingsNav.map((item) => {
        const marker = item.group ? <span className="nav-group" key={`${item.group}-label`}>{item.group === "workbench" ? tr(language, "工作台设置", "Workbench Settings") : item.group === "floating" ? tr(language, "悬浮窗设置", "Floating Window Settings") : item.group === "tools" ? tr(language, "扩展功能", "Extensions") : item.group === "automation" ? tr(language, "快捷键与自动化", "Shortcuts & Automation") : tr(language, "支持", "Support")}</span> : null;
        return <span className="nav-entry" key={item.id}>{marker}<button className={section === item.id ? "active" : ""} onClick={() => setSection(item.id)}><Icon name={item.icon} /><span>{tr(language, item.zh, item.en)}</span></button></span>;
      })}</nav>
    </aside>
    <div className="settings-content">
      {section === "general" && <>
        <SettingsCard title={<T language={language} zh="外观与配色" en="Appearance & colours" />} note={<T language={language} zh="选择后会立即同步到主窗口、设置和悬浮结果" en="Changes apply immediately to the main window, preferences and floating results" />}>
          <SettingsRow title={<T language={language} zh="语言" en="Language" />}><div className="segmented"><button className={language === "zh" ? "active" : ""} onClick={() => patch("language", "zh")}>中文</button><button className={language === "en" ? "active" : ""} onClick={() => patch("language", "en")}>English</button></div></SettingsRow>
          <SettingsRow title={<T language={language} zh="外观" en="Appearance" />}><Select label={tr(language, "外观", "Appearance")} value={settings.appearance} onChange={(value) => patch("appearance", value)}><option value="system">{tr(language, "跟随系统", "System")}</option><option value="light">{tr(language, "浅色", "Light")}</option><option value="dark">{tr(language, "深色", "Dark")}</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="界面配色" en="Colour theme" />} note={<T language={language} zh="选择一套你看着舒服的主色调" en="Choose the colour palette you prefer" />}><div className="settings-palette-picker">
            {([
              ["white", tr(language, "纯白", "Pure white")],
              ["graphite", tr(language, "石墨蓝", "Graphite")],
              ["mist", tr(language, "雾蓝", "Mist blue")],
              ["violet", tr(language, "紫晶", "Violet")],
              ["green", tr(language, "经典绿", "Classic green")],
            ] as const).map(([value, label]) => <button type="button" className={`settings-palette ${value} ${settings.colorTheme === value ? "active" : ""}`} aria-pressed={settings.colorTheme === value} key={value} onClick={() => patch("colorTheme", value)}><span aria-hidden="true"><i /><i /><i /></span><b>{label}</b></button>)}
          </div></SettingsRow>
          <InterfaceTypographyControls language={language} bridge={api}/>
          <SettingsRow title={<T language={language} zh="登录时启动" en="Launch at login" />} note={autostartStatus}><Switch label="launch" checked={settings.launchAtLogin} onChange={(value) => void toggleAutostart(value)} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="临时关闭剪贴板检测" en="Temporarily disable clipboard monitoring" />} note={<T language={language} zh="仅暂停剪贴板自动检测，文件夹监测和手动处理照常；重启后恢复" en="Pauses clipboard detection only; folder monitoring and manual actions continue. Resets after restarting." />}><Switch label="pause clipboard" checked={clipboardMonitor.paused} onChange={value => { void clipboardMonitor.update(value).catch(error => setAutostartStatus(String(error))); }} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="在任务栏 / Dock 显示" en="Show in taskbar / Dock" />} note={settings.showInTaskbarDock ? <T language={language} zh="主窗口失焦后保持显示，可从任务栏或 Dock 随时切换回来" en="Keep the main window available from the taskbar or Dock when it loses focus" /> : <T language={language} zh="不占用任务栏或 Dock，主窗口失焦后隐藏到托盘或菜单栏" en="Hide the main window to the tray or menu bar when it loses focus" />}><Switch label="taskbar dock" checked={settings.showInTaskbarDock} onChange={(value) => patch("showInTaskbarDock", value)} /></SettingsRow>
        </SettingsCard>
        <SettingsCard title={<T language={language} zh="优化" en="Optimisation" />}>
          <SettingsRow title={<T language={language} zh="移除 EXIF 元数据" en="Strip EXIF metadata" />} note={<T language={language} zh="移除位置、相机、日期等可识别信息" en="Remove location, camera, date and other identifiable metadata" />}><Switch label="metadata" checked={settings.stripMetadata} onChange={(value) => { patch("stripMetadata", value); patchPreset({ stripMetadata: value }); }} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="保留色彩配置" en="Preserve colour profile" />} note={<T language={language} zh="转换格式时尽量保持视觉颜色一致" en="Keep visual colours consistent across conversions" />}><Switch label="color" checked={settings.preserveColorProfile} onChange={(value) => patch("preserveColorProfile", value)} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="避免优化后变大" en="Never make files larger" />}><Switch label="larger" checked={settings.preset.preventLarger} onChange={(value) => patchPreset({ preventLarger: value })} /></SettingsRow>
        </SettingsCard>
      </>}
      {section === "workbench" && <SettingsCard title={<T language={language} zh="工作台导出与文件" en="Workbench export and files" />} note={<T language={language} zh="只控制主窗口工作台的“导出”按钮，不影响悬浮窗和文件夹监测" en="Controls the main workbench Export button only; floating results and folder watch use their own rules" />}>
        <SettingsRow title={<T language={language} zh="批量导出方式" en="Batch export" />} note={<T language={language} zh="ZIP 会下载到系统默认下载位置；图片数据不会重新压缩" en="ZIP downloads to the system Downloads folder; image data is not recompressed" />}><Select label="batch export packaging" value={workbenchFiles.exportPackaging} onChange={(value) => patchWorkbenchFiles({ exportPackaging: value })}><option value="individual">{tr(language, "逐张导出", "Separate image files")}</option><option value="zip">{tr(language, "打包为 ZIP", "Package as ZIP")}</option></Select></SettingsRow>
        <SettingsRow title={<T language={language} zh="导出位置" en="Export location" />}><Select label="workbench export placement" value={workbenchFiles.exportMode} onChange={(value) => patchWorkbenchFiles({ exportMode: value })}><option value="same-folder">{tr(language, "原文件夹重命名", "Rename in original folder")}</option><option value="fixed-folder">{tr(language, "固定文件夹", "Fixed folder")}</option><option value="overwrite">{tr(language, "覆盖源文件", "Replace original")}</option></Select></SettingsRow>
        {workbenchFiles.exportMode !== "overwrite" && <SettingsRow title={<T language={language} zh="文件名后缀" en="Filename suffix" />}><input value={workbenchFiles.exportSuffix} onChange={(event) => patchWorkbenchFiles({ exportSuffix: event.target.value })} placeholder="-piclite" /></SettingsRow>}
        {workbenchFiles.exportMode !== "overwrite" && <SettingsRow title={<T language={language} zh="重命名模板" en="Rename template" />} note={<T language={language} zh="支持 {name} {suffix} {date} {time} {datetime} {size} {width} {height} {ext}" en="Supports {name} {suffix} {date} {time} {datetime} {size} {width} {height} {ext}" />}><input value={workbenchFiles.renameTemplate} onChange={(event) => patchWorkbenchFiles({ renameTemplate: event.target.value })} /></SettingsRow>}
        {workbenchFiles.exportMode === "fixed-folder" && <SettingsRow title={<T language={language} zh="固定输出文件夹" en="Fixed output folder" />}><button className="path-button" onClick={() => void chooseWorkbenchOutput()}>{workbenchFiles.exportFolder || tr(language, "选择文件夹…", "Choose folder…")}</button></SettingsRow>}
        {workbenchFiles.exportMode === "overwrite" && <SettingsRow title={<T language={language} zh="覆盖前再次确认" en="Confirm before replacing" />} note={<T language={language} zh="覆盖操作无法撤销" en="Replacing a file cannot be undone" />}><Switch label="confirm overwrite" checked={workbenchFiles.confirmOverwrite} onChange={(value) => patchWorkbenchFiles({ confirmOverwrite: value })} /></SettingsRow>}
      </SettingsCard>}
      {section === "clipboard" && <SettingsCard title={<T language={language} zh="剪贴板" en="Clipboard" />} note={<T language={language} zh="自动监测复制的图片并优化" en="Watch copied images and optimise them automatically" />}>
        <SettingsRow title={<T language={language} zh="自动复制压缩结果到剪贴板" en="Automatically copy compressed results" />} note={<T language={language} zh="悬浮窗或批量窗口压缩完成后复制最终图片；批量复制最后一张成功结果，不会再次触发压缩" en="Copy the final image after floating or batch compression; batches copy the last successful result without triggering compression again" />}><Switch label={tr(language, "自动复制压缩结果到剪贴板", "Automatically copy compressed results")} checked={settings.autoCopyDropResults} onChange={(value) => patch("autoCopyDropResults", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="启用剪贴板优化器" en="Enable clipboard optimiser" />}><Switch label="clipboard" checked={settings.clipboardOptimiser} onChange={(value) => patch("clipboardOptimiser", value)} /></SettingsRow>
        <ClipboardSourceControls language={language} office={settings.clipboardExcludeOffice} apps={settings.clipboardExcludedApps} onOfficeChange={value => patch("clipboardExcludeOffice", value)} onAppsChange={apps => patch("clipboardExcludedApps", apps)} />
        <SettingsRow title={<T language={language} zh="图片数据" en="Image data" />} note={<T language={language} zh="截图和从应用中复制的像素数据" en="Screenshots and pixels copied from applications" />}><Switch label="image data" checked={settings.clipboardImageData} onChange={(value) => patch("clipboardImageData", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="图片文件" en="Image files" />} note={<T language={language} zh="从文件管理器复制的图片路径" en="Image paths copied from the file manager" />}><Switch label="files" checked={settings.clipboardImageFiles} onChange={(value) => patch("clipboardImageFiles", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="优化复制的视频文件" en="Optimise copied video files" />} note={<T language={language} zh="从文件管理器复制视频后自动压缩（默认关闭，避免意外耗时转码）" en="Automatically compress videos copied from the file manager (off by default)" />}><Switch label={tr(language, "优化复制的视频文件", "Optimise copied video files")} checked={settings.clipboardVideoEnabled} onChange={(value) => patch("clipboardVideoEnabled", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="剪贴板视频体积上限" en="Max clipboard video size" />} note={<T language={language} zh="超过该大小的复制视频会自动跳过" en="Copied videos larger than this limit are skipped automatically" />}><span className="number-field"><input aria-label={tr(language, "剪贴板视频体积上限", "Max clipboard video size (MB)")} type="number" min="1" max="10240" value={settings.clipboardVideoMaxMb} onChange={(event) => patch("clipboardVideoMaxMb", Math.max(1, Math.min(10240, Math.round(Number(event.target.value) || 200))))} /> MB</span></SettingsRow>
        <SettingsRow title={<T language={language} zh="保留所有剪贴板结果" en="Keep all clipboard results" />} note={<T language={language} zh="每次复制生成独立结果，不替换上一次" en="Append each result instead of replacing the previous one" />}><Switch label="keep" checked={settings.keepClipboardResults} onChange={(value) => patch("keepClipboardResults", value)} /></SettingsRow>
      </SettingsCard>}
      {section === "files" && <><SettingsCard title={<T language={language} zh="悬浮窗文件保存" en="Floating window file saving" />} note={<T language={language} zh="只控制剪贴板、拖放区和悬浮结果生成的文件" en="Controls files created by clipboard, drop zone and floating results only" />}>
        <SettingsRow title={<T language={language} zh="优化文件位置" en="Optimised file placement" />} note={<T language={language} zh="原图保留不变，优化结果写入所选位置" en="Keep originals and write optimised results to the selected location" />}><Select label="placement" value={settings.filePlacement} onChange={(value) => patch("filePlacement", value)}><option value="same-folder">{tr(language, "原文件夹", "Same folder as original")}</option><option value="fixed-folder">{tr(language, "指定文件夹", "Specific folder")}</option></Select></SettingsRow>
        <SettingsRow title={<T language={language} zh="文件名后缀" en="Filename suffix" />}><input value={settings.outputSuffix} onChange={(event) => patch("outputSuffix", event.target.value)} placeholder="-piclite" /></SettingsRow>
        <SettingsRow title={<T language={language} zh="重命名模板" en="Rename template" />} note={<T language={language} zh="可用：{name} {suffix} {date} {time} {datetime} {size} {width} {height} {ext}" en="Variables: {name} {suffix} {date} {time} {datetime} {size} {width} {height} {ext}" />}><input value={settings.renameTemplate} onChange={(event) => patch("renameTemplate", event.target.value)} placeholder="{name}{suffix}" /></SettingsRow>
        {settings.filePlacement === "fixed-folder" && <SettingsRow title={<T language={language} zh="输出目录" en="Output folder" />}><button className="path-button" onClick={() => void chooseOutput()}>{settings.outputFolder || tr(language, "选择文件夹…", "Choose folder…")}</button></SettingsRow>}
        <SettingsRow title={<T language={language} zh="保留创建和修改日期" en="Preserve creation and modification dates" />}><Switch label="dates" checked={settings.preserveDates} onChange={(value) => patch("preserveDates", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="定期清理结果图" en="Clean up results automatically" />} note={settings.filePlacement === "fixed-folder" ? <T language={language} zh="只删除指定输出目录中带当前 PicLite 后缀的到期图片" en="Only expired images with the current PicLite suffix are removed from the output folder" /> : <T language={language} zh="请先选择“指定文件夹”，以免扫描和误删原图目录" en="Choose “Specific folder” first so original folders are never scanned" />}><Switch label="cleanup" checked={settings.autoCleanupEnabled} onChange={(value) => patch("autoCleanupEnabled", value)} /></SettingsRow>
        {settings.autoCleanupEnabled && <SettingsRow title={<T language={language} zh="保留时长" en="Keep results for" />} note={cleanupText}><span className="number-field"><input type="number" min="1" max="999" value={settings.autoCleanupAmount} onChange={(event) => patch("autoCleanupAmount", Math.max(1, Number(event.target.value)))} /><Select label="cleanup unit" value={settings.autoCleanupUnit} onChange={(value) => patch("autoCleanupUnit", value)}><option value="hours">{tr(language, "小时", "hours")}</option><option value="days">{tr(language, "天", "days")}</option><option value="months">{tr(language, "月", "months")}</option></Select><button className="settings-button" disabled={settings.filePlacement !== "fixed-folder" || !settings.outputFolder} onClick={() => void cleanNow()}>{tr(language, "立即清理", "Clean now")}</button></span></SettingsRow>}
      </SettingsCard></>}
      {section === "images" && <>
        <SettingsCard title={<T language={language} zh="工作台性能" en="Workbench performance" />}>
          <BatchPerformanceSettings language={language} readMemory={api.getSystemMemory} />
        </SettingsCard>
        <SettingsCard title={<T language={language} zh="图片优化规则" en="Image optimisation rules" />}>
          <SettingsRow title={<T language={language} zh="智能压缩" en="Smart compression" />} note={<T language={language} zh="静态图实测 JPEG、WebP、PNG 并选择收益最好的格式。动图默认争取压到 500 KB，可降低画质、等比缩小和抽帧，保持播放时长；下方体积上限优先生效" en="Static images measure JPEG, WebP and PNG. Animations aim for 500 KB using lower quality, proportional resizing and frame thinning while preserving duration; the size limit below takes priority" />}><Switch label="smart compression" checked={settings.preset.mode === "auto"} onChange={(value) => patchPreset({ mode: value ? "auto" : "manual" })} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="压缩质量" en="Compression quality" />} note={settings.preset.mode === "auto" ? tr(language, "自动", "Automatic") : `${settings.preset.quality}%`}><input disabled={settings.preset.mode === "auto"} type="range" min="5" max="100" value={settings.preset.quality} onChange={(event) => patchPreset({ mode: "manual", quality: Number(event.target.value) })} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="缩放" en="Downscale" />} note={settings.preset.mode === "auto" ? "100%" : `${settings.preset.scale}%`}><input disabled={settings.preset.mode === "auto"} type="range" min="5" max="100" value={settings.preset.scale} onChange={(event) => patchPreset({ mode: "manual", scale: Number(event.target.value) })} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="输出格式" en="Output format" />}><Select label="format" disabled={settings.preset.mode === "auto"} value={settings.preset.mode === "auto" ? "keep" : settings.preset.format} onChange={(value) => patchPreset({ format: value })}><option value="keep">{tr(language, settings.preset.mode === "auto" ? "自动择优（JPEG / WebP / PNG）" : "保持原格式", settings.preset.mode === "auto" ? "Auto-select (JPEG / WebP / PNG)" : "Keep original format")}</option><option value="jpeg">JPEG</option><option value="webp">WebP</option><option value="png">PNG</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="目标文件大小" en="Target file size" />} note={<T language={language} zh="设为 0 时静态图不限，智能动图默认目标 500 KB；可手动指定上限，动图会适当缩小和抽帧" en="0 leaves static images unlimited; smart animations target 500 KB. A custom limit overrides this and can resize and thin animation frames" />}><span className="number-field"><input type="number" min="0" max="102400" value={settings.preset.targetSizeKb} onChange={(event) => patchPreset({ targetSizeKb: Math.max(0, Math.min(102400, Number(event.target.value) || 0)) })} /> KB</span></SettingsRow>
        </SettingsCard>
      </>}
      {section === "video" && <>
        <SettingsCard title={<T language={language} zh="FFmpeg 引擎" en="FFmpeg engine" />} note={<T language={language} zh="视频压缩完全在本机通过 FFmpeg 执行，支持 MP4、MOV、MKV、WebM、M4V 与 AVI" en="Video compression runs locally via FFmpeg for MP4, MOV, MKV, WebM, M4V and AVI" />}>
          <div className="video-status-banner">
            <div className="video-status-main">
              <span className={`video-status-badge ${checkingFfmpeg ? "checking" : ffmpegStatus?.available ? "ready" : "missing"}`}>
                {checkingFfmpeg
                  ? tr(language, "检测中…", "Checking…")
                  : ffmpegStatus?.available
                    ? tr(language, "FFmpeg 已就绪", "FFmpeg ready")
                    : tr(language, "未检测到 FFmpeg", "FFmpeg not found")}
              </span>
              {ffmpegStatus?.version && <small className="video-version-text">{ffmpegStatus.version}</small>}
              {ffmpegStatus?.ffmpegPath && <code className="video-path-text" title={ffmpegStatus.ffmpegPath}>{ffmpegStatus.ffmpegPath}</code>}
              {!ffmpegStatus?.available && !checkingFfmpeg && ffmpegStatus?.error && <small className="video-error-text">{ffmpegStatus.error}</small>}
            </div>
            <button type="button" className="settings-button" disabled={checkingFfmpeg} onClick={() => void refreshFfmpeg(settings.customFfmpegPath, true)}><T language={language} zh="重新检测" en="Refresh" /></button>
          </div>
          <SettingsRow title={<T language={language} zh="已检测硬件编码器" en="Detected GPU encoders" />} note={<T language={language} zh="启用硬件加速时自动选用可用 GPU 编码器，失败时回退至 CPU" en="Used automatically when hardware acceleration is on; falls back to CPU if needed" />}>
            <div className="video-hw-chips">
              {ffmpegStatus?.hwEncoders?.length
                ? ffmpegStatus.hwEncoders.map((encoder) => <span className="video-hw-chip" key={encoder}>{encoder}</span>)
                : <span className="video-hw-chip muted"><T language={language} zh="仅 CPU (libx264 / libx265)" en="CPU only (libx264 / libx265)" /></span>}
            </div>
          </SettingsRow>
          <SettingsRow title={<T language={language} zh="自定义 FFmpeg 路径" en="Custom FFmpeg path" />} note={<T language={language} zh="留空自动从系统 PATH 或常见目录查找，可填写 ffmpeg 可执行文件完整路径" en="Leave empty to auto-detect, or enter the full path to the ffmpeg binary" />}>
            <span className="inline-fields video-path-fields">
              <input
                aria-label={tr(language, "自定义 FFmpeg 路径", "Custom FFmpeg path")}
                value={settings.customFfmpegPath}
                placeholder={tr(language, "留空自动检测", "Auto-detect")}
                onChange={(event) => patch("customFfmpegPath", event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void refreshFfmpeg(settings.customFfmpegPath, true); }}
              />
              <button type="button" className="settings-button" disabled={checkingFfmpeg} onClick={() => void refreshFfmpeg(settings.customFfmpegPath, true)}><T language={language} zh="检测" en="Check" /></button>
            </span>
          </SettingsRow>
          {!checkingFfmpeg && ffmpegStatus && !ffmpegStatus.available && (
            <div className="video-install-hint">
              <strong><T language={language} zh="如何安装 FFmpeg" en="How to install FFmpeg" /></strong>
              <p><T language={language} zh="Windows 可运行 winget install Gyan.FFmpeg；macOS 可运行 brew install ffmpeg；Linux 可运行 sudo apt install ffmpeg，完成后点击上方“重新检测”。" en="Install with winget install Gyan.FFmpeg on Windows, brew install ffmpeg on macOS, or apt install ffmpeg on Linux, then click Refresh." /></p>
            </div>
          )}
        </SettingsCard>
        <SettingsCard title={<T language={language} zh="默认视频压缩规则" en="Default video compression" />} note={<T language={language} zh="悬浮窗、剪贴板与文件夹监测默认使用此预设（视频始终单线程逐个编码以保护系统流畅）" en="Used by floating results, clipboard and folder watch (videos encode one at a time)" />}>
          <SettingsRow title={<T language={language} zh="压缩模式" en="Compression mode" />}><Select label={tr(language, "压缩模式", "Compression mode")} value={settings.videoPreset.mode} onChange={(mode: VideoCompressMode) => patchVideoPreset(mode === "manual" ? { mode } : { mode, quality: videoModeQuality(mode) })}><option value="lossless">{tr(language, "无损优先 (高画质)", "Lossless (High quality)")}</option><option value="balanced">{tr(language, "智能平衡 (推荐)", "Balanced (Recommended)")}</option><option value="smaller">{tr(language, "更小体积 (紧凑)", "Smaller (Compact)")}</option><option value="manual">{tr(language, "自定义画质", "Manual quality")}</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="输出格式" en="Output format" />}><Select label={tr(language, "视频输出格式", "Video output format")} value={settings.videoPreset.format} onChange={(format: VideoOutputFormat) => patchVideoPreset({ format })}><option value="keep">{tr(language, "自动 / 保持原格式", "Auto / Keep original")}</option><option value="mp4">MP4 (H.264 / H.265)</option><option value="webm">WebM (VP9)</option><option value="gif">GIF</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="编码画质" en="Encoding quality" />} note={`${settings.videoPreset.quality}%`}><input aria-label={tr(language, "视频编码画质", "Video encoding quality")} type="range" min="1" max="100" value={settings.videoPreset.quality} onChange={(event) => patchVideoPreset({ mode: "manual", quality: Number(event.target.value) })} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="目标大小" en="Target size" />} note={<T language={language} zh="设为 0 表示不限制；大于 0 时自动计算码率并启用 2-pass 编码" en="0 leaves size unlimited; values above 0 compute bitrate and use 2-pass encoding" />}><span className="number-field"><input aria-label={tr(language, "视频目标大小 (MB)", "Target video size (MB)")} type="number" min="0" max="10240" step="0.5" value={settings.videoPreset.targetSizeMb} onChange={(event) => patchVideoPreset({ targetSizeMb: Math.max(0, Math.min(10240, Number(event.target.value) || 0)) })} /> MB</span></SettingsRow>
          <SettingsRow title={<T language={language} zh="最大分辨率" en="Max resolution" />} note={<T language={language} zh="仅在视频超出上限时等比缩小，宽高自动取偶数" en="Downscales proportionally only when larger, keeping even dimensions" />}><Select label={tr(language, "最大分辨率", "Max resolution")} value={videoResolutionValue(settings.videoPreset.maxWidth, settings.videoPreset.maxHeight)} onChange={(value) => patchVideoPreset(videoResolutionBounds(value))}><option value="0">{tr(language, "不限制", "No limit")}</option><option value="2160">4K (3840 × 2160)</option><option value="1080">1080p (1920 × 1080)</option><option value="720">720p (1280 × 720)</option><option value="480">480p (854 × 480)</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="帧率上限" en="Frame rate cap" />}><Select label={tr(language, "帧率上限", "Frame rate cap")} value={String(settings.videoPreset.maxFps)} onChange={(value) => patchVideoPreset({ maxFps: Number(value) || 0 })}><option value="0">{tr(language, "保持原帧率", "Keep original")}</option><option value="60">60 fps</option><option value="30">30 fps</option><option value="24">24 fps</option><option value="15">15 fps</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="音频处理" en="Audio" />}><Select label={tr(language, "音频处理", "Audio mode")} value={settings.videoPreset.audioMode} onChange={(audioMode: VideoAudioMode) => patchVideoPreset({ audioMode })}><option value="compress">{tr(language, "压缩音频 (AAC / Opus)", "Compress (AAC / Opus)")}</option><option value="keep">{tr(language, "保留原音轨", "Keep original")}</option><option value="mute">{tr(language, "移除音轨 (静音)", "Mute (Remove audio)")}</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="硬件加速编码" en="Hardware acceleration" />} note={<T language={language} zh="优先调用 NVENC / Quick Sync / AMF / VideoToolbox" en="Prefer NVENC / Quick Sync / AMF / VideoToolbox when supported" />}><Switch label={tr(language, "硬件加速编码", "Hardware acceleration")} checked={settings.videoPreset.hardwareAccel} onChange={(hardwareAccel) => patchVideoPreset({ hardwareAccel })} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="移除元数据" en="Strip metadata" />} note={<T language={language} zh="清理拍摄设备、位置和章节标签" en="Remove device, location and chapter tags" />}><Switch label={tr(language, "移除视频元数据", "Strip video metadata")} checked={settings.videoPreset.stripMetadata} onChange={(stripMetadata) => patchVideoPreset({ stripMetadata })} /></SettingsRow>
          <SettingsRow title={<T language={language} zh="避免压缩后变大" en="Never make files larger" />} note={<T language={language} zh="常规压缩若输出更大则自动保留原视频" en="Keep the original video if ordinary compression makes it larger" />}><Switch label={tr(language, "避免视频变大", "Never make video larger")} checked={settings.videoPreset.preventLarger} onChange={(preventLarger) => patchVideoPreset({ preventLarger })} /></SettingsRow>
        </SettingsCard>
      </>}
      {section === "dropzone" && <SettingsCard title={<T language={language} zh="拖放区" en="Drop zone" />} note={<T language={language} zh="把图片或视频拖入悬浮结果窗口即可优化" en="Drop images or videos into the floating results window to optimise them" />}>
        <SettingsRow title={<T language={language} zh="批量模式阈值" en="Batch mode threshold" />} note={<T language={language} zh="超过此数量时改用批量窗口" en="Use the batch window above this file count" />}><span className="number-field"><input type="number" min="2" max="500" value={settings.batchThreshold} onChange={(event) => patch("batchThreshold", Math.max(2, Number(event.target.value)))} /> {tr(language, "个文件", "files")}</span></SettingsRow>
        <div className="dropzone-demo"><DropSurface language={language} active /></div>
      </SettingsCard>}
      {section === "zones" && <SettingsCard title={<T language={language} zh="悬浮按钮" en="Floating action buttons" />} note={<T language={language} zh="按顺序配置悬浮结果中显示的功能，最多 6 个。点击下方功能即可添加。" en="Choose and order up to six actions shown over floating results. Select an action below to add it." />}>
        <div className="floating-action-configurator">
          <div className="floating-action-slots">
            {Array.from({ length: 6 }, (_, index) => {
              const action = settings.floatingActions[index];
              if (!action) return <div className="floating-action-slot empty" key={`empty-${index}`}><Icon name="plus" /><span>{tr(language, "添加功能", "Add action")}</span><small>{index + 1}</small></div>;
              return <div className="floating-action-slot" key={action}>
                <span className="action-slot-icon"><Icon name={floatingActionIcon(action)} /></span>
                <strong>{floatingActionLabel(language, action)}</strong>
                <small>{index + 1}</small>
                <span className="action-slot-controls">
                  <button disabled={index === 0} title={tr(language, "向前移动", "Move earlier")} onClick={() => setSettings((current) => { const next = [...current.floatingActions]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return { ...current, floatingActions: next }; })}>←</button>
                  <button disabled={index === settings.floatingActions.length - 1} title={tr(language, "向后移动", "Move later")} onClick={() => setSettings((current) => { const next = [...current.floatingActions]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; return { ...current, floatingActions: next }; })}>→</button>
                  <button title={tr(language, "移除", "Remove")} onClick={() => setSettings((current) => ({ ...current, floatingActions: current.floatingActions.filter((value) => value !== action) }))}>×</button>
                </span>
              </div>;
            })}
          </div>
          <div className="floating-action-library">
            <span>{tr(language, "可添加功能", "Available actions")}</span>
            <div>{FLOATING_ACTION_OPTIONS.map((action) => {
              const selected = settings.floatingActions.includes(action);
              return <button key={action} disabled={selected || settings.floatingActions.length >= 6} onClick={() => setSettings((current) => ({ ...current, floatingActions: [...current.floatingActions, action].slice(0, 6) }))}><Icon name={floatingActionIcon(action)} /><span>{floatingActionLabel(language, action)}</span>{selected && <small>{tr(language, "已添加", "Added")}</small>}</button>;
            })}</div>
          </div>
        </div>
      </SettingsCard>}
      {section === "floating" && <SettingsCard title={<T language={language} zh="悬浮结果" en="Floating results" />} note={<T language={language} zh="优化结束后在桌面边缘显示结果卡片" en="Show result cards at the edge of the desktop" />}>
        <SettingsRow title={<T language={language} zh="圆角弧度" en="Corner radius" />} note={<T language={language} zh="0 为直角，调整后即时应用并自动保存" en="0 gives square corners; changes apply immediately and are saved" />}><span className="floating-radius-control"><input aria-label={tr(language, "悬浮窗圆角", "Floating corner radius")} type="range" min="0" max="28" step="1" value={settings.floatingCornerRadius} onChange={event => patch("floatingCornerRadius", floatingRadius(Number(event.target.value)))} /><output>{settings.floatingCornerRadius} px</output></span></SettingsRow>
        <SettingsRow title={<T language={language} zh="鼠标穿透" en="Click through" />} note={<T language={language} zh="开启后仅穿透开关可点击，其余区域的点击均传递给下方窗口" en="Only the click-through toggle stays clickable; all other areas pass clicks to the window below." />}><Switch label="click through" checked={settings.floatingClickThrough} onChange={(value) => patch("floatingClickThrough", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="显示悬浮结果" en="Show floating results" />}><Switch label="floating" checked={settings.enableFloatingResults} onChange={(value) => patch("enableFloatingResults", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="允许截图 / 录屏捕获" en="Allow screenshot / recording capture" />} note={settings.allowFloatingCapture ? <T language={language} zh="悬浮窗会出现在系统截图和录屏中" en="The floating window can appear in screenshots and recordings" /> : <T language={language} zh="使用系统内容保护隐藏悬浮窗；部分第三方采集工具可能不遵守此设置" en="Hide the floating window using OS content protection; some third-party capture tools may ignore it" />}><Switch label="screen capture" checked={settings.allowFloatingCapture} onChange={(value) => patch("allowFloatingCapture", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="屏幕位置" en="Position on screen" />}><Select label="corner" value={settings.floatingCorner} onChange={(value) => patch("floatingCorner", value)}><option value="bottom-right">{tr(language, "右下角", "Bottom right")}</option><option value="bottom-left">{tr(language, "左下角", "Bottom left")}</option><option value="top-right">{tr(language, "右上角", "Top right")}</option><option value="top-left">{tr(language, "左上角", "Top left")}</option></Select></SettingsRow>
        <SettingsRow title={<T language={language} zh="最多保留结果" en="Maximum results" />} note={<T language={language} zh="超过数量时自动移除最早的结果" en="The oldest result is dismissed when the limit is reached" />}><span className="number-field"><input type="number" min="1" max="20" value={settings.floatingMaxResults} onChange={(event) => patch("floatingMaxResults", Math.max(1, Math.min(20, Number(event.target.value) || 1)))} /> {tr(language, "张", settings.floatingMaxResults === 1 ? "image" : "images")}</span></SettingsRow>
        <SettingsRow title={<T language={language} zh="悬浮按钮" en="Floating actions" />} note={<T language={language} zh="已移到“悬浮按钮”页面，可配置顺序和最多 6 个功能。" en="Configure the order and up to six actions on the Action Buttons page." />}><button className="settings-button" onClick={() => setSection("zones")}><T language={language} zh="配置按钮" en="Configure actions" /></button></SettingsRow>
        <SettingsRow title={<T language={language} zh="水印文字与字体" en="Watermark text and font" />} note={fontStatus}><span className="inline-fields"><input value={settings.floatingWatermark.text} onChange={(event) => patch("floatingWatermark", { ...settings.floatingWatermark, text: event.target.value })} /><select value={settings.floatingWatermark.fontFamily} onChange={(event) => void selectWatermarkFont(event.target.value)}><option value={settings.floatingWatermark.fontFamily}>{settings.floatingWatermark.fontFamily}</option>{[...new Set(systemFonts.map((font) => font.family))].filter((font) => font !== settings.floatingWatermark.fontFamily).sort().map((font) => <option key={font} value={font}>{font}</option>)}</select><button className="settings-button" onClick={() => void refreshFonts()}>{tr(language, "读取系统字体", "Scan fonts")}</button><button className="settings-button" onClick={() => fontInputRef.current?.click()}>{tr(language, "导入字体", "Import font")}</button></span></SettingsRow>
        <SettingsRow title={<T language={language} zh="字号 / 密度 / 方向" en="Size / density / angle" />}><span className="inline-fields compact"><input title="size" type="number" min="0.5" max="30" step="0.5" value={settings.floatingWatermark.fontScale} onChange={(event) => patch("floatingWatermark", { ...settings.floatingWatermark, fontScale: Number(event.target.value) })} /><input title="density" type="number" min="1" max="100" value={settings.floatingWatermark.density} onChange={(event) => patch("floatingWatermark", { ...settings.floatingWatermark, density: Number(event.target.value) })} /><input title="rotation" type="number" min="-180" max="180" value={settings.floatingWatermark.rotation} onChange={(event) => patch("floatingWatermark", { ...settings.floatingWatermark, rotation: Number(event.target.value) })} /></span></SettingsRow>
        <SettingsRow title={<T language={language} zh="颜色 / 透明度" en="Colour / opacity" />}><span className="inline-fields compact"><input type="color" value={settings.floatingWatermark.color} onChange={(event) => patch("floatingWatermark", { ...settings.floatingWatermark, color: event.target.value })} /><input type="number" min="1" max="100" value={settings.floatingWatermark.opacity} onChange={(event) => patch("floatingWatermark", { ...settings.floatingWatermark, opacity: Number(event.target.value) })} /></span></SettingsRow>
        <SettingsRow title={<T language={language} zh="自动隐藏" en="Auto hide" />}><Switch label="hide" checked={settings.autoHideResults} onChange={(value) => patch("autoHideResults", value)} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="结果保留时间" en="Dismiss result after" />}><span className="number-field"><input type="number" min="1" max="300" value={settings.autoHideSeconds} onChange={(event) => patch("autoHideSeconds", Math.max(1, Number(event.target.value)))} /> {tr(language, "秒", "seconds")}</span></SettingsRow>
        <div className="floating-preview" aria-hidden="true" inert style={{ "--floating-radius": `${floatingRadius(settings.floatingCornerRadius)}px` } as React.CSSProperties}>
          <div className="floating-results has-image display-list" data-floating-style="immersive">
            <div className="floating-list list"><div className="floating-result-slot"><ResultCard item={{ id: "preview", source: "example-photo.jpg", output: "example-photo-piclite.webp", preview: `${import.meta.env.BASE_URL}studio-coast.webp`, originalBytes: 750000, outputBytes: 211000, keptOriginal: false, status: "done", width: 1536, height: 1024 }} api={api} settings={settings} active pageControl={<span className="floating-result-next">1/3</span>} select={() => undefined} remove={() => undefined} downscale={() => undefined} watermark={() => undefined} upload={() => undefined} undo={() => undefined} updateFormat={() => undefined} /></div></div>
            <footer className="floating-footer"><span className="automatic-badge"><Icon name="spark" /></span><div>{["pointer-through", "minus", "workbench", "trash", "close"].map(name => <button tabIndex={-1} key={name}><Icon name={name} /></button>)}</div></footer>
          </div>
        </div>
      </SettingsCard>}
      {section === "hosting" && <SettingsCard title={<T language={language} zh="图床上传" en="Image hosting" />} note={<T language={language} zh="兼容 WebDAV、S3/R2、OSS、FTP 和 SFTP；成功后自动复制链接" en="WebDAV, S3/R2, OSS, FTP and SFTP; the resulting URL is copied automatically" />}>
        <SettingsRow title={<T language={language} zh="服务类型" en="Provider" />}><Select label="provider" value={uploadProfile.provider} onChange={(provider) => setUploadProfile((current) => ({ ...current, provider }))}><option value="webdav">WebDAV</option><option value="s3">S3 / MinIO</option><option value="r2">Cloudflare R2</option><option value="oss">Aliyun OSS</option><option value="ftp">FTP</option><option value="sftp">SFTP</option></Select></SettingsRow>
        <SettingsRow title="Endpoint"><input value={uploadProfile.endpoint} onChange={(event) => setUploadProfile((current) => ({ ...current, endpoint: event.target.value }))} placeholder="https://…" /></SettingsRow>
        {(["s3", "r2", "oss"] as string[]).includes(uploadProfile.provider) && <><SettingsRow title="Bucket"><input value={uploadProfile.bucket} onChange={(event) => setUploadProfile((current) => ({ ...current, bucket: event.target.value }))} /></SettingsRow><SettingsRow title="Access Key"><input value={uploadProfile.accessKey} onChange={(event) => setUploadProfile((current) => ({ ...current, accessKey: event.target.value }))} /></SettingsRow></>}
        {(["s3", "r2"] as string[]).includes(uploadProfile.provider) && <SettingsRow title="Region"><input value={uploadProfile.region} onChange={(event) => setUploadProfile((current) => ({ ...current, region: event.target.value }))} placeholder={uploadProfile.provider === "r2" ? "auto" : "us-east-1"} /></SettingsRow>}
        {(["webdav", "ftp", "sftp"] as string[]).includes(uploadProfile.provider) && <SettingsRow title={<T language={language} zh="用户名" en="Username" />}><input value={uploadProfile.username} onChange={(event) => setUploadProfile((current) => ({ ...current, username: event.target.value }))} /></SettingsRow>}
        {(["ftp", "sftp"] as string[]).includes(uploadProfile.provider) && <SettingsRow title={<T language={language} zh="端口" en="Port" />}><input type="number" min="1" max="65535" value={uploadProfile.port} onChange={(event) => setUploadProfile((current) => ({ ...current, port: Number(event.target.value) }))} /></SettingsRow>}
        {uploadProfile.provider === "sftp" && <SettingsRow title={<T language={language} zh="SSH 私钥路径（可选）" en="SSH private key path (optional)" />}><input value={uploadProfile.keyPath} onChange={(event) => setUploadProfile((current) => ({ ...current, keyPath: event.target.value }))} /></SettingsRow>}
        <SettingsRow title={<T language={language} zh="密码 / Secret" en="Password / Secret" />}><input type="password" value={uploadProfile.secret} onChange={(event) => setUploadProfile((current) => ({ ...current, secret: event.target.value }))} /></SettingsRow>
        {uploadProfile.provider === "s3" && <SettingsRow title={<T language={language} zh="Path-style 地址" en="Path-style URLs" />} note={<T language={language} zh="MinIO 与部分自建 S3 通常需要开启" en="Usually required by MinIO and some self-hosted S3 services" />}><Switch label="path style" checked={uploadProfile.pathStyle} onChange={(pathStyle) => setUploadProfile((current) => ({ ...current, pathStyle }))} /></SettingsRow>}
        <SettingsRow title={<T language={language} zh="远端目录" en="Remote folder" />}><input value={uploadProfile.remotePath} onChange={(event) => setUploadProfile((current) => ({ ...current, remotePath: event.target.value }))} /></SettingsRow>
        <SettingsRow title={<T language={language} zh="公开访问地址" en="Public base URL" />} note={uploadSaved}><span className="inline-fields"><input value={uploadProfile.publicBaseUrl} onChange={(event) => setUploadProfile((current) => ({ ...current, publicBaseUrl: event.target.value }))} /><button className="settings-button" onClick={() => void api.saveUploadProfile(uploadProfile).then(() => setUploadSaved(tr(language, "已保存到本机", "Saved locally")))}><T language={language} zh="保存" en="Save" /></button></span></SettingsRow>
      </SettingsCard>}
      {section === "plugins" && <SettingsCard title={<T language={language} zh="工作台插件" en="Workbench plugins" />} note={pluginStatus || <T language={language} zh="启用内置功能，或载入本地 HTML / JavaScript 和网页工具。插件在隔离工作台中运行。" en="Enable built-ins or load local HTML/JavaScript and web tools. Plugins run in an isolated workbench." />}>
        {workspacePlugins.map((plugin) => <SettingsRow key={plugin.id} title={plugin.kind === "builtin" ? (language === "zh" ? plugin.nameZh : plugin.nameEn) : <input className="plugin-title-input" aria-label={tr(language, "插件显示名称", "Plugin display title")} value={language === "zh" ? plugin.nameZh : plugin.nameEn} onChange={(event) => { const name = event.target.value; setWorkspacePlugins((current) => current.map((item) => item.id === plugin.id ? { ...item, nameZh: name, nameEn: name } : item)); }} />} note={plugin.kind === "builtin" ? tr(language, "内置插件", "Built-in plugin") : plugin.kind === "url" ? plugin.url : tr(language, "本地沙箱插件", "Local sandboxed plugin")}><span className="inline-fields"><Switch label={plugin.nameEn} checked={plugin.enabled} onChange={(enabled) => setWorkspacePlugins((current) => current.map((item) => item.id === plugin.id ? { ...item, enabled } : item))} />{plugin.kind !== "builtin" && <button className="settings-button danger" onClick={() => setWorkspacePlugins((current) => current.filter((item) => item.id !== plugin.id))}>{tr(language, "移除", "Remove")}</button>}</span></SettingsRow>)}
        <SettingsRow title={<T language={language} zh="本地插件" en="Local plugin" />} note={<T language={language} zh="支持 .html、.js 和 manifest.json" en="Supports .html, .js and manifest.json" />}><button className="settings-button" onClick={() => pluginInputRef.current?.click()}>{tr(language, "导入插件", "Import plugin")}</button></SettingsRow>
        <SettingsRow title={<T language={language} zh="网页工具" en="Web tool" />} note={<T language={language} zh="例如 https://banner.xmit.dev/" en="For example https://banner.xmit.dev/" />}><span className="inline-fields"><input value={pluginUrl} onChange={(event) => setPluginUrl(event.target.value)} /><button className="settings-button" onClick={addUrlPlugin}>{tr(language, "添加", "Add")}</button></span></SettingsRow>
        <SettingsRow title={<T language={language} zh="打开工作台" en="Open workbench" />} note={<T language={language} zh="启用的插件会显示在主窗口顶部导航中" en="Enabled plugins appear in the main window navigation" />}><button className="settings-button" onClick={() => void api.showMainWindow()}>{tr(language, "查看插件", "View plugins")}</button></SettingsRow>
      </SettingsCard>}
      {section === "shortcuts" && <SettingsCard title={<T language={language} zh="键盘快捷键" en="Keyboard shortcuts" />} note={<T language={language} zh="点击快捷键后直接按下新组合；Delete 可清除，Esc 可取消。剪贴板快捷压缩不依赖自动监听。" en="Click a shortcut and press a new combination. Delete clears it and Esc cancels. Clipboard optimisation works without clipboard monitoring." />}>
        <SettingsRow title={<T language={language} zh="启用全局快捷键" en="Enable global shortcuts" />}><Switch label="shortcuts" checked={settings.shortcutsEnabled} onChange={(value) => patch("shortcutsEnabled", value)} /></SettingsRow>
        {([
          ["shortcutToggleDropzone", tr(language, "打开 / 关闭悬浮窗", "Toggle floating window")],
          ["shortcutOptimiseClipboard", tr(language, "压缩当前剪贴板图片或视频", "Optimise current clipboard image or video")],
          ["shortcutShowMain", tr(language, "显示主窗口", "Show main window")],
          ["shortcutShowGallery", tr(language, "打开图库", "Open library")],
          ["shortcutUploadCurrent", tr(language, "上传当前悬浮结果", "Upload current floating result")],
        ] as const).map(([key, title]) => <SettingsRow key={key} title={title}><button className={`shortcut-recorder ${recordingShortcut === key ? "recording" : ""}`} aria-pressed={recordingShortcut === key} onClick={() => setRecordingShortcut((current) => current === key ? null : key)}>{recordingShortcut === key ? tr(language, "请按快捷键…", "Press shortcut…") : shortcutLabel(settings[key], api.platform)}</button></SettingsRow>)}
        {shortcutStatus && <p className="settings-status error">{shortcutStatus}</p>}
      </SettingsCard>}
      {section === "about" && <>
        <section className="update-about-hero"><Brand /><div><span><T language={language} zh="当前版本" en="Current version" /></span><strong>PicLite v{APP_VERSION}</strong><small><T language={language} zh={`更新时间 ${APP_RELEASE_DATE}`} en={`Updated ${APP_RELEASE_DATE}`} /> · Tauri 2 + Rust</small></div></section>
        <SettingsCard title={<T language={language} zh="更新" en="Updates" />}>
          <SettingsRow title={<T language={language} zh="自动检查更新" en="Automatic update checks" />} note={<T language={language} zh="按设定频率检查 GitHub Releases" en="Check for app updates at the selected interval" />}><Select label={tr(language, "自动检查更新", "Automatic update checks")} value={settings.updateCheckFrequency} onChange={(value) => patch("updateCheckFrequency", value)}><option value="startup">{tr(language, "打开软件时", "When PicLite opens")}</option><option value="daily">{tr(language, "每天", "Daily")}</option><option value="weekly">{tr(language, "每周", "Weekly")}</option><option value="never">{tr(language, "不自动检查", "Never")}</option></Select></SettingsRow>
          <SettingsRow title={<T language={language} zh="软件更新" en="Software update" />} note={<span aria-live="polite">{updateText}</span>}>{availableUpdate && <UpdateButton key={availableUpdate.latestVersion} className="settings-button" api={api} info={availableUpdate} t={(zh, en) => tr(language, zh, en)} onError={setUpdateText} />}{!availableUpdate && <button className="settings-button" disabled={checkingUpdate} onClick={() => void checkUpdates()}><T language={language} zh="立即检查" en="Check now" /></button>}</SettingsRow>
        </SettingsCard>
        <SettingsCard title={<T language={language} zh="关于 PicLite" en="About PicLite" />}><div className="about-pane"><p><T language={language} zh="面向自媒体工作人员和开发人员的本地优先跨平台媒体优化工具。" en="A local-first, cross-platform media optimiser for content creators and developers." /></p><small>GPL-3.0-or-later · Tauri 2 + Rust</small><p><T language={language} zh="工作流与部分实现基于 GPL 项目 Clop；PicLite 使用独立名称、图标和跨平台实现。" en="Workflow and parts of the implementation are based on the GPL-licensed Clop project. PicLite uses its own name, icons and cross-platform implementation." /></p><button className="settings-button" onClick={() => void api.openExternal("https://github.com/amiaoapp/PicLite")}><T language={language} zh="打开 GitHub" en="Open GitHub" /></button></div></SettingsCard>
      </>}
      {section === "sponsor" && <>
        <section className="sponsor-hero">
          <span className="sponsor-heart" aria-hidden="true"><Icon name="heart" /></span>
          <div><span><T language={language} zh="感谢赞助支持" en="Thank you for supporting PicLite" /></span><strong><T language={language} zh="让 PicLite 继续轻盈地走下去" en="Help PicLite keep moving forward" /></strong><small><T language={language} zh="软件会继续免费维护。每一份支持，都会用于开发、测试和跨平台发布。" en="PicLite will remain free to use. Your support helps fund development, testing and cross-platform releases." /></small></div>
        </section>
        <SettingsCard title={<T language={language} zh="赞助方式" en="Ways to support" />} note={<T language={language} zh="请选择你方便的方式，感谢你的认可。" en="Choose whichever method works for you. Thank you." />}>
          <div className="sponsor-grid">
            {SPONSOR_METHODS.map((method) => <figure className="sponsor-method" key={method.id}>
              <div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={method.image} alt={tr(language, `${method.zh}收款码`, `${method.en} payment QR code`)} />
                {method.id === "tron" && <span className="sponsor-wallet-address"><small>{tr(language, "钱包地址", "Wallet address")}</small><code><b>TV3yLCDwV9RVeW1hb</b><b>yUY7i3UKrMK63gJ5x</b></code></span>}
              </div>
              <figcaption>{tr(language, method.zh, method.en)}</figcaption>
            </figure>)}
          </div>
        </SettingsCard>
        <SettingsCard title={<T language={language} zh="找到阿喵" en="Find Amiao online" />} note={<T language={language} zh="网站与社交平台" en="Website and social profiles" />}>
          <div className="creator-links">
            {CREATOR_LINKS.map((link) => <button type="button" key={link.id} title={link.label} aria-label={link.label} onClick={() => void api.openExternal(link.url)}><Icon name={link.icon} /><span>{link.label}</span></button>)}
          </div>
        </SettingsCard>
      </>}
    </div>
  </main>;
}

export function PicLiteDesktopApp() {
  useLiquidGlassTheme();
  if (!bridge) return <div className="fatal">PicLite desktop bridge is unavailable.</div>;
  if (bridge.windowLabel === "preferences") return <Preferences api={bridge} />;
  if (bridge.windowLabel === "dropzone") return <FloatingResults api={bridge} />;
  return <BatchOptimiser api={bridge} />;
}
