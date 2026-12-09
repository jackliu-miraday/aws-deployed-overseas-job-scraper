#!/usr/bin/env python3
"""
Indeed 定向企业海外岗位采集器（基于 apis.indeed.com/graphql + INDEED_API_KEY）：
- 针对已扫描的 1,000 家企业，按公司名定向检索 US / GB / DE / CA / SG / JP / TW 等海外市场
- 严格校验 employer.name 匹配目标企业，防止关键词误匹配
- 支持断点续传、并发控制、每 50 家增量刷新 Excel

  .venv/bin/python scripts/poll_indeed.py --limit=100 --concurrency=4
  .venv/bin/python scripts/poll_indeed.py --sample=10 --force
"""
import argparse
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from curl_cffi import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(ROOT, ".env")
MASTER_PATH = os.path.join(ROOT, "data", "companies", "master.json")
ROUTING_PATH = os.path.join(ROOT, "data", "companies", "routing.json")
OUT_PATH = os.path.join(ROOT, "data", "indeed-jobs.json")

INDEED_URL = "https://apis.indeed.com/graphql"

GRAPHQL_QUERY = """
query GetJobData($what: String, $where: String!, $cursor: String) {
  jobSearch(
    what: $what
    location: {where: $where, radius: 500, radiusUnit: MILES}
    limit: 50
    cursor: $cursor
    sort: RELEVANCE
  ) {
    results {
      job {
        key
        title
        datePublished
        attributes { label }
        location { city }
        employer {
          name
          key
          relativeCompanyPageUrl
        }
      }
    }
  }
}
"""

INDEED_REGIONS = [
    ("US", "en-US", "United States", "https://www.indeed.com"),
    ("GB", "en-GB", "United Kingdom", "https://uk.indeed.com"),
    ("DE", "de-DE", "Germany", "https://de.indeed.com"),
    ("CA", "en-CA", "Canada", "https://ca.indeed.com"),
    ("SG", "en-SG", "Singapore", "https://sg.indeed.com"),
    ("JP", "ja-JP", "Japan", "https://jp.indeed.com"),
    ("TW", "zh-TW", "Taiwan", "https://tw.indeed.com"),
]

CORP_SUFFIX_RE = re.compile(
    r"\b(co\.?|ltd\.?|inc\.?|corp\.?|corporation|llc|plc|gmbh|limited|group|holdings?|technology|technologies|international|global|china)\b",
    re.I,
)


def load_api_key():
    key = os.environ.get("INDEED_API_KEY", "").strip()
    if not key and os.path.exists(ENV_PATH):
        m = re.search(r"^INDEED_API_KEY=(.+)$", open(ENV_PATH, encoding="utf-8").read(), re.M)
        if m:
            key = m.group(1).strip()
    if not key:
        raise RuntimeError("Missing INDEED_API_KEY in env or kerui/.env")
    return key


def normalize_name(s):
    s = re.sub(r"\([^)]*\)|（[^）]*）", " ", str(s or ""))
    s = CORP_SUFFIX_RE.sub(" ", s)
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", s.lower())


def clean_search_term(name):
    s = re.sub(r"\([^)]*\)|（[^）]*）", " ", str(name or ""))
    s = CORP_SUFFIX_RE.sub(" ", s)
    s = re.sub(r"\s+", " ", s).strip(" ,.-")
    return s or str(name or "").strip()


def employer_matches(employer_name, target_names):
    if not employer_name:
        return False
    emp_norm = normalize_name(employer_name)
    if len(emp_norm) < 2:
        return False
    for tn in target_names:
        if not tn or len(tn) < 2:
            continue
        if emp_norm == tn:
            return True
        if len(tn) >= 4 and (tn in emp_norm or emp_norm in tn):
            return True
    return False


_thread_local = threading.local()


def get_session():
    if not hasattr(_thread_local, "session"):
        _thread_local.session = requests.Session(impersonate="chrome")
    return _thread_local.session


def query_indeed_region(api_key, what, co, locale, where, base_url):
    sess = get_session()
    headers = {
        "Host": "apis.indeed.com",
        "content-type": "application/json",
        "indeed-api-key": api_key,
        "user-agent": "Indeed App 193.1",
        "indeed-app-info": "appv=193.1; appid=com.indeed.jobsearch; osv=16.6.1; os=ios; dtype=phone",
        "indeed-locale": locale,
        "indeed-co": co,
        "accept": "application/json",
    }
    payload = {"query": GRAPHQL_QUERY, "variables": {"what": what, "where": where, "cursor": None}}
    try:
        r = sess.post(INDEED_URL, headers=headers, json=payload, timeout=12)
    except Exception:
        return None, 0
    if r.status_code != 200:
        return None, r.status_code
    try:
        data = r.json()
    except Exception:
        return None, 0
    results = ((data.get("data") or {}).get("jobSearch") or {}).get("results") or []
    return (results, base_url, co), 200


def poll_company(c, api_key):
    t0 = time.time()
    what = clean_search_term(c["name"])
    target_norms = [normalize_name(c["name"])]
    if c.get("alias"):
        for a in re.split(r"[;/|]", c["alias"]):
            target_norms.append(normalize_name(a))
    if c.get("domain"):
        dom_prefix = c["domain"].split(".")[0]
        if len(dom_prefix) >= 4:
            target_norms.append(dom_prefix.lower())

    seen_keys = set()
    matched_jobs = []
    errors = 0

    for co, locale, where, base_url in INDEED_REGIONS:
        res, status = query_indeed_region(api_key, what, co, locale, where, base_url)
        if status != 200 or res is None:
            errors += 1
            if status == 429:
                time.sleep(2.0)
            continue
        results, b_url, country_code = res
        for item in results:
            job = item.get("job") or {}
            key = job.get("key")
            if not key or key in seen_keys:
                continue
            emp_name = (job.get("employer") or {}).get("name") or ""
            if not employer_matches(emp_name, target_norms):
                continue
            seen_keys.add(key)
            city = ((job.get("location") or {}).get("city") or "").strip()
            loc_str = f"{city}, {country_code}" if city else where
            attrs = [a.get("label") for a in (job.get("attributes") or []) if a.get("label")]
            pub_ms = job.get("datePublished")
            posted_iso = ""
            if isinstance(pub_ms, (int, float)) and pub_ms > 0:
                posted_iso = datetime.fromtimestamp(pub_ms / 1000, tz=timezone.utc).isoformat()
            matched_jobs.append(
                {
                    "jobId": key,
                    "title": job.get("title") or "",
                    "employer": emp_name,
                    "location": loc_str,
                    "country": country_code,
                    "url": f"{b_url}/viewjob?jk={key}",
                    "postedAt": posted_iso,
                    "attributes": attrs,
                    "lastSeenAt": datetime.now(timezone.utc).isoformat(),
                }
            )
        time.sleep(0.15)

    return {
        "companyId": c["id"],
        "companyName": c["name"],
        "domain": c.get("domain", ""),
        "tier": c.get("tier", ""),
        "what": what,
        "jobs": matched_jobs,
        "errors": errors,
        "elapsed": time.time() - t0,
    }


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--sample", type=int, default=0)
    parser.add_argument("--target-total", type=int, default=0)
    parser.add_argument("--concurrency", type=int, default=3)
    parser.add_argument("--flush-every", type=int, default=50)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--no-export", action="store_true")
    args = parser.parse_args()

    api_key = load_api_key()
    master = json.load(open(MASTER_PATH, encoding="utf-8"))
    routing = json.load(open(ROUTING_PATH, encoding="utf-8"))
    store = json.load(open(OUT_PATH, encoding="utf-8")) if os.path.exists(OUT_PATH) else {"updatedAt": None, "companies": {}}

    already_polled = sum(1 for rt in routing["companies"].values() if rt.get("lastIndeedAt"))
    limit = max(0, args.target_total - already_polled) if args.target_total > 0 else (args.sample or args.limit)

    stale_cutoff = time.time() - 7 * 86400
    targets = []
    if args.sample > 0:
        # Pick top 10 companies that already had LinkedIn jobs
        for c in master["companies"]:
            rt = routing["companies"].get(c["id"], {})
            if (rt.get("lastOverseasJobsCount") or 0) > 0:
                targets.append(c)
            if len(targets) >= args.sample:
                break
    else:
        for c in master["companies"]:
            rt = routing["companies"].get(c["id"], {})
            if not args.force and rt.get("lastIndeedAt"):
                if args.target_total > 0:
                    continue
                try:
                    ts = datetime.fromisoformat(rt["lastIndeedAt"].replace("Z", "+00:00")).timestamp()
                    if ts > stale_cutoff:
                        continue
                except Exception:
                    pass
            targets.append(c)
            if len(targets) >= limit:
                break

    if not targets:
        print(f"已累计 Indeed 扫描 {already_polled} 家，暂无待扫描企业。")
        return

    goal_total = args.target_total if args.target_total > 0 else already_polled + len(targets)
    print(f"[Indeed 启动] 已扫 {already_polled} 家 | 本次待扫 {len(targets)} 家 (目标 {goal_total}) | 并发={args.concurrency}")

    lock = threading.Lock()
    done = 0
    hits_comp = 0
    hits_jobs = 0
    dirty_routing = {}
    t_start = time.time()

    def merge_routing_locked(patches):
        if not patches:
            return
        lock_dir = f"{ROUTING_PATH}.lockdir"
        deadline = time.time() + 15.0
        acquired = False
        while time.time() < deadline:
            try:
                os.mkdir(lock_dir)
                acquired = True
                break
            except FileExistsError:
                try:
                    if time.time() - os.path.getmtime(lock_dir) > 30.0:
                        os.rmdir(lock_dir)
                        continue
                except OSError:
                    pass
                time.sleep(0.025)
        if not acquired:
            raise RuntimeError(f"Timeout acquiring lock {lock_dir}")
        try:
            disk = {"updatedAt": None, "companies": {}}
            if os.path.exists(ROUTING_PATH):
                try:
                    with open(ROUTING_PATH, encoding="utf-8") as rf:
                        disk = json.load(rf)
                except Exception:
                    pass
            comps = disk.setdefault("companies", {})
            for cid_k, patch in patches.items():
                merged = dict(comps.get(cid_k) or {})
                merged.update(patch)
                comps[cid_k] = merged
            disk["updatedAt"] = datetime.now(timezone.utc).isoformat()
            tmp_rt = f"{ROUTING_PATH}.tmp.{os.getpid()}"
            with open(tmp_rt, "w", encoding="utf-8") as wf:
                json.dump(disk, wf, ensure_ascii=False, indent=2)
            os.replace(tmp_rt, ROUTING_PATH)
        finally:
            try:
                os.rmdir(lock_dir)
            except OSError:
                pass

    def save_state(export_excel=False):
        nonlocal dirty_routing
        now_iso = datetime.now(timezone.utc).isoformat()
        store["updatedAt"] = now_iso
        if dirty_routing:
            merge_routing_locked(dirty_routing)
            dirty_routing = {}
        tmp_out = f"{OUT_PATH}.tmp.{os.getpid()}"
        with open(tmp_out, "w", encoding="utf-8") as f:
            json.dump(store, f, ensure_ascii=False, indent=2)
        os.replace(tmp_out, OUT_PATH)
        if export_excel and not args.no_export:
            subprocess.run(["node", os.path.join(ROOT, "bin", "export-leads.mjs")], cwd=ROOT, check=False)

    def handle_sig(signum, frame):
        with lock:
            save_state(export_excel=False)
        sys.exit(130)

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        futs = {pool.submit(poll_company, c, api_key): c for c in targets}
        for fut in as_completed(futs):
            res = fut.result()
            with lock:
                done += 1
                cid = res["companyId"]
                now_iso = datetime.now(timezone.utc).isoformat()
                if res["errors"] >= len(INDEED_REGIONS):
                    eta_s = int(((time.time() - t_start) / done) * (len(targets) - done))
                    print(
                        f"[{done}/{len(targets)} | 累计 {already_polled + done}/{goal_total} | ETA {eta_s//60}m{eta_s%60}s] "
                        f"{res['companyName']} ({cid}): 全部区域请求失败，跳过记录 ({res['elapsed']:.1f}s)"
                    )
                    continue
                patch = {
                    "id": cid,
                    "name": res["companyName"],
                    "lastIndeedAt": now_iso,
                    "lastIndeedJobsCount": len(res["jobs"]),
                }
                rt = dict(routing["companies"].get(cid) or {})
                rt.update(patch)
                routing["companies"][cid] = rt
                dirty_routing[cid] = patch
                store["companies"][cid] = {
                    "companyId": cid,
                    "companyName": res["companyName"],
                    "domain": res["domain"],
                    "tier": res["tier"],
                    "polledAt": now_iso,
                    "overseasCount": len(res["jobs"]),
                    "jobs": res["jobs"],
                }
                if res["jobs"]:
                    hits_comp += 1
                    hits_jobs += len(res["jobs"])
                eta_s = int(((time.time() - t_start) / done) * (len(targets) - done))
                print(
                    f"[{done}/{len(targets)} | 累计 {already_polled + done}/{goal_total} | ETA {eta_s//60}m{eta_s%60}s] "
                    f"{res['companyName']} ({cid}, q='{res['what']}'): 命中 {len(res['jobs'])} 岗 ({res['elapsed']:.1f}s)"
                )
                if done % args.flush_every == 0:
                    save_state(export_excel=True)

    save_state(export_excel=True)
    print(f"\n=== Indeed 轮询完成: {done} 家 | 命中 {hits_comp} 家共 {hits_jobs} 岗 ===")


if __name__ == "__main__":
    main()
