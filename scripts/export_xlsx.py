#!/usr/bin/env python3
"""
Convert data/clean/海外在招岗位线索_交付版.csv and data/clean/海外在招企业汇总_交付版.csv
into a multi-sheet Excel workbook: data/clean/海外在招线索_交付版.xlsx
with frozen top row and auto-filter.
"""
import csv
import os
import re
import zipfile
from xml.sax.saxutils import escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JOBS_CSV = os.path.join(ROOT, "data", "reports", "海外在招岗位线索_中间表.csv")
COMPANIES_CSV = os.path.join(ROOT, "data", "reports", "海外在招企业汇总_中间表.csv")
OUT_XLSX = os.path.join(ROOT, "data", "clean", "海外在招线索_交付版.xlsx")


def read_csv_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, "r", encoding="utf-8-sig", newline="") as f:
        return list(csv.reader(f))


def col_letter(idx):
    s = ""
    idx += 1
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        s = chr(65 + rem) + s
    return s


def build_sheet_xml(rows, numeric_cols=None):
    numeric_cols = numeric_cols or set()
    max_col = max((len(r) for r in rows), default=1)
    max_row = len(rows)
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        '<sheetViews><sheetView tabSelected="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
        "<sheetData>",
    ]
    for r_idx, row in enumerate(rows, start=1):
        lines.append(f'<row r="{r_idx}">')
        for c_idx, val in enumerate(row):
            if val is None or val == "":
                continue
            ref = f"{col_letter(c_idx)}{r_idx}"
            s_val = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(val))
            if r_idx > 1 and c_idx in numeric_cols and s_val.isdigit():
                lines.append(f'<c r="{ref}"><v>{s_val}</v></c>')
            else:
                lines.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(s_val)}</t></is></c>')
        lines.append("</row>")
    lines.append("</sheetData>")
    if max_row >= 1 and max_col >= 1:
        lines.append(f'<autoFilter ref="A1:{col_letter(max_col - 1)}{max_row}"/>')
    lines.append("</worksheet>")
    return "".join(lines).encode("utf-8")


def write_xlsx(path, sheet_list):
    tmp_path = path + ".tmp"
    with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as z:
        ct_overrides = [
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        ]
        wb_sheets = []
        wb_rels = []
        for idx, (name, rows, num_cols) in enumerate(sheet_list, start=1):
            sname = f"sheet{idx}.xml"
            z.writestr(f"xl/worksheets/{sname}", build_sheet_xml(rows, num_cols))
            ct_overrides.append(
                f'<Override PartName="/xl/worksheets/{sname}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            )
            wb_sheets.append(f'<sheet name="{escape(name)}" sheetId="{idx}" r:id="rId{idx}"/>')
            wb_rels.append(
                f'<Relationship Id="rId{idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/{sname}"/>'
            )

        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            + "".join(ct_overrides)
            + "</Types>"
        )
        root_rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>"
        )
        workbook_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            "<sheets>" + "".join(wb_sheets) + "</sheets>"
            "</workbook>"
        )
        workbook_rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + "".join(wb_rels)
            + "</Relationships>"
        )
        z.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        z.writestr("_rels/.rels", root_rels.encode("utf-8"))
        z.writestr("xl/workbook.xml", workbook_xml.encode("utf-8"))
        z.writestr("xl/_rels/workbook.xml.rels", workbook_rels.encode("utf-8"))
    os.replace(tmp_path, path)


def main():
    jobs_rows = read_csv_rows(JOBS_CSV)
    comp_rows = read_csv_rows(COMPANIES_CSV)
    write_xlsx(
        OUT_XLSX,
        [
            ("海外在招岗位明细", jobs_rows, {5}),
            ("海外在招企业汇总", comp_rows, {3}),
        ],
    )
    print(f"导出 Excel: {max(0, len(jobs_rows)-1)} 条岗位, {max(0, len(comp_rows)-1)} 家企业 -> {os.path.relpath(OUT_XLSX, ROOT)}")


if __name__ == "__main__":
    main()
