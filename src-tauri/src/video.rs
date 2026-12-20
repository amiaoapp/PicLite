//! Local FFmpeg-backed video probing, compression, progress reporting, and cancellation.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "mkv", "webm", "m4v", "avi"];

static NEXT_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn is_video_path(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|ext| VIDEO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn is_internal_temp_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|name| {
            name.starts_with(".piclite-tmp-") || name.starts_with(".piclite-bak-")
        })
}

fn user_facing_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
}

fn safe_file_name(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if "<>:\"/\\|?*\0".contains(character) || character.is_control() {
                '-'
            } else {
                character
            }
        })
        .collect::<String>()
}

fn available_path(directory: &Path, requested_name: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let safe = safe_file_name(requested_name);
    let requested = Path::new(&safe);
    let extension = requested
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let base = requested
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("piclite");
    for index in 1..10_000 {
        let name = if index == 1 {
            safe.clone()
        } else if extension.is_empty() {
            format!("{base}-{index}")
        } else {
            format!("{base}-{index}.{extension}")
        };
        let candidate = directory.join(name);
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("Could not find an available output filename".to_string())
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn command_no_window(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffprobe_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub hw_encoders: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoProbeResult {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub duration_secs: f64,
    pub fps: f64,
    pub bitrate_bps: u64,
    pub video_codec: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_codec: Option<String>,
    pub has_audio: bool,
    pub format_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_data_url: Option<String>,
}

fn default_video_mode() -> String {
    "balanced".to_string()
}

fn default_video_format() -> String {
    "keep".to_string()
}

fn default_video_quality() -> u8 {
    75
}

fn default_video_scale() -> f64 {
    100.0
}

fn default_audio_mode() -> String {
    "compress".to_string()
}

fn default_true() -> bool {
    true
}

fn default_export_mode() -> String {
    "same-folder".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPresetConfig {
    #[serde(default = "default_video_mode")]
    pub mode: String,
    #[serde(default = "default_video_format")]
    pub format: String,
    #[serde(default = "default_video_quality")]
    pub quality: u8,
    #[serde(default)]
    pub target_size_mb: f64,
    #[serde(default)]
    pub max_width: u32,
    #[serde(default)]
    pub max_height: u32,
    #[serde(default = "default_video_scale")]
    pub scale: f64,
    #[serde(default)]
    pub max_fps: f64,
    #[serde(default = "default_audio_mode")]
    pub audio_mode: String,
    #[serde(default = "default_true")]
    pub strip_metadata: bool,
    #[serde(default = "default_true")]
    pub hardware_accel: bool,
    #[serde(default = "default_true")]
    pub prevent_larger: bool,
}

impl Default for VideoPresetConfig {
    fn default() -> Self {
        Self {
            mode: default_video_mode(),
            format: default_video_format(),
            quality: default_video_quality(),
            target_size_mb: 0.0,
            max_width: 0,
            max_height: 0,
            scale: default_video_scale(),
            max_fps: 0.0,
            audio_mode: default_audio_mode(),
            strip_metadata: true,
            hardware_accel: true,
            prevent_larger: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCompressRequest {
    pub job_id: String,
    pub source_path: String,
    #[serde(default = "default_video_mode")]
    pub mode: String,
    #[serde(default = "default_video_format")]
    pub format: String,
    #[serde(default = "default_video_quality")]
    pub quality: u8,
    #[serde(default)]
    pub target_size_mb: f64,
    #[serde(default)]
    pub max_width: u32,
    #[serde(default)]
    pub max_height: u32,
    #[serde(default = "default_video_scale")]
    pub scale: f64,
    #[serde(default)]
    pub max_fps: f64,
    #[serde(default = "default_audio_mode")]
    pub audio_mode: String,
    #[serde(default = "default_true")]
    pub strip_metadata: bool,
    #[serde(default = "default_true")]
    pub hardware_accel: bool,
    #[serde(default = "default_true")]
    pub prevent_larger: bool,
    #[serde(default = "default_export_mode")]
    pub export_mode: String,
    #[serde(default)]
    pub export_suffix: Option<String>,
    #[serde(default)]
    pub fixed_folder: Option<String>,
    #[serde(default)]
    pub custom_ffmpeg_path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCompressResult {
    pub job_id: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    pub original_bytes: u64,
    pub output_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub duration_secs: f64,
    pub format: String,
    pub encoder_used: String,
    pub kept_original: bool,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoProgressEvent {
    pub job_id: String,
    pub source_path: String,
    pub percent: f64,
    pub out_time_secs: f64,
    pub duration_secs: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pass: Option<u8>,
    pub stage: String,
}

struct ActiveVideoJob {
    cancelled: AtomicBool,
    child_pid: Mutex<Option<u32>>,
}

impl ActiveVideoJob {
    fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            child_pid: Mutex::new(None),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn set_pid(&self, pid: Option<u32>) {
        if let Ok(mut guard) = self.child_pid.lock() {
            *guard = pid;
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pid = self.child_pid.lock().ok().and_then(|guard| *guard);
        if let Some(pid) = pid {
            terminate_process(pid);
        }
    }
}

#[derive(Default)]
pub struct VideoJobRegistry {
    jobs: Mutex<HashMap<String, Arc<ActiveVideoJob>>>,
}

impl VideoJobRegistry {
    fn register(&self, job_id: &str) -> Arc<ActiveVideoJob> {
        let job = Arc::new(ActiveVideoJob::new());
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.insert(job_id.to_string(), job.clone());
        }
        job
    }

    fn unregister(&self, job_id: &str, job: &Arc<ActiveVideoJob>) {
        if let Ok(mut jobs) = self.jobs.lock() {
            let remove = jobs
                .get(job_id)
                .is_some_and(|existing| Arc::ptr_eq(existing, job));
            if remove {
                jobs.remove(job_id);
            }
        }
    }

    pub fn cancel(&self, job_id: &str) -> bool {
        let job = self
            .jobs
            .lock()
            .ok()
            .and_then(|jobs| jobs.get(job_id).cloned());
        if let Some(job) = job {
            job.cancel();
            true
        } else {
            false
        }
    }

    pub fn cancel_prefix(&self, prefix: &str) -> usize {
        let targets: Vec<Arc<ActiveVideoJob>> = self
            .jobs
            .lock()
            .ok()
            .map(|jobs| {
                jobs.iter()
                    .filter(|(id, _)| id.starts_with(prefix))
                    .map(|(_, job)| job.clone())
                    .collect()
            })
            .unwrap_or_default();
        let count = targets.len();
        for job in targets {
            job.cancel();
        }
        count
    }
}

struct JobGuard {
    registry: Arc<VideoJobRegistry>,
    job_id: String,
    job: Arc<ActiveVideoJob>,
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        self.job.set_pid(None);
        self.registry.unregister(&self.job_id, &self.job);
    }
}

struct TempPathGuard {
    path: Option<PathBuf>,
    is_dir: bool,
}

impl TempPathGuard {
    fn file(path: PathBuf) -> Self {
        Self {
            path: Some(path),
            is_dir: false,
        }
    }

    fn dir(path: PathBuf) -> Self {
        Self {
            path: Some(path),
            is_dir: true,
        }
    }

    fn disarm(&mut self) -> Option<PathBuf> {
        self.path.take()
    }
}

impl Drop for TempPathGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            if self.is_dir {
                let _ = fs::remove_dir_all(path);
            } else {
                let _ = fs::remove_file(path);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn terminate_process(pid: u32) {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE},
    };
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            let _ = TerminateProcess(handle, 1);
            let _ = CloseHandle(handle);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn terminate_process(pid: u32) {
    let _ = Command::new("kill")
        .args(["-9", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn exe_name(base: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

fn clean_custom_path(value: Option<&str>) -> Option<String> {
    value
        .map(|raw| raw.trim().trim_matches('"').trim_matches('\'').trim())
        .filter(|trimmed| !trimmed.is_empty())
        .map(str::to_string)
}

fn resolve_binary_hint(hint: &Path, binary_name: &str) -> Option<PathBuf> {
    if hint.is_file() {
        return Some(hint.to_path_buf());
    }
    if hint.is_dir() {
        let direct = hint.join(exe_name(binary_name));
        if direct.is_file() {
            return Some(direct);
        }
        let nested = hint.join("bin").join(exe_name(binary_name));
        if nested.is_file() {
            return Some(nested);
        }
    }
    None
}

fn search_common_binary_paths(binary_name: &str, app_data_dir: Option<&Path>) -> Option<PathBuf> {
    let file_name = exe_name(binary_name);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(dir) = app_data_dir {
        candidates.push(dir.join("bin").join(&file_name));
    }

    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            if !dir.as_os_str().is_empty() {
                candidates.push(dir.join(&file_name));
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(local_app_data);
            candidates.push(
                local
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join(&file_name),
            );
            // Fallback for WinGet packages without a link shim.
            let winget_pkgs = local.join("Microsoft").join("WinGet").join("Packages");
            if let Ok(entries) = fs::read_dir(&winget_pkgs) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if name.contains("ffmpeg") {
                        let pkg_dir = entry.path();
                        candidates.push(pkg_dir.join("bin").join(&file_name));
                        if let Ok(sub_entries) = fs::read_dir(&pkg_dir) {
                            for sub in sub_entries.flatten() {
                                if sub.path().is_dir() {
                                    candidates.push(sub.path().join("bin").join(&file_name));
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(choco) = env::var_os("ChocolateyInstall") {
            candidates.push(PathBuf::from(choco).join("bin").join(&file_name));
        }
        candidates.push(
            PathBuf::from(r"C:\ProgramData\chocolatey\bin").join(&file_name),
        );
        if let Some(scoop) = env::var_os("SCOOP") {
            candidates.push(PathBuf::from(scoop).join("shims").join(&file_name));
        }
        if let Some(profile) = env::var_os("USERPROFILE") {
            candidates.push(
                PathBuf::from(profile)
                    .join("scoop")
                    .join("shims")
                    .join(&file_name),
            );
        }
        candidates.push(PathBuf::from(r"C:\ffmpeg\bin").join(&file_name));
        candidates.push(PathBuf::from(r"C:\Program Files\ffmpeg\bin").join(&file_name));
    }

    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(&file_name));
        candidates.push(PathBuf::from("/usr/local/bin").join(&file_name));
        candidates.push(PathBuf::from("/usr/bin").join(&file_name));
        candidates.push(PathBuf::from("/opt/local/bin").join(&file_name));
    }

    candidates.into_iter().find(|path| path.is_file())
}

#[allow(dead_code)]
pub fn find_ffmpeg(custom_path: Option<&str>) -> Option<PathBuf> {
    find_ffmpeg_with_app_data(custom_path, None)
}

pub fn find_ffmpeg_with_app_data(
    custom_path: Option<&str>,
    app_data_dir: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(custom) = clean_custom_path(custom_path) {
        return resolve_binary_hint(Path::new(&custom), "ffmpeg");
    }
    if let Some(env_path) = env::var("PICLITE_FFMPEG_PATH")
        .ok()
        .and_then(|v| clean_custom_path(Some(&v)))
    {
        if let Some(resolved) = resolve_binary_hint(Path::new(&env_path), "ffmpeg") {
            return Some(resolved);
        }
    }
    search_common_binary_paths("ffmpeg", app_data_dir)
}

#[allow(dead_code)]
pub fn find_ffprobe(custom_ffmpeg_path: Option<&str>) -> Option<PathBuf> {
    find_ffprobe_with_app_data(custom_ffmpeg_path, None)
}

pub fn find_ffprobe_with_app_data(
    custom_ffmpeg_path: Option<&str>,
    app_data_dir: Option<&Path>,
) -> Option<PathBuf> {
    // Prefer the sibling ffprobe next to the chosen ffmpeg binary.
    if let Some(ffmpeg) = find_ffmpeg_with_app_data(custom_ffmpeg_path, app_data_dir) {
        if let Some(parent) = ffmpeg.parent() {
            let sibling = parent.join(exe_name("ffprobe"));
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    } else if let Some(custom) = clean_custom_path(custom_ffmpeg_path) {
        // If custom path was a directory that only had ffprobe, check it.
        if let Some(resolved) = resolve_binary_hint(Path::new(&custom), "ffprobe") {
            return Some(resolved);
        }
    }

    if let Some(env_path) = env::var("PICLITE_FFPROBE_PATH")
        .ok()
        .and_then(|v| clean_custom_path(Some(&v)))
    {
        if let Some(resolved) = resolve_binary_hint(Path::new(&env_path), "ffprobe") {
            return Some(resolved);
        }
    }

    search_common_binary_paths("ffprobe", app_data_dir)
}

fn read_ffmpeg_version(ffmpeg: &Path) -> Option<String> {
    let output = command_no_window(ffmpeg)
        .arg("-version")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let first_line = stdout.lines().next()?.trim();
    if let Some(rest) = first_line.strip_prefix("ffmpeg version ") {
        rest.split_whitespace().next().map(str::to_string)
    } else if !first_line.is_empty() {
        Some(first_line.to_string())
    } else {
        None
    }
}

fn list_compiled_encoders(ffmpeg: &Path) -> HashSet<String> {
    let mut set = HashSet::new();
    let Ok(output) = command_no_window(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    else {
        return set;
    };
    if !output.status.success() {
        return set;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        let trimmed = line.trim();
        let mut parts = trimmed.split_whitespace();
        let Some(flags) = parts.next() else {
            continue;
        };
        if flags.len() == 6 && (flags.starts_with('V') || flags.starts_with('A')) {
            if let Some(name) = parts.next() {
                set.insert(name.to_string());
            }
        }
    }
    set
}

fn hw_encoder_candidates() -> &'static [&'static str] {
    #[cfg(target_os = "windows")]
    {
        &[
            "h264_nvenc",
            "hevc_nvenc",
            "h264_qsv",
            "hevc_qsv",
            "h264_amf",
            "hevc_amf",
        ]
    }
    #[cfg(target_os = "macos")]
    {
        &["h264_videotoolbox", "hevc_videotoolbox"]
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        &["h264_vaapi", "hevc_vaapi", "h264_nvenc", "hevc_nvenc"]
    }
}

fn test_hw_encoder(ffmpeg: &Path, encoder: &str) -> bool {
    let mut cmd = command_no_window(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error"]);

    if encoder.ends_with("_vaapi") {
        let device = Path::new("/dev/dri/renderD128");
        if !device.exists() {
            return false;
        }
        cmd.args([
            "-vaapi_device",
            "/dev/dri/renderD128",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.05:r=25",
            "-vframes",
            "1",
            "-vf",
            "format=nv12,hwupload",
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
        ]);
    } else {
        let pix_fmt = if encoder.ends_with("_qsv") {
            "nv12"
        } else {
            "yuv420p"
        };
        cmd.args([
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.05:r=25",
            "-vframes",
            "1",
            "-pix_fmt",
            pix_fmt,
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
        ]);
    }

    let Ok(mut child) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn ffmpeg_supports_fps_mode(version_line: Option<&str>) -> bool {
    let Some(line) = version_line else {
        return true;
    };
    // Match `ffmpeg version X.Y...`, `ffmpeg version nX.Y...`, or nightly `ffmpeg version N-...`.
    let token = line
        .split_whitespace()
        .skip_while(|word| !word.eq_ignore_ascii_case("version"))
        .nth(1)
        .unwrap_or(line.trim());
    if token.starts_with("N-") {
        return true;
    }
    let cleaned = token.trim_start_matches(['n', 'N', 'v', 'V']);
    let mut parts = cleaned.split('.');
    let major = parts
        .next()
        .and_then(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse::<u32>().ok());
    let minor = parts
        .next()
        .and_then(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse::<u32>().ok())
        .unwrap_or(0);
    match major {
        Some(maj) => maj > 5 || (maj == 5 && minor >= 1),
        None => true,
    }
}

#[derive(Clone)]
struct CachedEncoderProbe {
    hw_encoders: Vec<String>,
    compiled_encoders: HashSet<String>,
    supports_fps_mode: bool,
}

static ENCODER_PROBE_CACHE: OnceLock<Mutex<HashMap<String, CachedEncoderProbe>>> = OnceLock::new();

pub fn clear_encoder_probe_cache() {
    if let Some(cache) = ENCODER_PROBE_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

fn encoder_cache_key(ffmpeg: &Path) -> String {
    let canonical = fs::canonicalize(ffmpeg).unwrap_or_else(|_| ffmpeg.to_path_buf());
    let modified = fs::metadata(&canonical)
        .and_then(|meta| meta.modified())
        .and_then(|time| time.duration_since(UNIX_EPOCH).map_err(std::io::Error::other))
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}@{modified}", canonical.to_string_lossy())
}

fn probe_encoders_cached(ffmpeg: &Path) -> CachedEncoderProbe {
    let cache = ENCODER_PROBE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = encoder_cache_key(ffmpeg);
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.get(&key) {
            return entry.clone();
        }
    }

    let compiled_encoders = list_compiled_encoders(ffmpeg);
    let present_candidates: Vec<&str> = hw_encoder_candidates()
        .iter()
        .copied()
        .filter(|name| compiled_encoders.contains(*name))
        .collect();

    let hw_encoders: Vec<String> = thread::scope(|scope| {
        let handles: Vec<_> = present_candidates
            .iter()
            .map(|&enc| scope.spawn(move || (enc, test_hw_encoder(ffmpeg, enc))))
            .collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok())
            .filter(|(_, ok)| *ok)
            .map(|(enc, _)| enc.to_string())
            .collect()
    });

    let supports_fps_mode = ffmpeg_supports_fps_mode(read_ffmpeg_version(ffmpeg).as_deref());
    let entry = CachedEncoderProbe {
        hw_encoders,
        compiled_encoders,
        supports_fps_mode,
    };
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, entry.clone());
    }
    entry
}

pub fn get_ffmpeg_status(
    custom_path: Option<&str>,
    app_data_dir: Option<&Path>,
) -> FfmpegStatus {
    let cleaned_custom = clean_custom_path(custom_path);
    let ffmpeg = find_ffmpeg_with_app_data(cleaned_custom.as_deref(), app_data_dir);
    let Some(ffmpeg_path) = ffmpeg else {
        let error = if let Some(custom) = cleaned_custom {
            format!("Custom FFmpeg executable not found: {custom}")
        } else {
            "FFmpeg not found. Install FFmpeg (e.g. winget install Gyan.FFmpeg / brew install ffmpeg) or choose a custom binary in Settings.".to_string()
        };
        return FfmpegStatus {
            available: false,
            ffmpeg_path: None,
            ffprobe_path: None,
            version: None,
            hw_encoders: Vec::new(),
            error: Some(error),
        };
    };

    let version = read_ffmpeg_version(&ffmpeg_path);
    if version.is_none() {
        return FfmpegStatus {
            available: false,
            ffmpeg_path: Some(user_facing_path(&ffmpeg_path)),
            ffprobe_path: None,
            version: None,
            hw_encoders: Vec::new(),
            error: Some(format!(
                "FFmpeg failed to execute at {}",
                user_facing_path(&ffmpeg_path)
            )),
        };
    }

    let ffprobe_path = find_ffprobe_with_app_data(cleaned_custom.as_deref(), app_data_dir);
    if ffprobe_path.is_none() {
        return FfmpegStatus {
            available: false,
            ffmpeg_path: Some(user_facing_path(&ffmpeg_path)),
            ffprobe_path: None,
            version,
            hw_encoders: Vec::new(),
            error: Some("FFprobe executable not found alongside FFmpeg or in PATH.".to_string()),
        };
    }

    let probed = probe_encoders_cached(&ffmpeg_path);
    FfmpegStatus {
        available: true,
        ffmpeg_path: Some(user_facing_path(&ffmpeg_path)),
        ffprobe_path: ffprobe_path.map(|p| user_facing_path(&p)),
        version,
        hw_encoders: probed.hw_encoders,
        error: None,
    }
}

fn parse_fraction(raw: &str) -> f64 {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return 0.0;
    }
    if let Some((num_s, den_s)) = trimmed.split_once('/') {
        let num = num_s.trim().parse::<f64>().unwrap_or(0.0);
        let den = den_s.trim().parse::<f64>().unwrap_or(0.0);
        if den > 0.0 && num.is_finite() && den.is_finite() {
            let val = num / den;
            return if val.is_finite() && val >= 0.0 {
                val
            } else {
                0.0
            };
        }
        return 0.0;
    }
    let val = trimmed.parse::<f64>().unwrap_or(0.0);
    if val.is_finite() && val >= 0.0 {
        val
    } else {
        0.0
    }
}

fn parse_json_f64(value: Option<&serde_json::Value>) -> f64 {
    let Some(value) = value else {
        return 0.0;
    };
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0)
}

fn parse_json_u64(value: Option<&serde_json::Value>) -> u64 {
    let Some(value) = value else {
        return 0;
    };
    value
        .as_u64()
        .or_else(|| value.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        .or_else(|| {
            value
                .as_f64()
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v.round() as u64)
        })
        .unwrap_or(0)
}

fn stream_rotation(stream: &serde_json::Value) -> i64 {
    if let Some(list) = stream.get("side_data_list").and_then(|v| v.as_array()) {
        for item in list {
            if let Some(rot) = item
                .get("rotation")
                .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f.round() as i64)))
            {
                return rot;
            }
        }
    }
    if let Some(rot) = stream
        .get("tags")
        .and_then(|t| t.get("rotate"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.trim().parse::<i64>().ok())
    {
        return rot;
    }
    0
}

fn run_output_with_timeout(
    mut cmd: Command,
    timeout: Duration,
    cancel_job: Option<&ActiveVideoJob>,
) -> Result<std::process::Output, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|error| format!("Failed to spawn process: {error}"))?;
    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_thread = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut pipe) = stdout_pipe {
            let _ = std::io::Read::read_to_end(pipe, &mut buf);
        }
        buf
    });
    let stderr_thread = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut pipe) = stderr_pipe {
            let _ = std::io::Read::read_to_end(pipe, &mut buf);
        }
        buf
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        if cancel_job.is_some_and(ActiveVideoJob::is_cancelled) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_thread.join();
            let _ = stderr_thread.join();
            return Err("Operation cancelled".to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_thread.join();
                    let _ = stderr_thread.join();
                    return Err("FFmpeg/FFprobe timed out".to_string());
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(format!("Failed waiting for process: {error}"));
            }
        }
    };
    let stdout = stdout_thread.join().unwrap_or_default();
    let stderr = stderr_thread.join().unwrap_or_default();
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

fn extract_thumbnail_data_url(
    ffmpeg: &Path,
    path: &Path,
    duration_secs: f64,
    cancel_job: Option<&ActiveVideoJob>,
) -> Option<String> {
    let seek = if duration_secs > 0.5 {
        (duration_secs * 0.1).clamp(0.5, 5.0)
    } else {
        0.0
    };

    let run_extract = |seek_secs: Option<f64>| -> Option<Vec<u8>> {
        let mut cmd = command_no_window(ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error"]);
        if let Some(s) = seek_secs {
            if s > 0.0 {
                cmd.args(["-ss", &format!("{s:.3}")]);
            }
        }
        cmd.arg("-i")
            .arg(path)
            .args([
                "-map",
                "0:V:0",
                "-vframes",
                "1",
                "-vf",
                "scale=640:-2",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "-q:v",
                "5",
                "pipe:1",
            ]);
        let output = run_output_with_timeout(cmd, Duration::from_secs(15), cancel_job).ok()?;
        if output.status.success() && !output.stdout.is_empty() {
            Some(output.stdout)
        } else {
            None
        }
    };

    let jpeg_bytes = if seek > 0.0 {
        run_extract(Some(seek)).or_else(|| run_extract(None))
    } else {
        run_extract(None)
    }?;
    Some(format!("data:image/jpeg;base64,{}", BASE64.encode(jpeg_bytes)))
}

struct InternalProbe {
    result: VideoProbeResult,
    audio_bitrate_bps: u64,
    audio_channels: u32,
    is_hdr: bool,
}

fn probe_video_internal(
    path: &Path,
    ffmpeg: &Path,
    ffprobe: &Path,
    with_thumbnail: bool,
    cancel_job: Option<&ActiveVideoJob>,
) -> Result<InternalProbe, String> {
    if !path.is_file() {
        return Err(format!("Video file not found: {}", path.display()));
    }
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let size_bytes = fs::metadata(&canonical)
        .map_err(|error| format!("Cannot read video metadata: {error}"))?
        .len();

    let mut cmd = command_no_window(ffprobe);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-i",
    ])
    .arg(&canonical);
    let output = run_output_with_timeout(cmd, Duration::from_secs(15), cancel_job)
        .map_err(|error| format!("Failed to execute ffprobe: {error}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "FFprobe failed for {}: {}",
            path.display(),
            stderr.trim()
        ));
    }

    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("Invalid ffprobe JSON output: {error}"))?;
    let streams = parsed
        .get("streams")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "FFprobe output missing streams".to_string())?;

    let video_stream = streams
        .iter()
        .find(|s| {
            s.get("codec_type").and_then(|v| v.as_str()) == Some("video")
                && s.get("disposition")
                    .and_then(|d| d.get("attached_pic"))
                    .and_then(|v| v.as_i64())
                    != Some(1)
        })
        .or_else(|| {
            streams
                .iter()
                .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("video"))
        })
        .ok_or_else(|| "No video stream found in file".to_string())?;

    let audio_stream = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"));

    let raw_width = parse_json_u64(video_stream.get("width")) as u32;
    let raw_height = parse_json_u64(video_stream.get("height")) as u32;
    if raw_width == 0 || raw_height == 0 {
        return Err("Video stream has invalid dimensions".to_string());
    }

    let rotation = stream_rotation(video_stream).rem_euclid(360);
    let (width, height) = if rotation == 90 || rotation == 270 {
        (raw_height, raw_width)
    } else {
        (raw_width, raw_height)
    };

    let format_obj = parsed.get("format");
    let mut duration_secs = parse_json_f64(format_obj.and_then(|f| f.get("duration")));
    if duration_secs <= 0.0 {
        duration_secs = parse_json_f64(video_stream.get("duration"));
    }

    let avg_fps = video_stream
        .get("avg_frame_rate")
        .and_then(|v| v.as_str())
        .map(parse_fraction)
        .unwrap_or(0.0);
    let r_fps = video_stream
        .get("r_frame_rate")
        .and_then(|v| v.as_str())
        .map(parse_fraction)
        .unwrap_or(0.0);
    let fps = if avg_fps > 0.0 { avg_fps } else { r_fps };
    let fps = (fps * 100.0).round() / 100.0;

    let mut bitrate_bps = parse_json_u64(format_obj.and_then(|f| f.get("bit_rate")));
    if bitrate_bps == 0 {
        bitrate_bps = parse_json_u64(video_stream.get("bit_rate"));
    }
    if bitrate_bps == 0 && duration_secs > 0.0 {
        bitrate_bps = ((size_bytes as f64 * 8.0) / duration_secs).round() as u64;
    }

    let video_codec = video_stream
        .get("codec_name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();
    let color_transfer = video_stream
        .get("color_transfer")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let is_hdr = matches!(color_transfer, "smpte2084" | "arib-std-b67");
    let audio_codec = audio_stream
        .and_then(|s| s.get("codec_name"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let audio_bitrate_bps = audio_stream
        .map(|s| parse_json_u64(s.get("bit_rate")))
        .unwrap_or(0);
    let audio_channels = audio_stream
        .map(|s| parse_json_u64(s.get("channels")) as u32)
        .unwrap_or(0);
    let has_audio = audio_stream.is_some();

    let format_name = format_obj
        .and_then(|f| f.get("format_name"))
        .and_then(|v| v.as_str())
        .unwrap_or_else(|| {
            canonical
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("unknown")
        })
        .to_string();

    let name = canonical
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("video")
        .to_string();

    let thumbnail_data_url = if with_thumbnail {
        extract_thumbnail_data_url(ffmpeg, &canonical, duration_secs, cancel_job)
    } else {
        None
    };

    Ok(InternalProbe {
        result: VideoProbeResult {
            path: user_facing_path(&canonical),
            name,
            size_bytes,
            width,
            height,
            duration_secs,
            fps,
            bitrate_bps,
            video_codec,
            audio_codec,
            has_audio,
            format_name,
            thumbnail_data_url,
        },
        audio_bitrate_bps,
        audio_channels,
        is_hdr,
    })
}

#[cfg(test)]
pub fn probe_video(
    path: &Path,
    custom_ffmpeg_path: Option<&str>,
) -> Result<VideoProbeResult, String> {
    probe_video_with_options(path, custom_ffmpeg_path, None, true)
}

pub fn probe_video_with_app_data(
    path: &Path,
    custom_ffmpeg_path: Option<&str>,
    app_data_dir: Option<&Path>,
) -> Result<VideoProbeResult, String> {
    probe_video_with_options(path, custom_ffmpeg_path, app_data_dir, true)
}

pub fn probe_video_with_options(
    path: &Path,
    custom_ffmpeg_path: Option<&str>,
    app_data_dir: Option<&Path>,
    with_thumbnail: bool,
) -> Result<VideoProbeResult, String> {
    let ffmpeg = find_ffmpeg_with_app_data(custom_ffmpeg_path, app_data_dir).ok_or_else(|| {
        "FFmpeg not found. Install FFmpeg or configure its path in Settings.".to_string()
    })?;
    let ffprobe = find_ffprobe_with_app_data(custom_ffmpeg_path, app_data_dir).ok_or_else(|| {
        "FFprobe not found. Install FFmpeg or configure its path in Settings.".to_string()
    })?;
    Ok(probe_video_internal(path, &ffmpeg, &ffprobe, with_thumbnail, None)?.result)
}

pub fn manual_quality_to_crf(quality: u8) -> u32 {
    let q = quality.clamp(1, 100) as f64;
    // Map quality 1..=100 cleanly to CRF 42..=16.
    let crf = 42.0 - ((q - 1.0) / 99.0) * (42.0 - 16.0);
    crf.round().clamp(16.0, 42.0) as u32
}

fn manual_quality_to_vp9_crf(quality: u8) -> u32 {
    let q = quality.clamp(1, 100) as f64;
    let crf = 52.0 - ((q - 1.0) / 99.0) * (52.0 - 18.0);
    crf.round().clamp(18.0, 52.0) as u32
}

fn resolve_target_format(requested_format: &str, source_path: &Path) -> String {
    match requested_format.trim().to_ascii_lowercase().as_str() {
        "mp4" => "mp4".to_string(),
        "webm" => "webm".to_string(),
        "gif" => "gif".to_string(),
        _ => {
            let ext = source_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            match ext.as_str() {
                "mp4" | "webm" | "mov" => ext,
                _ => "mp4".to_string(),
            }
        }
    }
}

fn round_even(value: f64) -> u32 {
    let rounded = value.round().max(2.0) as u32;
    (rounded / 2 * 2).max(2)
}

fn compute_target_dimensions(
    src_w: u32,
    src_h: u32,
    scale: f64,
    max_width: u32,
    max_height: u32,
) -> (u32, u32) {
    let mut w = src_w.max(2) as f64;
    let mut h = src_h.max(2) as f64;

    if scale.is_finite() && scale > 0.0 && scale < 100.0 {
        let factor = scale.clamp(1.0, 100.0) / 100.0;
        w *= factor;
        h *= factor;
    }

    let mut cap_ratio = 1.0_f64;
    if max_width > 0 && w > max_width as f64 {
        cap_ratio = cap_ratio.min(max_width as f64 / w);
    }
    if max_height > 0 && h > max_height as f64 {
        cap_ratio = cap_ratio.min(max_height as f64 / h);
    }
    if cap_ratio < 1.0 {
        w *= cap_ratio;
        h *= cap_ratio;
    }

    (round_even(w), round_even(h))
}

fn parse_out_time_str(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("N/A") {
        return None;
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let hours = parts[0].parse::<f64>().ok()?;
    let mins = parts[1].parse::<f64>().ok()?;
    let secs = parts[2].parse::<f64>().ok()?;
    let total = hours * 3600.0 + mins * 60.0 + secs;
    (total.is_finite() && total >= 0.0).then_some(total)
}

struct FfmpegRunOutcome {
    success: bool,
    cancelled: bool,
    stderr: String,
}

#[allow(clippy::too_many_arguments)]
fn run_ffmpeg_with_progress<F>(
    ffmpeg: &Path,
    args: &[String],
    working_dir: Option<&Path>,
    job_id: &str,
    source_path: &str,
    duration_secs: f64,
    pass: Option<u8>,
    progress_offset: f64,
    progress_span: f64,
    job: &Arc<ActiveVideoJob>,
    progress_cb: &mut F,
) -> Result<FfmpegRunOutcome, String>
where
    F: FnMut(VideoProgressEvent),
{
    if job.is_cancelled() {
        return Ok(FfmpegRunOutcome {
            success: false,
            cancelled: true,
            stderr: String::new(),
        });
    }

    let mut cmd = command_no_window(ffmpeg);
    if let Some(dir) = working_dir {
        cmd.current_dir(dir);
    }
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child: Child = cmd
        .spawn()
        .map_err(|error| format!("Failed to start FFmpeg: {error}"))?;
    let pid = child.id();
    job.set_pid(Some(pid));

    // Re-check immediately after registering PID to close the cancellation race window.
    if job.is_cancelled() {
        let _ = child.kill();
        let _ = child.wait();
        job.set_pid(None);
        return Ok(FfmpegRunOutcome {
            success: false,
            cancelled: true,
            stderr: String::new(),
        });
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let stderr_handle = thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut stream) = stderr {
            let _ = stream.read_to_string(&mut buf);
        }
        buf
    });

    let mut out_time_secs = 0.0_f64;
    let mut speed: Option<String> = None;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    if let Some(stdout) = stdout {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            if job.is_cancelled() {
                let _ = child.kill();
                break;
            }
            let Ok(line) = line else {
                break;
            };
            let Some((key, raw_val)) = line.split_once('=') else {
                continue;
            };
            let val = raw_val.trim();
            match key.trim() {
                "out_time_us" => {
                    if let Ok(us) = val.parse::<i64>() {
                        if us >= 0 {
                            out_time_secs = us as f64 / 1_000_000.0;
                        }
                    }
                }
                "out_time" => {
                    if let Some(secs) = parse_out_time_str(val) {
                        out_time_secs = secs;
                    }
                }
                "speed" => {
                    if !val.is_empty() && !val.eq_ignore_ascii_case("N/A") {
                        speed = Some(val.to_string());
                    }
                }
                "progress" => {
                    let is_end = val == "end";
                    if is_end || last_emit.elapsed() >= Duration::from_millis(100) {
                        let local_ratio = if duration_secs > 0.0 {
                            (out_time_secs / duration_secs).clamp(0.0, 1.0)
                        } else if is_end {
                            1.0
                        } else {
                            0.0
                        };
                        let percent = (progress_offset + local_ratio * progress_span)
                            .clamp(0.0, 99.5);
                        progress_cb(VideoProgressEvent {
                            job_id: job_id.to_string(),
                            source_path: source_path.to_string(),
                            percent: (percent * 10.0).round() / 10.0,
                            out_time_secs: (out_time_secs * 100.0).round() / 100.0,
                            duration_secs,
                            speed: speed.clone(),
                            pass,
                            stage: "encoding".to_string(),
                        });
                        last_emit = Instant::now();
                    }
                }
                _ => {}
            }
        }
    }

    let status = child
        .wait()
        .map_err(|error| format!("Failed waiting for FFmpeg: {error}"))?;
    job.set_pid(None);
    let stderr_text = stderr_handle.join().unwrap_or_default();

    if job.is_cancelled() {
        return Ok(FfmpegRunOutcome {
            success: false,
            cancelled: true,
            stderr: stderr_text,
        });
    }

    Ok(FfmpegRunOutcome {
        success: status.success(),
        cancelled: false,
        stderr: stderr_text,
    })
}

fn select_hw_encoder(hw_encoders: &[String], prefer_hevc: bool) -> Option<String> {
    let order: &[&str] = if prefer_hevc {
        &[
            "hevc_nvenc",
            "hevc_videotoolbox",
            "hevc_qsv",
            "hevc_amf",
            "hevc_vaapi",
        ]
    } else {
        &[
            "h264_nvenc",
            "h264_videotoolbox",
            "h264_qsv",
            "h264_amf",
            "h264_vaapi",
        ]
    };
    order
        .iter()
        .find(|candidate| hw_encoders.iter().any(|enc| enc == *candidate))
        .map(|s| (*s).to_string())
}

fn append_audio_args(
    args: &mut Vec<String>,
    audio_mode: &str,
    target_format: &str,
    probe: &VideoProbeResult,
    audio_channels: u32,
    audio_kbps_override: Option<u32>,
) {
    if target_format == "gif" || !probe.has_audio || audio_mode == "mute" {
        args.push("-an".to_string());
        return;
    }

    let codec = probe.audio_codec.as_deref().unwrap_or("");
    if audio_mode == "keep" && audio_kbps_override.is_none() {
        let compatible = match target_format {
            "webm" => matches!(codec, "opus" | "vorbis"),
            _ => matches!(codec, "aac" | "mp3" | "ac3" | "eac3"),
        };
        if compatible {
            args.extend(["-c:a".to_string(), "copy".to_string()]);
            return;
        }
    }

    if target_format == "webm" {
        let kbps = audio_kbps_override.unwrap_or(96);
        args.extend([
            "-c:a".to_string(),
            "libopus".to_string(),
            "-b:a".to_string(),
            format!("{kbps}k"),
        ]);
        // libopus fails with mapping-family error on common 5.1(side) layouts;
        // downmix multichannel surround (>2 channels) to stereo.
        if audio_channels > 2 {
            args.extend(["-ac".to_string(), "2".to_string()]);
        }
    } else {
        let kbps = audio_kbps_override.unwrap_or(128);
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            format!("{kbps}k"),
        ]);
    }
}

fn build_video_filter_chain(
    probe: &VideoProbeResult,
    out_w: u32,
    out_h: u32,
    eff_max_fps: f64,
    is_vaapi: bool,
) -> (Option<String>, bool) {
    let mut filters = Vec::new();
    let needs_scale = out_w != probe.width
        || out_h != probe.height
        || (probe.width & 1) != 0
        || (probe.height & 1) != 0;
    if needs_scale {
        filters.push(format!("scale={out_w}:{out_h}:flags=lanczos"));
    }
    let has_fps_filter = eff_max_fps > 0.0 && (probe.fps <= 0.0 || probe.fps > eff_max_fps + 0.05);
    if has_fps_filter {
        filters.push(format!("fps={eff_max_fps}"));
    }
    if is_vaapi {
        filters.push("format=nv12".to_string());
        filters.push("hwupload".to_string());
    }
    let chain = if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    };
    (chain, has_fps_filter)
}

#[allow(clippy::too_many_arguments)]
fn build_single_pass_args(
    source_path: &Path,
    temp_output: &Path,
    target_format: &str,
    encoder: &str,
    crf: u32,
    vf: Option<&str>,
    has_fps_filter: bool,
    audio_mode: &str,
    strip_metadata: bool,
    probe: &VideoProbeResult,
    audio_channels: u32,
    is_hdr: bool,
    supports_fps_mode: bool,
) -> Vec<String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
        "-y".to_string(),
    ];

    let is_vaapi = encoder.ends_with("_vaapi");
    if is_vaapi {
        args.extend([
            "-vaapi_device".to_string(),
            "/dev/dri/renderD128".to_string(),
        ]);
    }

    args.extend([
        "-i".to_string(),
        source_path.to_string_lossy().to_string(),
        "-map".to_string(),
        "0:V:0".to_string(),
    ]);
    if probe.has_audio && audio_mode != "mute" {
        args.extend(["-map".to_string(), "0:a:0?".to_string()]);
    }

    if let Some(vf_chain) = vf {
        args.extend(["-vf".to_string(), vf_chain.to_string()]);
    }
    if !has_fps_filter {
        let fps_flag = if supports_fps_mode {
            "-fps_mode"
        } else {
            "-vsync"
        };
        args.extend([fps_flag.to_string(), "passthrough".to_string()]);
    }

    let mut keeps_hdr_10bit = false;
    args.extend(["-c:v".to_string(), encoder.to_string()]);
    match encoder {
        "libx264" => {
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-crf".to_string(),
                crf.to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
        }
        "libx265" => {
            let pix_fmt = if is_hdr {
                keeps_hdr_10bit = true;
                "yuv420p10le"
            } else {
                "yuv420p"
            };
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-crf".to_string(),
                crf.to_string(),
                "-pix_fmt".to_string(),
                pix_fmt.to_string(),
                "-x265-params".to_string(),
                "log-level=error".to_string(),
            ]);
            if target_format == "mp4" || target_format == "mov" {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "libvpx-vp9" => {
            let pix_fmt = if is_hdr {
                keeps_hdr_10bit = true;
                "yuv420p10le"
            } else {
                "yuv420p"
            };
            args.extend([
                "-crf".to_string(),
                crf.to_string(),
                "-b:v".to_string(),
                "0".to_string(),
                "-deadline".to_string(),
                "good".to_string(),
                "-cpu-used".to_string(),
                "2".to_string(),
                "-row-mt".to_string(),
                "1".to_string(),
                "-pix_fmt".to_string(),
                pix_fmt.to_string(),
            ]);
        }
        "h264_nvenc" | "hevc_nvenc" => {
            let pix_fmt = if is_hdr && encoder == "hevc_nvenc" {
                keeps_hdr_10bit = true;
                "p010le"
            } else {
                "yuv420p"
            };
            args.extend([
                "-preset".to_string(),
                "p4".to_string(),
                "-rc".to_string(),
                "vbr".to_string(),
                "-cq".to_string(),
                crf.to_string(),
                "-b:v".to_string(),
                "0".to_string(),
                "-pix_fmt".to_string(),
                pix_fmt.to_string(),
            ]);
            if encoder == "hevc_nvenc" && (target_format == "mp4" || target_format == "mov") {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "h264_qsv" | "hevc_qsv" => {
            args.extend([
                "-global_quality".to_string(),
                crf.to_string(),
                "-pix_fmt".to_string(),
                "nv12".to_string(),
            ]);
            if encoder == "hevc_qsv" && (target_format == "mp4" || target_format == "mov") {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "h264_amf" | "hevc_amf" => {
            let pix_fmt = if is_hdr && encoder == "hevc_amf" {
                keeps_hdr_10bit = true;
                "p010le"
            } else {
                "yuv420p"
            };
            args.extend([
                "-rc".to_string(),
                "cqp".to_string(),
                "-qp_i".to_string(),
                crf.to_string(),
                "-qp_p".to_string(),
                crf.to_string(),
                "-pix_fmt".to_string(),
                pix_fmt.to_string(),
            ]);
            if encoder == "hevc_amf" && (target_format == "mp4" || target_format == "mov") {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "h264_videotoolbox" | "hevc_videotoolbox" => {
            let vt_q = (100_i32 - (crf as i32 * 2)).clamp(20, 85);
            let pix_fmt = if is_hdr && encoder == "hevc_videotoolbox" {
                keeps_hdr_10bit = true;
                "p010le"
            } else {
                "yuv420p"
            };
            args.extend([
                "-q:v".to_string(),
                vt_q.to_string(),
                "-pix_fmt".to_string(),
                pix_fmt.to_string(),
            ]);
            if encoder == "hevc_videotoolbox" && (target_format == "mp4" || target_format == "mov")
            {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "h264_vaapi" | "hevc_vaapi" => {
            args.extend(["-qp".to_string(), crf.to_string()]);
            if encoder == "hevc_vaapi" && (target_format == "mp4" || target_format == "mov") {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        _ => {}
    }

    if is_hdr && !keeps_hdr_10bit {
        args.extend([
            "-color_primaries".to_string(),
            "bt709".to_string(),
            "-color_trc".to_string(),
            "bt709".to_string(),
            "-colorspace".to_string(),
            "bt709".to_string(),
        ]);
    }

    append_audio_args(
        &mut args,
        audio_mode,
        target_format,
        probe,
        audio_channels,
        None,
    );

    if strip_metadata {
        args.extend([
            "-map_metadata".to_string(),
            "-1".to_string(),
            "-map_chapters".to_string(),
            "-1".to_string(),
        ]);
    }

    if target_format == "mp4" || target_format == "mov" {
        args.extend(["-movflags".to_string(), "+faststart".to_string()]);
    }

    args.push(temp_output.to_string_lossy().to_string());
    args
}

fn null_device() -> &'static str {
    if cfg!(target_os = "windows") {
        "NUL"
    } else {
        "/dev/null"
    }
}

fn move_file_atomic_or_copy(src: &Path, dst: &Path, overwrite_existing: bool) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }

    if overwrite_existing && dst.exists() {
        let backup = dst.with_file_name(format!(
            ".piclite-bak-{}-{}-{}",
            std::process::id(),
            NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed),
            dst.file_name().unwrap_or_default().to_string_lossy()
        ));
        fs::rename(dst, &backup).map_err(|error| format!("Failed preparing overwrite: {error}"))?;
        let move_res = fs::rename(src, dst).or_else(|_| {
            fs::copy(src, dst).map(|_| {
                let _ = fs::remove_file(src);
            })
        });
        match move_res {
            Ok(()) => {
                let _ = fs::remove_file(&backup);
                return Ok(());
            }
            Err(error) => {
                let _ = fs::rename(&backup, dst);
                return Err(format!("Failed replacing original video: {error}"));
            }
        }
    }

    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(src, dst)
                .map_err(|error| format!("Failed writing final video output: {error}"))?;
            let _ = fs::remove_file(src);
            Ok(())
        }
    }
}

fn resolve_output_destination(
    request: &VideoCompressRequest,
    canonical_source: &Path,
    target_format: &str,
    cache_dir: Option<&Path>,
) -> Result<(PathBuf, PathBuf, bool), String> {
    let stem = canonical_source
        .file_stem()
        .and_then(|v| v.to_str())
        .filter(|v| !v.is_empty())
        .unwrap_or("video");
    let source_ext = canonical_source
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let suffix = request
        .export_suffix
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("-piclite");

    let mode = request.export_mode.trim().to_ascii_lowercase();
    match mode.as_str() {
        "fixed-folder" => {
            let folder = request
                .fixed_folder
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Fixed output folder is not configured".to_string())?;
            let dir = PathBuf::from(folder);
            fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
            let final_path = available_path(&dir, &format!("{stem}{suffix}.{target_format}"))?;
            Ok((dir, final_path, false))
        }
        "overwrite" => {
            let dir = canonical_source
                .parent()
                .map(Path::to_path_buf)
                .ok_or_else(|| "Cannot locate source folder".to_string())?;
            if source_ext == target_format {
                Ok((dir, canonical_source.to_path_buf(), true))
            } else {
                let target_name = format!("{stem}.{target_format}");
                let candidate = dir.join(safe_file_name(&target_name));
                if candidate == canonical_source {
                    Ok((dir, candidate, true))
                } else {
                    let final_path = available_path(&dir, &target_name)?;
                    Ok((dir, final_path, false))
                }
            }
        }
        "cache" => {
            let dir = cache_dir
                .map(Path::to_path_buf)
                .unwrap_or_else(|| env::temp_dir().join("piclite-video-cache"));
            fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
            let seq = NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let final_path = available_path(
                &dir,
                &format!("{stem}-{}-{seq}.{target_format}", now_ms()),
            )?;
            Ok((dir, final_path, false))
        }
        _ => {
            // "same-folder"
            let dir = canonical_source
                .parent()
                .map(Path::to_path_buf)
                .ok_or_else(|| "Cannot locate source folder".to_string())?;
            let final_path = available_path(&dir, &format!("{stem}{suffix}.{target_format}"))?;
            Ok((dir, final_path, false))
        }
    }
}

#[cfg(test)]
pub fn compress_video<F>(
    request: VideoCompressRequest,
    progress_cb: F,
    cancel_registry: Arc<VideoJobRegistry>,
) -> Result<VideoCompressResult, String>
where
    F: FnMut(VideoProgressEvent),
{
    compress_video_with_options(
        request,
        progress_cb,
        cancel_registry,
        None,
        None,
        true,
        |_| {},
    )
}

#[cfg(test)]
pub fn compress_video_with_dirs<F>(
    request: VideoCompressRequest,
    progress_cb: F,
    cancel_registry: Arc<VideoJobRegistry>,
    app_data_dir: Option<&Path>,
    cache_dir: Option<&Path>,
) -> Result<VideoCompressResult, String>
where
    F: FnMut(VideoProgressEvent),
{
    compress_video_with_options(
        request,
        progress_cb,
        cancel_registry,
        app_data_dir,
        cache_dir,
        true,
        |_| {},
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compress_video_with_options<F, P>(
    request: VideoCompressRequest,
    mut progress_cb: F,
    cancel_registry: Arc<VideoJobRegistry>,
    app_data_dir: Option<&Path>,
    cache_dir: Option<&Path>,
    generate_thumbnail: bool,
    mut on_before_place: P,
) -> Result<VideoCompressResult, String>
where
    F: FnMut(VideoProgressEvent),
    P: FnMut(&Path),
{
    let source = PathBuf::from(&request.source_path);
    if !source.is_file() {
        return Err(format!("Source video does not exist: {}", request.source_path));
    }
    let canonical_source = fs::canonicalize(&source).unwrap_or(source);
    let user_source = user_facing_path(&canonical_source);
    let job_id = if request.job_id.trim().is_empty() {
        format!(
            "video-{}-{}",
            now_ms(),
            NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed)
        )
    } else {
        request.job_id.clone()
    };

    let job = cancel_registry.register(&job_id);
    let _job_guard = JobGuard {
        registry: cancel_registry.clone(),
        job_id: job_id.clone(),
        job: job.clone(),
    };

    let custom_ffmpeg = request.custom_ffmpeg_path.as_deref();
    let ffmpeg = find_ffmpeg_with_app_data(custom_ffmpeg, app_data_dir).ok_or_else(|| {
        "FFmpeg not found. Install FFmpeg or configure a custom path in Settings.".to_string()
    })?;
    let ffprobe = find_ffprobe_with_app_data(custom_ffmpeg, app_data_dir).ok_or_else(|| {
        "FFprobe not found. Install FFmpeg or configure a custom path in Settings.".to_string()
    })?;

    progress_cb(VideoProgressEvent {
        job_id: job_id.clone(),
        source_path: user_source.clone(),
        percent: 0.0,
        out_time_secs: 0.0,
        duration_secs: 0.0,
        speed: None,
        pass: None,
        stage: "probing".to_string(),
    });

    let internal_probe =
        probe_video_internal(&canonical_source, &ffmpeg, &ffprobe, false, Some(&job))?;
    let probe = internal_probe.result;
    let audio_channels = internal_probe.audio_channels;
    let is_hdr = internal_probe.is_hdr;
    let original_bytes = probe.size_bytes;
    let target_format = resolve_target_format(&request.format, &canonical_source);
    let source_ext = canonical_source
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if job.is_cancelled() {
        return Ok(cancelled_result(
            job_id,
            user_source,
            original_bytes,
            &probe,
            target_format,
            String::new(),
        ));
    }

    let mode = request.mode.trim().to_ascii_lowercase();
    let audio_mode = request.audio_mode.trim().to_ascii_lowercase();
    let target_size_mb = if request.target_size_mb.is_finite() && request.target_size_mb > 0.0 {
        request.target_size_mb
    } else {
        0.0
    };

    let mut eff_max_w = request.max_width;
    let mut eff_max_h = request.max_height;
    let mut eff_max_fps = if request.max_fps.is_finite() && request.max_fps > 0.0 {
        request.max_fps
    } else {
        0.0
    };
    let eff_scale = if request.scale.is_finite() && request.scale > 0.0 {
        request.scale.clamp(1.0, 100.0)
    } else {
        100.0
    };

    // Mode defaults for smaller / gif when caller did not specify stricter caps.
    if target_format == "gif" {
        if eff_max_w == 0 && eff_max_h == 0 && eff_scale >= 100.0 && probe.width.max(probe.height) > 720 {
            eff_max_w = 720;
            eff_max_h = 720;
        }
        if eff_max_fps <= 0.0 {
            eff_max_fps = 15.0;
        } else {
            eff_max_fps = eff_max_fps.min(30.0);
        }
    } else if mode == "smaller" {
        if eff_max_w == 0
            && eff_max_h == 0
            && eff_scale >= 100.0
            && probe.width.max(probe.height) > 1280
        {
            eff_max_w = 1280;
            eff_max_h = 1280;
        }
        if eff_max_fps <= 0.0 && probe.fps > 30.0 {
            eff_max_fps = 30.0;
        }
    }

    let (dest_dir, final_output, overwrite_existing) =
        resolve_output_destination(&request, &canonical_source, &target_format, cache_dir)?;

    let temp_seq = NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(
        ".piclite-tmp-{}-{temp_seq}.{target_format}",
        std::process::id()
    );
    let temp_output = if dest_dir.is_dir() {
        dest_dir.join(&temp_name)
    } else {
        env::temp_dir().join(&temp_name)
    };
    let mut temp_guard = TempPathGuard::file(temp_output.clone());

    let encoder_used: String;
    let (final_w, final_h);

    if target_format == "gif" {
        // Adjust GIF dimensions/fps if a target size was requested.
        if target_size_mb > 0.0 && probe.duration_secs > 0.0 {
            let target_kbps = (target_size_mb * 8192.0 / probe.duration_secs) * 0.9;
            if target_kbps < 800.0 {
                eff_max_w = if eff_max_w == 0 {
                    360
                } else {
                    eff_max_w.min(360)
                };
                eff_max_h = if eff_max_h == 0 {
                    360
                } else {
                    eff_max_h.min(360)
                };
                eff_max_fps = eff_max_fps.min(10.0);
            } else if target_kbps < 2000.0 {
                eff_max_w = if eff_max_w == 0 {
                    480
                } else {
                    eff_max_w.min(480)
                };
                eff_max_h = if eff_max_h == 0 {
                    480
                } else {
                    eff_max_h.min(480)
                };
                eff_max_fps = eff_max_fps.min(12.0);
            }
        }
        let (out_w, out_h) =
            compute_target_dimensions(probe.width, probe.height, eff_scale, eff_max_w, eff_max_h);
        final_w = out_w;
        final_h = out_h;

        let palette_path = env::temp_dir().join(format!(
            "piclite-palette-{}-{temp_seq}.png",
            std::process::id()
        ));
        let _palette_guard = TempPathGuard::file(palette_path.clone());

        // Never upsample low-FPS clips when converting to GIF.
        let gif_fps = if probe.fps > 0.0 {
            eff_max_fps.min(probe.fps).max(1.0)
        } else {
            eff_max_fps
        };
        let base_vf = format!("fps={gif_fps},scale={out_w}:{out_h}:flags=lanczos");
        let pass1_args = vec![
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
            "-progress".to_string(),
            "pipe:1".to_string(),
            "-nostats".to_string(),
            "-y".to_string(),
            "-i".to_string(),
            canonical_source.to_string_lossy().to_string(),
            "-map".to_string(),
            "0:V:0".to_string(),
            "-vf".to_string(),
            format!("{base_vf},palettegen=stats_mode=diff"),
            palette_path.to_string_lossy().to_string(),
        ];

        let p1 = run_ffmpeg_with_progress(
            &ffmpeg,
            &pass1_args,
            None,
            &job_id,
            &user_source,
            probe.duration_secs,
            Some(1),
            0.0,
            40.0,
            &job,
            &mut progress_cb,
        )?;
        if p1.cancelled {
            return Ok(cancelled_result(
                job_id,
                user_source,
                original_bytes,
                &probe,
                target_format,
                "gif".to_string(),
            ));
        }
        if !p1.success {
            return Err(format!("GIF palette generation failed: {}", p1.stderr.trim()));
        }

        let mut pass2_args = vec![
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
            "-progress".to_string(),
            "pipe:1".to_string(),
            "-nostats".to_string(),
            "-y".to_string(),
            "-i".to_string(),
            canonical_source.to_string_lossy().to_string(),
            "-i".to_string(),
            palette_path.to_string_lossy().to_string(),
            "-lavfi".to_string(),
            format!("[0:V:0]{base_vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"),
        ];
        if request.strip_metadata {
            pass2_args.extend(["-map_metadata".to_string(), "-1".to_string()]);
        }
        pass2_args.push(temp_output.to_string_lossy().to_string());

        let p2 = run_ffmpeg_with_progress(
            &ffmpeg,
            &pass2_args,
            None,
            &job_id,
            &user_source,
            probe.duration_secs,
            Some(2),
            40.0,
            59.0,
            &job,
            &mut progress_cb,
        )?;
        if p2.cancelled {
            return Ok(cancelled_result(
                job_id,
                user_source,
                original_bytes,
                &probe,
                target_format,
                "gif".to_string(),
            ));
        }
        if !p2.success {
            return Err(format!("GIF encoding failed: {}", p2.stderr.trim()));
        }
        encoder_used = "gif".to_string();
    } else if target_size_mb > 0.0 {
        // Two-pass target bitrate mode.
        let duration = if probe.duration_secs > 0.1 {
            probe.duration_secs
        } else {
            1.0
        };
        let total_kbps = (target_size_mb * 8192.0 / duration) * 0.95;

        let (audio_kbps, audio_kbps_override): (f64, Option<u32>) =
            if !probe.has_audio || audio_mode == "mute" {
                (0.0, None)
            } else if audio_mode == "keep" {
                let est = if internal_probe.audio_bitrate_bps > 0 {
                    (internal_probe.audio_bitrate_bps as f64 / 1000.0).clamp(32.0, 320.0)
                } else {
                    128.0
                };
                if total_kbps < est * 2.5 {
                    let reduced = if target_format == "webm" { 48 } else { 64 };
                    (reduced as f64, Some(reduced))
                } else {
                    (est, None)
                }
            } else {
                let default_kbps = if target_format == "webm" { 96 } else { 128 };
                let chosen = if total_kbps < 400.0 {
                    if target_format == "webm" { 48 } else { 64 }
                } else if total_kbps < 800.0 {
                    if target_format == "webm" { 64 } else { 96 }
                } else {
                    default_kbps
                };
                (chosen as f64, Some(chosen))
            };

        let video_kbps = (total_kbps - audio_kbps).max(64.0).round() as u32;

        // Auto-downscale resolution & fps when target video bitrate is tight.
        let (auto_cap_dim, auto_cap_fps) = if video_kbps < 250 {
            (640_u32, 24.0_f64)
        } else if video_kbps < 500 {
            (854_u32, 24.0_f64)
        } else if video_kbps < 1000 {
            (1280_u32, 30.0_f64)
        } else if video_kbps < 2500 {
            (1920_u32, 0.0_f64)
        } else {
            (0_u32, 0.0_f64)
        };
        if auto_cap_dim > 0 {
            if eff_max_w == 0 || auto_cap_dim < eff_max_w {
                eff_max_w = auto_cap_dim;
            }
            if eff_max_h == 0 || auto_cap_dim < eff_max_h {
                eff_max_h = auto_cap_dim;
            }
        }
        if auto_cap_fps > 0.0 && (eff_max_fps <= 0.0 || auto_cap_fps < eff_max_fps) {
            eff_max_fps = auto_cap_fps;
        }

        let (out_w, out_h) =
            compute_target_dimensions(probe.width, probe.height, eff_scale, eff_max_w, eff_max_h);
        final_w = out_w;
        final_h = out_h;

        let probed_encoders = probe_encoders_cached(&ffmpeg);
        let cpu_encoder = if target_format == "webm" {
            "libvpx-vp9"
        } else if mode == "smaller" && probed_encoders.compiled_encoders.contains("libx265") {
            "libx265"
        } else {
            "libx264"
        };

        let (vf, has_fps_filter) =
            build_video_filter_chain(&probe, out_w, out_h, eff_max_fps, false);

        let pass_dir = env::temp_dir().join(format!(
            "piclite-2pass-{}-{temp_seq}",
            std::process::id()
        ));
        fs::create_dir_all(&pass_dir).map_err(|error| error.to_string())?;
        let _pass_guard = TempPathGuard::dir(pass_dir.clone());

        let build_pass_args = |pass_num: u8| -> Vec<String> {
            let mut args = vec![
                "-hide_banner".to_string(),
                "-loglevel".to_string(),
                "error".to_string(),
                "-progress".to_string(),
                "pipe:1".to_string(),
                "-nostats".to_string(),
                "-y".to_string(),
                "-i".to_string(),
                canonical_source.to_string_lossy().to_string(),
                "-map".to_string(),
                "0:V:0".to_string(),
            ];
            if pass_num == 2 && probe.has_audio && audio_mode != "mute" {
                args.extend(["-map".to_string(), "0:a:0?".to_string()]);
            }
            if let Some(vf_chain) = &vf {
                args.extend(["-vf".to_string(), vf_chain.clone()]);
            }
            if !has_fps_filter {
                let fps_flag = if probed_encoders.supports_fps_mode {
                    "-fps_mode"
                } else {
                    "-vsync"
                };
                args.extend([fps_flag.to_string(), "passthrough".to_string()]);
            }
            let two_pass_pix_fmt = if is_hdr && matches!(cpu_encoder, "libx265" | "libvpx-vp9") {
                "yuv420p10le"
            } else {
                "yuv420p"
            };
            args.extend([
                "-c:v".to_string(),
                cpu_encoder.to_string(),
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{}k", (video_kbps as f64 * 1.35).round() as u32),
                "-bufsize".to_string(),
                format!("{}k", (video_kbps as f64 * 2.0).round() as u32),
                "-pix_fmt".to_string(),
                two_pass_pix_fmt.to_string(),
            ]);
            if is_hdr && two_pass_pix_fmt == "yuv420p" {
                args.extend([
                    "-color_primaries".to_string(),
                    "bt709".to_string(),
                    "-color_trc".to_string(),
                    "bt709".to_string(),
                    "-colorspace".to_string(),
                    "bt709".to_string(),
                ]);
            }

            match cpu_encoder {
                "libx264" => {
                    args.extend([
                        "-preset".to_string(),
                        "medium".to_string(),
                        "-pass".to_string(),
                        pass_num.to_string(),
                        "-passlogfile".to_string(),
                        "piclite2pass".to_string(),
                    ]);
                }
                "libx265" => {
                    args.extend([
                        "-preset".to_string(),
                        "medium".to_string(),
                        "-x265-params".to_string(),
                        format!("pass={pass_num}:stats=piclite2pass.log:log-level=error"),
                    ]);
                    if target_format == "mp4" || target_format == "mov" {
                        args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
                    }
                }
                "libvpx-vp9" => {
                    let cpu_used = if pass_num == 1 { "4" } else { "2" };
                    args.extend([
                        "-deadline".to_string(),
                        "good".to_string(),
                        "-cpu-used".to_string(),
                        cpu_used.to_string(),
                        "-row-mt".to_string(),
                        "1".to_string(),
                        "-pass".to_string(),
                        pass_num.to_string(),
                        "-passlogfile".to_string(),
                        "piclite2pass".to_string(),
                    ]);
                }
                _ => {}
            }

            if pass_num == 1 {
                args.push("-an".to_string());
                // Use the null muxer unconditionally so pass 1 never requires a seekable
                // container sink on Linux/macOS (`/dev/null`) or Windows (`NUL`).
                args.extend([
                    "-f".to_string(),
                    "null".to_string(),
                    null_device().to_string(),
                ]);
            } else {
                append_audio_args(
                    &mut args,
                    &audio_mode,
                    &target_format,
                    &probe,
                    audio_channels,
                    audio_kbps_override,
                );
                if request.strip_metadata {
                    args.extend([
                        "-map_metadata".to_string(),
                        "-1".to_string(),
                        "-map_chapters".to_string(),
                        "-1".to_string(),
                    ]);
                }
                if target_format == "mp4" || target_format == "mov" {
                    args.extend(["-movflags".to_string(), "+faststart".to_string()]);
                }
                args.push(temp_output.to_string_lossy().to_string());
            }
            args
        };

        let p1_args = build_pass_args(1);
        let p1 = run_ffmpeg_with_progress(
            &ffmpeg,
            &p1_args,
            Some(&pass_dir),
            &job_id,
            &user_source,
            probe.duration_secs,
            Some(1),
            0.0,
            49.5,
            &job,
            &mut progress_cb,
        )?;
        if p1.cancelled {
            return Ok(cancelled_result(
                job_id,
                user_source,
                original_bytes,
                &probe,
                target_format,
                cpu_encoder.to_string(),
            ));
        }
        if !p1.success {
            return Err(format!(
                "Video compression (pass 1) failed: {}",
                p1.stderr.trim()
            ));
        }

        let p2_args = build_pass_args(2);
        let p2 = run_ffmpeg_with_progress(
            &ffmpeg,
            &p2_args,
            Some(&pass_dir),
            &job_id,
            &user_source,
            probe.duration_secs,
            Some(2),
            49.5,
            50.0,
            &job,
            &mut progress_cb,
        )?;
        if p2.cancelled {
            return Ok(cancelled_result(
                job_id,
                user_source,
                original_bytes,
                &probe,
                target_format,
                cpu_encoder.to_string(),
            ));
        }
        if !p2.success {
            return Err(format!(
                "Video compression (pass 2) failed: {}",
                p2.stderr.trim()
            ));
        }
        encoder_used = cpu_encoder.to_string();
    } else {
        // Single-pass CRF / CQ encoding (with optional HW acceleration + clean CPU fallback).
        let (out_w, out_h) =
            compute_target_dimensions(probe.width, probe.height, eff_scale, eff_max_w, eff_max_h);
        final_w = out_w;
        final_h = out_h;

        let probed_encoders = probe_encoders_cached(&ffmpeg);
        let prefer_hevc = mode == "smaller" && target_format != "webm";
        let cpu_encoder = if target_format == "webm" {
            "libvpx-vp9"
        } else if prefer_hevc && probed_encoders.compiled_encoders.contains("libx265") {
            "libx265"
        } else {
            "libx264"
        };

        let crf = if target_format == "webm" {
            match mode.as_str() {
                "lossless" => 24,
                "smaller" => 35,
                "manual" => manual_quality_to_vp9_crf(request.quality),
                _ => 31,
            }
        } else {
            match mode.as_str() {
                "lossless" => 20,
                "smaller" => 29,
                "manual" => manual_quality_to_crf(request.quality),
                _ => 25,
            }
        };

        let hw_candidate = if request.hardware_accel && target_format != "webm" {
            select_hw_encoder(&probed_encoders.hw_encoders, prefer_hevc)
        } else {
            None
        };

        let mut succeeded_encoder: Option<String> = None;

        if let Some(hw_enc) = hw_candidate {
            let (vf, has_fps_filter) = build_video_filter_chain(
                &probe,
                out_w,
                out_h,
                eff_max_fps,
                hw_enc.ends_with("_vaapi"),
            );
            let args = build_single_pass_args(
                &canonical_source,
                &temp_output,
                &target_format,
                &hw_enc,
                crf,
                vf.as_deref(),
                has_fps_filter,
                &audio_mode,
                request.strip_metadata,
                &probe,
                audio_channels,
                is_hdr,
                probed_encoders.supports_fps_mode,
            );
            let outcome = run_ffmpeg_with_progress(
                &ffmpeg,
                &args,
                None,
                &job_id,
                &user_source,
                probe.duration_secs,
                None,
                0.0,
                99.0,
                &job,
                &mut progress_cb,
            )?;
            if outcome.cancelled {
                return Ok(cancelled_result(
                    job_id,
                    user_source,
                    original_bytes,
                    &probe,
                    target_format,
                    hw_enc,
                ));
            }
            if outcome.success {
                succeeded_encoder = Some(hw_enc);
            } else {
                // Clean partial temp file before falling back to CPU.
                let _ = fs::remove_file(&temp_output);
            }
        }

        if let Some(enc) = succeeded_encoder {
            encoder_used = enc;
        } else {
            let (vf, has_fps_filter) =
                build_video_filter_chain(&probe, out_w, out_h, eff_max_fps, false);
            let args = build_single_pass_args(
                &canonical_source,
                &temp_output,
                &target_format,
                cpu_encoder,
                crf,
                vf.as_deref(),
                has_fps_filter,
                &audio_mode,
                request.strip_metadata,
                &probe,
                audio_channels,
                is_hdr,
                probed_encoders.supports_fps_mode,
            );
            let outcome = run_ffmpeg_with_progress(
                &ffmpeg,
                &args,
                None,
                &job_id,
                &user_source,
                probe.duration_secs,
                None,
                0.0,
                99.0,
                &job,
                &mut progress_cb,
            )?;
            if outcome.cancelled {
                return Ok(cancelled_result(
                    job_id,
                    user_source,
                    original_bytes,
                    &probe,
                    target_format,
                    cpu_encoder.to_string(),
                ));
            }
            if !outcome.success {
                return Err(format!(
                    "Video compression failed ({cpu_encoder}): {}",
                    outcome.stderr.trim()
                ));
            }
            encoder_used = cpu_encoder.to_string();
        }
    }

    progress_cb(VideoProgressEvent {
        job_id: job_id.clone(),
        source_path: user_source.clone(),
        percent: 99.5,
        out_time_secs: probe.duration_secs,
        duration_secs: probe.duration_secs,
        speed: None,
        pass: None,
        stage: "finalising".to_string(),
    });

    let cancelled = || {
        cancelled_result(
            job_id.clone(),
            user_source.clone(),
            original_bytes,
            &probe,
            target_format.clone(),
            encoder_used.clone(),
        )
    };
    if job.is_cancelled() {
        return Ok(cancelled());
    }

    let output_bytes = fs::metadata(&temp_output)
        .map_err(|error| format!("Compressed video output missing: {error}"))?
        .len();

    let is_ordinary_compression = request.format.trim().eq_ignore_ascii_case("keep")
        && target_format == source_ext
        && eff_max_w == 0
        && eff_max_h == 0
        && eff_scale >= 100.0
        && eff_max_fps <= 0.0
        && (!probe.has_audio || audio_mode == "keep")
        && !request.strip_metadata
        && target_size_mb <= 0.0;

    if request.prevent_larger && is_ordinary_compression && output_bytes >= original_bytes {
        // Discard larger temp file and keep original (or copy original into fixed-folder).
        let export_mode_norm = request.export_mode.trim().to_ascii_lowercase();
        let kept_thumbnail = if generate_thumbnail {
            extract_thumbnail_data_url(&ffmpeg, &canonical_source, probe.duration_secs, Some(&job))
        } else {
            None
        };
        if job.is_cancelled() {
            return Ok(cancelled());
        }
        let final_kept_output = if export_mode_norm == "fixed-folder" {
            drop(temp_guard);
            let copy_seq = NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let copy_tmp = dest_dir.join(format!(
                ".piclite-tmp-{}-{copy_seq}.{target_format}",
                std::process::id()
            ));
            let mut copy_guard = TempPathGuard::file(copy_tmp.clone());
            fs::copy(&canonical_source, &copy_tmp)
                .map_err(|error| format!("Failed copying original video to output folder: {error}"))?;
            if job.is_cancelled() {
                return Ok(cancelled());
            }
            on_before_place(&final_output);
            move_file_atomic_or_copy(&copy_tmp, &final_output, false)?;
            let _ = copy_guard.disarm();
            let canonical_out = fs::canonicalize(&final_output).unwrap_or(final_output);
            user_facing_path(&canonical_out)
        } else {
            drop(temp_guard);
            user_source.clone()
        };
        progress_cb(VideoProgressEvent {
            job_id: job_id.clone(),
            source_path: user_source.clone(),
            percent: 100.0,
            out_time_secs: probe.duration_secs,
            duration_secs: probe.duration_secs,
            speed: None,
            pass: None,
            stage: "finalising".to_string(),
        });
        return Ok(VideoCompressResult {
            job_id,
            source: user_source,
            output: Some(final_kept_output),
            original_bytes,
            output_bytes: original_bytes,
            width: probe.width,
            height: probe.height,
            duration_secs: probe.duration_secs,
            format: target_format,
            encoder_used,
            kept_original: true,
            cancelled: false,
            thumbnail_data_url: kept_thumbnail,
            error: None,
        });
    }

    // Extract thumbnail from the temp file BEFORE placing the final output so
    // folder watchers never observe a race between rename and output registration.
    let output_thumbnail = if generate_thumbnail {
        let thumb_source = if target_format == "gif" {
            canonical_source.as_path()
        } else {
            temp_output.as_path()
        };
        extract_thumbnail_data_url(&ffmpeg, thumb_source, probe.duration_secs, Some(&job))
            .or_else(|| {
                extract_thumbnail_data_url(
                    &ffmpeg,
                    &canonical_source,
                    probe.duration_secs,
                    Some(&job),
                )
            })
    } else {
        None
    };

    if job.is_cancelled() {
        return Ok(cancelled());
    }
    on_before_place(&final_output);
    move_file_atomic_or_copy(&temp_output, &final_output, overwrite_existing)?;
    let _ = temp_guard.disarm();

    let canonical_output = fs::canonicalize(&final_output).unwrap_or(final_output);

    progress_cb(VideoProgressEvent {
        job_id: job_id.clone(),
        source_path: user_source.clone(),
        percent: 100.0,
        out_time_secs: probe.duration_secs,
        duration_secs: probe.duration_secs,
        speed: None,
        pass: None,
        stage: "finalising".to_string(),
    });

    Ok(VideoCompressResult {
        job_id,
        source: user_source,
        output: Some(user_facing_path(&canonical_output)),
        original_bytes,
        output_bytes,
        width: final_w,
        height: final_h,
        duration_secs: probe.duration_secs,
        format: target_format,
        encoder_used,
        kept_original: false,
        cancelled: false,
        thumbnail_data_url: output_thumbnail,
        error: None,
    })
}

fn cancelled_result(
    job_id: String,
    source: String,
    original_bytes: u64,
    probe: &VideoProbeResult,
    format: String,
    encoder_used: String,
) -> VideoCompressResult {
    VideoCompressResult {
        job_id,
        source,
        output: None,
        original_bytes,
        output_bytes: 0,
        width: probe.width,
        height: probe.height,
        duration_secs: probe.duration_secs,
        format,
        encoder_used,
        kept_original: false,
        cancelled: true,
        thumbnail_data_url: probe.thumbnail_data_url.clone(),
        error: None,
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCachedVideoRequest {
    pub cached_path: String,
    pub source_path: String,
    pub export_mode: String,
    #[serde(default)]
    pub export_suffix: Option<String>,
    #[serde(default)]
    pub fixed_folder: Option<String>,
    #[serde(default)]
    pub kept_original: bool,
}

#[cfg(test)]
pub fn export_cached_video_with_dir(
    request: &ExportCachedVideoRequest,
    cache_dir: Option<&Path>,
) -> Result<String, String> {
    export_cached_video_with_hook(request, cache_dir, |_| {})
}

pub fn export_cached_video_with_hook<P>(
    request: &ExportCachedVideoRequest,
    cache_dir: Option<&Path>,
    mut on_before_place: P,
) -> Result<String, String>
where
    P: FnMut(&Path),
{
    let cached = PathBuf::from(request.cached_path.trim());
    if !cached.is_file() {
        return Err("Cached video output is no longer available".to_string());
    }
    let source = PathBuf::from(request.source_path.trim());
    if !source.is_file() || !is_video_path(&source) {
        return Err("Source video file is unavailable".to_string());
    }
    let canonical_cached = fs::canonicalize(&cached).unwrap_or(cached);
    let canonical_source = fs::canonicalize(&source).unwrap_or(source);
    let expected_cache = cache_dir
        .map(Path::to_path_buf)
        .unwrap_or_else(|| env::temp_dir().join("piclite-video-cache"));
    let canonical_cache_root = fs::canonicalize(&expected_cache).unwrap_or(expected_cache);
    let from_cache = canonical_cached.starts_with(&canonical_cache_root);
    let is_kept_source = request.kept_original && canonical_cached == canonical_source;
    if !from_cache && !is_kept_source {
        return Err("Refusing to export a file outside the video cache".to_string());
    }

    let ext = canonical_cached
        .extension()
        .and_then(|v| v.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|ext| {
            matches!(
                ext.as_str(),
                "mp4" | "mov" | "mkv" | "webm" | "m4v" | "avi" | "gif"
            )
        })
        .unwrap_or_else(|| resolve_target_format("keep", &canonical_source));

    let mode = request.export_mode.trim().to_ascii_lowercase();
    if !matches!(mode.as_str(), "same-folder" | "fixed-folder" | "overwrite") {
        return Err("Unsupported video export mode".to_string());
    }
    let dest_request = VideoCompressRequest {
        job_id: String::new(),
        source_path: canonical_source.to_string_lossy().to_string(),
        mode: "balanced".to_string(),
        format: "keep".to_string(),
        quality: 75,
        target_size_mb: 0.0,
        max_width: 0,
        max_height: 0,
        scale: 100.0,
        max_fps: 0.0,
        audio_mode: "keep".to_string(),
        strip_metadata: false,
        hardware_accel: false,
        prevent_larger: false,
        export_mode: mode,
        export_suffix: request.export_suffix.clone(),
        fixed_folder: request.fixed_folder.clone(),
        custom_ffmpeg_path: None,
    };
    let (dest_dir, final_output, overwrite_existing) =
        resolve_output_destination(&dest_request, &canonical_source, &ext, cache_dir)?;
    if fs::canonicalize(&final_output).ok().as_ref() == Some(&canonical_cached) {
        return Ok(user_facing_path(&canonical_cached));
    }

    let temp_seq = NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_copy = dest_dir.join(format!(
        ".piclite-tmp-{}-{temp_seq}.{ext}",
        std::process::id()
    ));
    let mut temp_guard = TempPathGuard::file(temp_copy.clone());
    fs::copy(&canonical_cached, &temp_copy)
        .map_err(|error| format!("Failed copying cached video output: {error}"))?;
    on_before_place(&final_output);
    move_file_atomic_or_copy(&temp_copy, &final_output, overwrite_existing)?;
    let _ = temp_guard.disarm();

    let canonical_output = fs::canonicalize(&final_output).unwrap_or(final_output);
    Ok(user_facing_path(&canonical_output))
}

pub fn delete_cached_video(cached_path: &Path, cache_dir: Option<&Path>) -> bool {
    if !cached_path.is_file() {
        return false;
    }
    let expected_cache = cache_dir
        .map(Path::to_path_buf)
        .unwrap_or_else(|| env::temp_dir().join("piclite-video-cache"));
    let Ok(canonical_cache) = fs::canonicalize(&expected_cache) else {
        return false;
    };
    let Ok(canonical_target) = fs::canonicalize(cached_path) else {
        return false;
    };
    if !canonical_target.starts_with(&canonical_cache) {
        return false;
    }
    fs::remove_file(&canonical_target).is_ok()
}

pub fn cleanup_video_cache(cache_dir: Option<&Path>, max_age_secs: u64) -> usize {
    let dir = cache_dir
        .map(Path::to_path_buf)
        .unwrap_or_else(|| env::temp_dir().join("piclite-video-cache"));
    let Ok(entries) = fs::read_dir(&dir) else {
        return 0;
    };
    let cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs(max_age_secs))
        .unwrap_or(UNIX_EPOCH);
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .unwrap_or(SystemTime::now());
        if modified <= cutoff && fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn test_ffmpeg_or_skip() -> Option<PathBuf> {
        if let Some(ffmpeg) = find_ffmpeg(None) {
            return Some(ffmpeg);
        }
        if env::var("PICLITE_REQUIRE_FFMPEG_TESTS").as_deref() == Ok("1") {
            panic!("PICLITE_REQUIRE_FFMPEG_TESTS=1 but FFmpeg is not installed");
        }
        eprintln!("skipping FFmpeg integration test: ffmpeg not installed on this runner");
        None
    }

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!(
            "piclite-video-test-{tag}-{}-{}",
            std::process::id(),
            NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).expect("create video test dir");
        dir
    }

    fn synthesize_test_mp4(
        ffmpeg: &Path,
        output: &Path,
        duration_secs: u32,
        size: &str,
        fps: u32,
        crf: u32,
    ) {
        let status = command_no_window(ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                &format!("testsrc=duration={duration_secs}:size={size}:rate={fps}"),
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency=440:duration={duration_secs}"),
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-crf",
                &crf.to_string(),
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-shortest",
            ])
            .arg(output)
            .status()
            .expect("spawn ffmpeg testsrc");
        assert!(status.success(), "synthesize test mp4 should succeed");
    }

    #[test]
    fn unit_helpers_cover_extensions_crf_scaling_and_time_parsing() {
        assert!(is_video_path(Path::new("clip.mp4")));
        assert!(is_video_path(Path::new("CLIP.MOV")));
        assert!(is_video_path(Path::new("movie.mkv")));
        assert!(is_video_path(Path::new("demo.webm")));
        assert!(is_video_path(Path::new("apple.m4v")));
        assert!(is_video_path(Path::new("legacy.avi")));
        assert!(!is_video_path(Path::new("photo.png")));
        assert!(!is_video_path(Path::new("anim.gif")));
        assert!(is_internal_temp_file(Path::new("/tmp/.piclite-tmp-123-1.mp4")));
        assert!(is_internal_temp_file(Path::new("/tmp/.piclite-bak-123-1-clip.mp4")));
        assert!(!is_internal_temp_file(Path::new("/tmp/clip.mp4")));

        assert_eq!(manual_quality_to_crf(1), 42);
        assert_eq!(manual_quality_to_crf(100), 16);
        assert!(manual_quality_to_crf(75) < manual_quality_to_crf(50));
        assert!(manual_quality_to_crf(50) < manual_quality_to_crf(20));

        // Even rounding for yuv420p
        assert_eq!(compute_target_dimensions(321, 241, 100.0, 0, 0), (320, 240));
        assert_eq!(compute_target_dimensions(1920, 1080, 50.0, 0, 0), (960, 540));
        assert_eq!(compute_target_dimensions(1920, 1080, 100.0, 1280, 0), (1280, 720));
        assert_eq!(compute_target_dimensions(1080, 1920, 100.0, 1280, 1280), (720, 1280));

        assert_eq!(resolve_target_format("keep", Path::new("a.mov")), "mov");
        assert_eq!(resolve_target_format("keep", Path::new("a.webm")), "webm");
        assert_eq!(resolve_target_format("keep", Path::new("a.avi")), "mp4");
        assert_eq!(resolve_target_format("keep", Path::new("a.mkv")), "mp4");
        assert_eq!(resolve_target_format("gif", Path::new("a.mp4")), "gif");

        assert!((parse_fraction("30000/1001") - 29.97).abs() < 0.01);
        assert_eq!(parse_fraction("0/0"), 0.0);
        assert!((parse_out_time_str("00:01:02.500000").unwrap() - 62.5).abs() < 1e-6);
    }

    #[test]
    fn ffmpeg_status_and_probe_video_work_on_synthesized_mp4() {
        let Some(_ffmpeg) = test_ffmpeg_or_skip() else {
            return;
        };
        let status = get_ffmpeg_status(None, None);
        assert!(
            status.available,
            "FFmpeg should be available in test environment: {:?}",
            status.error
        );
        assert!(status.ffmpeg_path.is_some());
        assert!(status.ffprobe_path.is_some());
        assert!(status.version.is_some());

        let ffmpeg = PathBuf::from(status.ffmpeg_path.unwrap());
        let dir = make_temp_test_dir("probe");
        let sample = dir.join("sample.mp4");
        synthesize_test_mp4(&ffmpeg, &sample, 2, "320x240", 24, 10);

        let probed = probe_video(&sample, None).expect("probe_video should succeed");
        assert_eq!(probed.width, 320);
        assert_eq!(probed.height, 240);
        assert!(probed.duration_secs >= 1.8 && probed.duration_secs <= 2.3);
        assert!((probed.fps - 24.0).abs() < 0.5);
        assert_eq!(probed.video_codec, "h264");
        assert!(probed.has_audio);
        assert_eq!(probed.audio_codec.as_deref(), Some("aac"));
        assert!(probed.size_bytes > 0);
        assert!(
            probed
                .thumbnail_data_url
                .as_deref()
                .is_some_and(|url| url.starts_with("data:image/jpeg;base64,")),
            "probe_video must return JPEG data URL thumbnail"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn compress_video_balanced_target_size_webm_gif_and_prevent_larger() {
        let Some(ffmpeg) = test_ffmpeg_or_skip() else {
            return;
        };
        let dir = make_temp_test_dir("compress");
        let source = dir.join("input.mp4");
        // Low CRF source (large) so balanced compression shrinks it cleanly.
        synthesize_test_mp4(&ffmpeg, &source, 2, "320x240", 24, 6);
        let registry = Arc::new(VideoJobRegistry::default());

        // 1. Balanced MP4 compression with live progress events
        let mut stages = Vec::new();
        let balanced_req = VideoCompressRequest {
            job_id: "test-balanced".to_string(),
            source_path: source.to_string_lossy().to_string(),
            mode: "balanced".to_string(),
            format: "mp4".to_string(),
            quality: 75,
            target_size_mb: 0.0,
            max_width: 0,
            max_height: 0,
            scale: 100.0,
            max_fps: 0.0,
            audio_mode: "compress".to_string(),
            strip_metadata: true,
            hardware_accel: true,
            prevent_larger: false,
            export_mode: "same-folder".to_string(),
            export_suffix: Some("-balanced".to_string()),
            fixed_folder: None,
            custom_ffmpeg_path: None,
        };
        let balanced_res = compress_video(
            balanced_req,
            |ev| stages.push(ev.stage),
            registry.clone(),
        )
        .expect("balanced compression should succeed");
        assert!(!balanced_res.cancelled);
        assert!(!balanced_res.kept_original);
        assert_eq!(balanced_res.format, "mp4");
        assert_eq!((balanced_res.width, balanced_res.height), (320, 240));
        assert!(balanced_res.output_bytes > 0);
        assert!(
            balanced_res.output_bytes < balanced_res.original_bytes,
            "balanced output {} should be smaller than CRF 6 source {}",
            balanced_res.output_bytes,
            balanced_res.original_bytes
        );
        assert!(stages.iter().any(|s| s == "probing"));
        assert!(stages.iter().any(|s| s == "finalising"));
        assert!(Path::new(balanced_res.output.as_deref().unwrap()).is_file());

        // 2. 2-pass targetSizeMb compression
        let mut passes_seen = HashSet::new();
        let target_req = VideoCompressRequest {
            job_id: "test-target".to_string(),
            source_path: source.to_string_lossy().to_string(),
            mode: "balanced".to_string(),
            format: "mp4".to_string(),
            quality: 75,
            target_size_mb: 0.12,
            max_width: 0,
            max_height: 0,
            scale: 100.0,
            max_fps: 0.0,
            audio_mode: "mute".to_string(),
            strip_metadata: true,
            hardware_accel: false,
            prevent_larger: false,
            export_mode: "same-folder".to_string(),
            export_suffix: Some("-target".to_string()),
            fixed_folder: None,
            custom_ffmpeg_path: None,
        };
        let target_res = compress_video(
            target_req,
            |ev| {
                if let Some(p) = ev.pass {
                    passes_seen.insert(p);
                }
            },
            registry.clone(),
        )
        .expect("2-pass target size compression should succeed");
        assert!(!target_res.cancelled);
        assert!(target_res.output_bytes > 0);
        assert!(
            target_res.output_bytes < 220 * 1024,
            "2-pass output {} should stay near 0.12MB budget",
            target_res.output_bytes
        );
        assert!(passes_seen.contains(&1) || passes_seen.contains(&2));

        // 3. WebM conversion (VP9 + Opus)
        let webm_req = VideoCompressRequest {
            job_id: "test-webm".to_string(),
            source_path: source.to_string_lossy().to_string(),
            mode: "balanced".to_string(),
            format: "webm".to_string(),
            quality: 70,
            target_size_mb: 0.0,
            max_width: 160,
            max_height: 0,
            scale: 100.0,
            max_fps: 15.0,
            audio_mode: "compress".to_string(),
            strip_metadata: true,
            hardware_accel: false,
            prevent_larger: false,
            export_mode: "fixed-folder".to_string(),
            export_suffix: Some("-web".to_string()),
            fixed_folder: Some(dir.join("out").to_string_lossy().to_string()),
            custom_ffmpeg_path: None,
        };
        let webm_res = compress_video(webm_req, |_| {}, registry.clone())
            .expect("WebM conversion should succeed");
        assert_eq!(webm_res.format, "webm");
        assert_eq!(webm_res.encoder_used, "libvpx-vp9");
        assert_eq!((webm_res.width, webm_res.height), (160, 120));
        let webm_probe = probe_video(Path::new(webm_res.output.as_deref().unwrap()), None)
            .expect("probe WebM output");
        assert_eq!(webm_probe.video_codec, "vp9");
        assert_eq!(webm_probe.audio_codec.as_deref(), Some("opus"));

        // 3b. 2-pass WebM targetSizeMb (verifies `-f null` pass 1 with libvpx-vp9)
        let webm_2pass_req = VideoCompressRequest {
            job_id: "test-webm-2pass".to_string(),
            source_path: source.to_string_lossy().to_string(),
            mode: "balanced".to_string(),
            format: "webm".to_string(),
            quality: 70,
            target_size_mb: 0.12,
            max_width: 160,
            max_height: 0,
            scale: 100.0,
            max_fps: 15.0,
            audio_mode: "mute".to_string(),
            strip_metadata: true,
            hardware_accel: false,
            prevent_larger: false,
            export_mode: "same-folder".to_string(),
            export_suffix: Some("-web2p".to_string()),
            fixed_folder: None,
            custom_ffmpeg_path: None,
        };
        let webm_2pass_res = compress_video(webm_2pass_req, |_| {}, registry.clone())
            .expect("2-pass WebM target size should succeed with -f null pass 1");
        assert_eq!(webm_2pass_res.format, "webm");
        assert_eq!(webm_2pass_res.encoder_used, "libvpx-vp9");
        assert!(webm_2pass_res.output_bytes > 0);

        // 4. GIF conversion (2-step palettegen + paletteuse)
        let gif_req = VideoCompressRequest {
            job_id: "test-gif".to_string(),
            source_path: source.to_string_lossy().to_string(),
            mode: "balanced".to_string(),
            format: "gif".to_string(),
            quality: 75,
            target_size_mb: 0.0,
            max_width: 160,
            max_height: 0,
            scale: 100.0,
            max_fps: 10.0,
            audio_mode: "mute".to_string(),
            strip_metadata: true,
            hardware_accel: false,
            prevent_larger: false,
            export_mode: "cache".to_string(),
            export_suffix: None,
            fixed_folder: None,
            custom_ffmpeg_path: None,
        };
        let gif_res = compress_video_with_dirs(
            gif_req,
            |_| {},
            registry.clone(),
            None,
            Some(&dir.join("cache")),
        )
        .expect("GIF conversion should succeed");
        assert_eq!(gif_res.format, "gif");
        assert_eq!(gif_res.encoder_used, "gif");
        let gif_bytes = fs::read(gif_res.output.as_deref().unwrap()).expect("read gif output");
        assert!(gif_bytes.starts_with(b"GIF89a") || gif_bytes.starts_with(b"GIF87a"));

        // 5. preventLarger on an already ultra-compressed CRF 45 video when requesting lossless (CRF 20)
        let tiny_source = dir.join("already-tiny.mp4");
        synthesize_test_mp4(&ffmpeg, &tiny_source, 2, "320x240", 24, 48);
        let prevent_req = VideoCompressRequest {
            job_id: "test-prevent-larger".to_string(),
            source_path: tiny_source.to_string_lossy().to_string(),
            mode: "lossless".to_string(),
            format: "keep".to_string(),
            quality: 100,
            target_size_mb: 0.0,
            max_width: 0,
            max_height: 0,
            scale: 100.0,
            max_fps: 0.0,
            audio_mode: "keep".to_string(),
            strip_metadata: false,
            hardware_accel: false,
            prevent_larger: true,
            export_mode: "same-folder".to_string(),
            export_suffix: Some("-should-not-exist".to_string()),
            fixed_folder: None,
            custom_ffmpeg_path: None,
        };
        let prevent_res = compress_video(prevent_req, |_| {}, registry.clone())
            .expect("preventLarger compression should succeed");
        assert!(
            prevent_res.kept_original,
            "re-encoding CRF 48 as lossless CRF 20 should trigger preventLarger"
        );
        assert_eq!(prevent_res.output_bytes, prevent_res.original_bytes);
        assert_eq!(prevent_res.output.as_deref(), Some(prevent_res.source.as_str()));
        assert!(!dir.join("already-tiny-should-not-exist.mp4").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_video_job_terminates_running_ffmpeg_and_cleans_temp_files() {
        let Some(ffmpeg) = test_ffmpeg_or_skip() else {
            return;
        };
        let dir = make_temp_test_dir("cancel");
        let source = dir.join("slow.mp4");
        // Generate an 8s 640x480 clip, then transcode to VP9 (slow enough to cancel reliably mid-flight).
        synthesize_test_mp4(&ffmpeg, &source, 8, "640x480", 30, 18);

        let registry = Arc::new(VideoJobRegistry::default());
        assert!(!registry.cancel("nonexistent-job"));

        let (tx, rx) = mpsc::channel::<()>();
        let worker_registry = registry.clone();
        let req = VideoCompressRequest {
            job_id: "job-cancel-me".to_string(),
            source_path: source.to_string_lossy().to_string(),
            mode: "lossless".to_string(),
            format: "webm".to_string(),
            quality: 90,
            target_size_mb: 0.0,
            max_width: 0,
            max_height: 0,
            scale: 100.0,
            max_fps: 0.0,
            audio_mode: "compress".to_string(),
            strip_metadata: true,
            hardware_accel: false,
            prevent_larger: false,
            export_mode: "same-folder".to_string(),
            export_suffix: Some("-cancelled".to_string()),
            fixed_folder: None,
            custom_ffmpeg_path: None,
        };

        let final_request = VideoCompressRequest {
            job_id: "cancel-at-finalisation".into(),
            mode: "manual".into(),
            quality: 50,
            format: "mp4".into(),
            export_suffix: Some("-cancel-final".into()),
            ..req.clone()
        };
        let handle = thread::spawn(move || {
            let mut notified = false;
            compress_video(
                req,
                move |ev| {
                    if !notified && ev.stage == "encoding" {
                        notified = true;
                        let _ = tx.send(());
                    }
                },
                worker_registry,
            )
        });

        // Wait up to 10s for encoding to begin, then cancel.
        let _ = rx.recv_timeout(Duration::from_secs(10));
        let cancelled = registry.cancel("job-cancel-me");
        let res = handle
            .join()
            .expect("worker thread join")
            .expect("cancelled job returns Ok(VideoCompressResult)");

        assert!(cancelled, "cancel should find and kill the active job");
        assert!(res.cancelled, "result.cancelled must be true");
        assert!(res.output.is_none());

        // Ensure no stray .piclite-tmp-* files remain in dir.
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .contains(".piclite-tmp-")
            })
            .collect();
        assert!(leftovers.is_empty(), "temp files must be cleaned up on cancel");

        let registry_for_callback = registry.clone();
        let finalising = compress_video(
            final_request,
            move |event| {
                if event.stage == "finalising" {
                    assert!(registry_for_callback.cancel(&event.job_id));
                }
            },
            registry,
        )
        .expect("late cancellation returns a result");
        assert!(finalising.cancelled);
        assert!(finalising.output.is_none());
        assert!(!dir.join("slow-cancel-final.mp4").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn smaller_mode_overwrite_custom_path_and_camel_case_contract() {
        // Invalid explicit custom path must report unavailable with error.
        let missing = get_ffmpeg_status(Some(r"C:\nonexistent-piclite-ffmpeg-dir\ffmpeg.exe"), None);
        assert!(!missing.available);
        assert!(missing.error.is_some());

        // Verify exact camelCase JSON contract on all shared structs.
        let status_json = serde_json::to_value(&missing).unwrap();
        assert!(status_json.get("available").is_some());
        assert!(status_json.get("hwEncoders").is_some());

        let progress_json = serde_json::to_value(VideoProgressEvent {
            job_id: "j1".into(),
            source_path: "/tmp/a.mp4".into(),
            percent: 42.5,
            out_time_secs: 1.5,
            duration_secs: 3.5,
            speed: Some("2.1x".into()),
            pass: Some(1),
            stage: "encoding".into(),
        })
        .unwrap();
        for key in [
            "jobId",
            "sourcePath",
            "percent",
            "outTimeSecs",
            "durationSecs",
            "speed",
            "pass",
            "stage",
        ] {
            assert!(progress_json.get(key).is_some(), "missing key {key}");
        }

        let req_parsed: VideoCompressRequest = serde_json::from_value(serde_json::json!({
            "jobId": "j2",
            "sourcePath": "/tmp/a.mp4",
            "mode": "smaller",
            "format": "keep",
            "quality": 75,
            "targetSizeMb": 0,
            "maxWidth": 0,
            "maxHeight": 0,
            "scale": 100,
            "maxFps": 0,
            "audioMode": "compress",
            "stripMetadata": true,
            "hardwareAccel": true,
            "preventLarger": true,
            "exportMode": "same-folder",
            "exportSuffix": "-piclite"
        }))
        .unwrap();
        assert_eq!(req_parsed.job_id, "j2");
        assert_eq!(req_parsed.mode, "smaller");

        let Some(ffmpeg) = test_ffmpeg_or_skip() else {
            return;
        };
        let dir = make_temp_test_dir("smaller-overwrite");
        let source = dir.join("hd.mp4");
        synthesize_test_mp4(&ffmpeg, &source, 1, "1440x810", 60, 10);
        let original_size = fs::metadata(&source).unwrap().len();
        let registry = Arc::new(VideoJobRegistry::default());

        // Smaller mode should cap 1440x810@60fps down to <=1280 width and <=30fps, and overwrite cleanly.
        let res = compress_video(
            VideoCompressRequest {
                job_id: "test-smaller-overwrite".into(),
                source_path: source.to_string_lossy().to_string(),
                mode: "smaller".into(),
                format: "keep".into(),
                quality: 75,
                target_size_mb: 0.0,
                max_width: 0,
                max_height: 0,
                scale: 100.0,
                max_fps: 0.0,
                audio_mode: "compress".into(),
                strip_metadata: true,
                hardware_accel: true,
                prevent_larger: false,
                export_mode: "overwrite".into(),
                export_suffix: None,
                fixed_folder: None,
                custom_ffmpeg_path: None,
            },
            |_| {},
            registry,
        )
        .expect("smaller overwrite should succeed");

        assert!(!res.cancelled);
        assert!(res.width <= 1280 && res.width % 2 == 0);
        assert!(res.height % 2 == 0);
        assert!(res.output_bytes < original_size);
        let overwritten_probe = probe_video(&source, None).expect("probe overwritten file");
        assert_eq!(overwritten_probe.width, res.width);
        assert!(overwritten_probe.fps <= 30.5);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_cached_video_places_cache_without_reencode_and_rejects_outside_paths() {
        let dir = make_temp_test_dir("export-cache");
        let cache = dir.join("video-cache");
        let fixed = dir.join("exported");
        fs::create_dir_all(&cache).unwrap();
        let source = dir.join("clip.mp4");
        let cached = cache.join("clip-123.mp4");
        let outside = dir.join("other.mp4");
        fs::write(&source, b"original-video-bytes").unwrap();
        fs::write(&cached, b"compressed-bytes").unwrap();
        fs::write(&outside, b"outside-bytes").unwrap();

        let same_out = export_cached_video_with_dir(
            &ExportCachedVideoRequest {
                cached_path: cached.to_string_lossy().to_string(),
                source_path: source.to_string_lossy().to_string(),
                export_mode: "same-folder".into(),
                export_suffix: Some("-small".into()),
                fixed_folder: None,
                kept_original: false,
            },
            Some(&cache),
        )
        .expect("same-folder export from cache");
        assert!(same_out.ends_with("clip-small.mp4"), "{same_out}");
        assert_eq!(fs::read(&same_out).unwrap(), b"compressed-bytes");
        assert!(cached.exists(), "cache file should remain intact");

        let fixed_out = export_cached_video_with_dir(
            &ExportCachedVideoRequest {
                cached_path: cached.to_string_lossy().to_string(),
                source_path: source.to_string_lossy().to_string(),
                export_mode: "fixed-folder".into(),
                export_suffix: Some("-piclite".into()),
                fixed_folder: Some(fixed.to_string_lossy().to_string()),
                kept_original: false,
            },
            Some(&cache),
        )
        .expect("fixed-folder export from cache");
        assert_eq!(fs::read(&fixed_out).unwrap(), b"compressed-bytes");

        let rejected = export_cached_video_with_dir(
            &ExportCachedVideoRequest {
                cached_path: outside.to_string_lossy().to_string(),
                source_path: source.to_string_lossy().to_string(),
                export_mode: "same-folder".into(),
                export_suffix: None,
                fixed_folder: None,
                kept_original: false,
            },
            Some(&cache),
        );
        assert!(rejected.is_err(), "paths outside cache must be rejected");

        let overwritten = export_cached_video_with_dir(
            &ExportCachedVideoRequest {
                cached_path: cached.to_string_lossy().to_string(),
                source_path: source.to_string_lossy().to_string(),
                export_mode: "overwrite".into(),
                export_suffix: None,
                fixed_folder: None,
                kept_original: false,
            },
            Some(&cache),
        )
        .expect("overwrite export from cache");
        assert_eq!(fs::read(&overwritten).unwrap(), b"compressed-bytes");
        assert_eq!(fs::read(&source).unwrap(), b"compressed-bytes");

        assert!(delete_cached_video(&cached, Some(&cache)));
        assert!(!cached.exists());
        assert!(
            !delete_cached_video(&outside, Some(&cache)),
            "must never delete files outside cache dir"
        );
        assert!(outside.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn webm_surround_audio_downmixes_and_prevent_larger_copies_to_fixed_folder() {
        let Some(ffmpeg) = test_ffmpeg_or_skip() else {
            return;
        };
        let dir = make_temp_test_dir("surround-fixed");
        let source = dir.join("surround.mp4");
        let status = command_no_window(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=1:size=320x240:rate=15",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=channel_layout=5.1(side):sample_rate=48000:d=1",
                "-c:v",
                "libx264",
                "-crf",
                "42",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "64k",
                "-metadata",
                "comment=PicLite regression fixture",
                "-shortest",
            ])
            .arg(&source)
            .status()
            .expect("synthesize 5.1(side) sample");
        assert!(status.success(), "5.1(side) sample synthesis failed");

        let registry = Arc::new(VideoJobRegistry::default());
        let webm_res = compress_video(
            VideoCompressRequest {
                job_id: "test-webm-51".into(),
                source_path: source.to_string_lossy().to_string(),
                mode: "balanced".into(),
                format: "webm".into(),
                quality: 75,
                target_size_mb: 0.0,
                max_width: 0,
                max_height: 0,
                scale: 100.0,
                max_fps: 0.0,
                audio_mode: "compress".into(),
                strip_metadata: true,
                hardware_accel: false,
                prevent_larger: false,
                export_mode: "same-folder".into(),
                export_suffix: Some("-webm".into()),
                fixed_folder: None,
                custom_ffmpeg_path: None,
            },
            |_| {},
            registry.clone(),
        )
        .expect("5.1(side) to WebM Opus must succeed");
        assert!(webm_res.output.as_deref().is_some_and(|p| p.ends_with(".webm")));

        // Verify preventLarger + fixed-folder writes the original file into fixed_folder.
        let fixed_dir = dir.join("out");
        let mut pre_registered = Vec::new();
        let keep_request = VideoCompressRequest {
            job_id: "test-fixed-kept".into(),
            source_path: source.to_string_lossy().to_string(),
            mode: "lossless".into(),
            format: "keep".into(),
            quality: 95,
            target_size_mb: 0.0,
            max_width: 0,
            max_height: 0,
            scale: 100.0,
            max_fps: 0.0,
            audio_mode: "keep".into(),
            strip_metadata: false,
            hardware_accel: false,
            prevent_larger: true,
            export_mode: "fixed-folder".into(),
            export_suffix: Some("-out".into()),
            fixed_folder: Some(fixed_dir.to_string_lossy().to_string()),
            custom_ffmpeg_path: None,
        };
        let kept_res = compress_video_with_options(
            keep_request.clone(),
            |_| {},
            registry.clone(),
            None,
            None,
            false,
            |path| pre_registered.push(path.to_path_buf()),
        )
        .expect("fixed-folder preventLarger must succeed");
        assert!(kept_res.kept_original);
        assert!(kept_res.thumbnail_data_url.is_none(), "generate_thumbnail=false skips thumbnail");
        assert_eq!(pre_registered.len(), 1, "on_before_place must fire before placement");
        let out_path = PathBuf::from(kept_res.output.expect("fixed-folder output path"));
        assert_eq!(
            fs::canonicalize(out_path.parent().unwrap()).unwrap(),
            fs::canonicalize(&fixed_dir).unwrap()
        );
        assert_eq!(fs::read(&out_path).unwrap(), fs::read(&source).unwrap());

        let stripped = compress_video(
            VideoCompressRequest {
                job_id: "test-fixed-strip-metadata".into(),
                export_suffix: Some("-stripped".into()),
                strip_metadata: true,
                ..keep_request
            },
            |_| {},
            registry,
        )
        .expect("metadata removal must keep the encoded result");
        assert!(!stripped.kept_original);
        assert!(stripped.output_bytes >= stripped.original_bytes);
        let ffprobe = find_ffprobe_with_app_data(None, None).unwrap();
        let read_comment = |path: &Path| {
            let output = command_no_window(&ffprobe)
                .args(["-v", "error", "-show_entries", "format_tags=comment", "-of", "csv=p=0"])
                .arg(path)
                .output()
                .unwrap();
            assert!(output.status.success());
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        assert_eq!(read_comment(&source), "PicLite regression fixture");
        assert!(read_comment(Path::new(&stripped.output.unwrap())).is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ffmpeg_version_fps_mode_detection_handles_legacy_and_modern_builds() {
        assert!(!ffmpeg_supports_fps_mode(Some(
            "ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright (c) 2000-2021"
        )));
        assert!(!ffmpeg_supports_fps_mode(Some("ffmpeg version 5.0.1")));
        assert!(ffmpeg_supports_fps_mode(Some("ffmpeg version 5.1")));
        assert!(ffmpeg_supports_fps_mode(Some("ffmpeg version n6.1.1-4-g1234")));
        assert!(ffmpeg_supports_fps_mode(Some("ffmpeg version 9.0.2")));
        assert!(ffmpeg_supports_fps_mode(Some("ffmpeg version N-118000-gabcdef")));
        assert!(ffmpeg_supports_fps_mode(None));
    }
}
