# 当前集成与验收索引

本页记录可定位的源码和证据范围；历史实验保留原结论。更新验收状态时必须同时记录产品提交、平台和证据，不能用工具通过替代产品通过。

## 分支基线（2026-10-23）

| 分支 | 基线 | 范围 |
| --- | --- | --- |
| `main` | `998d5c6` | 已有播放器与 Scene；不含新插件系统 |
| `codex/p4-candidate-20261017` | `8624311` | main 之后 51 个提交，插件实现及冻结验收快照；仅本地分支 |
| `codex/scene-regressions-20261023` | `92db5e9` | 上述候选之后 8 个提交，场景、设置、预览和 Windows CI 修复 |
| `codex/architecture-consolidation-20261023` | 基于 `92db5e9` | 架构收敛；独立工作区，已同步完成的 Saber / Make It Rain / 预览入口修复 |

`codex/macos-scene-regression`、`codex/cevil`、`feat/fetch-bilibili-progress` 的已检查分支头均为 main 的祖先。此记录不授权删除分支，也不将候选视为已合入 main。

## 已有证据的边界

| 项目 | 可确认范围 | 独立保留项 |
| --- | --- | --- |
| Windows 构建与事务 | [构建运行 39911509201](https://github.com/Maxwellsonleison/NanoMusic/actions/runs/39911509201)，产品 `a99755e` | 该次原生 UI 步骤失败，不能把整个运行记为通过 |
| Windows 原生 UI | [运行 39916439663](https://github.com/Maxwellsonleison/NanoMusic/actions/runs/39916439663)，`7f4c520`，复用源码一致的 `a99755e` 构建 | 25 项冒烟不替代全量 Scene 忠实度、长期内存及 P4 共存矩阵 |
| 插件 P4 | [冻结候选结论](Plugin_P4_Candidate_Validation_2026-10-17.md)、[后续诊断](Plugin_Implementation_Plan.md) | P4 未关闭；正式性能、缓存上界、部分原生交互及平台矩阵继续独立验收 |
| Scene | [架构契约](../architecture/ADR-0001-scene-rendering-native-truth-and-resource-graph.md)、[Mac 兼容记录](WallpaperEngine_Scene_Mac_Compatibility_2026-10-11.md) | NanoMusic 捕获是回归诊断，不能充当 Wallpaper Engine 原生真值 |

## 架构收敛候选的 CI 范围

- `cb028d8`：[macOS 全部通过](https://github.com/Maxwellsonleison/NanoMusic/actions/runs/39927714884)、[Windows 全部通过](https://github.com/Maxwellsonleison/NanoMusic/actions/runs/39927715097)。Windows 包含原生 UI，macOS 为原生测试、事务、构建和签名检查。
- `a3ebf48`：新增卡片点击命中修复及交互回归；本地 137 项浏览器/真实 Rust 仓库检查和 macOS 签名构建通过。[macOS 运行](https://github.com/Maxwellsonleison/NanoMusic/actions/runs/39930700331)与[Windows 运行](https://github.com/Maxwellsonleison/NanoMusic/actions/runs/39930700243)均因 GitHub 账户付款/支出限制未启动。不得把上一提交的 CI 通过扩展到此提交。
- 首轮文档归档提交 `d1f21f2` 不含产品修改，跳过重复 CI。解除 GitHub 账户运行限制后，应对最终产品源码重新运行两端检查。
- 后续产品候选 `806336e`：Graph 节点快照/材质所有权、播放统计生命周期和原生在线信息模块继续收敛。依用户要求暂缓 GitHub CI；后续事项完成后统一验证 Windows，不能沿用 `cb028d8` 的平台结论。提交包含跳过 CI 标记。
- 此前产品候选 `b1094a6`：补帧提交标识、重复绘制/缩放/失败时的历史资源隔离、渲染状态与 GPU 查询清理；Graph 改为接收独立材质描述，世界矩阵更新移回求值阶段。本地与原生证据单独记录，GitHub CI 继续暂缓。

- 产品 `9389710`：提交帧内发布节点/常量/可见性/灯光及几何/粒子资源描述，Graph 自有上传缓冲；完整纯 CPU 准备层仍未完成。QA `e2a634b` 下 69 场景/276 张 WKWebView 图与前版完全一致，兼容门槛仍为 4 通过/64 降级/1 空黑。完整 macOS 功能矩阵 264 组通过，等字节无插件对照完成但未取得产品持有链。Native 真值 0/69，P4 正式门槛继续未关闭，详见[本轮验收](architecture-consolidation-2026-10-23/evaluator-validation/README.md)。
- 2026-10-24 产品 `68349d0`：增加实际调用的纯 CPU 图层准备函数、统一帧民用时钟，修复属性别名重复上传和交错实例分组信息丢失，补齐进度条键盘/可访问状态。Node 837 项（820 通过/17 跳过）、最终 Chromium GPU 36 项和普通 macOS 签名构建通过。原生键盘检查及四轮真实 Rust 句柄/Node URL 缓存检查完成；较早冻结候选完成 51 景/204 图零差异，其余原生捕获和正式 P4 被 Mac 锁屏阻止，不能沿用旧候选全部通过。Puppet/粒子完整 CPU 迁移、浏览器解码缓存淘汰、正式性能/显存、VoiceOver 和最终全量回归仍待验证。用户暂无 Wallpaper Engine 环境，Native 仍为 0/69，GitHub/Windows CI 暂缓。详见[本轮续验记录](architecture-consolidation-2026-10-23/cpu-preparation-validation/README.md)。

- 2026-10-24 解锁后，产品仍为 `68349d0`：完成完整 macOS App 的 264 组/12 故障/四轮资源门槛，以及 10 分钟最大层数/粒子/唯一资源自然窗口和 3 分钟恢复；仅带探针的受管资源范围通过。wave/spatial/earth 组件共 18 个计时臂按原阈值通过，不替代普通完整产品性能。修正旧格式包测试入口和捕获初始化时钟（QA `2815d91` / `971f97d`），新旧产品各 69 景、276/276 图完全一致，保留 4 通过/64 降级/1 空黑。最终 WKWebView GPU 36 项/6 哨兵和 Node 839 项（822 通过/17 跳过）通过。WebContent 恢复后 RSS 未回到自然起点，尚无产品持有链，不能宣告缓存淘汰或内存稳态。P4、完整 CPU 迁移、正式完整产品性能/精确显存、VoiceOver、Windows 和 Wallpaper Engine 真值 0/69 继续保留，GitHub CI 暂缓。详见[解锁后原生续验](architecture-consolidation-2026-10-23/native-unlocked-validation/README.md)。

- 2026-10-24 产品 `a4eb640`：Puppet/粒子改为独立 CPU 数值 owner 与复制上传，Frame Evaluator 发布器不再接收 Mesh。最终 Node 843 项（826 通过/17 跳过）、WKWebView GPU 36 项/6 哨兵、普通签名发布包构建通过。69 景 Graph 272/276 张、全部输出 751/760 张一致；67 景全部 PNG 一致，两个嵌入视频景仍有 9 张差异。迁移前独立源码也出现视频采样不确定性，但尚未逐张排除回归；呈现等待实验因暂停回调超时撤回。普通包进度条 Tab/左右键实测通过；VoiceOver 实际播报未验证，临时控制授权待用户决定，旁白已确认关闭、字幕恢复为首次直接读值（最初快捷键前未留证）。Game Memory 能力采集超时，无精确显存。完整 CPU、P4 六项、Windows 及 Native 真值 0/69 继续未关闭，不沿用旧完整产品验收结果。详见[本轮 CPU 模拟与 P4 续验](architecture-consolidation-2026-10-23/cpu-simulation-validation/README.md)。

- 2026-10-25 产品仍为 `a4eb640`：获用户临时授权后继续普通包 VoiceOver 验收；进度条 Tab/左右键及 AX 时间值复核通过，但最后一句与旁白光标读取在授权、正常重启后仍超时，实际播报和 VO 调整未验证。用户确认系统授权后，两处临时控制权限及旁白均已通过 UI 确认关闭，字幕偏好保持 1，测试进程已退出。本轮仅归档证据，没有产品修改，不关闭 P4，Windows/CI 继续暂缓。详见[授权后续验记录](architecture-consolidation-2026-10-23/voiceover-validation/README.md)。

完整范围见[本轮记录](architecture-consolidation-2026-10-23/README.md)。

## 发布与开发职责

- 原背景、播放会话和插件槽位分别拥有生命周期。插件变更不得重建背景或改变媒体源、队列、音量与进度。
- 普通发布包不安装 Scene 验收全局入口；开发或显式诊断构建才安装。
- 跨平台纯逻辑、原生事务、真实 WebView 行为和视觉忠实度分别报告，未执行项保留为待验证。
- 历史原始文件不原地编辑、不删除。新增大型证据优先归档于 CI artifacts 或独立存储，仓库记录来源、哈希、源码与复算方法；唯一原件迁移须另行处理。

## 架构推进顺序

1. 维护本索引，先确认集成候选和本轮证据范围。
2. 统一 Scene 启动/失败决策与资源契约；逐步用帧状态替换 Graph 对运行时对象的读取。
3. 将播放决策从 App 提取为可测业务逻辑；插件按各自选择和包版本重建。
4. 诊断入口退出普通发布路径，固定依赖版本，补 macOS 原生构建检查。
5. 在上述边界稳定后扩展插件表达能力。P5、在线商店和自动更新尚未开放。

后续轮次已完成节点位置/可见性快照、独立材质描述、几何/粒子资源表与 Graph 上传/材质所有权，建立历史帧提交边界，并开始迁移纯 CPU 图层准备。App 只编排播放统计的建立/销毁，在线歌词/封面/艺术家信息拥有独立原生模块。完整 Frame Evaluator 与 P4 正式验收仍保留原门槛；不以拆分文件、资源表实现或局部回归通过作为关闭条件。
