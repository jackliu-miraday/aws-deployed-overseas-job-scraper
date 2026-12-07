# 原始数据

本目录只放原始导出/原始接收文件，不放清洗、合并、派生结果。
所有文件于 2026-12-01 复制，并已用 SHA-256 与源文件逐一对齐。

| 文件 | 复制来源 | 状态 | 说明 |
|---|---|---|---|
| apollo-accounts-export.xlsx | ~/Documents/deepseek-harness/个人/apollo-accounts-export.xlsx | 当前使用 | Apollo 原始导出，53 列，3,683 行，Country 全为 China |
| contactout中国出海企业候选名单.xlsx | ~/Downloads/contactout中国出海企业候选名单.xlsx | 当前使用 | ContactOut 窄口径，1,924 行，18 列，类别 A–F |
| contatctout中国出海企业候选名单-宽口径扩展版.xlsx | ~/Downloads/contatctout中国出海企业候选名单-宽口径扩展版.xlsx | 以后再说 | ContactOut 宽口径扩展版 |
| 中资企业_五字段.csv | mira/aws-deployed-overseas-job/source/linkedin/中资企业_五字段.csv | 以后再说 | LinkedIn 采集器种子名单，1,538 行，无域名 |
| 销售职位关联公司详情_20261116-111738.csv | ~/Downloads/销售职位关联公司详情_20261116-111738.csv | 以后再说 | 41,441 行 × 41 列，约 250MB |

注意：
- Apollo 的 CSV 版本仍在 `~/Downloads/apollo-accounts-export.csv`，与本目录 xlsx 内容一致，未重复放入。
- 清洗/合并/派生文件在 `archive/data-2026-12-01/companies/`，不要拿到这里。
