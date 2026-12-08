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
5. `server`에서 `npm test`로 회귀 테스트를 실행하고 `npm run check`로 문법을 확인합니다. 선택적 브라우저 테스트는 `GORUDA_TEST_BROWSER=1`을 설정한 뒤 실행합니다. PowerShell에서는 `$env:GORUDA_TEST_BROWSER = '1'`을 사용합니다.
6. 관리자 명령줄(선택): `npm run admin -- <명령>` — `reviews`, `show <id>`, `approve <id>`, `reject <id>`, `approve-many`, `institutions`, `jobs`, `sync`(수집 작업 등록), `work`(대기 작업 바로 처리), `retry <id>`, `rediscover`, `history culture:<번호>`

### 휴대폰·카톡으로 테스트할 때 (HTTPS 필요)
카톡 인앱 브라우저, 서비스워커, `Secure` 쿠키는 HTTPS 주소가 필요합니다. 개발 PC를 잠깐 공개하려면 터널을 씁니다.

```bash
# 예: Cloudflare Tunnel (계정 없이 임시 주소)
cloudflared tunnel --url http://localhost:3001
# 나온 https://xxxx.trycloudflare.com 주소를 .env에 추가하고 서버 재시작
PUBLIC_ORIGINS=http://localhost:3001,https://xxxx.trycloudflare.com
```
허용할 서비스 주소는 `PUBLIC_ORIGINS`에 넣습니다. 외부에 공유하는 참여 링크의 기준 주소를 지정하려면 `PUBLIC_BASE_URL`도 설정합니다.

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
    easy-description.js  AI 쉬운 설명(기본 OpenAI, Gemini도 선택 가능). 생성 전에 AI가 MCP로 이용 기준을 읽고 판단
    mcp/source-policy-server.js  저작권·공공누리 기준 문서 MCP 서버(stdio). mcp/client.js는 고루다 서버 쪽 MCP 클라이언트
    prompts/source-usage-policy.md  전시 원문 이용 기준(법령·공공누리 공식 안내 요약 + 고루다 운영 기준)
    access-community.js  접근성 후기·질문·답변·수정 요청(/api/ut/access-community)
    exhibition-description.js  전시 원문 정리(문의·출처·예매 안내·일정표 잘라내기)
    auth.js, social-oauth.js   이메일·소셜 로그인
    worker.js, job-lease.js   수집 작업 등록·순환 실행·중단 복구
    culture-api.js, seoul-portal.js, exhibition-refresh.js   전시 목록·상세·원문 수집
    api-policy.js, collection-status.js   외부 API 오류·사용량·수집 상태
    accessibility-*.js, ai.js, network.js   배리어프리·AI·외부 요청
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
deploy/
  aws-release.md         AWS 배포·백업·복구 절차
```

## 코드 규칙

- **버전은 `server/package.json` 한곳**이 기준입니다. 올릴 때 `package-lock.json`(`npm install --package-lock-only`), `frontend/sw.js`의 `VERSION`, `frontend/ut-sw.js`의 `CACHE`, 이 README 제목을 같이 바꾸세요. 하나라도 빠지면 `tests/version.test.js`가 실패합니다. 관리자 수집 상태의 `version`은 package.json을 그대로 읽습니다.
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

- `AI_BACKGROUND_DAILY_REQUESTS`는 공급자 한도와 별개인 앱의 백그라운드 AI 일일 요청 예산입니다. 한국 시간 기준으로 집계합니다. 기본값 `0`에서는 캐시가 없는 백그라운드 요청을 보류합니다. 공급자 콘솔에서 실제 한도를 확인하고 지원자 요청 여유를 남긴 값으로 설정하세요.
- 설정 누락으로 보류된 작업은 설정을 반영한 프로세스에서 다시 선택됩니다. 인증·권한 또는 결제 확인으로 보류된 경우 설정을 확인한 뒤 `node server/backend/admin.js resume-api <culture|naver|naver_local|openai|gemini>`로 해제할 수 있습니다.
- `node server/backend/admin.js job-attempts <작업ID>`에서 종료된 작업도 시도별 결과를 볼 수 있습니다. 관리자 수집 상태 API는 당일 제공자별 요청·성공·실패·한도 초과 집계를 제공합니다.
- 서버 프로세스마다 워커 하나가 실행됩니다. 같은 SQLite 파일을 쓰는 여러 프로세스는 작업별 실행 토큰으로 소유권을 확인합니다. 작업 임대는 60초이며 정상 실행 중 10초마다 갱신합니다. 세 번째 중단이 감지된 작업은 `admin_review`에서 멈춥니다. 중단 원인을 확인한 뒤 `node server/backend/admin.js retry <작업ID>`로 다시 등록할 수 있습니다.
- `jobs`에서 생성·등록·실행 시작·종료 시각과 종료 사유를 확인합니다. 이전 데이터에서 확인할 수 없는 시각과 종료 사유는 빈 값입니다. `job-attempts`의 복구 감지 시각은 실제 중단 시각과 별개입니다.
- `node server/backend/admin.js generate-easy-exhibitions --dry-run`은 기존 원문을 포함해 자동 생성 후보를 집계합니다. `--dry-run`을 빼면 기존 워커 큐에만 등록합니다. 관리자는 `GET /api/super-admin/collection/easy-descriptions`에서 항목별 원문·캐시·작업 상태를 확인할 수 있습니다.
- 자동 생성과 지원자 직접 AI 생성은 같은 3단계를 거칩니다. (1) 서버가 원문·출처 URL·출처 채널·언어·공공누리 유형·관리자 기록을 AI에 전달하고, AI가 MCP 도구 `get_source_usage_policy`로 `server/backend/prompts/source-usage-policy.md`를 읽어 이용 조건을 `confirmed`(이용 조건 확인됨)·`conditional`(조건을 지키면 이용 가능)·`needs_review`(추가 확인 필요)·`restricted`(이용 제한)로 판단합니다. (2) 영어 원문이면 한국어로 번역합니다. (3) 쉬운 설명 규칙으로 생성합니다. `confirmed`·`conditional`일 때만 생성합니다.
- 서버는 AI 판단을 그대로 믿지 않습니다. MCP 서버가 호출마다 만든 영수증(receipt)·기준 버전·문서 해시가 AI 답과 같고, 인용한 조항 번호가 기준 문서에 있어야 판단을 저장합니다(`gw_easy_source_judgments`). 공공누리 유형이 없다는 이유만으로는 막지 않습니다. 관리자 기록이 AI 판단보다 우선합니다. 관리자의 `restricted`·`kogl3`·`kogl4`·`review_required` 기록이 있는 원문은 AI에 보내지 않고 막으며, AI 판단은 관리자 기록을 바꾸지 않습니다. AI 판단은 법률 전문가의 최종 판단이 아닙니다.
- 기준 문서를 고치면 `policy_version`을 올립니다. 판단은 원문 버전·기준 버전·관리자 기록마다 따로 저장되므로 버전을 올리면 다시 판단합니다. MCP 서버는 `node server/backend/mcp/source-policy-server.js`로 단독 실행할 수 있어 다른 MCP 클라이언트(MCP Inspector 등)로도 확인할 수 있습니다.
- `node server/backend/admin.js allow-easy-source <전시ID> <HTTPS-근거-URL>`은 변경, 공개 및 AI 처리에 필요한 조건을 실제로 확인한 담당자가 현재 원문 버전에 한해 사용합니다.
- `node server/backend/admin.js record-easy-permission <전시ID> <조건> <HTTPS-근거-URL>`은 권리 조건을 기록합니다. 조건은 `kogl0`–`kogl4`, `restricted`, `review_required`, `unconfirmed`입니다. 0유형은 바로 이용 가능, 1·2유형은 AI 판단에 유형 정보로 전달(출처표시·비상업 조건), 3·4유형은 변경금지로 막습니다. 관리자 조회의 `permission`과 `cacheReview`는 원문 검증 여부와 별개입니다. 이용허락 기록이 없는 기존 캐시는 검토 대상으로 표시하고 기존 열람 동작을 유지합니다. 변경금지나 사용 제한을 기록한 자료의 AI 캐시는 표시하지 않고 DB에는 보존합니다.
- 자동 쉬운 설명은 기존 일일 AI 예산을 공유하며 `AI_BACKGROUND_EASY_CONCURRENCY`로 같은 DB의 동시 작업 수를 제한합니다. 기본값은 1이며 0이면 자동 쉬운 설명 작업을 일시 중지합니다.

네이버 지도·네이버 검색 **링크**(API 아님)는 화면에서 위치 확인용으로만 씁니다.

네이버 검색 캐시는 빈 결과 24시간, 후보가 있는 결과 168시간을 기본으로 사용합니다. `NAVER_EMPTY_CACHE_HOURS`, `NAVER_RESULT_CACHE_HOURS`로 조정합니다. 백그라운드 전시 검색은 `NAVER_BACKGROUND_SPACING_SECONDS` 간격으로 제한하며, 관리자 검색을 포함한 웹·지역 검색은 한국 시간 기준 하루 100회 한도를 공유합니다. 읽기 전용 브라우저 점검은 저장된 캐시를 활용합니다. 새로운 API 검색은 호출량을 기록하는 관리자 검색 경로를 사용합니다.

## 서버 API

**Bearer 토큰 (/main 앱, Expo 앱 공용)**

| 메서드·경로 | 설명 |
|---|---|
| `POST /api/mobile/register` · `login`, `GET me`, `POST logout` | 지원자(worker)·참여자(participant) 계정. 가입할 때 `role`(`worker`/`participant`) 필수 |
| `GET·POST /api/worker/explanations/:eventId` | 지원자별 쉬운 설명 |
| `GET·POST /api/worker/photo-gallery/:eventId` | 지원자 사진(최대 10장) + 원래 사진 포함 여부 |
| `GET·POST /api/worker/photos/:eventId` | 대표 사진 1장(예전 방식) |
| `GET /api/worker/accessibility-check`, `POST accessibility-test` | 배리어프리 연결 점검 |
| `POST /api/easy-description/:eventId` · `GET` 호환 경로 | 지원자 AI 쉬운 설명 요청. 유효한 기존 초안을 재사용하며, 새 생성 전에 AI가 MCP 기준 문서로 원문 이용 조건을 판단합니다(응답의 `usageJudgment`). 막힌 경우 `SOURCE_USAGE_REVIEW`(AI 추가 확인 필요)·`SOURCE_USAGE_RESTRICTED`(AI 이용 제한)·`SOURCE_PERMISSION_REQUIRED`(관리자 기록) 코드를 돌려줍니다. |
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

**쿠키 (/explore)**: `/api/auth/*`, `/api/oauth/*`

**공개 조회**: `GET /api/status` (서버 응답 확인), `GET /api/events`, `GET /api/events/:id`

**관리자 쿠키** (`admin/backend/routes.js`)

| 메서드·경로 | 설명 |
|---|---|
| `POST /api/super-admin/login` · `logout`, `GET me` | 관리자 로그인 |
| `POST /api/super-admin/collection/sync` | 관리자 세션과 동일 출처를 확인한 뒤 공공 문화 API 수집을 큐에 등록합니다. 프로세스당 15분에 5회로 제한하며 동일 조건의 작업을 중복 등록하지 않습니다. |
| `GET /api/super-admin/collection/status` | 출처·지역별 수집 결과, 작업 큐, API 사용량, 원문·검증 원문·쉬운 설명 확보율 |
| `GET /api/super-admin/collection/easy-descriptions` | 전시별 원문 검증, 이용허락, AI 캐시 검토 상태 및 생성 작업 상태 |
| `GET /api/super-admin/events?q=&page=&status=` , `GET·PUT event/:id` | 전시 목록(`status`: `ongoing` 진행 중·`upcoming` 예정·`ended` 종료, 화면 기본값은 진행 중)·상세 확인·수정 |
| `GET /api/super-admin/accessibility-requests`, `PUT accessibility/:id` | 접근성 수정 요청 확인·배리어프리 정보 수정 |
| `GET /api/super-admin/naver/status` | 네이버 키 설정·오늘 사용량/한도·검색 결과별 캐시·만료 및 무효화·재검색 대기·최근 검색과 다음 가능 시각·실패 분류 |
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

공개 `GET /api/events`는 SQLite에 수집된 전시를 조회합니다. 외부 수집은 서버 일정 또는 관리자 수집 요청으로 등록합니다. 이전 `POST /api/search` 수집 경로는 폐기됐습니다.

| 출처 | 역할 |
|---|---|
| 한국문화정보원 공공 문화 API | `realm2`에서 서울·경기 전시 목록을 가져오고 `detail2`에서 전시별 정보를 보완합니다. 원문은 `contents1`을 정제해 사용합니다. 기본 수집 간격은 24시간입니다. |
| 서울문화포털·기관 공식 목록 | 일일 작업에서 전시를 찾고 상세 페이지의 제목·장소·일정 등을 확인합니다. 같은 공식 출처의 변경을 반영하고, 출처 충돌이나 관리자 승인값과의 충돌은 검토 대상으로 기록합니다. |
| 네이버 검색 | 공식 원문이나 상세 링크가 부족한 전시의 후보를 찾습니다. 검색 결과 요약문은 공식 원문으로 저장하지 않습니다. |
| `공식홈페이지.csv` | 기관명·시설 ID·주소·별칭·공식 사이트 및 목록 URL·편의시설을 관리하는 기준표입니다. 전시 일정, 제목, 원문은 각 수집 출처에서 가져옵니다. CSV는 서버 시작 또는 `npm run admin -- import-venues`에서 반영합니다. |

기존 전시와 일치하면 전시 ID를 유지합니다. 빈 응답이나 목록 누락만으로 전시를 취소하거나 삭제하지 않습니다. 공식 취소가 확인된 전시는 새 선택에서 제외하고 기존 기록은 보존합니다.

워커는 11개 차례를 순환해 공공 API 수집, 상세·원문 보완, 공식 목록, 추천 분류, 쉬운 설명 등에 실행 기회를 배분합니다. 상세·원문 보완에는 진행 중·예정 전시 우선 차례와 등록 순서 차례가 있습니다. 추천 분류는 서비스 노출 조건과 현재 입력 해시를 확인한 뒤 등록합니다. 원문 수집과 AI 생성은 별도 작업이므로 생성만 실패하면 AI 작업을 재시도합니다.

관리자 화면의 `lastCompleteSync`는 검색어와 지역 제한 없이 등록한 **같은 공공 API 배치에서 서울과 경기 모두 성공했을 때** 갱신됩니다. 빈 응답과 부분 수집은 별도로 기록합니다. 새 수집 이력이 없는 DB에는 확인된 전체 완료 시각이 표시되지 않습니다.

`server`에서 `npm run admin -- sync-seoul`과 `npm run admin -- sync-official-venues`로 각각의 목록을 즉시 수집할 수 있습니다. `npm run admin -- fill-exhibitions`는 기존 정보가 부족한 전시를 보완합니다. 이 명령들은 외부 요청을 보내고 지정된 DB를 갱신합니다.

## 쉬운 설명 표시

- 당사자 전시 상세는 지원자가 직접 저장한 설명을 우선 표시하고, 저장된 설명이 없으면 현재 입력에 맞는 표시 가능한 AI 캐시를 사용합니다. 쉬운 설명이 없으면 안내 문구를 표시합니다.
- 지원자는 공식 전시 설명을 기본으로 보고 `AI로 생성하기`를 눌러 AI 초안을 요청합니다. 기존 AI 캐시, 지원자 저장 설명, 투표에 복사된 설명은 각각 별도로 관리합니다.
- 새 AI 생성에는 원문 버전별 관리자 이용허락이나 AI 이용 조건 판단(MCP 기준 문서, `confirmed`·`conditional`)이 필요합니다. 이용허락 기록이 없는 유효한 예전 캐시는 관리자 검토 대상으로 표시하며, 개별 제한이 기록되면 해당 캐시 표시를 중단합니다. 기존 미확인 캐시 전체의 표시를 보류하는 정책은 적용하지 않았습니다.

## 운영 배포

[AWS 배포·복구 절차](deploy/aws-release.md)에 Session Manager 접속, 운영 SQLite 백업, 마이그레이션, PM2 전환과 장애 복구 순서를 정리했습니다. 환경변수 이름과 기본값은 [server/.env.example](server/.env.example)을 참고하세요.
