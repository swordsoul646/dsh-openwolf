# 自用效果参考（Self-use evidence）

<!-- self-use-evidence:summary:begin -->
| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 覆盖 token | 节省/注入 token |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2026-12-29 | v0.15.0 | 37 | 8,085,846 | 67,495 | 283,109 | 193,146 / 67,495 |
| 2026-12-25 | v0.12.2 | 23 | 3,928,417 | 19,069 | 206,649 | 84,507 / 19,069 |
<!-- self-use-evidence:summary:end -->

## 快照历史

<!-- self-use-evidence:begin v0.15.0 -->
## v0.15.0 — 2026-12-29

统计时点：2026-12-29T17:38:15+08:00。数据源：`.dshwolf/token-ledger.json`、`.dshwolf/anatomy-index.json`、`.dshwolf/hooks/sessions/`。

### 账本

| 指标 | 数值 |
| --- | --- |
| 会话数（lifetime.total_sessions） | 37 |
| 实测 token（harness token meter） | 8,085,846 |
| dsh-openwolf 注入 token | 67,495（占实测 0.83%） |
| 每会话平均 | 实测约 218.5k；注入约 1,824 |
| 索引覆盖 | 103 个文件 / 21,740 行 / 全文约 283,109 token |
| 注入构成 | 会话摘要 27,099（40.1%）、anatomy 提示 24,037（35.6%）、指令重注入 15,949（23.6%）、自读治理 410（0.6%） |

### 读取行为

- 20 个留存会话有读取记录；共 460 次读取：**382 次切片读（ranged），78 次全文读**。
- 触及 84 个不同文件；若全部按整文件读取，成本为 **193,146 token**（约 193.1k）。这是“被替代的整文件读取成本”，不是精确的节省量。
- 量级速记：约 67.5k 注入 token，对应约 193.1k 的整文件读取需求由按需切片替代（口径见「口径与局限」）。

### 备注

- 理论整仓上限（仅量级参考）：37 × (283,109 − 1,824) ≈ 10.41M token。
- 无数据检查警告。
<!-- self-use-evidence:end v0.15.0 -->

<!-- self-use-evidence:begin v0.12.2 -->
## v0.12.2 — 2026-12-25

维护 dsh-openwolf 自身。统计时点：2026-12-25 22:47（Asia/Shanghai）。数据来自当时工作区
`.dshwolf/token-ledger.json`、`.dshwolf/anatomy-index.json` 与
`.dshwolf/hooks/sessions/` 的实时快照。

### 账本

| 指标 | 数值 |
| --- | --- |
| 有实测记录的会话 | 23 |
| 实测 token（harness token meter） | 3,928,417 |
| dsh-openwolf 注入 token | 19,069（占实测 0.49%） |
| 每会话平均 | 实测约 170.8k；注入约 829 |
| 索引覆盖 | 71 个文件 / 17,462 行 / 全文约 206,649 token |
| 注入构成 | 会话摘要 12,140（63.7%）、指令重注入 5,519（28.9%）、anatomy 提示 1,410（7.4%） |

### 读取行为

- 当时留存的 7 个会话 hook 共记录 44 次文件读取：**35 次切片读（ranged），9 次全文读**。
- 这些会话触及 20 个不同文件；若全部按整文件读取，成本为 **84,507 token**（约 83K）。
- 口径速记：**约 19K 额外注入 token，对应约 83–85K 的整文件读取需求由按需切片替代。**
  切片读实际用了多少 token 未被 hook 记录，因此 84,507 是“被替代的整文件读取成本”，
  不是精确的节省量。

### 备注

- 统计时发现 `lifetime.total_sessions` 因计数 bug 显示为 8、而 `sessions` 数组已有
  23 行；该快照的会话数按行数计，bug 已修复。
- 当时索引全文约 206,649 token；理论整仓上限 23 × (206,649 − 829) ≈ 4.71M token
  只作量级参考。
- 本次快照在脚本加入前手工记录；后续快照由 `npm run evidence -- --version vX.Y.Z` 生成。
<!-- self-use-evidence:end v0.12.2 -->

## 如何生成

在仓库根目录运行（`--version` 使用开发者预期的发版版本号，必填）：

```bash
npm run evidence -- --version v0.15.0
```

脚本（`scripts/self-use-evidence.mjs`）读取工作区的 `.dshwolf/token-ledger.json`、
`.dshwolf/anatomy-index.json` 与 `.dshwolf/hooks/sessions/*.json`，更新顶部速览表和
`## 快照历史` 里的对应明细。同版本重跑会替换对应的行和明细，新版本插到最前面；
`--dry-run` 只打印不写入。可选参数：`--dir <workspace>`、`--out <file>`。

发布前运行一次（见 [RELEASING.md](RELEASING.md)），把改动随 release commit 提交。
`.dshwolf/` 是本地大脑、不入库；CI 不运行这个脚本。

## 口径与局限

- 账本现在也会记录 `saved_tokens` / `saved_by_source`（重复读 `deny` 与 bash 输出压缩，估算净值），并按轮追加到 `.dshwolf/ledger/<session>.jsonl`；但本快照的“节省/注入”列仍使用下面的整文件读取成本代理口径，不直接采用 `saved_tokens`。
- 速览表列：检查日期 = 运行日期；对应版本 = 开发者预期的发版版本号；统计会话 =
  `lifetime.total_sessions`；实测 token = `sessions[].measured_tokens` 求和；注入 token =
  `sessions[].injected_tokens` 求和；覆盖 token = anatomy 索引全文 token 之和；
  节省/注入 token = 触及的去重文件整文件读取成本 / 注入 token。
- 读取行为：`files_read` 的 `count` 是读取次数，`ranged` 是切片读次数；整文件读 =
  `count - ranged`。整文件读取成本是“若整文件读”的成本，不是精确的节省量（切片读实际
  token 未记录）；hook 会话文件会被清理，只代表统计时点留存的记录。
- 理论整仓上限 = 会话数 × (索引全文 token − 平均每会话注入)，假设每个会话通读整仓，
  只作量级参考，不作为收益结论。
- 快照是统计时点的实时数据；账本与 hook 是活文件，重跑会得到更大的累计值。
