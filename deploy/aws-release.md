# AWS 배포 및 복구

아래 명령은 승인 후에만 사용한다. 배포 대상 인스턴스와 체크아웃 경로, PM2 서비스 계정·프로세스 이름, SQLite 실경로는 운영 설정에서 확인한다. 저장소의 로컬 DB를 운영 DB로 복사하지 않는다. 운영 환경 파일과 관리자 인증 파일은 기존 보관 위치와 권한을 유지한다.

## 릴리스 확인

- 커밋 SHA에 승인된 변경과 신규 테스트 파일이 모두 포함됐는지 확인한다. 운영 인스턴스의 작업 트리가 깨끗하고 배포 대상 커밋을 가져올 수 있어야 한다.
- 운영과 같은 Node.js 버전에서 배포 후보와 운영 DB 복제본으로 마이그레이션을 두 번 검증한다. SQLite 검사, 레코드 보존, 운영 환경변수 존재 여부 및 승인된 표시 정책을 확인한다.
- 환경변수와 관리자 인증 파일의 내용은 출력하지 않는다. Nginx와 Tailscale의 접근 설정은 기존 상태로 유지한다.

## Session Manager와 서버 작업

```bash
aws ssm start-session --target "$INSTANCE_ID" --region "$AWS_REGION"
```

Session Manager 접속 후 기존 PM2 서비스 계정에서 실행한다. `APP_ROOT`, `PM2_APP`, `DB_PATH`, `BACKUP_DIR`, `RELEASE_SHA`는 실제 값으로 설정한다. `BACKUP_DIR`는 접근이 제한된 저장소이며 운영 체크아웃 밖에 둔다. 복제 DB로 먼저 검증하고, 운영에서는 요청과 별도 배치 쓰기를 중지한 뒤 진행한다.

```bash
set -euo pipefail
umask 077
cd "$APP_ROOT"
test -z "$(git status --porcelain)"
test -f "$DB_PATH"
test -d "$BACKUP_DIR"
PREVIOUS_SHA=$(git rev-parse HEAD)
git fetch origin
git cat-file -e "${RELEASE_SHA}^{commit}"
BACKUP="$BACKUP_DIR/goruda-$(date -u +%Y%m%dT%H%M%SZ).sqlite3"
test ! -e "$BACKUP"
pm2 stop "$PM2_APP"
sqlite3 "$DB_PATH" -cmd ".timeout 10000" ".backup '$BACKUP'"
test "$(sqlite3 -readonly "$BACKUP" 'PRAGMA quick_check;')" = ok
printf 'Previous commit %s\nBackup %s\n' "$PREVIOUS_SHA" "$BACKUP"
git switch --detach "$RELEASE_SHA"
npm --prefix server ci
node -e 'const {openDatabase}=require("./server/backend/database"); openDatabase(process.argv[1]).close()' "$DB_PATH"
test "$(sqlite3 -readonly "$DB_PATH" 'PRAGMA quick_check;')" = ok
pm2 restart "$PM2_APP"
```

트래픽을 다시 열기 전에 운영과 동일한 진입 경로에서 비로그인 전시 조회, 참여자 조회, 지원자 로그인 및 쉬운 설명, 허용된 관리자 경로 및 비인가 접근 거절을 확인한다. 새로 이용허락을 기록하거나 생성성 API를 점검할 때는 승인된 테스트 전시를 사용한다.

## 실시간 갱신 프록시 확인

`GET /api/live/main`과 `GET /api/play/live` 응답에는 `text/event-stream`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`가 포함되며 25초마다 heartbeat가 전송된다.
이 두 경로에 적용되는 기존 Nginx 프록시 설정에서 `proxy_buffering off`, `proxy_cache off`, `proxy_http_version 1.1`, `proxy_read_timeout 75s`를 확인한다. 기존 `proxy_pass`, 인증 및 보안 설정을 상속할 수 있도록 현재 설정에 맞춰 적용한다.
변경 승인 후 `nginx -t`로 확인하고, 승인된 테스트 계정의 브라우저 네트워크 도구에서 스트림이 열린 상태로 heartbeat가 도착하는지 확인한다.
이벤트는 Node 프로세스 내부에서 전달되므로 앱 인스턴스를 여러 개로 운영할 경우 인스턴스 간 공유 전송 계층이 필요하다.

## 과도한 요청 제한(Nginx)

한 IP가 새로고침을 연달아 보내도 Node가 밀리지 않도록 Nginx에서 IP별 요청 속도와 동시 연결 수를 제한한다. 앱 코드의 로그인·가입 횟수 제한과는 별개다.

1. `/etc/nginx/conf.d/goruda-ratelimit.conf`를 만든다(`http` 블록 안에서 읽히는 위치).

```nginx
limit_req_zone  $binary_remote_addr zone=goruda_req:10m rate=30r/s;
limit_conn_zone $binary_remote_addr zone=goruda_conn:10m;
limit_req_status  429;
limit_conn_status 429;
```

2. goruda.kr의 `server` 블록 안, 앱으로 넘기는 `location /`(및 `/api/` 등 `proxy_pass`가 있는 location)에 아래 두 줄을 넣는다.

```nginx
limit_req  zone=goruda_req burst=120 nodelay;
limit_conn goruda_conn 40;
```

3. `sudo nginx -t`가 성공하면 `sudo systemctl reload nginx`로 적용한다. 앱에서 화면 몇 개를 넘겨 보고 `sudo tail -n 50 /var/log/nginx/error.log`에 `limiting requests`가 평소 사용으로 찍히지 않는지 확인한다.

- 한 화면을 처음 열 때 JS·CSS·아이콘을 합쳐 수십 건을 한꺼번에 받으므로 `burst`를 넉넉히 둔다. 같은 와이파이(시설·학교)의 여러 사람은 한 IP로 보이므로, 단체 이용 중 429가 보이면 `rate`와 `burst`를 올린다.
- Nginx 앞에 로드밸런서나 CDN이 있으면 `$binary_remote_addr`가 그 장비 주소가 되므로 먼저 `real_ip` 설정으로 실제 접속 IP를 받게 한다.
- 실시간 갱신(`/api/live/main`, `/api/play/live`)은 탭마다 연결 하나를 오래 유지하므로 `limit_conn`이 너무 작으면 끊긴다.

## 사진 저장소(S3)

사진은 DB 대신 S3에 둔다(`server/backend/media.js`). 액세스 키는 만들지 않고 EC2 인스턴스 역할 권한을 쓴다. 운영 버킷은 `goruda-photos-2026`(시드니)이다. 아래 `BUCKET`은 이 이름으로 바꾼다.

1. AWS 콘솔에서 서버와 같은 리전(시드니 `ap-southeast-2`)에 버킷을 만든다. 퍼블릭 액세스 차단은 모두 켜고, 기본 암호화는 SSE-S3로 둔다.
2. 버킷 > 권한 > CORS에 아래를 넣는다. 브라우저가 사진을 S3에 직접 올릴 때 필요하다.

```json
[{ "AllowedOrigins": ["https://goruda.kr"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3000 }]
```

3. 버킷 > 권한 > 버킷 정책에 아래를 넣어 EC2 인스턴스 역할(SSM에 쓰는 역할)에만 사진 폴더 권한을 준다. `ACCOUNT_ID`는 콘솔 오른쪽 위 계정 메뉴의 12자리 ID, `ROLE_NAME`은 EC2 > 인스턴스 > 보안 탭의 IAM 역할 이름이다. 같은 계정 안에서는 버킷 정책만으로 충분하다. 이 계정은 새 가입 방식(간소화 콘솔)이라 IAM 역할에 정책을 직접 붙이는 화면이 "고급 기능 활성화" 전에는 막혀 있다. 고급 기능 활성화는 되돌릴 수 없고 지출 한도가 사라지므로 이 작업을 위해 켜지 않는다.

```json
{ "Version": "2012-10-17", "Statement": [{
  "Sid": "GorudaServer", "Effect": "Allow",
  "Principal": { "AWS": "arn:aws:iam::ACCOUNT_ID:role/ROLE_NAME" },
  "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
  "Resource": ["arn:aws:s3:::BUCKET/media/*", "arn:aws:s3:::BUCKET/posters/*"] }] }
```

역할 이름을 바꾸거나 역할을 다시 만들면 이 정책의 `ROLE_NAME`도 바꿔야 한다. 저장할 때 "Invalid principal"이 나오면 계정 ID나 역할 이름이 틀린 것이다.

4. 운영 환경 파일에 `MEDIA_STORAGE=s3`, `S3_BUCKET=BUCKET`, `S3_REGION=ap-southeast-2`를 넣는다. 포스터도 보관하려면 이용 조건을 확인한 뒤 `POSTER_CACHE=1`을 넣는다. 위의 릴리스 절차대로 배포하고 다시 시작한다. 새 npm 패키지는 없다.
5. 앱에서 사진 한 장을 올려 보고, 버킷의 `media/` 아래에 파일이 생기는지 확인한다.
6. DB를 백업한 뒤 기존 base64 사진을 옮긴다. 먼저 `--dry-run`으로 수와 용량을 확인한다.

```bash
cd "$APP_ROOT/server"
node backend/admin.js media-migrate --dry-run
node backend/admin.js media-migrate
```

옮기기가 끝나면 서비스를 멈춘 상태에서 `sqlite3 "$DB_PATH" VACUUM`으로 DB 파일 크기를 줄이고 `PRAGMA quick_check`를 확인한다. 서버는 1시간마다 하루가 지나도 저장되지 않았거나 더 이상 쓰지 않는 사진(탈퇴·삭제 포함)을 S3에서 지운다.

## 장애 복구

1. 서비스 프로세스와 별도 DB 쓰기를 중지한다. 문제가 발생한 DB와 로그는 접근이 제한된 위치에 보존한다.
2. 스키마 검증이 성공했고 이전 코드가 확장된 스키마와 호환된다면 먼저 코드를 복구한다. `git switch --detach "$PREVIOUS_SHA"`, `npm --prefix server ci`, `pm2 restart "$PM2_APP"` 순서로 실행하고 트래픽을 열기 전에 다시 확인한다.
3. DB 복원이 필요한 경우 배포 이후 새 데이터가 있는지 확인한다. 신규 투표·설명·회원 데이터가 있으면 이전 백업으로 덮어쓰기 전에 보존 및 병합 방식을 결정한다. 배포 전 백업이 복구 기준으로 승인되면, 연결이 없는 상태에서 현재 DB 파일과 WAL/SHM을 함께 별도 위치에 보존하고 검증된 백업을 운영 경로에 복사한다. 소유자와 권한, `PRAGMA quick_check`를 확인한 후 이전 코드를 시작한다.
