"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { openDatabase } = require("../database");
const { createMobileAuth } = require("../mobile-auth");
const { withdraw, replayDeletions, retryKakaoUnlink } = require("../account-withdrawal");

const timestamp = "2026-01-01T00:00:00.000Z";
function fixture(db) {
  const owner = { id: "11111111-1111-4111-8111-111111111111", role:"worker" };
  const next = "22222222-2222-4222-8222-222222222222";
  const participant = { id:"33333333-3333-4333-8333-333333333333", role:"participant" };
  const other = "44444444-4444-4444-8444-444444444444";
  for (const [id,username,role] of [[owner.id,"owner","worker"],[next,"next","worker"],[participant.id,"person","participant"],[other,"other","participant"]])
    db.run("INSERT INTO mobile_users(id,username,nickname,password_hash,role,created_at) VALUES(?,?,?,?,?,?)",[id,username,username,"oauth-only",role,timestamp]);
  db.run("INSERT INTO organizations VALUES('o','기관')");
  db.run("INSERT INTO organization_members(organization_id,user_id,role) VALUES('o',?,'worker'),('o',?,'worker')",[owner.id,next]);
  db.run("INSERT INTO ut_groups(id,worker_id,name,code,created_at) VALUES('g',?,'그룹','ABCD12',?)",[owner.id,timestamp]);
  db.run("INSERT INTO organization_groups VALUES('g','o')");
  db.run("INSERT INTO ut_sessions(id,code,worker_id,event_ids,created_at,group_id) VALUES('s','DCBA21',?,'[\"e\"]',?,'g')",[owner.id,timestamp]);
  db.run("INSERT INTO play_rounds(id,session_id,round_no,event_ids,created_by,created_at,recipient_ids) VALUES('r','s',1,'[\"e\"]',?,?,'[\"c1\",\"c2\"]')",[owner.id,timestamp]);
  for (const [client,user] of [["c1",participant.id],["c2",other]]) {
    db.run("INSERT INTO clients VALUES(?,?,?, ?,?)",[client,owner.id,client,user,timestamp]);
    db.run("INSERT INTO ut_group_members(group_id,user_id,client_id,joined_at) VALUES('g',?,?,?)",[user,client,timestamp]);
    db.run("INSERT INTO play_invites(session_id,client_id,created_at) VALUES('s',?,?)",[client,timestamp]);
    db.run("INSERT INTO play_responses(round_id,client_id,event_id,value,confirmed_at) VALUES('r',?,'e','like',?)",[client,timestamp]);
  }
  db.run("INSERT INTO mobile_preferences VALUES(?,0,0)",[participant.id]);
  return {owner,next,participant,other};
}

test("withdrawal deletes one participant and replay prevents restoration", () => {
  const db = openDatabase(":memory:");
  const restored = openDatabase(":memory:");
  try {
    const {participant,other} = fixture(db);
    fixture(restored);
    const mobile=createMobileAuth(db,{authLimit:()=>true});
    const token=mobile.startSession(db.get("SELECT * FROM mobile_users WHERE id=?",[participant.id])).token;
    withdraw(db,participant,"");
    assert.equal(mobile.user({headers:{authorization:"Bearer "+token}}),undefined);
    assert.equal(db.get("SELECT COUNT(*) n FROM mobile_preferences").n,0);
    assert.deepEqual(db.all("SELECT client_id FROM play_responses").map(row=>row.client_id),["c2"]);
    assert.equal(db.get("SELECT user_id FROM ut_group_members").user_id,other);
    assert.equal(db.get("SELECT recipient_ids FROM play_rounds").recipient_ids,'["c2"]');
    const journal=db.all("SELECT user_id AS userId, successor_id AS successor, archive_id AS archiveId, deleted_at AS deletedAt FROM mobile_deletion_records");
    assert.equal(replayDeletions(restored,journal),1);
    assert.equal(replayDeletions(restored,journal),0);
    assert.equal(restored.get("SELECT id FROM mobile_users WHERE id=?",[participant.id]),undefined);
    assert.deepEqual(restored.all("PRAGMA foreign_key_check"),[]);
  } finally { db.close(); restored.close(); }
});

test("worker group transfer requires shared organization and preserves participants, archive preserves history", () => {
  const db=openDatabase(":memory:");
  try{
    const {owner,next}=fixture(db);
    assert.throws(()=>withdraw(db,owner,"unknown"),/같은 기관/);
    assert.equal(db.get("SELECT worker_id FROM ut_groups").worker_id,owner.id);
    withdraw(db,owner,"next");
    assert.equal(db.get("SELECT worker_id FROM ut_groups").worker_id,next);
    assert.equal(db.get("SELECT worker_id FROM ut_sessions").worker_id,next);
    withdraw(db,{id:next,role:"worker"},"");
    assert.ok(db.get("SELECT deleted_at FROM ut_groups").deleted_at);
    assert.ok(db.get("SELECT closed_at FROM ut_sessions").closed_at);
    assert.equal(db.get("SELECT COUNT(*) n FROM play_responses").n,2);
    assert.equal(db.get("SELECT COUNT(*) n FROM ut_group_members").n,2);
    assert.deepEqual(db.all("PRAGMA foreign_key_check"),[]);
  } finally { db.close(); }
});

test("Kakao unlink retries and re-registration creates an independent account", async () => {
  const db=openDatabase(":memory:");
  const orig=global.fetch, key=process.env.KAKAO_UNLINK_ADMIN_KEY;
  try{
    const mobile=createMobileAuth(db,{authLimit:()=>true});
    const user=mobile.socialUser("kakao","123","테스트","participant");
    const id=withdraw(db,user,"");
    assert.equal(id,"123");
    assert.throws(()=>mobile.socialUser("kakao","123","테스트","participant"),/카카오 연결/);
    process.env.KAKAO_UNLINK_ADMIN_KEY=randomUUID();
    global.fetch=async()=>({ok:false,status:503});
    assert.equal(await retryKakaoUnlink(db,id),false);
    assert.equal(db.get("SELECT COUNT(*) n FROM kakao_unlink_jobs").n,1);
    global.fetch=async()=>({ok:true});
    assert.equal(await retryKakaoUnlink(db,id),true);
    assert.notEqual(mobile.socialUser("kakao","123","테스트","participant").id,user.id);
  } finally {
    if(key===undefined) delete process.env.KAKAO_UNLINK_ADMIN_KEY;
    else process.env.KAKAO_UNLINK_ADMIN_KEY=key;
    global.fetch=orig;
    db.close();
  }
});

test("withdraw endpoint checks origin, confirmation, recent session, and ignores supplied target", async () => {
  const { Readable } = require("node:stream");
  const db=openDatabase(":memory:");
  try {
    const {participant,other}=fixture(db);
    const mobile=createMobileAuth(db,{authLimit:()=>true});
    const token=mobile.startSession(db.get("SELECT * FROM mobile_users WHERE id=?",[participant.id])).token;
    const call=(body,sameOrigin=true)=> {
      const req=Readable.from([Buffer.from(JSON.stringify(body))]);
      req.method="POST";
      req.headers={authorization:"Bearer "+token,"content-type":"application/json"};
      return mobile.route({req,u:new URL("http://localhost/api/mobile/withdraw"),sameOrigin,send:()=>{}});
    };
    await assert.rejects(call({confirm:true},false),/같은 서비스/);
    await assert.rejects(call({confirm:false}),/확인/);
    const expiresAt=db.get("SELECT expires_at FROM mobile_sessions").expires_at;
    db.run("UPDATE mobile_sessions SET expires_at=?",[new Date(Date.parse(expiresAt)-11*60000).toISOString()]);
    await assert.rejects(call({confirm:true}),/다시 로그인/);
    db.run("UPDATE mobile_sessions SET expires_at=?",[expiresAt]);
    await call({confirm:true,userId:other});
    assert.ok(db.get("SELECT id FROM mobile_users WHERE id=?",[other]));
    await assert.rejects(call({confirm:true}),/로그인/);
  } finally { db.close(); }
});
