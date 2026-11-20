#!/usr/bin/env python3
"""전체 전시 공식 출처 검사. 결과는 별도 --out 디렉터리에 저장, DB 수정 없음."""

import argparse, csv, json, sqlite3, re, html, urllib.request, urllib.parse, urllib.error, ipaddress, socket, time, random
from pathlib import Path
from html.parser import HTMLParser

ROOT = Path(__file__).resolve().parent.parent  # server/


class Parser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = []
        self.title = ""
        self.in_title = False
        self.text = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag in ("script", "style", "noscript", "nav", "footer"):
            self.skip += 1
        if tag == "title":
            self.in_title = True
        if tag == "meta" and (d.get("name") or d.get("property") or "").lower() in (
            "description",
            "og:description",
            "twitter:description",
        ):
            self.meta.append(d.get("content", ""))

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "nav", "footer"):
            self.skip = max(0, self.skip - 1)
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        if not self.skip:
            self.text.append(data)


def clean(v):
    return re.sub(r"\s+", " ", html.unescape(str(v or ""))).strip()


def get(f, k):
    v = f.get(k, "")
    return clean(v.get("value") if isinstance(v, dict) else v)


def norm(s):
    return re.sub("[^가-힣a-z0-9]", "", clean(s).lower())


def safe_url(url):
    try:
        u = urllib.parse.urlsplit(url)
        if u.scheme != "https" or not u.hostname or u.username or u.password or u.port or "." not in u.hostname:
            return False
        if ipaddress.ip_address(u.hostname):
            return False
    except ValueError:
        pass
    except Exception:
        return False
    return True


def check_public(url):
    if not safe_url(url):
        raise ValueError("INVALID_HTTPS_URL")
    host = urllib.parse.urlsplit(url).hostname
    ips = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not ips or any(not ipaddress.ip_address(x[4][0]).is_global for x in ips):
        raise ValueError("NON_PUBLIC_DNS")


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not safe_url(newurl):
            raise ValueError("UNSAFE_REDIRECT")
        check_public(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def probe(url, timeout=12):
    check_public(url)
    opener = urllib.request.build_opener(SafeRedirect())
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; GwittumSourceAudit/1.1)",
            "Accept": "text/html",
            "Accept-Encoding": "identity",
        },
    )
    with opener.open(req, timeout=timeout) as resp:
        if not safe_url(resp.url):
            raise ValueError("UNSAFE_FINAL_URL")
        if "text/html" not in resp.headers.get("Content-Type", ""):
            raise ValueError("NOT_HTML")
        raw = resp.read(800001)
        if len(raw) > 800000:
            raise ValueError("TOO_LARGE")
        charset = resp.headers.get_content_charset() or "utf-8"
    p = Parser()
    p.feed(raw.decode(charset, errors="replace"))
    return {
        "page_title": clean(p.title)[:250],
        "meta_description": max((clean(x) for x in p.meta), key=len, default="")[:1500],
        "body_excerpt": clean(" ".join(p.text))[:3000],
        "final_url": resp.url,
    }


def savecsv(path, items):
    keys = ["id", "title", "venue", "url", "status", "page_title", "meta_description", "body_excerpt", "error", "note"]
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        w.writerows(items)


def main():
    ap = argparse.ArgumentParser(description="전체 전시 URL 검사: --all (전체) 또는 --probe 5 (앞의 5건만)")
    ap.add_argument("--db", default=str(ROOT / "data/museum.sqlite3"))
    ap.add_argument("--out", default=str(ROOT / "reports"))
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--all", action="store_true")
    g.add_argument("--probe", type=int, default=0)
    ap.add_argument("--delay", type=float, default=0.6)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(a.db)
    rows = []
    for eid, raw in con.execute("SELECT id,fields FROM events"):
        f = json.loads(raw)
        if get(f, "genre") != "전시":
            continue
        r = {
            k: get(f, k) for k in ("title", "venue", "address", "price", "hours", "description", "eventUrl", "placeUrl")
        }
        r["id"] = eid
        r["url"] = r["eventUrl"] if safe_url(r["eventUrl"]) else (r["placeUrl"] if safe_url(r["placeUrl"]) else "")
        rows.append(r)
    con.close()
    summary = {
        "total_exhibitions": len(rows),
        "nonempty": {
            k: sum(bool(r[k]) for r in rows)
            for k in ("title", "venue", "address", "price", "hours", "description", "eventUrl", "placeUrl")
        },
        "description_at_least_40_chars": sum(len(r["description"]) >= 40 for r in rows),
        "https_source_candidates": sum(bool(r["url"]) for r in rows),
    }
    savecsv(out / "exhibition_audit.csv", [dict(r, status="inventory_only") for r in rows])
    selected = rows if a.all else [r for r in rows if len(r["description"]) < 40 and r["url"]][: max(0, a.probe)]
    groups = {"matched": [], "unmatched": [], "error": [], "unverified": []}
    results = []
    for i, r in enumerate(selected, 1):
        item = {
            "id": r["id"],
            "title": r["title"],
            "venue": r["venue"],
            "url": r["url"],
            "status": "unverified",
            "note": "",
        }
        if not r["url"]:
            item["note"] = "HTTPS 출처 URL 없음"
        else:
            try:
                p = probe(r["url"])
                item.update(p)
                body = norm(p["page_title"] + " " + p["body_excerpt"])
                title = norm(r["title"])
                item["status"] = "matched" if len(title) >= 4 and title in body else "unmatched"
                item["note"] = (
                    "제목 문자열 일치; 동일 전시 여부와 본문은 추가 검토 필요"
                    if item["status"] == "matched"
                    else "제목 불일치 또는 페이지가 다른 전시를 가리킴"
                )
            except Exception as e:
                item["status"] = "error"
                item["error"] = str(e)[:250]
                item["note"] = "접속 실패; SSL 검증은 해제하지 않음"
            time.sleep(max(0, a.delay))
        results.append(item)
        groups[item["status"]].append(item)
        if i % 25 == 0:
            print(f"검사 진행 {i}/{len(selected)}", flush=True)
    # 전체 검사 미실행인 경우 나머지를 미검증으로 기록 (일치/불일치로 오분류 금지)
    processed = {r["id"] for r in results}
    for r in rows:
        if r["id"] not in processed:
            groups["unverified"].append(
                {
                    "id": r["id"],
                    "title": r["title"],
                    "venue": r["venue"],
                    "url": r["url"],
                    "status": "unverified",
                    "note": "아직 외부 페이지 미검사",
                }
            )
    for kind, filename in [
        ("matched", "title_matched_review.csv"),
        ("unmatched", "title_unmatched_review.csv"),
        ("error", "connection_errors.csv"),
        ("unverified", "not_yet_verified.csv"),
    ]:
        savecsv(out / filename, groups[kind])
    summary.update(
        {
            "probed": len(results),
            "matched_title": len(groups["matched"]),
            "unmatched_title": len(groups["unmatched"]),
            "connection_errors": len(groups["error"]),
            "unverified": len(groups["unverified"]),
            "note": "제목 문자열 일치는 출처 검증 완료를 의미하지 않음. DB 변경 없음.",
        }
    )
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "source_review.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print("CSV 저장:", out)


if __name__ == "__main__":
    main()
