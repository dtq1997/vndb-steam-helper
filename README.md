# VNDB Steam 信息助手

在 [VNDB](https://vndb.org/) 页面极速实时显示 Steam 多区价格、折扣、史低参考、好评率与库存状态，支持跨标签秒读超大 Steam 库存及轻量自动标记 `Obtained` 与自动分类。

## 架构要点（v6.1.0）

1. **全站 VNDB ↔ Steam 静态索引（0 次 VNDB 映射请求）**：GitHub Actions 每日同步 VNDB 官方公开快照（ODbL / DbCL）并每 6 小时通过 VNDB Kana API 增量补齐最新发行，生成约 117 KB（gzip）的 `vndb_steam_index.json` 托管在 GitHub Pages，浏览全站 6.9 万部作品无需逐页查询 VNDB 映射接口。
2. **Steam 实时批量查价**：使用 `api.steampowered.com/IStoreBrowseService/GetItems/v1/` 按每批 80 款双路并发查价，取消旧版 1 年永久价格缓存。仅对未拥有商品发起实时查价，已拥有商品直接 0ms 秒显并在悬停时按需懒加载商店详情。
3. **跨标签 IndexedDB 缓存**：4 万+ Steam 库存以 `Uint32Array` 二进制缓存跨标签共享。已确认的 VNDB `Obtained` 状态持久化记录，避免反复复查 `/ulist`。
4. **史低参考**：异步复用 [game-archive](https://dtq1997.github.io/game-archive/) 每日更新的 `price_lows.json`，命中即标注 `史低` / `新史低`。

## 安装

- GreasyFork：https://greasyfork.org/zh-CN/scripts/561844-vndb-steam-%E4%BF%A1%E6%81%AF%E5%8A%A9%E6%89%8B
