import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VIDEO_PRESET,
  SUPPORTED_VIDEO_PATH,
  formatDuration,
  isVideoPath,
  normalizeVideoPreset,
  videoModeQuality,
} from "../app/video-formats.ts";
import { loadSettings, saveSettings } from "../desktop/clop-store.ts";

const values = new Map();
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
};
globalThis.window = { dispatchEvent() {} };
globalThis.CustomEvent = class {
  constructor(type) {
    this.type = type;
  }
};

test("video path matching and duration formatting handle standard and edge inputs", () => {
  assert.equal(isVideoPath("C:\\Videos\\clip.MP4"), true);
  assert.equal(isVideoPath("/Users/test/demo.mov"), true);
  assert.equal(isVideoPath("movie.mkv"), true);
  assert.equal(isVideoPath("capture.webm"), true);
  assert.equal(isVideoPath("reel.m4v"), true);
  assert.equal(isVideoPath("legacy.avi"), true);
  assert.equal(isVideoPath("photo.webp"), false);
  assert.equal(isVideoPath("anim.gif"), false);
  assert.equal(SUPPORTED_VIDEO_PATH.test("sample.mp4"), true);

  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(-5), "0:00");
  assert.equal(formatDuration(NaN), "0:00");
  assert.equal(formatDuration(18), "0:18");
  assert.equal(formatDuration(125.4), "2:05");
  assert.equal(formatDuration(3661), "1:01:01");
  assert.equal(videoModeQuality("lossless"), 90);
  assert.equal(videoModeQuality("balanced"), 75);
  assert.equal(videoModeQuality("smaller"), 55);
});

test("video preset normalization clamps bounds and falls back cleanly", () => {
  assert.deepEqual(normalizeVideoPreset(null), DEFAULT_VIDEO_PRESET);
  assert.deepEqual(
    normalizeVideoPreset({
      mode: "invalid",
      format: "avi",
      quality: 999,
      targetSizeMb: -10,
      scale: 2,
      maxFps: 500,
      audioMode: "unknown",
    }),
    {
      ...DEFAULT_VIDEO_PRESET,
      quality: 100,
      targetSizeMb: 0,
      scale: 10,
      maxFps: 120,
    },
  );
});

test("video desktop preferences persist and synchronize across both settings keys", () => {
  values.clear();
  const initial = loadSettings();
  assert.equal(initial.clipboardVideoEnabled, false);
  assert.equal(initial.clipboardVideoMaxMb, 200);
  assert.equal(initial.customFfmpegPath, "");
  assert.deepEqual(initial.videoPreset, DEFAULT_VIDEO_PRESET);

  saveSettings({
    ...initial,
    clipboardVideoEnabled: true,
    clipboardVideoMaxMb: 350,
    customFfmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
    videoPreset: {
      ...DEFAULT_VIDEO_PRESET,
      mode: "smaller",
      format: "mp4",
      quality: 60,
      targetSizeMb: 25,
      maxWidth: 1280,
      maxHeight: 720,
      maxFps: 30,
      audioMode: "mute",
      hardwareAccel: false,
    },
  });

  const mainPrefs = JSON.parse(values.get("piclite.desktopPreferences.v1"));
  assert.equal(mainPrefs.clipboardVideoEnabled, true);
  assert.equal(mainPrefs.clipboardVideoMaxMb, 350);
  assert.equal(mainPrefs.customFfmpegPath, "C:\\ffmpeg\\bin\\ffmpeg.exe");
  assert.equal(mainPrefs.videoPreset.targetSizeMb, 25);

  const reloaded = loadSettings();
  assert.equal(reloaded.clipboardVideoEnabled, true);
  assert.equal(reloaded.clipboardVideoMaxMb, 350);
  assert.equal(reloaded.customFfmpegPath, "C:\\ffmpeg\\bin\\ffmpeg.exe");
  assert.equal(reloaded.videoPreset.mode, "smaller");
  assert.equal(reloaded.videoPreset.format, "mp4");
  assert.equal(reloaded.videoPreset.audioMode, "mute");
  assert.equal(reloaded.videoPreset.hardwareAccel, false);
});
