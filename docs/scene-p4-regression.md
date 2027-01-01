# P4 场景渲染回归

从仓库根目录执行。需要 Python 3.10 或更新版本、Pillow、Tauri 桌面开发环境，以及可由场景解析器加载的 FoliageSway 和 WaterRipple 内置效果。GPU 组共用开发服务器端口，依次运行。

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --lib scene_tex:: -- visuals::
bun run test:scene
bun run test:scene:p0
bun run test:scene:p1
bun run test:scene:p2
bun run test:scene:p3
bun run test:scene:p4
```

## 原版测量

在 Wallpaper Engine 2.9.74 的 1280 × 720 独立预览窗口中，给每个 256 × 256 的图层放置同样的 56 × 56 白色方块。关闭运动速度，按灰度大于 127 的区域测量四条边，右边界和下边界取不含端点的坐标。回归脚本保留边界读数，使用自行生成的图案和脚本。

| 测试包 | 比较项目 | 原版读数 |
| --- | --- | --- |
| masks | 省略遮罩、全白遮罩、全黑遮罩和强度为零 | 省略与全白等效。树叶向上移动 4 像素，水波向左上各移动 15 像素。其余两列保持原位。 |
| clamp | 上半区遮罩、三个摆动相位和分区法线图 | 法线图在 UV 超界时延伸边缘。第三个水波方块的左上角为 (115, 115)。 |
| repeat | 仅清除分区法线图的 TEXI 标志 0x02 | 纹理在 UV 超界时重复平铺。同一方块的左上角变为 (100, 115)。 |
| hover | 带可选属性判断的悬停缩放 | 指定三组悬停初始值和一组未悬停对照，宽度依次为 28、84、112、56 像素。实际进入和离开事件另由单元测试驱动。 |

每轮共 28 个方块，检查主渲染路径的第 0 秒、第 2 秒、重置至第 0 秒，以及兼容路径的第 0 秒和第 2 秒。合计 560 个边界测点，每条边允许相差 1 像素。

## 适用范围

- 图层和遮罩保留原来的采样方向。运动计算采用左上角为原点的坐标，噪声与法线采样及最终位移再转换回渲染缓冲区坐标。主路径仅转换匹配的着色器对，跳过 Puppet 图集及透视分支。
- 未启用遮罩时，按全强度处理。显式启用遮罩却缺图，或水波缺少法线时，仍会报告资源问题。
- 仅在使用这两种效果且缺少纹理寻址信息时刷新旧场景清单。转换出的像素内容不变。
- 悬停脚本可读取内置的 `undefined`。同名局部和模块变量优先，其他未知标识符仍会被拒绝。

用 `bun run test:scene:p4 --out <空目录>` 保留生成的场景和截图。查看 `capture/_index/batch1_index.json` 检查抓帧状态。用 `python scripts/scene-render-p4.py --verify <目录>/capture` 可重复计算边界偏差。
