# NanoMusic 开工方案定稿

> 状态：已确认，可作为第一版开发的唯一依据。
>
> 本文合并并校正 `NanoMusic_方案设计_v2.md` 与 `NanoMusic_交互与界面设计_v2.md`。两份 v2 文件保留为评审来源；后续变更直接更新本文。

## 1. 产品定义与第一版范围

NanoMusic 是一个本地优先的跨端音乐播放器，以沉浸式音频可视化、空间歌词与本地歌单为核心；后续扩展为可播放 MV 的媒体播放器。

第一版交付 Web、Windows 和 Android 10+：

- 四个主页面：播放器主页、音频播放页、歌曲列表页、设置页。
- 本地音频和 LRC 导入、播放队列、收藏与自建歌单。
- 空间歌词、海浪网格、波形三种视觉主题及性能降级。
- Windows 本地播放；Android 后台播放、通知、锁屏及蓝牙媒体控制。
- 基础 EQ、左右平衡、普通变速、音效预设保存。

第一版不阻塞于搜索、在线流媒体、逐字歌词、MV、混响/独立变调、跨设备同步和复杂推荐算法。上述功能须预留接口与数据模型。

## 2. 已确认技术选型

| 领域 | 决策 | 责任 |
| --- | --- | --- |
| 应用容器 | Tauri 2 | Windows 安装、Android 打包与能力权限。 |
| UI | React + TypeScript + Vite | 页面、控制状态、路由和组件。实时渲染不得放进 React state。 |
| 3D 特效 | Three.js | 空间歌词、High 档粒子与桌面沉浸主题。 |
| 2D 特效 | Canvas 2D | 海浪网格、波形和 Android 降级主题。 |
| Windows/Web 播放 | HTML Media Element + Web Audio API | 解码、控制、频谱与基础 DSP。 |
| Android 播放 | Kotlin + Jetpack Media3/ExoPlayer | 后台播放、媒体会话、系统控制、PCM 频谱与视频。 |
| Android 桥接 | Tauri Mobile Plugin | Kotlin 向 TypeScript 暴露命令、状态与频谱事件。 |
| 原生/桌面数据 | SQLite | 媒体元数据、队列、设置、收藏、播放统计。 |
| Web 数据 | IndexedDB | 与 SQLite 使用相同 Repository 接口；Web 端不假定存在本机 SQLite。 |

不采用 Electron：它解决桌面壳而不覆盖 Android，会迫使桌面和手机维护两套容器与媒体能力。

## 3. 架构与边界

```mermaid
flowchart LR
  UI["React UI"] --> ME["MediaEngine"]
  UI --> REPO["Library Repository"]
  ME --> WE["WebAudioEngine\nWeb / Windows"]
  ME --> AE["Media3Engine\nAndroid Kotlin 插件"]
  WE --> PS["播放快照 / 频谱帧"]
  AE --> PS
  PS --> LE["Lyrics Engine"]
  PS --> VE["Visual Engine"]
  LE --> VE
  VE --> VT["空间歌词 / 海浪 / 波形"]
  ME --> DSP["DSP Effect Rack"]
  ME --> VS["Video Surface Port（后续）"]
  REPO --> DB["SQLite / IndexedDB"]
```

分层规则：

1. UI 不得直接调用 Web Audio、Media3 或文件系统。
2. 歌词、队列、主题、音效预设和媒体库是共享领域层，不能依赖平台 API。
3. Visual Engine 仅读取播放快照、歌词快照和频谱帧；它不拥有播放状态。
4. React 只处理低频状态。每帧动画由 `requestAnimationFrame` 与主题插件驱动。
5. Android 原生侧负责后台媒体、音频焦点、解码、系统控制、PCM/FFT 与视频 Surface。
6. `LibraryRepository` 屏蔽 SQLite/IndexedDB 差异；业务层不得出现数据库条件分支。

## 4. 核心模型与时间基准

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

type PlaybackSnapshot = {
  itemId?: string;
  status: "idle" | "loading" | "ready" | "playing" | "paused" | "ended" | "error";
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  playbackRate: number;
  mediaKind?: MediaKind;
};

type SpectrumFrame = {
  sourcePositionMs: number;
  bands: number[];
};
```

`PlaybackSnapshot.positionMs` 是进度条、歌词、字幕和所有视觉主题的唯一播放时间源。进度条拖动预览可在 UI 层暂存，但只在松手后调用 `seek`。

频谱帧携带它对应的 `sourcePositionMs`。渲染器选择与当前播放位置最接近且不过期的帧，并丢弃明显滞后的帧；这解决 Android PCM 到 WebView 的管线延迟。`bands` 使用 JSON 友好的数值数组跨 Tauri 插件传输，渲染侧再转为 `Float32Array`，不直接跨桥传递 TypedArray。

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
type LyricDocument = { offsetMs: number; lines: LyricLine[] };
```

首期 LRC 统一转换为 `LyricDocument`。YRC、逐字、双语和音译只新增解析器，不改变显示和同步接口。

## 5. 播放、DSP 与平台媒体行为

### 5.1 MediaEngine

```ts
interface MediaEngine {
  load(item: MediaItem): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setEffects(preset: EffectPreset): Promise<void>;
  subscribeState(listener: (state: PlaybackSnapshot) => void): () => void;
  subscribeSpectrum(listener: (frame: SpectrumFrame) => void): () => void;
  attachVideoSurface?(target: VideoSurfaceTarget): Promise<void>;
  dispose(): Promise<void>;
}
```

音效链：`解码源 -> 前级分析（可选） -> EQ -> 声道/平衡 -> 混响 -> 音量/限幅 -> 后级分析 -> 输出`。视觉默认使用后级频谱，以反映实际听到的声音；节拍检测可读取前级，避免极端 EQ/混响干扰节拍。

```ts
type EffectPreset = {
  eq: Array<{ frequencyHz: number; gainDb: number; q: number }>;
  channels: { mode: "stereo" | "mono" | "left" | "right"; balance: number };
  reverb: { presetId?: string; wet: number; dry: number; preDelayMs: number };
  playback: { speed: number; pitch: number; preservePitch: boolean };
};
```

音量是独立的会话/持久化状态，使用对数映射；切换音效预设不得改变音量。

| 能力 | Web / Windows | Android |
| --- | --- | --- |
| EQ | BiquadFilterNode 串联 | Media3 自定义 AudioProcessor |
| 平衡、声道和音量 | Channel Splitter/Merger、StereoPanner、Gain | AudioProcessor 声道矩阵 |
| 混响（后续） | ConvolverNode + IR | 自定义卷积处理 |
| 高级 DSP（后续） | AudioWorklet + WebAssembly | Kotlin AudioProcessor；性能敏感逻辑可由 Rust/JNI 共享 |
| 变速 | Media Element 参数 | Media3 PlaybackParameters |
| 频谱 | AnalyserNode 或 Worklet | PCM 阶段 FFT，经插件节流发送 |

### 5.2 Android 后台、焦点与系统控制

Media3 `MediaSessionService` 持有播放器与会话。通知、锁屏、蓝牙 AVRCP 和界面控件映射到同一套命令语义，包括上一首的 3 秒规则和连续 3 首解码失败停止自动跳转。

- `AUDIOFOCUS_LOSS_TRANSIENT`：暂停；只有被系统打断前确实在播放、且用户没有手动暂停时，恢复焦点后才自动恢复。
- `AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK`：音乐 duck；语音内容可改为暂停。
- `AUDIOFOCUS_LOSS`：立即暂停，清除自动恢复标记；必须由用户再次点击播放恢复。持久丢失后结束不再需要的前台媒体服务和会话。
- 通过 `ACTION_AUDIO_BECOMING_NOISY` 处理有线耳机拔出或 A2DP 断开，暂停避免突然外放。
- Android 10+ 的后台播放使用前台媒体服务及持续的媒体通知。

### 5.3 视频与 MV（后续）

媒体项以 `kind: "audio" | "video"` 区分，队列、时间轴、歌词和控制栏共用。Web/Windows 使用 `HTMLVideoElement`，Android 使用 Media3 原生视频 Surface。

Android 视频 Surface 与 WebView 的混合叠层必须做真机原型验证；不稳定时，MV 画面与字幕控件由原生 Android 视图承载，React 仍作为数据和控制来源。首期 MV 仅承诺本地 MP4（H.264 + AAC）；MV 模式以视频为主，歌词显示为字幕，特效收缩为边缘光或背景氛围。

## 6. 视觉系统与性能

### 6.1 视觉 token

| Token | 值 / 规则 | 用途 |
| --- | --- | --- |
| `bg-base` | `#0B0A12` | 页面背景 |
| `bg-surface` | `#14121E` | 卡片与列表 |
| `bg-elevated` | `#1E1B2E` | 抽屉、菜单 |
| `glass` | `rgba(20,18,32,.55)` + 24px blur + 白色 8% 描边 | 播放控制栏、迷你栏 |
| `accent` | `#8B5CF6` | 主播放按钮、进度和选中态 |
| `accent-dynamic` | 当前封面取色，失败回落 accent | 装饰元素和歌词光晕 |
| `favorite` | `#F43F5E` | 喜爱激活态 |

文字永远使用白色语义层，不随封面颜色改变；玻璃材质上的文字对比度不低于 4.5:1。UI 使用系统字体；时间数字必须启用 tabular numerals。

### 6.2 主题、质量与动态效果

- `spatial-lyrics`：默认主题，Three.js 空间条带，High 档默认。
- `ocean-grid`：Canvas 海浪网格，Balanced 档默认回落。
- `wave`：无粒子、无模糊的轻量波形，Lite 档与“减少动态效果”强制使用。

| 档位 | 策略 |
| --- | --- |
| High | Windows/高性能设备，目标 60 FPS，完整粒子与高分辨率纹理。 |
| Balanced | Android 默认，目标 30 FPS，限制 DPR、粒子和网格深度。 |
| Lite | 低电量、发热、低性能或减少动态效果，关闭高成本模糊和粒子。 |

Visual Engine 根据帧耗时自动降级，允许用户手动锁定。开启“减少动态效果”后，锁定 Lite、页面转场只交叉淡入、播放标识改为静态图标。

### 6.3 动效与断点

| Token | 时长 / 曲线 | 用途 |
| --- | --- | --- |
| `instant` | 100ms linear | 进度跟随、均衡器 |
| `fast` | 150ms ease-out | 按压、图标、Toast |
| `normal` | 240ms ease-in-out | 抽屉、面板、控制显隐 |
| `slow` | 400ms 弹性 | 页面与共享封面转场 |

断点：phone `<640`、compact `640–959`、standard `960–1279`、wide `≥1280`。前两档用底部导航，后两档用左侧导航。规整网格列数为 2/3/4/5，紧凑网格为 3/4/5/6。

## 7. 页面与导航

### 7.1 信息架构

```mermaid
flowchart LR
  H["主页"] -->|"歌单 / 收藏 / 推荐"| L["歌曲列表"]
  H -->|"歌曲"| P["音频播放页"]
  L -->|"歌曲"| P
  H --> S["设置"]
  M["迷你播放栏"] -->|"点击"| P
  P -->|"队列"| Q["播放队列抽屉"]
  P -->|"返回/缩小"| M
```

歌曲卡片或歌曲行的主点击行为一律为：以当前来源建立队列、立即播放点击歌曲、进入播放页。心形和更多菜单不触发播放。

### 7.2 播放器主页

主页是可滚动的方块卡片布局，包含收藏单、每日十首、最近常听、艺术家推荐和我的歌单。艺术家推荐为横向滚动，其余为网格。

- 收藏单：用户喜爱歌曲。
- 每日十首：当天固定的 10 首本地推荐。
- 最近常听：按播放次数和最近播放时间排序。
- 艺术家推荐：来自本地常听艺术家和标签。
- 我的歌单：自建和系统歌单；支持新建、替换封面、重命名和删除。

卡片为 1:1、圆角 16px；无封面时使用主题渐变与首字母。标题最多两行，副标题最多一行。桌面悬停或手机长按显示上下文动作。主页风格支持瀑布、规整与紧凑网格，默认规整。

首次没有媒体时显示导入音乐主按钮。每日十首和推荐只从本地元数据、收藏与历史生成；数据不足时显示诚实的导入/播放引导，不伪造结果。

### 7.3 非沉浸页与迷你播放栏

Windows 宽屏非沉浸页使用左侧导航：主页、歌曲列表、设置；Android 使用底部导航。迷你播放栏位于桌面窗口底部或 Android 底部导航上方，高 56px。

- 桌面：2px 可定位进度条、40px 封面、歌名/歌手、上一首、播放/暂停、下一首、音量、队列和展开按钮。
- Android：封面、歌名、播放/暂停和下一首；不使用上滑切歌手势。
- 点击迷你栏空白区域进入播放页；封面使用 400ms 共享元素转场。
- 加载中显示不确定进度；失败闪一次错误色并以 Toast 说明。

全局 Toast：桌面位于播放控制栏上方居中，Android 位于迷你栏上方；2.5 秒、最多两条。删除本地文件与从列表移除等不可逆操作使用确认对话框。

### 7.4 音频播放页

以现有 `index.html` 的深色空间歌词视觉为参考。左上固定显示歌名和歌手（无艺术家则“未知艺术家”，永不显示文件扩展名）；底部为半透明玻璃控制栏。

| 控件 | 行为 |
| --- | --- |
| 上一首 | 播放超过 3 秒回到开头，否则上一首；系统控件同规则。 |
| 播放/暂停 | 无曲目时显示导入引导。 |
| 下一首 | 依循环模式播放下一项。 |
| 进度条 | 点击/拖动 seek；拖动显示目标时间，松手才写入引擎。 |
| 歌词偏移 | -0.5 秒、+0.5 秒、重置；按歌词文档保存。 |
| 循环 | `顺序 -> 全部循环 -> 单曲循环 -> 随机`；默认值由设置页指定，默认全部循环。 |
| 队列 | 打开/关闭队列抽屉。 |
| 更多 | 主题、质量、歌词显示、定时关闭；音效入口后续启用。 |
| 全屏 | Windows 应用全屏；Android 沉浸模式。 |

播放中在操作结束 3 秒后自动隐藏顶部、底部与队列按钮。暂停、错误、抽屉/面板打开、控制栏悬停或键盘焦点位于控件内时保持显示。全屏隐藏控件时同时隐藏鼠标光标。设置可选“始终显示 / 3 秒 / 6 秒”。

歌词交互：单击歌词行跳至该行起点（含偏移），长按当前歌词行打开偏移面板；当前行保持在视口约 40%，用户手动滚动后 5 秒内不强制回中。显示模式为空间歌词、居中逐行或仅视觉。

桌面音量仅使用控制栏滑杆、↑/↓ 和 M 静音。为避免抢占歌词滚动，第一版不把任意区域滚轮映射为音量；若后续添加滚轮音量，只能在空白视觉区并明确避开歌词、进度条、控制栏和抽屉。

### 7.5 Android 手势裁决

抽屉打开时，视觉层手势全部失效。其余状态按下表处理：

| 手势 | 区域 | 行为 |
| --- | --- | --- |
| 单击 | 空白视觉区 | 显示/隐藏控件 |
| 单击 | 歌词行 | 跳至歌词行起点 |
| 双击 | 任意视觉区 | 播放/暂停 |
| 长按 | 当前歌词行 | 打开歌词偏移 |
| 竖向下滑 | 视觉空白区 | 缩小回来源页，橡皮筋阻尼 |
| 横向滑动 | 视觉空白区 | 上一首/下一首，需超过实现定义的距离与速度阈值 |

歌词行、控制栏、进度条和抽屉优先于视觉手势。单击因双击判定可有 250–300ms 延迟，不以牺牲双击判定为代价规避。

### 7.6 播放队列与歌曲列表

队列抽屉显示来源、总数和当前项；打开时自动定位当前曲目。每行显示序号、歌名、歌手、时长与播放标记，可点击切歌。桌面支持拖动排序；Android 第一版在无法稳定拖拽时提供移到顶部/底部与删除。删除当前曲目后播放新的当前位置项。

歌曲列表页头部显示封面、名称、类型、歌曲数、总时长、播放全部和随机播放。歌曲行显示去除后缀的标题、艺术家/专辑、心形和时长；手机将艺术家/专辑移到副行。心形只切换收藏。右键/长按提供加入队列、加入歌单、查看信息、从列表移除和删除本地文件；系统列表不渲染无意义的移除项。返回列表时恢复滚动位置。

### 7.7 设置与定时关闭

| 分组 | 第一版设置 |
| --- | --- |
| 外观 | 主页风格、卡片密度、主题、控制自动隐藏、减少动态效果 |
| 语言 | 简体中文、English |
| 播放 | 默认循环、记忆进度、默认歌词偏移 |
| 定时关闭 | 10/20/30/45/60 分钟、当前歌曲结束、关闭 |
| 存储与媒体 | 已授权目录、刷新、封面缓存清理 |
| 关于 | 版本、许可、诊断信息 |

定时关闭语义为“到点停止播放并释放媒体服务”。Windows 默认停止后关闭窗口，但可设置为只停止；Android 停止前台媒体服务并移除通知，不强杀应用。激活后在播放页显示可点击倒计时 chip，支持延长或取消。

### 7.8 启动、恢复与失败

- 启动恢复上次队列和当前项，暂停在记忆位置，不自动播放。
- 记忆进度开启时每 5 秒及暂停、切歌、退出落库；关闭时每曲从 0 开始，但仍恢复队列。
- 首次目录导入可取消；已扫描歌曲可立即播放。被撤销的 URI 保留为不可播放项并提示重新授权。
- 单曲解码失败提示后跳到下一首；连续 3 首失败则停止自动跳转并给出格式/目录授权排查入口。

## 8. 数据、文件、安全

Windows 支持文件选择、拖放和最近目录；Android 使用 Storage Access Framework 选择文件/目录并持久化 URI 授权；Web 使用文件选择和可用的 File System Access API。Android 第一版不要求全盘扫描或宽泛存储权限。

持久化：队列、最近播放、媒体元数据、封面缓存索引、收藏、播放次数、最近播放时间、音量、歌词关联与偏移、主题、质量与音效预设。播放统计和收藏在阶段 A 就开始写入，保证主页推荐区有数据积累。不持久化频谱帧和渲染临时状态。

媒体文件不上传。Tauri 权限遵循最小能力；URI/文件访问仅限用户授权范围。LRC、标签与封面均视为不可信输入，需要尺寸、长度与解码限制。

## 9. 实施阶段

### A. 基础播放器与视觉迁移

- 初始化 React/Tauri、领域模型、Repository 与 Web `MediaEngine`。
- 实现本地导入、LRC、进度、歌词偏移、队列和播放状态。
- 建立 SQLite/IndexedDB 仓储，开始收藏与播放统计写入。
- 将现有空间歌词、海浪网格拆为主题插件；实现 High/Balanced/Lite。

### B. Windows 可用版本

- Windows 文件选择、拖放、最近目录、进度恢复与迷你栏。
- 四个页面、歌单、列表、设置、Toast、快捷键和安装包。
- 10 段 EQ、平衡、普通变速与主题选择。

### C. Android 音频版本

- Kotlin Media3 插件、MediaSessionService、文件/目录选择和 PCM 频谱桥接。
- 后台播放、通知、锁屏、蓝牙与焦点/成为嘈杂输出处理。
- Android 手势、队列抽屉、性能与耗电真机调优。

### D. 高级音效与 MV

- 混响、独立变调、音效预设导入/导出。
- MP4 MV、字幕歌词、Video Surface 与视频叠层兼容性。

### E. 扩展

- 逐字、双语、音译歌词；媒体库标签/封面索引完善。
- 可选云同步、流媒体和更多视频格式。

## 10. 验收标准

- 本地音频和 LRC 可加载；播放、暂停、seek、歌词偏移准确。
- 三端主题可切换；视觉降级不导致播放中断。
- Windows 默认 High，Android 默认 Balanced；减少动态效果严格锁定 Lite。
- 重启恢复队列和暂停位置，绝不自动播放。
- Android 10+ 后台播放、锁屏/通知/蓝牙控制可用；瞬态焦点恢复遵循用户原播放意图，永久焦点丢失不自动重播。
- 连续三个不可解码曲目不会无限跳转。
- 后续 MV 验收：视频、音频、字幕与变速保持同一播放时间轴，视觉不遮挡画面主体。

## 11. 开工顺序

先搭建阶段 A 的骨架与播放状态测试，再迁移两个 demo。界面实现以本文件第 6、7 节为规格：先完成 Windows 宽屏和 Android 竖屏低保真，再制作高保真稿与组件。高保真稿最少覆盖 Windows 宽屏、Android 竖屏、沉浸全屏、迷你栏非沉浸页和 Android 手势裁决图。

## 12. 依据

- [Tauri 移动插件开发](https://v2.tauri.app/develop/plugins/develop-mobile/)
- [Tauri 分发与 Android 构建](https://v2.tauri.app/distribute/)
- [Android Media3 / ExoPlayer](https://developer.android.com/media/media3/exoplayer)
- [Android 后台播放与 MediaSessionService](https://developer.android.com/media/media3/session/background-playback)
- [Android 音频焦点](https://developer.android.com/media/optimize/audio-focus)
- [Android Audio Becoming Noisy](https://developer.android.com/reference/android/media/AudioManager#ACTION_AUDIO_BECOMING_NOISY)
- [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API.)
