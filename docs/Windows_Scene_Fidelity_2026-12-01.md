# Windows 场景渲染对照 · 2026-12-01

首轮清点时，本机 Wallpaper Engine 2.8.42 创意工坊库有 70 个 Scene 项目。首轮抽取其中 9 个，用原程序独立预览窗口与 NanoMusic 的 Windows WebView2 Resource Graph 在 1280×720 下对照。动态场景的音频、时钟和随机数没有跨引擎同步。静态文字另用固定镜头、固定颜色和实际字体文件测量。第二轮覆盖全部 6 个新增场景，以及另外 2 个旧场景。

| 场景 | 画面对照 |
| --- | --- |
| LIFE x DEATH · 3480481965 | 修复前“生 / LIFE / 死 / DEATH”全部缺失。恢复字面文本及其背景混合后，初版四个标题仍高约 11 px。按字体度量修正后，垂直偏差约 2 px。原版对角线两侧的频谱波形仍有差异。 |
| 索泰天启姬 · 3476868923 | 恢复滑块旁的 CLICK。原版还绘有动态频谱，静音采集与原版的频谱输入不同。 |
| Ceremonial · 1633032662，Katarina · 3359032591 | 用来复核粒子透明度和寿命。第 15 秒前后帧的单通道最大变化分别为 8 和 3（8 位色阶）。粒子分布的验证另用独立探针，详见下文。 |
| 陆雪琪 · 3761159935 | 人物可见，右侧竖排文本仍有字形与布局差异。四个书法图层使用的 AaHouLangXingKai 已随包提供，当前资源清单将它标记为 WebView 不兼容。时间层另引的 dianyingzimuti 字体缺失。 |
| 3D Earth · 3437487219，三体 · 3509243656，Media Player · 2938612768，Luna · 2870486914 | 初筛时四个场景均有输出。地球亮部、三体星空和媒体面板与相应原版帧有明显差异。Luna 的主体构图接近原版。 |

**文字。** 解析器保留字符串原有的换行和空格，并把文字层的混合模式传入渲染图。在只有文字和纯色几何的独立场景中，文字可以作为主视觉。直接显示的文字采用 300 DPI 换算。单行的顶端、居中和底端锚点由字体上升部和下降部定位。Gogh 的中英文 6 组垂直边界、Roboto Mono 的 9 组字母基线，修复后与原版相差最多 1 px。紧窄文本框仍会压缩过长的行。[同坐标标题截图](../tests/.windows-regression/scene-20261201-native-text/life-text-comparison.png) · [索泰截图](../tests/.windows-regression/scene-20261201-graph/3476868923-font-final.jpg)

**粒子。** 原版独立探针验证了指数越大，出生采样越偏向第一个端点。对已安装预设各重放 2,000 次出生采样，Saber 余烬的中位透明度从 0.1473 变为 0.1224，指数为 2 的理论中位数为 0.125。Ceremonial 萤火拖尾的中位寿命从 0.749 秒变为 0.624 秒，理论中位数为 0.625 秒。[原版粒子测量](../tests/.windows-regression/scene-20261201-native-domain/scalar-analysis.json)

**调色。** 扩展语料中有 7 个项目携带的调色着色器引用了柔光和 RGB 转 HSL 函数。补齐函数及对应的类型转换后，两版着色器的 6 组默认、分离色调和选色组合全部通过 RTX 4080 上 ANGLE D3D11 的 WebGL2 编译与链接。该检验覆盖可选分支，项目的默认设置不一定启用这些分支。[逐组合 GPU 日志](../tests/.windows-regression/scene-20261201-native-domain/shader-webgl2-results.json)

截图及 GPU 日志保存在本机忽略目录。使用仓库预期的九包语料运行场景测试，684 项全部通过，零跳过。在 PowerShell 设置 `$env:NANOMUSIC_SCENE_FIXTURES = (Resolve-Path 'tests/.windows-regression/fixtures-nine').Path` 后执行 `bun run test:scene` 可复测。本机默认扩展目录有 1,308 个着色器，函数解析检查通过，固定九包清单断言预期 178 个。

## 第二轮 · 新增场景和两个旧场景

按创意工坊 ID 对照上次清单，当前 76 个 Scene 项目中新增 6 个。本轮逐个加载这 6 个项目，并补测 Empress of Grace 和柳神。原版、修改前和修改后均使用 1280×720 输出。动态视频、鼠标位置、粒子随机种子和时钟的差异会影响整帧比较，以下时序、坐标和图像误差均注明采样条件。

| 场景 | 原版对照及剩余差异 |
| --- | --- |
| 虹夏·云间 · 3650475846 | 修正骨骼网格渲染时重复的纵向翻转，人物头部重新可见。仅切换此修复时，头部区域与原版的平均绝对通道差从 25.96 降至 20.47（0–255）。部分水纹遮罩和粒子仍有降级。 |
| 伊蕾娜·果园春色 · 3660962877 | 提示板原先从开场起就可见。现在读取透明度的单通道关键帧。开场与第 2 秒隐藏，第 12、16 秒显示，第 22 秒隐藏，与原版采样时段相符。两个 Frame Builder 通道原先报告 WebGL 错误，现已运行成功。其他可选通道和脚本仍有降级。 |
| ATRI 8K · 3669681034 | 主画面及叠加效果通过场景诊断。验证输出尺寸为 1280×720。 |
| 斜阳·若叶睦 · 3689822347 | 修正偏离设计中心的图层和父组视差。独立标尺覆盖正负深度与父子层级，18 个标记的中心均与原版重合。第 2 秒、NanoMusic 鼠标未激活时，人物区域相对同一原版截图的垂直偏差从约 100 px 降至 15 px，水平偏差从约 25 px 变为 30 px。原版指针和抖动未同步。角落光束仍缺少形状节点支持，日期所在父层的脚本尚不能给其他文字层赋值，因此画面保留 `Day` 和 `Date` 占位文字。 |
| 消亡·小鸟游星野 · 3691946745 | 主视频可播放。鼠标拖尾使用连接相邻粒子的绳带材质，当前渲染器仍跳过该通道。动态视频两端独立播放。 |
| 系统未响应·普拉娜 · 3761154611 | 通过场景诊断，代码叠层的具体位置和内容受运行时输入影响。 |
| Empress of Grace · 3810943704 | 恢复星期脚本中作者指定的分隔线、空格和大小写。用 2026-12-01 验证，全称为 `\| T U E S D A Y \|`，切到缩写为 `T U E`。最终画面中的文字仍比原版窄，多个粒子及后处理效果仍近似或降级。 |
| 柳神·九劫焚天 · 3766310551 | 人物网格方向恢复。仅切换骨骼网格修复时，人物前景区域与原版的平均绝对通道差从 42.19 降至 24.20（0–255）。WebView2 已能加载随包行楷，时间层另引的字体文件仍缺失。 |

骨骼网格修复另在 3359032591、2835012244、3240433477 三个旧场景复核，第 0、2 秒的图像各自与修复前逐像素一致。行楷在旧场景陆雪琪也已通过引擎加载验证。修复针对能验证垂直度量表结构的特定字体头；在本机 Edge 中，原字体加载失败，修正版本加载成功。[虹夏局部对照](../tests/.windows-regression/scene-20261201-round2/3650475846-isolated-puppet.jpg) · [柳神局部对照](../tests/.windows-regression/scene-20261201-round2/3766310551-isolated-puppet.jpg) · [提示板时序](../tests/.windows-regression/scene-20261201-round2/elaina-times.jpg) · [视差测量](../tests/.windows-regression/scene-20261201-native-parallax-calibration/parallax-validation.json)

对 6 个新增场景中可提取的自带效果着色器，在 RTX 4080 的 ANGLE D3D11 上实际编译并链接。按作者在场景中指定的组合，从 25/28 提高到 28/28；加入默认变体后，从 29/33 提高到 33/33。修复覆盖 Frame Builder 的数值条件表达式、阶段间声明冲突以及角落光束着色器的参数名和整浮点类型。当前仍缺少部分效果所需的节点和材质支持。[逐个程序的 GPU 结果](../tests/.windows-regression/scene-20261201-round2/shader-compile-round2.json)

最终版本在静音、鼠标未激活条件下采集第 0、2 秒画面。8 个场景均成功出图，已执行的效果通道全部运行成功，未发生 GPU 上下文丢失。ATRI 和普拉娜通过严格诊断，其余 6 个仍有已记录的兼容降级。场景自动测试 690/690 通过，Rust 视觉模块测试 26 项通过、2 项忽略。[画面对照一](../tests/.windows-regression/scene-20261201-round2/comparison-before-eight-after-final-1.jpg) · [画面对照二](../tests/.windows-regression/scene-20261201-round2/comparison-before-eight-after-final-2.jpg) · [八个场景的诊断结果](../tests/.windows-regression/scene-20261201-round2/comparison-before-eight-after-final.json) · [若叶睦构图测量截图](../tests/.windows-regression/scene-20261201-native-parallax-calibration/mygo-before-after.jpg)

## AbyssGaming【琉璃】· 切换黑屏

本机创意工坊项目 3624257712 默认启用开场动画。Wallpaper Engine 先在黑幕上绘制玫瑰，再淡入人物。修复前，NanoMusic 在场景时间 0.5、1.5、2 秒的 1280×720 截图均为纯黑。转场着色器有一个依赖 uniform 的全局常量，WebGL 无法编译；渲染图也没有读取转场材质的混合量和羽化关键帧。修复后，同一批采样均可见玫瑰，2.75 秒时已显示人物。该场景的效果执行失败从 5 个通道降至 1 个，剩余的是 7×7 文字描边。[原版、修复前后画面对照](../tests/.windows-regression/liuli-switch/opening-comparison.jpg)

用独立的 Windows WebView2 测试实例播放本地 WAV，从播放器特效菜单两次由波形切入琉璃，均完成开场。另在暂停时切入，已解码的预览保持可见，恢复播放后玫瑰和人物依次出现，随后暂停可保留当前场景画面。以 ATRI 作为对照，暂停时切入仍直接显示场景首帧。场景自动测试 693/693 通过。[播放器切换、暂停与恢复的记录](../tests/.windows-regression/liuli-switch/ui-playback/ui/state.json)

## 播放器反馈的四个场景

在本机 Wallpaper Engine 和 NanoMusic 中加载同一份创意工坊资源。两个头部问题另外使用了 11 月 29 日已安装播放器的截图，并在 1920×1230 的播放器比例复测。各引擎的动画和粒子时钟独立。

| 场景 | 复现与修复验证 |
| --- | --- |
| just a girl · 3440777586 | 人脸的黑色断面来自骨骼网格读到了图集里错误的行。切回旧的纵向采样规则可复现；使用场景图集本身的行序后，第 0、2、10 秒均能看到完整脸部和头发。 |
| Stellar Blade · 3014351069 | 同一采样问题使马尾与发扣断开。新版同一批采样中，马尾从发扣连续延伸至发梢。 |
| 千咲 不散的春之花 · 3632513108 | Windows 二维渲染曾逐帧保留已用完的临时目标，还执行了隐藏图层的通道。按最后一次读取释放并复用目标，按可见输出跳过无用通道。1280×720、60 Hz、静音、无指针输入，每轮预热 4 秒后采集 14 秒。旧实现两轮的第 95 百分位帧间隔为 32.4、142.6 ms，新实现为 18.8、18.2 ms，中位数均为 16.7 ms（新版）。第 0、2、12、25 秒的 RGBA 输出逐像素一致。 |
| 麻匪 知郁 Dysphoria Aria · 3842265910 | 眼白曾盖住瞳孔。现在按模型记录的图层顺序，把蒙版画在已变形的眼白上，再用它裁剪瞳孔。默认与备用渲染器均测得第 0 秒睁眼、第 5 秒闭眼、第 5.6 秒重新睁眼。修复了本场景圆角遮罩片元着色器对屏幕导数的调用。 |

[人物脸部和马尾的三方对照](../tests/.windows-regression/scene-four-reported/installed-native-current-heads.jpg) · [睁闭眼局部对照](../tests/.windows-regression/scene-four-reported/dysphoria-eye-comparison.png) · [春之花逐轮性能记录](../tests/.windows-regression/scene-20261201-chisa-perf/comparison.json)

《知郁》的身体动画还需按作者设定从第 334.8 帧起播。MDLA0006 在包围盒之后另有一张标量表，旧实现把其中的 0、133、247 等值当成骨骼混合权重，头部因此静止，其他部位发生过度位移。新版使用独立的混合权重曲线。按眨眼相位对齐原版，1280×720 下从第 0 到 5.6 秒，右眼随头部上移 20.01 像素，原版为 19.38 像素，单独修好瞳孔后、修正身体姿态前仅为 0.16 像素。7 个睁眼采样中，右眼中心与原版相距均小于 0.8 像素。[摆动与眨眼逐帧对照](../tests/.windows-regression/scene-four-reported/dysphoria-motion.jpg) · [眼部位置与可见面积](../tests/.windows-regression/scene-four-reported/dysphoria-motion.json)

已直接替换并从 `F:\nano\NanoMusic\nanomusic.exe` 启动正式构建，SHA-256 为 `3E38E6E05C6078EEC6D83F6DDC267225CD99031CD1EA470F3C16A2715B6BFCD1`。用播放器的特效切换器依次选中上述四个场景和琉璃，采集 1920×1230 窗口并检查人物、头发、瞳孔及开场转场。测试结束后已恢复原先选择的特效，暂停并回到主页。场景自动测试 699 项全部通过，Rust 视觉模块 26 项通过、2 项忽略。[安装版五场景实拍](../tests/.windows-regression/scene-four-reported/installed-five.jpg)

另以与本机播放器窗口相同的 1920×1230 输出复测《不散的春之花》。使用最终构建对应的渲染源码，60 Hz、静音、无鼠标输入，预热 4 秒后采样 14 秒，共 837 帧。帧间隔中位数 16.7 ms，第 95 百分位 17.9 ms，未记录着色器执行失败。[原始帧时间](../tests/.windows-regression/scene-20261201-chisa-perf/final-player-size/3632513108/perf.json)
