# Android 沉浸布局与场景回归

后续三个独立 3D Scene 的管线改造与新安装包验收见 [Android 独立模型](MODEL3D.md)。本报告保留布局阶段的原始版本、受限结论和证据，不覆盖历史记录。

验收日期：2026 年 10 月 27 日。分支：`codex/android-mobile-integration`。真机：OnePlus PLU110，Android 16 / API 36，ColorOS 16.0.10。全量逐资源检查 APK 的 SHA-256 为 `57fcb5d7605646993f6b6e324dc1912b3b567e0fc2ba6a8c8bd15dbde7d14baa`。最终交付 APK 的 SHA-256 为 `39e8b46c6d1b25f797c03ed042756bff55d4b649a4e2b38b940d36e37691ff1d`，含独立 3D 模型受限提示。提示版本完成 9 个资源的定向真机复测；清理 APK 增量空洞后，1023 个包内文件 SHA-256 逐项一致，并重新安装、验证布局及 2 个视频。渲染管线未再修改，提示版本未重复完整 146 项。

## 交付结果

Android 默认隐藏状态栏和导航栏，壁纸延伸到屏幕边缘。交互控件避让摄像头切口，系统边缘滑动仍可临时显示系统栏。右上角保留主页、播放队列；设置继续从主页访问。缺失歌词提示后直接显示“匹配歌词”“导入歌词”下划线链接，字号继承提示文字，颜色与播放按钮一致。桌面保留原控件。

真机自动检查 146 个资源，横竖屏共 292 次；Scene：67 项基础播放通过、3 项受限；视频：76 项通过。每个资源保存原始截图、帧计数或视频进度，以及渲染图状态。下表 PASS 的范围是当前运行器的实际加载、持续动画、切换和旋转检查；不表示 Wallpaper Engine 所有脚本行为或与原生渲染逐像素一致。三个含独立 3D 模型的源场景经源文件和截图复核，最终降为受限；原始自动记录保留，未覆盖失败证据。

| 检查 | 结果 |
| --- | --- |
| 自动全屏 | 两个方向 statusBarVisible=false，navigationBarVisible=false |
| WebView 尺寸 | 竖屏 363×792；横屏 792×363；DPR 3.5，与全屏物理像素对应 |
| 顶部按钮 | 仅主页、播放队列；实际 DOM 与截图一致 |
| 歌词操作 | 两个链接与播放按钮同色、带下划线；匹配窗口与系统文件选择器打开/取消通过 |
| Scene | 67 通过 / 3 受限；检查动画时间和帧数推进、上下文未丢失、关键渲染依赖无失败或回退 |
| 视频 | 76 通过；检查真实解码尺寸、播放进度推进、切换与旋转后继续播放 |
| 前后台与队列 | 队列打开/关闭通过；退到后台壁纸暂停，返回后恢复播放并重新隐藏系统栏 |

## 故障与修复

1. Android 原生窗口保留状态栏和切口边距，形成黑边。MainActivity 采用沉浸模式和边到边布局；WebView 内容铺满，安全边距只用于控件，键盘仍独立调整内容高度。方案依据 [Android 沉浸模式文档](https://developer.android.com/develop/ui/views/layout/immersive)。

2. Android 壁纸视频和 Scene 被音乐暂停状态一起暂停；视频首帧未开始时可出现 WebView 默认播放占位图。平台展示策略独立控制 Android 壁纸动画，页面可见时持续运行，切换时释放旧视频解码器，并使用实际预览图或透明 poster。音乐暂停时也执行本轮逐资源动画测试。

3. “麻匪 音频识别 Media Player”引用不可见遮罩作为合成输入。Android 原先未保留这些生产节点，出现 115 个执行失败。仅启用隐藏合成依赖保留，不开启整套 macOS 特例；修复后真机 354/354 个有效关键 pass 执行成功。

4. Stellar Blade 的两层发丝使用无骨骼 MDLV0023 静态网格，顶点步长 48 字节。原解析器只尝试 80/84 字节蒙皮数据，丢弃实际网格。新增严格容器标志与网格标志约束的静态配置，保留历史布局的解析优先级、真实坐标和 UV；使用单一单位变换适配现有渲染器。真实模型为 123 顶点 / 215 三角形，修复后关键 pass 为 104/104。新增合成几何单测覆盖未知标志、越界索引与非有限坐标；真实用户模型不进入测试资产或提交。顶点语义参考 [Wallpaper Engine 模型数据文档](https://docs.wallpaperengine.io/scene/scenescript/tutorial/models.html)，二进制布局来自实际文件检查。

5. 大场景首次解包和纹理转换在未优化 Rust Debug 下很慢。Android 启动脚本仅为当前进程设置 dev opt-level=1，保留调试信息，桌面 Cargo profile 不变。资源准备和画面创建采用独立的 120 秒、30 秒超时及重试提示，避免无反馈等待。地球场景移走生成缓存后重新准备并完成加载、动画与双方向操作检查，用时 9208ms（含界面操作、旋转和截图，不是纯解码耗时；该场景仍因 3D 主体缺失列为受限）。原始资源未改动，旧生成缓存完整保存在测试记录中的备份路径。

## 视频循环的检查修正

全量原始记录保留 145 PASS / 1 FAIL；序号 134 的 5.35 秒循环视频在旋转截图时从 2.058675 秒回到 0.32465 秒，旧检查错误地要求时间单调增加。最终包定向复测改读真实视频呈现帧数：旋转前 127，旋转后 343，视频 readyState=4、未暂停且无解码错误。因此最终视频结果为 76 PASS，原始 FAIL 数据不覆盖。脚本已修正循环判断，并明确识别 limited 状态。

## 独立 3D 模型限制

3 个 Scene 保留 RENDERED_WITH_LIMITATIONS：3D Earth 的地球、云层共 2 个独立模型；麻匪 巳 UnclePanda 的 7 个 Cube 模型；三体实时演算的 8 个独立模型。三体仅显示背景，主体无法呈现，不能记为正常场景播放。当前共享 SceneIR 没有独立 model 图层的材质、灯光、相机和绘制路径，旧解析器将它们归为 unknown，旧缓存的 modelLayers 甚至计为 0。因此图中的关键 pass 全通过不能证明这些被排除的源节点已渲染。地球真机截图与原始 preview.jpg 明显不同，不能记为完整播放通过。

最终 Android 界面保留可用图层的实际动画，同时明确显示未支持模型数量，状态标记为 limited；验收脚本不会将其计为 PASS，也不会用预览图冒充模型运行。该提示通过原始 scene.objects.model 检查，避开旧缓存计数错误；支持的 image/Puppet 网格不受影响。

短期可选择本轮基础播放通过的 Scene 或视频；完整支持这三项需要将独立 MDL 模型、generic4 材质、灯光、相机与深度遮挡纳入共享渲染图，并补充与原生 Wallpaper Engine 的对照验证。按本任务关于大规模架构阻塞的要求，本轮交付具体证据和实施方向，未进行高风险 3D 管线重构。

## 代码与桌面回归

- 平台展示策略：`src/lib/playerPresentation.ts`、`useAndroidPlayerLayout.ts`、`App.tsx`、Android 专属 CSS。
- 原生窗口与安全边距：MainActivity、MediaPlugin 的 displayInsets、Rust Android adapter。
- 壁纸生命周期与错误反馈：ExternalVisualTheme、StaticSceneCanvas；sceneModelSupport 从源数据识别未接入的独立模型。
- 静态模型解析：scenePuppet；仅增加受约束格式，不删除已有解码能力。
- Android 编译：scripts/android.sh；逐资源验收：scripts/android-visual-regression.mjs、android-test-support.mjs。
- 歌词在线命令纳入 Android ACL；下载前校验目标确实位于私有 imported-music 目录。

前端 TypeScript/Vite 构建通过。Scene 610、macOS 37、扩展 136、native analysis 2 项测试通过；theme contracts 校验通过。Rust 107 PASS / 5 ignored，Android JVM 5 项测试通过。macOS arm64 应用构建及严格签名检查通过。现有 Windows 构建与长期电池场景未在此主机验收。

相同包内内容的提示版本还通过原生 PCM 真机复验：12 个有效分析帧的 440 Hz 主峰均落在第 19 桶，暂停、跳转和恢复正常，后台 FFT 窗口数保持 136→136。最终精简包重新安装后，布局、循环视频、原截图中的 Yixuan 视频、队列与前后台恢复再次通过。全量回归、提示版本和最终包的已采集 crash buffer 均为空，应用日志未发现 FATAL、Rust panic、OOM 或 ANR。

最终布局复验首次误点了艺术家分类，当前歌曲仍为已有歌词的 M1 Tone，因而“匹配歌词应出现”的前提断言失败。改为点击实际歌曲行并确认“只为遇见你”已选中后通过；原始失败保留在 `layout-test-final-v5-first-attempt.log`。

## 安装包与证据

- APK：`tests/.android-layout-scenes/artifacts/NanoMusic-Android-Immersive-final-debug.apk`（182323196 字节），`com.nanomusic.player`，arm64-v8a，minSdk 24 / targetSdk 36，Debug 签名校验通过。最终包已再次安装；清理前后 1023 个 ZIP 条目内容完全一致，详见 `apk-clean-comparison.json`。
- 汇总：[immersive-scenes-verification.json](immersive-scenes-verification.json)。
- 原始证据目录：`tests/.android-layout-scenes/`（按现有约定忽略生成证据和 APK）。
- 完整逐项原始数据：`final-regression/results.json`；原始手机截图：`final-regression/screenshots/`；受限提示复验：`final-compatibility/results.json`；最终包视频复验：`final-packaging-smoke/results.json` 和对应截图。
- 布局：`layout-verification.json`、`layout-test-final-v5.log`、`layout-portrait.png`、`layout-landscape.png`。
- 构建、安装与原生日志：`android-build-final-v5.log`、`desktop-build-final-v4.log`、`device-final-v5/`；最终运行日志见 `final-clean-logcat/`。
- 修复前对照：`all-visuals/` 是主动停止的 103 项基线，含 2 项渲染限制、2 项冷加载超时；不作为最终完成结果。

3 个 Web 资源不在本轮 Scene/视频范围。蓝牙耳机按用户要求暂缓，保持 NOT_VERIFIED；ColorOS 长期后台与耗电指标沿用原报告的未验证项。

## 复用命令

```sh
bun run android:build
bun run android:device
bun run android:regress-visuals --kinds=scene,video --orientations=0,1 --output=tests/.android-layout-scenes/new-run
bun run android:regress-visuals --kinds=scene --ids=we-b09f494cf98ad100 --orientations=0,1 --output=tests/.android-layout-scenes/stellar-recheck
bun run test:scene
bun run test:mac
bun run test:extensions
bun run theme:contracts:check
bun run build:mac
```

脚本临时锁定旋转后恢复原设置。同一输出目录使用 `--resume` 时会核对已安装 APK 哈希；换包必须使用新目录。设备授权或连接断开应保留真实 ERROR/NOT_VERIFIED 记录，不能用浏览器模拟代替。网络依赖下载需要沿用本机可用代理配置，不修改全局工具链。

本机交付前可清理 Android 生成产物后再打包，避免增量 APK 保留旧数据空洞：

```sh
JAVA_HOME="$HOME/.local/share/nava-ci/java21/Contents/Home" src-tauri/gen/android/gradlew -p src-tauri/gen/android :app:clean
bun run android:build
```

## 逐资源验收

| 顺序 | 类型 | 项目目录 | 名称 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | video | 1122986705 | Cyberpunk Anime Girl | PASS |
| 2 | scene | 1173201544 | Saber ' Duel ' Arturia Pendragon [ セイバー ][ Servant ] [ Fate Stay Night ] | PASS |
| 3 | video | 1289832516 | Aeolian by WLOP | PASS |
| 4 | scene | 1338606106 | 'Sunshine' Chill & Study [Animated][Uwide][1080 HQ] | PASS |
| 5 | scene | 1375031246 | Sunset 水光之城 | PASS |
| 6 | video | 1394761872 | 2AM Cyberpunk High Rise Apartment ／ Skeor ／ V2 ／ Updated! | PASS |
| 7 | video | 1403625644 | Dune | PASS |
| 8 | video | 1498197700 | Faded Memories (Update) | PASS |
| 9 | video | 1516090704 | 蓝色恒星 | PASS |
| 10 | scene | 1583040279 | Sad. | PASS |
| 11 | scene | 1590442625 | Epic samurai with crow 4k wallpaper | PASS |
| 12 | scene | 1633032662 | Ceremonial | PASS |
| 13 | video | 1706842441 | 海月流裳 / Miv4t | PASS |
| 14 | scene | 1731565403 | 海琴烟_4k（鬼刀） | PASS |
| 15 | video | 1864604777 | 鲸与海 | PASS |
| 16 | video | 1888037667 | 《崩坏3》 彼岸双生 4K版本 | PASS |
| 17 | video | 1915396780 | Above New York City v2 [4K] | PASS |
| 18 | scene | 1983692999 | [机动战队] | PASS |
| 19 | video | 2065059443 | 暴雨已至 | PASS |
| 20 | scene | 2216268590 | 韶华初音未来 | PASS |
| 21 | scene | 2256909779 | Timeless | PASS |
| 22 | video | 2269991741 | 海的眼睛 | PASS |
| 23 | scene | 2273190282 | zero two - darling in the franxx | PASS |
| 24 | video | 2358176341 | 囍 | PASS |
| 25 | scene | 2398915163 | 【4K】 Bilibili拜年纪 良辰美景不问天 | PASS |
| 26 | scene | 2645592994 | [4K] 俠&忍 XiaKe&Ninja <by XiaoGuang> | PASS |
| 27 | scene | 2704773569 | [4K]CITRUS - go to class | PASS |
| 28 | video | 2754069067 | 电锯人 玛奇玛 横屏 | PASS |
| 29 | scene | 2780710296 | 麻匪 miku 初音ミク 初音未来 Windows | PASS |
| 30 | scene | 2800248288 | 冰公主-by Wlop 4k无水印 16:9 -music 订阅都按了 还不快点赞 | PASS |
| 31 | scene | 2804817823 | Yor Forger ／ Spy x Family | PASS |
| 32 | scene | 2805836733 | 喜多川海夢 | PASS |
| 33 | scene | 2807856301 | 初音 #4K# | PASS |
| 34 | video | 2811910042 | 【无尽旅途】 Infinite Journeys | PASS |
| 35 | scene | 2816220722 | Asuka Langley Soryu 明日香 EVA | PASS |
| 36 | video | 2833904589 | 丽芙·极昼（绮愿稚梦）4K60F去锯齿版 | PASS |
| 37 | scene | 2834973884 | 麻匪 wlop-鬼刀 重置版 | PASS |
| 38 | scene | 2835012244 | 【4K】雨(Make It Rain) | PASS |
| 39 | scene | 2835498461 | 超天酱 ✞升天✞ NEEDY_GIRL_OVER_DOSE 无所不知的安娜 | PASS |
| 40 | scene | 2851150377 | 崩坏3 布洛妮娅 | PASS |
| 41 | video | 2858284176 | Wavy grass | PASS |
| 42 | video | 2865024153 | 4k-60FPS-诛仙-陆雪琪-动态壁纸 | PASS |
| 43 | scene | 2865822120 | Lucy - Cyberpunk Edgerunners [ 4K ] | PASS |
| 44 | scene | 2869409186 | 三玖是神 | PASS |
| 45 | scene | 2870486914 | Luna PGR Refresh | PASS |
| 46 | video | 2889685583 | 【4K 60帧】NIKKE胜利女神07 | PASS |
| 47 | video | 2902047589 | Warm And Cozy Winter NYC Ambience At Night ／ Christmas ／ Happy New Year ／ Ambient Renders | PASS |
| 48 | scene | 2902406982 | 麻匪 月半与鬼哭 所有元素自定义 | PASS |
| 49 | scene | 2910422008 | 《NIKKE》Rapi | PASS |
| 50 | scene | 2938612768 | 麻匪 音频识别 Media Player | PASS |
| 51 | video | 2945179021 | 【4K/60fps/Chainsaw Man】三鹰朝「愉快的悲伤结局」电锯人 战争恶魔 Mitaka Asa Yoru アサ | PASS |
| 52 | scene | 2951738789 | Hitori Gotou Bocchi the Rock! 2.0 | PASS |
| 53 | video | 2956215523 | Ocean And Full Moon Ambience by VISUALDON | PASS |
| 54 | video | 2969457497 | NIKKE Dorothy | PASS |
| 55 | scene | 2976564375 | 水族馆_功夫李白 | PASS |
| 56 | scene | 3001191986 | Namakxin / Art Girl A2 4K | PASS |
| 57 | scene | 3003318777 | NIXEU【Dragon & Lotus】 | PASS |
| 58 | video | 3003524837 | Chainsaw Man Girls | PASS |
| 59 | scene | 3014351069 | Stellar Blade | PASS |
| 60 | scene | 3113287126 | Dome 4k {Artwork by WLOP} | PASS |
| 61 | video | 3181791355 | 【动态壁纸4K】风起弹剑，雨过濯缨——明日方舟令动态壁纸 | PASS |
| 62 | video | 3197745768 | 【EVANGELION】EVA新世纪福音战士Asuka明日香漫画动态壁纸 百夏出品 | PASS |
| 63 | scene | 3240433477 | EVE / Stellar Blade [4K] | PASS |
| 64 | video | 3256609702 | Sanhua Wuthering Waves | PASS |
| 65 | scene | 3258032485 | Ayanami Rei-凌波丽『night』 | PASS |
| 66 | video | 3262847205 | 「吟霖」「YinLin·收网」︱鸣潮·Wuthering Waves_4K | PASS |
| 67 | video | 3272266465 | 今汐 Jinhsi_Wuthering Waves | PASS |
| 68 | video | 3278955721 | wheat at sunset | PASS |
| 69 | scene | 3279031088 | 绝区零-艾莲 | PASS |
| 70 | video | 3280934763 | Zenless Zone Zero - Ellen Character Demo - Uniform, Shark Tail, Scissors | PASS |
| 71 | scene | 3287715210 | 发光少女 4K动态壁纸 | PASS |
| 72 | scene | 3288381550 | 每日一遍：学会爱自己—Genshin 神里绫华（作者小红书Wang wallpaper，喜欢的话就点个赞呗~❤） | PASS |
| 73 | video | 3289791954 | 4K anime | PASS |
| 74 | video | 3292282859 | 山城恋 | PASS |
| 75 | scene | 3304643740 | 今汐 | PASS |
| 76 | scene | 3310545673 | [鸣潮]_憩 | PASS |
| 77 | video | 3314492008 | 世界很温柔 —《龙族》上杉绘梨衣【4K60帧修补版】（喜欢的话就点个赞呗~(◍•ᴗ•◍)❤） | PASS |
| 78 | video | 3324748364 | Kotone Shiomi [Persona 3] | PASS |
| 79 | video | 3325897038 | 4K-Wuthering waves Jinhsi-鸣潮今汐 | PASS |
| 80 | video | 3326190952 | 潜龙升空之海 —《龙族》上杉绘梨衣（喜欢的话记得给个点赞哦~(灬º‿º灬)♡） | PASS |
| 81 | video | 3336998994 | 杀招 - 暗漩 | PASS |
| 82 | scene | 3340707146 | [秋枫·塔诺卡]4K 初音未来-云天 随时间变化 高度自定义 | PASS |
| 83 | video | 3342085318 | Chainsaw Man Girs | PASS |
| 84 | video | 3345793845 | Dandadan Characters | PASS |
| 85 | scene | 3351179520 | 麻匪 東京喰种 高槻泉 媒体识别 Media Player 16:9 16:10 21:9 32:9 | PASS |
| 86 | scene | 3359032591 | Chosen of the Wolf Katarina (Adjustable; 4k) | PASS |
| 87 | video | 3367678289 | Camellya Wuthering Waves | PASS |
| 88 | video | 3390674503 | Wuthering Waves | PASS |
| 89 | video | 3397638941 | 夏日的风 | PASS |
| 90 | scene | 3403771915 | 绝区零艾莲 | PASS |
| 91 | video | 3415017806 | Muse Dash × Arknights Second Collab Wiš'adel 4K Upscale | PASS |
| 92 | video | 3420937002 | 绛影灵瞳 | PASS |
| 93 | scene | 3437487219 | 3D Earth - Close Orbit   [HDR10 Optimized] | RENDERED_WITH_LIMITATIONS |
| 94 | scene | 3440777586 | just a girl | PASS |
| 95 | video | 3451951923 | Cantarella - Wuthering Waves | PASS |
| 96 | video | 3455065902 | Wuthering Waves 4K | PASS |
| 97 | scene | 3457659064 | Tsukatsuki Rio. Blue Archive. | PASS |
| 98 | scene | 3457847349 | Akali (League of Legends; Adjustable; 4k) 带有中文翻译 MX | PASS |
| 99 | scene | 3463692991 | 麻匪 UnclePanda Blue 双UI布局 角色音频互动 120项自定义 16:9 16:10 21:9 32:9 | PASS |
| 100 | video | 3466484071 | Anime girl | PASS |
| 101 | scene | 3471294034 | 麻匪 巳 UnclePanda [3大UI布局切换] | RENDERED_WITH_LIMITATIONS |
| 102 | scene | 3476707151 | So you've come for me ／ 4K | PASS |
| 103 | scene | 3476868923 | 麻匪 索泰ZOTAC 天启姬 (角色双动画 点击互动) 120项自定义 | PASS |
| 104 | scene | 3480280808 | 鸣潮-今汐 | PASS |
| 105 | scene | 3480481965 | LIFE x DEATH | PASS |
| 106 | scene | 3482520234 | 余白 | PASS |
| 107 | scene | 3484360173 | Nissan Silvia (S13) (1988) - Tokyo Reflections by ado | PASS |
| 108 | scene | 3493992395 | Miku-清平乐 | PASS |
| 109 | scene | 3509243656 | 三体实时演算 ／ Three-Body problem - SYKM | RENDERED_WITH_LIMITATIONS |
| 110 | scene | 3509806978 | 水墨天南 踏雪驭龙 32:9—16:9——夜莺Night【原画师：Wlop-】Ghost Blade | PASS |
| 111 | video | 3517750655 | Zenless Zone Zero ZZZ - Anniversary | PASS |
| 112 | video | 3541952998 | 走了，李嘉图 —《龙族》诺诺/路明非 【4K视频版】（龙族卡塞尔之门官方原创，喜欢的话给个赞呗~） | PASS |
| 113 | video | 3547294390 | Sousou no Frieren │ Fern [4K UHD] | PASS |
| 114 | video | 3550592611 | [Wuthering Waves]【鸣潮4K】超帅奥古斯塔(August)登神长阶抽卡动画 | PASS |
| 115 | scene | 3566880847 | 【凡人修仙传】紫灵 白色限定 | PASS |
| 116 | video | 3575007807 | 尘白禁区Snowbreakスノウブレイク | PASS |
| 117 | scene | 3581882134 | 【凡人修仙传】紫灵 冰清玉洁 | PASS |
| 118 | video | 3585513746 | 鸣潮Wuthering Waves鳴潮 | PASS |
| 119 | video | 3587454671 | 战双帕弥什Punishing Gray Ravenパニシング：グレイレイヴン | PASS |
| 120 | scene | 3602673806 | 孤独摇滚 【虹夏】--🐟渊 | PASS |
| 121 | video | 3605451925 | 2K 60FPS ／ Ellen Joe ／ ZZZ | PASS |
| 122 | video | 3605483059 | 星涟 | PASS |
| 123 | video | 3605524678 | 胜利女神NIKKE | PASS |
| 124 | video | 3609713523 | 2K 60FPS ／ Hoshimi Myabi ／ ZZZ | PASS |
| 125 | scene | 3610728777 | [Chisa]Autumn and temple - Wuthering Waves | PASS |
| 126 | scene | 3615984066 | 鸣潮 Wuthering Waves ／ Mornye | PASS |
| 127 | scene | 3618509271 | Chisa Wuthering Waves 《鸣潮》中的千咲 [4K] | PASS |
| 128 | video | 3622926150 | Reze dance - IRIS OUT | PASS |
| 129 | video | 3629172398 | 2k 60 FPS ／ Ukinami Yuzuha ／ ZZZ | PASS |
| 130 | video | 3631058698 | 明日方舟Arknightsアークナイツ | PASS |
| 131 | video | 3631329165 | 鸣潮 爱弥斯「触碰」Wuthering Waves Aemeath | PASS |
| 132 | video | 3637446898 | 『Wlop云虫』光锥之外 秦汉 4K | PASS |
| 133 | video | 3661456388 | 鸣潮 爱弥斯「wink」Wuthering Waves Aemeath | PASS |
| 134 | video | 3669213404 | 战双帕弥什Punishing Gray Ravenパニシング：グレイレイヴン | PASS |
| 135 | video | 3678325064 | Yixuan Costume ／ ZZZ | PASS |
| 136 | video | 3695233139 | Cissia ／ ZZZ | PASS |
| 137 | video | 3702521609 | 初音-AniLuoty | PASS |
| 138 | video | 3720959717 | Promeia ／ ZZZ | PASS |
| 139 | video | 3727663429 | 南宫婉月夜循环壁纸-落雨无声-凡人修仙传 | PASS |
| 140 | video | 3728933051 | 韩立 4k -凡人修仙传 （水墨） | PASS |
| 141 | video | 3754846913 | ZZZ Girls Wallpaper - (All Characters From Blueberry) | PASS |
| 142 | scene | 3761159935 | 【诛仙】陆雪琪 等待的沉默 | PASS |
| 143 | scene | 3766310551 | 【完美世界】柳神 九劫焚天 | PASS |
| 144 | video | 3768931062 | Velina Airgid ／ ZZZ | PASS |
| 145 | video | 875617215 | In the Snow - Anime [1080p] | PASS |
| 146 | video | 909209240 | Nier Automata | PASS |
