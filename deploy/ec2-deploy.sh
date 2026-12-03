#!/usr/bin/env bash
# EC2에서 실행(GitHub Actions가 SSH로 보냄): 새 코드 받기 → 필요하면 패키지 설치 → 재시작 → 응답 확인
# 손으로 돌릴 때: APP_DIR=/home/ubuntu/goruda bash deploy/ec2-deploy.sh
set -euo pipefail
APP_DIR="${APP_DIR:?APP_DIR(저장소 폴더)를 알려 주세요}"
SERVICE="${SERVICE:-goruda}"
cd "$APP_DIR"
# SSH 명령 실행은 로그인 셸 설정을 안 읽을 수 있어, 흔한 node 설치 위치를 PATH에 더한다
export PATH="$PATH:/usr/local/bin:$HOME/.npm-global/bin:$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -1)"
command -v pm2 >/dev/null || { echo "중단: pm2를 찾을 수 없어요. EC2에서 'which pm2' 결과를 알려 주세요."; exit 1; }
env_value() { grep -E "^$1=" server/.env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d "\"'" || true; }

# 1) 실제 DB가 저장소 밖에 있어야 한다.
#    저장소의 server/data/museum.sqlite3는 '공개용 전시 DB 사본'이라 받을 때마다 덮어써진다.
db="$(env_value MUSEUM_DB)"
case "$db" in
  /*) ;;
  *) echo "중단: server/.env의 MUSEUM_DB가 저장소 밖 절대 경로가 아니에요. (지금: '${db:-기본값 data/museum.sqlite3}')"; exit 1 ;;
esac
case "$(realpath -m "$db")/" in
  "$(realpath "$APP_DIR")"/*) echo "중단: MUSEUM_DB($db)가 저장소 안에 있어요."; exit 1 ;;
esac
[ -f "$db" ] || { echo "중단: MUSEUM_DB 파일이 없어요: $db"; exit 1; }

# 2) 새 코드 받기(서버에서 손으로 고친 추적 파일은 GitHub 내용으로 돌아간다. .env·관리자 계정 파일은 깃 밖이라 그대로)
old="$(git rev-parse HEAD)"
git fetch --quiet origin main
git reset --hard --quiet origin/main
new="$(git rev-parse HEAD)"
echo "코드: ${old:0:7} → ${new:0:7}"

# 3) 패키지가 바뀌었을 때만 설치
if [ ! -d server/node_modules ] || ! git diff --quiet "$old" "$new" -- server/package.json server/package-lock.json; then
  (cd server && npm ci --omit=dev)
fi

# 4) 재시작하고 응답 확인(EC2는 pm2 프로세스 'goruda'로 돈다)
pm2 restart "$SERVICE" --update-env
port="$(env_value PORT)"
port="${port:-3001}"
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$port/main"; then
    echo "배포 완료: $(git log --oneline -1)"
    exit 0
  fi
  sleep 1
done
echo "서버가 30초 안에 응답하지 않아요. 최근 로그:"
pm2 logs "$SERVICE" --lines 40 --nostream || true
exit 1
