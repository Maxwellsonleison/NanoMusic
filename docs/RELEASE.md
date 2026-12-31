# NanoMusic 版本与发行管理

NanoMusic 使用统一的 SemVer 版本号（`MAJOR.MINOR.PATCH`）与固定的应用标识 `com.nanomusic.player`，确保所有平台的安装包可直接覆盖升级并保留本地音乐库与用户设置。

## 版本单一数据源

以下 5 个文件始终保持同步，由 `scripts/release.mjs` 统一维护与校验：

- `package.json` (`version`)
- `src-tauri/tauri.conf.json` (`version`)
- `src-tauri/Cargo.toml` (`[package].version`)
- `src-tauri/Cargo.lock`（`nanomusic` 根包版本）
- `src-tauri/tauri.android.conf.json` (`bundle.android.versionCode = major * 10000 + minor * 100 + patch`)

常用命令：

```bash
# 校验全部版本号与 Android versionCode 是否一致
npm run version:check

# 升级版本号（支持 patch / minor / major / 明确版本号如 0.3.0）
npm run version:bump -- patch
```

## 本机 macOS 一键编译并覆盖升级

```bash
npm run mac:install
```

该命令会依次执行：
1. `npm run build:mac`（生产构建，关闭 Scene 诊断宏，启用 `--locked --no-default-features`）
2. `scripts/verify-macos-bundle.mjs`（架构与签名校验）
3. 优雅退出正在运行的 NanoMusic，使用 `ditto` 原子替换 `/Applications/NanoMusic.app`（保留 `~/Library/Application Support/com.nanomusic.player` 数据，失败自动回滚）
4. 二次校验已安装的 `/Applications/NanoMusic.app`

## 发行与在线更新流程

1. 升级版本并更新 `CHANGELOG.md`：
   ```bash
   npm run version:bump -- 0.2.1
   git commit -am "chore(release): bump version to 0.2.1"
   git tag v0.2.1
   git push origin main --tags
   ```
2. 推送 `v*.*.*` 标签后，`.github/workflows/release.yml` 自动执行：
   - 校验标签与仓库版本号一致；
   - 构建 macOS Apple Silicon / Intel（`.app.tar.gz` + `.dmg`）与 Windows x64（`-setup.exe` NSIS 安装包）；
   - 生成 `SHA256SUMS.txt` 与 `latest.json` 更新清单并发布到 GitHub Releases。
3. **升级方式**：
   - **应用内在线更新**：应用启动时自动静默嗅探 `latest.json`（每 6 小时节流，离线不打扰），也可在「设置 → 关于 NanoMusic」或 macOS 菜单栏「检查更新…」中手动触发。下载完成后自动校验 SHA-256，macOS 自动替换 `.app` 并重启，Windows 启动 NSIS 安装包原地覆盖升级。
   - **直接安装包升级**：直接打开新版 `.dmg` 拖入 `/Applications`、运行 Windows `-setup.exe` 或安装新版 `.apk`，均基于固定 `com.nanomusic.player` 标识原地升级。
