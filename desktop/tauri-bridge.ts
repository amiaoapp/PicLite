import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import packageManifest from "../package.json";
import type { SystemMemory } from "../app/batch-compression";
import { SUPPORTED_IMAGE_PATH } from "../app/image-formats";
import { isVideoPath, type VideoProgressEvent } from "../app/video-formats";
import type { UpdateProgress } from "./update-types";

type EncodedImage = { name: string; type: string; path: string; data: string; previewData?: string; previewType?: string; width?: number; height?: number };
type EncodedImageEntry = {
  name: string;
  type: string;
  path: string;
  originalBytes: number;
  width: number;
  height: number;
  animated: boolean;
  thumbnailType: string;
  thumbnailData: string;
};

function decodeBase64(value: string) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBase64(value: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < value.length; offset += chunkSize) {
    binary += String.fromCharCode(...value.subarray(offset, offset + chunkSize));
  }
  return window.btoa(binary);
}

function platformName() {
  const value = navigator.userAgent.toLowerCase();
  if (value.includes("windows")) return "win32";
  if (value.includes("mac os") || value.includes("macintosh")) return "darwin";
  return "linux";
}

function isImagePath(path: string) {
  return SUPPORTED_IMAGE_PATH.test(path.split(/[\\/]/).pop() || path);
}

function mediaPathsOnly(paths: string[]) {
  return paths.filter((path) => isImagePath(path) || isVideoPath(path));
}

if ("__TAURI_INTERNALS__" in window) {
  const currentWindow = getCurrentWindow();
  const currentWebview = getCurrentWebview();
  document.documentElement.dataset.platform = platformName();
  document.documentElement.classList.add(currentWindow.label === "dropzone" ? "dropzone-root" : "desktop-root");
  window.picLite = {
    platform: platformName(),
    windowLabel: currentWindow.label,
    readClipboardImage: async () => {
      const result = await invoke<{ data: string; name?: string; type?: string } | null>("read_clipboard_image");
      return result ? { ...result, data: decodeBase64(result.data) } : null;
    },
    readClipboardPaths: () => invoke<string[]>("read_clipboard_paths"),
    getClipboardMonitorPaused: () => invoke<boolean>("get_clipboard_monitor_paused"),
    setClipboardMonitorPaused: (paused) => invoke<boolean>("set_clipboard_monitor_paused", { paused }),
    onClipboardMonitorPaused: (callback) => {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen<boolean>("clipboard:monitor-paused", event => callback(event.payload)).then(stop => {
        if (disposed) stop(); else unlisten = stop;
      });
      return () => { disposed = true; unlisten?.(); };
    },
    takePendingClipboard: async () => {
      const result = await invoke<{ kind: "paths"; paths: string[] } | { kind: "image"; data: string; name?: string; type?: string } | null>("take_pending_clipboard");
      return result?.kind === "image" ? { ...result, kind: "image" as const, data: decodeBase64(result.data) } : result;
    },
    copyImageData: (data) => invoke("copy_image_data", { data: Array.from(data) }),
    copyCompressedData: (data, fileName) => invoke("copy_compressed_data", { data: Array.from(data), fileName }),
    cacheImageData: (data, fileName) => invoke("cache_image_data", { data: Array.from(data), fileName }),
    ...({
      editFloatingImage: (path, edit) => invoke("edit_floating_image", { path, edit }),
      saveFloatingResult: (path, folder) => invoke("save_floating_result", { path, folder }),
      openCropEditor: (path) => invoke("open_crop_editor", { path }),
      getCropEditorSource: (request) => invoke("get_crop_editor_source", { request }),
      finishCropEditor: (request, edit) => invoke("finish_crop_editor", { request, edit }),
    } satisfies Pick<import("./clop-types").PicLiteBridge, "editFloatingImage" | "saveFloatingResult" | "openCropEditor" | "getCropEditorSource" | "finishCropEditor">),
    copyImagePath: (path, asFile = false) => invoke("copy_image_path", { path, asFile }),
    copyText: (text) => invoke("copy_text", { text }),
    selectImages: async () => {
      const images = await invoke<EncodedImage[]>("select_images");
      return images.map((image) => ({ ...image, data: decodeBase64(image.data), previewData: image.previewData ? decodeBase64(image.previewData) : undefined }));
    },
    selectMediaPaths: () => invoke<string[]>("select_media_paths"),
    selectImageEntries: async () => {
      const images = await invoke<EncodedImageEntry[]>("select_image_entries");
      return images.map((image) => ({
        ...image,
        thumbnailData: image.thumbnailData ? decodeBase64(image.thumbnailData) : new Uint8Array(),
      }));
    },
    selectImageFolderEntries: async () => {
      const images = await invoke<EncodedImageEntry[]>("select_image_folder_entries");
      return images.map((image) => ({
        ...image,
        thumbnailData: image.thumbnailData ? decodeBase64(image.thumbnailData) : new Uint8Array(),
      }));
    },
    selectMediaFolder: async () => {
      const result = await invoke<{ images: EncodedImageEntry[]; videoPaths: string[] }>("select_media_folder");
      return {
        images: (result.images || []).map((image) => ({
          ...image,
          thumbnailData: image.thumbnailData ? decodeBase64(image.thumbnailData) : new Uint8Array(),
        })),
        videoPaths: Array.isArray(result.videoPaths) ? result.videoPaths : [],
      };
    },
    readImagesFromPaths: async (paths) => {
      const images = await invoke<EncodedImage[]>("read_images_from_paths", { paths });
      return images.map((image) => ({ ...image, data: decodeBase64(image.data), previewData: image.previewData ? decodeBase64(image.previewData) : undefined }));
    },
    readImageEntriesFromPaths: async (paths) => {
      const images = await invoke<EncodedImageEntry[]>("read_image_entries_from_paths", { paths });
      return images.map((image) => ({
        ...image,
        thumbnailData: image.thumbnailData ? decodeBase64(image.thumbnailData) : new Uint8Array(),
      }));
    },
    selectFolder: (kind) => invoke<string | null>("select_folder", { kind }),
    suggestScreenshotFolder: () => invoke<string | null>("suggest_screenshot_folder"),
    getSystemMemory: () => invoke<SystemMemory | null>("get_system_memory"),
    exportImages: async (payload) => invoke("export_images", {
      payload: {
        ...payload,
        items: payload.items.map((item) => ({ ...item, data: Array.from(item.data) })),
      },
    }),
    validateWatcher: (settings) => invoke("validate_watcher", { settings }),
    startWatcher: (settings, scanExisting = false) => invoke("start_watcher", { settings, scanExisting }),
    stopWatcher: () => invoke("stop_watcher"),
    getWatcherState: () => invoke("get_watcher_state"),
    quickCompressPaths: (paths, settings) => invoke("quick_compress_paths", { paths, settings }),
    compressImageData: async (data, fileName, settings) => {
      const result = await invoke<Omit<import("./clop-types").CompressedAnimationData, "data"> & { data: string }>("compress_image_base64", { data: encodeBase64(data), fileName, settings });
      return { ...result, data: decodeBase64(result.data) };
    },
    compressImageWithWatermarkData: async (data, fileName, settings, watermark) => {
      const result = await invoke<Omit<import("./clop-types").CompressedAnimationData, "data"> & { data: string }>("compress_image_with_watermark_base64", { data: encodeBase64(data), fileName, settings, watermark });
      return { ...result, data: decodeBase64(result.data) };
    },
    compressAnimationData: async (data, fileName, settings) => {
      const result = await invoke<Omit<import("./clop-types").CompressedAnimationData, "data"> & { data: string }>("compress_animation_base64", { data: encodeBase64(data), fileName, settings });
      return { ...result, data: decodeBase64(result.data) };
    },
    compressAnimationWithWatermarkData: async (data, fileName, settings, watermark) => {
      const result = await invoke<Omit<import("./clop-types").CompressedAnimationData, "data"> & { data: string }>("compress_animation_with_watermark_base64", {
        data: encodeBase64(data),
        fileName,
        settings,
        watermark: { ...watermark, data: encodeBase64(watermark.data) },
      });
      return { ...result, data: decodeBase64(result.data) };
    },
    getFfmpegStatus: (customPath, forceRefresh = false) =>
      invoke("get_ffmpeg_status", {
        customPath: customPath === undefined ? undefined : customPath.trim(),
        forceRefresh,
      }),
    probeVideo: (path, customFfmpegPath) =>
      invoke("probe_video", {
        path,
        customFfmpegPath: customFfmpegPath === undefined ? undefined : customFfmpegPath.trim(),
      }),
    compressVideo: (request) => invoke("compress_video", { request }),
    cancelVideoJob: (jobId) => invoke("cancel_video_job", { jobId }),
    exportCachedVideo: (request) => invoke("export_cached_video", { request }),
    deleteCachedVideo: (path) => invoke("delete_cached_video", { path }),
    selectVideos: (customFfmpegPath) =>
      invoke("select_videos", {
        customFfmpegPath: customFfmpegPath === undefined ? undefined : customFfmpegPath.trim(),
      }),
    // assetProtocol is intentionally disabled in tauri.conf.json; return "" so
    // WebView2 uses the FFmpeg thumbnail + system-player preview without 404s.
    toAssetUrl: () => "",
    configureGlobalShortcuts: (bindings) => invoke("configure_global_shortcuts", { bindings }),
    cleanupOptimisedFiles: (payload) => invoke("cleanup_optimised_files", { request: payload }),
    previewBatchRename: (request) => invoke("preview_batch_rename", { request }),
    applyBatchRename: (request) => invoke("apply_batch_rename", { request }),
    revealPath: (path) => invoke("reveal_path", { path }),
    openImage: (path) => invoke("open_image", { path }),
    uploadImage: (payload) => invoke("upload_image", { payload: { ...payload, data: Array.from(payload.data) } }),
    loadUploadProfile: () => invoke("load_upload_profile"),
    saveUploadProfile: (profile) => invoke("save_upload_profile", { profile }),
    loadAppProfile: () => invoke("load_app_profile"),
    saveAppProfile: (profile) => invoke("save_app_profile", { profile }),
    loadImportedFonts: async () => {
      const fonts = await invoke<Array<{ family: string; data: string }>>("load_imported_fonts");
      return fonts.map((font) => ({ family: font.family, data: decodeBase64(font.data) }));
    },
    saveImportedFont: (family, data) => invoke("save_imported_font", { payload: { family, data: Array.from(data) } }),
    listSystemFonts: () => invoke("list_system_fonts"),
    readSystemFont: async (path, faceIndex) => {
      const result = await invoke<{ data: string }>("read_system_font", { path, faceIndex });
      return { data: decodeBase64(result.data) };
    },
    updateDesktopPreferences: (preferences) => invoke("update_desktop_preferences", { preferences }),
    setWindowMaterial: (options) => invoke("set_window_material", options),
    setWindowTheme: async (theme) => {
      await currentWindow.setTheme(theme === "system" ? null : theme);
      const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      await invoke("set_tray_theme", { theme: systemTheme });
    },
    startDragging: () => currentWindow.startDragging(),
    startResizeDragging: (direction) => currentWindow.startResizeDragging(direction),
    showMainWindow: () => invoke("show_main_window"),
    showGalleryWindow: () => invoke("show_gallery_window"),
    showPreferencesWindow: (section) => {
      if (section) localStorage.setItem("piclite.preferences.requested-section", section);
      return invoke("show_preferences_window", { section });
    },
    showDropzoneWindow: () => invoke("show_dropzone_window"),
    submitCornerDrop: (paths) => invoke("submit_corner_drop", { paths }),
    takePendingCornerDrop: () => invoke<string[]>("take_pending_corner_drop"),
    setFloatingToggleRegion: (region, control) => invoke("set_floating_toggle_region", { region, control }),
    setFloatingCollapsed: (collapsed) => invoke("set_floating_collapsed", { collapsed }),
    getFloatingCollapsed: () => invoke("get_floating_collapsed"),
    getFloatingPointerPosition: () => invoke("get_floating_pointer_position"),
    moveFloatingIcon: (deltaX, deltaY) => invoke("move_floating_icon", { deltaX, deltaY }),
    configureFloatingBehavior: (corner, clickThrough) => invoke("configure_floating_behavior", { corner, clickThrough }),
    configureDropzoneWindow: (width, height) => invoke("configure_dropzone_window", { width, height }),
    resizeDropzoneWindow: (width, height) => invoke("resize_dropzone_window", { width, height }),
    setAlwaysOnTop: (enabled) => currentWindow.setAlwaysOnTop(enabled),
    setContentProtected: (protected_) => currentWindow.setContentProtected(protected_),
    hideCurrentWindow: () => invoke("hide_current_window"),
    quitApplication: () => invoke("quit_application"),
    checkForUpdates: () => invoke("check_for_updates"),
    installUpdate: (onProgress) => {
      const progress = new Channel<UpdateProgress>();
      progress.onmessage = onProgress;
      return invoke("install_update", { progress });
    },
    fetchPluginSource: (url) => invoke("fetch_plugin_source", { url }),
    openExternal: (url) => invoke("open_external_url", { url }),
    onFileDrop: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void currentWebview.onDragDropEvent((event) => {
        if (event.payload.type === "drop") {
          const paths = mediaPathsOnly(event.payload.paths);
          callback(paths.length ? { type: "drop", paths } : { type: "leave" });
        }
        else if (event.payload.type === "over") callback({ type: "over" });
        else callback({ type: "leave" });
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      }).catch((error) => {
        if (!disposed) callback({ type: "error", error: error instanceof Error ? error.message : String(error) });
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onTrayAction: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen<string>("tray:action", (event) => callback(event.payload)).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onImageImportProgress: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen<{ current: number; total: number }>("image-import:progress", (event) => {
        const progress = event.payload;
        callback(progress.total > 0 && progress.current >= progress.total ? null : progress);
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onClipboardImage: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen<{ data: string; name?: string; type?: string }>("clipboard:image", (event) => callback(decodeBase64(event.payload.data), event.payload)).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onClipboardPaths: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen<string[]>("clipboard:paths", (event) => callback(event.payload)).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onCornerDrop: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen("corner:drop", callback).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onWatcherEvent: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen("watcher:event", (event) => callback(event.payload as Parameters<typeof callback>[0])).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onVideoProgress: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void listen<VideoProgressEvent>("video:progress", (event) => callback(event.payload)).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
    onWindowResized: (callback) => {
      let unlisten: (() => void) | undefined;
      let disposed = false;
      void currentWindow.onResized(async (event) => {
        const size = event.payload;
        const factor = await currentWindow.scaleFactor().catch(() => 1);
        callback({ width: Math.round(size.width / factor), height: Math.round(size.height / factor) });
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
      return () => { disposed = true; unlisten?.(); };
    },
  };
} else if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
  const label = new URLSearchParams(location.search).get("window") || "main";
  const noop = async () => undefined;
  let clipboardMonitorPaused = false;
  window.picLite = {
    platform: platformName(),
    windowLabel: label,
    readClipboardImage: async () => null,
    readClipboardPaths: async () => [],
    getClipboardMonitorPaused: async () => clipboardMonitorPaused,
    setClipboardMonitorPaused: async (paused) => {
      clipboardMonitorPaused = paused;
      window.dispatchEvent(new CustomEvent("piclite:clipboard-monitor-paused", { detail: paused }));
      return paused;
    },
    onClipboardMonitorPaused: (callback) => {
      const handler = (event: Event) => callback((event as CustomEvent<boolean>).detail);
      window.addEventListener("piclite:clipboard-monitor-paused", handler);
      return () => window.removeEventListener("piclite:clipboard-monitor-paused", handler);
    },
    takePendingClipboard: async () => null,
    copyImageData: noop,
    copyCompressedData: async (_data, fileName) => `/preview/${fileName}`,
    cacheImageData: async (_data, fileName) => `/preview/${fileName}`,
    ...({
      openCropEditor: async () => { throw new Error("Cropping requires the desktop app"); },
      getCropEditorSource: async () => { throw new Error("Cropping requires the desktop app"); },
      finishCropEditor: async () => { throw new Error("Cropping requires the desktop app"); },
    } satisfies Pick<import("./clop-types").PicLiteBridge, "openCropEditor" | "getCropEditorSource" | "finishCropEditor">),
    copyImagePath: noop,
    copyText: noop,
    selectImages: async () => [],
    selectMediaPaths: async () => [],
    selectImageEntries: async () => [],
    selectImageFolderEntries: async () => [],
    selectMediaFolder: async () => ({ images: [], videoPaths: [] }),
    readImageEntriesFromPaths: async () => [],
    previewBatchRename: async () => { throw new Error("Desktop app required"); },
    applyBatchRename: async () => { throw new Error("Desktop app required"); },
    readImagesFromPaths: async () => [],
    selectFolder: async () => null,
    suggestScreenshotFolder: async () => null,
    getSystemMemory: async () => null,
    exportImages: async () => ({ ok: true, paths: [] }),
    validateWatcher: async () => ({ ok: true }),
    startWatcher: async () => ({ ok: true }),
    stopWatcher: async () => ({ ok: true }),
    getWatcherState: async () => ({ active: false }),
    quickCompressPaths: async () => [],
    compressImageData: async () => { throw new Error("Native image encoding requires the desktop app"); },
    compressImageWithWatermarkData: async () => { throw new Error("Native image watermarking requires the desktop app"); },
    compressAnimationData: async () => { throw new Error("Animated WebP encoding requires the desktop app"); },
    compressAnimationWithWatermarkData: async () => { throw new Error("Animated watermarking requires the desktop app"); },
    getFfmpegStatus: async () => ({ available: false, hwEncoders: [], error: "FFmpeg video compression requires the desktop app" }),
    probeVideo: async () => { throw new Error("Video compression requires the desktop app"); },
    compressVideo: async () => { throw new Error("Video compression requires the desktop app"); },
    cancelVideoJob: async () => false,
    exportCachedVideo: async () => { throw new Error("Video compression requires the desktop app"); },
    deleteCachedVideo: async () => false,
    selectVideos: async () => [],
    toAssetUrl: () => "",
    configureGlobalShortcuts: noop,
    cleanupOptimisedFiles: async () => ({ deleted: 0 }),
    revealPath: noop,
    openImage: noop,
    uploadImage: async () => ({ url: "", remotePath: "" }),
    loadUploadProfile: async () => null,
    saveUploadProfile: noop,
    loadAppProfile: async () => null,
    saveAppProfile: noop,
    loadImportedFonts: async () => [],
    saveImportedFont: noop,
    listSystemFonts: async () => [],
    readSystemFont: async () => ({ data: new Uint8Array() }),
    updateDesktopPreferences: noop,
    setWindowTheme: noop,
    startDragging: noop,
    startResizeDragging: noop,
    showMainWindow: noop,
    showGalleryWindow: noop,
    showPreferencesWindow: noop,
    showDropzoneWindow: noop,
    submitCornerDrop: noop,
    takePendingCornerDrop: async () => [],
    setFloatingToggleRegion: noop,
    setFloatingCollapsed: noop,
    getFloatingCollapsed: async () => false,
    moveFloatingIcon: noop,
    configureFloatingBehavior: noop,
    configureDropzoneWindow: noop,
    resizeDropzoneWindow: noop,
    setAlwaysOnTop: noop,
    setContentProtected: noop,
    hideCurrentWindow: noop,
    quitApplication: noop,
    checkForUpdates: async () => ({ currentVersion: packageManifest.version, latestVersion: packageManifest.version, available: false, releaseUrl: "", inApp: false }),
    installUpdate: noop,
    fetchPluginSource: async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
    openExternal: noop,
    onFileDrop: () => () => undefined,
    onTrayAction: () => () => undefined,
    onImageImportProgress: () => () => undefined,
    onClipboardImage: () => () => undefined,
    onClipboardPaths: () => () => undefined,
    onCornerDrop: () => () => undefined,
    onWatcherEvent: () => () => undefined,
    onVideoProgress: () => () => undefined,
    onWindowResized: () => () => undefined,
  };
}
