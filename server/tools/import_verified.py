"""사람이 확인한 공식 소개 원문을 gw_verified_sources에 넣는다. API 소개 글은 덮어쓰지 않는다.

사용: python3 tools/import_verified.py [후보 CSV] [DB 파일]
  기본값: server/source_candidates.csv, server/data/museum.sqlite3
  human_verified=yes 이고 제목·장소가 원문에 그대로 있는 행만 넣고, 넣기 전에 DB를 백업한다.
"""

import csv, sqlite3, json, re, sys, shutil, datetime
from pathlib import Path
from urllib.parse import urlparse

root = Path(__file__).resolve().parent.parent  # server/
source = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "source_candidates.csv"
dbfile = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "data" / "museum.sqlite3"
if not source.exists():
    print("No source_candidates.csv: DB unchanged")
    sys.exit(0)
rows = list(csv.DictReader(source.open(encoding="utf-8-sig", newline="")))
conn = sqlite3.connect(dbfile)
conn.execute(
    "CREATE TABLE IF NOT EXISTS gw_verified_sources(event_id TEXT PRIMARY KEY, original TEXT NOT NULL, source_url TEXT NOT NULL, verification TEXT NOT NULL, verified_at TEXT NOT NULL)"
)
accepted = []
rejected = []
for r in rows:
    try:
        event = conn.execute("SELECT fields FROM events WHERE id=?", (r.get("id"),)).fetchone()
        if not event:
            raise ValueError("event_not_found")
        fields = json.loads(event[0])
        title = fields.get("title", {}).get("value", "")
        venue = fields.get("venue", {}).get("value", "")
        excerpt = (r.get("candidate_excerpt") or "").strip()
        url = r.get("url", "")
        if r.get("status") != "matched" or float(r.get("title_similarity") or 0) != 1:
            raise ValueError("title_not_exact")
        if not title or not venue or not excerpt or len(excerpt) < 120:
            raise ValueError("insufficient_evidence")
        if urlparse(url).scheme != "https" or not urlparse(url).hostname:
            raise ValueError("invalid_url")
        # Full title and institution must appear in the extracted passage, not merely the page navigation.
        norm = lambda s: re.sub(r"\s+", "", s).lower()
        if norm(title) not in norm(excerpt) or norm(venue) not in norm(excerpt):
            raise ValueError("title_or_venue_not_in_excerpt")
        if any(x in excerpt[:500] for x in ["개인정보처리방침", "이용약관", "회원가입 로그인"]):
            raise ValueError("navigation_contamination")
        # A title match and venue mention are not sufficient to establish factual accuracy.
        # Require explicit human verification, not provided in automated review CSV.
        if r.get("human_verified") != "yes":
            raise ValueError("human_approval_required")
        accepted.append(
            (r["id"], url, excerpt, "human_verified", datetime.datetime.now(datetime.timezone.utc).isoformat())
        )
    except Exception as e:
        rejected.append((r.get("id", ""), str(e)))
if accepted:
    backup = dbfile.with_suffix(".sqlite3.before_verified_import.bak")
    shutil.copy2(dbfile, backup)
    with conn:
        conn.executemany(
            "INSERT OR REPLACE INTO gw_verified_sources(event_id,source_url,original,verification,verified_at) VALUES(?,?,?,?,?)",
            accepted,
        )
conn.close()
print(
    json.dumps(
        {
            "reviewed": len(rows),
            "imported": len(accepted),
            "skipped": len(rejected),
            "database_unchanged": not bool(accepted),
        },
        ensure_ascii=False,
    )
)
