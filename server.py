#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CardPulse 卡脈 — 本機即時更新與資料同步伺服器
純 Python 3 標準庫實作（免安裝任何第三方套件），提供：
1. 靜態前端應用程式服務
2. /api/sync 即時線上抓取台灣信用卡最新優惠新聞 RSS、公開匯率 API 與可選遠端 JSON 資料庫
3. /api/cards 與 /api/user-state 本機 JSON 持久化儲存
"""

import json
import os
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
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


def write_json(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    tmp.replace(path)


def fetch_url(url: str, timeout: int = 8) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CardPulse/1.0",
            "Accept": "application/json, application/xml, text/xml, */*",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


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

    def _read_body_json(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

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

        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/sync":
            try:
                body = self._read_body_json()
            except Exception:
                body = {}
            remote_url = (body.get("remoteFeedUrl") or "").strip()

            news_items, news_errors = fetch_live_news()
            rates, rate_error = fetch_exchange_rates()
            merged_cards, remote_error = merge_remote_cards_feed(remote_url)

            cache = read_json(CACHE_FILE, {})
            if news_items:
                cache["liveNews"] = news_items
            if rates:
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
                cards = payload.get("cards")
                if not isinstance(cards, list):
                    return self._send_json({"ok": False, "error": "cards 必須為陣列"}, status=400)
                data = read_json(CARDS_FILE, {})
                data["cards"] = cards
                data.setdefault("meta", {})["lastUpdated"] = now_iso()
                write_json(CARDS_FILE, data)
                return self._send_json({"ok": True, "count": len(cards), "lastUpdated": data["meta"]["lastUpdated"]})
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=500)

        if parsed.path == "/api/user-state":
            try:
                payload = self._read_body_json()
                write_json(USER_STATE_FILE, payload)
                return self._send_json({"ok": True, "savedAt": now_iso()})
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, status=500)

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
