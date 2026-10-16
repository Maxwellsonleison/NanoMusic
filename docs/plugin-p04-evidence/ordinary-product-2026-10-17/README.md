# 普通发布候选构建：性能尚未测量

使用普通 index.html／main.tsx，`--locked --no-default-features`，没有 tauri/devtools、QA 入口或 core IPC 包装；不增加 QA 窗口权限。原产品休眠 Scene 诊断函数保持且不调用。实际模块图 180 项，无 src/dev；配置、所有嵌入资源哈希、签名校验和二进制哈希见 `manifest.json`。该构建对应 `c408fa507f4b19fea0f093ebcf00b8a7b0c07e53`，产品代码包含单资源句柄释放修复。

本机锁定时只完成构建，没有启动普通应用或执行 Instruments 性能采样。模板与选项查询成功不等于记录权限或指标可用。`protocol-before-measurement.json` 固定后续普通基线／候选、原最小混合包、三主题三轮及冻结 policy；需先验证修复后合法负载及实际用户路径，使候选稳定。基线尚未构建。

功能／故障探针、原生内存诊断与正式性能分开。CPU／GPU／精确显存、OS 呈现及原回调指标分别标记；不能用呈现帧替换回调指标、用 GPU RSS 替代 VRAM，或将缺指标写成通过。无并行构建／夹具生成／其他测试干扰测量。原阈值、画质与播放行为不变。

当前：正式无探针性能待验证，Windows 待验证，P4 发布未通过，P5／商店／自动更新未开始。
