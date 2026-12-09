# kerui

海外招聘情报：**LinkedIn 当索引 → 抓 ATS/官网外链 → 长期监控真相源开/关岗**。

不再逐张点卡片：搜索和详情都走页面自己的接口，10 条职位约 7 秒。

## 目录

```
bin/                 命令行入口（scrape / monitor / boards / auth）
src/                 抓取与监控逻辑
  ats/               ATS 识别、各厂商适配、开/关岗 diff
  linkedin/          会话、浏览器、LinkedIn 接口
  jobstreet/         JobStreet GraphQL 客户端 + 查询
docs/                JobStreet 交接（GraphQL 方案 / 踩坑记录）
data/raw/            原始数据（Apollo / ContactOut / 种子 / 销售大表）
test/                单元测试（node --test）
archive/             历史资料
  data-2026-12-01/   旧 boards / snapshots / imports / 派生数据
  docs-2026-12-01/   架构图 / 路线图 / 汇报 / 旧评估
  linkedin-dom-demo/ 旧版「点卡片」demo
.auth/               登录会话（不进库）
```

## 快速开始

```bash
npm install

# 1) 会话：浏览器装 Cookie-Editor，登录 linkedin.com 后导出 JSON
#    存成 .auth/linkedin-cookies.json（别提交、别贴聊天）
npm run auth:import
npm run auth:status          # 真开一次浏览器验证

# 2) 地址库：从第三方目录导入种子（CC BY 4.0，见 data/SOURCES.md）
npm run boards:import                    # 抽样 500，其中 100 个 active

# 3) 抓取（默认关键词「出海」）
npm run scrape
npm run scrape -- --keywords=出海 --location=北京市 --limit=50 --register

# 4) 监控 ATS 真相源
npm run monitor
```

`--register` 会把抓到的 ATS 外链登记进 `data/boards.json`；也可以不加，事后跑 `npm run boards:sync`。

## 两个 .auth 文件，用哪个？

| 文件 | 是什么 | 谁产生 |
|------|--------|--------|
| `.auth/linkedin-cookies.json` | 浏览器插件导出的**原始 Cookie**，源文件 | 你手工放 |
| `.auth/linkedin-storage.json` | 转成的 **Playwright storageState**，派生物 | `npm run auth:import` |

**脚本只读 `linkedin-storage.json`。** 会话过期时：重新导出 `linkedin-cookies.json` → `npm run auth:import` → `npm run auth:status`。
`cookies.json` 里的 `li_at` 是登录核心；两个文件都已在 `.gitignore` 里。

## 为什么能不走点击

用页面自己在用的两个接口（同源 `fetch`，自动带 Cookie）：

| 用途 | 接口 | 返回 |
|------|------|------|
| 搜索列表 | `jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=&location=&start=` | HTML 卡片，一次 10 条（start 按 10 递增） |
| 职位详情 | `voyager/api/jobs/jobPostings/{id}` | JSON：`applyMethod.companyApplyUrl`、`applicantTrackingSystem`、`jobState`、`description.text` 等 |

详情接口带 `csrf-token`（值取 `JSESSIONID`）。它是 LinkedIn 前端自用接口，不是公开 API，**低频使用**。

抓到的每条职位含：`jobId / title / company / location / postedAt / applicants / easyApply / applyType / applyUrl / ats / jobState / employmentType / workplaceType / description`。

## ATS 识别与监控

能从外链认出并**长期监控**的：

| ATS | 识别 | 数据来源 |
|-----|------|----------|
| Greenhouse | `*.greenhouse.io` | boards-api |
| Lever | `jobs.lever.co` | api.lever.co |
| Ashby | `jobs.ashbyhq.com` | posting-api |
| SmartRecruiters | `jobs.smartrecruiters.com` | api.smartrecruiters.com |
| Workable | `apply.workable.com` / `*.workable.com` | widget API |
| Recruitee | `*.recruitee.com` | `/api/offers` |
| Personio | `*.jobs.personio.de` | XML feed |
| Breezy | `*.breezy.hr` | `/json` |
| Workday | `*.myworkdayjobs.com` | cxs POST |

只记录、不登记监控：聚合站（猎聘 / 51job / 智联 / BOSS / Indeed / Glassdoor…）、Comeet、Teamtailor、iCIMS、公司官网。
这类会留在 report 的 `applyUrl` 里；要监控请手动 `npm run boards:add -- <看板链接>`。

### 开/关岗语义

- 第一次跑某 board：只建**基线**，不会把全部在招职位报成「新开」。
- 之后每次对比 `data/snapshots/<board>.json`：`+新开`、`-关闭`、`~标题/地点变更`。
- `data/monitor/latest.json` 是本次汇总；`events.jsonl` 是追加的事件流，便于以后接通知。

## 常用命令

```bash
npm run scrape -- --keywords=出海 --limit=50 --register
npm run boards:add -- https://job-boards.greenhouse.io/vercel --company=Vercel
npm run boards:sync
npm run monitor -- --board=greenhouse:vercel
npm run monitor -- --dry-run          # 只看不动快照
npm run monitor -- --force            # 忽略冷却，强制重试
npm run monitor -- --json
npm run monitor -- --limit=5         # 只跑前 5 个
npm run monitor -- --missing         # 只跑还没快照的（断点续跑）
npm run monitor -- --all             # 连 paused 一起跑
npm test
```

### JobStreet：GraphQL 纯 API（默认，不需要浏览器/登录）

- **不要用 Playwright/SSR 解 JobStreet**：Turnstile 会卡死；REST `/api/jobsearch` 是硬 403，也不要再用。
- 默认用 `curl_cffi`（Chrome TLS）+ GraphQL `JobSearchV7Shadow`，30 条/页，无浏览器/登录/Cookie。
- 自动探测系统代理（Clash/Surge）；kdlfps 住宅链用 `JOBSTREET_PROXY_URL=<kdlfps>` + `JOBSTREET_PROXY_CHAIN=system`。
- 浏览器/SSR/CDP 兜底已删除，只保留 GraphQL；查询改版时重新抓 `JobSearchV7Shadow`。

```bash
pnpm run jobstreet:probe                                           # 纯 API 自检
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --dry-run      # 先验证一家
pnpm run jobstreet:poll -- --sites=MY,SG --sample=10 --pages=2
```

完整交接（现状、踩坑记录、后续推进）见 [`docs/jobstreet.md`](docs/jobstreet.md)。

## 限制

- 接口未公开，字段可能变；频率保持低（默认并发 4、请求间有停顿）。**不要频繁跑**，避免账号被风控。
- 被 429 限流的 board 会记 `nextRetryAt` 冷却 6 小时，`monitor` 自动跳过（`--force` 强制重试）。
- `html` 启发式只对结构简单的看板有效，所以默认不自动登记。
- Workday 只翻到 400 条、SmartRecruiters 500 条，超出请按公司单独跑。
- 部分 Workday 站点挂在 Cloudflare 后面，Node/headless 请求会 429（浏览器指纹校验），这类 board 会进冷却，暂时只能人工看；Cloudflare 站点的处理思路见 [`docs/jobstreet.md`](docs/jobstreet.md)。
- 当前导入 500 个种子（100 active / 400 paused）；失效或响应过大的 board 会自动转 paused。
- 仅用于个人求职情报，遵守 LinkedIn 及各 ATS 的使用条款。

## 旧版

`archive/linkedin-dom-demo/` 是早期「左列表点选 → 右详情」的 DOM 版本，仅留档；调试截图等不再入库。