# Wallpaper Engine Scene：Mac 首轮兼容修复与真实素材验证

日期：2026-10-11。本轮建立 macOS 真实 Scene 回归基线，修复资源访问和可明确纠正的 GLSL ES 类型转换缺陷，并用用户提供的原生录像定位后续渲染差异。**完成采集不等于完整兼容，以下录像诊断也不是正式 Native 还原度验收。**

首轮结果保留用于前后比较。视频主图和反馈缓冲已在后续阶段实现，最新结论见文末“后续阶段：视频主图与反馈缓冲”。

## 代码与素材边界

此前 Mac 界面、媒体控制、窗口和播放回归改动已独立提交为 `41b1a95`。Scene 工作位于 `codex/macos-scene-regression`，沉浸式播放页、BrowseViews、公共 CSS、音乐播放逻辑及 Windows 窗口配置没有改动。Windows 的路径拼接结果保持原样；新增通用 Shader 修正属于 Scene 编译器，不改变 Windows 界面。

输入目录 `/Users/cevil/wallpaper scene/431960` 共 149 个项目：70 个 Scene、76 个 Video、3 个 Web；本轮渲染矩阵覆盖全部 70 个 Scene，约 2.315 GiB。69 个使用 `scene.json`／`scene.pkg`，另一个使用 `gifscene.json`／`gifscene.pkg`。原始包和音乐文件只读，解包／转换结果写入应用缓存。没有把预览图或 Legacy 输出当作还原正确性的基准。

`/Users/cevil/output` 共 20 个 MP4，包含 10 份 `controlled-run-01`、7 份旧 `run-01`、2 份 audio-fixture 和 1 份未标注录像。旧版文档已记录旧 `run-01` 有录制几何污染，本轮不纳入对照。audio-fixture 缺少相同的声音输入，未与静音采集直接比较；未标注录像未猜测场景身份。本目录没有可发现的 Wallpaper Engine 公共 assets 或正式 Native 元数据。

## 本轮修复

1. **Mac 缓存资源路径。** `sceneCacheFileUrl` 原先无条件把路径拼成 Windows 反斜杠，导致已有图片、Shader 和字体也无法从 WKWebView 加载。现在 POSIX 根目录保留 `/`、大小写、空格及中文，相对路径中的反斜杠转换为 `/`，绝对外部资源路径不再重复拼接缓存根。Windows 相对路径、盘符和 UNC 的结果与原代码相同。1583040279、1633032662 重捕后主图恢复，效果／资源执行失败归零。
2. **严格 GLSL ES 类型。** 已知整数 combo 的裸三元条件转换为 `!= 0`；明确声明的 float／vec／mat 复合赋值整数字面量提升为 float；`float(...)` 建立的浮点运算链继续提升后续字面量。保留预处理表达式、布尔条件、已有比较、整数循环、整数向量和数组下标，未添加场景／效果 ID 特例。锐化场景 3480481965 的效果失败从 2→0；鼠标涟漪场景 2976564375 的编译失败从 1→0，但反馈渲染仍未完成；3003318777 的高斯效果恢复，总失败从 3→2。
3. **兼容性判定。** `Missing / Approximated / Deferred / Rejected` 警告也计入兼容债务；主图未加载且出现明确主图缺失诊断时，即使粒子产生非黑像素也判为 `unsupported`。例如 2870486914 原来只有火星、没有主画面，却被视觉健康检查视为有界降级；现在正确判为主图不可用。状态变严不表示输出图像退化。
4. **独立采集工具。** `--directory` 可以在没有 Windows Native corpus 的新主机上运行；单批复用一个 WebGL 上下文。POSIX 采集进程组独立清理，识别信号终止，专用 debug 采集窗口完成后正常关闭。正式 Mac 窗口仍按原行为隐藏，Windows 窗口处理未变。新报告保存候选宿主 WebGL 信息、缓存版本和主图是否加载。
5. **录像诊断工具。** 新增 `scripts/scene-native-recording-probe.swift`，通过系统 AVFoundation 保留实际 PTS、提取 0／1／5／10 秒附近的图像并记录实际解码时间、视频 SHA-256 和被跳过的时点。短录像不拿末帧冒充 10 秒。只写新的输出目录，不创建或覆盖正式 Native 基准。

## 渲染路线审计

最终回归还发现 2976564375 编译恢复后重复 seek 有 417,724 个像素改变：它先读取未写入的非持久化 Target，原 Graph 仅报告错误却仍执行，可能采样复用池中其他图层的内容。现在按通用资源契约隔离整条效果链、保留原始图层，不猜测隐式历史；已经声明 `unique` 的合法历史不受影响。单独重捕恢复 t=0 精确一致，效果明确记为 3 个 unsupported Pass，未宣称鼠标涟漪已正确还原。70 个包中只有此包触发该新增保护。

当前代码的 `SceneRuntime` 和 `StaticSceneCanvas` 已默认 `resource-graph`，与旧 ADR 中“仍默认 Legacy”的描述不符。已纠正文档并保留现有选择，**没有把实际默认状态解释为原迁移门槛已经通过**。

Native 仍是唯一视觉真值。继续以 Scene IR → Frame Evaluator → immutable Frame State → Render Graph → present 为路线；Graph 不从 Legacy 逐节点取像素、不靠预览图通过验收。Graph 对 runtime mesh／material／particle 的读取仍是明确的迁移债务，完成解耦和正式 Native 验收前不能删除 Legacy 诊断路径。

## 原生录像与 Mac 图像诊断

10 份 controlled 录像均为 1280×720，本轮与相同尺寸的 Graph 输出比较，不缩放、裁剪、搜索最佳相位或修改几何。AVFoundation 解码实际 PTS 已保留；3463692991 时长约 9.533 秒，仅比较 0／1／5 秒，其余比较 0／1／5／10 秒。相似度使用已有 `compareRgbaFrames` 的全帧 RGBA／SSIM／边缘／亮度组合指标，序列指标一并留档。

录制包的资源 hash、录制设备／版本元数据、动画开始相位及 warmup、声音／指针／用户属性并未完整随录像提供；Mac 候选固定民用时钟为 `2024-01-02T04:00:00Z`，录像时钟不同。**以下百分比只用于优先级诊断，不能据此认定某场景已通过正式 85% 还原度门槛，也不能直接与此前 Windows 的完整序列分数比较。**

| Scene ID | 诊断帧数 | 稀疏帧平均相似度 |
| --- | ---: | ---: |
| 2645592994 | 4 | 91.6% |
| 2835498461 | 4 | 74.7% |
| 2910422008 | 4 | 84.7% |
| 3014351069 | 4 | 90.8% |
| 3351179520 | 4 | 71.7% |
| 3403771915 | 4 | 89.8% |
| 3463692991 | 3 | 64.3% |
| 3566880847 | 4 | 89.6% |
| 3610728777 | 4 | 88.5% |
| 3761159935 | 4 | 85.5% |

图像目视确认：283 的漂浮物布局和动画相位不同；335 的雨／闪电／颜色合成与文字位置仍有明显差异；346 的文字和图层位置、颗粒／动态图案不一致。301 的主体接近，但仍有粒子和局部动画差异。后续必须分离真实语义差异与录制输入不一致，不能只按全帧分数调亮颜色或缩放层。

## 完整 Scene 矩阵与验证结果

最终矩阵：**70 个成功采集、0 个采集失败；3 个通过技术门槛、61 个有界降级、6 个 unsupported。** 通过技术门槛的 ID 为 2869409186、3480280808、3310545673，仍不表示正式 Native 视觉验收通过。全部最终选用报告的 t=0 重复定位像素精确一致。

完整 70 包回归先得到 69 个重复定位精确一致、2976564375 一个不一致；新增反馈隔离规则只命中此包，随后单独重捕修复。最终矩阵明确选取完整批次中的 69 份报告与此包的修复后报告，不覆盖原始证据。Shader GPU 日志剩余错误来自 2805836733 和 3003318777 的未解决类型问题，保留明确失败记录。

| Unsupported Scene | 已验证的原因 |
| --- | --- |
| 3113287126 | 平坦画面，58 个 unsupported Pass，尚有大量未实现能力 |
| 3288381550 | 平坦画面，基础／效果能力不完整 |
| 3437487219 | 平坦画面，多个 unsupported Pass |
| 3471294034 | 全黑，存在能力隔离及 coverage 缺口 |
| 3509243656 | 全黑，存在 unsupported Pass 和大量兼容诊断 |
| 2870486914 | MP4 TEX 主画面不可用，粒子输出不能代替主图 |

492 项 Scene Node 测试通过，包括真实 9 包的 178 个 Shader；23 项 Mac 测试通过；48 项 Rust 测试通过、2 项原有素材测试默认忽略。真实 fixture 导出测试另行显式执行并通过 1 项。Windows 24 组页面 SSR 与 `41b1a95` 逐字一致；Windows 路径契约及整数／数组 Shader 契约均有回归覆盖。没有在 Mac 上冒充 Windows 真机运行。

TypeScript／Vite、锁定依赖的离线 universal release 构建通过；最终包包含 arm64 和 x86_64，严格签名完整性验证通过。同步到 `src-tauri/target/release/bundle/macos/NanoMusic.app` 并启动。在用户既有真实 Scene 选择下播放《老人と海》，显示 04:15 和 80 行歌词；原生绿色按钮全屏进入、⌃⌘F 退出、最小化和 ⌘0 恢复均保持 Scene、当前歌词和连续音乐进度。资料库仍为 423 首，沉浸式播放页保留。

完整版本化诊断数据见 [scene-mac-compatibility-2026-10-11.json](scene-mac-compatibility-2026-10-11.json)，包含 70 个 Scene 的状态、原因、当前源资源 hash、报告／图像 SHA-256、重复定位结果、候选代码指纹及 10 份录像的逐帧指标。原始包、录像和图片没有加入 Git。原始产物保留在本机：

- 完整批次：`/private/tmp/nanomusic-scene-mac-corpus-final-02`。
- 反馈保护重捕：`/private/tmp/nanomusic-scene-feedback-safety-01`。
- 系统录像提取：`/private/tmp/nanomusic-native-recordings-final`。
- 录像诊断指标和本机重现脚本：`/private/tmp/nanomusic-scene-native-diagnostic-final`。

这些临时产物不是正式 Native corpus，系统清理后可按报告中的命令和源资源重新生成。

## 后续实现顺序与完成条件

| 优先级 | 工作 | 真实样本／依据 | 完成条件 |
| --- | --- | --- | --- |
| P0 | 公共 assets 解析、转换和来源记录 | rosepetals、halo、halo_2、fog、gradient 等有缺失；虚拟 framebuffer 需单独区分 | 有源资源才转换；虚拟资源由 Graph 声明；缺失不能用任意圆点伪装还原 |
| P0 | TEX 内封装 MP4 的视频主图 | 2870486914 主 TEX 的 payload 为 `ftypisom`／AVC，现 decoder 仅识别 PNG／JPEG／GIF | 显式媒体资源与视频 Pass；Frame Evaluator 管理时间；静音、暂停、seek、切 Scene 和销毁可复现；不用首帧冒充动态视频 |
| P0 | 反馈 FBO 的寿命、尺寸和初始化契约 | 2976564375 的 read-before-write、`fit:256` 当前未归一化；安全保护后只保留原图 | IR 明确独立反馈资源；正确尺寸、初值、跨帧交换；Native 相同指针输入，重复 seek 和 pause／resize 不推进历史 |
| P1 | 仍被拒绝的 Shader／sampler ABI | 300 的 water_caustics varying 与 sine_wave scalar/vector 冲突；2805836733 的 vec4→float／const 问题；多个效果的 g_Texture1/2/3 不可用 | 类型转换有源码语义依据并有 GPU／Native 证据；未知语义保持隔离，不猜取 `.x` |
| P1 | SceneColor／composelayer 独立捕获子图、混合和依赖 | 335、291 与既有 ADR | IR 表达捕获范围，避免真实循环；graph 输出与 Native 颜色和前景区域一致 |
| P1 | 粒子纹理、child/event、颜色和图集契约 | 283、301、376；大量缺失纹理／有界算子 | 源纹理和输入相同后，对照密度、alpha、颜色、时序；清除近似诊断需真实证据 |
| P1 | 文字字体、度量和动态绑定 | 291、340、346、361、376 | 字体资源可用，固定同一时钟／属性，验证排版区域；不按某个场景写偏移特例 |
| P2 | 3D／PBR、尚未映射的 SceneScript | 黑屏及依赖未知能力的场景 | 独立 IR／Frame State／Graph 能力，失败域明确；不转到 Legacy 假冒实现 |
| 持续 | Frame State 解耦和受控 Native 导入 | 当前 Graph 仍读取 runtime 对象 | 完整来源 hash／PTS／输入／录制环境；重复 seek、连续播放、pause、resize、切 Scene／后端全部通过后再宣称完成迁移 |

## 重现方法

真实 fixture 通过现有只读导出测试生成到忽略目录，覆盖原有 9 包／178 个 Shader，没有把缺素材测试删掉或伪造通过。重新构建使用离线、锁定依赖的 Mac universal 构建。

```sh
npm run test:scene
npm run test:mac
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked --offline
npm run scene:graph:capture -- --out /absolute/new-capture-directory --directory '/Users/cevil/wallpaper scene/431960/3480481965'
xcrun swift scripts/scene-native-recording-probe.swift '/Users/cevil/output/nanomusic-native-3463692991-controlled-run-01.mp4' /absolute/new-recording-directory
npm run build:mac:universal -- --offline
node scripts/verify-macos-bundle.mjs src-tauri/target/universal-apple-darwin/release/bundle/macos/NanoMusic.app --universal
```

采集 CLI 在全部产物落盘后遇到任何非 `pass` 状态会返回非零；这表示兼容性门槛未通过，不表示截图没有生成。正式 Native 的 `scene:native:check` 本轮没有伪造通过。Intel、旧 macOS 及 Windows 实机运行仍需对应设备验收。

## 后续阶段：视频主图与反馈缓冲

本阶段以首轮提交 `e8809b5` 为基线，实现上表中的两个渲染 P0。沉浸式播放页、BrowseViews、公共／Mac CSS、窗口、菜单和音乐引擎没有修改。共享 Scene 资源链路新增媒体支持和反馈资源契约；未为某个 Workshop ID 添加渲染特例，也没有改写用户的原始 Scene、音乐或录像。

### TEX 中的 MP4 主图

Rust 解码器验证完整 ISO BMFF 顶层 box 边界及 `ftyp / moov / mdat`，将 MP4 原样保存到转换缓存，通过 `embeddedMime: video/mp4` 明确声明媒体类型，不搜索任意位置的字符串、不把首帧当图片。Decoder schema 8→9、manifest 24→25，使旧的失败缓存重新生成。PNG、JPEG、GIF、BC 与 R/RG 通道路径保留。

媒体资源使用独立的静音 HTMLVideoElement／VideoTexture，IR 标记媒体资源并生成 `video-texture` Pass。Scene 帧求值提供逻辑时间，实时解码按 Scene 时钟校正；固定采集串行等待 `seeked` 后才提交纹理。暂停音乐时冻结 Scene 和视频，切 Scene／销毁时停止解码、撤销源 URL 并释放 GPU 资源。媒体自身音轨不进入音乐输出或分析器。Three.js 的 VideoTexture 使用 RGBA8，不提供普通图片的硬件 sRGB 解码，因此视频 Pass 显式执行 EOTF，后续效果读取已解码的线性颜色，修复首次实测发现的偏亮问题。

真实样本 2870486914：3840×2160，9.017 秒；从 TEX 偏移 87 提取的 47,397,049 字节 MP4 与缓存视频 SHA-256 完全相同。0／1／5／10 秒均显示动态主图，10 秒正确映射到 0.983 秒；每个采样时点的媒体均静音、暂停、解码就绪且不处于 seek。t=0 重复抓帧像素精确一致。兼容状态从 `unsupported` 恢复为 `bounded-degradation`，保留缺失 halo／Sakura 资源和 turbulence 近似诊断。

用 AVFoundation 对同一内封 MP4 在实际 PTS 解码，对照 Graph 的视频基础 Pass：参考 sRGB 转线性、按调试读回尺寸双线性缩小后，0／1／5 秒的诊断 fidelity 分别为 96.46%、99.07%、99.10%。比较对象是**视频资源本身**，未将其冒充包含 Pulse／粒子的 Wallpaper Engine 原生场景录像。t=0 原视频首个 PTS 为 0.05 秒，报告保留实际时间。

### 反馈缓冲

保留并解析 authored FBO 的 `fit`。最长边约束为 256、短边按图层纵横比四舍五入，2976564375 的 4000×2267 输入得到独立的 256×145 缓冲；这些资源不随最终窗口分辨率缩放，也不进入瞬时 target 复用池。当前 `fit` 的整数取整契约仍需相同 Native FBO dump 校准。

只有声明的 FBO 在当前帧首次写入前被读取、且后续确实有写入，才获得隐式反馈契约；不存在或从不写入的 Target 仍隔离。implicit feedback 首帧透明全零，与实际波纹 Shader 的正负方向力通道一致；已有 `unique` 首帧 effect-input bootstrap 保留。上一帧读取、每个 SSA 写入和显式 history commit 使用独立目标；commit 保留 authored swap 后的最终命名身份，只有 Scene 时钟进入下一帧才提升为读取历史。`previousframe` 也分离读／写缓冲。多 Pass 使用同一帧的指针快照和 `g_Frametime`，重复同一时刻不交换历史。

真实 GPU 探针以 60 FPS 移动指针 24 帧，然后停止移动 96 帧。2976564375 的缓冲首帧非零字节数 0，移动后 4,299、通道总和 67,187，停止移动后归零；重复同一帧 changedPixels=0，缩放再恢复窗口时反馈内容和 256×145 尺寸均保持。原本隔离的三个波纹 Shader Pass 现在实际执行，效果失败为 0。其余缺失粒子与 FoliageSway 资源继续明确报告。

### 回归与验证边界

同一最终代码完整采集 **70/70 Scene：3 个 pass、62 个 bounded-degradation、5 个 unsupported**。全部 t=0 重复定位像素精确一致，没有新增状态退化或效果执行错误；70 个输入缓存身份保持一致。其余五个 unsupported 场景仍是首轮记录的能力缺口，未用预览图假装恢复。2805836733／3003318777 的原有 Shader 类型缺陷尚未解决。

用户提供的 10 份可映射原生录像共 39 个采样时点重新对照，候选 PNG 的 SHA-256 与首轮 **39/39 完全一致**，逐帧及序列指标没有退化。这些录像不包含 2870486914／2976564375，且录制环境、属性、指针和时间原点不完整；因此此次功能实测通过仍不代表这两个场景的完整 Native 还原度认证。下一阶段需要相同输入下的 Native 波纹录像／FBO，以及视频场景的完整原生录像，再校准取整、波纹传播和整体效果强度。

497 项 Scene、23 项 Mac、49 项 Rust 测试通过；2 项 Rust 素材测试仍默认忽略，真实导出测试已另行显式执行并通过，重新生成 9 个 Scene／178 个 Shader 后再次通过全部 Scene 测试。Windows 24 组页面 SSR 与基线逐字一致。锁定依赖的离线 universal release 构建成功，arm64／x86_64 与严格签名完整性检查通过，已同步到 `src-tauri/target/release/bundle/macos/NanoMusic.app`。最终审查的静态禁用 writer 过滤规则与采集时的编译器在 70 个真实 Scene 上生成完全一致的 Graph，497 项测试再次通过，已重新构建并验证通用包。

解锁后已启动最终通用包并完成实机验收：播放《老人と海》，显示 04:15、80 行歌词、423 首资料库及原有 4 首队列。通过现有特效切换器的 T／方向键切换到 Luna PGR Refresh（2870486914），确认视频主图持续更新。暂停后进度保持 01:37，间隔观察的主图画面保持不变；恢复播放后音乐与视频继续更新。原生全屏进入／退出、最小化后 ⌘0 恢复均正常，恢复后仍保留 Luna 场景、歌曲和队列，歌词及视频继续更新。最终版已保持前台运行于沉浸式 Luna 播放页，供用户查看。视频的真实 WKWebView GPU 抓帧和反馈探针也已完成。

完整证据见 [scene-video-feedback-2026-10-11.json](scene-video-feedback-2026-10-11.json)。本机产物目录为 `/private/tmp/nanomusic-scene-media-corpus-final-03`、`/private/tmp/nanomusic-scene-media-color-02`、`/private/tmp/nanomusic-embedded-mp4-probe-absolute-02`、`/private/tmp/nanomusic-video-surface-validation-03` 和 `/private/tmp/nanomusic-scene-native-media-diagnostic-03`。原始素材未加入 Git。录像工具新增可选 absolute-times CSV，用于直接核对容器时间；原有相对首个 PTS 的调用方式保持不变。

## 后续阶段：确定性视觉修复与 Shader 兼容（10 月 11–12 日）

本阶段以 `b5c7a1f` 为基线，追查用户三张截图中的实际渲染缺陷。原始音乐、Workshop 包及录像保持只读；没有按 Workshop ID 增加渲染分支。沉浸式播放页保留，Windows 视频原始 URL、页面和平台功能分支保留。共享 Scene 渲染器修复有明确语义依据的错误，Mac 的视频兼容处理和暂停策略单独启用。

### 三张截图的原因与修复

| 素材 | 原因 | 修复及验证 |
| --- | --- | --- |
| 3001191986 · Namakxin / Art Girl A2 4K | Region Capture 将裁剪后的世界轴对齐矩形拉伸到整个图层，丢失负缩放、旋转及画外坐标；RGBA8 线性中间缓冲反复量化使暗部源色阶丢失 | 使用 local UV→模型→设计相机→SceneColor 的实际投影矩阵，画外区域透明；引擎自有线性缓冲在支持时使用 RGBA16F。实机确认楼梯背景不再出现锐利矩形接缝，暗部连续色阶改善 |
| 2969457497 · NIKKE Dorothy | 这是 Video 资源，MP4 的 AVC sample entry 写着 2560×1440，而 H.264 SPS 实际为 1920×1080；AVFoundation 按不一致的尺寸输出大块绿色区域，独立软件解码正常 | Mac 对应用缓存副本修正四个尺寸字节，保留原文件、压缩样本、时间信息和 track 显示变换。原生解码及 WKWebView 实测全画面正常，裙摆动画持续更新 |
| 3484360173 · Nissan Silvia | RopeTrail 被当作速度拉伸 SpriteTrail，曲线轨迹变为直线弦 | IR 区分 RopeTrail；求值阶段记录粒子轨迹，16 段连接带绘制曲线。实机轮胎粒子恢复环形轨迹，仍保留细分及 vortex 近似诊断 |

RGBA16F 的内存计数按每像素八字节，复用池按尺寸及数据类型区分，池预算仍为 256 MiB。Authored RGBA8888／数据／sRGB FBO 保留原精度；不支持浮点颜色目标时使用原 RGBA8 路径。历史、scratch、最终及暂停副本保持对应精度。GPU 诊断半浮点读回显式量化成 RGBA8，仅用于报告，画面仍采样完整精度。颜色缓冲能力依据 [Khronos EXT_color_buffer_float](https://registry.khronos.org/webgl/extensions/EXT_color_buffer_float/)；兼容性缺口不会因显示了一张图片而被清除。

Dorothy 生产缓存逐字节核对：245,233,037 字节中仅偏移 244121786–244121789 改变，`0A 00 05 A0`→`07 80 04 38`。原视频 SHA-256 为 `1a529cf3a8924e475cf9a8f21b3e3ce599deeb428885dcd11ddbff760cfd1190`，缓存为 `2bd131823ec03213e7185b737ca829fa5331b771c952bda487639e76ae6027c4`。原生 0／1／5 秒解码及生产缓存验证通过。解析限制 moov≤16 MiB、Box 深度和数量；仅校正能证明 SPS 一致的 avc1，不猜测加密、动态参数集或未知格式。软件解码只用于本机诊断，没有给应用增加 FFmpeg 运行依赖。

### Shader 转换与剩余渲染差距

Desktop／HLSL 写法的标量广播、已知 vec→float 前缀截断、动态 const、保留标识符、float uniform 循环边界、pow 参数及 packed UV varying 现在按可证明类型降低到 GLSL ES。单签名 helper 才允许已知向量参数缩窄；有重载、数组、未知 helper 或不明语义时继续隔离。转换规则保护 `.x` 等成员赋值，完整回归过程中发现的 Fog 转换误判已修复。有关引擎使用的 Shader 方言差别参见 [Wallpaper Engine mobile shaders](https://docs.wallpaperengine.io/en/scene/shader/mobile.html)。

2805836733 的两个字幕 Shader、3003318777 的 sine_wave／water_caustics 以及 3766310551 的一个 Shader 恢复执行；前三项中的前两个场景效果失败降为零。整个样本集效果执行失败由 **31 降为 26**，剩余为缺失 sampler 资源，保留具体来源和诊断。没有删掉失败测试、猜配其他图像或改用 Legacy 掩盖问题。

仍有明显差距，原因分为：缺少公共／包内资源导致效果无法执行；粒子算子、轨迹细分和图集等有界实现不同于原引擎；字体、动态图层及脚本覆盖不足；3D／PBR 能力尚未实现。后续优先补齐有真实来源的 sampler／粒子纹理，再用同输入录像校准粒子、混合、文字度量及脚本，最后推进独立 3D 能力。不能仅按全帧分数调亮画面或对某个素材写位置特例。

### 原生录像诊断

同样的 10 份录像、39 个采样点，以完整 1280×720 RGBA 帧对照，未做位置对齐、裁剪或动画相位拟合。保留源 hash 与实际 PTS。平均诊断 fidelity 如下：

| Scene | 视频／反馈阶段 | 本阶段 |
| --- | ---: | ---: |
| 2645592994 | 91.61% | 92.72% |
| 2835498461 | 74.71% | 74.71% |
| 2910422008 | 84.75% | 84.78% |
| 3014351069 | 90.79% | 91.33% |
| 3351179520 | 71.74% | 71.88% |
| 3403771915 | 89.78% | 89.91% |
| 3463692991 | 64.29% | 64.29% |
| 3566880847 | 89.63% | 90.45% |
| 3610728777 | 88.51% | 88.55% |
| 3761159935 | 85.48% | 85.60% |

这些是诊断指标，不是正式 Native 等价认证。录像没有覆盖此次三张截图及 Shader 修复场景，且输入／录制原点不完整；Dorothy 的对照是相同视频资源的解码验证。未知差距仍需受控原引擎录像和相同属性／音频／指针输入来区分。

### 回归、暂停策略与交付

完整采集 **70/70 Scene：3 pass、62 bounded-degradation、5 unsupported**，没有新增状态退化；70/70 重复 t=0 抓帧像素精确一致、缓存身份不变，没有 WebGL context loss。完整批次为 `/private/tmp/nanomusic-scene-visual-corpus-final-12`；录像诊断为 `/private/tmp/nanomusic-scene-native-visual-diagnostic-12`。

实机暂停检查发现冻结副本显示时遗漏输出颜色转换，导致画面变暗，已补齐 Three.js 的 canvas 颜色转换，复制到线性 FBO 时仍保持线性。随后根据用户 10 月 12 日的反馈，Mac 播放页将音乐时钟与壁纸时钟分离：暂停仅停止音乐，Scene／内封视频／外部视频仍继续渲染；脚本的 media.playing 仍为真实暂停状态，音频桥拒绝暂停后的旧频谱。窗口隐藏／最小化、Reduce Motion 继续遵循原节能策略，暂停音乐时 Scene 仍按现有 Mac 15 FPS 上限运行。Windows 默认继续保留原来的暂停冻结策略。

70 包矩阵和录像指标完成于批次 12；其后只修改暂停副本的输出转换及 Mac 播放策略，不改正常播放的 Graph Pass、Shader 或资源转换。最终策略另行通过自动测试、Windows 对比和真实界面验收，未把批次 12 冒充最终暂停策略的采集结果。

最终 **510 项 Scene、24 项 Mac、53 项 Rust 测试通过**，Rust 默认忽略三项素材测试；新加入的真实视频复制测试另行显式执行并通过，两个既有素材测试保持前阶段的显式验证记录。Windows 24 组页面 SSR 与 `41b1a95`、6 组 Video／Web／Scene 播放／暂停 SSR 与 `b5c7a1f` 一致。Mac 离线锁定依赖 universal release 已构建，arm64／x86_64 及严格签名完整性检查通过。Intel、旧 macOS 及 Windows GPU 真机仍未实测。

最终实机验收：三张截图对应素材均正常显示；播放真实音乐并自动切换歌曲，保留 423 首资料库和原有四首队列。最终版暂停《来自尘埃的光》后音乐进度稳定在 45.29692 秒，间隔观察 Nissan 雨和轮胎粒子继续运动、Dorothy 切换裙装而进度不变。暂停状态切换到 Namakxin，完成已加载场景的原生全屏进入／退出、最小化及 ⌘0 恢复，场景和暂停状态均保留，画面继续渲染。新版保持前台运行，供用户查看。

完整逐场景状态、重复抓帧、内存、源／缓存 hash、逐帧录像指标、测试及交付记录见 [scene-visual-repair-2026-10-11.json](scene-visual-repair-2026-10-11.json)。本机临时产物可能被系统清理，原始资源可用于重现；资源包、录像及截图不加入 Git。

## 后续阶段：公共资源接入与粒子语义修复（10 月 12 日）

本阶段以 `7605676` 为基线。用户提供的 `/Users/cevil/we engine/assets` 已通过现有设置窗口接入，作为 `user-assets` 资源根持久保存。解析仍优先使用 Scene 包；公共资源按路径查找并保留来源及内容 hash，不按场景 ID 替换图像。原始资源目录的 2,945 个文件、79,577,924 字节逐文件 SHA-256 与接入时清单一致，未复制到 Git，也未改写用户素材。

### 资源与 Shader 输入

生产渲染器与采集器同时登记外部 Shader 的逻辑路径和已批准的解析路径，修复 `genericimage3` 已找到文件但运行时仍按绝对路径查不到源码的问题。`_rt_FullFrameBuffer` 明确绑定到当前图层之前的 SceneColor，输入边进入 Render Graph 并参与资源寿命管理；输出发生别名时继续使用既有独立快照，不能读取尚未完成的最终画面。70 个图编译检查中的 1,844 条新增 SceneColor 输入边均被正式声明。

Manifest 25→26，重建旧缓存的资源分类。FullFrameBuffer、MipMappedFrameBuffer、shadowAtlas、lightCookie alias 和 Composite 的 a／b 目标属于运行时资源，不再作为磁盘缺失文件搜索。这只修复资源分类：MipMap／光照／阴影接口仍需对应后端实现，未因此声称 3D/PBR 兼容。未知 `_rt_*` 路径继续报告缺失。

### 粒子修复依据

依据用户提供的 `genericparticle`、`common_particles.h`、`common_fragment.h` 接口，修正以下确定性语义：折射保留粒子颜色并乘 SceneColor，只有颜色纹理的 REFRACT 也可执行；压缩 normal 使用 A/G 方向及 R 位移遮罩，RG normal 必须具有完整 R/G 数据通道；使用已投影的粒子 right/up 切线和 authored 折射强度，移除之前经验性的像素限幅。贴图恢复正确 UV 方向及单帧长宽比，SpriteTrail 沿素材向上的轴延伸并随速度旋转。

粒子序列按生命周期和 `sequencemultiplier` 计算连续帧，支持 `noframeblending`；RandomFrame 固定于出生帧。TEX 图像的帧时长不控制粒子播放速度，这与 [Wallpaper Engine SpriteSheet 文档](https://docs.wallpaperengine.io/en/scene/particles/tutorial/spritesheet.html) 及 [粒子通用参数](https://docs.wallpaperengine.io/en/scene/particles/component/general.html) 一致。移除无 authored 绑定时额外叠加的音乐运动速度及亮度，以免真实音乐改变原场景不应响应音频的粒子。

`turbulentvelocityrandom` 从持续位置摆动改为出生时的初速度，读取声明的 speed、phase、timescale、forward／right。原生 CPU 噪声算法及省略字段的 speed 默认值尚未确认，因此继续明确报告近似及默认值缺口，不用某个 Scene ID 的猜测数值掩盖。3014351069 的画外火星发射器仍受此问题影响，不能宣称火星已完整恢复。

8 个独立合成 Scene 在实际 WKWebView/WebGL 中通过：零 R normal 遮罩与背景四帧逐像素一致；单纹理折射保留绿色颜色，背景 `(51,102,153)` 得到 `(0,102,0)`；TEX 帧时长 1／10 的两个粒子序列四帧一致，关闭混帧后保留离散颜色；2:1 素材正确显示对应宽高；向上 SpriteTrail 沿垂直速度延伸。合成测试仅验证接口语义，不作为原引擎还原度认证。

补修严格预处理器中的宏存在性问题：未声明的宏在数值 `#if` 中按零处理，但不能因此成为 `#ifdef`／`defined()` 中的已定义宏；显式零值宏及源码自定义宏保留语义。外部 `genericimage3` 不再错误要求 `BONECOUNT`。同时绑定未调色图像的中性 `g_Color4`，修复 Shader 编译成功后仍输出全透明的问题。3113287126／3457847349 的真实 GPU 探针恢复健康画面，效果失败为零；前者仍缺少 MDLV0017 Puppet 图层，不能视作完整角色恢复。

最终逐帧检查修正了折射切线组合的转置错误：按原 `genericparticle.frag` 的向量组合计算，保留 GLSL Y 方向转换。独立正／负 90° 用例的中心蓝通道分别为 114／140，四个时点均一致；全部 9 个执行折射的真实 Scene 已重新采集，其余 61 个 Scene 不执行这段修改。

### 最终回归、原生对照与交付

Scene **513 项**、Mac **24 项**、Rust **54 项**测试通过，Rust 默认忽略三项素材测试。Windows 24 组页面和 6 组外部视觉页面 SSR 均与既有基线一致。离线 universal release 已生成并同步至 `src-tauri/target/release/bundle/macos/NanoMusic.app`，arm64／x86_64、最低 macOS 11 和严格签名检查通过；Windows GPU 真机未实测。Mac 继续渲染的暂停策略和沉浸式播放页实现没有修改。

最终合并 **70/70** Scene：**6 pass、61 bounded-degradation、3 unsupported**，相对上一阶段的 3／62／5 没有新增兼容状态退化。效果执行失败 **26→0**；70 个重复 t=0 均逐像素一致，无 context loss。公共资源恢复 62 种、451 条跨场景引用，实际渲染粒子节点 **434→539**。仍真实缺少 `materials/newproperty25.tex`、`materials/newproperty26.tex` 和 `fonts/dianyingzimuti-2.ttf`，没有用其他资源冒充。三项 unsupported 为 3288381550／3471294034／3509243656。

最终证据组合为批次 22 的 69 个普通包、批次 23 的 Luna `gifscene.pkg`，并以批次 24 覆盖全部 9 个折射场景。最后的修改仅位于 normal 位移分支，未执行该分支的其他 61 个包保留对应采集，报告逐包保留真实产物路径及 hash。没有把锁屏中断的批次 18 或中间候选冒充最终结果。

10 份原生录像、39 个采样点按完整 1280×720 RGBA 对照，保留实际 PTS、录像／候选 PNG 的 SHA-256；没有裁剪、缩放、位移对齐或相位搜索。平均诊断 fidelity 如下：

| Scene | 上一阶段 | 本阶段 |
| --- | ---: | ---: |
| 2645592994 | 92.72% | 91.50% |
| 2835498461 | 74.71% | 73.94% |
| 2910422008 | 84.78% | 85.00% |
| 3014351069 | 91.33% | 91.44% |
| 3351179520 | 71.88% | 68.34% |
| 3403771915 | 89.91% | 90.79% |
| 3463692991 | 64.29% | 64.29% |
| 3566880847 | 90.45% | 88.83% |
| 3610728777 | 88.55% | 88.32% |
| 3761159935 | 85.60% | 85.22% |

**六个场景的诊断平均值下降，不能声称整体还原度提升。** 3351179520 的近景玻璃雨滴及折射明显偏强；资源恢复让此前缺失的层真正进入渲染，也暴露出粒子朝向、发射／尺寸算子、属性及 CPU 模拟契约尚未校准的问题。候选使用项目默认属性；录像的对应属性、时间原点、预热、音频与指针未被确认，因此既不能将差异全部归因于模拟，也不能假设关闭雨层就等价于 Native。下一阶段应以相同输入核对这些接口；3014351069 画外火星和新版 MDL／3D 能力继续保留缺口。本轮技术执行修复不等于 Native 视觉认证。

最终通用版已重新启动并完成实机检查：播放《来自尘埃的光》，保留 423 首资料库、4 首队列及沉浸式播放页。暂停音乐后进度保持 **60.12328 秒**，Nissan 雨和轮胎轨迹继续运动；原生全屏进入／退出、⌘M 后 ⌘0 恢复保留场景及暂停状态。暂停切到 Luna 后，视频主图、真实 Sakura 花瓣及 halo 继续更新，进度不变。新版保持前台运行于 Luna 页面供用户查看。

完整逐场景状态、资源来源、重复抓帧、源码／包 hash、原生逐帧指标及界面记录见 [scene-public-assets-particles-2026-10-12.json](scene-public-assets-particles-2026-10-12.json)。本机采集目录为 `/private/tmp/nanomusic-public-assets-particles-final-22`、`/private/tmp/nanomusic-public-assets-particles-media-23`、`/private/tmp/nanomusic-public-assets-refraction-final-24`，录像诊断为 `/private/tmp/nanomusic-public-assets-native-diagnostic-24`。临时目录可能被系统清理，原始资源保持只读，可重新生成；所有本次 Shader 和资源修复均按接口实现，没有 Workshop ID 分支。


## 2026-10-12：粒子与折射校准、Miku 加载遮挡和场景切换生命周期

### Miku 白色遮挡的确定性原因

3493992395（Miku 清平乐）实际播放页的初始化顺序与旧采集器不同：播放状态、ResizeObserver 和媒体更新在 `load()` 完成前已启用。资源图建立后仍需异步准备纹理及 WPE shader，此时尺寸更新执行了半成品图；16 个效果被记录为 `shader-program-unavailable`，原子的失败回退随后一直沿用。音频圆环 151／180 的输入是白色 solid，失去 `BGTRANSPARENT` 和圆环 shader 后变成不透明长方形。此前针对黑色 solid、画幅和 Retina 比例的正常离线截图未覆盖这个初始化次序，不能证明实际播放页正常。

新增 `--live-startup` 采集模式直接构造 resource-graph，在加载前启用播放并每 16ms 更新尺寸。移除加载门控的因果对照（批次 46）复现 16 次失败及白色遮挡；修复后的批次 45 在 Miku、Rapi、Nissan 的同一流程中均为零启动效果失败，实际后端为 resource-graph，上下文可用，Miku 角色完整显示。批次 43／44 曾错误从 legacy 构造，不能用于这个结论。

`SceneRuntime` 现在仅在当前加载代次完整准备后提交图和启动动画；取消代次的错误不能被“可选素材失败”的 catch 吞掉。旧后端取消纹理、shader 的异步准备，迟到的纹理立即释放，不再注册到旧场景。Mac 在移除上下文事件监听及完成资源销毁后显式释放旧 WebGL 上下文，减少连续切换遗留的驱动资源；Windows 不执行此平台分支。已丢失上下文也会取消异步准备。切换黑屏的 WebKit 进程原因没有得到系统崩溃报告佐证，因此以生命周期修复与实机切换结果为依据，不能声称所有黑屏都有同一个驱动原因。

### 正式版与开发采集的 shader 分支差异

修复白色遮挡后，正式版仍呈现整幅散景模糊，开发版同包截图却清晰。实际编译审计发现：`VERTICAL=1` 且 GLSL 明确读取 `g_Texture1`，但运行时将该 sampler 从 active 列表中删掉。两个垂直模糊 pass 的清晰输入因而未绑定；shader 继续执行且没有 GL 错误，所以仅统计“效果失败为零”不能发现这个问题。

根因是 `wpeActiveCodeReferencesIdentifier()` 和 varying ABI 扫描通过动态 `Function` 判断 `#if`。正式构建的 CSP 禁止动态求值，异常被吞掉后所有数值分支均误判为 false；开发环境允许执行，因此采集未暴露正式版差异。这是通用 shader 兼容缺陷，不是 Mac 绘图能力或素材画风的差异。

两处扫描现使用 Acorn 解析数值表达式，并在受限 AST 上计算算术、比较、逻辑、位运算和 `defined`，不执行函数调用、赋值或属性访问，不修改 CSP。回归测试主动让 `globalThis.Function` 抛出 CSP 异常，确认活动 sampler 和 varying 对齐仍正确。实机修复后两个 pass 都绑定 `g_Texture0/1/2`，Miku 清晰且持续运行没有白色遮挡，作者的后处理和音频圆环保持开启。修复前编译审计与修复后运行记录分别为批次 54／56。

### 本阶段其他已完成修复

Rapi 2910422008 主角使用 10×8 TEXS 动画图集。旧 autosize 在整张图集上裁出 UV，之后再应用动画帧比例，二次缩小进入透明角落；现按单帧 419×900 计算，静态 MDL 不套此规则。主角已在 Mac 实机及加载采集中恢复。

吟霖 3262847205 是 video 项目，不是 Scene shader。原始 4K／60fps H264 AMF 文件由 AVFoundation 正常解码，但 WKWebView 出现底部绿色。Mac 对已确认的这类编码生成内容寻址的 HEVC 缓存，以临时文件、容器验证及原子发布完成，保留原文件。缓存维持 3840×2160／60fps／902 帧，但有损重新编码且首末 PTS 不完全一致；不称为无损复制。原始 SHA-256 保持不变，真实素材集成测试通过，实际播放绿色已消失。Windows 路径保持原实现。

粒子补齐 X／Y 倾斜、轴向角速度、尺寸指数、发射方向符号、多个吸引子及重复尺寸算子；背面粒子不再剔除。缺省 alpha random／fade 参数保留显式值并补充缺省解析。湍流改为 Three 提供的 MIT ImprovedNoise 连贯空间／时间采样，速度作为振幅；仍属于近似实现，未证明与原引擎噪声内核一致。法线资源缓存按用途区分，并按原公共 shader 的压缩 AG 法线及 R 遮罩、X 偏置 0.965 校准。

五个独立合成包的真实 GPU 测试验证：共用和独立法线资源逐像素一致；正面和 180° X 倾斜背面的绿色粒子实际可见且一致；BC3 压缩法线四个时点的中心色符合预期（误差≤2）。共 12 项语义断言通过，不能将合成测试当作 Native 还原度认证。

### 原生录像对照与剩余边界

本阶段原生诊断仍使用 10 份录像的 39 个完整 1280×720 RGBA 采样点，不裁切、不缩放、不寻相位。相对上一阶段的平均 fidelity：

| Scene | 上一阶段 | 本阶段 | 变化百分点 |
| --- | ---: | ---: | ---: |
| 2645592994 | 91.504 | 91.842 | +0.339 |
| 2835498461 | 73.940 | 73.940 | 0 |
| 2910422008 | 85.001 | 85.952 | +0.951 |
| 3014351069 | 91.437 | 91.625 | +0.187 |
| 3351179520 | 68.342 | 72.135 | +3.793 |
| 3403771915 | 90.791 | 90.952 | +0.161 |
| 3463692991 | 64.292 | 64.292 | 0 |
| 3566880847 | 88.830 | 89.809 | +0.979 |
| 3610728777 | 88.316 | 88.160 | −0.156 |
| 3761159935 | 85.217 | 85.295 | +0.077 |

七个提升、两个不变、一个下降。玻璃近景折射仍比录像强；关闭雨层的诊断不能证明原生属性也是关闭。原生录像缺少已确认的属性、指针、音频和模拟起点，Miku 更没有对应原生录像，因此不认证视觉一致。真正缺失的两张 `newproperty` 纹理、字体、新版 MDL／3D 及画外火星仍保留诊断，未用替代资源掩盖。

逐场景采样、原生对照、源文件与构建 hash、实机验收及加载回归见 [scene-particle-calibration-2026-10-12.json](scene-particle-calibration-2026-10-12.json)。批次 29／31 为完整普通采样（70 Scene，539 个粒子节点，零效果失败，重复 t=0 均相同）；状态 3 pass／64 bounded-degradation／3 unsupported，部分状态因新增“近似默认值”诊断变严，不能按技术分类推断视觉还原度。

### 最终加载回归与正式版启动验收

最终源码的批次 57 使用 `--live-startup` 完整重新采集 **70/70** Scene：加载前启用播放，每 16ms 更新尺寸；启动和后续采样均为零效果失败、零上下文丢失，70 个重复 t=0 均逐像素一致，实际渲染 539 个粒子节点。状态仍为 **3 pass／64 bounded-degradation／3 unsupported**，所以兼容门禁返回非零；所有采集成功不代表所有场景已完整兼容。280 张 t=0／1／5／10 PNG 的 SHA-256 与批次 29／31 全部一致，原生录像诊断指标因此继续对应最终候选像素。启动截图、逐包报告与 hash 已在 JSON 中更新为批次 57，没有用开发版零错误代替正式版视觉检查。

Scene **524 项**、Mac **24 项**测试通过；Rust **56 项**通过、4 项默认忽略，真实 AMF 素材另行测试通过。Windows 24 组页面和 6 组外部视觉页面的 SSR 与基线一致；Windows 原生编译及 GPU 真机未实测。Windows 界面、沉浸式播放页和 Mac 暂停音乐后继续渲染的策略均保留；通用 shader 与资源生命周期修复也覆盖 Windows 的同类问题。

正式 universal release（批次 58）重新编译并同步至 `src-tauri/target/release/bundle/macos/NanoMusic.app`，arm64／x86_64、最低 macOS 11 和严格签名检查通过。实际正式版连续切换 **68 次**，Miku 清晰且没有白色遮挡，Rapi 角色完整，吟霖视频无底部绿色，未复现持续切换黑屏。Miku 原生全屏进入／退出、⌘M 最小化后 ⌘0 恢复正常。音乐《来自尘埃的光》暂停于 **21.08856 秒**，切换和恢复后进度不变，花瓣及场景动画继续更新。资料库保留 423 首、队列 4 首，诊断 HUD 关闭；程序保持运行于 Miku 沉浸式播放页供用户查看。连续切换测试不能排除所有驱动或系统环境下的黑屏，尚未实现的场景能力继续保留上述诊断。


## 2026-10-12：隐藏缓冲生产者、内封装 Level 6 视频与文字颜色边界

本阶段恢复了两个此前不支持的场景，技术状态从 **3 pass／64 bounded-degradation／3 unsupported** 变为 **3 pass／66 bounded-degradation／1 unsupported**。这个状态表示真实资源图能执行并呈现画面，不等同于原引擎视觉认证。没有修改 Windows 页面、共享界面样式、沉浸式播放页或 Mac 暂停音乐后继续渲染的策略。

### 两个不支持场景的确定性原因及修复

3288381550「每日一遍：学会爱自己—Genshin 神里绫华」的 TEX 内嵌视频为 4090×2300／60fps AVC High、Level 6。WebKit 报告 readyState=4、正确尺寸及有效时长，但 Canvas 读取同一帧得到 RGBA `[0,0,0,0]`，资源图只显示灰色 clear；AVFoundation 对同一原始 MP4 正常解码。Mac 现在将已验证 SPS 尺寸超过 1920×1080、avcC level≥60 的 AVC 及原有高分辨率 AMF 配置导出为内容寻址的 HEVC 缓存；普通 AVC 不走这个转换。TEX 内视频与独立视频共享该适配，兼容路径排在原始内嵌 MP4 之前，manifest 版本升为 27，使旧缓存刷新。转换入口有 `target_os = macos` 限定，Windows 继续使用原始提取视频。

原始提取视频及兼容副本均为 **4090×2300、60fps、346 帧**；时长分别 5.734 和 5.733333 秒。AVFoundation 在 t=0／1／5 的相同 PTS 采样，平均 RGB 绝对差分别 **0.817／0.588／0.485 字节值**。这是有损兼容缓存，不能称为无损或原生引擎对照；源文件未修改。最终四个 GPU 时点均健康，关键 pass 覆盖率 1，正式版视频主图真实播放、暂停音乐后继续播放，全屏及窗口恢复正常。该 Scene 的 shape/lightshaft 图层仍保留能力缺口。

3471294034「麻匪 巳 UnclePanda」把 915 号隐藏、零缩放／零 alpha solid 用作音频累计缓冲；684／223／356 号可见消费者读取 `_rt_imageLayerComposite_915_a`。此前图编译只保留可见节点，虚拟资源注册了 base，却没有生产 pass，产生三个缺失输入及能力级联，最终黑屏。图现在从实际可见消费者跟随 solid sampler 依赖，构建必需的隐藏生产者及其效果输出，并明确阻止它们参与屏幕 SceneColor 合成；没有消费者的隐藏层仍不执行。回归测试验证处理后缓冲、拓扑次序、未引用层和最终合成的这些接口。

缓冲恢复又暴露出四个真实 shader 编译失败：桌面 GLSL 将 `floor(...)` 隐式赋给 int，在 ES 中需要显式截断；`int(freq)+0.5` 需要截断后再提升为 float；向量便利语法转换把已有 `pastAlbedo.zw` 改成非法 `.xy.zw`。适配现在保留已有 swizzle，显式处理这两个有证据的数值转换。最终该场景 **351 个关键 pass** 全部执行，没有效果失败或回退，人物恢复。正式播放中也观察到真实音乐驱动的频谱响应。恢复后更多真实粒子进入渲染，尚无该场景对应原生录像，不能用项目预览认证花瓣尺寸、密度或全部视觉效果。

### 深灰文字过亮的边界校正

3463692991 的原生 PANDA 标题主色为 `(52,52,52)`，旧程序显示为 `(125,125,125)`。Canvas 已按作者显示色写入字节，文字缓冲又被作为线性颜色进入最终显示，导致额外提亮。不能直接把共享 CanvasTexture 标为 sRGB：作者的 circular_text 等 shader 需要读取原始字节，隐式解码会再次破坏深色文字。

资源图现在保留虚拟文字缓冲的原始数值，仅在可见栅格文字层进入线性 SceneColor 前执行一次显式 sRGB 解码。原生和最终候选标题主色均为 52；字体、排版和动画相位仍有差距。新增两个独立合成包，真实 GPU 四时点共 **8 项断言**：直接文字峰值及不透明像素为 52；虚拟 sampler 仍读到 52/255，检查 shader 的绿像素超过 10 万、红像素为零。测试使用原始自制包，是接口语义验证，不是 Native 基线；只有修正后的批次 72 用于断言，早期试验包不计入素材兼容率。

### 70 包回归、录像对照与剩余能力

最终生产逻辑的加载回归覆盖 **70/70 Scene**，每包 t=0／1／5／10 及重复 t=0。加载前启用播放，每 16ms 更新尺寸；启动与后续均 **零效果执行失败、零上下文丢失，70 次重复逐像素相同**，实际渲染粒子节点 **555**（此前 539）。350 张含重复 PNG 中，200 张与上一阶段完全相同；150 张变化，涵盖两个恢复场景及文字颜色边界相关场景。

批次 68 在 240 秒采集器期限后停止，保留 37 份已完整完成五帧的报告；剩余 33 包在批次 69 以更长期限完成。批次 69 内早期两个自制包排除在用户 70 包统计之外。兼容门禁仍返回非零，原因是剩余 unsupported／bounded 场景；不能把采集成功说成全兼容。每包报告、像素／资源 hash、加载状态及所有未解决诊断均保存在本阶段 JSON 中。2,945 个 WE 公共资产 hash 及 70 个素材包 cacheKey 保持不变。

原生诊断仍为 10 份录像、39 个完整 1280×720 RGBA 时点，不裁切、不重采样、不寻找最佳相位。对比上一阶段的平均 fidelity：

| Scene | 上阶段 | 本阶段 | 变化百分点 |
| --- | ---: | ---: | ---: |
| 2645592994 | 91.842% | 91.842% | +0.000 |
| 2835498461 | 73.940% | 73.940% | +0.000 |
| 2910422008 | 85.952% | 85.923% | -0.029 |
| 3014351069 | 91.625% | 91.625% | +0.000 |
| 3351179520 | 72.135% | 72.136% | +0.001 |
| 3403771915 | 90.952% | 90.953% | +0.000 |
| 3463692991 | 64.292% | 64.271% | -0.021 |
| 3566880847 | 89.809% | 89.809% | +0.000 |
| 3610728777 | 88.160% | 88.145% | -0.015 |
| 3761159935 | 85.295% | 85.295% | +0.000 |

**没有整体视觉还原度提升的证据。** 文字的局部颜色已按源数值和原生样本校正，但整帧指标仍有小幅下降；角色位置、字体尺寸、Cube 粒子、滚动顺序及不同模拟相位继续影响对照。现有录像没有确认项目属性、音频、指针、启动及预热条件，两份新恢复场景更未提供对应录像，保持诊断边界。玻璃雨滴折射、湍流与真实 Native 模拟内核差距仍待后续控制变量验证。

唯一仍 unsupported 的 3509243656「三体实时演算」使用透视相机、世界单位、静态 MDLV16／23 网格和共享状态物理脚本。已识别公共 `solidlayer_depthtest`，减少无关模型隔离，并加入明确透视相机缺口诊断；四帧仍为黑色，不视为修复。下一阶段需要真实静态网格／submesh、相机矩阵、深度及材质和脚本能力，不能以默认 1920×1080 正交画幅或预览图替代。Cube 粒子、新版 MDL、部分场景查询及真正缺失的素材／字体仍保留对应诊断。

### 编译、平台和正式版验收

Scene **527 项**、Mac **24 项**测试通过；Rust **57 项**通过、4 项默认忽略。Windows 24 组页面及 6 组外部视觉页面 SSR 与既有基线一致；本机未进行 Windows 原生构建／GPU 实测。通用 shader／资源图修复按接口实现，不含 Workshop ID 分支；Windows 界面及功能入口未改动，Mac 视频转码入口有平台限定。

最终通用正式版批次 **74** 已编译、严格签名校验并同步至 `src-tauri/target/release/bundle/macos/NanoMusic.app`，包含 arm64／x86_64，最低 macOS 11。正式版连续切换 **127 次**，Miku 清晰、无白色矩形，两份新场景恢复，无持续切换黑屏。神里绫华全屏进入／退出、⌘M 后 ⌘0 恢复保留场景及暂停状态；UnclePanda 人物、音乐响应及暂停后粒子运动已实际观察。资料库 423 首、队列 4 首，最终《精忠报国》暂停于 **54.19593 秒**，视频仍继续播放，诊断 HUD 已关闭；程序停留在神里绫华场景供查看。

早期一次普通版验收出现底部留空；临时诊断版测得画布及所有祖先均为 1280×820，正式版重新构建、启动及全屏／切换后未再出现。尚未建立确定性因果，因此只记录为观察项，不声称添加 DOM 诊断字段修复了布局。连续切换测试也不能排除所有驱动环境下的黑屏。

完整证据见 [scene-resource-compatibility-2026-10-12.json](scene-resource-compatibility-2026-10-12.json)。采集根目录为 `/private/tmp/nanomusic-scene-next-corpus-68`、`/private/tmp/nanomusic-scene-next-corpus-69`，颜色语义验证为 `/private/tmp/nanomusic-text-color-gpu-72`，录像诊断为 `/private/tmp/nanomusic-scene-next-native-68`。临时目录可能被系统清理；源素材保持只读，报告保存 hash、参数及重建入口。
