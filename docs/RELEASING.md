# 发布（npm，trusted publishing 直接发布）

推 tag 后 workflow 自动构建、测试、`npm publish` 并创建 GitHub Release。
npm 侧不需要任何 token：认证走 GitHub Actions OIDC（npm trusted publishing），
provenance 自动生成。

## 日常发版

1. 改 `package.json` 的 `version`、`CHANGELOG.md`，并新增
   `docs/release-notes/v<version>.md`（会作为 GitHub Release 的说明正文）；运行
   `npm run evidence -- --version v<version>` 更新 `docs/SELF-USE-EVIDENCE.md` 的自用快照
   （`--version` 用开发者预期的发版版本号）。把全部改动提交到 master（提交信息：
   `chore: release <version> - <一句话说明>`）。
2. 打 tag 并推送（annotated tag，与历史一致）：

   ```bash
   git tag -a v0.12.0 -m "v0.12.0"
   git push origin master
   git push origin v0.12.0
   ```

3. 推 tag 后 `.github/workflows/release.yml` 自动执行：
   - 校验 tag 与 `package.json` 版本一致，且 tag 所在提交在 `origin/master` 上；
   - 校验 `docs/release-notes/v<version>.md` 存在且非空（缺失会在 npm publish 之前失败）；
   - `pnpm install --frozen-lockfile` → `pnpm typecheck` → 单测/集成测试 → 构建 → tarball 内容检查；
   - `npm publish`（OIDC trusted publishing）。版本号含 `-`（如 `0.12.0-rc.1`）发到 `rc` dist-tag，否则发到 `latest`；
   - 创建 GitHub Release：说明正文读取 `docs/release-notes/v<version>.md`，预发布版本自动标 prerelease。
4. 在仓库 Actions 的 Release 运行里确认结果，再看 npm 包页面。

## 首次配置（每个包一次）

npmjs.com → 进入包 → **Settings** → **Trusted publishing** → **GitHub Actions**：

| 字段 | 值 |
| --- | --- |
| Organization or user | `swordsoul646` |
| Repository | `dsh-openwolf` |
| Workflow filename | `release.yml`（只写文件名，含 `.yml`） |
| Environment name | 留空 |
| Allowed actions | 勾 `npm publish`（`npm stage publish` 默认也允许） |

注意：

- 新配置必须在 **2 天内完成一次成功的 OIDC 操作**（推一个 tag 让它发布一次），否则配置失效，需要删除重建；
  已有连接不能编辑，只能删掉重建。
- 配置保存时 npm 不会校验字段是否写对，写错只会在发布时才报错；字段大小写必须完全一致。
- `package.json` 的 `repository.url` 必须与 GitHub 仓库一致（当前已一致）。
- 配置好之后建议在 **Settings → Publishing access** 选择
  “Require two-factor authentication and disallow tokens”。

## 关于 token（不需要）

- **trusted publishing 不需要申请 token**，也没有 `NPM_TOKEN` secret 可配。
- classic token 已于 2025-12-09 全部吊销。
- granular access token（GAT）仍可在 npmjs.com → **Access Tokens** → **Generate New Token**
  → *Granular Access Token* 创建（选包、权限、有效期，可选是否绕过 2FA），但
  **绕过 2FA 的直接发布 token 将于 2027-02-28 被 npm 自动过期**（官方公告），
  不建议再走 token 路线。若确实要用 token：放进 GitHub Secret `NPM_TOKEN`，在
  publish 步骤设 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` —— 注意这会绕过 OIDC，
  且不要把 `registry-url` 和 token 混用。
- 带 stage-only 权限的 GAT 只能用于 `npm stage publish`，本流程用不到。

## 注意事项

- **不要**在 workflow 里设置 `NPM_TOKEN` / `NODE_AUTH_TOKEN`，也**不要**给
  `actions/setup-node` 加 `registry-url`：它会写入
  `//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}`，空占位符会让 npm 跳过
  OIDC 交换，直接报 `ENEEDAUTH`。
- workflow 的 `id-token: write` 是 OIDC 必需权限；`contents: write` 仅用于创建 GitHub Release。
- 要求 npm CLI ≥ 11.5.1、Node ≥ 22.14。workflow 使用 Node 24，并 `npm install -g npm@11`
  确保 npm 版本足够新。
- 想改成“先 stage、再由你 2FA 批准”：trusted publisher 里取消勾选 `npm publish`
  （只保留 stage），workflow 最后一步改成 `npm stage publish` 并去掉 GitHub Release 步骤；
  详见 docs 里旧版本说明或 npm 官方 staged publishing 文档。
