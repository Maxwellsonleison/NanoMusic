# 旧替换模型下中断的图片边界实验

2026-10-15。用户改变架构方向后停止，只保留历史范围，不计共存验收。unique64 与 encoded64 各三轮、每轮64次已提交选择，CachedImage 最高采样255，分配区32块；这不是引擎硬上限。合法 layers32 包试运行失败1次、PREPARE_FAILED，64句柄上限待查；side4096 未运行。+4字节资源边界拒绝已确认；首轮硬链接副本先遭拒的日志保留，随后独立副本重跑。

原生采样和自然等待、footprint分类、过程监测及UI汇总保留。生成图片不重复提交，复现用 scripts/extensions/generate-cache-boundary-fixtures.py（encoded-fixture 使用 --encoded-load），逐素材摘要和包声明在子目录中。未完成／失败不计通过，Windows待验证、P5未启动。
