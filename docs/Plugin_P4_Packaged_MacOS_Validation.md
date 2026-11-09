# P4 完整 macOS 发布包：原生分配来源复核

日期：2026 年 10 月 15 日。继续 P4，不推进 P5；不改验收阈值、产品主题、播放逻辑、外部视觉适配、权限或资源限额。Windows 未实测项继续待验证，在线商店和自动更新未开放。

后续解锁后已完成[完整包缓存与 JS 活堆复核](Plugin_P4_Packaged_Cache_Heap_Validation.md)：两包各 48 次图片激活，确认缓存样本所有者、有限负载内释放／复用，以及回核心后 ThemeSession 为零；剩余 RSS 未完全归因，P4 正式验收仍待完成。以下保留解锁前的原生来源调查及当时的锁屏限制，不能将其“尚未采集”作为最新状态。

本轮已把此前生产渲染夹具中的 **4 个／1,664 字节原生不可达分配**追到 WebContent 初始化时的 HIServices 应用注册路径。缓存负载、淘汰和 JS 活堆尚未完成：两次 UI 预检均报告桌面锁定、自动解锁失败，已请求用户解锁。构建成功和后台进程采样不计为可见界面／播放验收通过。

## 运行条件

macOS 27.0.1（26A434）、Apple M6、32 GiB；完整 `tauri build` release `.app`，前端走普通 `src/main.tsx → App`，嵌入普通生产 `dist`，没有 loopback、Vite HMR 或主题验收夹具入口。独立标识 `com.nanomusic.p4packaged` 隔离测试数据，未操作用户正式应用的数据。

```bash
node node_modules/.bin/tauri build --config /absolute/tauri.packaged.conf.json -- --locked --no-default-features
```

覆盖配置仅设置 `productName=NanoMusic P4 Packaged`、独立 identifier、`beforeBuildCommand=npm run build` 和 `bundle.active=true, targets=["app"]`。其余沿用仓库默认和 macOS 配置。完整配置、构建日志、二进制摘要和逐包签名核验保存在[证据目录](plugin-p04-evidence/packaged-macos-2026-10-15/README.md)。所有包均为本机 ad-hoc 签名、完整性校验通过；未 notarize，不据此宣称公证／分发验收通过。

另构建普通产品入口的 `NanoMusic P4 Inspector.app`，使用独立标识 `com.nanomusic.p4inspector`，仅诊断配置启用 `devtools:true` 和 Cargo `--features tauri/devtools`。没有改动产品默认配置、源码或权限。该包构建完成但未连接 Inspector、未采集 JS 快照，不能写成活堆验证完成。

正常包、分配栈诊断包分开运行；按系统 LaunchServices coalition 归属宿主、WebContent 与 GPU。普通包宿主／renderer 为 61757／61762，coalition 40151；full-stack 诊断包为 63075／63096，coalition 40260。只扫描各自核验过的 WebContent。锁屏时的可见性、动画节流和播放状态未经核验，本轮不计算性能门槛，也不取代前轮 30 分钟生命周期结果。

## 四个分配的来源

| 运行 | 原生不可达报告 | 范围 |
| --- | --- | --- |
| 普通完整发布包，首次／再次扫描 | 均为 4 个／1,664 字节 | 无 MallocStackLogging，启动后未操作主题管理界面 |
| 完整包副本，full 栈记录，首次／再次扫描 | 均为 4 个／1,664 字节 | `MallocStackLogging=full` 与 `__XPC_MallocStackLogging=full`，单独诊断 |
| 完整包副本，lite 栈记录 | 3,548 个／456,192 字节 | 插桩报告显著不同，单独保存，不计为正常运行回归或通过 |

full 诊断副本只改测试 bundle identifier／名称并重新 ad-hoc 签名；使用普通包的可执行代码。进程环境通过 `open --env` 仅传给诊断应用，没有修改全局 launchd 环境。它不与普通包的 RSS、malloc 或性能数值直接比较。

这两个栈记录副本保留普通 QA 包的编译时 Tauri identifier，因此数据路径不能假定相互隔离，可能共用 `com.nanomusic.p4packaged` 的 QA 数据；它们均与用户 `com.nanomusic.player` 正式库隔离。本轮没有操作主题安装／配置事务，副本只用于进程初始化的原生分配来源，不作为独立安装或数据迁移基线。Inspector 包则使用独立编译配置。

普通运行和 full 诊断的不可达树一致：

```text
NSMutableDictionary              32
  NSMutableDictionary (Storage) 1280
    CFString                    224
    CFString                    128
合计                           1664 字节
```

`leaks --noContent --fullStacks --quiet PID` 给出字典创建栈；随后对树中四个地址分别执行 `malloc_history PID address`，确认各自**最后一次仍存活的 ALLOC**均包含：

```text
WebKit::WebProcess::initializeWebProcess
  WebKit::WebProcess::platformInitializeWebProcess
    HIServices _RegisterApplication
      ___RegisterApplication_block_invoke
        CoreFoundation 字典／字典存储／字符串分配
```

历史记录可能包含同一地址更早的分配和释放，不能把早期已释放的本地化字符串表等调用认作当前对象的来源。四个最后 ALLOC 已逐项核验。`malloc_history` 的请求尺寸与 `leaks` 的分配块尺寸可不同，例如字典存储记录请求 1,136、块大小 1,280，字符串记录请求 208、块大小 224；不把它们强行改成相同数值。

这给出了匹配类型／尺寸树的**分配来源证据**：当前诊断中的四个块来自 WebContent 进程初始化的系统应用注册，未经过本地主题安装或激活。不同进程间不能核验同一地址身份；它也未证明为何系统扫描将其认作不可达、是否为运行时的特殊根、或可否安全释放。本轮不改系统对象所有权、不添加排除规则、不把非零结果改成“零泄漏”，也不据此排除其他 JS／原生泄漏。

lite 诊断中对应字典树为 48／1,280／224／160 字节，另有大量 WebCore CSS 分配报告。完整脱敏输出压缩保留。该模式的分配器和类型／扫描结果与普通及 full 模式不同，不能把它的全部额外发现统一判为真实泄漏或误报。最终来源结论使用匹配原报告的 full 模式及独立地址历史；lite 的其他报告未逐项归因。

扫描可能暂停、触碰内存，所有查询单列时刻、耗时和退出码；两次 full `leaks` 约 1.05／1.04 秒，四次地址历史分别约 0.1 秒。`leaks` 退出 1 表示非零报告，保留为观测结果；采集工具完整执行退出 0，不代表零泄漏。尝试 LLDB 附加普通 WebContent 被系统拒绝；没有申请关闭系统保护或提升权限。最终分配来源通过独立栈记录取得，无需调试器附加。

## 缓存和 JS 堆的剩余检查

本轮未执行真实界面的主题加载／退出、独特资源轮换、缓存淘汰或 JS Heap Snapshot，均明确记为**待验证**。原生 `heap` 是 malloc 摘要，不能代替 JSC 活堆；RSS 和 zone 容量的差值不能命名为缓存负载。未使用清缓存、强制 GC 或内存压力来制造正常运行通过结果。

解锁后按下列顺序继续，沿用冻结阈值，不改质量、视觉或播放策略：

1. 在普通完整包中通过实际产品界面导入受控音频，核验持续播放、窗口可见和实际尺寸；安装／授权既有自有样例。记录冷态、相同资源重复加载及多批唯一资源切换，分别保存资源清单、读取字节和宿主／WebContent／GPU 采样。普通构建不启用 Inspector 或栈记录。
2. 在独立 Inspector 完整包中复现相同负载，采集加载前、加载后、退出主题和自然等待后的 JS 快照及保留路径；明确记录 Inspector 自身引用、暂停与快照／GC 副作用。只有快照确认的存活 JS 才称为活堆，不能和未插桩曲线直接相减归因。
3. 对复用资源与唯一资源分别记录缓存的实际所有者、编码／解码负载及自然淘汰。若需要显式 GC 或缓存释放，另建诊断步骤并记录前后，不能覆盖自然恢复结果。没有淘汰事件或所有者证据时仍记待验证。
4. 区分仍被 DOM／React／订阅持有的对象、引擎可复用缓存及分配器驻留；对反复增长的保留链追加有界复测。任何新增真实回归修复后重跑相关既有门槛，不能放宽原数字。

新增[完整包原生观察器](../scripts/extensions/theme-packaged-native-observe.mjs)可复用：只接受独立 `com.nanomusic.p4*` 应用，前后核验 coalition；每条命令限时，输出目录必须全新；不保存对象正文或原始地址，不启动全局栈记录。`--histories` 仅对唯一匹配历史四块树执行地址历史，不匹配时标待验证并保留完整扫描。

```bash
node scripts/extensions/theme-packaged-native-observe.mjs --host-pid QA_HOST_PID --output /absolute/new-observation
# 仅用于已经以 full 栈记录独立启动的诊断进程：
node scripts/extensions/theme-packaged-native-observe.mjs --host-pid QA_STACK_HOST_PID --output /absolute/new-stacks --histories
```

普通包和 full 包的观察器实跑均完整成功；JS 语法、格式与契约一致性检查通过。未改产品代码，未重跑此前 731 项功能测试或完整视觉／播放矩阵，不把历史结果写成本轮实测。冻结 policy SHA-256 仍为 `d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832`。

P4 正式发布验收仍待完成：完整包缓存及 JS 活堆、完整 P0／候选性能和 GPU／显存、正式 Scene／原生 UI 覆盖，以及 Windows 实机矩阵。此次只收敛原生启动分配的来源，不宣布 P4 全部通过。
