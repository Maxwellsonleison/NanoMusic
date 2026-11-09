# Android 独立 3D 模型：审查与真机验收

最新状态：本轮目标驻留优化与整体 M3 均为 **PARTIAL**；有测得的分配下降，但帧率、尾延迟、热稳定性未全部达标，并保留一次原因未明的三体显示失败。最新同包证据见[可见水波与目标驻留](#可见水波与目标驻留2026-10-27)。下文按阶段保留旧包历史，不用旧包 PASS 补齐本包验收。

## 实际审查

以下是本轮修改前的代码基线；新增模型路径与最终验证分别记录在后文。

- 共享 `sceneIr.ts` 仅识别 image、text、particle、audio 和 light；源文件 `model` 被排除为 unknown。
- Rust 已发现模型材质，但模型节点的 resourcePath、materials 和 referencedByNodes 为空。旧缓存 modelLayers 计数也不正确。
- `sceneRuntime.ts`、`sceneGraphBackend.ts` 已有统一的线性 SceneColor、图执行器、SceneScript、父子变换及灯光输入，可以增加独立模型绘制通道。
- 现有图片 Puppet 解码器以蒙皮为中心，不能作为独立模型的通用解码器使用。实际模型包含 MDLV0016（Cube、Hollow Cylinder，无 bounds）和 MDLV0023（其他模型，有 bounds），均为 48 字节 position/normal/signed tangent/UV；索引包含 uint16 和 uint32。
- 地球使用两个透视模型及 generic4/chroma4 材质；三体使用完整 3D 相机、8 个模型、脚本轨道和动态纹理，其中一个模型有 520192 个顶点；UnclePanda 使用 7 个共享 Cube 几何实例及音频响应灯光。

原始证据保存在 `tests/.android-3d/`。模型和材质从手机实际导入缓存读取，未用项目预览作为运行资源。首次复制三体大模型超过测试工具默认 16 MiB 缓冲区，已提高只读证据复制上限；原文件未改动。

## 最小改造

1. 新增独立、严格边界检查的 MDL 几何解析模块，保留真实顶点、法线、切线、UV、索引和材质路径；不改图片 Puppet 的既有解析路径。
2. 为共享 SceneIR 增加 opt-in 模型节点和相机描述，默认关闭，Android 明确启用。补齐真实材质依赖；复用脚本、用户属性、父子变换和纹理资产机制。
3. 新增图内模型绘制 pass，按原图层顺序进入 SceneColor。独立模型所有者负责真实材质、深度、相机、缓存及释放；复用已导入的 generic4/chroma4 shader 和现有 WebGL shader 转换器。
4. 2D 场景中的透视模型使用与设计画布匹配的透视投影；完整 3D 场景使用源 camera eye/center/up、fov/near/far。模型间共享深度，透明层保留原混合语义。
5. 完成真实绘制后才更新支持状态。任何模型解析、材质编译或绘制失败都保留失败证据，不使用预览图、提示或替代球体冒充模型完成。

## 实施与验收顺序

地球 → 三体 → UnclePanda。每项记录真实模型节点、顶点/三角形数量、材质编译、实际 draw call、相机/世界变换、连续帧画面和横竖屏截图。三体还验证轨道变化、动态纹理与 32 位索引；UnclePanda 验证共享几何及真实音频响应。之后运行既有桌面构建、核心测试，以及普通 Scene 和视频切换回归。

默认关闭的新能力不得改变桌面原有图片、Puppet、粒子和视频行为。模型缓存按路径复用，显存与异步加载随场景切换释放，隐藏模型保留可切换能力。

## 实际实施

- `sceneModel.ts` 单独解码真实 MDL，检查文件边界、材质路径、有限数值与索引范围。MDLV0023 的 uint32 索引保留到 GPU，未改为替代球体或图片。
- `visuals.rs` 从 MDL 的材质表补齐旧缓存中的模型依赖。只更新返回值中的派生字段，不清除旧缓存、音乐或导入资产。
- `sceneIr.ts` / `sceneRenderGraph.ts` 增加显式 model-layer；独立所有者接入同一线性 SceneColor 和动态图依赖。普通图片、Puppet 和桌面入口保持原有默认路径。
- `sceneModelRuntime.ts` 复用原 generic4、chroma4 材质源码和原 BRDF，通过 LightingV1 接口传递方向、点、聚光灯。支持实际相机、父子变换、模型深度、透明层、真实纹理、共享几何及切换释放。Earth 的模型视锥按实际 bounds 收紧，避免微小 near plane 导致地表和云层深度冲突。
- `sceneModelShader.ts` 收集模型头文件内的 uniform，同时保留共享转换器对引擎公共头文件的处理。模型和深度程序主动读取 GPU 链接结果；编译失败不能算加载完成。
- 作者脚本超过原 Opcode VM 的范围：Earth 使用 `%=`，三体有约 35 KB、29 个 for 循环的实际求解脚本，Cube 使用完整 JS 的指针旋转脚本。新增仅在 Android 独立模型场景启用的 QuickJS/WASM 后端，保留作者脚本主体，仅转换 ES module 的 imports/exports 包装。桌面和其他 Scene 继续使用原 VM。
- 新后端限制 48 MiB JS 堆、512 KiB 栈、256 个绑定、每段 64 KiB / 合计 2 MiB 源码、2048 个动态图层，并检查执行时间和输出。未向客体暴露 DOM、文件、网络、Tauri 或宿主 eval。当前动态图层只接受实际调查过的作者轨迹图像契约。
- 三体轨迹读取原 `models/ta.json`、材质、TEX 和 genericimage3 shader，通过实例化绘制；位姿来自作者求解器，使用固定大小 Float32 缓冲区传递，不用宿主模拟轨道。普通状态仍按边界检查后的 JSON 传递。
- Android 独立模型场景中，原始 LUT shader 的 rgbmask 数据表使用正确的上传方向和颜色空间，保留作者的 blend mode。此修复通过模型入口限定，不改变桌面路径。
- 诊断入口 `__nanomusicSceneTrace(true)` 只读取模型矩阵、脚本与计数，不执行整幅 GPU 读回；普通完整 trace 保持旧行为。真实音频采样必须使用该轻量入口，避免诊断本身阻塞 PCM 桥接。
- Android Scene 不使用 project preview 图作为加载或失败回退。模型像素探针是显式请求的一次性 GPU 读回，不在正常逐帧播放中持续读回。动态执行失败会停止该场景并上报失败，不能留下静止画面冒充 ready。

新增依赖仅为固定版本 `quickjs-emscripten-core@0.32.0`、`@jitl/quickjs-wasmfile-release-sync@0.32.0` 及其 FFI types。Android CSP 单独允许 WASM 编译；未放开宿主 JS 的 unsafe-eval，也未更改桌面 CSP。

## 验证方法与当前证据

证据目录：`tests/.android-3d/`。每次安装使用固定的 APK 副本，并记录手机已安装 APK 的 SHA-256。模型记录真实 MDL 哈希、顶点/三角形数、索引类型、世界矩阵、GPU draw call 和可见模型的非零像素。矩阵和画面取自物理手机 WebView，非浏览器模拟。像素探针读取模型 pass 的真实渲染目标，早于轨迹和最终构图；最终屏幕另存原生截图。竖屏沿用原有 cover 裁剪，UnclePanda 位于设计画布边缘的 Cube 可能被裁出屏幕，未移动作者的模型布局。

设备沿用已授权的 OnePlus PLU110 / Android 16 / ColorOS 16.0.10。蓝牙耳机仍按用户要求不推进。

| 场景 | 实际模型范围 | 已取得的阶段证据 |
| --- | --- | --- |
| Earth | 2 个模型、2 份几何，各 7379 顶点 / 14160 三角形 | `final3-earth/results.json`：两个模型均有像素输出和旋转变化，横竖屏；云层无深度块状闪烁 |
| Three Body | 8 个模型、8 份几何；其中球体为 520192 顶点 / 260096 三角形、Uint32 索引 | `final3-threebody*`：4 种背景预设、全部 8 个模型、横竖屏通过；6K 背景开启作者轨迹并持续运行 90 秒通过 |
| UnclePanda | 7 个 Cube 共享一份 24 顶点 / 12 三角形的真实 MDL | `final3-uncle-ui1/results.json`、`final3-uncle-ui2/results.json`：原项目 3D 属性开启后，两套布局分别 3 / 4 个模型均有真实像素，13 个点光源，横竖屏 |

最终 ARM64 Debug APK：`tests/.android-3d/artifacts/NanoMusic-Android-Scene3D-debug.apk`，182651144 字节，SHA-256 `1783c74225054395055c57c70f2c1fab73320dfebb9cb573d9a783d4454086ae`。包名 `com.nanomusic.player`，0.1.0 / versionCode 1，minSdk 24 / targetSdk 36；v2 签名校验通过，已用该固定副本安装启动。16 个 JS / CSS / WASM 文件从真机安装应用实际取回，与本次 `dist` SHA-256 全部一致。启动证据为 `final3-device/`；最终代码构建日志为 `final3-android-build.log`、`final3-mac-build.log`。

原生音频联动见 `final3-native-model-audio/results.json`：同一 30 秒 / 48 kHz / 440 Hz 验证音频的 19 个样本中，18 个有有效 PCM 频谱，主峰在桶 18–19；12 个样本观察到共享音频能量输入，真实 Cube 679 的最大缩放差为 4.2126。只用相同 mediaId 的样本计算这些结果，自动下一曲后的样本保留但不计入验证音频。实际链路为 Media3 PCM → 既有 SceneAudioBridge → 作者原脚本 → 原始 MDL 世界矩阵，没有注入模拟频谱。此项证明联动发生，不等于稳定低延迟性能通过。

最终三体长测的脚本池为 1601 个动态图层，1596 个轨迹实例绘制；90.74 秒时最后 120 帧的脚本平均 33.49 ms、峰值 55.70 ms。音乐暂停时沿用移动端 15 FPS 预算，记录的平均帧间隔为 68.82 ms；不将渲染调用计数当作屏幕 FPS。长测结束及旋转后均无脚本 fatal、模型绘制失败或 WebGL context lost。

最终同包全库回归：**70 Scene / 76 视频，146 PASS**，每项覆盖横竖屏，共 292 次方向检查；逐项结果及实际手机截图为 `final3-all-visuals/results.json`、`final3-all-visuals/screenshots/`。全程约 29 分钟，主进程 PID 保持 19196；检查实际加载、帧推进、资源切换和旋转恢复，不代表与原生 Wallpaper Engine 逐像素一致。三个模型 Scene 另有上述逐模型像素和 7 组定向验收，不能仅用普通 Scene ready 状态替代模型证据。

最终日志为 `final3-logcat/`：应用与原生播放器进程均未发现 FATAL、Rust panic、OOM 或 ANR，crash buffer 为空。已恢复原有歌曲、队列、暂停状态和位置，并恢复自动旋转；手机保留 Earth 实际渲染画面。未清除音乐、导入资源或用户缓存。

机器可读汇总：[model3d-verification.json](model3d-verification.json)。汇总核对全部 **17 个模型实例 / 11 个原始 MDL 文件** 的 SHA-256 与最初只读复制的文件一致，并核对每个模型至少在一个实际预设中产生非零颜色和 alpha 像素。APK、原始模型、构建日志和手机截图按仓库约定保存在忽略的 `tests/.android-3d/`，未将用户资产加入源码。

UnclePanda 原作者的 `3D` 开关默认是关闭的。验收通过现有「主题与插件 → Scene 项目属性」开启它，并分别切换 UI 1 / UI 2；没有把关闭状态描述成模型已显示。三体原作者入场动画约 8 秒，模型验收等待入场结束后才抓取像素。

桌面阶段检查已取得：前端构建、macOS `.app` 构建及严格签名校验、Rust **108 PASS / 5 ignored**、共享 Scene **622 PASS**，mac **37 PASS**、extensions **136 PASS**、native media **2 PASS** 和 contracts 检查。最终 Android 包和 macOS `.app` 均已从同一份最终产品代码构建；构建按顺序执行，避免共享 `dist` 被并发重写。桌面验证范围为构建、签名和既有自动回归；本轮未在 macOS 上逐场景人工重测，Windows/Linux 未构建。

## 失败与修复记录

| 真实失败 / 误判风险 | 原因与处理 |
| --- | --- |
| 大模型只读复制 ENOBUFS | 28 MB 文件超过工具默认 16 MiB 输出限制；只提高该证据读取的缓冲区 |
| Earth 有 draw call 但黑底 | 模型绘制的自动清屏状态、云层头文件 uniform 未接入；保存/恢复状态并补齐完整 ABI，改用像素证据验收 |
| 头文件重复导致 GL 0x502 | 自行展开了引擎公共头；保留原公共头规则，独立模型头去重，真机重新编译和链接 |
| 云层出现块状缺口 | .01 near plane 在巨大世界坐标下损失深度精度；模型视锥拟合实际 bounds |
| Earth 全画面偏青 | LUT 被作为普通图片翻转/解码；恢复原数据表采样契约 |
| 三体父组矩阵出现非有限数值 | 作者 scale 脚本返回 scalar；按原 Vec3 属性类型广播，不丢弃作者脚本 |
| 三体早期仅看到光效 | 入场尚未结束，模型在镜头后方；等待原动画完成，并逐模型检查像素，不能将普通 ready 当作 3D 通过 |
| UnclePanda 没有可见模型 | 原项目 3D 默认关闭；用实际项目属性控制开启和切换布局 |
| 安装签名摘要不一致 | 一次安装与打包重叠，固定 APK 副本后按构建完成 → 安装的顺序重试成功 |
| 满轨迹池停止动画 | JSON 位姿序列化触发执行时限；保留两次失败长测，改为直接写入固定二进制缓冲区，使用 80 ms 帧执行上限；最终包重新通过 90 秒持续运行验收 |
| 自定义天空盒缺少 `_rt_imageLayerComposite_589_a` | 模型 pass 未声明采样器输入，图裁剪了真实背景图层；将实际采样资源加入模型 pass 依赖，并加入回归测试。最终包该预设横竖屏通过 |
| Rust 嵌入前端时找不到 JS 文件 | 并发桌面和 Android 构建重写共享 `dist`；串行重新构建两平台成功 |
| 音频联动采样频繁过期 | 完整 trace 会同步读回 GPU，持续采集干扰界面和 PCM；新增不读回的模型诊断入口，重测取得 18 个真实验证音频频谱帧和模型缩放变化。诊断期间仍有丢弃的延迟帧，不将其标记为低延迟性能通过 |
| 音频频率断言在尾部失败 | 30 秒验证音频自动切到下一曲；保留跨曲原始样本，仅对相同 mediaId、相同 duration 的验证音频样本检查 440 Hz，同时仅用这些样本验证模型响应 |
| 触摸测试的按下断言为 `undefined !== 1` | 共享状态快照未包含 `c_down`，且诊断仅返回前 64 个数值共享字段；没有将缺失状态视为成功。实际验收只计入指针移动和作者视角跟随，按下/松开回调保留未验证。重复手势还曾与上次终点比较而误报，改为比较本次按下位置与移动位置 |

## 支持边界

本轮支持实际调查的独立静态 MDLV0016 / MDLV0023、单材质 mesh 和 generic4 / chroma4 材质组合。多材质 mesh、独立骨骼/变形模型、其他模型 shader、需要模型阴影的场景、非空相机路径及任意动态图层资产不在本轮完成范围；不能据此承诺任意 Workshop 3D 项目兼容。

三体自定义天空背景读取作者原始 `CUbg.tex`；该默认资产实际解码为纯白，并非应用替代图。选择用户自己的天空图片尚未新增或验证。触摸验收证明真实指针移动和作者视角跟随；按下/松开脚本回调没有独立验收证据。字体选择及完整 SceneScript API 不在本轮新增支持范围。

当前三组源资产没有模型阴影的 caster/light 配对；相机路径文件中的 paths 为空。生成 LightingV1 接口复用原 BRDF，但没有 Windows 原生 Wallpaper Engine 的逐像素基准，原生视觉一致性不是已验证结论。原生 PCM→模型链路已取得实际变化，但重场景诊断期间仍出现延迟丢帧；没有承诺稳定 30/60 FPS 或固定音画延迟。长时间耗电、发热和 ColorOS 后台限制不因本轮模型测试而变成通过。

## 重场景音频与帧调度：2026-10-27 后续调查

本节承接上述模型验收，单独调查真实 PCM → MediaSession → Tauri → React/SceneScript → GPU 链路。没有更换播放器、作者脚本、原始模型、材质、特效、渲染分辨率或桌面调度策略。

诊断包在原生 PCM 接收、FFT、服务快照、控制器分发/返回及前端实际轮询处记录有界计时。原生细项仅在 Debug 启用。前端只读采样实际应用的轮询和音频消费者，不另加状态请求；性能窗口不调用完整 trace、逐模型像素探针或 `readPixels`，这些检查单独执行。

### 已定位的瓶颈与最小改动

- **PCM 不是主要瓶颈**：基线每次 PCM 副本处理约 0.3 ms，FFT 通常约 1–4 ms；不在音频输出线程运行 FFT。`missedDemandBytes` 仅表示超过分析需求有效期而未复制的 PCM 字节，不能当作耳朵听到的播放丢包数。
- **控制器回调与 GPU 排队相互放大**：UnclePanda 基线竖屏 20 秒内 21 次实际轮询全部超过既有 500 ms 新鲜度门槛，RTT 中位数 850 ms、P95 956 ms；应用音频消费者 0/198 次处于 active。控制器等待约 162 ms，服务处理约 7 ms，回调排队约 282 ms。控制器及其回调改由专用 `HandlerThread` 持有，使用当前 Media3 的 `setApplicationLooper`；关闭时拒绝未完成请求并在所属线程释放控制器。
- **返回路径仍受 WebView 合成压力影响**：专用线程之后，时钟校准测到请求进入约 76 ms、原生处理约 15 ms、返回约 207 ms；这组跨时钟估计误差约 ±32 ms。现有 Tauri 返回路径使用 WebView 消息/脚本分发。独立 GPU 线程追踪和 RenderThread 的长 `WaitSyncToken` 显示 GPU 队列压力；本机 WebView 不支持 GPU timer query，因此没有将 CPU 提交时间或等待时间冒充精确 GPU shader 时间。
- **只约束完整帧的在途数量**：Android 使用非阻塞 WebGL2 fence，最多一帧执行、一帧等待；上一帧未完成时暂缓整帧提交，每次提交仍执行完整图。单帧在途候选虽更低延迟，但损失 CPU/GPU 重叠，未采用。动画时间跟随真实经过时间，积分步长仍保留原上限；桌面保留既有时钟及调度。
- **缓冲池与 JS 引用清理**：Android 移除已经 dispose 的目标引用，修复 owner Set 持续增长；保持原 256 MiB 空闲池上限，按使用顺序替换空闲目标，并拒绝将未真正使用的逻辑占位目标放入池。`targetAllocations` / `targetAllocatedBytes` 包含未初始化到 GPU 的对象，不能据此宣称真实 VRAM 分配量或带宽。
- **存储别名候选全部撤回**：Android 保留原有颜色、透明度、复制和所有作者 framebuffer 操作的真实中间附件；不启用桌面的投影、存储别名或 GPU 直接拷贝路径。冻结画面对照还切换真实空闲池策略，单独验证缓存优化没有改变画面。
- **三体的额外 CPU 开销**：完整 1601 条轨迹时，脚本总耗时基线约 41 ms，其中 VM/快照约 33.5 ms，宿主搬运约 5.2 ms、重复检查约 3.1 ms。复用宿主向量容器并逐项检查固定二进制数据，去除已经覆盖的重复遍历。原求解器、脚本、缓冲格式和执行上限不变。对同一作者脚本输入，优化前后 1350 帧、90 秒模拟、最大 1601 条轨迹的位姿/共享状态逐帧完全一致，SHA-256 均为 `239d3b1d970ffc7a2cb4874e06a1e262a4c7310d51f67a032ae5f4fd6cbdeb23`。此项只证明数据等值，真机验收另计。
- **轮询仍保留背压和防过期保护**：一个轮询完成后才安排下一个，把实际传输耗时计入原 100 ms 周期；不扩大 500 ms 门槛，不制造过期或虚假的频谱。

### 本轮拒绝的候选与实际失败

| 失败 | 处理 |
| --- | --- |
| Android 原生 GPU 直接拷贝：冻结画面对照最大色值差 104 | 撤回 Android 直接拷贝，保留桌面原路径 |
| 颜色/透明度合并别名：Earth 冻结画面最大色值差 3，对照自身差 0 | 先缩小到恒等复制；随后 UI 1 横屏仍测到最大差 2，最终撤回全部 Android 存储别名，保留原逐级渲染；不放宽最大差值 1 的检查 |
| WebGL1/2 联合类型导致首次候选编译失败 | 显式检查 fence API，WebGL1 不进入 fence 调度；重新构建 |
| Node 的 strip-only 模式不支持 TypeScript 参数属性 | 改为显式字段赋值；共享 Scene 测试重新通过 |
| 单帧 fence 吞吐下降 | 改测两帧在途，保留 CPU/GPU 重叠；未把低延迟等同于高帧率 |
| 生命周期测试固定等待 2.5 秒后读到 `loading` | 保留 `lifecycle-first-loading.log`，改为等待真实 `ready` 再断言；未增加产品加载超时，也没有把 loading 当作通过 |

### 原始渲染图下的重场景复验

最终保留媒体控制器专用线程、两帧在途上限、缓冲池/引用清理及轨迹宿主数据复用；Android 存储别名和直接 GPU 拷贝均已撤回。以下数据来自固定 Debug APK 的真实 WebView，真实验证 WAV 经过 Media3 解码，非注入频谱。各窗口独立采集，画面读回在窗口外执行。

| 场景 | 竖屏 RTT 中位数 / P95 | 横屏 RTT 中位数 / P95 | 完整帧提交/秒：竖 / 横 |
| --- | --- | --- | --- |
| Earth | 23 / 37 ms | 27 / 41 ms | 21.46 / 22.48 |
| Three Body，1601 条脚本轨迹池 | 74 / 96 ms | 58 / 69 ms | 12.64 / 17.32 |
| UnclePanda UI 1 | 225 / 301 ms | 206 / 285 ms | 5.63 / 5.76 |
| UnclePanda UI 2 | 207 / 287 ms | 208 / 295 ms | 5.95 / 5.99 |

UnclePanda UI 2 的基线与最终窗口使用相同真实音频、相同 viewport/pixelRatio、相同四个可见模型。基线消费者失去频谱，最终消费者恢复，实际音频特效负载也随之恢复；不能把两者的帧率当作严格控制变量的 GPU 加速实验。桥接超时被修复不代表低帧率已完全解决。上述重场景仍低于 30 FPS；帧提交计数也不是 Android 面板的实际 present 计数，RTT 不是麦克风到画面的端到端音画延迟。

固定 APK 为 `tests/.android-audio-perf/artifacts/NanoMusic-Android-AudioPerformance-debug.apk`，182667680 字节，SHA-256 `ed85a14c3452087171681b5ef3266190a22f276f06172d234429bb00b2c0eec7`。包名 `com.nanomusic.player`、0.1.0 / versionCode 1、minSdk 24 / targetSdk 36，v2 签名及 ZIP 内容校验通过。16 个 JS/CSS/WASM 文件已从真机安装包实际取回并与 Android 构建资源逐一比对；macOS 构建在 Android 完成后才执行。

Earth、三体、UnclePanda UI 1 / UI 2 的完整模型、运动和横竖屏像素验收通过；三体再次持续运行 90 秒，完整保留 1601 条脚本轨迹池和 1596 个渲染实例。8 次冻结画面的真实缓冲池策略开/关对照，最终颜色与 alpha 的逐通道差及自身对照差均为 **0**。70/70 个 Scene、3/3 个代表视频分别完成横竖屏播放/切换回归；视频仅代表性重测，本轮没有声称重新验收全部 76 个视频。

普通 Scene 回归首次执行时仍采集完整 trace，却未使用其中昂贵的同步读回数据；主动中止测试子进程，保留已写入的通过记录后，以同一安装 APK、相同断言和原生截图续跑，普通场景改用真实轻量快照。独立模型验收仍使用完整像素读回。该次进程中止是测试工具调整，不是应用崩溃；原始中止日志及续跑日志均保留。

汇总再次发现三体 6K 预设不会显示另两种天空背景模型，因而没有把“loaded 8”当成“8 个模型都有像素”。最终包额外完成默认、自定义天空、纯色及恢复 6K/轨迹预设的横竖屏模型检查；全部 **17 个模型实例 / 11 个原始 MDL** 与先前源哈希一致，并分别具备非零颜色和 alpha 像素证据。

真实音乐库 Ogg 歌曲在 UnclePanda UI 2 的桥接 RTT 中位数 / P95 为竖屏 **197 / 309 ms**、横屏 **277 / 314 ms**，完整帧提交约 **6.48 / 6.53 帧/秒**。总计 12 个独立性能窗口均通过原有 500 ms 新鲜度保护检查，未放宽门槛。该结果仍不能描述为稳定 30 FPS。

原生生命周期复验取得 20/20 个有效真实 440 Hz PCM 样本，并验证模型缩放变化；暂停、seek 后 generation/时间戳更新、后台播放位置继续推进、后台 FFT/PCM 窗口计数停止，以及回到前台后的分析/画面恢复均通过。最终恢复 `I hate me`、原有三首队列、暂停位置 0、列表循环及自动旋转，手机保留 Earth 实际渲染画面。三体恢复原 6K/轨迹设置。最终应用/播放器日志及 crash buffer 中没有 FATAL、Rust panic、OOM、ANR 或 GL 错误。

桌面重新构建及严格签名校验通过；共享 Scene **628 PASS**、mac **37 PASS**、extensions **136 PASS**、native analysis/cadence **4 PASS**、Android JVM **5 PASS**、Rust **108 PASS / 5 ignored**、contracts 检查通过。本轮桌面范围为构建和既有核心自动回归，没有将未进行的 Windows/Linux 构建或 macOS 逐场景人工验收写为通过。

本轮涉及 `NativePlaybackBridge.kt`、`PlaybackService.kt`、`PcmAnalysis.kt`、`AnalysisAudioSink.kt` 的媒体线程和诊断；`platformPlayback.ts` / `App.tsx` 的轮询及实际消费者计时；`sceneMobileGpuFence.ts` / `sceneRuntime.ts` 的 Android 调度、引用清理和时钟；`sceneGraphBackend.ts` 的移动空闲池；`sceneModelScripts.ts` 的宿主数据复用。`StaticSceneCanvas.tsx` 传递独立 Android 选项和诊断入口，`sceneDiagnosticHooks.ts` 管理清理；新增复用 CLI 和针对性测试。没有新增 Rust 业务逻辑、升级依赖树、修改源资产或改写作者求解器。

机器可读证据：[audio-performance-verification.json](audio-performance-verification.json)。状态为 **`NANO_ANDROID_AUDIO_PERF_PARTIAL`**：桥接超时和完整画面回归已验证，原分辨率下的重场景 GPU/合成吞吐仍未达到稳定 30 FPS。GPU timer query 在该 WebView 上不可用，未伪造逐 shader GPU 时间；未进行麦克风/高速摄影端到端音画测量或受控耗电/发热验收。帧率进一步改善需要单独调查渲染图缓存/绘制工作，不能以删减模型、特效或静态预览代替。

## 重场景 GPU Pass 与需求裁剪：2026-10-27

本轮从上一固定 APK 继续，保持原始模型、材质、效果链、输出分辨率、各中间 FBO 尺寸与精度，以及 256 MiB 空闲池预算。没有调整原生 PCM/FFT、桥接线程、两帧 GPU fence 调度或 500 ms 新鲜度保护。

### 实际测量与限制

真机为 OnePlus PLU110 / Android 16 / ColorOS 16.0.10，WebView 152，实际 GPU 为 Adreno 825。该 WebView 不提供 `EXT_disjoint_timer_query_webgl2`。最初使用 `gl.finish()` 的探针经 Chromium 源码核对发现实际仅调用 `Flush()`，因此其数据只能说明提交开销，不能作为 GPU 完成耗时。原始记录保留，旧字段 `completionWaitMs` 的这一解释也记录在证据目录中。

改为在完整原始帧之后插入 GPU fence 并异步等待真实完成；随后冻结场景状态，对选中的纯覆盖全屏绘制做等价重复，保留全部原始绘制与最终像素。结果包含 CPU/驱动与轮询粒度，**不是独立 shader GPU 时间戳**，也没有声称精确排列全部 Pass。

| 真机测量组 | 额外等价绘制 | 三组配对的整帧完成时间增量中位数 |
| --- | ---: | ---: |
| 全部水波位移 Pass，重复 4 次 | 252 | 66.5 ms |
| 全部 copy Pass，重复 4 次 | 120 | 6.6 ms |
| 全部 solid Pass，重复 4 次 | 44 | 7.1 ms |
| `pass:136:effect:9:0:0`，重复 64 次 | 64 | 32.2 ms |

高成本组来自 `effects/waterwaves/effect.json` / `materials/effects/waterwaves.json`；部分原始中间目标为 **2783×2274**。该组的 GPU 完成差分明显高于 copy 组。隐藏分支中的同类效果此前仍在运行，最终组合才检查父节点可见性。原始单帧还可观察到约 140–170 ms 的提交后完成等待，和每秒数百次目标分配/回收；这些等待不能全部归因于单个 shader。

### 最小方案及取舍

实现 Android 专用的“当前可见消费者需求图”缓存：按实际父节点可见性重新生成依赖集合，只裁剪没有可见消费者的隐藏局部图像分支。共享遮罩、虚拟纹理消费者、所有声明的 fallback/bind/sampler 依赖及历史/持久反馈仍为根；隐藏音频包络、全部 SceneScript、模型与粒子模拟继续更新。隐藏最终组合保留原始的物理 SceneColor shader copy，避免浮点/采样舍入变化。显示状态改变时重新生成需求图并恢复完整效果链。原始渲染图和资源尺寸未改写；桌面不传此移动端需求计划，仍按原顺序执行。

另实现并实测过纯 copy/solid 的原位静态缓存原型，严格跟踪实际 FBO 写入及采样参数，而不把不变的 `Texture.version` 当成图像不变。横竖屏 A/B 中命中数均为 **0**，缓存开关也没有额外帧率收益，因此**最终代码已移除该原型**。强行固定缓存目标需要额外驻留内存和失效策略，本轮没有据此扩大显存预算。

绘制合批审查确认轨迹已经采用 `InstancedMesh`，透明模型的顺序及不同目标/材质的水波链不能直接合并。没有重复实现实例化，也没有为减少 draw call 改变透明边缘、作者 shader 或多次中间采样。

### 同包开关对照

使用真实原生 M1 Tone、UnclePanda UI 2、相同视口/pixelRatio，顺序为关闭 → 仅需求裁剪 → 裁剪加缓存原型 → 再关闭；每窗 12 秒，期间不执行像素读回或 Pass 重放。

| 朝向 | 关闭：完整帧/秒 | 仅裁剪：完整帧/秒 | 再关闭 | 桥接 P95：关闭 → 裁剪 |
| --- | ---: | ---: | ---: | ---: |
| 竖屏 454×990 | 6.03 | 10.74 | 6.07 | 259 → 116 ms |
| 横屏 990×454 | 5.97 | 9.49 | 6.12 | 281 → 165 ms |

每帧裁剪 166 个无贡献 Pass。缓存原型开启为 10.74 / 9.30 帧/秒，未提供增益，故最终包只保留依赖裁剪。新任务开始时上一已验收 APK 的独立窗口为 6.62 / 6.51 帧/秒，分辨率相同。另一次探索窗口与重放诊断重叠，且目录名朝向不准确，已明确排除，未用于这些比较。

以上为**完整帧提交率**，不是硬件面板实际 present 计数；桥接 RTT 也不是声学到画面的端到端延迟。重场景尚未达到稳定 30 FPS。剩余问题包含可见水波链以及频繁的中间目标分配/淘汰，需要独立分析驻留和生命周期，不能直接以降分辨率、移除模型/效果或放宽桥接保护代替修复。

### 最终包与真机回归

最终 APK：`tests/.android-gpu-perf/artifacts/NanoMusic-Android-GpuPerformance-debug.apk`，182671624 字节，SHA-256 `f27680393336eb3703466771e4cc51d3433e2fd35c97662182c7d75fee2b51bc`。包名 `com.nanomusic.player`，0.1.0 / versionCode 1，minSdk 24 / targetSdk 36，arm64-v8a，v2 签名和 ZIP 校验通过，已实际安装到上述真机。16 个 JS/CSS/WASM 已从安装包对应 WebView 实际取回，逐一匹配 Android 构建资源；源码注释清理和 CLI 增补后的前端再构建也保持同样 16 个哈希。

| 最终 Debug APK | 竖屏完整帧/秒 | 横屏完整帧/秒 | 竖屏桥接 P95 | 横屏桥接 P95 |
| --- | ---: | ---: | ---: | ---: |
| Earth | 21.98 | 23.78 | 32.4 ms | 32.6 ms |
| 三体 6K / 完整轨迹 | 12.33 | 17.87 | 103.0 ms | 71.3 ms |
| UnclePanda UI 1 | 11.52 | 11.98 | 86.6 ms | 102.1 ms |
| UnclePanda UI 2 | 10.18 | 8.83 | 146.6 ms | 181.6 ms |
| Zotac | 7.05 | 7.27 | 226.6 ms | 227.6 ms |
| UnclePanda UI 2 / 实际音乐库 Ogg | 9.59 | 10.63 | 202.1 ms | 186.3 ms |

全部 12 个真实原生音频性能窗口保留原有 500 ms 门槛并通过，真实频谱消费者保持有效；真实音乐 Ogg 与测试 Tone 分开记录，未使用注入频谱。当前负载和温度下不同窗口存在波动，同包开关对照用来判断因果，单次最终包窗口不是稳定帧率承诺。Zotac 仍约 7 帧/秒，不能把本轮称为所有重场景已经流畅。

Earth、三体四种背景预设、UnclePanda UI 1 / UI 2 的完整模型和运动，均完成横竖屏实际像素验收。全部 **17 个模型实例 / 11 个原始 MDL** 与先前源哈希一致，分别有非零颜色和 alpha 像素证据；6K 预设保留完整轨迹池。10 次冻结画面对照的颜色/alpha 差及自身对照差均为 **0**。同一 UnclePanda 实例连续 UI 1 → UI 2 → UI 1 → UI 2，需求缓存随可见性重新生成，每次逐像素差亦为 0，未用重载或预览图代替恢复实际效果链。

最终包 **70/70 Scene × 横竖屏**、**3/3 代表视频 × 横竖屏**的播放/切换回归通过。原生生命周期再次取得 20/20 个真实 440 Hz PCM 样本，验证模型随音频变化、暂停、seek generation、后台继续播放但 FFT/PCM 停止、回前台恢复。新增 `android:profile-gpu-passes` CLI 也在真机执行，结束后恢复原播放状态。最终可用应用/播放器 Logcat 及 crash buffer 未见 FATAL、Rust panic、OOM、ANR 或 GL 错误。

桌面应用重新构建及严格签名校验通过；共享 Scene **631 PASS**、mac **37 PASS**、extensions **136 PASS**、native analysis/cadence **4 PASS**、Android JVM **5 PASS**、Rust **108 PASS / 5 ignored**，contracts 检查通过。桌面验收范围为构建、签名及既有核心自动回归，没有声称重新执行 Windows/Linux 构建或 macOS 全场景人工检查。

手机已恢复原来的歌曲、三首队列、暂停位置 0、循环模式、音量及自动旋转，Earth 保留实际渲染画面；原有项目属性恢复。原生播放/PCM/Rust 业务模块、源资产和桌面图执行顺序均未改动，用户已有未提交修改保留。

本轮状态为 `NANO_ANDROID_GPU_PERF_PARTIAL`：最小改进与完整渲染/音频回归已验证，持续流畅帧率、精确单 Pass GPU 时间、长期温升/电量与 release profiling 仍未验证。机器可读完整证据：[gpu-performance-verification-before-residency.json](gpu-performance-verification-before-residency.json)。

## 可复用命令（模型与性能）

```sh
bun run build
node --experimental-strip-types --test tests/scene*.test.ts
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --lib
bun run build:mac
bun run android:build
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-3d/new-device node scripts/android-device.mjs /absolute/path/to/debug.apk
node scripts/android-visual-regression.mjs --ids=we-3a43197a2eb1dc11 --models --orientations=0,1 --output=tests/.android-3d/new-earth
node scripts/android-visual-regression.mjs --ids=we-da682dc534445c7a --models --properties='{"newproperty17":"1","newproperty14":true}' --settle-ms=90000 --orientations=0,1 --output=tests/.android-3d/new-threebody-trails
node scripts/android-visual-regression.mjs --ids=we-da682dc534445c7a --models --properties='{"newproperty17":"3","newproperty14":false}' --orientations=0,1 --output=tests/.android-3d/new-threebody-custom
node scripts/android-visual-regression.mjs --ids=we-53c2361478176975 --models --properties='{"ui":"1","newproperty10":true}' --orientations=0,1 --output=tests/.android-3d/new-uncle-ui1
node scripts/android-visual-regression.mjs --ids=we-53c2361478176975 --models --properties='{"ui":"2","newproperty10":true}' --orientations=0,1 --output=tests/.android-3d/new-uncle-ui2
node scripts/android-visual-regression.mjs --kinds=scene,video --orientations=0,1 --output=tests/.android-3d/new-all-visuals
# 先在真机打开目标 Scene 并播放真实原生音频；输出目录必须是新目录。
bun run android:profile-audio --expect-scene=we-53c2361478176975 --duration-ms=20000 --output=tests/.android-audio-perf/new-uncle-profile
# 仅测候选全屏覆盖 Pass；会暂时暂停并恢复原生播放，不与性能窗口并行执行。
# 这是 fence 确认的整帧差分，包含 CPU/驱动，不是单 shader GPU 时间戳。
bun run android:profile-gpu-passes --passes=pass:136:effect:9:0:0 --repeats=32 --iterations=3 --output=tests/.android-gpu-perf/new-pass-profile
```

`--properties` 操作真实项目设置，会保存到这台手机；需要保留原设置时，先记录并在验收后恢复对应选项。构建环境与本机代理设置沿用 `M0.md` / `MOBILE.md`，不需要安装模拟器或升级全局依赖。

参考：[Wallpaper Engine 模型](https://docs.wallpaperengine.io/en/scene/models/introduction.html)、[相机](https://docs.wallpaperengine.io/en/scene/models/camera.html)、[QuickJS WASM](https://github.com/justjake/quickjs-emscripten)。格式结论以本机实际 11 个 MDL 和原始材质/脚本为依据。







## 可见水波与目标驻留：2026-10-27

**本轮优化目标：PARTIAL。整体 M3：PARTIAL。** 已实施并验证最小目标生命周期/驻留改动；固定的帧率提升、部分桥接尾延迟及热稳定性门槛没有全部通过。最终结论只对应 APK SHA-256 `7e4bd5ea7061b966aeb7eeaed86f940279f924632f65ad62f2d77d050b7e70a2`，不沿用前一包的 PASS。

### 版本、证据与固定标准

- 分支 `codex/android-mobile-integration`，HEAD `92db5e93c3d02832e9fe486b1aed2ff8b9a15fe8`，保留所有原有未提交修改，没有提交或破坏性 Git 操作。
- APK：`tests/.android-m3-residency/artifacts/NanoMusic-Android-M3-Residency-debug.apk`（182671776 bytes），ARM64 Debug，com.nanomusic.player，0.1.0 / code1，min24 / target36；v2 验签、安装和启动通过。设备为 OnePlus PLU110、Android16 / ColorOS16.0.10、Adreno825、WebView152，USB真机。
- 构建时源码清单（含不入APK的CLI） 388 个文件：`tests/.android-m3-residency/source-at-build.json`、`tests/.android-m3-residency/artifacts/source-at-build.tgz`，tar SHA-256 `6eb48b18df0dc30bdbaf8d528d5c41d9a8d5bd9d10baffe719952a4a00734554`。构建后应用/前端/Rust/Kotlin/配置内容未改变；验收CLI将无法观察的超时/拒绝总数改为NOT_VERIFIED，另新增两项测试断言、验收/分析辅助脚本和文档，不能将整个工作区称为构建后完全未改动。
- 固定门槛见 [m3-residency-acceptance.json](m3-residency-acceptance.json)：重场景提升中位数≥15%，初始化或淘汰率下降≥50%，普通场景退化≤5%；PCM有效率≥99%、500ms保护不变、超时/过期丢弃0、P95/P99≤关闭组110%（真实超时/拒绝总数因APK诊断只记成功返回而NOT_VERIFIED，不能视为该门槛通过）；逐通道差0。每个重场景连续20分钟，稳定期PSS斜率≤1 MiB/min、中位数增长≤32 MiB、无持续严重热状态。总体还要求≥27次完整帧提交/秒、P95间隔≤50ms及呈现、音画和受控功耗证据。数值在实施前记录；统计分组与第5–20分钟口径在最终包正式采样前澄清，未在测量后降低阈值。
- 完整机器证据：[gpu-performance-verification.json](gpu-performance-verification.json)；旧包报告单独保留为 [gpu-performance-verification-before-residency.json](gpu-performance-verification-before-residency.json)。原始数据目录 `tests/.android-m3-residency/`。

### 瓶颈与取舍

最终包可见水波21级：2054×1556的4级、2783×2274的10级、2669×754的7级。各级保留原RGBA16F、线性采样及原MASK路径；输入/输出、实际目标尺寸、sampler描述与shader SHA见 `final-waterwave-stage-audit.json`。静态全屏面积合计90156498像素/帧、每级两处显式采样，不能冒充实际硬件取样计数或带宽。没有发现主要尺寸抖动。

原池在帧尾集中归还目标，LRU又淘汰下一帧仍会读取的热点，造成逻辑对象与真正存储初始化反复发生。初查3283次逻辑创建与2401次GL存储请求并不相等。最终诊断分别统计对象创建/复用/释放、texImage2D/texStorage2D请求、deleteTexture请求、淘汰与估算驻留峰值；GL请求不代表驱动分配成功或物理驻留，删除也可能延迟。原始应用/播放服务PSS另行保存，不与附件估算相加；未完整归属WebView/GPU子进程及驱动共享物理驻留。

采用Android限定的组合策略：依实际可见需求图和全部输入/sampler/别名借用关系，整slot最后一次读取后才归还；原256 MiB空闲预算内，保护上一帧仍热点的目标并拒绝挤出它们的短命入池。完整资源描述/采样签名匹配，presentation与跨帧history不入该池。单一GL命令流维持已提交读取先于后续写入；原两帧在途fence约束不变。桌面不启用新退役/驻留路径。

仅热点保护、仅保守早归还、需求退役配原LRU都曾测出退化，已放弃；探索包数据与最终包分开。没有重引入上一轮零命中的copy/solid缓存。水波shader融合或删除复制尚不能证明多次双线性采样、中间量化和mask/反馈等价，未实现。模型、特效、轨迹、更新频率、作者shader、透明顺序和原输出/中间目标规格均未减小；没有扩大内存或500ms门槛。

精确GPU timer不可用。`final-wave-fence-*` 为独立冻结状态下的完整帧fence差分，含CPU/驱动及轮询粒度，不能当成精确单Pass GPU时间。最终包水波全组增加84次API绘制的配对整帧差分中位数仅约1.2ms，三组代表差分中位数约4.8 / -1.4 / 5.6ms，噪声/负值使其不足以排序独立GPU成本；不能假定重复覆盖绘制均产生同等硬件片元工作。结论为INCONCLUSIVE，不能沿用旧包逐组排序。所有重放和像素读回都在性能采样之外。

### 同包对照

分配诊断队列每个方向重复两轮20秒 OFF→ON→OFF，测试WAV每窗seek3000ms、预热1300ms；同一视口、DPR、分辨率、项目属性与音量，另测真实Ogg。OFF恢复原key/LRU/帧尾策略，两组仍共同承担新记账与GL诊断成本；不是历史APK的逐字节原算法耗时。动画/求解器相位仍连续推进，环境与精确温度没有实验室控制；两轮重复限制统计置信度，观察到的失败门槛仍按失败保留。分配/释放/复用速率取首个5秒排空点至最后排空点的计数差，20秒短窗约覆盖后15秒；提交率覆盖整窗，分配的每帧归一化另用同计数区间帧数。以下参考率为前后关闭组均值，再平均两轮；完整逐窗分布和属性审计在报告内。

| 场景 / 方向 | OFF 完整帧提交/s | ON 完整帧提交/s | 提升 | 存储请求率下降 |
| --- | ---: | ---: | ---: | ---: |
| uncle / portrait | 9.83 | 10.99 | 11.8% | 38.1% |
| uncle / landscape | 9.50 | 10.50 | 10.9% | 38.8% |
| zotac / portrait | 6.71 | 7.29 | 8.6% | 25.4% |
| zotac / landscape | 7.08 | 7.62 | 7.7% | 26.1% |
| threebody / portrait | 12.20 | 11.92 | -2.3% | N/A |
| threebody / landscape | 17.33 | 16.18 | -6.5% | N/A |
| ordinary / portrait | 14.39 | 15.46 | 7.4% | 82.1% |
| ordinary / landscape | 15.16 | 16.83 | 11.0% | 81.4% |

重场景整体提升中位数 **7.7%**，固定15%门槛 **FAIL**。初始化/淘汰门槛 **PASS**；普通场景门槛 **PASS**；桥接非退化门槛 **FAIL**。三体及普通Scene的部分P95/P99超过110%，最差观察P95比值1.76、P99比值1.34；三体单轮横屏还出现约11.9%的提交率下降。没有以仍低于500ms替代尾延迟门槛，也没有隐藏单窗退化。另审计全部28580条成功返回state记录，超过500ms/bridge-delay为0；但当前APK没有记录被拒绝/一直未返回请求，旧原始摘要中的timeout=0已撤销为NOT_VERIFIED。无新初始化的三体窗口，初始化下降率为N/A，不能把0/0当作100%改善。

UnclePanda跟踪到的已初始化颜色附件估算峰值约976→483–502 MiB；Zotac约1026–1035→593–611 MiB。这些是已观测纹理请求的字节估算，物理GPU驻留为NOT_VERIFIED。淘汰减少也不代表不再创建：预算外入池拒绝/直接释放仍多，报告保留全部速率和按提交帧归一化数据。

为排除计数器开销，另重建实际Scene实例，关闭GL分配遥测，横竖屏各作一轮20秒OFF→ON→OFF；这是补充队列，不与两轮主队列混算。场景选择辅助脚本在两组仍开启逐Pass CPU计时，故该组只排除了GL存储包装器，并非完全无诊断的生产基准：

| 场景 / 方向 | OFF 提交/s | ON 提交/s | 提升 | RTT P95 / P99 比值 |
| --- | ---: | ---: | ---: | ---: |
| uncle / portrait | 8.39 | 8.86 | 5.6% | 1.00 / 0.90 |
| uncle / landscape | 7.53 | 9.21 | 22.3% | 0.85 / 0.79 |
| zotac / portrait | 5.84 | 6.29 | 7.8% | 0.94 / 0.89 |
| zotac / landscape | 6.14 | 6.54 | 6.6% | 0.95 / 1.02 |
| threebody / portrait | 11.27 | 10.89 | -3.4% | 1.05 / 1.56 |
| threebody / landscape | 14.52 | 14.66 | 1.0% | 1.06 / 1.08 |
| ordinary / portrait | 14.13 | 15.69 | 11.0% | 1.43 / 1.28 |
| ordinary / landscape | 15.21 | 17.02 | 11.9% | 1.20 / 1.03 |

提交率来自完整单调计数，不是实际面板present。逐帧间隔和CPU工作取240条环形记录；5秒排空在高帧率下可能漏记录。本次全部窗口的原始计数核对为缺失0，派生分布仍明确列出采集口径。脚本耗时是滚动均值分布。RTT是命令往返，不是声学到显示的音画同步。

### 连续稳定性

三个关键重场景分别独立连续≥1200秒，均为横屏真实Ogg循环；竖屏只有重复短窗，不写成20分钟通过。原始`chunks.ndjson`、`system.ndjson`与摘要逐窗保存，性能窗内没有读回、重放或并行真机验收。每30秒系统观察带来少量开销，已包含在结果中。

| 场景 | 秒 | 完整提交/s | RTT P50/P95/P99 ms | PCM有效 | 第5–20分钟PSS斜率 MiB/min | 最大热状态 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| uncle | 1201.55 | 10.45 | 49.70 / 189.90 / 216.80 | 99.8% | 3.43 | 3 |
| zotac | 1200.25 | 7.65 | 232.90 / 274.40 / 287.90 | 99.7% | -0.03 | 3 |
| threebody | 1202.16 | 16.88 | 226.50 / 291.90 / 310.80 | 99.7% | -0.68 | 3 |

UnclePanda出现Graphics周期峰值；虽稳定期早晚PSS中位数接近，斜率门槛仍按原值失败，不能据此直接认定泄漏或改用中位数将其判通过。HAL当前传感器与缓存值分开，skin/GPU/battery读数范围在报告中；没有校准传感器位置/精度。USB供电、电量100%且没有外部功率计或受控环境；持续ThermalStatus3按热门槛失败，不是受控功耗验收。

### 最终包完整性与桌面回归

- 17个模型实例 / 11份原MDL，逐节点真实非零像素、矩阵运动、全部背景预设和横竖屏；与原始资产SHA一致。主场景与模型预设冻结OFF/ON/OFF比较的数值见报告。旧三体横屏检查曾出现UI失败但差值0的假通过，已撤销；原截图保留。新检查同时断言冻结前真实就绪、非零RGBA、恢复后帧推进/脚本/实际UI，16个模型预设点重测。新通过也不代表原间歇失败已修复；完整性总门槛仍PARTIAL。同实例UI1→UI2→UI1→UI2也使用恢复检查重测。4个原始包及相关资产共546条SHA-256对照全部匹配，本机原始引用/手机可读性缺失均0；不使用解码缓存键冒充原文件哈希。首轮采集因ADB参数传递取得空结果，stdin回退还发生一次主机采集超时；修正为直接argv调用并保留旧失败记录，未修改任何资产。
- 作者真实feedback的演化、不入空闲池和冻结对照（余白及另行真实Ogg播放下的UnclePanda均观察到内容变化）；同实例隐藏恢复、音乐pause/seek/generation、后台返回、显式WEBGL_lose_context恢复、目标释放均有独立证据。人工触发context loss在性能窗外，不能与非预期丢失混同。
- 最终包70/70 Scene横竖屏就绪/帧推进/图健康及截图筛查回归；这不等于Windows原生逐像素基准或所有作者属性组合通过。3/3代表视频横竖屏切换播放。**完整76视频库本轮未重跑。**
- macOS ARM64构建、ad-hoc hardened-runtime签名严格验证通过；没有Developer ID/公证认证承诺。Scene639、mac37、extensions136、native analysis/cadence4、stats8、previews6、Android JVM5、Rust108通过，contracts通过。Rust5项真实素材/导出测试仍ignored，名称与原因见机器报告及原日志。Windows/Linux、macOS逐Scene人工回归、蓝牙耳机及完整视频库未执行。
- 安装包16个JS/CSS/WASM文件通过实际手机WebView取回，SHA全部匹配构建留档。原曲库队列、暂停/位置/音量、repeat、项目偏好和自由旋转已恢复；诊断计数器与采样器关闭，新Earth实例不安装GL包装器。保存截图另以本机Vision识别失败/加载提示，并用旧三体失败图作阳性对照、地球作阴性对照；这是补充筛查，不替代模型像素、真实帧推进或逐像素等价。日志限于设备保留缓冲区，具体关键错误及GL信息逐条保留；没有据此宣称覆盖被轮转掉的全部历史日志。

### 修改与后续

本轮主要源码与CLI改动：`package.json`、`scripts/android-residency-performance.mjs`、`src/lib/scene/sceneDiagnosticHooks.ts`、`src/lib/scene/sceneGraphBackend.ts`、`src/lib/scene/sceneMobileGpuFence.ts`、`src/lib/scene/sceneRenderExecutor.ts`、`src/lib/scene/sceneRuntime.ts`、`src/lib/scene/sceneTargetResidency.ts`、`src/lib/scene/sceneTargetTelemetry.ts`、`src/themes/StaticSceneCanvas.tsx`。另有slot生命周期、完整描述、预算/失效及context fence测试，原fake backend补齐字段，`.gitignore`与本节文档。当前源码快照另见`tests/.android-m3-residency/source-current.json`与`tests/.android-m3-residency/artifacts/source-current.tgz`；精确增量见`tests/.android-m3-residency/iteration.patch`；既有未提交音乐/模型/Android改动保留。

本轮实现和验收工作完成，但优化目标尚未完成，仍为PARTIAL；候选改动不能按已通过性能/音频非退化验收的优化合入。剩余瓶颈是可见多级水波的大尺寸采样/着色、预算下仍频繁直接释放的临时附件，以及三体脚本VM。继续工作应优先定位尾延迟与无分配场景的额外调度开销，再在不改采样语义的前提下验证更精确的驻留策略。另有一次尚未确定原因的三体显示失败（`intermittent-display-failure.json`），不能以数值差0或新复测通过覆盖。仍无实际Scene呈现、端到端音画和受控功耗证据，不能宣布M3 READY。

### 复用CLI

先通过手机正常界面选中Scene并播放已导入真实音频。每次使用新的证据目录；不要同时跑完整性和性能。

```bash
bun run android:build
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-m3-residency/new-device \
  node scripts/android-device.mjs tests/.android-m3-residency/artifacts/NanoMusic-Android-M3-Residency-debug.apk
bun run android:profile-targets --expect-scene=we-53c2361478176975 \
  --expect-apk=7e4bd5ea7061b966aeb7eeaed86f940279f924632f65ad62f2d77d050b7e70a2 --duration-ms=20000 \
  --output=tests/.android-m3-residency/new-performance
node scripts/android-visual-regression.mjs --kinds=scene --orientations=0,1 \
  --output=tests/.android-m3-residency/new-scenes
bun run test:scene
bun run test:mac
bun run test:extensions
bun run build:mac
codesign --verify --strict --deep src-tauri/target/release/bundle/macos/NanoMusic.app
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked --no-default-features
```

目标计数器必须在创建新Scene前显式打开`window.__nmGpuStorageDiagnostics=true`；开关驻留用`__nanomusicSetMobileTargetResidency(false/true)`，每次切换会清空空闲池以避免key命名混用，要预热后再采样。普通使用默认不安装GL计数包装器。详细复现辅助代码随证据归档，依赖当前手机的实际导入库和中文界面，不用模拟返回值填充。
