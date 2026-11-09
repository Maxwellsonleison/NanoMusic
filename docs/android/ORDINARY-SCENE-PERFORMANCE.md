> 历史包专项报告；当前50597362开发包的结论、未过项及范围见 [最新收尾](CLOSEOUT.md) 与 [局部缓存/目标复用](LOCAL_PIXEL_CACHE.md)。本页旧通过数不继承到当前包。

# Android 普通 Scene 性能优化与验收

> 历史报告：本页对应3bf包。最新e9包结果、限制和未通过项见 [生命周期优化报告](MATERIALIZED-LIFETIMES.md)，本页通过项不继承到新包。

本轮状态：**NANO_ANDROID_M3_ORDINARY_PARTIAL**。已实现并验证 Android Scene 独立时钟和饱和保护；**尚未解决“绝大多数普通 Scene 流畅”目标**。整体 **NANO_ANDROID_M3_PARTIAL**。

最新用户要求暂缓三体等特殊 3D 场景。按实施前固定的 [验收标准](ordinary-scene-acceptance.json)，普通库 66 个 Scene 横竖屏共 132 个窗口，应至少 90% 达到 ≥27 次完整帧提交/秒且 P95 间隔 ≤50ms。实际仅 **58/132（43.94%）**；两种方向均通过的普通 Scene 为 **29/66**。≥54 次/秒且 P95≤25ms 的窗口仅 **28/132（21.21%）**，两种方向均达到此标准为 12/66。没有测完后缩小普通场景分母或降低门槛。

## 版本与设备

- 最终 APK：`tests/.android-m3-ordinary/artifacts/NanoMusic-Android-M3-Ordinary-debug.apk`，354647586 bytes；SHA-256 **`3bf55486d18f7ab85e4de4a2d3838a8c14b944d666f00dff97b0999ae4ebf9ed`**。
- 包 `com.nanomusic.player`，0.1.0 / 1，minSdk24 / targetSdk36，arm64-v8a，Debug、v2 签名验证通过；保留应用数据安装成功。
- 真机 OnePlus PLU110，Android16/API36，ColorOS16.0.10，Adreno825，WebView152；ADB serial `3B668701BTZ00000`。安装、启动、日志证据 `device/`；最后复核见 `installed-final.json`。
- 源码 HEAD `92db5e93c3d02832e9fe486b1aed2ff8b9a15fe8`，分支 `codex/android-mobile-integration`，保留原有未提交修改；源码不是只靠此 commit 标识，实际构建内容见 389 文件的 `source-at-build.json` 和 `artifacts/source-at-build.tgz`。归档 SHA-256 `d92b7d2f33b15c5b8d0b163e1936caadc68f3cd33efc01c666603b2046c237ed`。
- 构建后源码变化：`source-current-verification.json`；已归档的构建源文件变化数量 **0**。验收脚本和文档的后续修正未编入 APK。没有用旧包的数据充当此包验收。

实际开发环境已核对：Apple Silicon ARM64，Node24.19.0、Bun1.4.4、Rust/Cargo1.99.0，JDK21.0.12.1、Gradle8.14.3、Tauri CLI2.11.4/API2.11.1，Android SDK Build Tools35.0.0、NDK30.0.16248370、aarch64-linux-android target。完整检查见 `environment.json`。本轮未全局升级依赖、未安装模拟器。

以下原始路径除 docs 外均相对于 `tests/.android-m3-ordinary/`。

## 定位与采用的最小修改

1. Android 原生音乐播放时，共享动画上限为30；暂停音乐后15。Scene 本身声明暂停音乐仍继续动画，却被这条共用上限约束。轻场景即使 CPU 帧仅数毫秒也无法获得60次提交机会。
2. 90Hz rAF 下，把每次已接受回调重设为下一截止基点，会让60预算落到45。Android Scene 改为保留小数截止相位，每回调最多提交一帧，不追赶补绘；模拟仍使用实际时间。旧 `9ae...` 包的45→60→45对照仅作历史诊断；最终包的独立相位对照未再次复现90Hz锁定，两侧都约57.5–57.8，保留该无差异结果，不把旧数据作新包PASS。
3. 最终包为 Android Scene 单独给60上限，暂停音乐也保持，隐藏/浏览仍睡眠、Reduce Motion仍5。其它可视化仍30/15、分析请求配置上限10Hz、原有DPR上限1.25不变。
4. 饱和 Scene 保留原来30预算，避免无收益地把 fence 轮询翻倍；没有新增20/15的 Android 工作负载降档。Mac 原有默认15最小档和调用路径不变。原2帧在途上限、原生PCM/FFT线程和频率配置、500ms桥接保护均未改动。

改动：`src/lib/mobileVisualPolicy.ts`、`useMobileVisualBudget.ts`、`macVisualPolicy.ts`、`scene/sceneRuntime.ts`、`scene/sceneFrameBudget.ts`，及3个对应测试文件。完整本轮增量 `iteration.patch`；`compiled-changes.json` 区分5个应用文件与宿主采样CLI。CLI增加1–5秒可选排空间隔和样本缺口统计，60帧测量使用2秒，避免240帧环形缓冲丢样本。

所有 graph/executor、shader、模型、粒子、轨迹、透明顺序、反馈、纹理格式和作者中间目标尺寸保持原先实现。没有重复引入此前无收益的纯copy/solid缓存，没有提高256MiB闲置目标池预算；该预算不是整个GPU工作集的上限。

## 同包关闭→开启→再关闭

48个12秒窗口，8个普通 Scene ×2方向×3模式。使用实际导入的 Lily.μ《I hate me》Ogg、repeat single、每窗口固定seek3000ms；属性不变。CSS视口竖屏363×792、横屏792×363，设备DPR3.5、渲染DPR1.25、输出454×990/990×454，各组前后相同。系统自适应显示刷新率及温度未锁定；窗口前后对照不能当作固定面板频率的严格GPU基准。rAF间隔和CPU工作每秒排空；性能窗口不读像素、不重放Pass、不采GL初始化遥测，也没有并行手机验收。

表中基线是前后关闭窗口的均值；均为完整帧提交率，**不是实际呈现帧率**。

| Scene | 竖屏 关闭→开启 | 横屏 关闭→开启 |
| --- | ---: | ---: |
| Saber ' Duel ' Arturia Pendragon [ セイバー ][ Servant ] [ Fate Stay Night ] | 30.09 → 58.55 | 30.12 → 59.54 |
| 'Sunshine' Chill & Study [Animated][Uwide][1080 HQ] | 30.07 → 59.78 | 30.10 → 59.60 |
| Sunset 水光之城 | 15.17 → 15.24 | 14.75 → 16.60 |
| Sad. | 30.09 → 59.89 | 30.07 → 59.72 |
| Ceremonial | 30.13 → 58.66 | 30.12 → 58.91 |
| 海琴烟_4k（鬼刀） | 30.06 → 59.83 | 30.10 → 59.89 |
| 余白 | 6.60 → 6.44 | 6.38 → 6.39 |
| [Chisa]Autumn and temple - Wuthering Waves | 19.59 → 21.13 | 18.25 → 18.38 |

代表组中位增益 **95.15%**，无大于5%的提交率退化。此结果不能外推到全库：重场景几乎没改善。主要窗口原生已完成请求合并RTT P50/P95/P99：开启 41.50/68.90/114.80 ms，关闭 43.70/91.20/137.50 ms；开启PCM100%、观察到bridge-delay0，但真正超时/拒绝计数不可取得。

**音频非退化门禁未通过**：主要对照 Sunshine横屏、Sunset竖屏、Chisa横屏P99比值分别1.233、1.117、1.458，均超过固定1.1门槛。P95均未超门槛，不能用合并分位数掩盖逐项P99失败。30秒独立ABA复测：

- 'Sunshine' Chill & Study [Animated][Uwide][1080 HQ]，横屏：P95 比值 1.00，P99 比值 0.93。
- Sunset 水光之城，竖屏：P95 比值 0.95，P99 比值 0.86。
- [Chisa]Autumn and temple - Wuthering Waves，横屏：P95 比值 0.99，P99 比值 1.11。

Chisa的长窗口P99仍未通过；复测不覆盖或删除原始失败。原始 `cohort.json`、`tail-repeats.json`、`guard-probe.json`、`phase-ab-refined.json`、`paused.json`，精确执行帮助脚本分别归档为 `measure-main-executed.mjs`、`measure-sweep-executed.mjs`、`measure-post-executed.mjs`。

## 剩余瓶颈：大目标链、GPU排队、脚本工作

另行进行7个场景各8秒的诊断采样，与规范性能窗口分开。实际调用计数由WebGL委托包装器记录；没有gl.finish，也没有把CPU时间当单Pass GPU时间。

| Scene | 每帧逻辑创建/复用/释放 | 每帧GL存储初始化请求 | 每帧请求颜色存储估算MiB | fence退休年龄P95 ms |
| --- | ---: | ---: | ---: | ---: |
| Saber ' Duel ' Arturia Pendragon [ セイバー ][ Servant ] [ Fate Stay Night ] | 0.00 / 5.00 / 0.00 | 0.00 | 0.00 | 30.00 |
| Sunset 水光之城 | 2.00 / 2.00 / 2.00 | 2.00 | 358.68 | 148.00 |
| [Chisa]Autumn and temple - Wuthering Waves | 21.00 / 68.00 / 21.00 | 5.00 | 84.30 | 92.70 |
| 【4K】 Bilibili拜年纪 良辰美景不问天 | 42.00 / 7.00 / 42.00 | 42.00 | 2657.81 | 881.80 |
| 余白 | 35.00 / 17.00 / 35.00 | 35.00 | 1151.36 | 348.10 |
| 麻匪 月半与鬼哭 所有元素自定义 | 140.00 / 67.00 / 140.00 | 102.00 | 1253.65 | 388.60 |
| [秋枫·塔诺卡]4K 初音未来-云天 随时间变化 高度自定义 | 85.00 / 10.00 / 85.00 | 80.00 | 1905.85 | 767.70 |

逻辑对象≠已初始化GPU目标：例如Chisa每帧逻辑创建21、实际存储初始化5。Bilibili稳态42次同规格3840×2160 RGBA16F初始化/删除，每帧约2658MiB累计颜色存储请求；这是累计请求字节，不是物理显存峰值。此处反复同规格创建有真实证据，不能归因为已证明的尺寸抖动。后几个重场景池驻留约219–256MiB，热目标准入拒绝持续发生；这7个稳态诊断窗口的LRU淘汰和描述匹配拒绝增量均为0，不能称为已证实的尺寸抖动或LRU频繁淘汰。完整计数与累计峰值保存在 `resource-audit.json`。新包没有进一步改变目标驻留算法。

委托的fence readiness CPU均值约0.03–0.07ms，单次最大低于0.5ms；无法解释数百毫秒帧间隔。Bilibili fence退休P95约882ms，结合大量完整尺寸目标请求，显示GPU/合成及资源压力。fence年龄包括原有双帧队列和轮询延迟，**不是单帧或单Pass GPU执行时间**。GPU timer query不支持，精确Pass时间仍NOT_VERIFIED。

《月半与鬼哭》短窗口apply工作约72ms、render提交约34–37ms，CPU也明显超预算；其576个计划Pass与大量对象/粒子/脚本应用仍需细分。Bilibili apply约0.5ms、render提交约9ms，却只有约3帧，主因不同。不能用统一减频来掩盖两类问题。

`resource-inventory.json`保存71个水流/水波/涟漪阶段的真实图输入输出、尺寸与依赖；完整描述、格式桶和生命周期保存在 `resource-audit.json`。图输入条数不是shader采样次数，动态采样数未验证。下一步应在相同格式/尺寸、读写/反馈/在途依赖约束下减少重复物化和重复存储初始化，并先通过严格像素等价再采性能；不能增加池预算或删除作者操作来换帧。

放弃的粒子目标共享方案：同一冻结状态maxRGB差44，约245441个颜色通道变化，alpha差0、关闭/关闭差0。所有相关产品改动已撤回；具体采样/精度原因未确认。保留失败包 `rejected-particle-batch-debug.apk`、精确源码快照、原始像素对照与 `rejected-particle-batch.json`，不作为最终包通过证据。

## 全库、完整性与恢复

- 最终包70 Scene横竖屏140个窗口均实际提交帧、关键GPU图coverage1、没有关键fallback或contextlost；截图在采样结束后取得。**这只是渲染推进检查，不能叫全部作者功能通过**。其中6个普通Scene共12方向窗口脚本状态为isolated，具体禁用binding/错误在 `analysis-final.json`，没有当作健康忽略。
- 普通库6个窗口PCM有效率低于99%；月半竖/横屏、秋枫横屏有超过500ms保护丢弃。月半总RTT中位约506–512ms，原生处理约29–38ms，较大部分延迟处于所测原生处理段之外；不能把总RTT当FFT耗时。原始timing和原因在 `sweep.json` 与 `analysis-final.json`。
- 8普通Scene×2方向冻结关闭/开启/关闭：16项RGB最大差0、alpha差0、关闭/关闭差0，像素非空；解冻后真实动画帧推进。Scene图执行本轮未改，不能把这16项外推成新包17个特殊模型逐模型像素验收。
- 同实例HOME隐藏/显示恢复，以及真实WEBGL_lose_context丢失/重建通过；旧runtime注册目标/纹理、renderer纹理均归零，2帧fence约束恢复。证据 `lifecycle.json`、`context-and-disposal.json`。
- 手机原始70个Scene包对电脑原包SHA-256逐个比较；特殊4场景546项原始包/提取资产另行新测。`all-scene-package-hashes.json`、`final-original-asset-hashes.json`。原始资产哈希不能代替每个模型像素验证。
- 3代表视频（Cyberpunk Anime Girl、Aeolian、2AM Cyberpunk High Rise）双方向：播放时间/解码帧实际推进。**76个完整视频库本轮未重跑**；原始结果 `representative-videos/`、`video-scope.json`。
- OCR与目视截图检查见 `screenshot-ocr-summary.json`、`visual-review.json`；OCR只检查已知加载/错误文案，不能代替参考画面或逐像素检查。

## 20分钟普通重场景

选择全库扫描发现最慢的普通Bilibili4K，选择理由在采样前固定，特殊场景长期测试按用户要求暂缓。真实原生音乐，横屏、固定属性/分辨率，目标遥测/Pass profiler均关闭、2秒排空，系统每30秒采样。沿用测试前已有的USB亮屏设置15，没有新增覆盖，测试后复核仍为15。

持续 1201.51 秒，完整提交 3.23 次/秒；提交完成间隔 P50/P95/P99 = 305.40/358.70/551.20 ms。首/末四分之一为 3.16/3.29 次/秒，比值 1.04。这段长期分布来自 CPU 完整帧提交完成时间；短窗口分布来自 rAF 时间，二者不能混用为硬件呈现时间。

RTT P50/P95/P99 = 273.50/339.40/423.40 ms；PCM 有效率 99.306%，音频源活跃比例 99.287%；丢弃原因 {"pcm": 4725, "bridge-delay": 17, "waiting-for-pcm": 16}。超过 500ms 的桥接样本丢弃 17 条，真正超时/拒绝请求总数 NOT_VERIFIED。完整渲染诊断 True，帧样本缺口 0。

应用 PSS 范围 285.18–2663.53 MiB，GL mtrack 采样峰值 2360.66 MiB。第 5–20 分钟应用/播放服务 PSS 回归斜率分别 -6.92/0.15 MiB/min；平台区间中位数增长 -62.84/0.83 MiB。这里存在大幅周期波动，不能用低终点值或单一斜率宣布无内存压力，也不能把 PSS/GL mtrack 等同于精确物理 GPU 驻留。30 秒采样还可能漏掉更高峰值。

热状态序列取值 [1]；新鲜 HAL skin 温度 P50/最大值 44.82/46.09°C。忽略 thermalservice 的陈旧缓存温度。USB powered=['true']，电量=['100']，Battery status=['5']（5 为 Full，不能描述为持续主动充电）。这不是恒温、断电或受控功耗实验；音画端到端延迟也未测得。

长期实际完成的原生state请求约 3.96 次/秒，FFT运行计数增量约 3.95 次/秒；分析仍按需请求，配置上限10Hz未修改，但实际频率在重负载下达不到该上限。不能用“配置未改”宣称满频音频分析已验证。

原始 `stability/chunks.ndjson`、`system.ndjson`、`summary.json`；稳定完成不等于流畅或桥接通过，约3帧本身即为失败。

## 构建、桌面及未执行项

Android Debug APK编译、v2签名、安装启动成功；macOS ARM64构建成功、严格deep ad-hoc hardened签名验证通过。687项Node核心/Scene/Mac/原生分析回归通过，0失败/0跳过/0todo。编译已有warnings原样留在日志。Developer ID签名/公证、Windows构建、完整桌面GUI全库回归、Rust/Kotlin全部单测未在本轮另跑，不能描述成这些均通过。

原生蓝牙耳机未验证按用户要求保留；本轮未推进。特殊三体、Earth、UnclePanda、Zotac仅作新包渲染扫描与资产哈希，未作新的完整轨迹/逐模型像素/各20分钟测试。实际Scene独有呈现率、端到端音画延迟、受控功耗、精确物理显存和单Pass GPU时间均NOT_VERIFIED。SurfaceFlinger只读尝试 `surface-presentation.json`，窗口表面刷新即使可取得也不能当作Scene独有呈现率。

验收失败保留：主要P99门禁、部分全库PCM窗口、普通流畅率、低帧重场景、脚本isolated告警；粒子合批原型已撤回。一次资产校验脚本把gifscene.pkg误写成scene.pkg导致阶段退出1，保留 `all-scene-package-hashes-invalid-basename.json`；纠正宿主路径后独立重跑，不改APK。所有阶段退出和复跑在 `post-complete.json`、`post-recovery-complete.json`。其它历史控制/工具错误与排除原因见 `measurement-corrections.json`，没有把旧包和失败控制混入最终统计。

原有3首队列、当前歌曲、暂停位置145127ms、循环模式、音量、视觉选择、自动旋转和亮屏设置恢复；见 `restored-state.json`、`power-restored.txt`，最终日志 `final-logcat/`。没有清空用户数据、删除素材、执行破坏性Git或全局升级依赖。

## 可复用命令

在项目根目录执行；重新构建产生的是新包，必须重新核对SHA并独立验收，不能继承本报告结果。

```sh
bun run android:build
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-new-device node scripts/android-device.mjs tests/.android-m3-ordinary/artifacts/NanoMusic-Android-M3-Ordinary-debug.apk
node --experimental-strip-types --test tests/*.test.ts
bun run build:mac
codesign --verify --deep --strict --verbose=2 src-tauri/target/release/bundle/macos/NanoMusic.app
node scripts/android-residency-performance.mjs --duration-ms=1200000 --drain-ms=2000 --expect-scene=we-e6357b557da27048 --expect-apk=3bf55486d18f7ab85e4de4a2d3838a8c14b944d666f00dff97b0999ae4ebf9ed --output=tests/.android-new-stability
```

长期测量前应选择对应真实Scene并播放真实音乐；输出目录必须全新。若本机Gradle仍需已配置代理，本次构建使用 `JAVA_TOOL_OPTIONS` 的本机127.0.0.1:7897代理与workers.max=4，详见 `environment.json` 和构建日志。无需安装模拟器或升级整个工具链。

机器可读最终结论：[gpu-performance-verification.json](gpu-performance-verification.json)。旧驻留优化报告保存在 [gpu-performance-verification-before-ordinary.json](gpu-performance-verification-before-ordinary.json)，其7e4...包的通过项为历史，不能作为当前包新验收。

**本轮调度修复已实现并得到可复核收益；绝大多数普通场景流畅目标未完成，仍PARTIAL。整体M3未READY。** 后续优先普通场景的大尺寸目标物化/存储重建和CPU脚本热点，并保留严格画面/音频门槛；暂不扩大到特殊3D改造。
