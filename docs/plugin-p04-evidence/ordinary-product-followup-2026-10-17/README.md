# 普通发布参考构建及设置障碍

候选普通 `.app` 已在前轮固定，SHA-256 `35c6c231cb0912e70686288fec5f96f08d7185c11ec405e4d1f0d7bb978e0e6a`，180 个产品模块，无 src/dev 入口／别名、无 devtools、无额外功能／故障探针。保留产品原有但未调用的休眠诊断钩子。原始构建及冻结性能规程见相邻 `ordinary-product-2026-10-17/`。

本轮另用插件前完整版本 `998d5c623a20eeeeaacdf562d3dc7f7bd9baba3e`、同工具链构建参考 `.app`，签名检查通过。10 个核心／构建依赖实际版本与该版本原 Bun lock 一致（React19.2.7、Three0.185.1、Vite8.1.5等）；使用原 Cargo.lock、`--locked --no-default-features`，实际产品模块图无 src/dev。共享当前 Bun 安装时记录实际 lock SHA 和原 lock SHA，不捏造不存在的 package-lock.json。参考源码可从本地 Git archive 恢复，归档字节哈希另存；完整构建配置、构建器源、日志、模块图、二进制及前端逐文件 SHA 在 attempt3。

这是**完整版本参考**，不是只差插件代码的隔离对照；后续差异不能全归为插件成本。首次构建器误用不存在的 package-lock、第二次 Vite 在 `/tmp` 与 `/private/tmp` 产生路径别名错误均保留。修订构建器使用实际 Bun lock 及规范路径后成功；都未产生性能结果。

普通候选已实际启动、通过原生目录对话框导入同一自有两媒体，语言为 English。但质量选择菜单在 UI 工具出现状态冲突后，多次 AX 读取超时。两份独立宿主栈采样均保存，第一份显示 WebKit popup→AppKit 系统菜单事件循环；进程存活、CPU低，系统未锁定，不能据此断言崩溃、产品死锁或确定责任归属。只结束本测试 identifier 自己的进程并用同一二进制重开；重复到达相同菜单障碍。还尝试原生键盘及 AX 菜单项动作，未核实 High Quality 生效。媒体导入成功、设置操作和超时发生在计量前。

曾考虑对停止的隔离仓库写采样配置，核对源码后确认偏好位于 WK IndexedDB，**没有离线改写、复制别的 QA 数据或注入 JS**。候选启动清除了 Malloc／DYLD／QA 环境。`candidate-setup/` 保存原始运行与重开身份，主窗口 PID 的诊断不能被充作 WebContent 性能数据。普通参考尚未启动测量。

**本轮没有有效正式性能样本**。未开始安静计量窗口，未运行 xctrace；工具模板及帮助只是准备材料。帧／回调 P95、CPU、GPU／显存仍待验证，未将系统呈现帧或 GPU RSS冒充冻结指标。需要先解决或由可用的正常交互完成质量及配置核对，再按原规程执行 reference无插件／candidate无插件／candidate三槽 × wave/spatial/earth；功能／故障 QA 与性能分开，不增加画质降档或新阈值。Windows 仍待验证，P4 未关闭，P5未启动。
