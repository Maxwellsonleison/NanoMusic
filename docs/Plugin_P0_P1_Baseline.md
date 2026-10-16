# NanoMusic 插件化 P0 基线与 P1 拆分记录

记录日期：2026 年 10 月 15 日。本文保留 P0/P1 当时的实现事实；后续权限与格式变化见 [P2 开发规范](Plugin_P2_Theme_Development.md) 和 [P2 验证记录](Plugin_P2_Validation.md)。

本轮落地统一主题目录、选择解析与视觉宿主，保留原主题组件、播放服务、外部资源索引和旧偏好存储。第三方主题包安装、公开 SDK、权限代理和新主题格式尚未开放。目标架构见 [架构设计](Plugin_Architecture_Design.md)，后续门槛见 [实施计划](Plugin_Implementation_Plan.md)。

## 基线来源与复现输入

拆分前 `src/App.tsx` 的 SHA-256 为 `73cf96bbe938043cb6c18aa987495290085b18495b93acbe1698de7be00895a0`。基线包含工作区当时已有的 Mac 外部视频修复，不将这些改动归入本轮插件化。

冻结的 [旧渲染路径](../tests/extensions/fixtures/LegacyVisualBaseline.tsx) 保留原组件选择和宿主歌词条件，不读取新注册表或调用新宿主。测试页分别挂载旧路径和新路径，使用同一批未改写的主题组件；因此该比较验证本轮宿主拆分的等价性，不充当主题算法今后修改时的独立视觉真值。

P0 产品构建先保存到独立目录，再构建 P1。真实播放回归分别运行两个产物，使用程序生成的 60 秒、16 kHz、单声道、16-bit 静音 WAV。原生验证另配同名 LRC，包含 0、5、10、20 秒四行；不使用用户音乐文件。

视觉比较固定 1280×820、设备像素比 1、中文歌词、确定性频谱、随机种子和 60 Hz 手动时钟；resize 用例切到 960×640。视频暂停在起始帧，CSS 过渡固定到同一进度。比较门槛在运行前设为：任一 RGB 通道差大于 2 的像素比例不超过 0.1%，同时要求 DOM 歌词归属、媒体属性和调度循环数一致。

## 原有主题行为矩阵

| ID | 原实现 | 歌词归属 | 保留的关键输入 |
| --- | --- | --- | --- |
| spatial | Three.js 空间歌词 | 集成 | 歌词数组、当前行、音频分析 |
| ocean | Canvas 海浪网格 | 宿主叠加 | 音频分析、播放状态 |
| wave | Canvas 波形 | 宿主叠加 | 音频分析、播放状态 |
| particles | Canvas 粒子 | 宿主叠加 | 音频分析、播放状态 |
| spectrum | Canvas 环形频谱 | 集成 | 当前歌词、音频分析 |
| tunnel | Three.js 网格隧道 | 宿主叠加 | 音频分析、播放状态 |
| earth | Three.js 矩阵地球 | 集成 | 歌词数组、当前行、播放状态、音频分析 |
| rain | 静音循环视频 | 集成 | 当前歌词、播放状态、可见状态 |

原组件的歌词推进、暂停动画、音频平滑、像素比与视频策略不在本轮重写。八种主题的顺序、名称翻译键和预录预览保持不变；宿主歌词动画原样移入 `VisualThemeHost`。

需要特别保留的原有行为：

- 非 Mac 的用户减少动态效果选项使用 wave；Mac 的有效减少动态效果使用静态歌词回退。
- 已选外部资源时，非 Mac 减少动态效果虽然改为 wave，仍不额外叠加宿主歌词。本轮记录并保留这一条件，后续产品调整需另定预期。
- 内置主题按既有 viewport version 重建；外部资源不因 viewport 或兼容视频缓存路径更新而整体重建。
- 播放真正的视频歌曲时，不创建音乐视觉宿主；主题不替换歌曲视频。
- Mac 的隐藏、最小化、低电量和暂停策略继续来自现有 `macVisualPolicy`。新的调度入口是转发层，没有为 Windows 增加限帧或暂停策略。

## 外部资源基线与兼容边界

| 类型 | 本轮覆盖 | 保留策略 |
| --- | --- | --- |
| video | 自有视频作为适配输入；检查画面、静音、音量和循环属性 | 原目录与 ID、Mac 兼容准备与视频流入口不变 |
| web | 自有离线 HTML；检查 iframe 沙箱、桥接调度与歌词覆盖 | 继续 `allow-scripts` 兼容容器，不新增原生命令访问 |
| scene | 受控 preview-only 准备结果，以及当前本地 Scene 单元测试集 | 继续使用现有解析、缓存、VM、Graph 和诊断入口 |
| Scene 异步准备 | A 先开始、B 后开始，B 先完成、A 最后完成 | 迟到 A 不得替换当前 B 的资源或预览 |

旧资源仍以 `external:<id>` 识别与保存，运行目录将其映射为 `org.nanomusic.external` 下的贡献引用，不移动来源、不重算路径哈希。目录筛选、免责声明、缓存和权限配置不变。

视觉夹具中的 Tauri 调用为受控模拟，只覆盖宿主到现有适配器的连接与迟到结果处理。它不证明真实 Scene 完整还原，也不替代 Mac 视频编码、Windows WebView2、自定义协议或真实第三方网页兼容验收。真实 Scene 继续遵守 [渲染 ADR](WallpaperEngine_Scene_Rendering_ADR.md)。

## 偏好与选择基线

[旧偏好 fixture](../tests/extensions/fixtures/legacy-preferences.json) 覆盖首次启动、仅有 theme、固定主题、两个旧键不一致、自动模式、外部资源、缺失外部资源和损坏类型。

本轮仍读写 `theme` 与 `visualMode`，不创建或迁移到 `themeSelection.v1`。设置页和 Mac 设置窗口仍使用旧值；选择器内部使用规范贡献引用，再通过别名解析回旧值。自动切换保持原候选顺序，排除当前主题，并包含允许显示的外部资源。

旧键不一致时，保留“theme 决定内置画面，visualMode 保留模式”的原行为，不在拆分时修正历史状态。外部目录尚未就绪时保留旧引用，原 App 的资源就绪逻辑继续负责确认失效后回退；暂时缺失资源的长期期望选择保存安排在 P3。

损坏的 theme 或非字符串 mode 现在安全回到 spatial，不再让无效值落入 rain 分支或中断其他偏好的恢复。这是本轮唯一主动调整的异常偏好行为，合法旧偏好的语义不变。

## P1 模块与运行方式

| 模块 | 已落地职责 |
| --- | --- |
| `src/extensions/registry/builtInThemes.ts` | 唯一内置清单、翻译键、歌词归属和现有输入描述；ThemeId 从该清单派生 |
| `src/extensions/registry/visualRegistry.ts` | 规范贡献引用、旧 ID 别名、内置与外部目录、预览和选择器描述 |
| `src/extensions/registry/visualSelection.ts` | 减少动态效果、核心回退、歌词归属、自动候选和旧偏好解析 |
| `src/extensions/adapters/` | 受信任内置映射，以及现有外部资源组件的私有包装 |
| `src/extensions/host/VisualThemeHost.tsx` | 唯一视觉层和宿主歌词入口；保持原 DOM 类名和歌词动画 |
| `src/extensions/host/visualScheduling.ts` | 转发已有平台调度；可见性订阅通过宿主入口访问 |
| `src/EffectPicker.tsx` | 只读取贡献 ID 与预览元数据，不再导入具体主题预览映射 |

接口文件目前是 P1 私有 TypeScript 契约，包含原组件需要的 ref 与 props；它不是可供第三方调用的序列化 API。`inputs` 描述适配器现有数据依赖，不表示已实现权限授予。

外部实例以贡献 ID、类型、入口和来源目录作为身份键。身份变化触发 React 清理并创建新实例，从而隔离旧组件状态与回调；兼容视频缓存更新不改变身份。现有组件的异步取消标记继续丢弃迟到结果。Rust 已开始的 Scene 准备任务仍可能运行结束，本轮没有增加可强制终止的后台转换协议。

## 原生能力审查

| 现有入口 | 审查结论与阶段安排 |
| --- | --- |
| Tauri `invoke_handler` 与 `build.rs` | 应用有音乐库、下载、视觉和 Mac 系统命令；当前构建没有逐项使用 `AppManifest::commands` 纳入新的插件权限设计。P1 不将其公开，P2 落实命令范围与真实容器验证 |
| `capabilities/default.json` 与 `macos.json` | 主窗口和设置窗口有各自能力，重叠能力会合并；新插件容器不得继承这些范围。P1 未增加容器或授权 |
| `nanovisual` 资源服务 | 保留相对路径、canonicalize 和来源目录检查；这些不等于同 origin 下的逐包身份授权。跨包资源授权属于 P2 |
| 网页桥接 | 仍是现有兼容数据流；P2 才升级握手、消息校验与独立资源句柄，不能据 P1 宣称具备完整不受信任脚本隔离 |
| Mac 设置快照 | 包含播放器私有设置和服务密钥；仅宿主窗口使用，不进入视觉 frame 或主题目录 |

本轮没有改变 Tauri 权限、CSP、Rust 命令表、数据库或资源路径范围，也没有引入安装、动态模块加载或执行包内代码的入口。

## 验证与证据

可复现入口：

```bash
npm run build
npm run test:extensions
node --experimental-strip-types --test tests/extensions/*.test.ts tests/effectPreviewPolicy.test.ts tests/mac*.test.ts tests/scene*.test.ts
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run build:mac
```

浏览器比较工具需要开发环境提供 Playwright Chromium 和 sharp，未将它们加入产品依赖。可通过 `--playwright` 和 `--sharp` 指定本地模块入口；未指定时从工具环境的标准模块解析加载。输出目录须使用绝对路径。

```bash
node scripts/visual-host-regression.mjs --output /absolute/path/visual-results
node scripts/visual-host-playback-regression.mjs --before http://127.0.0.1:1432 --after http://127.0.0.1:1434 --output /absolute/path/playback-results.json
```

播放比较前分别将 P0 与 P1 构建作为静态站点提供，端口可以替换。工具不访问用户曲库，也不将测试 API 编入产品入口。Windows 原生回归脚本的缩略图定位已改为规范贡献 ID，断言仍比较原内置 ID。

固定循环数和动态预览数量是本轮性能回归门槛；像素比较采用上述冻结阈值。原生 CPU、GPU、内存及能耗需在固定设备、曲目、窗口和质量档位下分别采样，P4 候选验收前冻结允许偏差。浏览器手动时钟不作为原生性能测量。

| 检查 | 本轮结果 |
| --- | --- |
| 拆分前前端基线 | 620 项相关测试通过，production 构建通过 |
| 拆分后前端 | 637 项通过，其中新增扩展用例 16 项、通用预览 ID 用例 1 项 |
| Rust | 75 项通过，5 项沿用原测试忽略策略；不记为真实素材验收通过 |
| 视觉等价 | 19 个场景全部通过，RGB 像素差异均为 0；包括八种主题、歌词替换、减少动态效果、resize 与三类外部入口 |
| 实例清理 | 旧路径与新路径均完成 100 次 Canvas 主题切换，无重复帧循环；逐场景卸载后无剩余 rAF；Scene 迟到结果未覆盖当前资源 |
| 产品播放 | P0 与 P1 构建均通过本地上传、播放中四次切换、seek、暂停切换、队列及旧键存储比较；音频源、load 次数、音量和暂停状态符合相同断言 |
| macOS | 产品 `.app` 构建通过；独立标识验证包完成 WAV 与四行 LRC 导入、播放中切换、八主题暂停切换、原生全屏与继续播放 |
| Windows | 已更新回归工具定位方式并通过脚本语法检查；WebView2 实机运行待验证 |

Mac 验证包标识为 `com.nanomusic.p01validation`，使用独立应用数据目录；暂停切换八个主题时保持 `55.34949` 秒，全屏退出后通过原生播放快捷键继续到 `55.50265` 秒。该验证不是八主题全量前后像素对照，也未覆盖原生外部视频的全部编码、完整 Scene corpus 或系统能耗。

证据：

- [视觉比较明细](plugin-p01-evidence/visual-comparison.json) 与 [八主题画面总览](plugin-p01-evidence/builtins-contact-sheet.png)。
- [真实产品播放比较](plugin-p01-evidence/playback-comparison.json)。
- [Mac 原生状态记录](plugin-p01-evidence/native-states.json)、[地球主题](plugin-p01-evidence/native-earth.png)、[雨窗主题](plugin-p01-evidence/native-rain.png) 与 [原生全屏](plugin-p01-evidence/native-fullscreen.png)。
- [拆分前源码摘要](plugin-p01-evidence/before-source-hashes.json) 与 [本轮验证摘要](plugin-p01-evidence/validation-summary.json)。

待补齐：Windows WebView2 实机、旧版 macOS／Intel Mac、原生隐藏恢复和最小窗口的全主题组合、真实第三方资源端到端矩阵，以及固定设备的 CPU／GPU／能耗采样。单元测试和 Chromium 对照不能替代这些项目；它们不阻止本轮内部拆分，但继续阻止把首版主题包体系标为发布就绪。

## 回退与后续工作

冻结旧渲染夹具只存在于测试和开发页，可复现拆分前路径；未将双渲染器或切换开关放入产品。若需回退产品，恢复拆分前的 App、选择器和类型实现即可继续读取同一批旧偏好与资源索引，不需要反向数据库迁移。回退时保留工作区原有的外部视频修复。

下一步按 P2 实现 Schema、声明式节点与能力代理，仍需独立验收后才能进入 P3 安装流程。本轮不以注册表存在为由开放第三方执行或安装。
