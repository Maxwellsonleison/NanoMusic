# NanoMusic 方案设计（v2）

> **v2 变更摘要**
> 1. **排期调整**：SQLite 元数据、收藏标记与播放统计（次数/最近播放时间）的写入路径从阶段 E 提前到阶段 A（见 12.1 及调整说明），阶段 E 相应收窄——否则主页「最近常听 / 每日十首 / 艺术家推荐」在阶段 A–C 将长期处于空状态。
> 2. 频谱帧必须携带与 `positionMs` 对齐的时间戳（5.2），保证视觉与歌词严格同帧。
> 3. 阶段 C 增加音频焦点处理与耳机断开暂停（12.3），与交互文档第 9 章对应。
> 4. 持久化清单补充音量（9.2）。
> 5. 交互与界面细节已在 [INTERACTION_DESIGN.md](INTERACTION_DESIGN.md) v2 中固化为完整规格（视觉系统、迷你栏、手势裁决、快捷键、启动恢复等），本文档引用之。

## 1. 文档目的

本文档确定 NanoMusic 的首期技术架构、跨端媒体能力边界和迭代顺序。NanoMusic 是一个本地优先的音乐与 MV 播放器：以实时音频可视化、空间歌词和沉浸式动态主题为核心体验。

产品与技术结构以本文档为准；播放控制交互、页面信息架构、视觉语言和界面尺寸以 INTERACTION_DESIGN.md（v2）为准。

## 2. 已确认的目标

- 交付 Web、Windows 桌面和 Android 10+ 三端。
- 保留并演进现有网页 demo 的交互渲染：空间歌词、海浪网格、波形、粒子。
- 支持用户选择本地音频和歌词文件；后续扩展本地媒体库。
- 支持 LRC 歌词、歌词偏移、双语歌词和逐字歌词的演进空间。
- 后续支持 EQ、声道/平衡、混响、变速和变调。
- 后续支持本地 MV 视频播放、字幕歌词和视频特效。
- Android 端支持后台播放、通知、锁屏及蓝牙媒体控制。
- 首期不依赖云端账号或上传用户媒体；用户数据默认保留在本机。

## 3. 技术决策

| 领域 | 决策 | 说明 |
| --- | --- | --- |
| 应用容器 | Tauri 2 | Windows 安装包与 Android 应用共用前端代码；不采用 Electron。 |
| 前端 | React + TypeScript + Vite | React 管理页面与控制状态；实时渲染循环脱离 React。 |
| 3D 渲染 | Three.js | 用于空间歌词、高质量粒子和桌面端沉浸主题。 |
| 2D 渲染 | Canvas 2D | 用于海浪网格、波形和 Android 低性能降级。 |
| 桌面/Web 播放 | HTML Media Element + Web Audio API | 支持本地媒体、频谱和基础 DSP。 |
| Android 播放 | Kotlin + Jetpack Media3/ExoPlayer | 提供可靠的后台音频、系统媒体控制和视频解码。 |
| Android 桥接 | Tauri Mobile Plugin | Kotlin 插件向 TypeScript 暴露命令、状态和频谱事件。 |
| 本地数据 | SQLite（元数据/播放列表/设置/播放统计）+ 文件系统 URI | 音频、视频、封面和歌词不复制上传。 |
| 配置模型 | JSON 序列化的领域模型 | 主题、音效预设、播放状态可跨端复用。 |

### 3.1 不采用 Electron 的原因

Electron 的目标是桌面应用，不提供 Android 交付路径。选择它会导致桌面与 Android 使用两套容器和大量重复的文件访问、媒体控制、升级及安全实现。Tauri 2 能保留当前 Web 渲染资产，并支持 Android 原生插件扩展。

### 3.2 Android 的原生边界

Android 不把 WebView 音频当作长期播放方案。Media3 播放服务负责解码、后台播放、通知与媒体会话；WebView 负责应用界面、歌词与视觉效果。此边界能避免应用切后台后音频、进度或频谱中断。

原生侧同时负责音频焦点与系统事件的正确处理（永久抢占暂停、短暂抢占 duck、耳机断开暂停、焦点归还恢复播放），行为语义与交互文档第 9 章一致；系统媒体控制（通知、锁屏、蓝牙 AVRCP、Windows SMTC）与界面控件映射同一套命令语义，包括「上一首 3 秒规则」与「连续 3 首解码失败停止自动跳转」。

## 4. 系统架构

```mermaid
flowchart LR
  U["用户：文件 / 控制 / 主题"] --> UI["React UI"]
  UI --> M["MediaEngine 接口"]
  M --> W["WebAudioEngine\nWeb / Windows"]
  M --> A["Media3Engine\nAndroid Kotlin 插件"]
  W --> S["状态、播放时钟、频谱"]
  A --> S
  S --> L["Lyrics Engine"]
  S --> V["Visual Engine"]
  L --> V
  V --> T["空间歌词 / 海浪网格 / 波形 / 粒子"]
  M --> D["DSP Effect Rack"]
  D --> O["音频输出"]
  M --> VS["Video Surface Port"]
```

### 4.1 分层原则

1. UI 层不直接调用 Web Audio、Media3 或文件系统。
2. 歌词、队列、主题、音效预设属于共享领域层，不能依赖平台 API。
3. 渲染器只消费播放快照和频谱帧，不能拥有播放状态。
4. React 只处理低频 UI 状态；每帧动画由 Visual Engine 的 `requestAnimationFrame` 驱动。
5. Android 原生代码仅承载必须原生实现的能力：后台媒体、解码、系统控制、PCM/频谱和视频 Surface。

## 5. 核心领域模型

### 5.1 媒体项

```ts
type MediaKind = "audio" | "video";

type MediaItem = {
  id: string;
  kind: MediaKind;
  uri: string;
  title: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  artworkUri?: string;
  lyricDocumentId?: string;
};
```

### 5.2 播放快照与播放器接口

```ts
type PlaybackSnapshot = {
  itemId?: string;
  status: "idle" | "loading" | "ready" | "playing" | "paused" | "ended" | "error";
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  playbackRate: number;
  mediaKind?: "audio" | "video";
};

interface MediaEngine {
  load(item: MediaItem): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setEffects(preset: EffectPreset): Promise<void>;
  subscribeState(listener: (state: PlaybackSnapshot) => void): () => void;
  subscribeSpectrum(listener: (frame: SpectrumFrame) => void): () => void;
  attachVideoSurface?(surface: VideoSurfaceTarget): Promise<void>;
  dispose(): Promise<void>;
}
```

`PlaybackSnapshot.positionMs` 是歌词、字幕、进度条和视觉主题的唯一时间源。不得以动画帧时间、计时器或估算值替代。进度条拖动预览等本地态只在 UI 层暂存，松手前不回写引擎。

**（v2 新增）**`SpectrumFrame` 必须携带与 `positionMs` 对齐的时间戳字段：Android 侧频谱经 PCM 处理与 IPC 桥接存在管线延迟，渲染器按时间戳对齐/丢弃过期帧，保证视觉脉冲与歌词、进度严格同步，而不是「差不多同时」。

```ts
type SpectrumFrame = {
  positionMs: number;   // 与该频谱帧对应的播放时钟位置
  bands: Float32Array;  // 降采样后的频段能量
};
```

### 5.3 歌词模型

```ts
type LyricWord = { startMs: number; endMs: number; text: string };

type LyricLine = {
  startMs: number;
  endMs?: number;
  primaryText: string;
  translation?: string;
  romanization?: string;
  words?: LyricWord[];
};

type LyricDocument = {
  offsetMs: number;
  lines: LyricLine[];
};
```

首期兼容 LRC；解析后统一转为 `LyricDocument`。后续 YRC/逐字歌词、双语歌词和音译只增加解析器，不改变渲染器接口。

### 5.4 音效预设

```ts
type EffectPreset = {
  eq: Array<{ frequencyHz: number; gainDb: number; q: number }>;
  channels: {
    mode: "stereo" | "mono" | "left" | "right";
    balance: number; // -1 左声道，0 居中，1 右声道
  };
  reverb: {
    presetId?: string;
    wet: number;
    dry: number;
    preDelayMs: number;
  };
  playback: {
    speed: number;
    pitch: number;
    preservePitch: boolean;
  };
};
```

**（v2 补充）**音量不属于 `EffectPreset`：它是独立的会话/持久化状态（对数映射滑杆，跨会话恢复），切换音效预设不改变音量。

## 6. 音频与 DSP 设计

### 6.1 音频处理链

```text
解码源
  -> 前级分析器（可选：稳定节拍检测）
  -> EQ
  -> 声道矩阵 / 平衡
  -> 混响（干湿混音）
  -> 音量 / 限幅
  -> 后级分析器（驱动视觉）
  -> 系统输出
```

视觉效果默认读取后级频谱，使画面反映用户实际听到的声音；节拍检测可使用前级数据，避免极端 EQ 或混响让节拍判断不稳定。

### 6.2 各平台实现

| 能力 | Web / Windows | Android |
| --- | --- | --- |
| 基础 EQ | BiquadFilterNode 串联 | Media3 自定义 AudioProcessor |
| 声道和音量 | Channel Splitter/Merger、StereoPanner、Gain | AudioProcessor 声道矩阵 |
| 混响 | ConvolverNode + IR 文件 | 自定义卷积处理，复用同一预设语义 |
| 复杂 DSP | AudioWorklet + WebAssembly | Kotlin AudioProcessor；性能敏感逻辑可由 Rust/JNI 共享 |
| 变速/变调 | Media Element 参数；高级模式由 Worklet 处理 | Media3 PlaybackParameters；高级模式由 DSP 处理 |
| 频谱 | AnalyserNode 或 Worklet 输出 | PCM 处理阶段计算 FFT，向前端发送降采样帧（携带 `positionMs` 时间戳） |

第一期只实现 10 段 EQ、左右平衡、普通变速和音效预设保存。混响、独立变调和 DJ 变速属于后续阶段，避免过早引入高延迟 DSP。

## 7. 视频与 MV 设计

### 7.1 统一媒体能力

媒体项通过 `kind: "audio" | "video"` 区分，播放队列、时间轴、歌词和控制条不区分媒体类型。视频额外通过 `VideoSurfacePort` 接入画面。

### 7.2 平台实现

- Web / Windows：以 `HTMLVideoElement` 承载视频，并接入 Web Audio 处理链。
- Android：以 Media3/ExoPlayer 解码；由原生视频 Surface 承载画面。
- Android 的视频 Surface 与 WebView 叠层关系需要在第一轮 MV 原型中实机验证。若设备对混合叠层不稳定，MV 画面与字幕控件改由原生 Android 视图承载，React 仍负责数据和控制状态。

### 7.3 MV 模式体验边界

- 视频为主画面，歌词使用字幕式叠层。
- 可视化默认收缩为边缘光、进度粒子或背景氛围，不能遮挡主体画面。
- 视频跟随播放速度；歌词与字幕保持同一 `positionMs`。
- 首期支持本地 MP4（H.264 + AAC）。其他容器与编码由平台解码能力决定，不承诺全格式播放。

## 8. 视觉引擎设计

### 8.1 主题插件接口

```ts
interface VisualTheme {
  id: string;
  init(canvas: HTMLCanvasElement, context: ThemeContext): void;
  update(frame: VisualFrame): void;
  resize(viewport: Viewport): void;
  setQuality(level: QualityLevel): void;
  dispose(): void;
}
```

首批主题：

- `spatial-lyrics`：从现有空间歌词 demo 演进，使用 Three.js。默认主题、High 档默认。
- `ocean-grid`：从现有海浪网格 demo 演进，使用 Canvas 2D。Balanced 档的默认回落主题。
- `wave`：轻量波形。Lite 档专用，也是「减少动态效果」开启后的强制主题。
- `particles`：粒子效果。

### 8.2 性能分级

| 档位 | 使用场景 | 策略 |
| --- | --- | --- |
| High | Windows、高性能 Android | WebGL、60 FPS、完整粒子和高分辨率纹理。 |
| Balanced | 默认 Android | 目标 30 FPS，限制 DPR、粒子量和网格深度。 |
| Lite | 低性能、发热、低电量或减少动态效果 | Canvas 波形/歌词，关闭高成本模糊与粒子。 |

Visual Engine 监控最近帧耗时，自动降级并允许用户手动锁定档位。页面必须支持「减少动态效果」，开启时锁定 Lite 档、页面转场降级为交叉淡入（完整映射见交互文档 2.6，该项为验收合规要求）。

## 9. 文件与本地数据

### 9.1 文件入口

- Windows：文件选择、拖放、最近打开目录。
- Web：文件选择；浏览器能力允许时使用 File System Access API。
- Android：Storage Access Framework 选择单文件或目录，并保存可恢复的 URI 授权。

避免在 Android 首期做全盘扫描和宽泛存储权限；先以用户明确选择目录/文件为主。

### 9.2 持久化内容

- 播放队列与最近播放。
- 媒体元数据、播放进度和自定义封面缓存索引。
- **收藏标记、播放次数与最近播放时间（v2 提前至阶段 A，见 12.1）。**
- **音量（v2 新增：对数映射值，跨会话恢复）。**
- 歌词关联、用户歌词偏移。
- 主题配置、质量档位、音效预设。
- 不持久化频谱帧和渲染临时状态。

播放进度落库节奏：「记忆进度」开启时每 5 秒及暂停、切歌、退出时各写入一次（行为细节见交互文档第 8 章）。

## 10. 安全与隐私

- 媒体文件默认仅本地访问，不上传、不分析内容。
- Tauri 权限按能力最小化配置；文件系统访问限制在用户明确授予的路径或 URI。
- WebView 与原生插件的调用使用明确的能力白名单。
- 解析 LRC、媒体标签和封面时视为不可信输入，限制大小、长度和图片解码尺寸。

## 11. 仓库结构（目标）

```text
NanoMusic/
  apps/
    player-web/               # React + Vite 主应用
  packages/
    domain/                   # 领域模型与序列化
    media-engine/             # MediaEngine 接口与 Web 实现
    lyrics/                   # LRC/YRC 解析、同步与测试
    visual-engine/            # 渲染调度、质量分级、主题接口
    visual-themes/            # spatial-lyrics、ocean-grid 等主题
    ui/                       # 通用非渲染 UI 组件
  plugins/
    tauri-plugin-media/       # Rust API、Kotlin Media3 实现、JS 绑定
  src-tauri/                  # Tauri Windows 壳、能力声明、打包配置
  docs/                       # 设计和产品文档
```

现有的 `index.html` 与 `musicplayer_ocean_cohesive_wave_grid.html` 保留为视觉参考和迁移来源，不继续作为应用入口维护。

## 12. 交付阶段

### 12.1 阶段 A：基础播放器与视觉迁移

- 建立 React/Tauri 工程、领域模型和 Web `MediaEngine`。
- 迁移 LRC 解析、音频加载、进度与歌词偏移。
- 将空间歌词、海浪网格拆为独立主题插件。
- 实现 High/Balanced/Lite 质量分级。
- **（v2 提前）建立 SQLite 元数据表，并落地收藏标记、播放次数与最近播放时间的写入路径。**

> 提前理由：主页「收藏单 / 每日十首 / 最近常听 / 艺术家推荐」全部依赖元数据索引与播放历史统计。统计若不在第一天落库，推荐区块在阶段 A–C 将长期处于空状态，且「最近常听」缺失数据积累期。封面与标签的批量提取仍可留在阶段 E（有占位封面兜底），但统计数据必须随阶段 A 的每次播放写入。

### 12.2 阶段 B：Windows 可用版本

- 本地文件、拖放、播放队列、播放进度恢复。
- Windows 安装包、应用图标和基础错误提示。
- 基础 EQ、平衡、变速与主题选择。

### 12.3 阶段 C：Android 音频版本

- Tauri Kotlin 插件、Media3 播放服务与系统媒体会话。
- 文件/目录选择、后台播放、通知、锁屏和蓝牙控制。
- **（v2 新增）音频焦点处理：永久抢占暂停、短暂抢占 duck、焦点归还恢复播放；有线耳机拔出 / 蓝牙断开暂停。**
- Android PCM 频谱桥接（帧携带 `positionMs` 时间戳）与实机性能调优。

### 12.4 阶段 D：高级音效与 MV

- 混响、独立变调、可导入/导出的音效预设。
- `MediaKind=video`、MP4 MV、字幕歌词与视频 Surface。
- Android 视频叠层兼容性处理与 MV 专属视觉主题。

### 12.5 阶段 E：扩展能力

- 逐字歌词、双语歌词、音译。
- 本地媒体库的封面/标签批量提取与索引完善（统计写入已在阶段 A 落地）。
- 可选云同步、流媒体源和更多视频格式。

## 13. 验收标准

### 基础体验

- 能打开本地音频与 LRC，播放、暂停、拖动和歌词偏移准确。
- 三端都能选择并切换主题；低性能设备不会因为视觉效果导致播放中断。
- Windows 默认高质量模式；Android 默认 Balanced，并可自动降级。
- **（v2 新增）**「减少动态效果」开启后：视觉锁定 Lite 档、页面转场为交叉淡入、播放标识为静态图标。
- **（v2 新增）**频谱帧按 `positionMs` 时间戳对齐渲染，视觉脉冲与歌词进度无可感知偏移。
- **（v2 新增）**启动恢复：重启应用后队列与曲目恢复、暂停在记忆位置、不自动播放。
- **（v2 新增）**错误流转：单曲解码失败自动跳下一首；连续 3 首失败停止并给出排查入口；界面与系统通知行为一致。

### Android

- Android 10（API 29）及更高版本可安装和播放本地音频。
- 应用切后台、锁屏和连接蓝牙耳机后，音频持续播放且系统控制可用。
- 返回应用后，播放进度、歌词与频谱恢复同步。
- **（v2 新增）**来电暂停、挂断后自动恢复；导航提示音触发 duck 而非暂停；拔出耳机暂停。

### MV 与音效（后续阶段）

- MV 播放、暂停、拖动、变速后视频、音频与字幕保持同步。
- EQ、平衡和混响预设可保存、切换；可视化能反映处理后的音频。
- 视频模式不遮挡 MV 主体，且可降级为轻量字幕模式。

## 14. 下一步：视觉稿阶段输入

信息架构、页面行为、响应式规则与视觉设计系统（色彩 token、栅格断点、主题语言、动效节奏）已在 INTERACTION_DESIGN.md v2 固化。下一阶段按该文档第 12 节清单制作五组高保真稿：Windows 宽屏、Android 竖屏、沉浸全屏、迷你栏 + 非沉浸页、Android 手势裁决图。

## 15. 外部依据

- [Tauri 移动插件开发](https://v2.tauri.app/develop/plugins/develop-mobile/)
- [Tauri 分发与 Android 构建](https://v2.tauri.app/distribute/)
- [Android Media3 / ExoPlayer](https://developer.android.com/media/media3/exoplayer)
- [Android 后台播放与 MediaSessionService](https://developer.android.com/media/media3/session/background-playback)
- [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API.)
