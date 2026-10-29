> 历史包专项报告；当前50597362开发包的结论、未过项及范围见 [最新收尾](CLOSEOUT.md) 与 [局部缓存/目标复用](LOCAL_PIXEL_CACHE.md)。本页旧通过数不继承到当前包。

# Android 普通 Scene：目标生命周期与脚本数据优化

状态：**NANO_ANDROID_M3_LIFETIMES_PARTIAL**；整体 **NANO_ANDROID_M3_PARTIAL**。本轮实现两项最小修复并用最终包重新验收，**“绝大多数普通 Scene 流畅”目标仍未完成**，没有降低门槛。

新包普通库66 Scene×2方向共132窗口，最低 ≥27次完整帧提交/s且P95 rAF提交间隔≤50ms：**50/132（37.88%）**，双方向都通过 **25/66**。60档 ≥54次/s且P95≤25ms为 **18/132**，双方向 8/66。既定90%最低通过率未满足。提交率不是实际呈现帧率。

旧3bf包的29/66是问题参考。本次为每窗口固定seek3000ms，旧全库是连续播放，作者动画时钟也自然演进；**不能把新旧通过数差异直接解释为因果收益或退化**。新包内 OFF→ON→OFF 为本轮增量对照依据。

## 版本、构建与证据

- 最终 APK：`tests/.android-m3-lifetimes/artifacts/NanoMusic-Android-M3-Lifetimes-debug.apk`，354651682 bytes，SHA-256 **`e958d3a8219962410fd7a4727f7bb4e62a3a76f4ae691eeb3563d713d609eb65`**。
- 包 `com.nanomusic.player`，0.1.0/1，minSdk24/targetSdk36，arm64-v8a，Debug v2签名有效；保留应用数据安装、启动。设备 OnePlus PLU110，Android16/API36，ColorOS16.0.10，Adreno825/WebView152，serial `3B668701BTZ00000`；`device/result.json`、`installed-final.json`。
- 分支 `codex/android-mobile-integration`，HEAD `92db5e93c3d02832e9fe486b1aed2ff8b9a15fe8`，保留原有脏工作区。实际源码由389文件 `source-at-build.json` 和 `artifacts/source-at-build.tgz` 标识，归档SHA **`2a4acc7b512d5fe635fd8cde3afb6d877139c91d90c9e6d88b260ddf16b1f248`**。构建后归档源码变化数量 0，见 `source-current-verification.json`；后增宿主验收帮助脚本、归约脚本和文档未编入APK。
- Node24.19/Bun1.4.4、Rust1.99、JDK21.0.12.1、Gradle8.14.3、Tauri CLI2.11.4/API2.11.1，现有Android SDK/BuildTools35/NDK30及aarch64-linux-android；未升级依赖、未安装模拟器。

以下证据路径均相对于 `tests/.android-m3-lifetimes/`。旧包、失败原型和本包数据分开归档，不混入验收计数。

## 为什么原先37个普通场景无法通过

历史真机时序分型为：28个GPU/目标管线压力、6个CPU帧中位已超33.33ms且伴随GPU压力、3个混合。这个分型是症状证据，**不是精确单Pass GPU归因**。当前每个场景完整图与实测尺寸见 `graph-inventory.json`，原始分型见 `failed-scenes-baseline.json`，新包逐项对照见 `analysis-final.json`/`cohort.json`。

1. 保守生命周期把非command copy/select都视作可能借用源纹理，沿下游传播到帧末；Android实际上会把瞬态copy/tint/opacity物化成独立FBO。Bilibili54 Pass、49静态槽中有47个旧计划保留到末Pass，直接读取计划只需3个；最终释放仍尊重运行时真实借用，不能把计划缩短数量当实测分配减少。
2. 图层脚本回调每次构建/复制最多64层的完整Scene宿主快照，VM随后再次复制；即使整个编译模块没有任何图层访问也照做。月半86绑定/140节点，旧拷贝工作很重；本轮仅省去编译结果证明完全不用的部分，所有回调频率和状态更新保留。
3. GPU剩余工作是真实大尺寸多阶段渲染：Sunset有6526×3602目标、47次renderer调用；月半576计划Pass/518调用；Bocchi381/511。部分SceneColor静态槽继承作者大目标尺寸，单独拆分会改变实际尺寸、采样和图像。本轮保留这些规格；不能借“修复”之名降分辨率。
4. 一些目标的历史反馈/后续消费者仍确实需要长驻留；原256MiB池只限制闲置池，不等于全部活动目标或物理显存。少创建并不消除仍需执行的shader、拷贝和填充成本。

下表关为前后OFF窗口提交率均值，开为同包ON；所有作者shader、精度、目标尺寸、效果与绘制顺序不变。Pass/调用是编译图Pass数/冻结单帧renderer.render次数，二者均不是GPU物理draw-call计数。

| Scene | 原症状 | 最大实测目标 | Pass/调用 | 竖屏 关→开 | 横屏 关→开 | 新包双向最低门槛 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Sunset 水光之城 | GPU/目标 | 6526×3602 | 26/47 | 11.10 → 10.98 | 12.65 → 12.59 | 未通过 |
| Timeless | GPU/目标 | 3840×2160 | 123/102 | 10.90 → 10.82 | 10.90 → 10.82 | 未通过 |
| zero two - darling in the franxx | GPU/目标 | 3840×2160 | 72/50 | 13.28 → 13.12 | 13.62 → 13.42 | 未通过 |
| 【4K】 Bilibili拜年纪 良辰美景不问天 | GPU/目标 | 3840×2160 | 54/56 | 2.32 → 9.17 | 2.14 → 9.02 | 未通过 |
| [4K]CITRUS - go to class | GPU/目标 | 3840×2160 | 93/89 | 18.18 → 18.03 | 19.91 → 20.02 | 未通过 |
| 喜多川海夢 | GPU/目标 | 5392×3033 | 101/97 | 10.74 → 10.82 | 11.12 → 10.82 | 未通过 |
| Asuka Langley Soryu 明日香 EVA | GPU/目标 | 5391×3032 | 229/238 | 8.38 → 8.43 | 9.06 → 9.10 | 未通过 |
| 超天酱 ✞升天✞ NEEDY_GIRL_OVER_DOSE 无所不知的安娜 | GPU/目标 | 6400×3708 | 22/25 | 11.69 → 11.84 | 12.14 → 12.09 | 未通过 |
| 麻匪 月半与鬼哭 所有元素自定义 | CPU+GPU | 5760×2880 | 576/518 | 3.04 → 3.24 | 3.25 → 3.70 | 未通过 |
| 麻匪 音频识别 Media Player | CPU+GPU | 3840×2160 | 366/303 | 5.81 → 6.49 | 6.07 → 6.91 | 未通过 |
| Hitori Gotou Bocchi the Rock! 2.0 | CPU+GPU | 3840×2160 | 381/511 | 4.33 → 4.32 | 4.69 → 4.65 | 未通过 |
| 水族馆_功夫李白 | GPU/目标 | 4000×2267 | 55/79 | 19.24 → 18.07 | 20.83 → 20.72 | 未通过 |
| Namakxin / Art Girl A2 4K | GPU/目标 | 3840×2160 | 111/125 | 12.73 → 12.83 | 13.40 → 13.23 | 未通过 |
| NIXEU【Dragon & Lotus】 | GPU/目标 | 4061×2866 | 53/60 | 13.81 → 14.08 | 14.05 → 13.78 | 未通过 |
| Dome 4k {Artwork by WLOP} | GPU/目标 | 3840×2160 | 227/217 | 8.64 → 8.98 | 9.88 → 10.12 | 未通过 |
| EVE / Stellar Blade [4K] | GPU/目标 | 3840×2160 | 200/219 | 8.25 → 8.44 | 8.83 → 8.70 | 未通过 |
| 今汐 | GPU/目标 | 3840×2160 | 31/45 | 10.79 → 16.69 | 11.35 → 17.39 | 未通过 |
| [鸣潮]_憩 | GPU/目标 | 4890×2445 | 25/27 | 4.14 → 14.02 | 4.05 → 14.06 | 未通过 |
| [秋枫·塔诺卡]4K 初音未来-云天 随时间变化 高度自定义 | 混合 | 4500×3840 | 246/276 | 2.73 → 2.76 | 2.83 → 2.77 | 未通过 |
| 麻匪 東京喰种 高槻泉 媒体识别 Media Player 16:9 16:10 21:9 32:9 | GPU/目标 | 5120×1440 | 209/187 | 8.41 → 8.68 | 9.78 → 12.20 | 未通过 |
| Chosen of the Wolf Katarina (Adjustable; 4k) | GPU/目标 | 4558×4501 | 186/110 | 3.73 → 3.85 | 5.16 → 5.36 | 未通过 |
| just a girl | GPU/目标 | 3417×2560 | 72/78 | 17.13 → 16.83 | 18.16 → 18.40 | 未通过 |
| Tsukatsuki Rio. Blue Archive. | CPU+GPU | 3770×3704 | 275/265 | 7.11 → 7.19 | 9.28 → 8.57 | 未通过 |
| Akali (League of Legends; Adjustable; 4k) 带有中文翻译 MX | CPU+GPU | 2440×3564 | 305/231 | 7.19 → 7.87 | 7.41 → 8.02 | 未通过 |
| 麻匪 UnclePanda Blue 双UI布局 角色音频互动 120项自定义 16:9 16:10 21:9 32:9 | 混合 | 5120×1440 | 379/255 | 9.23 → 9.45 | 11.44 → 11.42 | 未通过 |
| So you've come for me \| 4K | GPU/目标 | 3840×2160 | 58/80 | 11.74 → 11.95 | 12.31 → 12.26 | 未通过 |
| 余白 | GPU/目标 | 3840×2160 | 159/170 | 4.91 → 4.87 | 4.87 → 4.99 | 未通过 |
| Nissan Silvia (S13) (1988) - Tokyo Reflections by ado | 混合 | 3840×2160 | 32/43 | 14.85 → 19.42 | 15.48 → 19.58 | 未通过 |
| Miku-清平乐 | GPU/目标 | 3300×3100 | 129/126 | 18.75 → 19.91 | 19.96 → 20.54 | 未通过 |
| 水墨天南 踏雪驭龙 32:9—16:9——夜莺Night【原画师：Wlop-】Ghost Blade | CPU+GPU | 7680×1101 | 227/214 | 7.07 → 7.20 | 7.69 → 7.97 | 未通过 |
| 【凡人修仙传】紫灵 冰清玉洁 | GPU/目标 | 3840×2160 | 124/141 | 11.46 → 11.07 | 11.54 → 11.43 | 未通过 |
| 孤独摇滚 【虹夏】--🐟渊 | GPU/目标 | 3555×2555 | 98/97 | 5.44 → 5.53 | 5.43 → 5.48 | 未通过 |
| [Chisa]Autumn and temple - Wuthering Waves | GPU/目标 | 3840×2160 | 191/190 | 15.30 → 15.71 | 16.92 → 16.95 | 未通过 |
| 鸣潮 Wuthering Waves \| Mornye | GPU/目标 | 3840×2160 | 89/95 | 16.73 → 17.54 | 17.37 → 17.96 | 未通过 |
| Chisa Wuthering Waves 《鸣潮》中的千咲 [4K] | GPU/目标 | 3840×2160 | 106/91 | 12.35 → 15.73 | 13.36 → 16.34 | 未通过 |
| 【诛仙】陆雪琪 等待的沉默 | GPU/目标 | 3840×2160 | 124/124 | 9.62 → 9.85 | 10.47 → 10.28 | 未通过 |
| 【完美世界】柳神 九劫焚天 | GPU/目标 | 3840×2160 | 96/109 | 13.25 → 13.22 | 13.32 → 13.50 | 未通过 |

## 采用的最小修改与放弃的方案

只改4个应用文件：

- `sceneRenderExecutor.ts`：直接读取计划缓存；保留原静态槽、首个实际描述及ping-pong共享；在槽内全部SSA最后读取之后才归还，实际借用输出延长真实owner生命周期；持久资源不提前释放。
- `sceneGraphBackend.ts`：适配器报告执行后真实借用的backing，Android普通Scene启用精确释放；独立3D模型Scene保留原退休路径。原完整描述匹配、256MiB闲置预算、淘汰与在途约束不变。
- `sceneScriptCore.ts`：检查所有编译函数的thisScene读取与隐式图层写入；只有证明不需要图层的模块才省略完整快照，仍提供真实sceneGeneration。缓存的是不可变需求判断，不缓存可变场景内容，跨回调可见性保留。
- `sceneRuntime.ts`：仅Android兼容路径开启宿主数据优化；桌面默认原路径。

增量 `iteration.patch` 相对本轮初始脏工作区，而非HEAD，原始备份 `source-before.tgz`/`host-source-before.tgz`。增加了真实借用、共享物理尺寸、fallback、脚本init和隐式写入等回归，本轮根目录708项测试通过；未包括嵌套扩展测试目录，不能称整个仓库所有测试。

放弃且未进入最终包：首版按SSA拆目标使Sunset像素最大差129；保留首尺寸但拆开原共享槽的一版使Sunset约12.8→4.68/s；中性UV同尺寸的直接GPU纹理传输试验仍有Bilibili最大差14、Sunset差1，OFF/OFF差0，原因未进一步证明。失败包、精确源码、差异统计与像素SHA留在 `artifacts/rejected-descriptor-candidate/`、`rejected-split-lifetimes/`、`target-only-b6/`及`copy-probe.json`。首两版原型的原始像素同名文件被后续诊断覆盖，原始字节不可复核；具体缺口与b6保留项见 `prototype-pixel-provenance.json`。最终e9的132窗口及时间序列采用独立命名保存原始字节，不受影响。这些原型数据不是最终包验收。未重新引入上一轮无收益的纯copy/solid缓存。

## 同包实测收益与剩余开销

41个场景×2方向×3模式共246个对照窗口，另58个ON窗口，总304窗口；新包开启扫描70 Scene双向140窗口。原37失败窗口6s，其他4s，5s开关预热；真实Lily.μ Ogg每窗口固定seek3s。视口、DPR、分辨率与项目属性在每组三窗口一致，前后OFF夹住ON；原作者时钟、粒子自然演进，系统自适应刷新和热状态未锁定，不能描述成恒定GPU基准。短尾分位数稀疏，不能认证总体P99；30秒复测见 `regression-followups.json`，新失败另测 `new-failures-ab.json`，原失败不覆盖。

对照组提交率增益中位数 **1.01×**，原失败组 **1.01×**，1.5×门槛未满足。主要短窗口 >5%提交率退化 2项，桥接P95/P99>1.1比值 30项，分别保留完整指标与后续复测。不能用合并分位数隐藏逐项失败。

额外复测保持原结论并单独列出：水族馆竖屏和Rio横屏30秒对照的FPS比值为1.008/1.069，原先>5%退化未复现；今汐竖屏/横屏与Nissan横屏仍分别出现RTT尾比1.533(P95)、1.366/1.247(P95/P99)、1.327(P99)，音频尾延迟门槛仍失败。另4个新未通过场景（侠&忍、Yor、鬼刀、紫灵）双向15秒OFF/ON/OFF比值约0.987–1.029，关闭优化时也未稳定达到门槛；不能把全部新旧计数差异归因本轮改动，也不能用复测抹去原扫描失败。原始 followup-summary.json。

运行时纯临时槽拆分原型、内部完整覆盖前invalidate原型均单独归档，决策见本报告后续补充；它们没有进入APK，不混入上述新包原始路径验收。

性能窗口不读像素、不重放Pass、不运行GL分配包装、不并行手机验收。提交计数与图执行增量不一致项 0，rAF样本缺口窗口 0。所有窗口的时间戳、CPU、fence、RTT P50/P95/P99、PCM及条件在 `experiment.json`、`sweep.json`、`analysis-final.json`。`factorial.json`在同包分别开关两项修复，区分CPU和目标贡献；不能当作精确GPU计时。

以下为独立资源诊断的OFF→ON→OFF，每窗口8s，包含委托包装器开销；**不是规范帧率窗口**。记录的是实际发出的WebGL存储初始化请求，不是驱动物理GPU分配。

| Scene | 每帧GL存储初始化请求 | 每帧请求颜色存储估算MiB | 每帧池准入拒绝 | 每帧淘汰 |
| --- | ---: | ---: | ---: | ---: |
| 【4K】 Bilibili拜年纪 良辰美景不问天 | 42.00 → 0.00 → 42.00 | 2657.81 → 0.00 → 2657.81 | 42.00 → 0.00 → 42.00 | 0.00 → 0.00 → 0.00 |
| Sunset 水光之城 | 2.00 → 2.00 → 2.00 | 358.68 → 358.68 → 358.68 | 2.00 → 2.00 → 2.00 | 0.00 → 0.00 → 0.00 |
| 麻匪 月半与鬼哭 所有元素自定义 | 97.00 → 97.00 → 97.00 | 1226.16 → 1226.16 → 1226.16 | 97.00 → 97.00 → 97.00 | 0.00 → 0.00 → 0.00 |
| Hitori Gotou Bocchi the Rock! 2.0 | 37.00 → 37.00 → 37.00 | 506.01 → 506.01 → 506.01 | 36.00 → 36.00 → 36.00 | 0.00 → 0.00 → 0.00 |
| [Chisa]Autumn and temple - Wuthering Waves | 5.00 → 5.00 → 5.00 | 75.22 → 75.22 → 75.22 | 5.00 → 5.00 → 5.00 | 0.00 → 0.00 → 0.00 |
| Akali (League of Legends; Adjustable; 4k) 带有中文翻译 MX | 23.00 → 13.00 → 23.00 | 639.09 → 610.40 → 639.09 | 23.00 → 13.00 → 23.00 | 0.00 → 0.00 → 0.00 |
| [秋枫·塔诺卡]4K 初音未来-云天 随时间变化 高度自定义 | 80.00 → 80.00 → 80.00 | 1887.67 → 1887.67 → 1887.67 | 80.00 → 80.00 → 80.00 | 0.00 → 0.00 → 0.00 |

逻辑对象创建/复用/释放、完整描述与自然单帧分配顺序、窗口峰值声明/观察颜色存储、桶和委托CPU成本保存在 `resource-audit.json`。估算字节不含驱动对齐、压缩、延迟释放与物理重命名；初始化调用为零也不能称物理GPU分配为零。动态shader采样次数、精确单Pass GPU时间和物理GPU驻留仍NOT_VERIFIED；没有将gl.finish或CPU耗时冒充这些指标。

原生PCM/FFT线程、分析上限10Hz、500ms桥接RTT保护、2帧GPU在途上限未改。月半的已完成请求显示，较大延迟发生在已测原生处理区间之外；`newNativeBridge`同时列原生服务、FFT与外部等待，后者含调度/消息交付，不能直接当GPU时间或端到端音画延迟。普通ON窗口PCM或桥接保护未达标 5项，无法称音频已全面通过。

## 图像、反馈、恢复及全库

- 普通66×2共132冻结OFF/ON/OFF：完整输出RGBA8颜色/alpha、OFF/OFF均零差；每个目标实际尺寸/type/format及renderer调用数相同。44个脚本窗口的完整VM/属性/共享/宿主/跨层状态及回调数相同，原始gzip像素和状态保存在 `frozen-all/`。这是输出RGBA8等价证据，不声称所有中间浮点位模式都被读取比较。
- 3个含持久目标的普通场景（水族馆、Miku清平乐、余白），加Bilibili/Sunset/月半，双向各12帧真实递进时间序列，反馈与动画对照见 `temporal.json`/`temporal/`。状态 PASS，12组全部动画变化且逐帧颜色/alpha/OFF控制差为0。原先一次返回36帧的大包宿主调用超时，该失败保留；后改成每帧立即传回保存，独立重跑完成，见 temporal-original-timeout.mjs、temporal-streamed.mjs 和 streamed-temporal-stages.json。完整性阶段固定真实PCM和时间条件，未用作性能窗口。
- 同实例HOME隐藏/显示与实际WEBGL_lose_context丢失/恢复见 `lifecycle.json`、`context-and-disposal.json`；旧实例注册目标/纹理归零与2帧约束恢复另有断言。
- 70 Scene双向真实推进是渲染烟测，不等于全部作者功能完整性。普通脚本isolated窗口 12，详细binding/故障保留；这些已有受限VM兼容债务不作为健康PASS。特殊4场景按用户要求仅当前包烟测和原资产校验，未新作逐模型像素、完整轨迹与各20min验收。
- 70原始Scene包与电脑原包逐SHA-256比较；特殊4场景的原始包/提取资产新测见 `all-scene-package-hashes.json`、`final-original-asset-hashes.json`。原资产哈希不是逐模型像素验收。
- 代表3视频双向实际解码/时间推进；完整76视频库未重跑。`representative-videos/`、`video-scope.json`。146张真机截图OCR未发现已知加载/错误文案，5张代表帧有独立目视记录；这不等于全部作者效果语义验证。396份冻结RGBA、132份脚本状态和432份动画RGBA已逐文件核验SHA及解压长度，见 raw-byte-verification.json。真实440Hz音频4个横竖屏窗口均获得原生FFT峰bin19，见 tone.json。

## 20分钟稳定性

按实施前规则，从新包全库 ON 扫描中选择最低提交率的普通场景：**[秋枫·塔诺卡]4K 初音未来-云天 随时间变化 高度自定义**，方向 0。不是测完后选择更易通过的场景。真实原始 Ogg、repeat single，连续 **1200.19s**，完整提交 **2.85/s**；提交完成间隔 P50/P95/P99 = 353.10/634.80/670.10ms。首/末四分之一 2.85/2.86，比值 1.00。

桥接已完成请求 RTT P50/P95/P99 = 332.10/630.80/697.30ms；PCM 有效率 89.0419%，sourceActive 87.2654%，超过500ms/bridge-delay 丢弃 330。原因计数 {"bridge-delay": 330, "pcm": 3039, "waiting-for-pcm": 44}。实际完成请求约 2.84Hz，FFT 计数增量约 2.81Hz；这与保留10Hz配置上限是两回事，不能声称满频已验证。真正未完成、拒绝、超时请求总数 NOT_VERIFIED。

应用 PSS 采样峰值 1695.82MiB，GL mtrack 峰值 1354.33MiB。第5–20分钟应用/播放服务 PSS 回归斜率 -0.67/0.10MiB/min；早晚平台区间中位增长 -439.26/1.52MiB。30秒采样可能漏峰值，PSS/GL mtrack不是精确GPU物理驻留，也不能只用斜率证明无分配压力。

OS热状态 [3]，新鲜HAL skin 温度 P50/最大 48.63/49.72°C，未用陈旧缓存温度。USB powered=['true']，电量=['100', '99']，status=['2', '5']（5为Full，不能称持续主动充电）。系统亮屏原设置与覆盖见 power-override.json/power-restored.txt。没有受控散热、断电功耗或光学音画测量。

原始 `stability/chunks.ndjson`、`system.ndjson`、`summary.json`，选择在 `stability-selection.json`；退出状态保留于 `stability-process.json`。完整渲染状态 True，提交工作样本缺口 0。低帧或桥接不达标不会因为连续运行完成而变成PASS。

## 桌面回归、限制及结论

Android编译/签名/安装成功；macOS ARM64构建成功，strict deep ad-hoc hardened签名通过，708项核心/Scene/Mac/原生分析回归通过，0失败/跳过/todo；已有编译警告保存在日志。DeveloperID签名、公证、Windows构建、完整桌面GUI全库、独立全量Rust/Kotlin单测本轮未另跑。蓝牙耳机按用户要求未推进。

SurfaceFlinger只读尝试 `surface-presentation.json`，窗口表面时间戳即使有值也不代表Scene内容每次更新；独有实际呈现率、端到端音画同步和受控功耗NOT_VERIFIED。因此即使部分指标改善也不能宣布M3 READY。

全库与资源诊断之后，在分项测试选择场景的准备阶段，WebView渲染进程于12:44发生SIGTRAP，未被全部关联WebView处理，继而导致宿主应用崩溃。ThreadPoolForeg原生栈与exit-info已保留，根因尚未验证，不能认定OOM或归因某个shader。此后阶段最初因进程不存在失败；同一APK保留数据冷启动后独立重跑，见 `post-recovery-complete.json`。恢复后的通过项不抹去此前场景切换稳定性FAIL。

所有最终结论只对应本报告SHA的APK。原用户3首队列、暂停位置145127ms、曲目/音量/循环/视觉、自动旋转及亮屏设置恢复，见 `restored-state.json`、`installed-final.json`、`power-restored.txt`。完整日志 `final-logcat/`、`recovery-logcat-live.txt`，原始崩溃记录 `crash-after-post-failure.txt`、`exit-info-after-crash.txt`。失败、控制限制、阶段退出和重跑均保留；未删除用户素材、未覆盖初始修改、未执行破坏性Git或无关升级。

本轮两项局部优化已实现并完成相应验证；**绝大多数普通Scene流畅目标未完成，整体M3仍PARTIAL**。剩余优先级是普通场景真实大尺寸合成/快照/效果物化的带宽、仍不可退休的活动目标和重脚本应用；下一步只能在独立等价证明后调整相应数据流，暂缓特殊3D，不以减模型/特效/分辨率或放宽音频保护换READY。

## 补充：两项运行时目标复用试验（均放弃）

这部分是安装同一e9包后单独施加的运行时诊断假设，明确不属于最终APK默认路径验收。所有其他性能/像素/长期证据采样期间均未施加这些改写，实验结束恢复原图并恢复用户状态，最后复核安装SHA与389文件不变。

内部完整覆盖的FBO在blit前执行invalidate：4个横屏OFF/ON/OFF像素完全一致，但提交率比值1.017/1.015/0.995/0.979，无稳定收益，未采用。原始 overwrite-probe.json。

在实施前检查图依赖后，仅把完全同描述的纯temporary共享槽拆成逐SSA目标，保护所有SceneColor、混合类型、持久、历史与preserve目标，保留全部原始Pass和物理规格。7个场景×2方向冻结测试42份RGBA逐文件哈希验证，颜色/alpha/OFF控制均零差，目标尺寸/格式/type与renderer调用数相同。随后独立横屏18秒窗口、10秒预热，真实音乐固定seek3s，OFF→ON→OFF，不在性能窗口读像素或包装GL。

| Scene | OFF→ON→OFF 完整帧提交/s | ON / 前后OFF均值 | RTT P95/P99比 |
| --- | ---: | ---: | ---: |
| 【4K】 Bilibili拜年纪 良辰美景不问天 | 13.72 → 9.97 → 9.02 | 0.877× | 1.207/1.290 |
| Sunset 水光之城 | 12.66 → 12.10 → 12.14 | 0.976× | 0.767/0.970 |
| 麻匪 月半与鬼哭 所有元素自定义 | 4.17 → 2.70 → 4.17 | 0.648× | 1.565/1.500 |
| Hitori Gotou Bocchi the Rock! 2.0 | 4.63 → 4.56 → 4.55 | 0.994× | 1.035/1.062 |
| [Chisa]Autumn and temple - Wuthering Waves | 17.30 → 17.06 → 17.16 | 0.990× | 1.223/1.317 |
| [秋枫·塔诺卡]4K 初音未来-云天 随时间变化 高度自定义 | 2.88 → 3.81 → 2.88 | 1.324× | 0.786/0.994 |
| Akali (League of Legends; Adjustable; 4k) 带有中文翻译 MX | 8.14 → 2.76 → 8.09 | 0.340× | 3.073/3.012 |

结果：秋枫有局部收益，但月半和Akali在前后控制恢复时仍严重退化，不能作为通用Android优化。Bilibili前后控制漂移较大，不能用其比值单独推断因果。试验开始热状态1，未锁环境温度、GPU频率或作者时钟；18秒结果也不能认证总体P99。进一步拆分可能增加活动/池内存周转，精确驱动成本未测得，不把猜测写成确定归因。该方案**未合入**，也未引入按场景名字启用的例外。完整图、像素、逐请求和决策：hybrid-transient-probe.json、hybrid-transient-summary.json、hybrid-prototype-raw-verification.json、hybrid-probe-stages.json。关闭后月半约4.17、Akali约8.09，未用恢复结果覆盖原扫描失败。

## 可复用命令

```sh
bun run android:build
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-new-device node scripts/android-device.mjs tests/.android-m3-lifetimes/artifacts/NanoMusic-Android-M3-Lifetimes-debug.apk
node --experimental-strip-types --test tests/*.test.ts
bun run build:mac
codesign --verify --deep --strict --verbose=2 src-tauri/target/release/bundle/macos/NanoMusic.app
node scripts/android-residency-performance.mjs --duration-ms=1200000 --drain-ms=2000 --expect-scene=we-19bdfa1f9ba70915 --expect-apk=e958d3a8219962410fd7a4727f7bb4e62a3a76f4ae691eeb3563d713d609eb65 --output=tests/.android-new-stability
```

构建使用本机已有JDK/SDK/NDK；如Gradle仍需要现有代理，执行前缀在 `android-build.log`，本轮使用127.0.0.1:7897和workers.max=4。长期命令前需选择对应真实Scene并播放真实音乐，输出目录必须全新；重构建的新SHA必须重测，不能继承本报告结果。
