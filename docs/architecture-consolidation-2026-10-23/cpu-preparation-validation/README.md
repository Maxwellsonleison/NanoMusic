# CPU 准备层与本机验收续轮（2026-10-24）

本轮产品变更到 `68349d0`。完整 Frame Evaluator、P4 正式验收和 Wallpaper Engine Native 忠实度**均未关闭**。用户确认暂无 Windows/Wallpaper Engine 环境；GitHub/Windows CI 继续按用户要求暂缓。

## 产品改动

- 新增 `sceneCpuPreparation.ts`，运行时实际调用纯 CPU 函数准备组/图层/粒子根变换、灯光、颜色/亮度/透明度、音频条矩阵、效果标量补丁、动态文字与精灵/Puppet 纹理窗口。输入显式携带帧状态、策略和既有文字刷新期限；输出使用独立数值数组，不写入 Three 对象、画布或源 IR，也不读取实时钟或随机数。
- 每帧只捕获一次民用时钟，VM 和动态文字共用。文字仍采用宿主的时区/字体格式策略；这不是跨平台文字像素等价保证。动画/Puppet atlas 的既有模拟样本仍是显式输入。
- 资源表保留交错实例属性的实例分组参数；同一几何内同源属性的不同名称共用一次上传和更新。旧帧保留 CPU 副本，拓扑更换或场景释放仍由 Graph 处置上传资源。
- 进度条支持 Tab、方向键、Home/End、PageUp/PageDown，并提供名称、时间文本和禁用状态。End 到达末尾后沿用播放器原有的曲目结束/下一首行为。

这不是单纯移动整个 `applyFrame`：计算与 Three/Canvas 写入已有实际边界。不过 VM 应用、Puppet 姿态/附件、粒子积分及部分材质准备仍由原运行时编排，发布阶段也还从兼容对象提取绘制状态。因此**完整纯 CPU 准备层尚未完成，Legacy 仍不能删除**。

## 已验证的范围

详细机器记录见 [validation.json](validation.json)，逐景哈希见 [corpus-partial.json](corpus-partial.json)。

- Node：837 项，820 通过、17 跳过、0 失败；类型检查、构建与发布边界检查通过。最终产品的 Chromium GPU 检查 36 项通过。
- 较早冻结产品 `130529b` 的 macOS WebView GPU 36 项、哨兵 6 项通过；浏览器完整 App/真实 Rust 仓库共存检查 138 项通过。Web/Scene 桥在该浏览器测试里仍为模拟，不能作为原生桥通过。
- 原生键盘使用独立打包 QA 应用、真实主 App 和本机输入。可访问性树报告 `Playback progress` slider 及时间值；实际 Tab 聚焦和可见焦点已检查。视频暂停后 Home→Right→PageUp→PageDown→Left 的真实位置为 0→5→17→5→0 秒，同一媒体对象/来源和加载次数保持不变。没有执行 VoiceOver。
- 普通 arm64 macOS `.app` 已构建并通过严格 ad hoc 签名校验，产物清单记录入口、模块和二进制哈希。普通包不包含 QA 入口；未测量该包的性能，也不代表公证、Universal 或 Windows 构建通过。

## 中断与环境条件

`130529b` 捕获完成 51 个场景、204 张固定时间点 Graph PNG，与此前产品 `9389710` 的相同图片逐字节一致；兼容状态及原因保持一致。它是部分本机回归，**不是最终产品 69/69 或 Wallpaper Engine Native 证据**。

随后捕获停滞，单景候选和旧 `b1094a6` 对照也未完成。后来独立读取系统状态确认 Mac 已锁屏；锁屏期间的超时不可归因于场景、CPU 重构或内存泄漏。同期一个尚未完成严格进程归属的 WebContent 样本包含 JSC GC 等待，仅作线索；没有产品持有链或因果结论。失败、超时、绑定和环境记录均保留；未将它们改写成场景通过。

捕获器现有启动前/运行中锁屏检查、独立窗口显示权限、加载阶段日志及仅随本次进程存在的防休眠声明。手动锁屏会中止捕获并留下环境中断记录，不修改系统锁屏设置。已验证锁屏前检会拒绝启动测试应用；解锁后的新捕获尚待执行。

正式原生计时与 10 分钟边界负载加 3 分钟恢复均被锁屏前检阻止，没有启动测试进程。不能将旧候选的 264 组结果复用为本轮正式通过。

## P4 后续入口

验收脚本修正了同一显示帧多个 RAF 回调重复计帧的问题。版本 2 记录显示时间戳，并按不同时间戳检查最低帧数；冻结 policy 的 P95、帧数和资源阈值均未变。新增的 production timing 入口仅比较冻结旧视觉组件与当前 VisualThemeHost，**不替代普通完整产品/插件共存的 OS/GPU 性能比较**。

边界 QA 增加真实 2048 次粒子绘制、画布尺寸和逐帧资源回执，并支持自然窗口结束后退出。离线审查器要求实际回执和释放结果，缺失时失败；名义 RGBA 大小和弱 DOM 引用都不能证明解码缓存驻留或淘汰。

可独立运行的 Rust 资源句柄与 Node URL 缓存检查见 [boundary-contract.json](boundary-contract.json)。它覆盖编码字节完整性、复用和显式释放，**不含 WebView 图像解码或浏览器缓存淘汰验收**。调试过程中的计数、请求速率和清理协议失败保留在原始记录中；没有放宽产品限制。

已验证三份包的 64 项贡献（包含 preset）、32 层/2048 粒子声明，以及独立检查包的 32 个设置项。资源读取完成四轮：每轮 128 个唯一资源的哈希全符、32 次缓存命中不增加原生读取、释放后重开一个资源；共 516 个原生句柄全部释放，每轮结束 URL/编码字节/待处理读取及原生实例均为零。读取按既有原生速率限制作固定间隔，不是性能样本。

解锁后可分别运行（使用新的绝对输出目录，测试窗口保持可见）：

```text
node scripts/extensions/theme-native-acceptance.mjs --production-timing --output <新的绝对目录>
node scripts/extensions/theme-native-coexistence.mjs --boundary --natural-only --fixtures /private/tmp/nanomusic-cpu-preparation-boundary-fixtures --output <新的绝对目录>
node --experimental-strip-types scripts/extensions/theme-boundary-contract.mjs --fixtures /private/tmp/nanomusic-cpu-preparation-boundary-fixtures --output <新的绝对目录>
```

仍需：最终版本完整场景回归、剩余 CPU 模拟迁移、正式完整产品性能/精确显存、实际缓存淘汰、VoiceOver、完整原生素材/平台矩阵及 Windows。Wallpaper Engine 真值保持 **0/69**。P5、发布、商店和自动更新未启动。

小型原始证据及压缩日志见 `raw/`，哈希见 [inventory.json](inventory.json)。图片、大型场景报告、生成的自有素材和隔离仓库留在各 `/private/tmp/nanomusic-cpu-preparation-*` 目录，未提交原始壁纸资源；临时目录不构成异机备份。
