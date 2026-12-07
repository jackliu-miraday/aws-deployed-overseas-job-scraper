#!/usr/bin/env python3
"""
Sync 可用企业主表 from data/clean/中国出海企业启发式名单_合并清洗版.xlsx
to data/companies/master.json, and initialize/preserve data/companies/routing.json.
"""
import json
import os
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
XLSX_PATH = os.path.join(ROOT, "data", "clean", "中国出海企业启发式名单_合并清洗版.xlsx")
OUT_DIR = os.path.join(ROOT, "data", "companies")
MASTER_JSON = os.path.join(OUT_DIR, "master.json")
ROUTING_JSON = os.path.join(OUT_DIR, "routing.json")

NS = {
    "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}


def col_to_idx(col_str):
    idx = 0
    for c in col_str:
        if c.isalpha():
            idx = idx * 26 + (ord(c.upper()) - ord("A") + 1)
        else:
            break
    return idx - 1


def read_sheet(path, target_sheet_name):
    with zipfile.ZipFile(path, "r") as z:
        shared_strings = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("main:si", NS):
                texts = [t.text or "" for t in si.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")]
                shared_strings.append("".join(texts))

        wb_root = ET.fromstring(z.read("xl/workbook.xml"))
        rels_root = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rel_map = {rel.attrib["Id"]: rel.attrib["Target"] for rel in rels_root}

        for sheet_elem in wb_root.findall(".//main:sheet", NS):
            if sheet_elem.attrib["name"] != target_sheet_name:
                continue
            rid = sheet_elem.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
            target = rel_map[rid]
            if not target.startswith("xl/"):
                target = "xl/" + target
            s_root = ET.fromstring(z.read(target))
            rows = []
            for row_elem in s_root.findall(".//main:sheetData/main:row", NS):
                row_vals = {}
                max_c = 0
                for c in row_elem.findall("main:c", NS):
                    ref = c.attrib.get("r", "")
                    ci = col_to_idx(ref) if ref else len(row_vals)
                    max_c = max(max_c, ci)
                    t = c.attrib.get("t", "")
                    v_elem = c.find("main:v", NS)
                    is_elem = c.find("main:is", NS)
                    val = ""
                    if t == "s" and v_elem is not None and v_elem.text is not None:
                        val = shared_strings[int(v_elem.text)]
                    elif t == "inlineStr" and is_elem is not None:
                        val = "".join(
                            x.text or ""
                            for x in is_elem.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")
                        )
                    elif v_elem is not None and v_elem.text is not None:
                        val = v_elem.text
                    row_vals[ci] = val
                rows.append([row_vals.get(i, "") for i in range(max_c + 1)])
            return rows
    raise RuntimeError(f"Sheet not found: {target_sheet_name}")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    rows = read_sheet(XLSX_PATH, "可用企业主表")
    header = rows[0]
    col_idx = {h: i for i, h in enumerate(header)}

    def get(r, name):
        i = col_idx.get(name)
        return r[i].strip() if i is not None and i < len(r) and r[i] else ""

    companies = []
    for r in rows[1:]:
        if not r or not get(r, "企业ID"):
            continue
        emp_str = get(r, "员工规模上限(参考)")
        try:
            emp = int(float(emp_str)) if emp_str else 0
        except ValueError:
            emp = 0
        companies.append(
            {
                "id": get(r, "企业ID"),
                "tier": get(r, "优先级分档"),
                "name": get(r, "标准企业名称"),
                "alias": get(r, "跨源别名/曾用名"),
                "domain": get(r, "主根域名"),
                "website": get(r, "标准官网URL"),
                "backupDomain": get(r, "备用根域名"),
                "linkedinUrl": get(r, "主LinkedIn主页URL"),
                "linkedinSlug": get(r, "主LinkedIn_Slug"),
                "subSlugs": [s for s in get(r, "合并子主页Slugs").split("; ") if s],
                "linkedinMemberId": get(r, "LinkedIn_MemberId"),
                "parentGroupId": get(r, "所属母集团ID"),
                "parentGroupName": get(r, "所属母集团名称"),
                "evidenceLevel": get(r, "出海证据等级"),
                "focusRegions": [s for s in get(r, "重点区域命中").split("; ") if s],
                "knownCountries": [s for s in get(r, "已知海外国家码").replace(",", ";").split(";") if s.strip()],
                "employees": emp,
                "industry": get(r, "行业分类"),
                "hq": get(r, "总部城市/省州"),
                "source": get(r, "数据来源"),
            }
        )

    now = datetime.now(timezone.utc).isoformat()
    master_payload = {
        "updatedAt": now,
        "total": len(companies),
        "companies": companies,
    }
    with open(MASTER_JSON, "w", encoding="utf-8") as f:
        json.dump(master_payload, f, ensure_ascii=False, indent=2)

    # Preserve existing routing state
    existing_routing = {}
    if os.path.exists(ROUTING_JSON):
        with open(ROUTING_JSON, "r", encoding="utf-8") as f:
            existing_routing = json.load(f).get("companies", {})

    new_routing = {}
    for c in companies:
        cid = c["id"]
        prev = existing_routing.get(cid, {})
        new_routing[cid] = {
            "id": cid,
            "name": c["name"],
            "domain": c["domain"],
            "linkedinSlug": c["linkedinSlug"],
            "strategy": prev.get("strategy", "UNPROBED" if c["domain"] else "LINKEDIN_ONLY"),
            "ats": prev.get("ats"),
            "boardKey": prev.get("boardKey"),
            "boardUrl": prev.get("boardUrl"),
            "careersUrl": prev.get("careersUrl"),
            "probeStatus": prev.get("probeStatus"),
            "lastProbedAt": prev.get("lastProbedAt"),
            "probeCooldownUntil": prev.get("probeCooldownUntil"),
            "lastLinkedinAt": prev.get("lastLinkedinAt"),
            "lastOverseasJobsCount": prev.get("lastOverseasJobsCount"),
        }

    with open(ROUTING_JSON, "w", encoding="utf-8") as f:
        json.dump({"updatedAt": now, "total": len(new_routing), "companies": new_routing}, f, ensure_ascii=False, indent=2)

    print(f"Synced {len(companies)} companies -> {os.path.relpath(MASTER_JSON, ROOT)}")
    print(f"Routing table -> {os.path.relpath(ROUTING_JSON, ROOT)}")


if __name__ == "__main__":
    main()
