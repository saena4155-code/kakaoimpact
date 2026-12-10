
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,seq TEXT UNIQUE NOT NULL,fields TEXT NOT NULL,created TEXT,last_seen TEXT,api_checked TEXT,official_checked TEXT);
CREATE TABLE IF NOT EXISTS gw_exhibition_duplicate_links(
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  representative_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  display_fields TEXT
);
CREATE INDEX IF NOT EXISTS gw_exhibition_duplicate_representative ON gw_exhibition_duplicate_links(representative_id);
-- 관리자가 직접 "같은 전시"로 묶은 기록. 자동 통합(gw_exhibition_duplicate_links)은 수집 때마다 새로 계산되므로
-- 이 표에 따로 두고 reconcile이 매번 다시 반영한다. event_id가 숨겨지고 representative_id가 남는다.
CREATE TABLE IF NOT EXISTS gw_exhibition_manual_merges(
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  representative_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  actor TEXT NOT NULL DEFAULT 'super-admin',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gw_exhibition_duplicate_reviews(
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(event_id,other_id)
);
CREATE TABLE IF NOT EXISTS institutions(id TEXT PRIMARY KEY,name TEXT,api_place_url TEXT,api_address TEXT,api_phone TEXT,official_url TEXT,approved_hosts TEXT DEFAULT '[]',status TEXT DEFAULT 'pending',evidence TEXT DEFAULT '{}',updated TEXT);
CREATE TABLE IF NOT EXISTS links(event_id TEXT PRIMARY KEY REFERENCES events(id),institution_id TEXT REFERENCES institutions(id));
CREATE TABLE IF NOT EXISTS facility_social_channels(
  institution_id TEXT PRIMARY KEY REFERENCES institutions(id),
  instagram_url TEXT NOT NULL DEFAULT '', instagram_username TEXT NOT NULL DEFAULT '',
  blog_url TEXT NOT NULL DEFAULT '', blog_verification_source TEXT NOT NULL DEFAULT '', facebook_url TEXT NOT NULL DEFAULT '',
  sns_verified INTEGER NOT NULL DEFAULT 0, sns_verification_source TEXT NOT NULL DEFAULT '',
  sns_last_checked_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS facility_social_posts(
  institution_id TEXT NOT NULL REFERENCES institutions(id), event_id TEXT NOT NULL REFERENCES events(id),
  url TEXT NOT NULL, username TEXT NOT NULL, published_at TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL, status TEXT NOT NULL, checked_at TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(institution_id,event_id,url)
);
CREATE TABLE IF NOT EXISTS facility_social_reviews(
  id INTEGER PRIMARY KEY, institution_id TEXT NOT NULL REFERENCES institutions(id),
  event_id TEXT NOT NULL REFERENCES events(id), url TEXT NOT NULL,
  manual_original TEXT NOT NULL DEFAULT '', manual_author TEXT NOT NULL DEFAULT '',
  inspection TEXT NOT NULL DEFAULT '{}', checked_at TEXT NOT NULL DEFAULT '',
  approved_at TEXT NOT NULL DEFAULT '', UNIQUE(event_id,url)
);
CREATE TABLE IF NOT EXISTS gw_poster_reviews(
  id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), source_url TEXT NOT NULL,
  image_hash TEXT NOT NULL, mime TEXT NOT NULL, image BLOB NOT NULL,
  result TEXT NOT NULL, status TEXT NOT NULL, checked_at TEXT NOT NULL,
  UNIQUE(event_id,source_url,image_hash)
);
CREATE TABLE IF NOT EXISTS gw_poster_decisions(
  id INTEGER PRIMARY KEY, review_id INTEGER NOT NULL REFERENCES gw_poster_reviews(id),
  event_id TEXT NOT NULL REFERENCES events(id), field TEXT NOT NULL, decision TEXT NOT NULL,
  extracted TEXT NOT NULL, approved_value TEXT, previous_fields TEXT NOT NULL,
  applied_fields TEXT NOT NULL, actor TEXT NOT NULL, decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gw_poster_decisions_review ON gw_poster_decisions(review_id,field,id);
CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY,event_id TEXT,field TEXT,old_value TEXT,new_value TEXT,source TEXT,actor TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY,kind TEXT,target TEXT,field TEXT,base TEXT,proposed TEXT,evidence TEXT,status TEXT DEFAULT 'pending',created TEXT,decided TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS pending_unique ON reviews(kind,target,field,proposed) WHERE status='pending';
CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,kind TEXT,payload TEXT,dedupe TEXT UNIQUE,status TEXT DEFAULT 'queued',attempts INTEGER DEFAULT 0,next_at REAL DEFAULT 0,last_error TEXT,updated TEXT);
CREATE TABLE IF NOT EXISTS gw_job_attempts(
  id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  outcome TEXT, provider TEXT, error_code TEXT, retry_at REAL
);
CREATE INDEX IF NOT EXISTS gw_job_attempts_job ON gw_job_attempts(job_id,id);
CREATE TABLE IF NOT EXISTS gw_api_metrics(
  day TEXT NOT NULL, provider TEXT NOT NULL, traffic TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0, successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0, rate_limited INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,provider,traffic)
);
CREATE TABLE IF NOT EXISTS gw_api_holds(provider TEXT PRIMARY KEY, reason TEXT NOT NULL, retry_at INTEGER);
CREATE TABLE IF NOT EXISTS usage(day TEXT,kind TEXT,count INTEGER,PRIMARY KEY(day,kind));
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);

CREATE TABLE IF NOT EXISTS features(event_id TEXT PRIMARY KEY REFERENCES events(id), input_hash TEXT NOT NULL, tags TEXT NOT NULL, checked_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS auth_users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,nickname TEXT NOT NULL,password_hash TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id);

CREATE TABLE IF NOT EXISTS auth_social_accounts(provider TEXT NOT NULL,provider_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES auth_users(id),provider_email TEXT,PRIMARY KEY(provider,provider_id));

-- 배리어프리(1.2.0)
-- accessibility_facilities: 24시간마다 받아 오는 전국 배리어프리 시설 목록 원본(시설명 정규화 키로 조회).
-- accessibility_results: 장소(이름+주소)별 판정 결과. 없으면 조회 시점에 DB 안에서 바로 계산한다.
-- 이전 accessibility_cache(장소 이름만 키)는 계산해서 다시 만들 수 있는 캐시라 지운다.
DROP TABLE IF EXISTS accessibility_cache;
CREATE TABLE IF NOT EXISTS accessibility_facilities(id INTEGER PRIMARY KEY,name_key TEXT NOT NULL,record TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS accessibility_facilities_name ON accessibility_facilities(name_key);
CREATE TABLE IF NOT EXISTS accessibility_results(place_key TEXT PRIMARY KEY,venue TEXT NOT NULL,address TEXT NOT NULL,result TEXT NOT NULL,checked_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accessibility_event_overrides(event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,items TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gw_access_posts(id INTEGER PRIMARY KEY,place_key TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('review','question','answer')),parent_id INTEGER REFERENCES gw_access_posts(id),body TEXT NOT NULL,visited_on TEXT,created_at TEXT NOT NULL,author_id TEXT);
CREATE TABLE IF NOT EXISTS gw_access_review_photos(post_id INTEGER NOT NULL REFERENCES gw_access_posts(id) ON DELETE CASCADE,position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 2),data TEXT NOT NULL,PRIMARY KEY(post_id,position));
CREATE INDEX IF NOT EXISTS gw_access_posts_place ON gw_access_posts(place_key,id);
CREATE INDEX IF NOT EXISTS gw_access_posts_parent ON gw_access_posts(parent_id);
CREATE TABLE IF NOT EXISTS gw_access_requests(id INTEGER PRIMARY KEY,event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,field TEXT NOT NULL,requested_status TEXT NOT NULL CHECK(requested_status IN ('AVAILABLE','UNAVAILABLE','UNKNOWN')),body TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT,requester_id TEXT);
CREATE TABLE IF NOT EXISTS gw_access_request_photos(request_id INTEGER NOT NULL REFERENCES gw_access_requests(id) ON DELETE CASCADE,position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 2),data TEXT NOT NULL,PRIMARY KEY(request_id,position));
CREATE INDEX IF NOT EXISTS gw_access_requests_pending ON gw_access_requests(event_id,field,requested_status) WHERE resolved_at IS NULL;
CREATE TABLE IF NOT EXISTS app_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);

-- 조회·삭제 속도용 인덱스(만료 전시 정리 시 전시마다 전체 테이블을 훑지 않도록)
CREATE INDEX IF NOT EXISTS changes_event ON changes(event_id);
CREATE INDEX IF NOT EXISTS reviews_target ON reviews(target);
CREATE INDEX IF NOT EXISTS auth_sessions_expires ON auth_sessions(expires_at);

-- ── /ut 화면: 지원자·참여자 계정, 투표, 지원자별 설명·사진 (이전에는 server.js 안에서 만들던 테이블)
CREATE TABLE IF NOT EXISTS mobile_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,nickname TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('worker','participant')),created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mobile_social_accounts(provider TEXT NOT NULL,provider_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES mobile_users(id) ON DELETE CASCADE,PRIMARY KEY(provider,provider_id));
CREATE TABLE IF NOT EXISTS mobile_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES mobile_users(id),expires_at TEXT NOT NULL);
-- expires_at·closed_at은 예전 DB에 없을 수 있어 database.js의 migrate()가 채운다.
CREATE TABLE IF NOT EXISTS ut_sessions(id TEXT PRIMARY KEY,code TEXT NOT NULL UNIQUE,worker_id TEXT NOT NULL,event_ids TEXT NOT NULL,created_at TEXT NOT NULL,expires_at TEXT,closed_at TEXT);
CREATE TABLE IF NOT EXISTS ut_votes(session_id TEXT NOT NULL,participant_id TEXT NOT NULL,event_id TEXT NOT NULL,vote TEXT NOT NULL CHECK(vote IN ('like','dislike','unsure')),updated_at TEXT NOT NULL,PRIMARY KEY(session_id,participant_id,event_id));
CREATE TABLE IF NOT EXISTS gw_worker_explanations(event_id TEXT NOT NULL,worker_id TEXT NOT NULL,explanation TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(event_id,worker_id));
CREATE TABLE IF NOT EXISTS gw_worker_photos(worker_id TEXT NOT NULL,event_id TEXT NOT NULL,image_data TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(worker_id,event_id));
CREATE TABLE IF NOT EXISTS gw_worker_photo_settings(worker_id TEXT NOT NULL,event_id TEXT NOT NULL,include_original INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(worker_id,event_id));
CREATE TABLE IF NOT EXISTS gw_worker_photo_gallery(worker_id TEXT NOT NULL,event_id TEXT NOT NULL,position INTEGER NOT NULL,image_data TEXT NOT NULL,PRIMARY KEY(worker_id,event_id,position));
-- 투표를 열 때 복사해 두는 카드 내용(보낸 뒤 지원자가 고쳐도 바뀌지 않음)
CREATE TABLE IF NOT EXISTS gw_session_explanations(session_id TEXT NOT NULL,event_id TEXT NOT NULL,explanation TEXT NOT NULL,PRIMARY KEY(session_id,event_id));
CREATE TABLE IF NOT EXISTS gw_session_photos(session_id TEXT NOT NULL,event_id TEXT NOT NULL,image_data TEXT NOT NULL,PRIMARY KEY(session_id,event_id));
CREATE TABLE IF NOT EXISTS gw_session_photo_settings(session_id TEXT NOT NULL,event_id TEXT NOT NULL,include_original INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(session_id,event_id));
CREATE TABLE IF NOT EXISTS gw_session_photo_gallery(session_id TEXT NOT NULL,event_id TEXT NOT NULL,position INTEGER NOT NULL,image_data TEXT NOT NULL,PRIMARY KEY(session_id,event_id,position));
CREATE TABLE IF NOT EXISTS gw_easy_ai_cache(cache_key TEXT PRIMARY KEY,event_id TEXT NOT NULL,model TEXT NOT NULL,text TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gw_easy_cache_sources(
  cache_key TEXT NOT NULL REFERENCES gw_easy_ai_cache(cache_key) ON DELETE CASCADE,
  source_hash TEXT NOT NULL,
  relation TEXT NOT NULL CHECK(relation IN ('generated','restricted')),
  PRIMARY KEY(cache_key,relation,source_hash)
);
CREATE TABLE IF NOT EXISTS gw_easy_source_permissions(
  event_id TEXT NOT NULL, source_hash TEXT NOT NULL, evidence_url TEXT NOT NULL, approved_at TEXT NOT NULL,
  PRIMARY KEY(event_id,source_hash)
);
CREATE TABLE IF NOT EXISTS gw_easy_source_decisions(
  event_id TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  terms TEXT NOT NULL CHECK(terms IN ('explicit','kogl0','kogl1','kogl2','kogl3','kogl4','restricted','review_required','unconfirmed')),
  evidence_url TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  PRIMARY KEY(event_id,source_hash)
);
-- AI 이용 조건 판단 기록. AI가 MCP로 기준 문서(backend/prompts/source-usage-policy.md)를 읽고 판단한 결과다.
-- 관리자 기록(gw_easy_source_decisions·gw_easy_source_permissions)과 따로 저장하며 관리자 기록을 바꾸지 않는다.
-- 판단은 원문 버전(source_hash)·기준 버전·판단 당시 관리자 기록(admin_terms)마다 따로 둔다. 관리자 기록이 바뀌면 다시 판단한다.
-- cache_key는 이 판단으로 만든 쉬운 설명(gw_easy_ai_cache)이다.
CREATE TABLE IF NOT EXISTS gw_easy_source_judgments(
  event_id TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  policy_sha256 TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',
  source_channel TEXT NOT NULL DEFAULT '',
  source_language TEXT NOT NULL,
  kogl_type TEXT,
  admin_terms TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL CHECK(decision IN ('confirmed','conditional','needs_review','restricted')),
  reasons TEXT NOT NULL,
  conditions TEXT NOT NULL,
  uncertainties TEXT NOT NULL,
  cited_sections TEXT NOT NULL,
  mcp TEXT NOT NULL,
  model TEXT NOT NULL,
  translation TEXT,
  cache_key TEXT,
  judged_at TEXT NOT NULL,
  PRIMARY KEY(event_id,source_hash,policy_version,admin_terms)
);
-- 그룹: 지원자가 그룹명을 정하고 초대코드를 만든다. 참여자는 초대코드로 그룹에 들어가고,
-- 그 뒤 지원자가 그 그룹으로 연 투표(ut_sessions.group_id)에는 코드 없이 자동으로 초대된다.
-- 그룹 삭제는 deleted_at만 채운다(구성원은 지우고, 그 그룹으로 했던 투표 기록과 그룹명은 남긴다).
-- 투표를 끝내도 그룹은 그대로다.
CREATE TABLE IF NOT EXISTS ut_groups(id TEXT PRIMARY KEY,worker_id TEXT NOT NULL,name TEXT NOT NULL,code TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,deleted_at TEXT,can_browse_exhibitions INTEGER NOT NULL DEFAULT 0 CHECK(can_browse_exhibitions IN (0,1)),profile_color TEXT NOT NULL DEFAULT 'green' CHECK(profile_color IN ('green','pink','yellow')));
CREATE TABLE IF NOT EXISTS ut_group_qr(group_id TEXT PRIMARY KEY REFERENCES ut_groups(id),token TEXT NOT NULL UNIQUE);
CREATE INDEX IF NOT EXISTS ut_groups_worker ON ut_groups(worker_id);
CREATE TABLE IF NOT EXISTS ut_exhibition_proposals(
  id INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES ut_groups(id),
  participant_id TEXT NOT NULL REFERENCES mobile_users(id), event_id TEXT NOT NULL,
  created_at TEXT NOT NULL, read_at TEXT,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','candidate')),
  UNIQUE(group_id,participant_id,event_id)
);
CREATE TABLE IF NOT EXISTS ut_group_members(group_id TEXT NOT NULL REFERENCES ut_groups(id),user_id TEXT NOT NULL,client_id TEXT NOT NULL,joined_at TEXT NOT NULL,catalog_access_override INTEGER CHECK(catalog_access_override IN (0,1)),PRIMARY KEY(group_id,user_id));
CREATE INDEX IF NOT EXISTS ut_group_members_user ON ut_group_members(user_id);
CREATE INDEX IF NOT EXISTS mobile_sessions_expires ON mobile_sessions(expires_at);
CREATE INDEX IF NOT EXISTS ut_sessions_worker ON ut_sessions(worker_id);

-- ── [A 라인 소유] 당사자. B 라인이 링크 발급에 필요한 최소 컬럼만 먼저 만든다.
--    A가 프로필(안전 기준 등)을 붙일 때는 ALTER TABLE로 컬럼을 추가한다.
--    user_id: 참여자 계정으로 참여 코드를 입력한 사람이면 그 계정 id.
CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,worker_id TEXT NOT NULL,alias TEXT NOT NULL,user_id TEXT,created_at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS clients_worker_user ON clients(worker_id,user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS clients_user ON clients(user_id);

-- ── [B 라인 소유] 링크 진입 · 응답 · 방문 결정 (backend/play.js)
-- 당사자 링크: 코드는 해시만 저장. 유효 기간 안에서 여러 번 쓸 수 있다.
CREATE TABLE IF NOT EXISTS client_links(token_hash TEXT PRIMARY KEY,client_id TEXT NOT NULL REFERENCES clients(id),session_id TEXT,created_by TEXT NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,revoked_at TEXT);
CREATE INDEX IF NOT EXISTS client_links_client ON client_links(client_id);
-- 링크로 들어온 기기의 쿠키 세션
CREATE TABLE IF NOT EXISTS client_sessions(token_hash TEXT PRIMARY KEY,client_id TEXT NOT NULL REFERENCES clients(id),created_at TEXT NOT NULL,expires_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS client_sessions_expires ON client_sessions(expires_at);
-- 투표에 초대된 당사자
CREATE TABLE IF NOT EXISTS play_invites(session_id TEXT NOT NULL,client_id TEXT NOT NULL REFERENCES clients(id),created_at TEXT NOT NULL,revoked_at TEXT,PRIMARY KEY(session_id,client_id));
CREATE INDEX IF NOT EXISTS play_invites_client ON play_invites(client_id);
-- 라운드: 1라운드는 투표를 열 때, 다음 라운드는 재선택·조율 때 만든다. 최신 라운드만 화면에 보인다.
CREATE TABLE IF NOT EXISTS play_rounds(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,round_no INTEGER NOT NULL,event_ids TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL,created_at TEXT NOT NULL,recipient_ids TEXT,UNIQUE(session_id,round_no));
-- 확정된 응답(추가만). 선택 완료를 누를 때마다 submission 번호가 1씩 늘어난 묶음이 쌓이고, 가장 큰 번호가 유효하다.
-- (submission 컬럼과 유일 인덱스는 database.js migrate()가 예전 DB에도 맞춰 준다)
CREATE TABLE IF NOT EXISTS play_responses(id INTEGER PRIMARY KEY,round_id TEXT NOT NULL REFERENCES play_rounds(id),client_id TEXT NOT NULL REFERENCES clients(id),event_id TEXT NOT NULL,value TEXT NOT NULL CHECK(value IN ('like','unsure','dislike')),confirmed_at TEXT NOT NULL,submission INTEGER NOT NULL DEFAULT 1);
CREATE TRIGGER IF NOT EXISTS play_responses_no_update BEFORE UPDATE ON play_responses BEGIN SELECT RAISE(ABORT,'play_responses is append-only'); END;
CREATE TRIGGER IF NOT EXISTS play_responses_no_delete BEFORE DELETE ON play_responses BEGIN SELECT RAISE(ABORT,'play_responses is append-only'); END;
-- 방문 결정(추가만, 최신이 유효): visit=방문, hold=보류, skip=이번엔 안 감
CREATE TABLE IF NOT EXISTS play_decisions(id INTEGER PRIMARY KEY,session_id TEXT NOT NULL,round_id TEXT,decision TEXT NOT NULL CHECK(decision IN ('visit','hold','skip')),event_id TEXT,reason TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS play_decisions_session ON play_decisions(session_id);
CREATE TRIGGER IF NOT EXISTS play_decisions_no_update BEFORE UPDATE ON play_decisions BEGIN SELECT RAISE(ABORT,'play_decisions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS play_decisions_no_delete BEFORE DELETE ON play_decisions BEGIN SELECT RAISE(ABORT,'play_decisions is append-only'); END;

-- ── [관리자] 공식 소개 원문 검증·네이버 검색 (admin/backend). 이전에는 관리자 코드가 요청마다 만들었다.
-- 검증된 공식 소개 원문: 전시 상세 소개에서 우선 사용한다. verification = official_api | auto_matched_official_url | human_verified
CREATE TABLE IF NOT EXISTS gw_verified_sources(event_id TEXT PRIMARY KEY,original TEXT NOT NULL,source_url TEXT NOT NULL,verification TEXT NOT NULL,verified_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gw_naver_search(event_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,searched_at TEXT NOT NULL,status TEXT NOT NULL,candidates TEXT NOT NULL DEFAULT '[]',error TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS gw_naver_usage(id INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT NOT NULL,called_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gw_naver_auto(event_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,checked_at TEXT NOT NULL,result TEXT NOT NULL,error TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS gw_culture_detail_attempts(event_id TEXT PRIMARY KEY,checked_at TEXT NOT NULL,status TEXT NOT NULL,error TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS gw_source_facts(event_id TEXT NOT NULL,field TEXT NOT NULL,value TEXT NOT NULL,source_url TEXT NOT NULL,checked_at TEXT NOT NULL,PRIMARY KEY(event_id,field));
CREATE TABLE IF NOT EXISTS gw_external_event_links(
  provider TEXT NOT NULL, source_key TEXT NOT NULL, event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  PRIMARY KEY(provider,source_key)
);
CREATE TABLE IF NOT EXISTS gw_auto_migrations(name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS play_visit_reviews(session_id TEXT NOT NULL,client_id TEXT NOT NULL,event_id TEXT NOT NULL,mood TEXT NOT NULL,photos TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(session_id,client_id,event_id));
CREATE TABLE IF NOT EXISTS play_visit_prep(session_id TEXT PRIMARY KEY,details TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS play_coordination_messages(id INTEGER PRIMARY KEY,session_id TEXT NOT NULL,client_id TEXT NOT NULL,event_id TEXT,message TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS play_coordination_recipient ON play_coordination_messages(client_id,id);
CREATE TABLE IF NOT EXISTS play_coordination_receipts(message_id INTEGER PRIMARY KEY REFERENCES play_coordination_messages(id) ON DELETE CASCADE,read_at TEXT NOT NULL,reply TEXT CHECK(reply IN ('like','dislike','think')),replied_at TEXT);
CREATE TABLE IF NOT EXISTS play_coordination_reply_reads(message_id INTEGER PRIMARY KEY REFERENCES play_coordination_receipts(message_id) ON DELETE CASCADE,read_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ut_group_guests(group_id TEXT NOT NULL REFERENCES ut_groups(id),client_id TEXT NOT NULL REFERENCES clients(id),joined_at TEXT NOT NULL,PRIMARY KEY(group_id,client_id));

CREATE TABLE IF NOT EXISTS gw_access_observations(id INTEGER PRIMARY KEY, worker_id TEXT NOT NULL, place_key TEXT NOT NULL, event_id TEXT NOT NULL, field TEXT NOT NULL, result TEXT NOT NULL, method TEXT NOT NULL, notes TEXT NOT NULL, observed_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS gw_access_observations_worker ON gw_access_observations(worker_id,place_key,field,id);
CREATE TABLE IF NOT EXISTS play_visit_shares(session_id TEXT PRIMARY KEY, decision_id INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS organizations(id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS organization_members(organization_id TEXT NOT NULL REFERENCES organizations(id),user_id TEXT NOT NULL REFERENCES mobile_users(id),role TEXT NOT NULL CHECK(role IN ('admin','worker','participant')),active INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(organization_id,user_id));
CREATE TABLE IF NOT EXISTS organization_settings(organization_id TEXT PRIMARY KEY REFERENCES organizations(id),proposals_enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS organization_groups(group_id TEXT PRIMARY KEY REFERENCES ut_groups(id),organization_id TEXT NOT NULL REFERENCES organizations(id));
CREATE TABLE IF NOT EXISTS organization_proposals(id INTEGER PRIMARY KEY,organization_id TEXT NOT NULL REFERENCES organizations(id),group_id TEXT NOT NULL REFERENCES ut_groups(id),participant_id TEXT NOT NULL REFERENCES mobile_users(id),event_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'submitted',assisted INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,UNIQUE(group_id,participant_id,event_id));
CREATE TABLE IF NOT EXISTS organization_consents(id INTEGER PRIMARY KEY,organization_id TEXT NOT NULL REFERENCES organizations(id),participant_id TEXT NOT NULL REFERENCES mobile_users(id),purpose TEXT NOT NULL,scope TEXT NOT NULL,version TEXT NOT NULL,assisted INTEGER NOT NULL DEFAULT 0,granted_at TEXT NOT NULL,revoked_at TEXT);
CREATE TABLE IF NOT EXISTS organization_record_audit(id INTEGER PRIMARY KEY,organization_id TEXT NOT NULL,actor_id TEXT NOT NULL,participant_id TEXT NOT NULL,operation TEXT NOT NULL,record_id TEXT NOT NULL,at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shared_play_sessions(token_hash TEXT PRIMARY KEY REFERENCES client_sessions(token_hash) ON DELETE CASCADE,round_id TEXT NOT NULL REFERENCES play_rounds(id),choice_mode TEXT NOT NULL CHECK(choice_mode IN ('direct','assisted','recorded')));
CREATE TABLE IF NOT EXISTS play_submission_context(round_id TEXT NOT NULL,client_id TEXT NOT NULL,submission INTEGER NOT NULL,device TEXT NOT NULL,choice_mode TEXT NOT NULL,PRIMARY KEY(round_id,client_id,submission));

CREATE TABLE IF NOT EXISTS mobile_deletion_records(user_id TEXT PRIMARY KEY,successor_id TEXT,archive_id TEXT NOT NULL,deleted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kakao_unlink_jobs(provider_id TEXT PRIMARY KEY);

CREATE TABLE IF NOT EXISTS mobile_preferences(user_id TEXT PRIMARY KEY REFERENCES mobile_users(id) ON DELETE CASCADE,read_aloud INTEGER NOT NULL DEFAULT 1 CHECK(read_aloud IN (0,1)),alerts INTEGER NOT NULL DEFAULT 1 CHECK(alerts IN (0,1)));
CREATE TABLE IF NOT EXISTS gw_collection_observations (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  region TEXT NOT NULL,
  batch TEXT,
  state TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gw_detail_checks (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  final_url TEXT,
  http_status INTEGER,
  state TEXT NOT NULL,
  error_code TEXT,
  title_match TEXT NOT NULL,
  venue_match TEXT NOT NULL,
  period_match TEXT NOT NULL,
  image_state TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  next_at INTEGER NOT NULL,
  checks INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  verified_replacement TEXT
);
CREATE INDEX IF NOT EXISTS gw_detail_checks_due ON gw_detail_checks(next_at);
CREATE TABLE IF NOT EXISTS gw_public_api_snapshots (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK(operation IN ('realm2','detail2')),
  external_id TEXT NOT NULL,
  fields TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY(event_id,operation)
);
CREATE TABLE IF NOT EXISTS gw_exhibition_originals (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('website','blog','press','sns','translation','other')),
  language TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('existing','verified','manual_review')),
  evidence TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY(event_id,source_url,body_hash,channel)
);
CREATE TABLE IF NOT EXISTS gw_exhibition_original_approvals (
  event_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  channel TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  PRIMARY KEY(event_id,source_url,body_hash,channel),
  FOREIGN KEY(event_id,source_url,body_hash,channel)
    REFERENCES gw_exhibition_originals(event_id,source_url,body_hash,channel) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS gw_collection_source_region ON gw_collection_observations(source,region,id);
CREATE INDEX IF NOT EXISTS gw_collection_batch ON gw_collection_observations(source,batch,state);
-- 사진 저장소(media.js). DB의 사진 칸에는 "media:<id>"만 남는다. storage='db'는 PC 개발·테스트용.
CREATE TABLE IF NOT EXISTS gw_media(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('gallery','access','visit','poster')),
  owner TEXT NOT NULL, storage TEXT NOT NULL CHECK(storage IN ('s3','db')), object_key TEXT NOT NULL,
  content_type TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','ready')), created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gw_media_sha ON gw_media(sha256,owner,kind);
CREATE INDEX IF NOT EXISTS gw_media_owner ON gw_media(owner,status,created_at);
CREATE TABLE IF NOT EXISTS gw_media_blobs(id TEXT PRIMARY KEY, data BLOB NOT NULL);
-- 전시 포스터를 우리 S3에 보관한 기록(POSTER_CACHE=1일 때만 채운다)
CREATE TABLE IF NOT EXISTS gw_poster_cache(
  source_url TEXT PRIMARY KEY, media_id TEXT, status TEXT NOT NULL CHECK(status IN ('ready','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT, error TEXT, updated_at TEXT NOT NULL
);
