# JobStreet 采集交接（2026-12）

> 给下一个接手的 AI / 人：先读这份，不要重复我们已经踩过的坑。
> 旧的 Cloudflare/Playwright 踩坑文档已删除，内容合并进本文。

## 0. 三句话结论

1. **不要再用 Playwright / patchright / SSR 去解 JobStreet 的 Cloudflare。** 实测会被 Turnstile 卡死（60s 不放行），换 profile、headed、持久化都没用。
2. **不要再用 REST `/api/jobsearch/v5/search`。** 当前出口 IP 是硬 403，浏览器登录、`cf_clearance`、同源 fetch 都无效。
3. **用 GraphQL `JobSearchV7Shadow` + `curl_cffi(impersonate="chrome")`。** 默认 `pnpm run jobstreet:poll` 就是这条路，不需要浏览器、登录、Cookie。

---

## 1. 现状

| 项目 | 状态 |
|---|---|
| 默认采集方式 | GraphQL 纯 API（`src/jobstreet/graphql-client.mjs` + `scripts/jobstreet_graphql.py`） |
| 浏览器依赖 | **无**（纯 GraphQL；Playwright/SSR/Chrome 代码已删除） |
| 登录/Cookie | **不需要** |
| 出口 | 自动探测系统代理（Clash/Nexitally）；本机当前是 `127.0.0.1:7897` |
| 住宅代理链 | `JOBSTREET_PROXY_URL=<kdlfps>` + `JOBSTREET_PROXY_CHAIN=system`，先经 Clash SG-01 再连 kdlfps |
| 速度 | 系统代理约 2s/家；kdlfps 住宅链约 6–30s/家（住宅池轮换，偶发超时重试） |
| 覆盖 | 6 个国家站：MY / SG / ID / PH / TH / HK |
| 当前样例 | 5 家测试企业（Lenovo 10、TikTok 19，其余 0）→ 29 岗 |
| Excel | `data/clean/海外在招线索_交付版.xlsx` 已导出 5142 岗 / 289 家（含其他渠道） |
| 测试 | `npm test` 52 项全过 |

---

## 2. 架构

```text
bin/poll-jobstreet.mjs
  ├─ 默认（GraphQL）
  │    └─ src/jobstreet/graphql-client.mjs
  │         └─ scripts/jobstreet_graphql.py  (stdin/stdout JSONL)
  │              └─ curl_cffi impersonate=chrome
  │                   └─ POST https://my.jobstreet.com/graphql
  │                        query JobSearchV7Shadow
  │
  └─ 可选代理链（kdlfps 白名单场景）
       └─ 桥内 127.0.0.1 relay
            └─ Clash 127.0.0.1:7897（DOMAIN-SUFFIX,kdlfps.com → SG-01）
                 └─ kdlfps 住宅出口
```

### GraphQL 请求要点

- 端点：`https://my.jobstreet.com/graphql`
- operation：`JobSearchV7Shadow`
- 查询文件：[`src/jobstreet/jobsearch-v7.graphql`](../src/jobstreet/jobsearch-v7.graphql)
- 变量模板：[`src/jobstreet/jobsearch-v7.variables.json`](../src/jobstreet/jobsearch-v7.variables.json)
- 关键变量：`country` / `locale` / `params.searchIntent.text` / `params.responseConfig.page|pageSize`
- 结果字段：`id`、`title`、`advertiser.name`、`location.displayName.text`、`listedAt.dateTimeUtc`
- 分页：`pageSize` 最大实测 100；默认 30
- 不需要 Cookie、`cf_clearance`、登录态

---

## 3. 走过的弯路（不要重复）

| 尝试 | 结果 |
|---|---|
| Playwright（rebrowser）直接 launch 真 Chrome，headed | 卡 `Just a moment...`，48s 不放行 |
| patchright + persistent profile + headed | 卡 `Just a moment...`，60s 不放行 |
| 普通 Chrome（不经过 Playwright）启动 | 能过；说明问题在「启动即接管 CDP」，不是 IP |
| 浏览器里 `fetch('/api/jobsearch/v5/search')` | 已登录、已过验证、同源，仍 **403**；这是 WAF 硬拦，不是登录问题 |
| plain `curl` / `requests` 打 `/graphql` | `Just a moment...` / `ctype managed`；TLS 指纹不对 |
| `curl_cffi impersonate="chrome"` 打 `/graphql` | **200**，30 job，无 Cookie —— 当前方案 |
| 浏览器 SSR `/jobs?keywords=` | 能出数据，但慢、依赖 GUI；已删除，只保留 GraphQL |
| kdlfps 直连（CN 出口） | `456 CN Client Forbidden`；kdlfps 明确拒绝 CN 客户端 |
| kdlfps 经 Clash SG-01 → kdlfps | **200**；这就是 `JOBSTREET_PROXY_CHAIN=system` |

> 结论：JobStreet 的问题不是「Playwright 指纹不够隐蔽」，而是**启动方式 + REST 路径被 WAF 单独拦**。换 GraphQL 后不需要再和 Turnstile 纠缠。

---

## 4. 怎么用

```bash
# 纯 API 自检（最重要，先跑这个）
pnpm run jobstreet:probe
# {"status":200,...,"proxy":"...","exit_ip":"..."}

# 小样本，不写文件
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --dry-run

# 正式跑 5 家
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --force

# 每家翻 2 页 / 每页 100 条
pnpm run jobstreet:poll -- --sites=MY,SG --pages=2 --page-size=100

# 只跑指定企业
pnpm run jobstreet:poll -- --ids=ACC-00502 --sites=MY --dry-run


```

参数（只保留这些，旧的 `--mode=...` 已删除）：

| 参数 | 说明 |
|---|---|
| `--sites=MY,SG` | 国家站，支持 MY/SG/ID/PH/TH/HK |
| `--ids=ACC-...` | 指定企业 |
| `--sample=N` / `--target-total=N` | 样本 / 总量 |
| `--pages=N` | 每站翻页数，默认 1 |
| `--page-size=N` | 每页条数，默认 30，最大 100 |
| `--dry-run` | 不写 JSON/Excel，只打印 |
| `--force` | 忽略 7 天冷却 |

---

## 5. 配置（`.env`，不要提交）

```bash
# 可选：代理。默认自动探测系统代理（Clash/Nexitally）。
# kdlfps 这类白名单只允许 SG 固定 IP 的住宅代理：
JOBSTREET_PROXY_URL=http://<账号>:<密码>@f221.kdlfps.com:18866
JOBSTREET_PROXY_CHAIN=system

# 强制直连（不要用；本机直连 Cloudflare 不通）
# JOBSTREET_PROXY_URL=direct
```

### Nexitally 规则（必须保留）

```js
config.rules.unshift("DOMAIN-SUFFIX,kdlfps.com,🇸🇬 Singapore 01 [DIP Singapore]");
```

- 作用：让「连 kdlfps 代理服务器」这一段走 SG-01 固定 IP；kdlfps 白名单认这个 IP。
- 没有这条规则 → kdlfps 看到 CN 客户端 → `456 CN Client Forbidden`。
- 桥内 relay 只监听 `127.0.0.1`；不是常驻服务，跑完退出。

---

## 6. 文件

| 文件 | 作用 |
|---|---|
| `bin/poll-jobstreet.mjs` | 编排：选企业、跑站点、匹配、落盘、导出 |
| `src/jobstreet/graphql-client.mjs` | Node 侧 GraphQL 客户端 + 字段映射 |
| `src/jobstreet/jobsearch-v7.graphql` | 抓下来的 `JobSearchV7Shadow` 查询 |
| `src/jobstreet/jobsearch-v7.variables.json` | 变量模板 |
| `scripts/jobstreet_graphql.py` | curl_cffi 桥 + 本机代理链 relay |
| `test/jobstreet-graphql.test.mjs` | GraphQL 字段映射测试 |
| `data/jobstreet-jobs.json` | 每家企业结果 |
| `data/companies/routing.json` | `lastJobstreetAt` / 计数 |
| `data/clean/海外在招线索_交付版.xlsx` | 交付 Excel |

---

## 7. 已知问题 / 风险

1. **GraphQL 查询是抓站点的**：`JobSearchV7Shadow` 改版后会失败；日志出现 `GraphQL errors` 时，重新抓查询（不要退回 Playwright/SSR）。
2. **kdlfps 出口是全球住宅池**：实测 exit IP 会变（巴西/阿根廷等），不是 MY/SG。GraphQL 的 `country` 控制搜索市场，目前不影响；如果要求 MY/SG 住宅，需要问 kdlfps 是否支持区域/粘性参数。
3. **链式代理依赖 Clash**：Clash 关闭、系统代理关闭、SG-01 规则被改，都会导致 456/超时。`probe` 会显示 `proxy=... (chain)` 或报错。链路过慢时，可临时去掉 `JOBSTREET_PROXY_CHAIN` 走系统代理（约 2s/家），或向 kdlfps 要粘性会话/指定区域。
4. **限流**：GraphQL 也是公开接口；保持 0.25–0.6s/站，遇到 429 让桥退避，不要暴力重试。
5. **数据去重**：JSON 是 29 岗，Excel JobStreet 行是 25；导出时跨渠道去重 + 地域过滤，属正常。

---

## 8. 下一个 AI 的推进清单

1. **先验证**：`pnpm run jobstreet:probe`，确认 `status=200`、`proxy` 是预期链路。
2. **扩大样本**：`--sample=50` 或 `--target-total=100`，用 `--dry-run` 先看命中与错误率。
3. **调覆盖**：目标企业岗位多时用 `--pages=2/3`；`page-size` 最大 100，注意流量。
4. **校验质量**：看 `data/jobstreet-jobs.json` 的 employer/location 是否误匹配；必要时改 `employerMatches` / `searchTerm`。
5. **决定住宅策略**：如果当前全球住宅出口稳定，保持；否则向 kdlfps 要 MY/SG 区域/粘性参数。
6. **接管线**：把 `jobstreet:poll` 加进 `bin/pipeline.mjs` 的每日步骤；注意 `--force` 与 7 天冷却。
7. **监控查询失效**：在 `jobstreet:probe` 外再加一个每日探测，失败告警。

**不要做的事**：不要再花时间调 Playwright 的 `navigator.webdriver`、stealth 插件、UA、headless 参数；不要在 `/api/jobsearch` 上继续逆；不要把 kdlfps 直连当成“代理坏了”。

---

## 9. 验证命令速查

```bash
pnpm run jobstreet:probe
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --dry-run
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --force
npm test
```

如果 `probe` 返回 456/超时：先看 Clash 系统代理和 `DOMAIN-SUFFIX,kdlfps.com` 规则，再看 `.env` 的 `JOBSTREET_PROXY_CHAIN`。
