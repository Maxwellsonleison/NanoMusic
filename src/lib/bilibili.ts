import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { isTauriRuntime } from "./nativeDialog";

// ────────────────────────────────────────────────────────────
// Bilibili 下载功能 · 前端接口层
//
// 后端（Tauri / Rust）待实现的命令：
//   resolve_bilibili_video   { input }                 -> BilibiliVideoInfo
//   start_bilibili_download  { task, settings }        -> ()
//   pause_bilibili_download  { id }                    -> ()
//   resume_bilibili_download { id }                    -> ()
//   cancel_bilibili_download { id }                    -> ()
//   list_bilibili_downloads  ()                        -> BilibiliDownloadTask[]
//   reveal_bilibili_download { path }                  -> ()  在文件管理器中定位文件
// 进度推送事件（listen）：
//   "bilibili-download-progress"  payload: BilibiliDownloadProgressEvent
//
// 在非 Tauri 环境（浏览器 dev）下自动切换到内置 Mock：
// 模拟链接解析与下载进度，方便前端 UI 预览，不产生真实文件。
// ────────────────────────────────────────────────────────────

export type BilibiliVideoPage = {
  cid: number;
  page: number; // 分 P 序号，从 1 开始
  title: string; // 分 P 标题
  duration: number; // 秒
};

export type BilibiliVideoInfo = {
  bvid: string;
  aid: number;
  title: string;
  artist: string; // UP 主昵称
  coverUrl: string;
  duration: number; // 总时长（秒）
  pages: BilibiliVideoPage[];
};

export type BilibiliAudioQuality = "64k" | "128k" | "192k" | "320k" | "flac";
export type BilibiliDownloadFormat = "m4a" | "mp3";
export type BilibiliDownloadStatus = "queued" | "downloading" | "paused" | "completed" | "failed" | "canceled";

export type BilibiliDownloadTask = {
  id: string; // 前端生成（crypto.randomUUID），后端按 id 推送进度
  bvid: string;
  cid: number;
  page: number;
  title: string;
  artist: string;
  coverUrl?: string;
  duration: number;
  quality: BilibiliAudioQuality;
  format: BilibiliDownloadFormat;
  status: BilibiliDownloadStatus;
  progress: number; // 0 - 1
  speedBps: number; // 字节 / 秒
  downloadedBytes: number;
  totalBytes?: number;
  savedPath?: string;
  error?: string;
  createdAtMs: number;
};

export type BilibiliDownloadSettings = {
  directory: string; // 空字符串 = 使用系统默认下载目录
  maxConcurrent: number;
  fileNameTemplate: string; // 支持 {title} {artist} {page}
  embedTags: boolean; // 下载完成后嵌入封面与标签
};

export type BilibiliDownloadProgressEvent = {
  id: string;
  status: BilibiliDownloadStatus;
  progress: number;
  speedBps: number;
  downloadedBytes: number;
  totalBytes?: number;
  savedPath?: string;
  error?: string;
};

export type BilibiliDownloadHistoryEntry = {
  id: string;
  title: string;
  artist: string;
  quality: BilibiliAudioQuality;
  format: BilibiliDownloadFormat;
  savedPath?: string;
  completedAtMs: number;
};

export function isBilibiliBackendMock() {
  return !isTauriRuntime();
}

export async function resolveBilibiliVideo(input: string): Promise<BilibiliVideoInfo> {
  if (isBilibiliBackendMock()) return mockResolve(input);
  return invoke<BilibiliVideoInfo>("resolve_bilibili_video", { input });
}

export async function chooseBilibiliDownloadDirectory(title?: string) {
  const selected = await open({ multiple: false, directory: true, title });
  return !selected || Array.isArray(selected) ? undefined : selected;
}

export async function startBilibiliDownload(task: BilibiliDownloadTask, settings: BilibiliDownloadSettings): Promise<void> {
  if (isBilibiliBackendMock()) return mockStart(task, settings);
  return invoke("start_bilibili_download", { task, settings });
}

export async function pauseBilibiliDownload(id: string): Promise<void> {
  if (isBilibiliBackendMock()) return mockPause(id);
  return invoke("pause_bilibili_download", { id });
}

export async function resumeBilibiliDownload(id: string): Promise<void> {
  if (isBilibiliBackendMock()) return mockResume(id);
  return invoke("resume_bilibili_download", { id });
}

export async function cancelBilibiliDownload(id: string): Promise<void> {
  if (isBilibiliBackendMock()) return mockCancel(id);
  return invoke("cancel_bilibili_download", { id });
}

export async function retryBilibiliDownload(id: string): Promise<void> {
  if (isBilibiliBackendMock()) return mockRetry(id);
  return invoke("retry_bilibili_download", { id });
}

export async function listBilibiliDownloads(): Promise<BilibiliDownloadTask[]> {
  if (isBilibiliBackendMock()) return [...mockTasks.values()].map((runtime) => ({ ...runtime.task }));
  return invoke<BilibiliDownloadTask[]>("list_bilibili_downloads");
}

export async function revealBilibiliDownload(path: string): Promise<void> {
  if (isBilibiliBackendMock()) throw new Error("preview");
  return invoke("reveal_bilibili_download", { path });
}

export async function onBilibiliDownloadProgress(handler: (event: BilibiliDownloadProgressEvent) => void): Promise<() => void> {
  if (isBilibiliBackendMock()) {
    mockListeners.add(handler);
    return () => { mockListeners.delete(handler); };
  }
  const unlisten = await listen<BilibiliDownloadProgressEvent>("bilibili-download-progress", (event) => handler(event.payload));
  return unlisten;
}

// ── 浏览器预览 Mock ─────────────────────────────────────────

const QUALITY_BITRATE: Record<BilibiliAudioQuality, number> = {
  "64k": 64_000,
  "128k": 128_000,
  "192k": 192_000,
  "320k": 320_000,
  flac: 900_000,
};

const MOCK_TITLES = [
  "【官方 MV】夜航星 (Night Voyager)",
  "【钢琴】River Flows in You 翻弹",
  "【原创曲】星尘轨迹 Stardust Trajectory",
  "【翻唱】起风了 · 治愈系女声",
];

type MockRuntime = { task: BilibiliDownloadTask; settings: BilibiliDownloadSettings; timer?: number };
const mockTasks = new Map<string, MockRuntime>();
const mockListeners = new Set<(event: BilibiliDownloadProgressEvent) => void>();

function emitMock(task: BilibiliDownloadTask) {
  const event: BilibiliDownloadProgressEvent = {
    id: task.id,
    status: task.status,
    progress: task.progress,
    speedBps: task.speedBps,
    downloadedBytes: task.downloadedBytes,
    totalBytes: task.totalBytes,
    savedPath: task.savedPath,
    error: task.error,
  };
  mockListeners.forEach((handler) => handler(event));
}

function sanitizeFileName(value: string) {
  return value.replace(/[\\/:*?"<>|]+/g, "_").trim() || "bilibili-audio";
}

function mockFileName(template: string, task: BilibiliDownloadTask) {
  const name = template
    .replaceAll("{title}", task.title)
    .replaceAll("{artist}", task.artist)
    .replaceAll("{page}", `P${task.page}`);
  return `${sanitizeFileName(name)}.${task.format}`;
}

function mockResolve(input: string): Promise<BilibiliVideoInfo> {
  return new Promise((resolve, reject) => {
    window.setTimeout(() => {
      if (!/bilibili\.com|b23\.tv|BV[0-9A-Za-z]+|av\d+/i.test(input)) {
        reject(new Error("invalid bilibili input"));
        return;
      }
      const bvid = input.match(/BV[0-9A-Za-z]+/)?.[0] ?? "BV1DemoMusic24";
      const seed = [...bvid].reduce((sum, char) => sum + char.charCodeAt(0), 0);
      const pageCount = seed % 3 === 0 ? 3 : seed % 3 === 1 ? 1 : 2;
      const title = MOCK_TITLES[seed % MOCK_TITLES.length];
      const pages: BilibiliVideoPage[] = Array.from({ length: pageCount }, (_, index) => ({
        cid: 100_000 + seed + index,
        page: index + 1,
        title: pageCount > 1 ? `P${index + 1} · ${["正片", "伴奏版", "Live 版"][index] ?? `版本 ${index + 1}`}` : title,
        duration: 180 + ((seed * (index + 3)) % 240),
      }));
      resolve({
        bvid,
        aid: 10_000 + (seed % 90_000),
        title,
        artist: ["井草聖一", "Vocaloid 星尘", "昼夜翻唱组", "NanoMusic Demo"][seed % 4],
        coverUrl: "",
        duration: pages.reduce((sum, page) => sum + page.duration, 0),
        pages,
      });
    }, 650);
  });
}

function mockStart(task: BilibiliDownloadTask, settings: BilibiliDownloadSettings): Promise<void> {
  const previous = mockTasks.get(task.id);
  if (previous?.timer) window.clearInterval(previous.timer);
  const bitrate = QUALITY_BITRATE[task.quality] ?? QUALITY_BITRATE["128k"];
  const totalBytes = task.totalBytes ?? Math.max(1_200_000, Math.round((task.duration || 180) * (bitrate / 8)));
  const runtime: MockRuntime = {
    settings,
    task: {
      ...task,
      status: "downloading",
      totalBytes,
      speedBps: 800_000 + Math.random() * 1_600_000,
      downloadedBytes: previous?.task.downloadedBytes ?? task.downloadedBytes ?? 0,
      error: undefined,
    },
  };
  runtime.task.progress = Math.min(runtime.task.downloadedBytes / totalBytes, 1);
  runtime.timer = window.setInterval(() => {
    const current = mockTasks.get(task.id);
    if (!current || current.task.status !== "downloading") return;
    current.task.downloadedBytes = Math.min(totalBytes, current.task.downloadedBytes + current.task.speedBps * 0.35);
    current.task.progress = Math.min(current.task.downloadedBytes / totalBytes, 1);
    if (current.task.downloadedBytes >= totalBytes) {
      window.clearInterval(current.timer);
      current.timer = undefined;
      current.task.status = "completed";
      current.task.progress = 1;
      current.task.speedBps = 0;
      current.task.savedPath = `${settings.directory || "C:/Music/NanoMusic"}/${mockFileName(settings.fileNameTemplate, current.task)}`;
    }
    emitMock(current.task);
  }, 350);
  mockTasks.set(task.id, runtime);
  emitMock(runtime.task);
  return Promise.resolve();
}

function mockPause(id: string): Promise<void> {
  const runtime = mockTasks.get(id);
  if (runtime) {
    if (runtime.timer) window.clearInterval(runtime.timer);
    runtime.timer = undefined;
    runtime.task.status = "paused";
    runtime.task.speedBps = 0;
    emitMock(runtime.task);
  }
  return Promise.resolve();
}

function mockResume(id: string): Promise<void> {
  const runtime = mockTasks.get(id);
  if (!runtime) return Promise.resolve();
  return mockStart(runtime.task, runtime.settings);
}

function mockCancel(id: string): Promise<void> {
  const runtime = mockTasks.get(id);
  if (runtime) {
    if (runtime.timer) window.clearInterval(runtime.timer);
    runtime.timer = undefined;
    runtime.task.status = "canceled";
    runtime.task.speedBps = 0;
    emitMock(runtime.task);
  }
  return Promise.resolve();
}

function mockRetry(id: string): Promise<void> {
  const runtime = mockTasks.get(id);
  if (!runtime) return Promise.resolve();
  runtime.task.downloadedBytes = 0;
  runtime.task.progress = 0;
  runtime.task.error = undefined;
  return mockStart(runtime.task, runtime.settings);
}
