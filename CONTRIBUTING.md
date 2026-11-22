# Contributing to personal-newsroom (所闻)

Thanks for wanting to help. 所闻 is a local-first news app for one person, on
macOS only. This page is the short version; the long one is
[`AGENTS.md`](AGENTS.md) (settled decisions, interface rules, known pitfalls)
and [`docs/ARCHITECTURE.zh-CN.md`](docs/ARCHITECTURE.zh-CN.md). Both are in
Chinese; issues and pull requests in English or Chinese are equally welcome.

中文版见下方。

## Before you start

- **Read the settled decisions in `AGENTS.md` first.** Electron, SQLite +
  sqlite-vec, macOS only, AGPL-3.0, "keyword lists only add, never exclude",
  Google Search only to fill in details of an already-found event — these are
  decided. Open an issue before a change that would revisit one.
- For anything larger than a fix, open an issue describing what you want to
  do, so we can agree on the shape before you write it.

## Setting up

You need an Apple silicon Mac, Node.js 24.15+, and Go 1.26+.

```bash
npm ci
npm run reader:build
npm run build --workspace=@pnr/desktop
npm run start --workspace=@pnr/desktop
```

Development builds can't register background items; run an update by hand
with `npm run worker`. `npm run doctor` checks your environment without
changing anything.

## Before you open a pull request

```bash
npm run typecheck
npm run test:ci
```

`test:ci` is offline and free: no network, no model calls. If you touched the
interface (CSS, components, wording), it includes `test:layout`, which loads
the real interface at many window sizes and languages and fails on clipped,
overlapping or truncated controls. Don't skip it.

## Rules that reviews will check

- **Interface text lives only in the dictionaries**
  (`apps/renderer/src/locales/zh-CN.json` and `en.json`, same keys in both).
  `npm run test:i18n` enforces this.
- **Database migrations only append.** Released migrations in
  `packages/store/src/migrations.ts` are never edited; add `00N_name` at the end.
- **Citations stay bound.** Models may cite only source ids we registered;
  they never write URLs.
- **No key, no errors.** Every AI feature must degrade quietly when there is
  no provider.
- **Mind the cost.** Batch judgements (about 20 per call); keep the daily run
  near 15 US cents.
- **Privacy.** Don't add requests that tell a third party what someone reads:
  no network favicons, no public RSSHub instance as a default, no analytics.
  Never put API keys into exports, logs or agent tools.
- **Feed catalogue.** A new source in `catalogs/` needs a row in
  `catalogs/data/source-scores.json`, and comments carried over from
  daily-brief's `rss-catalog.ts` stay as they are.
- **Use the design tokens** in `apps/renderer/src/styles/tokens.css` and the
  top of `app.css`; no bare colours, font sizes or radii.

## Licence

By contributing you agree your contribution is licensed under
AGPL-3.0-or-later, the project's licence.

---

# 参与开发

谢谢你愿意帮忙。所闻是只给一个人用、只跑在 macOS 上的本地新闻应用。
详细规则在 [`AGENTS.md`](AGENTS.md)（已定决策、界面约定、踩过的坑）和
[`docs/ARCHITECTURE.zh-CN.md`](docs/ARCHITECTURE.zh-CN.md)。

## 开始之前

- **先读 `AGENTS.md` 里的「已定决策」。** 要改其中任何一条，请先开 issue 讨论。
- 比修 bug 大的改动，先开 issue 说明打算，商量好形状再动手。

## 环境

Apple 芯片的 Mac、Node.js 24.15 以上、Go 1.26 以上。

```bash
npm ci
npm run reader:build
npm run build --workspace=@pnr/desktop
npm run start --workspace=@pnr/desktop
```

开发版不能登记后台项目，用 `npm run worker` 手动更新；`npm run doctor` 只读地检查环境。

## 提交 PR 之前

```bash
npm run typecheck
npm run test:ci
```

`test:ci` 不联网、不花钱。改了界面（CSS、组件、文案）时它会跑 `test:layout`，
在多种窗口宽度和语言下检查控件有没有被裁掉、重叠或截断，不能跳过。

## 审查时会看的规则

- **界面文字只放在两份词典里**（`zh-CN.json`、`en.json`，键要一致），`npm run test:i18n` 会检查。
- **数据库迁移只追加**，已发布的迁移一字不改，在末尾加 `00N_xxx`。
- **引用必须绑定来源**：模型只能引用登记过的来源编号，不许自己写网址。
- **没有 key 也不报错**：每个 AI 功能都要能优雅降级。
- **注意成本**：判定批量打包（约 20 条一次），一天目标 15 美分左右。
- **隐私**：不加会把阅读兴趣告诉第三方的请求（网络 favicon、默认公共 RSSHub 实例、统计）；
  API key 永远不进导出、日志和助手工具。
- **源目录**：新增源要在 `catalogs/data/source-scores.json` 补评分行；从 daily-brief 搬来的注释原样保留。
- **只用设计 token**（`tokens.css` 和 `app.css` 顶部），不写裸颜色、字号、圆角。

## 许可证

提交贡献即表示你同意以本项目的 AGPL-3.0-or-later 授权你的贡献。
