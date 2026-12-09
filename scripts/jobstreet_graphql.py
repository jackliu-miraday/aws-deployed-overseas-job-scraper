#!/usr/bin/env python3
"""JobStreet GraphQL 搜索桥（纯 API）。

为什么用 GraphQL 而不是 REST：
- `/api/jobsearch/v5/search` 在当前出口 IP 上是 Cloudflare 硬 403（浏览器里也一样）；
- `/graphql` 的 JobSearchV7Shadow 查询用 curl_cffi（impersonate=chrome）可以直接 200，
  不需要浏览器、登录、Cookie 或代理。

协议：stdin/stdout 每行一个 JSON。
  请求: {"id":1,"country":"MY","locale":"en-MY","timezone":"Asia/Kuala_Lumpur",
         "text":"Huawei","page":1,"pageSize":30}
  响应: {"id":1,"status":200,"total":129,"jobs":[<原始 job 对象>...]}
        或 {"id":1,"error":"..."} / {"id":1,"status":403,"error":"..."}

也支持单次 CLI 自检：
  .venv/bin/python scripts/jobstreet_graphql.py --self-test --country MY --text Huawei
"""
import argparse
import base64
import copy
import json
import os
import socket
import socketserver
import re
import sys
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from urllib.parse import unquote, urlparse

from curl_cffi import requests

ROOT = Path(__file__).resolve().parent.parent
QUERY_PATH = ROOT / "src" / "jobstreet" / "jobsearch-v7.graphql"
VARS_PATH = ROOT / "src" / "jobstreet" / "jobsearch-v7.variables.json"
URL = "https://my.jobstreet.com/graphql"

HEADERS = {
    "Accept": "application/graphql-response+json,application/json;q=0.9",
    "Content-Type": "application/json",
    "Origin": "https://my.jobstreet.com",
    "Referer": "https://my.jobstreet.com/",
    "x-seek-site": "chalice",
}


def load_text(path, name):
    if not path.exists():
        raise SystemExit(f"缺少 {name}: {path}")
    return path.read_text(encoding="utf-8")


QUERY = load_text(QUERY_PATH, "GraphQL 查询")
TEMPLATE = json.loads(load_text(VARS_PATH, "GraphQL 变量模板"))


def _read_setting(name):
    value = os.environ.get(name)
    if value is not None:
        return value.strip()
    env_path = ROOT / ".env"
    if env_path.exists():
        match = re.search(rf"^{re.escape(name)}=(.*)$", env_path.read_text(encoding="utf-8"), re.M)
        if match:
            return match.group(1).strip()
    return ""


def _system_proxy_url():
    try:
        detected = urllib.request.getproxies()
        for key in ("https", "http"):
            value = detected.get(key)
            if value and value.startswith(("http://", "https://")):
                return value
    except Exception:  # noqa: BLE001
        pass
    return ""


def _read_headers(sock, limit=65536):
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data += chunk
        if len(data) > limit:
            break
    return data


def _pipe(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except Exception:  # noqa: BLE001
        pass


class _ChainHandler(socketserver.BaseRequestHandler):
    """把 curl_cffi 的 CONNECT 先经系统代理送到上游代理，再发 CONNECT。

    链路：curl_cffi → 本机 relay → Clash（SG 固定节点）→ kdlfps → JobStreet
    """

    def handle(self):
        client = self.request
        client.settimeout(60)
        upstream = self.server.upstream
        via = self.server.via
        sock = None
        try:
            head = _read_headers(client)
            if not head:
                return
            first = head.split(b"\r\n", 1)[0].decode("latin1")
            parts = first.split()
            if len(parts) < 2 or parts[0].upper() != "CONNECT":
                return
            target = parts[1]
            host, sep, port = target.rpartition(":")
            if not sep:
                host, port = target, "443"

            # 1) 先连系统代理（Clash），让它按 DOMAIN-SUFFIX,kdlfps.com 走 SG 节点
            sock = socket.create_connection((via.hostname, via.port or 8080), timeout=15)
            sock.settimeout(60)
            via_head = (
                f"CONNECT {upstream.hostname}:{upstream.port or 80} HTTP/1.1\r\n"
                f"Host: {upstream.hostname}:{upstream.port or 80}\r\n"
            )
            if via.username:
                token = base64.b64encode(
                    f"{unquote(via.username)}:{unquote(via.password or '')}".encode()
                ).decode()
                via_head += f"Proxy-Authorization: Basic {token}\r\n"
            sock.sendall((via_head + "\r\n").encode())
            via_resp = _read_headers(sock)
            if b" 200 " not in via_resp.split(b"\r\n", 1)[0]:
                status = via_resp.split(b"\r\n", 1)[0].decode("latin1", "replace")
                print(f"[chain] system proxy CONNECT -> {status}", file=sys.stderr)
                client.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
                return

            # 2) 在隧道里向 kdlfps 发目标 CONNECT（带 Basic 认证）
            token = base64.b64encode(
                f"{unquote(upstream.username or '')}:{unquote(upstream.password or '')}".encode()
            ).decode()
            req = (
                f"CONNECT {host}:{port} HTTP/1.1\r\n"
                f"Host: {host}:{port}\r\n"
                f"Proxy-Authorization: Basic {token}\r\n\r\n"
            )
            sock.sendall(req.encode())
            upstream_resp = _read_headers(sock)
            if b" 200 " not in upstream_resp.split(b"\r\n", 1)[0]:
                status = upstream_resp.split(b"\r\n", 1)[0].decode("latin1", "replace")
                print(f"[chain] upstream CONNECT {host}:{port} -> {status}", file=sys.stderr)
                client.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
                return

            client.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            threading.Thread(target=_pipe, args=(client, sock), daemon=True).start()
            _pipe(sock, client)
        except Exception as error:  # noqa: BLE001
            try:
                client.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            except Exception:  # noqa: BLE001
                pass
            print(f"[chain] {type(error).__name__}: {error}", file=sys.stderr)
        finally:
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass
            try:
                if sock:
                    sock.close()
            except Exception:  # noqa: BLE001
                pass


class _ChainServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


_CHAIN_SERVER = None


def _start_chain_relay(upstream_url, via_url):
    """启动一个只监听 127.0.0.1 的 relay，返回端口。"""
    global _CHAIN_SERVER
    upstream = urlparse(upstream_url if "://" in upstream_url else f"http://{upstream_url}")
    via = urlparse(via_url if "://" in via_url else f"http://{via_url}")
    if not upstream.hostname or not via.hostname:
        raise ValueError("chain relay 需要有效的 upstream / system proxy")
    server = _ChainServer(("127.0.0.1", 0), _ChainHandler)
    server.upstream = upstream
    server.via = via
    threading.Thread(target=server.serve_forever, daemon=True).start()
    _CHAIN_SERVER = server
    return server.server_address[1]


PROXY_LABEL = "direct"


def proxy_configuration():
    """代理优先级：环境变量 > .env > 系统代理 > 直连。

    - JOBSTREET_PROXY_URL=http://user:pass@host:port：显式代理
    - JOBSTREET_PROXY_URL=direct：强制直连
    - JOBSTREET_PROXY_CHAIN=system：显式代理先经系统代理（Clash/Surge）转发，
      用于 kdlfps 这种「白名单只允许 SG 固定 IP」的住宅代理。
    - 不设置：自动探测系统代理；没有就直连。
    """
    global PROXY_LABEL
    explicit = _read_setting("JOBSTREET_PROXY_URL")
    chain = _read_setting("JOBSTREET_PROXY_CHAIN").lower()
    system = _system_proxy_url()

    if explicit.lower() in ("direct", "none", "off"):
        PROXY_LABEL = "direct"
        return None

    if explicit:
        parsed = urlparse(explicit if "://" in explicit else f"http://{explicit}")
        label = f"{parsed.hostname}:{parsed.port or ''}".rstrip(":")
        if chain in ("system", "auto", "1", "true") and system:
            via = urlparse(system)
            if parsed.hostname not in ("127.0.0.1", "localhost"):
                try:
                    port = _start_chain_relay(explicit, system)
                    PROXY_LABEL = f"{label} via {via.hostname}:{via.port or ''} (chain)"
                    return {"http": f"http://127.0.0.1:{port}", "https": f"http://127.0.0.1:{port}"}
                except Exception as error:  # noqa: BLE001
                    print(f"[chain] relay 启动失败: {type(error).__name__}: {error}", file=sys.stderr)
        PROXY_LABEL = label
        return {"http": explicit, "https": explicit}

    if system:
        parsed = urlparse(system)
        PROXY_LABEL = f"{parsed.hostname}:{parsed.port or ''}"
        return {"http": system, "https": system}

    PROXY_LABEL = "direct"
    return None


def proxy_label():
    return PROXY_LABEL


PROXIES = proxy_configuration()
VISITOR_ID = str(uuid.uuid4())


def build_variables(country, locale, timezone, text, page, page_size, session_id):
    variables = copy.deepcopy(TEMPLATE)
    variables["country"] = country
    variables["locale"] = locale
    variables["timezone"] = timezone
    variables["visitorId"] = VISITOR_ID
    variables["params"]["searchIntent"]["country"] = country
    variables["params"]["searchIntent"]["locale"] = locale
    variables["params"]["searchIntent"]["text"] = text
    variables["params"]["searchContext"]["solVisitorId"] = VISITOR_ID
    variables["params"]["sessionId"] = session_id
    variables["params"]["responseConfig"]["page"] = int(page)
    variables["params"]["responseConfig"]["pageSize"] = int(page_size)
    variables["params"].pop("searchToken", None)
    return variables


def search(country, locale, timezone, text, page, page_size, attempts=2):
    payload = {
        "operationName": "JobSearchV7Shadow",
        "variables": build_variables(country, locale, timezone, text, page, page_size, str(uuid.uuid4())),
        "extensions": {"clientLibrary": {"name": "@apollo/client", "version": "4.2.9"}},
        "query": QUERY,
    }
    last_error = None
    for attempt in range(attempts):
        try:
            with requests.Session(trust_env=False) as session:
                response = session.post(
                    URL,
                    json=payload,
                    headers=HEADERS,
                    proxies=PROXIES,
                    impersonate="chrome",
                    timeout=20,
                )
            if response.status_code == 200:
                data = response.json()
                if data.get("errors"):
                    codes = [e.get("extensions", {}).get("code") for e in data["errors"]]
                    raise ValueError(f"GraphQL errors: {codes}")
                result = ((data.get("data") or {}).get("jobSearchV7") or {})
                results = result.get("results") or {}
                jobs = results.get("jobs") or []
                total = (results.get("pagination") or {}).get("resultCount")
                return {"status": 200, "total": total, "jobs": jobs}
            if response.status_code in (429, 500, 502, 503, 504) and attempt + 1 < attempts:
                last_error = f"HTTP {response.status_code}"
                time.sleep(1.5 * (attempt + 1))
                continue
            snippet = re.sub(r"<[^>]+>", " ", response.text[:300])
            snippet = re.sub(r"\s+", " ", snippet).strip()[:160]
            return {"status": response.status_code, "error": snippet}
        except Exception as error:  # noqa: BLE001 - 逐请求返回错误，不拖垮桥
            last_error = f"{type(error).__name__}: {error}"
            if attempt + 1 < attempts:
                time.sleep(1.5 * (attempt + 1))
    return {"status": 0, "error": last_error or "unknown"}


def handle(request):
    result = search(
        country=str(request.get("country") or "MY"),
        locale=str(request.get("locale") or "en-MY"),
        timezone=str(request.get("timezone") or "Asia/Kuala_Lumpur"),
        text=str(request.get("text") or ""),
        page=int(request.get("page") or 1),
        page_size=int(request.get("pageSize") or 30),
    )
    result["proxy"] = proxy_label()
    return {"id": request.get("id"), **result}


def main():
    parser = argparse.ArgumentParser(description="JobStreet GraphQL search bridge")
    parser.add_argument("--self-test", action="store_true", help="单次查询并打印摘要")
    parser.add_argument("--country", default="MY")
    parser.add_argument("--locale", default="en-MY")
    parser.add_argument("--timezone", default="Asia/Kuala_Lumpur")
    parser.add_argument("--text", default="Huawei")
    parser.add_argument("--page", type=int, default=1)
    parser.add_argument("--page-size", type=int, default=30)
    args = parser.parse_args()

    if args.self_test:
        result = search(args.country, args.locale, args.timezone, args.text, args.page, args.page_size)
        summary = {
            "status": result.get("status"),
            "total": result.get("total"),
            "jobs": len(result.get("jobs") or []),
            "error": result.get("error"),
            "first": (result.get("jobs") or [{}])[0].get("title"),
            "proxy": proxy_label(),
        }
        if PROXIES:
            try:
                ip_response = requests.get(
                    "https://api.ipify.org", proxies=PROXIES, impersonate="chrome", timeout=20
                )
                summary["exit_ip"] = ip_response.text.strip()
            except Exception as error:  # noqa: BLE001
                summary["exit_ip_error"] = f"{type(error).__name__}: {error}"
        print(json.dumps(summary, ensure_ascii=False))
        return

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as error:
            print(json.dumps({"id": None, "error": f"bad request JSON: {error}"}), flush=True)
            continue
        print(json.dumps(handle(request), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
