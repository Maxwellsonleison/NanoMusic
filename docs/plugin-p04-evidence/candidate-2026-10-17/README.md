# P4 可恢复候选固定

2026-10-17。源码／配置候选为 `5ab54b178fc2f6de2bdb7163321dc25a2b162084`，本地分支 `codex/p4-candidate-20261017`，恢复标签 `codex/p4-candidate-20261017-base`。这保存了此前未跟踪的实现、测试、文档和全部历史原始证据。作者仅本次提交使用 `Codex <codex@localhost>`，未修改全局 Git 身份，未推送。

`candidate-lock.json` 绑定 Git commit／tree、492 个非 docs 源码／配置文件 SHA-256、锁文件、实际安装依赖版本和工具链、冻结 policy／长测 plan，以及完整夹具的逐文件清单。旧证据原字节保留，日志空白不格式化。此文件不能自行包含自己的提交哈希；其归档提交另用 `codex/p4-candidate-20261017-frozen` 标签绑定。

`fixtures.tar.gz` 保存本次实际生成的一小时自有音频／歌词、120 秒歌曲／背景视频、网页、真实 PKG Scene 及格式 2 两版本包。相同内容以 tar hardlink 去重，恢复后各路径必须逐项匹配 `fixture-inventory.json`；不依赖 AVFoundation 下次重新封装产生相同字节。源视频、生成器及项目锁文件已在源码提交内。

恢复源码时在新的目录运行，例如：

```sh
git worktree add --detach /absolute/new-review-checkout codex/p4-candidate-20261017-frozen
```

不执行 reset／clean 覆盖当前工作区。将该提交里的夹具解压到新的绝对路径，校验全部 inventory 项后再运行 `theme-native-coexistence.mjs --soak`。每个实际 QA 包继续记录二进制、前端、签名及临时配置；数字身份长测的原始阶段和 Inspector 诊断分别保存。

实际启动发现直接 tar 恢复保留了归档硬链接，主题检查器正确拒绝。原字节校验及前两次启动失败记录保留；没有修改产品拒绝策略。正确恢复方式是使用后续 QA 提交中的 `scripts/extensions/restore-candidate-fixtures.py --archive ABS_ARCHIVE --inventory ABS_INVENTORY --output NEW_ABS_DIRECTORY`：按归档内容写入独立普通文件，逐项核验 SHA 和 `st_nlink == 1`。物化恢复后的包已通过真实 Rust＋前端检查。QA 错误输出另已改为保留结构化原生错误，便于失败定位；这些是单独提交，候选产品源码不变。

固定版本不是 P4 已通过。32 MiB／4 MiB 每轮仅属于 Rust/UI 宿主门槛。WebContent／GPU、缓存上界、真实用户矩阵和正式无探针性能须按各自证据判定；Windows 未实测仍待验证，P5／商店／自动更新未启动。
