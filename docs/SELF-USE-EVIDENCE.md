# 自用效果参考（Self-use evidence）

<!-- self-use-evidence:ledger:begin -->
## 当前账本快照

统计时点：2026-12-29T18:02:03+08:00。对应版本：v0.15.0。数据源：`.dshwolf/token-ledger.json`。

| 指标 | 数值 |
| --- | --- |
| 会话数（lifetime.total_sessions） | 1 |
| 实测 token（sessions[].measured_tokens 合计） | 264,203 |
| 注入 token（lifetime.injected_tokens） | 0（占实测 0.00%） |
| 节省 token（lifetime.saved_tokens，估算净值） | 0 |
| 净节省（节省 − 注入） | 0 |
| 注入构成 | — |
| 节省构成 | — |

口径见文末「口径与局限」。

### 数据检查

- 无数据检查警告。
<!-- self-use-evidence:ledger:end -->

## 如何生成

在仓库根目录运行（`--version` 使用开发者预期的发版版本号，必填）：

```bash
npm run evidence -- --version v0.15.0
```

脚本（`scripts/self-use-evidence.mjs`）只读取工作区的 `.dshwolf/token-ledger.json`，把当前账本统计更新到顶部 `self-use-evidence:ledger` 块；不会改动下方的历史归档。`--dry-run` 只打印，`--dir`/`--out` 可指定工作区或输出文件。发布前运行一次（见 [RELEASING.md](RELEASING.md)），把改动随 release commit 提交。`.dshwolf/` 是本地大脑、不入库；CI 不运行这个脚本。

## 口径与局限

- 数据源：`.dshwolf/token-ledger.json`。会话数 = `lifetime.total_sessions`；实测 token = `sessions[].measured_tokens` 合计（每会话最新快照，不是累计消费）；注入 token = `lifetime.injected_tokens`；节省 token = `lifetime.saved_tokens`；净节省 = 节省 − 注入。
- 注入按来源拆分（session_digest、anatomy_hint、instruction_reinjection、self_read_governance 等）；节省按来源拆分（duplicate_read_denied、bash_output_governor）。
- `saved_tokens` 是 openwolf 自己的估算净值：重复读 `deny` 的节省 = 被避免的整文件读取 token − 拒绝理由 token；bash 输出压缩 = 压缩前后 token 差；`warn` 模式只增加提示，不计节省。它不包含 dsh-token-optimizer 的压缩/召回收益。
- 当前实际运行环境使用 dsh-token-optimizer（TO）时，bash 输出由 TO 控制；openwolf 的 `bash_output_governor` 不会产生节省，TO 的压缩/召回收益也不进入本账本。因此这种环境下 `saved_tokens` 主要只来自重复读 `deny`。
- 新旧口径不可直接比较：旧代理口径把每个触及文件按整文件读取成本计（按路径去重，但包含首次读和切片读），且不扣拒绝理由；新口径只计重复读 `deny` 与 openwolf 自己的 bash 压缩，并扣除拒绝理由 token。一般新口径更小；同一文件被反复 `deny` 时新口径可能超过旧口径。新口径是 lifetime 累计，旧口径依赖留存的 hook 文件。
- 账本按会话累计，保留最近 500 行；lifetime 是真实累计。每次统计时点不同，数字会变化。按轮增量另见 `.dshwolf/ledger/*.jsonl`（本地，不入库）。
- 历史快照（旧代理口径）压缩归档在文末，不与新口径混用。

## 历史快照（旧代理口径，已归档）

旧口径把“触及文件的整文件读取成本”当作节省代理值，不是精确节省量；明细已压缩为下表。

| 检查日期 | 对应版本 | 统计会话 | 实测 token | 注入 token | 覆盖 token | 节省/注入 token |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2026-12-28 | v0.15.0 | 36 | 7,805,220 | 61,891 | 280,880 | 180,622 / 61,891 |
| 2026-12-25 | v0.12.2 | 23 | 3,928,417 | 19,069 | 206,649 | 84,507 / 19,069 |

旧口径说明：覆盖 token = anatomy 索引全文 token 之和；节省/注入 token = 触及的去重文件整文件读取成本 / 注入 token。整文件读取成本是“若整文件读”的代理值，切片读实际 token 未记录；hook 会话文件会被清理，只代表统计时点留存的记录。旧快照中的“理论整仓上限”只作量级参考，不作为收益结论。
