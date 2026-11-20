#!/usr/bin/env python3
"""Offline source review: no web requests, no DB changes, no AI calls.
Input: source_review.json from tools/enrich_sources.py --all
Output: review CSVs and conservative candidate excerpts for HUMAN verification.
"""

import argparse, csv, json, re, html, unicodedata
from pathlib import Path

STOP = [
    r"이용약관",
    r"개인정보처리방침",
    r"저작권",
    r"Copyright",
    r"사업자등록번호",
    r"관련사이트",
    r"패밀리 사이트",
    r"사이트맵",
    r"문의전화",
    r"대표번호",
    r"로그인 회원가입",
]
START = [
    r"전시정보",
    r"전시 소개",
    r"전시소개",
    r"전시실 소개",
    r"전시 안내",
    r"전시안내",
    r"작품 소개",
    r"전시 개요",
    r"전시개요",
    r"기획의도",
    r"전시 내용",
]
NAV = [
    r"본문 바로가기",
    r"주메뉴 바로가기",
    r"메뉴닫기",
    r"로그인",
    r"회원가입",
    r"검색어 검색",
    r"예약하기",
    r"SNS 공유",
    r"스크랩",
    r"조회수\s*\d+",
    r"주소복사",
    r"홈페이지",
    r"전체메뉴",
]


def normalize(s):
    s = unicodedata.normalize("NFKC", html.unescape(str(s or ""))).lower()
    return re.sub(r"[^가-힣a-z0-9]", "", s)


def tokens(s):
    s = unicodedata.normalize("NFKC", str(s or "")).lower()
    return [
        x
        for x in re.findall(r"[가-힣a-z0-9]+", s)
        if len(x) > 1 and x not in ("전시", "기획", "상설", "특별", "2025", "2026", "박물관", "미술관")
    ]


def candidate(row):
    body = re.sub(r"\s+", " ", html.unescape(row.get("body_excerpt", "") or "")).strip()
    if not body:
        return "", "empty_body"
    if any(
        t in body[:220] for t in ["Error page", "페이지를 찾을 수 없", "접근이 거부", "404 Not Found", "Bad Gateway"]
    ):
        return "", "error_page"
    title = row.get("title", "")
    norm_title = normalize(title)
    anchors = []
    for term in START:
        anchors.extend(m.end() for m in re.finditer(term, body, re.I))
    for m in re.finditer(re.escape(title), body, re.I):
        anchors.append(m.end())
    # Prefer first content section marker after title, otherwise exact title occurrence.
    pos = min((x for x in anchors if x < 2200), default=-1)
    if pos < 0:
        return "", "no_anchor"
    chunk = body[pos : pos + 1900]
    for t in STOP:
        m = re.search(t, chunk, re.I)
        if m:
            chunk = chunk[: m.start()]
    for t in NAV:
        chunk = re.sub(t, " ", chunk, flags=re.I)
    chunk = re.sub(r"\s+", " ", chunk).strip(" :-|·")
    if len(chunk) < 90:
        return "", "too_short"
    # This is a review candidate only, not a verified exhibition description.
    return chunk[:1400], "candidate_needs_human_review"


def save(path, rows):
    cols = [
        "id",
        "title",
        "venue",
        "url",
        "status",
        "review_category",
        "title_similarity",
        "candidate_excerpt",
        "reason",
        "page_title",
        "meta_description",
    ]
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    rows = json.loads(Path(args.input).read_text(encoding="utf-8-sig"))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    groups = {
        "matched_review": [],
        "possible_title_variant": [],
        "unmatched_review": [],
        "errors": [],
        "unverified": [],
    }
    for r in rows:
        r = dict(r)
        status = r.get("status", "unverified")
        body = r.get("body_excerpt", "") or ""
        cand, why = candidate(r) if status in ("matched", "unmatched") else ("", "not_fetched")
        ts = tokens(r.get("title", ""))
        normalized = normalize(r.get("title", ""))
        compact = normalize(body)
        common = sum(1 for t in ts if normalize(t) in compact)
        sim = round(common / max(1, len(ts)), 2)
        # Short/near titles may collide: never auto approve.
        if status == "matched":
            group = "matched_review"
        elif status == "unmatched":
            group = "possible_title_variant" if len(ts) >= 2 and sim >= 0.65 and cand else "unmatched_review"
        elif status == "error":
            group = "errors"
        else:
            group = "unverified"
        r.update(
            review_category=group,
            title_similarity=sim,
            candidate_excerpt=cand,
            reason=why if cand else r.get("error") or why,
        )
        groups[group].append(r)
    for k, items in groups.items():
        save(out / (k + ".csv"), items)
    summary = {
        "total": len(rows),
        "groups": {k: len(v) for k, v in groups.items()},
        "candidate_excerpts": sum(bool(x.get("candidate_excerpt")) for v in groups.values() for x in v),
        "disclaimer": "본문 후보는 자동 정제된 미검증 자료이며 Gemini 또는 DB에 자동 반영하지 않습니다.",
    }
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
