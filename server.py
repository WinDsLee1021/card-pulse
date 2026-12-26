#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CardPulse 卡脈 — 本機即時更新與資料同步伺服器
純 Python 3 標準庫實作（免安裝任何第三方套件），提供：
1. 靜態前端應用程式服務
2. /api/sync 即時線上抓取台灣信用卡最新優惠新聞 RSS、公開匯率 API 與可選遠端 JSON 資料庫
3. /api/cards 與 /api/user-state 本機 JSON 持久化儲存
"""

import ipaddress
import json
import os
import re
import socket
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CARDS_FILE = DATA_DIR / "cards.json"
CACHE_FILE = DATA_DIR / "live-cache.json"
USER_STATE_FILE = DATA_DIR / "user-state.json"

TW_TZ = timezone(timedelta(hours=8))
MAX_BODY_BYTES = 2 * 1024 * 1024  # 2 MB
MAX_REMOTE_BODY_BYTES = 5 * 1024 * 1024  # 5 MB

_FILE_LOCKS_GUARD = threading.Lock()
_FILE_LOCKS: dict[Path, threading.RLock] = {}

BLOCKED_EXACT_PATHS = {
    "data/user-state.json",
    "data/live-cache.json",
}
BLOCKED_EXTENSIONS = {".py", ".pyc", ".pyo", ".bat", ".cmd", ".tmp"}
BLOCKED_SEGMENTS = {"__pycache__"}


class BadRequestError(Exception):
    """客戶端請求格式或參數錯誤 (HTTP 400)。"""


class PayloadTooLargeError(Exception):
    """請求內容超過大小上限 (HTTP 413)。"""

DEFAULT_RATES = {
    "JPY": 4.65,
    "KRW": 42.5,
    "USD": 0.031,
    "EUR": 0.029,
    "THB": 1.07,
    "updatedAt": None,
    "source": "預設參考匯率"
}

RSS_QUERIES = [
    ("權益快訊", "台灣 信用卡 回饋 優惠 CUBE OR Unicard OR 太陽玫瑰 OR 吉鶴卡"),
    ("最新公告", "台灣 信用卡 權益 縮水 OR 加碼 OR 登錄 2026 OR 2027"),
]


def now_iso() -> str:
    return datetime.now(TW_TZ).isoformat(timespec="seconds")


def read_json(path: Path, default):
    if not path.exists():
        return default
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _get_file_lock(path: Path) -> threading.RLock:
    resolved = path.resolve()
    with _FILE_LOCKS_GUARD:
        lock = _FILE_LOCKS.get(resolved)
        if lock is None:
            lock = threading.RLock()
            _FILE_LOCKS[resolved] = lock
        return lock


def write_json(path: Path, data):
    lock = _get_file_lock(path)
    with lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
        try:
            with tmp.open("w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except Exception:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass
            raise


def _is_disallowed_ip_obj(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    )


def _is_disallowed_ip(ip_str: str) -> bool:
    return _is_disallowed_ip_obj(ipaddress.ip_address(ip_str))


def validate_remote_url(url: str) -> str:
    """嚴格驗證外部 URL，防止 file:// 讀取與 SSRF（阻擋內網/本機/保留位址）。"""
    if not isinstance(url, str):
        raise ValueError("網址格式不合法")
    cleaned = url.strip()
    if not cleaned or any(ch in cleaned for ch in ("\r", "\n", "\x00")):
        raise ValueError("網址格式不合法")

    parsed = urllib.parse.urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ValueError(f"不允許的通訊協定: {scheme or 'empty'}（僅支援 http/https）")

    host = parsed.hostname
    if not host:
        raise ValueError("網址缺少有效主機名稱")

    port = parsed.port or (443 if scheme == "https" else 80)

    # 若主機本身即為 IP 字面值，先直接檢查
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        ip_obj = None
    if ip_obj is not None and _is_disallowed_ip_obj(ip_obj):
        raise ValueError(f"禁止存取內部或受限制位址: {host}")

    try:
        addr_infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"無法解析遠端主機 {host}: {exc}") from exc

    if not addr_infos:
        raise ValueError(f"無法解析遠端主機 {host}")

    for info in addr_infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        ip_str = sockaddr[0]
        if _is_disallowed_ip(ip_str):
            raise ValueError(f"禁止存取內部或受限制位址: {host}")

    return cleaned


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """在跟隨任何 HTTP 3xx 重新導向之前重新驗證目標 URL，阻擋 SSRF 繞過。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved_url = urllib.parse.urljoin(req.full_url, newurl)
        validate_remote_url(resolved_url)
        return super().redirect_request(req, fp, code, msg, headers, resolved_url)


_SAFE_URL_OPENER = urllib.request.build_opener(_SafeRedirectHandler())


def fetch_url(url: str, timeout: int = 8) -> bytes:
    safe_url = validate_remote_url(url)
    req = urllib.request.Request(
        safe_url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CardPulse/1.0",
            "Accept": "application/json, application/xml, text/xml, */*",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        },
    )
    with _SAFE_URL_OPENER.open(req, timeout=timeout) as resp:
        # 再次確認最終導向後網址仍合法
        final_url = resp.geturl()
        if final_url:
            validate_remote_url(final_url)
        data = resp.read(MAX_REMOTE_BODY_BYTES + 1)
        if len(data) > MAX_REMOTE_BODY_BYTES:
            raise ValueError("遠端回應資料超過大小上限")
        return data


def fetch_live_news() -> tuple[list[dict], list[str]]:
    """從 Google News 繁體中文 RSS 抓取最新台灣信用卡優惠與權益快訊。"""
    items = []
    seen_titles = set()
    errors = []

    for tag, query in RSS_QUERIES:
        encoded = urllib.parse.quote(query)
        rss_url = f"https://news.google.com/rss/search?q={encoded}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant"
        try:
            raw = fetch_url(rss_url, timeout=8)
            root = ET.fromstring(raw)
            for item in root.findall("./channel/item")[:8]:
                title_raw = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                pub_date_raw = (item.findtext("pubDate") or "").strip()
                source_el = item.find("source")
                source_name = source_el.text.strip() if source_el is not None and source_el.text else "網路財經新聞"

                # Google News 標題尾端通常帶 " - 媒體名"，清除避免重複
                title = re.sub(r"\s*-\s*[^-]+$", "", title_raw).strip() or title_raw
                if not title or title in seen_titles:
                    continue
                seen_titles.add(title)

                pub_str = datetime.now(TW_TZ).strftime("%Y-%m-%d")
                if pub_date_raw:
                    try:
                        dt = parsedate_to_datetime(pub_date_raw).astimezone(TW_TZ)
                        pub_str = dt.strftime("%Y-%m-%d %H:%M")
                    except Exception:
                        pass

                items.append({
                    "title": title,
                    "source": source_name,
                    "publishedAt": pub_str,
                    "tag": tag,
                    "url": link,
                })
        except Exception as exc:
            errors.append(f"RSS({tag}) 抓取失敗: {exc}")

    # 依時間倒序排列並取前 12 則
    items.sort(key=lambda x: x.get("publishedAt", ""), reverse=True)
    return items[:12], errors


def fetch_exchange_rates() -> tuple[dict, str | None]:
    """抓取以新台幣 TWD 為基準的公開即時匯率。"""
    url = "https://open.er-api.com/v6/latest/TWD"
    try:
        raw = fetch_url(url, timeout=8)
        payload = json.loads(raw.decode("utf-8"))
        rates = payload.get("rates", {})
        if not rates:
            return DEFAULT_RATES, "匯率資料格式異常"
        result = {
            "JPY": round(float(rates.get("JPY", DEFAULT_RATES["JPY"])), 4),
            "KRW": round(float(rates.get("KRW", DEFAULT_RATES["KRW"])), 4),
            "USD": round(float(rates.get("USD", DEFAULT_RATES["USD"])), 5),
            "EUR": round(float(rates.get("EUR", DEFAULT_RATES["EUR"])), 5),
            "THB": round(float(rates.get("THB", DEFAULT_RATES["THB"])), 4),
            "updatedAt": now_iso(),
            "source": "ExchangeRate-API 即時匯率",
        }
        return result, None
    except Exception as exc:
        return DEFAULT_RATES, f"匯率同步失敗: {exc}"


def merge_remote_cards_feed(remote_url: str) -> tuple[int, str | None]:
    """若使用者設定遠端 JSON 卡片更新源，下載並合併至本地 cards.json。"""
    if not remote_url:
        return 0, None
    try:
        raw = fetch_url(remote_url, timeout=10)
        remote_data = json.loads(raw.decode("utf-8"))
        remote_cards = remote_data.get("cards") if isinstance(remote_data, dict) else remote_data
        if not isinstance(remote_cards, list):
            return 0, "遠端 JSON 格式需包含 cards 陣列"

        with _get_file_lock(CARDS_FILE):
            local_data = read_json(CARDS_FILE, {})
            existing_map = {c["id"]: c for c in local_data.get("cards", []) if "id" in c}
            updated_count = 0
            for rc in remote_cards:
                if isinstance(rc, dict) and rc.get("id") and rc.get("name"):
                    existing_map[rc["id"]] = rc
                    updated_count += 1

            local_data["cards"] = list(existing_map.values())
            local_data.setdefault("meta", {})["lastUpdated"] = now_iso()
            write_json(CARDS_FILE, local_data)
        return updated_count, None
    except Exception as exc:
        return 0, f"遠端訂閱源合併失敗: {exc}"


class CardPulseHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def log_message(self, format, *args):
        ts = datetime.now(TW_TZ).strftime("%H:%M:%S")
        sys.stdout.write(f"[{ts}] {self.address_string()} - {format % args}\n")

    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _is_same_local_origin(self, header_value: str, require_exact_origin: bool) -> bool:
        try:
            parsed = urllib.parse.urlparse(header_value.strip())
        except Exception:
            return False
        if (parsed.scheme or "").lower() != "http":
            return False
        if (parsed.hostname or "").lower() not in ("127.0.0.1", "localhost"):
            return False
        if parsed.username or parsed.password:
            return False
        eff_port = parsed.port or 80
        if eff_port != self.server.server_port:
            return False
        if require_exact_origin and (parsed.path not in ("", "/") or parsed.query or parsed.fragment):
            return False
        return True

    def _validate_post_csrf(self) -> tuple[bool, str]:
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "application/json":
            return False, "Content-Type 必須為 application/json"

        origin = self.headers.get("Origin")
        if origin is not None:
            if not origin.strip() or not self._is_same_local_origin(origin, require_exact_origin=True):
                return False, "拒絕非同源 Origin 的跨站請求"

        referer = self.headers.get("Referer")
        if referer is not None:
            if not referer.strip() or not self._is_same_local_origin(referer, require_exact_origin=False):
                return False, "拒絕非同源 Referer 的跨站請求"

        return True, ""

    def _read_body_json(self):
        raw_len = self.headers.get("Content-Length")
        if raw_len is None or raw_len.strip() == "":
            return {}
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise BadRequestError("無效的 Content-Length 標頭") from exc
        if length < 0:
            raise BadRequestError("無效的 Content-Length 標頭")
        if length > MAX_BODY_BYTES:
            raise PayloadTooLargeError("請求資料超過 2MB 大小上限")
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise BadRequestError("請求內容必須為有效的 UTF-8 JSON 格式") from exc

    def _is_blocked_static_path(self, raw_url_path: str) -> bool:
        unquoted = urllib.parse.unquote(raw_url_path).replace("\\", "/")
        segments = [seg for seg in unquoted.split("/") if seg]

        # 阻擋點檔案（.git、.env、.gitignore 等）、__pycache__ 與敏感副檔名（.py/.bat/.tmp 等）
        for seg in segments:
            lower_seg = seg.lower()
            if seg.startswith("."):
                return True
            if lower_seg in BLOCKED_SEGMENTS:
                return True
            if Path(lower_seg).suffix in BLOCKED_EXTENSIONS:
                return True

        rel_norm = "/".join(seg.lower() for seg in segments)
        if rel_norm in BLOCKED_EXACT_PATHS:
            return True

        # 確認解析後實體路徑未跳出 BASE_DIR 且不含敏感目標
        try:
            fs_path = Path(self.translate_path(raw_url_path)).resolve()
            base_resolved = BASE_DIR.resolve()
            if fs_path != base_resolved and base_resolved not in fs_path.parents:
                return True
            rel_fs = fs_path.relative_to(base_resolved)
            for part in rel_fs.parts:
                lower_part = part.lower()
                if part.startswith(".") or lower_part in BLOCKED_SEGMENTS:
                    return True
                if Path(lower_part).suffix in BLOCKED_EXTENSIONS:
                    return True
            if "/".join(p.lower() for p in rel_fs.parts) in BLOCKED_EXACT_PATHS:
                return True
        except Exception:
            return True

        return False

    def list_directory(self, path):
        self.send_error(403, "Forbidden")
        return None

    def do_HEAD(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api" or parsed.path.startswith("/api/"):
            self.send_response(405)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self._is_blocked_static_path(parsed.path):
            self.send_error(403, "Forbidden")
            return
        return super().do_HEAD()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            return self._send_json({"ok": True, "mode": "server", "time": now_iso()})

        if parsed.path == "/api/data":
            base = read_json(CARDS_FILE, {})
            cache = read_json(CACHE_FILE, {})
            if cache.get("liveNews"):
                base["liveNews"] = cache["liveNews"]
            if cache.get("lastSyncedAt"):
                base.setdefault("meta", {})["lastSyncedAt"] = cache["lastSyncedAt"]
            base["exchangeRates"] = cache.get("exchangeRates", DEFAULT_RATES)
            base["serverMode"] = True
            return self._send_json(base)

        if parsed.path == "/api/user-state":
            state = read_json(USER_STATE_FILE, {})
            return self._send_json({"ok": True, "state": state})

        if parsed.path == "/api" or parsed.path.startswith("/api/"):
            return self._send_json({"ok": False, "error": "未知的 API 路徑"}, status=404)

        if self._is_blocked_static_path(parsed.path):
            self.send_error(403, "Forbidden")
            return

        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api" or parsed.path.startswith("/api/"):
            ok_csrf, csrf_err = self._validate_post_csrf()
            if not ok_csrf:
                return self._send_json({"ok": False, "error": csrf_err}, status=403)

        if parsed.path == "/api/sync":
            try:
                body = self._read_body_json()
            except PayloadTooLargeError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=413)
            except BadRequestError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=400)

            if not isinstance(body, dict):
                return self._send_json({"ok": False, "error": "請求內容必須為 JSON 物件"}, status=400)

            raw_remote = body.get("remoteFeedUrl", "")
            if raw_remote is None:
                raw_remote = ""
            if not isinstance(raw_remote, str):
                return self._send_json({"ok": False, "error": "remoteFeedUrl 必須為字串"}, status=400)
            remote_url = raw_remote.strip()

            news_items, news_errors = fetch_live_news()
            rates, rate_error = fetch_exchange_rates()
            merged_cards, remote_error = merge_remote_cards_feed(remote_url)

            with _get_file_lock(CACHE_FILE):
                cache = read_json(CACHE_FILE, {})
                if news_items:
                    cache["liveNews"] = news_items
                if rate_error is None and rates:
                    cache["exchangeRates"] = rates
                cache["lastSyncedAt"] = now_iso()
                write_json(CACHE_FILE, cache)

            warnings = list(news_errors)
            if rate_error:
                warnings.append(rate_error)
            if remote_error:
                warnings.append(remote_error)

            return self._send_json({
                "ok": True,
                "syncedAt": cache["lastSyncedAt"],
                "newsCount": len(news_items),
                "liveNews": cache.get("liveNews", []),
                "exchangeRates": cache.get("exchangeRates", DEFAULT_RATES),
                "mergedRemoteCards": merged_cards,
                "warnings": warnings,
            })

        if parsed.path == "/api/cards":
            try:
                payload = self._read_body_json()
            except PayloadTooLargeError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=413)
            except BadRequestError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=400)

            if not isinstance(payload, dict):
                return self._send_json({"ok": False, "error": "請求內容必須為 JSON 物件"}, status=400)

            cards = payload.get("cards")
            if not isinstance(cards, list):
                return self._send_json({"ok": False, "error": "cards 必須為陣列"}, status=400)

            try:
                with _get_file_lock(CARDS_FILE):
                    data = read_json(CARDS_FILE, {})
                    data["cards"] = cards
                    data.setdefault("meta", {})["lastUpdated"] = now_iso()
                    write_json(CARDS_FILE, data)
                return self._send_json({"ok": True, "count": len(cards), "lastUpdated": data["meta"]["lastUpdated"]})
            except Exception as exc:
                sys.stderr.write(f"[ERROR] 寫入 cards.json 失敗: {exc}\n")
                return self._send_json({"ok": False, "error": "儲存卡片資料失敗"}, status=500)

        if parsed.path == "/api/user-state":
            try:
                payload = self._read_body_json()
            except PayloadTooLargeError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=413)
            except BadRequestError as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=400)

            if not isinstance(payload, dict):
                return self._send_json({"ok": False, "error": "使用者狀態必須為 JSON 物件"}, status=400)

            try:
                write_json(USER_STATE_FILE, payload)
                return self._send_json({"ok": True, "savedAt": now_iso()})
            except Exception as exc:
                sys.stderr.write(f"[ERROR] 寫入 user-state.json 失敗: {exc}\n")
                return self._send_json({"ok": False, "error": "儲存使用者狀態失敗"}, status=500)

        return self._send_json({"ok": False, "error": "未知的 API 路徑"}, status=404)


def find_open_port(preferred: int = 8765) -> int:
    for port in range(preferred, preferred + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return 0


def main():
    port = int(os.environ.get("CARDPULSE_PORT", "0")) or find_open_port(8765)
    no_browser = "--no-browser" in sys.argv
    server = ThreadingHTTPServer(("127.0.0.1", port), CardPulseHandler)
    url = f"http://127.0.0.1:{port}/"
    print("=" * 56)
    print(f"  CardPulse 卡脈｜台灣信用卡即時優惠程式已啟動")
    print(f"  瀏覽網址：{url}")
    print(f"  按下 Ctrl + C 可停止伺服器")
    print("=" * 56)
    sys.stdout.flush()

    if not no_browser:
        try:
            webbrowser.open(url)
        except Exception:
            pass

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n伺服器已安全關閉。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
