# 主题包开发规范：格式 2 共存模型

> 历史记录。格式 1/2 工具和管理矩阵已于[退出方案第十八步](Plugin_Playback_Adapter_Exit.md#第十八步实施记录)移除。当前插件开发参见 [API 2 契约](Plugin_API2_Development_Contract.md)。

2026-12-18 更新。格式 1 仅可离线检查，格式 2 仅在[显式开发验收](Plugin_Playback_Adapter_Exit.md#第九步实施记录)中可预览和运行。正式端已将存量播放包转为只读归档，参见[退出方案](Plugin_Playback_Adapter_Exit.md#第八步实施记录)。正式版新导入只接受 Schema 3 的 `.nmplugin`。新插件请使用[作者上手指南](Plugin_SDK_Quickstart.md)。

2026-11-06 设计修订 1.1：API 2.0 首发仅开放整体主题、歌词来源和音频下载来源；通用页面、侧栏及其他新贡献后置。新执行、存储与顺序升级契约见 [ADR-0002](../architecture/ADR-0002-bounded-plugin-platform.md) 与 [API 2.0 开发契约](Plugin_API2_Development_Contract.md)。本文后续正文为格式 2 原协议/历史记录，不是 API 2.0 新要求，原有功能与未完成验收保留。

2026-10-15。当前方向为控件皮肤、附加效果、宿主歌词；不是主背景替换。格式 2 已接入，2026-10-16 的分层验收和待验证范围见[共存验证](Plugin_P4_Coexistence_Validation.md)。格式 1 原文保留在 [历史快照](plugin-p04-evidence/pre-coexistence-2026-10-15/README.md)，旧测试不能证明新规范已验收。

## 包结构和版本

沿用 `.nmtheme` ZIP 或本地目录导入、相对便携路径、不可变仓库内容和逐文件校验。拒绝链接、路径穿越、重复／大小写冲突、脚本、HTML、可执行文件、任意 URL 和未知属性。通用文件和解码限制见 `src/extensions/contracts/limits.json`。历史播放包校验限制见 `scripts/extensions/playback-limits.json`。

Manifest 使用 `schemaVersion:2`、`themeFormatVersion:2`、`hostApi:{major:1,minMinor:0}`。包版本和参数版本独立；媒体／歌词／频谱 DTO 沿用 API 1.0。新字段由版本化 Schema 封闭列举，不能透传到 DOM/CSS。

2026-10-17 资源生命周期修正：宿主读取自有媒体后，通过仅主窗口可调用的仓库内部 `releaseAsset(instance, handle)` 立即释放原生句柄，成功、失败及取消均清理。释放仍校验实例、调用者、有效期、assets.read-own 与句柄归属；不能读取数据或操作其他实例，已撤销句柄不能重用。清理不消耗数据读取频率额度，原 64 个同时句柄、256 次/秒读取相关请求、分块上限和 5 秒准备期限不变。包不接触该 IPC，不新增包权限、格式字段或主背景入口。运行上界失败及修复证据见 `plugin-p04-evidence/legal-boundary-2026-10-17/`；旧候选三十分钟结果不自动升级为修复后结果。

```json
{
  "schemaVersion": 2,
  "themeFormatVersion": 2,
  "id": "dev.example.soft-controls",
  "version": "2.0.0",
  "name": {"zh-CN":"柔光控件"},
  "description": {"zh-CN":"控件皮肤与附加光效"},
  "author": {"name":"Example"},
  "license":"CC0-1.0",
  "licenseFile":"LICENSE.txt",
  "platforms":["macos","windows"],
  "hostApi":{"major":1,"minMinor":0},
  "capabilities":{"required":[],"optional":["lyrics.current","media.current"]},
  "settings":{"version":1,"fields":[]},
  "contributions":{
    "skins":[{"id":"soft","name":{"zh-CN":"柔光"},"file":"skin.json"}],
    "effects":[{"id":"glow","name":{"zh-CN":"附加柔光"},"file":"effect.json"}],
    "lyrics":[{"id":"fade","name":{"zh-CN":"歌词淡入"},"file":"lyrics.json"}],
    "presets":[{"id":"all","name":{"zh-CN":"组合"},"skin":"soft","effect":"glow","lyrics":"fade","settings":{}}]
  }
}
```

`visuals`、`visual`、`lyricMode`、海报背景回退以及主背景字段在格式 2 中不合法。没有 background、automatic、队列或播放写入字段。预设只引用同包贡献项。

## 控件皮肤

```json
{
  "formatVersion":2,
  "controls":{
    "play":{"foreground":"#FFFFFF","background":"#5B36A8","border":"#C5B0FF","focus":"#FFFFFF","motion":"glow"},
    "pause":{"foreground":"#FFFFFF","background":"#5B36A8","motion":"fade"},
    "progress":{"accent":"#C5B0FF","track":"#544966"},
    "volume":{"accent":"#C5B0FF","foreground":"#FFFFFF"}
  }
}
```

槽位只有 play／pause／previous／next／progress／volume；首版字段仅颜色和 `none/fade/glow` 动效。控件颜色仅为不透明 `#RRGGBB`，对前景、焦点和禁用态保留宿主可见性约束；不可用值拒绝或保持宿主默认，不能透明隐藏控件。控件与附加效果的首版字段为字面量，不接受参数引用或表达式；歌词沿用有界参数绑定，字段类型及全部允许值必须通过校验。

行为、位置、大小、拖动命中、禁用条件、快捷键、aria、焦点与窗口管理不由包配置。按钮状态由宿主驱动，动效只作用于绘制外观；减少动态效果时停动画。没有 CSS 选择器、DOM 属性、事件代码、任意 keyframes 和网络字体。

## 附加效果

```json
{
  "formatVersion":2,
  "layers":[
    {"id":"halo","type":"glow","color":"#A78BFA","rect":[0.2,0.1,0.5,0.5],"opacity":0.6},
    {"id":"dust","type":"particles","color":"#FFFFFF","count":24,"speed":0.4,"opacity":0.5}
  ]
}
```

首批支持宿主实现的 glow／particles；每组不超过既有 layers 限额，粒子节点 count 1–64、speed 0–2，单层 opacity 0–1。rect 在 `[0,1]` 内且不越界。没有 solid／image／video／歌词节点、外部路径、shader、混合模式、过滤器和全局样式入口。以后增加节点需要单独规范和验收。

宿主将整个效果合成组限制为不超过 0.18 的透明度；多层叠加也受此上限约束。容器裁剪在播放区内、输入穿透、位于控件和歌词下方，不允许包设置层级。关闭、减少动态效果或故障仅暂停／撤下效果；没有海报／核心背景回退。不改原背景调度政策，沿用宿主调度进行附加动画。预算包含画布和节点工作量，不把小 JSON 当作零渲染成本。

## 歌词样式

```json
{"formatVersion":2,"template":"bottom-v1","style":{"color":"#FFFFFF","contextColor":"#D5C8ED","fontSize":36,"contextLines":1,"transition":"fade"}}
```

继续使用宿主歌词模板和有界 style；背景透明，不能携带其他图层或媒体。宿主分配居中／底部歌词区域并裁剪，不能覆盖整个播放画布。歌词获取、解析、当前行和时间同步由宿主负责。渲染采用宿主已含偏移处理的当前行，不根据原始媒体时间另算行号。宿主区域宽 80%、高最多播放区 35%／320px，居中或底部布局均受裁剪和输入穿透限制。

未授予 `lyrics.current` 时不激活该呈现。现有外部 video／web／Scene 适配器均声明集成歌词；内置 spatial／spectrum／earth／rain 亦集成歌词。它们或平台静态歌词回退拥有歌词时，插件歌词暂挂且保留选择；不切换背景，不双重歌词。其他背景上，插件歌词就绪前继续宿主歌词，就绪后只替换独立歌词呈现。失败／撤权恢复宿主歌词。

## 权限、配置与兼容

能力名称与 API 1.0 数据边界不变：包内资源、包配置、只读当前媒体／歌词／频谱，不提供播放器写入或主背景控制。皮肤和无数据的装饰不需要歌曲数据授权。原生仍核验实例、包、能力、句柄和限额；前端拒绝不是唯一边界。

三类选择和启停分别保存于插件选择 Schema 2。关闭保留引用及参数；预设不能写原背景偏好。安装、授权、回退均不自动应用预设。

旧格式 1 的安装记录、版本、授权、参数和原选择保留且可恢复，但不能激活。校验工具可识别旧包供作者迁移，不将“可解析旧字节”标为可运行。作者制作格式 2 新版本后重新校验、导入、授权、试运行；旧配置只有明确迁移规则或显式重置确认才迁移，不自动把旧视觉转换成装饰。旧包回退仅保留数据，不能恢复接替主背景。

开发示例、生成 Schema／类型及校验工具随实现更新；共存验收另见 [P4](Plugin_P4_Acceptance.md)。旧格式性能、缓存和生命周期结果保留原范围，Windows 未实测项待验证。

## Schema、示例与工具

| 内容 | 权威 Schema |
| --- | --- |
| Manifest | [`manifest2.schema.json`](../scripts/extensions/format2/contracts/schemas/manifest2.schema.json) |
| 控件皮肤 | [`skin2.schema.json`](../scripts/extensions/format2/contracts/schemas/skin2.schema.json) |
| 附加效果 | [`effect2.schema.json`](../scripts/extensions/format2/contracts/schemas/effect2.schema.json) |
| 歌词 | [`lyrics2.schema.json`](../scripts/extensions/format2/contracts/schemas/lyrics2.schema.json) |

[最小共存示例](../examples/themes/coexistence-minimal/manifest.json)包含三个独立贡献项和显式插件预设，全部为自有声明文件，无脚本或外部素材。控件与无数据装饰不要求歌曲权限；歌词需要 `lyrics.current`，`media.current` 为单独授权的只读元数据。各类设置／资源沿用既有能力，不隐式授予。

```bash
npm run theme:contracts:check
npm run theme:check -- examples/themes/coexistence-minimal
npm run theme:preview -- examples/themes/coexistence-minimal
```

检查工具同时执行原生清单检查及共享 Schema／引用／预算校验；输出新包 `schemaVersion:2`／`activation:coexistence`。旧包输出 `legacy-inspection-only; migration required`，预览和产品激活拒绝旧格式。预览使用固定宿主背景和独立开关，不以包内容提供主背景；它不等于完整 App 共存验收。Schema／类型／离线验证器由 `scripts/extensions/generate-contracts.mjs` 统一生成，不手改生成文件。

实现内部为复用已有验证、权限与事务，会将格式 2 转为私有、已验证的中间结构，并保存只读 `coexistence` 原规范映射。此内部结构不是新的包格式；渲染只使用格式 2 映射，不能借内部 `visuals` 字段恢复旧背景接替。

开发预览在正常导航离开／卸载时销毁会话；强制终止上下文不能保证派发 pagehide，仍由既有实例限额与 TTL 保护。随机、Origin 校验的本地预览路由可返回活动实例和成功撤销计数用于排查；不返回会话凭据或新增产品接口。
