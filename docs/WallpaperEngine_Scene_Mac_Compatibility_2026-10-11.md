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
