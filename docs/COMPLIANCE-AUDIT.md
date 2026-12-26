# 合规审计说明：OpenWolf 相似度检查

- 日期：2026-12-26
- 审计对象：本仓库 `src/`、`bin/` 与 `openwolf@2.5.3` 的 npm 包（含源码、模板）
- 基准：npm registry 下载的 `openwolf-2.5.3.tgz`
- 结论性质：代码相似度审计，不构成法律意见

## 背景与责任归属

本仓库 fork 自 [`hawk2048/dsh-openwolf`](https://github.com/hawk2048/dsh-openwolf)（MIT）。
上游 README 曾声明其实现为“从零实现（MIT，不含 AGPL 参考项目的任何代码）”，但本次
审计发现该声明与事实不符：上游提交 `08a7531`（v0.2，2026-08-15）包含两处与
[OpenWolf](https://github.com/cytostack/openwolf)（AGPL-3.0）逐字相同的片段。
本 fork 在合规自查中主动发现了这两处继承问题，并在 0.12.3 中重写移除。

本 fork 在 0.11 / 2.5.3 对齐中新增的代码也是本次审计对象；除共享数据格式中的
字段名外，未发现与 OpenWolf 的长段逐字复制。

## 方法

1. 下载并解压 `openwolf@2.5.3` tarball。
2. 对本仓库 `src/`、`bin/` 与 OpenWolf 的 `dist/`、`src/templates/` 做
   token 级比对：统一去除注释、拆分为标识符/字符串/运算符 token，查找最长的
   连续公共 token 块（窗口 8 token，向两侧扩展）。
3. 额外比对归一化后的行、长度 ≥14 的字符串字面量，并检查
   `package.json` 依赖与第三方模板。

## 发现

| # | 本仓库位置 | OpenWolf 位置 | 最长公共块 | 来源提交 |
|---|---|---|---|---|
| 1 | `src/digest.ts` 的 `extractSection` | `dist/hooks/session-start.js`（及 `dist/hooks/shared.js` 同内容） | 27 token，含相同 JSDoc | `08a7531`（上游 hawk2048，2026-08-15） |
| 2 | `src/index.ts` 的 `fileIsFresh` 条件 | `src/templates/opencode-plugin/pre-read.ts` 的新鲜度判断 | 50 token | `08a7531`（上游 hawk2048，2026-08-15） |

其余重合：

- 最长公共 token 块均 ≤30 token，属于 session 状态字段名、正则字符类转义、
  循环等通用表达；
- 长度 ≥14 的字符串字面量重合 8 条，均为 `git HEAD moved`、
  `reinjectionInterval` 一类通用短语；
- `package.json` 无 `openwolf` 依赖；未发现搬运的模板文件或测试。

## 处置

- 0.12.3 重写了上述两处代码并更换注释，行为保持不变（现有 digest 与
  read-tracking 测试覆盖）。
- 重写后重新扫描，两处不再出现连续公共 token 块（最长块低于 18 token），
  没有新增的长段逐字块。
- 项目保持 MIT 许可；上游 MIT 归属记录在 `LICENSE` 与 `NOTICE`。

## 局限

token/行级的自动比对只能发现逐字或近逐字复制，不能证明创作过程“从未读过”
OpenWolf 源码。后续同步 OpenWolf 功能时，建议以公开文档、行为规格或黑盒测试
为依据，避免直接照抄源码；若需复用其代码，应按 AGPL-3.0 履行义务或取得许可。
