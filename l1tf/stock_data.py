"""Stock data acquisition via akshare with multi-source fallback.

Sources (in priority order):
  1. Tencent  (stock_zh_a_hist_tx) — stable, fast, no rate-limit seen
  2. Sina     (stock_zh_a_hist_sina) — full history, current to latest session
  3. Eastmoney (stock_zh_a_hist_em) — richest fields but frequently rate-limited

All prices are **unadjusted close** unless ``adjust='qfq'`` is requested via
the Tencent source.  Every result carries ``source`` and ``as_of`` (latest
trading date) so downstream reports can cite data provenance — required by
the finance data policy (no bare numbers without source + timestamp).
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import threading
import time
from dataclasses import dataclass, asdict
from datetime import datetime, timedelta

import numpy as np

# Silence akshare's internal tqdm progress bars globally — batch scans must
# not spew thousands of bar updates to stderr.
try:
    from tqdm import tqdm as _tqdm
    _tqdm.disable = True
except ImportError:
    pass

# Cache under the project root, not in a temp dir — this is real data worth
# reusing across runs, but it is regenerable so a .gitignore entry is enough.
_CACHE_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "stock_cache")

# The kline endpoint throttles bursts. Keep bulk scans near 8 requests/s and
# retry transient failures; every request still has a hard 10s timeout.
_HTTP_LOCK = threading.Lock()
_LAST_REQUEST_TS = 0.0
_MIN_REQUEST_INTERVAL = 0.14


@dataclass
class StockSeries:
    code: str
    name: str
    source: str
    as_of: str
    dates: list[str]
    close: list[float]

    @property
    def n(self) -> int:
        return len(self.close)


def normalize_code(code: str) -> tuple[str, str]:
    """Normalise a stock code to (plain 6-digit, prefixed for Tencent/Sina)."""
    c = str(code).strip().lower()
    for prefix in ("sh", "sz", "bj"):
        if c.startswith(prefix):
            c = c[len(prefix):]
    if not (len(c) == 6 and c.isdigit()):
        raise ValueError(f"股票代码应为 6 位数字，收到: {code}")
    if c.startswith(("6", "9")):
        market = "sh"
    elif c.startswith(("0", "3")):
        market = "sz"
    elif c.startswith(("4", "8")):
        market = "bj"
    else:
        market = "sh"
    return c, market


def _cache_path(code: str, days: int, adjust: str) -> str:
    return os.path.join(_CACHE_DIR, f"{code}_{days}_{adjust}.json")


def _write_cache(series: StockSeries, days: int, adjust: str) -> None:
    os.makedirs(_CACHE_DIR, exist_ok=True)
    with open(_cache_path(series.code, days, adjust), "w", encoding="utf-8") as f:
        json.dump(asdict(series), f, ensure_ascii=False)


def _series_from_pairs(code: str, pairs: list[tuple[str, float]], source: str,
                       days: int, adjust: str) -> StockSeries:
    """Normalise ``(date, close)`` pairs into a cached StockSeries."""
    pairs = pairs[-days:]
    dates = [p[0] for p in pairs]
    close = [p[1] for p in pairs]
    if len(close) < 30:
        raise ValueError(f"{source} 有效数据不足 30 天")
    series = StockSeries(
        code=code,
        name="",  # filled by caller via stock_info if desired
        source=source,
        as_of=dates[-1],
        dates=dates,
        close=close,
    )
    _write_cache(series, days, adjust)
    return series


def _fetch_tencent_direct(code: str, market: str, days: int, adjust: str) -> StockSeries:
    """Fast path: bounded, throttled HTTP request without akshare probing.

    akshare's ``stock_zh_a_hist_tx`` first asks a separate endpoint for the
    listing year and then walks 2-year chunks. Under a full-A scan with many
    threads that extra probe can hang indefinitely (no timeout). The kline
    endpoint itself returns the most recent 640 bars in one call — enough for
    our 500-day windows — so we call it directly, rate-limit ourselves to
    ~7 requests/s, and retry transient failures with a hard 10s timeout.
    """
    import requests

    global _LAST_REQUEST_TS
    symbol = market + code
    start = (datetime.now() - timedelta(days=max(days * 2, 365 * 4))).strftime("%Y-%m-%d")
    end = datetime.now().strftime("%Y-%m-%d")
    params = {
        "_var": f"kline_day{adjust}",
        "param": f"{symbol},day,{start},{end},640,{adjust}",
        "r": "0.8205512681390605",
    }
    last_exc: Exception | None = None
    for attempt in range(3):
        with _HTTP_LOCK:
            wait = _MIN_REQUEST_INTERVAL - (time.time() - _LAST_REQUEST_TS)
            if wait > 0:
                time.sleep(wait)
            _LAST_REQUEST_TS = time.time()
        try:
            r = requests.get(
                "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get",
                params=params, timeout=(5, 10),
            )
            r.raise_for_status()
            text = r.text
            marker = text.find("={")
            if marker >= 0:
                text = text[marker + 1:].strip().rstrip(";")
            payload = json.loads(text)
            node = payload.get("data", {}).get(symbol)
            if not isinstance(node, dict):
                raise ValueError(f"腾讯行情无 {symbol} 数据")
            # Prefer the field matching the requested adjustment. The API
            # currently returns only one of them, but if it ever returns
            # several we must not silently fall back to unadjusted prices.
            preferred = (
                ["qfqday", "day", "hfqday"] if adjust == "qfq"
                else ["hfqday", "day", "qfqday"] if adjust == "hfq"
                else ["day", "qfqday", "hfqday"]
            )
            rows = next((node[k] for k in preferred if k in node), None)
            if rows is None:
                raise ValueError(f"腾讯行情字段缺失: {list(node.keys())}")
            pairs: list[tuple[str, float]] = []
            for row in rows:
                try:
                    close = float(row[2])
                except (TypeError, ValueError, IndexError):
                    continue
                if np.isfinite(close):
                    pairs.append((str(row[0])[:10], close))
            return _series_from_pairs(code, pairs, "tencent", days, adjust)
        except Exception as e:  # noqa: BLE001 - retry, then fall back
            last_exc = e
            if attempt < 2:
                time.sleep(0.4 * (attempt + 1))
    raise last_exc or RuntimeError("腾讯行情请求失败")


def _fetch_eastmoney_direct(code: str, days: int, adjust: str) -> StockSeries:
    """Fallback for codes Tencent does not carry (notably 920xxx 北交所)."""
    import requests

    global _LAST_REQUEST_TS
    fqt = {"qfq": "1", "hfq": "2", "": "0"}[adjust]
    start = (datetime.now() - timedelta(days=max(days * 2, 365 * 4))).strftime("%Y%m%d")
    end = datetime.now().strftime("%Y%m%d")
    params = {
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58",
        "ut": "7eea3edcaed734bea9cbfc24409ed989",
        "klt": "101",
        "fqt": fqt,
        "secid": f"{1 if code.startswith('6') else 0}.{code}",
        "beg": start,
        "end": end,
        "lmt": "640",
    }
    last_exc: Exception | None = None
    for attempt in range(3):
        with _HTTP_LOCK:
            wait = _MIN_REQUEST_INTERVAL - (time.time() - _LAST_REQUEST_TS)
            if wait > 0:
                time.sleep(wait)
            _LAST_REQUEST_TS = time.time()
        try:
            r = requests.get("https://push2his.eastmoney.com/api/qt/stock/kline/get",
                             params=params, timeout=(5, 10))
            r.raise_for_status()
            payload = r.json()
            klines = (payload.get("data") or {}).get("klines") or []
            pairs: list[tuple[str, float]] = []
            for line in klines:
                parts = line.split(",")
                if len(parts) < 3:
                    continue
                try:
                    close = float(parts[2])
                except ValueError:
                    continue
                if np.isfinite(close):
                    pairs.append((parts[0], close))
            return _series_from_pairs(code, pairs, "eastmoney", days, adjust)
        except Exception as e:  # noqa: BLE001 - retry, then report failure
            last_exc = e
            if attempt < 2:
                time.sleep(0.4 * (attempt + 1))
    raise last_exc or RuntimeError("东财行情请求失败")


def fetch_all_a_codes() -> list[dict[str, str]]:
    """Return every A-share code+name (沪/深/创业/科创/北交), ~5500 names.

    Uses akshare's code-name table; this is the authoritative universe list.
    Cached for 24h because it changes slowly (new listings / delistings).
    """
    cache = os.path.join(_CACHE_DIR, "all_a_codes.json")
    if os.path.exists(cache):
        age_h = (time.time() - os.path.getmtime(cache)) / 3600
        if age_h <= 24:
            with open(cache, "r", encoding="utf-8") as f:
                return json.load(f)
    import akshare as ak

    out: list[dict[str, str]] = []
    # Primary: code-name table (includes 北交所) — but it hits bse.cn which
    # some proxies block, so fall back to沪深-only lists if it fails.
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            df = ak.stock_info_a_code_name()
        cols = {str(c).lower(): c for c in df.columns}
        code_col = cols.get("code") or cols.get("股票代码")
        name_col = cols.get("name") or cols.get("股票简称")
        out = [
            {"code": str(r[code_col]).strip(), "name": str(r[name_col]).strip()}
            for _, r in df.iterrows()
        ]
    except Exception:  # noqa: BLE001 - try narrower universes
        pass

    if not out:
        # Fallback: 沪深 A股 via 新浪 (no 北交所), very stable.
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                df = ak.stock_zh_a_spot()
            cols = {str(c).lower(): c for c in df.columns}
            code_col = cols.get("code") or cols.get("代码")
            name_col = cols.get("name") or cols.get("名称")
            out = [
                {"code": str(r[code_col]).strip(), "name": str(r[name_col]).strip()}
                for _, r in df.iterrows()
            ]
        except Exception:  # noqa: BLE001
            pass

    if not out:
        # Last resort: 东财实时列表 (may be rate-limited but codes are enough)
        with contextlib.redirect_stderr(io.StringIO()):
            df = ak.stock_zh_a_spot_em()
        out = [
            {"code": str(r.get("代码", "")).strip(), "name": str(r.get("名称", "")).strip()}
            for _, r in df.iterrows()
            if str(r.get("代码", "")).strip()
        ]

    if not out:
        raise RuntimeError("无法获取 A 股代码列表（所有数据源均失败）")
    os.makedirs(_CACHE_DIR, exist_ok=True)
    with open(cache, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    return out


def fetch_stock(code: str, days: int = 500, adjust: str = "qfq",
                use_cache: bool = True, cache_ttl_hours: int = 12,
                allow_akshare_fallback: bool = True) -> StockSeries:
    """Fetch daily closes for one A-share, trying sources in order.

    ``days`` is the number of most-recent trading days to keep.
    Bulk scans set ``allow_akshare_fallback=False`` so a throttled direct
    request is recorded as a failure instead of hanging in akshare's
    timeout-free network calls.
    """
    plain, market = normalize_code(code)
    prefixed = market + plain
    os.makedirs(_CACHE_DIR, exist_ok=True)
    path = _cache_path(plain, days, adjust)
    if use_cache and os.path.exists(path):
        age_hours = (time.time() - os.path.getmtime(path)) / 3600
        if age_hours <= cache_ttl_hours:
            with open(path, "r", encoding="utf-8") as f:
                d = json.load(f)
            return StockSeries(**d)

    errors: list[str] = []
    # 0) Direct Tencent kline API — one bounded request, preferred for bulk
    # scans. akshare remains as a fallback for API shape changes.
    try:
        return _fetch_tencent_direct(plain, market, days, adjust)
    except Exception as e:  # noqa: BLE001 - try the next direct source
        errors.append(f"tencent-direct: {type(e).__name__}: {str(e)[:80]}")

    # 0b) Eastmoney kline — covers 北交所 920xxx missing from Tencent.
    try:
        return _fetch_eastmoney_direct(plain, days, adjust)
    except Exception as e:  # noqa: BLE001 - fall through to akshare sources
        errors.append(f"eastmoney-direct: {type(e).__name__}: {str(e)[:80]}")

    if not allow_akshare_fallback:
        raise RuntimeError(f"无法获取 {code} 的行情；" + " | ".join(errors))

    import akshare as ak
    from tqdm import tqdm

    # akshare uses tqdm internally; silence per-stock progress bars so batch
    # scans produce clean CLI output.
    tqdm.disable = True

    # 500 trading days ≈ 2 years; ask for 4 years (or 2× the requested
    # horizon) so there is ample margin while keeping each response small.
    # Full-history queries from 1990 made the first full-A scan needlessly
    # slow on rate-limited endpoints.
    start_date = (datetime.now() - timedelta(days=max(days * 2, 365 * 4))).strftime("%Y%m%d")
    end_date = datetime.now().strftime("%Y%m%d")

    # 1) Tencent via akshare — date range + qfq adjustment
    try:
        df = ak.stock_zh_a_hist_tx(symbol=prefixed, start_date=start_date,
                                   end_date=end_date,
                                   adjust=adjust if adjust != "" else "")
        if df is not None and len(df) >= 30:
            return _build_series(plain, df, "tencent", days, adjust)
    except Exception as e:  # noqa: BLE001 - multi-source fallback is intentional
        errors.append(f"tencent: {type(e).__name__}: {str(e)[:80]}")

    # 2) Sina — full unadjusted history (fallback, no adjust support)
    try:
        df = ak.stock_zh_a_hist_sina(symbol=prefixed)
        if df is not None and len(df) >= 30:
            return _build_series(plain, df, "sina", days, adjust)
    except Exception as e:  # noqa: BLE001
        errors.append(f"sina: {type(e).__name__}: {str(e)[:80]}")

    # 3) Eastmoney — last resort (often rate-limited)
    try:
        df = ak.stock_zh_a_hist_em(symbol=plain, period="daily",
                                   start_date=start_date,
                                   end_date=end_date,
                                   adjust=adjust)
        if df is not None and len(df) >= 30:
            return _build_series(plain, df, "eastmoney", days, adjust)
    except Exception as e:  # noqa: BLE001
        errors.append(f"eastmoney: {type(e).__name__}: {str(e)[:80]}")

    raise RuntimeError(f"无法获取 {code} 的行情；各源错误: " + " | ".join(errors))


def _build_series(code: str, df, source: str, days: int, adjust: str = "qfq") -> StockSeries:
    """Normalise a DataFrame from any source into StockSeries and cache it."""
    import pandas as pd

    df = df.copy()
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(-1)
    df.columns = [str(c).strip() for c in df.columns]
    date_col = "date" if "date" in df.columns else ("日期" if "日期" in df.columns else df.columns[0])
    close_col = "close" if "close" in df.columns else ("收盘" if "收盘" in df.columns else None)
    if close_col is None:
        raise ValueError(f"{source} 返回数据缺少收盘价列: {list(df.columns)}")
    df[date_col] = pd.to_datetime(df[date_col])
    df = df.sort_values(date_col).tail(days)
    pairs = [
        (d.strftime("%Y-%m-%d"), float(v))
        for d, v in zip(df[date_col], df[close_col])
        if np.isfinite(float(v))
    ]
    return _series_from_pairs(code, pairs, source, days, adjust)


def fetch_stock_names(codes: list[str]) -> dict[str, str]:
    """Best-effort name lookup. Falls back to code if unavailable."""
    names = {c: c for c in codes}
    try:
        import akshare as ak
        df = ak.stock_info_a_code_name()
        if df is not None:
            col_map = {str(c).lower(): c for c in df.columns}
            code_col = col_map.get("code") or col_map.get("股票代码")
            name_col = col_map.get("name") or col_map.get("股票简称")
            if code_col is not None and name_col is not None:
                for _, row in df.iterrows():
                    k = str(row[code_col]).strip()
                    if k in names:
                        names[k] = str(row[name_col]).strip()
    except Exception:  # noqa: BLE001 - names are cosmetic
        pass
    return names
