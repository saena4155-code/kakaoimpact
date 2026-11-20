#!/usr/bin/env python3
"""공식 전시 페이지 검사 결과를 제목 일치/불일치/접속 오류 CSV로 분리한다.

제목 일치는 검증 완료가 아닌 '검토 후보'이다. DB를 변경하지 않는다.
"""

import argparse, csv, json, re
from pathlib import Path


def norm(s):
    return re.sub(r"[^0-9a-z가-힣]", "", str(s or "").lower())


def classify(item):
    if item.get("status") == "error" or item.get("error"):
        return "error"
    title = norm(item.get("title"))
    content = norm(" ".join([item.get("page_title", ""), item.get("body_excerpt", "")]))
    if len(title) >= 4 and title in content:
        return "matched"
    return "unmatched"


def split(input_path, output_dir):
    data = json.loads(Path(input_path).read_text(encoding="utf-8-sig"))
    if not isinstance(data, list):
        raise ValueError("JSON은 목록이어야 합니다.")
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    groups = {"matched": [], "unmatched": [], "error": []}
    for item in data:
        kind = classify(item)
        groups[kind].append(
            {
                "id": item.get("id", ""),
                "전시명": item.get("title", ""),
                "공식페이지후보": item.get("url", ""),
                "페이지제목": item.get("page_title", ""),
                "페이지요약": item.get("meta_description", ""),
                "추출본문_앞부분": item.get("body_excerpt", ""),
                "기존검사상태": item.get("status", ""),
                "제목일치": "예" if kind == "matched" else ("검사불가" if kind == "error" else "아니오"),
                "오류": item.get("error", ""),
                "검토상태": "검토 필요" if kind != "error" else "재검사 필요",
                "비고": (
                    "제목 일치만 확인; 동일 전시·소개본문 여부는 미검증"
                    if kind == "matched"
                    else ("공식 전시 일치 여부 확인 필요" if kind == "unmatched" else "연결 오류 원인 확인 필요")
                ),
            }
        )
    fields = [
        "id",
        "전시명",
        "공식페이지후보",
        "페이지제목",
        "페이지요약",
        "추출본문_앞부분",
        "기존검사상태",
        "제목일치",
        "오류",
        "검토상태",
        "비고",
    ]
    names = {
        "matched": "title_matched_review.csv",
        "unmatched": "title_unmatched_review.csv",
        "error": "connection_errors.csv",
    }
    for kind, items in groups.items():
        with (output_dir / names[kind]).open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(items)
    print("분류 결과:", ", ".join(f"{k} {len(v)}건" for k, v in groups.items()))
    print("저장 위치:", output_dir)
    return groups


if __name__ == "__main__":
    SERVER = Path(__file__).resolve().parent.parent
    p = argparse.ArgumentParser()
    p.add_argument("--input", default=str(SERVER / "reports/source_review.json"))
    p.add_argument("--out", default=str(SERVER / "reports"))
    a = p.parse_args()
    split(a.input, a.out)
