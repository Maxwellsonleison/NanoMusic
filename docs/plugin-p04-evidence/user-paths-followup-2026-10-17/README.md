# 真实用户路径、迁移恢复及循环边界

2026-10-17。完整 macOS 发布 QA 应用，独立 identifier／原生 SQLite／IndexedDB，自有媒体与种子，不触碰日常仓库。`attempt2/runtime-manifest.json` 记录二进制、配置及 policy；源码绑定见 `candidate-run-binding.json`，实际产物哈希及可解压代码见 `emitted-module-inventory.json`／`emitted-source/`；真实 UI 由 CUA 操作，没有用自动调用管理 API 代替按钮验收。功能观察与 Inspector 视频诊断均不作为自然内存或正式性能样本。

首次 pilot 的冒泡监听漏掉模态层 stopPropagation 内的操作，仅留下四个外部动作和部分截图／最终状态，`attempt1/` 按**部分覆盖**保留。只将 QA 的两个监听改为捕获阶段后，启动全新隔离种子：`attempt2/` 记录 103 个动作、无捕获到的 JS 异常。原生 SELECT 选项不保证产生 click，独立槽位选择由后续实际状态和 AX 共同证实，不能宣称每次下拉都在动作日志中。

## 实际完成的路径

| 范围 | 观察结果及边界 |
| --- | --- |
| 旧格式／中断恢复 | 首次打开进入安全模式；旧 schema1 visual 选择保存在恢复副本；格式1安装、授权及 text-size=40 保留，不能直接试运行旧包 |
| 显式迁移 | 同 ID 格式2、settingsVersion2 缺迁移规则时不能保存／试运行；明确接受新默认值后保存授权再试运行，旧格式1快照及40仍可恢复，不恢复背景接替 |
| 升级／回退 | minimal 2.1 候选初始无授权；显式授权、保存、试运行后成为当前；真实回退按钮恢复2.0，2.1保留为 previous |
| 独立三槽及撤权 | 分别选择皮肤／附加层／歌词；撤销歌词权限后保留选择为不可用，重新授权恢复；附加层启停、包启停、安全模式均保持背景节点及播放 |
| 卸载与重新安装 | 主网页仍在，勾选保留配置、卸载，三引用保留不可用；原生文件夹导入原包后 grants=[]，显式重新授权／保存／试运行才恢复选择，不能继承卸载前权限 |
| 键盘 | Tab→播放按钮后 Space 暂停／恢复；音量弹层 Tab 到 range，Right .08→.09、Left 回 .08、Escape 关闭；进度条被 Tab 跳过，VoiceOver 未测 |

初始实际画面是 **earth**：种子保留 theme=earth、visualMode=wave 两个旧键，既有解析使用主题偏好；不能只看 raw visualMode 写成 wave。earth 有集成歌词时插件歌词暂停；显式使用原效果选择器切到 wave 后插件歌词出现。插件操作没有隐式替换主背景。

`review.json` 用归档 `review-source.py.txt` 从不可变动作重算七段插件操作。每段内部背景数字身份／偏好、主媒体身份／源、音量 .08、播放状态、事件计数及时间递增均匹配；原背景切换、歌曲切换、单曲循环、鼠标 seek、键盘暂停／音量操作、窗口隐藏均排除在插件操作比较外。它不取代之前完整 22 操作／每背景的矩阵。

## 外部素材及权限

实际选中并目视检查 `3014351069` Stellar Blade 和 `3403771915` 绝区零艾莲；project／scene.pkg 尺寸及 SHA-256 见 `external-scene-provenance.json`，不提交第三方素材原文件。Stellar 覆盖附加层启停和安全模式，艾莲覆盖安全模式，主音频持续、各自背景画布身份稳定。仅为代表性共存冒烟，不能视为全部素材保真或每 Scene 全部事务通过。

初始 QA 直接扫描并未取得原生目录权限，效果选择器八次 preview asset 请求返回403，实际 pkg Scene 绘制正常。之后在**设置→添加资源文件夹→真实系统对话框**分别导入两个目录，两份缩略图均显示（`ui/08-after-dialog-resource-picker.ax.txt/png`）。保留先前403记录，未放宽产品权限。两 Scene 退出并回到原网页后，原生 WebGL2 context 严格扫描完整为零（`native-after-scenes/context-analysis.json`）；未取得这两个实际 Scene 的 JS 快照，不将原生0写成所有 JS runtime0。更多外部网页语料仍待测，目前网页为自有桥接夹具。

## 视频循环的正反证据

`video-loop-console-source.js.txt` 仅用于本 QA identifier；WeakMap 数字身份、标量查询、500 ms 采样及媒体事件，定时移除监听／全局引用，不改媒体状态。Inspector 已先关闭后等待真实循环；每份数据独立分析，不混入自然 RSS／性能。

外部 120 秒视频：同 id=2／source=1，119.888→0.354 秒，loop=true，无媒体错误。启动诊断后曾误用 Cmd+W 关闭**停靠 Inspector 所在主窗口**，导致56秒处暂停；同进程重新显示后恢复。该次明确的窗口动作与之后真实循环分开解释，不能称整段180秒从未暂停，也不能归因为插件启停。停靠 Inspector 后续使用其 Close 按钮关闭。

歌曲视频：真实队列选中 Coex Movie、原循环按钮切单曲，通过原进度条鼠标 seek 到116.1秒后等待。119.830→0.257秒，同一媒体数字身份／源；host 的原单曲循环产生 pause/ended/emptied/play/loadstart/loadedmetadata，这是既有宿主重播行为，**不能称歌曲循环无重载**。随后插件安全模式往返没有新增这些事件。退出该检查后通过队列回音频，原按钮恢复 Loop all。两个循环的原始行、事件及转换都在 `attempt2/native-userpaths/`，脚本变体存于 `ui/video-loop-song-script.js.txt`。

进度条键盘缺口在插件前 `998d5c6` 的 App.tsx:1949 已存在（当前1958）。本轮不为通过测试修改控件行为，但这仍是实际验收缺口，不能因基线也缺失而标为无障碍通过。未执行 VoiceOver／Windows。

P4 发布验收仍待完成，阈值、视觉、播放代码未改；无 P5、商店、自动更新。重算：`python3 scripts/extensions/analyze-native-user-paths.py docs/plugin-p04-evidence/user-paths-followup-2026-10-17/attempt2`。
