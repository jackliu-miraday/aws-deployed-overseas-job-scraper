# 海外招聘情报项目（Kerui）跨设备交接文档

> **文档更新时间**：2026-12-05  
> **文档用途**：供换机后新环境中的开发者与 AI Agent 零损耗恢复完整业务上下文、已冻结口径、原始数据实测底数、清洗合并规则及下一步计划。**新环境接手时，无需重新全量扫描原始大文件，直接以本文档与 `data/clean/` 产物为基线继续推进。**

---

## 一、快速恢复指南（新电脑首轮对话可直接复制下方提示词）

在新电脑打开本项目后，直接向 AI 发送：
> “请先完整阅读项目根目录下的 `HANDOVER.md`，对齐已冻结的业务口径（Q1~Q8）、原始数据底数与 `data/clean/中国出海企业启发式名单_合并清洗版.xlsx` 的合并对账结构。如继续 JobStreet 采集，先读 `docs/jobstreet.md` 和本文第七节。严禁读取 `archive/` 目录，也不要全表扫描 `data/raw/` 下 250MB 的销售职位关联公司详情 CSV。阅读完毕后告诉我当前进度与下一步可执行的动作。”

### 换机同步注意事项
1. **核心数据产物已在仓库目录内**：`data/clean/中国出海企业启发式名单_合并清洗版.xlsx`（约 891 KB）未被 `.gitignore` 忽略，随目录同步即可带走。
2. **Git 推送大文件预警**：若通过 GitHub / GitLab 远端同步，`data/raw/销售职位关联公司详情_20261116-111738.csv` 体积为 **249.67 MiB（261,793,106 bytes）**，超过 GitHub 单文件 100MB 限制；建议 `data/raw/` 通过网盘/U盘/局域网 `rsync` 同步，或配置 Git LFS。
3. **登录态目录**：`.auth/` 在 `.gitignore` 中被忽略，新电脑后续进入采集阶段时需重新导入或登录凭证。

---

## 二、业务目标与工作区边界

### 2.1 业务目标
- **服务对象**：一家 HR SaaS 公司的销售团队，需要高准确率的海外用工销售线索。
- **目标线索形态**：**一家中国出海企业，正在海外招聘**。
- **最小交付四元组**：`{公司标准名/域名, 在招岗位名称, 海外办公地点, 可点击核验的职位链接}`（外加在招海外岗数量、覆盖国家汇总、最近存活时间）。
- **当前所处阶段**：**第一阶段（启发式企业名单整理与离线对账）已完成初版交付**；尚未启动任何网络爬虫抓取动作（渠道与爬取策略留待名单最终确认后开展）。

### 2.2 相邻参考仓库说明（同级目录，仅作参考禁止照搬）
- `kerui/`（本项目）：Node.js + `rebrowser-playwright`。现有 `src/ats/` 已内置 9 家公开 ATS（Greenhouse / Lever / Ashby / SmartRecruiters / Workable / Recruitee / Personio / Breezy / Workday）免 Key 拉取归一化逻辑及 `bin/careers-probe.mjs` 探针雏形。
- `../aws-deployed-overseas-job/`：外部团队采集入仓参考（LinkedIn / Indeed / JobStreet $\rightarrow$ DynamoDB $\rightarrow$ Step Functions + ECS Fargate $\rightarrow$ S3 RAW/ODS + Glue），每日全量快照覆盖模式。
- `../aws-overseas-personnel-related/`：外部交接项目参考（含三渠道岗位入仓、分区审计、重放恢复设计）。
- **严格禁区**：**严禁将 `kerui/archive/` 下的任何历史派生文件、旧合并表、旧汇报结论作为输入依据**。

---

## 三、已拍板冻结的业务口径（Q1 ~ Q8 决策记录）

以下所有规则均已由业务方明确拍板确认，后续处理请严格遵照执行，无需重复发问：

| 决策项 | 问题核心 | 已确认口径（冻结执行） |
| :--- | :--- | :--- |
| **前置铁律** | **港澳台是否算海外岗位？** | **算海外**。岗位办公地位于中国香港（`HK`）、中国澳门（`MO`）、中国台湾（`TW`）及外国，均计入海外岗位。 |
| **Q1** | **港澳台本土创立企业算不算“中国出海企业”？** | **先不算**。“中国出海企业”严格限定为**中国大陆创立或实际核心运营总部在中国大陆**的企业走向大陆以外（含港澳台+外国）；纯港台本土企业（如台湾联合报系、国泰金控、香港 9GAG 等）剔除，总部存疑的港台地址企业入隔离表待查起源。 |
| **Q2** | **候选企业是否设最小员工规模门槛？** | **不设门槛**。1~10 人的小微企业全量保留进可用主表，不因规模小而剔除（仅在内部排序时按人数从大到小排优先级）。 |
| **Q3** | **无地域限制的 `Global Remote` 与 `国内 Base 外派岗` 怎么处理？** | **分级打标交付（B 方案）**：<br>- **A 级核心池**：明确写有海外国家/城市（含港澳台）的本地办公岗，或限定海外司法管辖区的 Remote（如 `Remote - US/EMEA`）；<br>- **B 级扩展池**：全英文且无地域限制的 `Global Remote` 岗，以及 `Base 大陆但标题/JD 明确常驻/外派海外` 的岗位，单独打标输出；<br>- **严格剔除**：限定大陆的 Remote（`中国远程`），以及办公地在大陆仅业务面向海外的境内岗（如“杭州坐班亚马逊跨境运营/外贸业务员”）。 |
| **Q4** | **集团与子品牌的合并粒度？** | **按独立业务品牌 / 独立签约单元（Account）拆分保留，通过母集团 ID 关联**：<br>- 有独立域名与独立业务品牌的子公司保留各自 Account（如阿里集团 vs 阿里云 vs 菜鸟 vs UCWeb；腾讯 vs 腾讯云 vs 腾讯音乐；网易 vs 网易游戏 vs 有道；迈瑞 vs 迈瑞动物医疗；洲明 vs ROE Visual）；<br>- 同一企业共用主域名下的区域/产线 LinkedIn 子主页（如 `Comen` 与 `Comen Europe`、`WuXi AppTec` 与 `WuXi Chemistry`）或中英文双主页合并为 1 个 Account，子主页无损保留在关联列。 |
| **Q5** | **大陆创立但迁册海外双总部的标杆企业（如 SHEIN、TikTok、HoYoverse）是否纳入？** | **纳入**（打标 `S_大陆创立海外双总部`，支持后续标杆补盲）。 |
| **Q6** | **律所、民办教育、国央企工程局等特殊行业怎么处理？** | **商业律所、商业化民办教育集团（如枫叶、启德、斯芬克、有道）、国央企均保留**。<br>**明确剔除 6 类非目标主体**：① 公立高校/科研院所/外籍国际学校；② 政府机关/投促局/错标外国部委；③ 非营利商会/协会/基金会；④ 猎头/招聘中介同行（代客户招人非自招，如 Manpower、Michael Page、Randstad、RGF 等）；⑤ 外资跨国企业（MNC）在华分支机构；⑥ 纯港澳台本土集团（Q1）。 |
| **Q7** | **后续岗位采集技术路线（后置阶段）** | **混合路线 C**：标准公开 ATS 接口零成本收割 + 利用现成近 100% 覆盖的 LinkedIn 公司主页标识定向发现海外岗及外链 ATS，不硬啃长尾异构自研 HTML 官网。 |
| **Q8** | **其余原始数据文件的纳入节奏** | **一期只用 `Apollo` + `ContactOut 窄口径` 两份文件完成主名单闭环**；`销售职位关联公司详情`（250MB，对应脑图中的“已知列表”）与 `ContactOut 宽口径扩展版`（重点抽取其中 883 家有境外职位地点匹配的子集）全部**后置到二期处理**。 |

### 业务关注重点区域（对应项目脑图「细分范围」）
除全量海外（含港澳台）外，重点关注三大高价值区域标签：
1. **北美**（`US`, `CA`；可扩展参考 `MX`）
2. **欧洲**（`GB`, `DE`, `FR`, `NL`, `IT`, `ES`, `CH`, `SE` 等欧洲国家）
3. **新马**（新加坡 `SG`、马来西亚 `MY`）

---

## 四、原始数据资产盘点（`data/raw/` 实测精确底数）

> **警告**：以下数字均由原始文件逐行实测得出，严禁凭猜测修改；特别是第 5 份 250MB CSV **禁止全表读取**（极耗内存与 Token）。

### 4.1 本期主合并使用的两份文件（合计 `5,607` 数据行）

#### 1. `data/raw/apollo-accounts-export.xlsx`（4,264,497 bytes）
- **规模**：单 Sheet（`apollo-accounts-export`），精确 **3,683 数据行 × 53 列**（末尾第 44~53 列共 10 列 100% 全空；`Company Country` 全为 `"China"`，`Account Stage` 全为 `"Cold"`，`Account Owner` 全为 `"career.it.ai@gmail.com"`）。
- **核心字段覆盖率**：
  - `Apollo Account Id` / `Apollo Org Id`：3,683 非空（100% 唯一，但同一现实企业有双账号，如 `CATL`、`Inovance`、`vivo` 各有 2 行）。
  - `Company Linkedin Url`：**3,682 非空（99.97%）**，仅第 1854 行 `Anxin Netshield`（有官网 `anxinsec.com`）缺失；含 **122 条 `/school/` 高校页**与 3,560 条 `/company/` 页。
  - `Website`：**3,219 非空（87.40%）**，**464 行为空（12.60%）**。提取根域名后含 `.edu.cn`/`.edu` 98 行、政府域名 8 行、商业域名 3,113 行（0 重复根域名——**因为 Apollo 按域名强去重，导致同一企业第 2 条记录的 `Website` 被强制留空**）。
- **必须规避的原始数据陷阱（已通过代码规则处理）**：
  1. `Lists = "中国出海企业"` 仅覆盖前 750 行中的 345 行，且其中混有江苏大学、华中科技大学、驻京美国移民律所 `Chodorow Law Offices` 和立邦中国，**不可当作可信标签**。
  2. **`Parent company` 存在严重算法幻觉**：把南京银行挂到美国 `Lakeland Bancorp`、阳光电源 `Sungrow` 挂到澳洲矿企 `BHP`、沐瞳科技 `MOONTON` 挂到沙特主权基金 `PIF`、东方日升 `Risen Energy` 挂到 `Articulate`、康希诺挂到加拿大金矿 `Galiano Gold`、陌陌 `Hello Group` 挂到挪威 PE `Norvestor`、`Keep` 挂到 `trykeep.com`、万科挂到万科基金会、长城汽车颠倒挂到其德国研发中心。**清洗脚本已配置白名单保护上述真中企不被误当外企剔除**。
  3. **隐蔽外企混入**：既有带母公司的外企（大众、奥迪、欧莱雅、阿斯利康、普华永道、埃森哲、迪士尼、立邦、巴斯夫等），也有未填母公司的外企（星巴克中国、宝洁中国、安永、摩根大通中国、西门子、博世、世邦魏理仕、百威亚太、德国莱茵 TÜV、兰仕达 Randstad 等），均已识别剔除。
  4. **脏官网错配**：如美中旅 `US CHINA TRAVEL SERVICE INC.` 被指到涂色网站 `freecoloring-pages.com`；海地农业部 `agriculture.gouv.ht` 和阿根廷水资源局 `aprhi.gob.ar` 国家被错标为 China；深圳某电子厂被填了 `wuhansourcing.gov.cn`。

#### 2. `data/raw/contactout中国出海企业候选名单.xlsx`（308,917 bytes）
- **规模**：3 个 Sheet：
  - `概览`：说明源数据来自 S3 桶 `2026-11` 快照（16 个分片，**缺失编号 `002` 和 `005` 两个分片**，这是字节、腾讯、华为、小米、比亚迪等巨头未出现在本表的根本原因）。
  - `候选企业`：精确 **1,924 数据行 × 18 列**。类别分布：**A 类 1,474**（大陆总部+有大陆及港澳台以外地点）、**B 类 284**（大陆总部+仅港澳台地点）、**C 类 114**（大陆总部+简介提及海外办事处/子公司/工厂）、**D 类 2**（大陆创立迁海外总部）、**E 类 2**（总部国家码 `OO` 未知）、**F 类 48**（总部国家码标 `CN` 但省市填了香港/台湾/澳门）。
  - `注册地核验`：**5 行 × 11 列**（百度、京东、蔚来、小鹏、阿里巴巴的 SEC 20-F 核验示例；**注意这 5 家里仅 `阿里巴巴集團` 1 家真正进入了 `候选企业` 1,924 行表**）。
- **核心字段特征**：
  - `LinkedIn memberId` 与 `LinkedIn publicId` **100% 非空且唯一**（含 110 条中文/非 ASCII slug 及 `\xa0` 不间断空格，合并前必须做 URL 解码 + 空白符清洗 + 小写化）。
  - `域名`（缺失 101 行）整体干净于 `官网`（缺失 126 行，且含 `linktr.ee`、`google.com`、中文街道地址等脏值），两列有 71 行不一致；另有 **16 行拿 `*.en.alibaba.com` / `1688` / `made-in-china` 旺铺当域名**、**15 行拿 Facebook/LinkedIn/Wix/WordPress 当官网**，以及 **11 组（23 行）同企业根域名对应多个 LinkedIn 主页**（如 `allystar.com` 3 行、`3sindustry.com` 2 行）。
  - `LinkedIn 员工数` 偏小微：`0` 人 156 行、`1-10` 人 1,081 行（`≤10` 人合计占 **64.29%**），且与企业真实总人数差距极大（仅统计绑了 LinkedIn 的员工数）。

### 4.2 本期后置登记的三份文件（暂不并入主表）

| 文件路径 | 实测规模 | 核心特征与二期用途 |
| :--- | :--- | :--- |
| `data/raw/contatctout中国出海企业候选名单-宽口径扩展版.xlsx` *(注：原文件名首词确为 `contatctout`)* | 2.70 MB；`企业名单` **16,919 行 × 18 列** | 100% 包含窄口径全部 1,924 个 `memberId`。新增约 1.5 万行多为纯外贸出口文本匹配（噪音大），但其中 **`匹配的境外职位国家码` 非空的 883 家**和 **`境外人员所在地`（1,699 家）** 极具价值，留作二期高优扩池。 |
| `data/raw/销售职位关联公司详情_20261116-111738.csv` *(对应脑图“已知列表”)* | **249.67 MiB**；**41 列**（约 4.1 万行，**严禁全表盲读**） | LinkedIn 销售职位反查的**全球雇主详情宽表**（抽样前 12 行全为美/英/法/荷/印等外国公司，非纯中资表）。**严禁整表导入主池**；二期可用流式脚本按 `公司主页URL` 精确反查补全主表缺失官网与 `公开地点列表_JSON`，或筛选中国地址子集后置分析。 |
| `data/raw/中资企业_五字段.csv` | 160 KB；**1,538 行 × 5 列** | 含 `uid`、`公司名称`（有 12 组同名重复行）、行业、是否半导体（55 是）、是否电动车（37 是）。无域名、无 LinkedIn URL，二期仅作垂直行业标签参考。 |

---

## 五、已交付清洗合并产物说明（`data/clean/`）

文件路径：`data/clean/中国出海企业启发式名单_合并清洗版.xlsx`

### 5.1 `5,607` 行 100% 守恒对账公式
$$\text{Apollo}(3,683) + \text{ContactOut窄口径}(1,924) = 5,607 = \underbrace{4,932}_{\text{可用企业主表}} + \underbrace{321}_{\text{同主体归并子行}} + \underbrace{44}_{\text{隔离待准入}} + \underbrace{310}_{\text{明确剔除}}$$

### 5.2 四个工作表（Sheet）使用指南

1. **Sheet 1：`可用企业主表`（共 `4,932` 家独立业务品牌/签约单元 Account，27 列）**
   - **排序与优先级逻辑**（已冻结首行并开启筛选）：
     - **第 2 ~ 1,358 行（`1,357` 家）`P1_高优_已有外国分支`**：已有大陆及港澳台以外的海外结构化地点 + 有独立企业根域名，按员工规模降序（如中设集团 CMEC、软通动力海外、长安汽车、均胜电子、正泰电器、药明康德等排最前）。
     - **第 1,359 ~ 1,709 行（`351` 家）`P2_中高_港澳台或海外设施`**：已有港澳台分支点或简介提及海外子公司/工厂 + 有独立企业根域名，按员工规模降序（含阿里巴巴集团等）。
     - **第 1,710 ~ 4,422 行（`2,713` 家）`P3_常规_大陆主体待验岗位`**：Apollo 大陆主体 + 有独立企业根域名，按员工规模降序（**京东、比亚迪、字节跳动、华为、腾讯、小米、海尔、美的、大疆、宁德时代、拼多多、蔚小理、米哈游、传音、迈瑞等头部大厂均在此档最顶部**）。
     - **第 4,423 ~ 4,933 行（`511` 家）`P4_低优_缺独立域名(置底)`**：浅灰底色标注，**按要求统一置于主表最底部降优处理**（其中 **99.98%** 仍保有完整 `主LinkedIn主页URL`，不丢线索；仅有阿里国际站/社媒链接的 29 家已拦截在 `平台店铺/社媒备查URL` 列，不污染主根域名列）。
   - **关键合并增值**：
     - 跨源通过同 LinkedIn slug 为 Apollo 免费救回了 **23 家**缺失官网（如长安汽车 `globalchangan.com`、万得 `wind.com.cn`）；通过安全母公司继承救回了 **5 家**（极氪 `zeekrlife.com`、海尔 `haier.com`、紫光展锐 `unisoc.com`、国药 `sinopharm.com`、微泰医疗 `medtrum.com`）。
     - 建立了父子品牌集团关系（`所属母集团ID` / `所属母集团名称`），并收拢了同企业的多个 LinkedIn 区域/中英文子主页（存于 `合并子主页Slugs` 列）。
     - 重点区域命中列已直接算出 `北美`（600+ 家）、`欧洲`（490+ 家）、`新马`（150+ 家）、`港澳台`（400+ 家）标签。

2. **Sheet 2：`待人工核验清单`（共 `55` 行）**
   - **前 44 行 `【隔离待准入】主体起源核验`**（当前**不在**主表内）：包含 ContactOut F 类 42 家（总部国家码标 `CN` 但城市填了香港/台北/澳门；注：已知大陆背景的华泰国际、泛付 PanPay、鹰普精密、ECHEMI 4 家已直接放行入主表）+ E 类 2 家（总部 `OO` 未知）。人工核实若创始地/运营总部在大陆，即可移入主表。
   - **后 11 行 `【主表冲突消歧 / 同名核查】`**（当前**已在**主表内，附 `关联企业ID`）：包含 5 组同主页双根域名（如海兴电力 `hxgroup.com` vs `hxgroup.cn`、同盾 `tongdun.cn` vs `tongdun.id`）和 6 组同名不同域名/主页记录（如通用词 `Manufacturer` 两家不同工厂），供人工确认首选主站或是否合并。

3. **Sheet 3：`已剔除记录备查`（共 `310` 行）**
   - 明细留痕：公立高校/科研院所/国际学校（151）、外资在华分支（64）、猎头招聘中介（48）、非营利商会/基金会（33）、政府机关（10）、港台本土集团（4）。每行保留原始文件名与行号，随时可审计捞回。

4. **Sheet 4：`数据对账概览`**
   - 汇总 `5,607` 行守恒账本与优先级分档计数。

---

## 六、进入岗位抓取阶段前的口径与验收准备（待推进路线图）

新电脑接手后，建议按以下顺序推进（先定策略与小样本验证，不盲目全量开爬）：

1. **Step 1：启发式列表收尾确认（半天）**
   - 快速扫一眼 `待人工核验清单` 的 44 条港台总部冲突项，决定放行或放弃；
   - 补充少量原始两表均未收录的独立出海品牌白名单（如 `SHEIN (sheingroup.com)`、安克创新 `Anker (anker.com)`、`TikTok`、`Temu`、`HoYoverse`、联想全球 `lenovo.com`、正浩 `EcoFlow`、影石 `Insta360`——注：拓竹 `Bambu Lab` 与石头 `Roborock` 已在主表 `P3` 内）。

2. **Step 2：明确采集渠道与探针策略（对应脑图「爬取渠道 & 爬取方式」）**
   - 对齐四大目标渠道分工：**LinkedIn**、**Indeed**、**JobStreet**（重点覆盖新马/东南亚）、**ATS（Greenhouse、Ashby、Lever、Workday 等）**。
   - **JobStreet 采集技术（2026-12 实测）**：
     - 默认纯 GraphQL API：`/graphql` 的 `JobSearchV7Shadow` + `curl_cffi`（`impersonate="chrome"`）→ 200，**不需要浏览器/登录**；会自动探测系统代理（Clash/Surge）；需要 kdlfps 住宅时用 `JOBSTREET_PROXY_CHAIN=system` 先经 Clash SG 再连 kdlfps（桥内 relay）。实现见 `scripts/jobstreet_graphql.py` + `src/jobstreet/graphql-client.mjs`。
     - REST `/api/jobsearch/v5/search` 在当前 IP 是 Cloudflare 硬 403（登录/clearance 均无效），不要再用。
     - Playwright / SSR / CDP 兜底已删除，只保留 GraphQL；查询改版时重新抓 `JobSearchV7Shadow`。
     - 详见 `docs/jobstreet.md` 与本文第七节。
   - 利用主表已有的 **`4,421` 个企业根域名** + **`4,931` 个 LinkedIn 公司主页标识**，先抽样 **50~100 家**（覆盖 P1 北美/欧洲/新马 + P3 头部大厂）做小样本通道命中率测试。

3. **Step 3：固化海外岗位地域解析器（港澳台算海外 + A/B 级打标）**
   - **解析优先级防坑铁律**：匹配地点字符串时，**必须先匹配 `Hong Kong / 香港`、`Macau / Macao / 澳门`、`Taiwan / Taipei / Hsinchu / 台湾 / 台北`（归为海外 `OVERSEAS_HMT`），再匹配 `China`（归为境内 `DOMESTIC_CN`）**，严防 `"Hong Kong, China"` 被误杀为大陆境内岗；注意 `CA`（加州 vs 加拿大）、`IN`（印第安纳 vs 印度）缩写消歧。
   - 按 **Q3 B 方案** 将结果输出为：`A级_明确海外办公或海外限定Remote`、`B级_Global_Remote或国内Base常驻外派`、`剔除_大陆境内岗`。

---

## 七、JobStreet 采集技术交接（2026-12，给下一个 AI）

### 7.1 一句话结论

**不要再用 Playwright / patchright / SSR 去解 JobStreet 的 Cloudflare；不要再打 REST `/api/jobsearch/v5/search`。**
当前默认是 **GraphQL `JobSearchV7Shadow` + `curl_cffi(impersonate="chrome")`**，不需要浏览器、登录、Cookie。

### 7.2 现状

| 项目 | 状态 |
|---|---|
| 默认模式 | GraphQL 纯 API（`bin/poll-jobstreet.mjs`） |
| 浏览器 | 无（纯 GraphQL；Playwright/SSR/Chrome 代码已删除） |
| 登录 | 不需要 |
| 出口 | 自动探测系统代理（Clash/Nexitally，`127.0.0.1:7897`） |
| 住宅链 | `JOBSTREET_PROXY_URL=<kdlfps>` + `JOBSTREET_PROXY_CHAIN=system`（先经 Clash SG-01，再连 kdlfps） |
| 速度 | 系统代理约 2s/家；kdlfps 链约 6–30s/家（住宅池轮换，偶发超时重试；嫌慢可去掉 chain） |
| 站点 | MY / SG / ID / PH / TH / HK |
| 当前样例 | 5 家（Lenovo 10、TikTok 19，其余 0）→ 29 岗 |
| Excel | 已导出 5142 岗 / 289 家（含 LinkedIn/Indeed/ATS） |
| 测试 | `npm test` 52 项全过 |

核心文件：

- `bin/poll-jobstreet.mjs`：编排、匹配、落盘、导出
- `src/jobstreet/graphql-client.mjs`：GraphQL 客户端 + 字段映射
- `src/jobstreet/jobsearch-v7.graphql` / `.variables.json`：抓下来的查询与变量模板
- `scripts/jobstreet_graphql.py`：`curl_cffi` 桥 + kdlfps 链式 relay
- `docs/jobstreet.md`：完整交接（含踩坑记录、下一步）

### 7.3 怎么用

```bash
pnpm run jobstreet:probe                                        # 先自检
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --dry-run   # 不写文件
pnpm run jobstreet:poll -- --sites=MY,SG --sample=5 --force     # 正式跑
pnpm run jobstreet:poll -- --sites=MY,SG --pages=2 --page-size=100
```

参数只保留：`--sites`、`--ids`、`--sample`、`--target-total`、`--pages`、`--page-size`、`--dry-run`、`--force`。旧的 `--mode=...`、`--browser` 已删除，不要再传。

### 7.4 配置

`.env`（不提交）：

```bash
JOBSTREET_PROXY_URL=http://<账号>:<密码>@f221.kdlfps.com:18866
JOBSTREET_PROXY_CHAIN=system
```

Nexitally 必须保留：

```js
config.rules.unshift("DOMAIN-SUFFIX,kdlfps.com,🇸🇬 Singapore 01 [DIP Singapore]");
```

kdlfps 对 CN 直连返回 `456 CN Client Forbidden`；这条规则让「连 kdlfps」这一段从 SG-01 出去，白名单才认。桥内 relay 只监听 `127.0.0.1`，不是常驻服务。

### 7.5 不要重复的弯路

- Playwright / patchright / persistent / headed：会被 Turnstile 卡死；普通 Chrome 能过，说明是「启动即接管 CDP」的问题，不是 IP。
- REST `/api/jobsearch`：即使浏览器已登录、已过验证、同源 fetch 也 403；这是 WAF，不是登录问题。
- plain `curl` 打 `/graphql`：会收到 `Just a moment...`（managed challenge）；`curl_cffi` 的 Chrome TLS 指纹才能 200。
- kdlfps 直连：`456 CN Client Forbidden`；不是代理过期，是策略拒绝 CN 客户端。
- 浏览器 SSR：能出数据但慢、依赖 GUI；已删除，不要重新引入。

### 7.6 下一步

1. `probe` 通过后，用 `--sample=50` / `--target-total=100` 扩大样本，先 `--dry-run` 看命中率与误匹配。
2. 目标企业岗位多时用 `--pages=2/3`；`page-size` 最大 100。
3. 检查 `data/jobstreet-jobs.json` 的 employer/location 匹配；必要时改 `employerMatches` / `cleanSearchTerm`。
4. 如果 kdlfps 出口不够稳，向供应商要 MY/SG 区域/粘性会话参数。
5. 接进 `bin/pipeline.mjs` 每日步骤；注意 7 天冷却与 `--force`。
6. 监控 GraphQL 查询失效；`JobSearchV7Shadow` 改版时重新抓查询，不要退回 Playwright/SSR。
7. 查询稳定后，把 `jobstreet:probe` 作为每日健康检查；失败告警。

**先读 `docs/jobstreet.md`，再动手。**
