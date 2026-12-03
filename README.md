# 고루다 — 문화예술을 함께 고르는 앱 (v1.3.2)

지원자가 그룹을 만들어 참여자를 초대하고, 전시 후보를 고르고 쉬운 설명을 붙여 그룹에 보내면, 참여자가 사진에 스티커(좋아요·모르겠어요·싫어요)를 붙여 마음을 표현하고, 지원자가 응답을 보고 방문을 결정하는 웹앱입니다.

## 실행

1. **Node.js 22 이상** 설치 (SQLite는 Node 내장 `node:sqlite`를 씁니다. 별도 DB 설치 없음)
2. `server/.env.example`을 복사해 `server/.env`를 만들고 키를 채웁니다. **`.env`는 ZIP·깃에 넣지 마세요.**
3. 실행
   - Windows: `start_windows.bat` 더블클릭
   - 직접: `cd server && npm install && npm start`
4. 접속
   - 지원자·참여자 앱: http://localhost:3001/main (`/`로 들어가도 이동. 예전 주소 `/ut`, `/ut.html?join=…`도 쿼리를 유지한 채 `/main`으로 이동)
   - 당사자 링크 화면: 지원자가 만든 `/j/<코드>` 링크로 들어가면 http://localhost:3001/play
   - 관리자: http://localhost:3001/admin (`admin/backend/admin-credentials.json`의 계정. 이 파일은 깃에 넣지 않으니 처음 설치할 때 저장소 최상위 폴더에서 아래 명령으로 만듭니다. 비밀번호를 바꿀 때도 같은 명령을 씁니다)
     ```bash
     node -e "require('./server/backend/auth').passwordHash(process.argv[2]).then(h=>require('fs').writeFileSync('admin/backend/admin-credentials.json',JSON.stringify({username:process.argv[1],password_hash:h},null,2)+'\n'))" <아이디> <비밀번호>
     ```
   - 일반 탐색 화면(이메일 로그인): http://localhost:3001/explore
5. 확인: `npm test`(테스트 45개), `npm run check`(문법 검사), `npm run format`(코드 형식 맞추기, prettier)
6. 관리자 명령줄(선택): `npm run admin -- <명령>` — `reviews`, `show <id>`, `approve <id>`, `reject <id>`, `approve-many`, `institutions`, `jobs`, `sync`(수집 작업 등록), `work`(대기 작업 바로 처리), `retry <id>`, `rediscover`, `history culture:<번호>`

### 휴대폰·카톡으로 테스트할 때 (HTTPS 필요)
카톡 인앱 브라우저, 서비스워커, `Secure` 쿠키는 HTTPS 주소가 필요합니다. 개발 PC를 잠깐 공개하려면 터널을 씁니다.

```bash
# 예: Cloudflare Tunnel (계정 없이 임시 주소)
cloudflared tunnel --url http://localhost:3001
# 나온 https://xxxx.trycloudflare.com 주소를 .env에 추가하고 서버 재시작
PUBLIC_ORIGINS=http://localhost:3001,https://xxxx.trycloudflare.com
```
`PUBLIC_ORIGINS`에 없는 주소로 들어오면 쿠키를 쓰는 기능(/j 링크, /play, 이메일 로그인, 관리자)이 403으로 막힙니다. 당사자 링크 주소도 이 값으로 만들어집니다.

## 서버 자동 배포(EC2)

`main`에 푸시하면 GitHub Actions(`.github/workflows/deploy.yml`)가 테스트를 돌리고, 통과하면 EC2에 SSH로 들어가 `deploy/ec2-deploy.sh`를 실행합니다(새 코드 받기 → 패키지가 바뀌었으면 설치 → `pm2 restart goruda` → `/main` 응답 확인). 아래 설정 전에는 테스트만 돌고 배포는 건너뜁니다. EC2에서는 저장소가 `/home/ubuntu/goruda`에 있고 서버는 pm2 프로세스 `goruda`로 돕니다.

**처음 한 번(EC2에서)**
1. 실제 DB를 저장소 밖으로 옮깁니다. 저장소의 `server/data/museum.sqlite3`는 '공개용 전시 DB 사본'이라 배포 때마다 덮어써집니다.
   ```bash
   cd /home/ubuntu/goruda/server
   pm2 stop goruda
   mkdir -p ~/goruda-data
   cp -p data/museum.sqlite3* ~/goruda-data/      # -wal, -shm 파일이 있으면 함께
   sed -i 's#^MUSEUM_DB=.*#MUSEUM_DB=/home/ubuntu/goruda-data/museum.sqlite3#' .env
   pm2 restart goruda --update-env
   ```
   `MUSEUM_DB`가 저장소 밖 절대 경로가 아니면 배포 스크립트가 아무것도 바꾸지 않고 멈춥니다.
2. 배포 전용 SSH 키를 만들고 공개키를 등록합니다: `ssh-keygen -t ed25519 -f ~/.ssh/goruda-deploy -N ""` 후 `cat ~/.ssh/goruda-deploy.pub >> ~/.ssh/authorized_keys`. 개인키(`~/.ssh/goruda-deploy`) 내용은 3번에 넣고 서버에서 지웁니다.

**처음 한 번(GitHub 저장소 Settings → Secrets and variables → Actions)**
3. Secrets: `EC2_HOST`(퍼블릭 IP나 주소), `EC2_USER`(`ubuntu`), `EC2_SSH_KEY`(2번 개인키 전체)
4. Variables: `EC2_APP_DIR` = `/home/ubuntu/goruda`. pm2 이름이 `goruda`가 아니면 `EC2_SERVICE`도 넣습니다.
5. EC2 보안 그룹이 GitHub Actions에서 들어오는 SSH(22번)를 허용해야 합니다.

배포 결과는 GitHub의 Actions 탭에서 봅니다. 수동으로 다시 돌리려면 Actions → 'EC2 자동 배포' → Run workflow. 서버에서 손으로 고친 추적 파일은 배포 때 GitHub 내용으로 돌아갑니다(`.env`, 관리자 계정 파일, 저장소 밖 DB는 그대로).

## 폴더 구조

```
server/
  backend/
    server.js            라우트 연결·정적 파일
    config.js            .env 읽기(Node 내장 loadEnvFile)·설정값 범위 검사
    core.js              공용 도우미(시각·ID·필드 정의)
    admin.js             관리자 명령줄(npm run admin)
    recommend.js, regions.js   주제 분류·지역 이름 정리
    http.js              응답·쿠키·JSON·속도 제한 도우미
    events.js            전시 목록·상세·상태
    cards.js             쉬운 카드 데이터(투표 열 때 설명·사진 복사)
    mobile-auth.js       지원자·참여자 계정(Bearer 토큰)
    ut-routes.js         /api/ut, /api/worker
    play.js              [B] 링크 진입·스티커 응답·방문 결정·당사자 홈·지원자 메시지 읽음/답장
    easy-description.js  AI 쉬운 설명(기본 OpenAI, Gemini도 선택 가능)
    access-community.js  접근성 후기·질문·답변·수정 요청(/api/ut/access-community)
    exhibition-description.js  전시 원문 정리(문의·출처·예매 안내·일정표 잘라내기)
    auth.js, social-oauth.js   이메일·소셜 로그인
    worker.js, culture-api.js, accessibility-*.js, ai.js, network.js   수집·외부 API
    schema.sql           모든 테이블(관리자 테이블 포함, 서버 시작 시 자동 생성)
    database.js          SQLite 열기 + 빠진 컬럼 자동 추가
    tests/               node:test 테스트
  frontend/
    ut.html, ut.js, ut.css        지원자·참여자 앱
    ut-play.js                    [B] 결과 화면 아래 패널(참여자 링크·응답 현황·조율·방문 결정)
    play.html, play.js, play.css  [B] 당사자 화면(스티커 고르기)
    index.html, app.js, styles.css  일반 탐색 화면(/explore)
    auth.html, auth-client.js, auth.css   이메일·소셜 로그인 화면
    pwa.js, sw.js, ut-sw.js, offline.html, *.webmanifest, icons/   PWA(설치·오프라인)
  tools/                 공식 소개 원문 검사·가져오기 스크립트(Python, 서버와 별개로 손으로 실행)
    enrich_sources.py    전시 공식 페이지 검사 → reports/
    review_split.py      검사 결과를 일치·불일치·오류 CSV로 나누기
    source_prepare.py    검토용 후보 CSV 만들기
    import_verified.py   사람이 확인한 원문만 DB에 넣기(넣기 전 백업)
  data/museum.sqlite3    전시·사용자 데이터
admin/
  backend/
    routes.js            /api/super-admin/* (일반 라우트와 분리)
    super-admin.js       관리자 로그인·세션(계정은 admin-credentials.json, 가입 경로 없음)
    naver-search.js      네이버 웹문서 검색
    naver-auto.js        공식 페이지 후보 자동 찾기(연도·회차 확인 후 보수적으로 추출)
    museum-websites.js, museum-websites.json   서울·경기 박물관·미술관 공식 사이트 목록(원문 찾기에 사용)
  frontend/              admin-console.html·js·css (/admin)
```

## 코드 규칙

- **버전은 `server/package.json` 한곳**이 기준입니다. 올릴 때 `package-lock.json`(`npm install --package-lock-only`), `frontend/sw.js`의 `VERSION`, `frontend/ut-sw.js`의 `CACHE`, 이 README 제목을 같이 바꾸세요. 하나라도 빠지면 `tests/version.test.js`가 실패합니다. `/api/status`의 `version`은 package.json을 그대로 읽습니다.
- HTML에 `?v=` 캐시 문자열을 붙이지 않습니다. 서버가 ETag로 바뀐 파일을 바로 내려줍니다.
- 테이블은 `schema.sql`에만 정의합니다. 예전 DB에 컬럼을 더할 때는 `database.js`의 `ADDED_COLUMNS`에 한 줄 추가합니다.
- 공용 도우미(오류, JSON 읽기, 쿠키, 해시, 토큰, 속도 제한)는 `backend/http.js`에서 가져다 씁니다.
- 형식은 저장소 맨 위의 `.prettierrc.json`(한 줄 120자)과 `.editorconfig`를 따릅니다. `npm run format`으로 맞춥니다.

## 외부 API

| API | 용도 | .env 키 |
|---|---|---|
| 공공데이터포털 · 한국문화정보원 「한눈에보는문화정보조회서비스」 (`apis.data.go.kr/B553457/cultureinfo`, `realm2`·`detail2`) | 서울·경기 전시 목록과 상세 수집 | `DATA_SERVICE_KEY` |
| 한국문화정보원 「전국 배리어프리 문화예술관광지」 (`api.odcloud.kr/api/15111386`) | 장소별 편의시설(출입구·휠체어·화장실·주차) | `ACCESSIBILITY_SERVICE_KEY` |
| OpenAI Responses API (`api.openai.com`) | 쉬운 글, 전시 분류, 관리자 기관 출처 후보 검색 | `OPENAI_API_KEY`, `AI_PROVIDER=openai`, `AI_MODEL=gpt-5.6-luna` |
| 네이버 검색 API(웹문서) (`naverapihub.apigw.ntruss.com/search/v1/webkr`) | 소개 글이 없는 전시의 공식 페이지 후보 찾기(관리자) | `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET` |
| 카카오 로그인 | `/main` 지원자·참여자 가입 및 로그인, `/explore` 로그인 | `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` |

AI 기본값은 **OpenAI**(`AI_PROVIDER=openai`, `AI_MODEL=gpt-5.6-luna`)이고 `OPENAI_API_KEY`를 씁니다. Gemini로 돌리려면 `AI_PROVIDER=gemini`와 `GEMINI_API_KEY`를 넣습니다(모델 기본값 `gemini-3.5-flash-lite`, 예전 이름 `GEMINI_MODEL`도 읽지만 `AI_MODEL`이 우선). 두 제공자 모두 응답 출력 한도는 4000토큰입니다. 이미 만든 쉬운 글 캐시는 제공자를 바꿔도 그대로 다시 씁니다. 수집 설정(`LOOKBACK_DAYS`, `LOOKAHEAD_DAYS`, `SYNC_INTERVAL_HOURS` 등)은 `server/.env.example`을 보세요. 각 API 제공자의 계정별 요청 한도는 적용됩니다.

네이버 지도·네이버 검색 **링크**(API 아님)는 화면에서 위치 확인용으로만 씁니다.

## 서버 API

**Bearer 토큰 (/main 앱, Expo 앱 공용)**

| 메서드·경로 | 설명 |
|---|---|
| `POST /api/mobile/register` · `login`, `GET me`, `POST logout` | 지원자(worker)·참여자(participant) 계정. 가입할 때 `role`(`worker`/`participant`) 필수 |
| `GET·POST /api/worker/explanations/:eventId` | 지원자별 쉬운 설명 |
| `GET·POST /api/worker/photo-gallery/:eventId` | 지원자 사진(최대 10장) + 원래 사진 포함 여부 |
| `GET·POST /api/worker/photos/:eventId` | 대표 사진 1장(예전 방식) |
| `GET /api/worker/accessibility-check`, `POST accessibility-test` | 배리어프리 연결 점검 |
| `GET /api/easy-description/:eventId` | AI 쉬운 설명 초안 |
| `GET·POST /api/ut/groups` `{name}` | 그룹 목록(지원자: 내가 만든 그룹·구성원 / 참여자: 가입한 그룹), 그룹 만들기(지원자만) |
| `POST /api/ut/groups/:id/leave` | 그룹 해제(참여자) |
| `DELETE /api/ut/groups/:id` | 그룹 삭제(지원자). 구성원 모두 빠지고 진행 중인 그룹 투표는 끝남. 기록은 남음 |
| `GET·POST /api/ut/sessions` `{eventIds, durationMinutes, groupId}`, `POST /api/ut/sessions/:id/close` | 투표 목록·열기·끝내기. `groupId`가 있으면 그룹 구성원에게 자동 초대 |
| `POST /api/ut/join` `{code}` | 그룹 참여 코드면 그룹 가입(`{group}`), 예전 투표 참여 코드면 `/play` 주소를 돌려줌 |
| `GET /api/ut/results/:id` | 결과(최신 라운드) |
| `GET /api/ut/access-community/visits` | 지원자의 방문 기록과 답변을 기다리는 질문 수 |
| `GET /api/ut/access-community/:eventId` | 장소별 접근성 후기·질문·답변 |
| `POST /api/ut/access-community/:eventId/{review,question,answer,request}` | 후기(사진 포함)·질문·답변·시설 정보 수정 요청 작성. 후기·답변은 실제 방문일 필수, 답변은 방문을 결정한 장소만 |
| `PUT·DELETE /api/ut/access-community/:eventId/{review,question}/:postId` | 내 후기·질문 수정·삭제(질문을 지우면 달린 답변도 삭제) |
| `POST /api/ut/vote` | 예전 즉시 저장 방식(Expo 앱 호환용으로만 남김) |

**[B] 당사자 링크·응답·결정** (`backend/play.js`)

| 메서드·경로 | 누가 | 설명 |
|---|---|---|
| `POST /api/play/sessions/:id/participants` `{alias}` | 지원자 | 당사자 만들기 + 개인 링크 발급 |
| `POST /api/play/groups/:id/participants` `{alias}` 또는 `{clientId}` | 지원자 | 그룹 개인 링크 발급·재발급(현재 화면에는 연결되어 있지 않음) |
| `POST /api/play/clients/:id/links` `{sessionId}` | 지원자 | 새 링크 발급 |
| `GET /api/play/sessions/:id` | 지원자 | 라운드·참여자별 확정 응답·조율용 사실(좋아요 0개/여러 개 등)·결정 기록 |
| `POST /api/play/sessions/:id/decisions` `{decision, eventId?, reason}` | 지원자 | 방문(visit)/보류(hold)/안 감(skip). 보류·안 감은 이유 필수 |
| `POST /api/play/sessions/:id/rounds` `{eventIds, reason}` | 지원자 | 조율·재선택용 새 라운드 |
| `GET /j/:code` | 당사자 | 링크 진입 → HttpOnly 쿠키 → `/play` |
| `GET /api/play/me` | 당사자 | 홈: 고를 것·고른 것·가기로 한 곳 |
| `GET /api/play/rounds/:id` | 당사자 | 카드 세트 |
| `POST /api/play/rounds/:id/confirm` `{answers:[{eventId, value}]}` | 당사자 | 선택 완료·고치기(전체 필수, 새 제출로 추가) |
| `POST /api/play/messages/read` `{ids}` | 당사자 | 지원자 메시지 읽음 표시(최대 30개) |
| `POST /api/play/messages/:id/reply` `{reply}` | 당사자 | 메시지에 한 번 답장: `like`(좋아요)·`dislike`(싫어요)·`think`(생각해 볼게요) |
| `POST /api/play/logout` | 당사자 | 이 기기에서 나가기 |

**쿠키 (/explore)**: `/api/auth/*`, `/api/oauth/*`, `GET /api/status`, `GET /api/events`, `GET /api/events/:id`, `POST /api/search`

**관리자 쿠키** (`admin/backend/routes.js`)

| 메서드·경로 | 설명 |
|---|---|
| `POST /api/super-admin/login` · `logout`, `GET me` | 관리자 로그인 |
| `GET /api/super-admin/events?q=&page=&status=` , `GET·PUT event/:id` | 전시 목록(`status`: `ongoing` 진행 중·`upcoming` 예정·`ended` 종료, 화면 기본값은 진행 중)·상세 확인·수정 |
| `GET /api/super-admin/accessibility-requests`, `PUT accessibility/:id` | 접근성 수정 요청 확인·배리어프리 정보 수정 |
| `GET /api/super-admin/naver/status` | 네이버 키 설정 여부·오늘 사용량/한도·검색·승인·자동 찾기 집계 |
| `GET naver/event/:id`, `POST naver/search/:id`, `POST naver/approve/:id` | 공식 페이지 후보 검색·승인 |

## 그룹 (지원자·참여자)

- **회원가입**: 첫 화면에서 '문화활동 참여자' 또는 '지원자'를 고른 뒤 아이디나 소셜 계정(카카오·구글)으로 가입합니다.
- **지원자**: `👥 그룹` 탭에서 그룹명을 쓰고 '참여 코드 만들기'를 누르면 6자리 참여 코드와 초대 링크(`/main?join=코드`)가 나옵니다. 그룹 카드에서 초대 링크 공유·참여 코드 복사를 할 수 있습니다.
- **참여자**: 가입 후 '참여 코드 입력하기'에 코드를 넣거나 초대 링크로 들어오면 그룹에 들어갑니다. 홈의 '다른 그룹 가입'으로 여러 그룹에 들어갈 수 있습니다.
- 지원자가 투표를 열 때 받을 그룹을 고릅니다. 그룹 구성원에게는 참여 코드 없이 자동으로 보이고, 마감 전에 새로 가입한 참여자에게도 보입니다.
- 투표를 끝내도 그룹은 유지됩니다. 이전 투표의 응답·결과는 그대로 쌓입니다.
- **그룹 해제(참여자)**: 그 그룹의 새 투표는 더 보이지 않고 고를 수도 없습니다. 이미 고른 기록은 '내 선택'에 남습니다.
- **그룹 삭제(지원자)**: 모든 참여자에게서 그룹이 사라지고, 진행 중인 그 그룹 투표는 끝납니다. 이전 투표 기록과 결과는 그대로 남고, 지원자 '결과' 화면에 `그룹명(종료된 그룹)`으로 보입니다. 삭제된 그룹의 코드로는 더 가입할 수 없습니다.
- 테이블: `ut_groups`(그룹·참여 코드), `ut_group_members`(계정 구성원), `ut_group_guests`(개인 링크 참여자, 지금은 API로만 생성), `ut_sessions.group_id`(그룹으로 연 투표).
- 투표 하나에 전시를 1~10개 담을 수 있습니다. 지원자 '결과' 화면은 진행 중/종료된 투표 탭으로 나뉘고, 투표를 끝내면 종료된 투표 탭으로 넘어갑니다.

## 응답·결정 규칙 (B)

- 링크 코드는 14일 동안 여러 번 쓸 수 있고 DB에는 해시만 저장합니다(카톡 인앱 → 기본 브라우저로 다시 열어도 이어짐).
- 확정 전 스티커는 그 기기의 브라우저 저장소에만 두고, 다시 열면 복원합니다.
- `play_responses`, `play_decisions`는 **추가만** 됩니다(DB 트리거가 수정·삭제를 막음).
- 선택 완료 뒤에도 완료 화면에서 스티커를 옮기거나 '다시 고르기'로 고칠 수 있습니다. 고칠 때마다 새 제출로 쌓이고 가장 최근 제출이 유효합니다(투표가 끝나거나 새 라운드가 생기면 더 못 고침).
- 지원자가 후보를 바꾸려면 새 라운드를 만듭니다. 화면에는 최신 라운드만 보이고 이전 라운드는 기록으로 남습니다.
- 지원자가 보낸 메시지는 참여자 화면 🔔에 안 읽은 개수로 표시됩니다. 참여자는 메시지마다 한 번 답장할 수 있고, 지원자는 결과 화면에서 안 읽은 답장부터 봅니다.
- 사진 사이 제한(좋아요 1개만 등)은 없습니다. 방문 결정은 지원자가 직접 하고, 좋아요 수로 자동 확정하지 않습니다.
- `clients` 테이블은 A 라인(당사자 프로필) 소유입니다. B는 별칭만 쓰는 최소 형태로 먼저 만들었으니, A는 `ALTER TABLE`로 컬럼을 추가하면 됩니다.
- 카드 내용은 `cards.js`의 `card()` 한 곳에서 만듭니다. A의 승인된 카드 데이터가 생기면 이 함수만 바꾸면 됩니다.

## 자동 수집
신규 전시는 공공 문화 API, 서울문화포털 공개 전시 목록, CSV에 지정한 공식 전시 목록으로 등록합니다. 서울문화포털과 공식 목록은 서버의 일일 수집 작업에서 갱신합니다. 전시 소개는 전시장 CSV의 공식 사이트·전시 목록, 공공 API 상세, 서울문화포털 상세, 네이버 웹문서 검색 순으로 확인합니다. 확인된 소개가 있으면 자동 작업에서 재사용하고, 실패한 탐색은 재시도 간격을 둡니다.

`server`에서 `npm run admin -- sync-seoul`, `npm run admin -- sync-official-venues`로 신규 출처를 즉시 수집할 수 있습니다. `npm run admin -- fill-exhibitions`는 서비스 전시 전체에서 비어 있는 전시 소개·요금·문의를 확인합니다. 기존 값과 관리자 승인 원문을 보존합니다.

프로젝트 루트의 `공식홈페이지.csv`는 서버 시작 시 반영됩니다. 실행 중인 서버의 DB에는 `cd server` 뒤 `npm run admin -- import-venues`로 적용할 수 있습니다. 기존 시설의 `시설 ID`는 유지하고 공식 주소나 편의시설을 갱신하세요. 필요한 경우 `별칭`(세미콜론으로 구분), `배리어프리 확인일`, `전시 목록 URL`을 추가할 수 있습니다. 프로그램의 편의시설 표시는 출입문·휠체어 대여·화장실·전용 주차장과 CSV 상세정보를 사용합니다. CSV가 반영된 DB에서는 공공 배리어프리 목록의 자동 갱신을 중단합니다.
