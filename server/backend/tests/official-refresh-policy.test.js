"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { todayKST } = require("../http");
const { createEvents } = require("../events");
const { createEasyDescription } = require("../easy-description");
const { recordExternal,syncSeoulPortal } = require("../seoul-portal");
const { syncOfficialListings } = require("../../../admin/backend/official-registration");

const date = offset => new Date(Date.parse(todayKST())+offset*86400000).toISOString().slice(0,10);
const init = () => ({ title:"기억의 정원 전시",venue:"한빛미술관",region:"서울",genre:"전시",start:date(-1),end:date(3),
  hours:"10:00~18:00",closed:"매주 월요일",price:"무료",image:"https://museum.example/old.jpg",
  description:"지역에 남은 기억을 현대 작가들이 회화와 조각으로 소개하는 전시입니다." });
const portal = "seoul_culture_portal";
const official = "official_website";

test("같은 출처의 기간 연장·단축, 운영 정보, 제목·장소·URL·이미지·원문을 갱신하고 충돌을 검토로 남긴다", async t => {
  const db = openDatabase(":memory:");
  t.after(()=>db.close());
  const core=createCore(db), events=createEvents(db);
  const url="https://museum.example/exhibitions/42";
  const newUrl="https://museum.example/exhibitions/42-renamed";
  const first=init();
  const id=recordExternal(db,"official:fixture",url,first,official).id;
  const easy=createEasyDescription(core,events,undefined,{ easyDescription:async()=> "그림을 볼 수 있어요." });
  const {config}=require("../config"), aiKey=config.aiKey; config.aiKey="fixture"; t.after(()=>{config.aiKey=aiKey;});
  easy.allowSource(id,"https://museum.example/permission");
  assert.equal((await easy.generate(id))[0],200);
  db.run("INSERT INTO gw_worker_explanations VALUES(?,?,?,?)",[id,"worker","직접 적은 설명이에요.",todayKST()]);
  db.run("INSERT INTO gw_session_explanations VALUES(?,?,?)",["old-poll",id,"투표 때 저장한 설명이에요."]);

  const updated={ ...first,end:date(10),hours:"11:00~19:00",closed:"휴관 없음",price:"7,000원",
    title:"기억의 정원과 바다",venue:"빛마루 전시실",image:"https://museum.example/new.jpg",
    description:"다른 지역에서 모은 물건과 사진을 통해 예전 풍경과 오늘의 모습을 함께 소개하는 전시입니다." };
  const changed=recordExternal(db,"official:renamed",newUrl,updated,official,url);
  assert.equal(changed.id,id);
  assert.deepEqual(new Set(changed.changed),new Set(["end","hours","closed","price","title","venue","image","description","eventUrl"]));
  assert.equal(events.easySource(id).descriptionText,updated.description);
  assert.equal(easy.cachedText(id),"");
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_easy_ai_cache").n,1);
  assert.equal(db.get("SELECT explanation FROM gw_session_explanations").explanation,"투표 때 저장한 설명이에요.");
  assert.equal(db.get("SELECT explanation FROM gw_worker_explanations").explanation,"직접 적은 설명이에요.");

  const shorten={ ...updated,end:date(2) };
  assert.equal(recordExternal(db,"official:renamed",newUrl,shorten,official).id,id);
  assert.equal(events.easySource(id).fields.end.value,date(2));
  const history=db.all("SELECT old_value,new_value,actor,created FROM changes WHERE event_id=? AND field='end' ORDER BY id",[id]);
  assert.deepEqual(history.map(row=>JSON.parse(row.new_value).value),[date(3),date(10),date(2)]);
  assert.equal(JSON.parse(history[2].old_value).value,date(10));
  assert.ok(history.every(row=>row.actor===official && row.created));

  const portalUrl="https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=42";
  const conflict={ ...shorten,price:"9,000원",description:"서울문화포털에서 소개하는 자료에는 사진과 새로운 작품 이야기가 함께 담겨 있습니다." };
  for(let i=0;i<2;i++) assert.equal(recordExternal(db,"seoul:42",portalUrl,conflict,portal).id,id);
  const priceReviews=db.all("SELECT id FROM reviews WHERE field='price' AND status='pending'");
  assert.equal(priceReviews.length,1);
  assert.equal(events.easySource(id).fields.price.value,"7,000원");
  assert.equal(events.easySource(id).descriptionText,shorten.description);
  const introReview=db.get("SELECT id FROM reviews WHERE field='description' AND status='pending'");
  core.approveMany([...priceReviews.map(row=>row.id),introReview.id]);
  recordExternal(db,"official:renamed",newUrl,{...shorten,price:"8,000원",hours:""},official);
  assert.equal(events.easySource(id).fields.price.value,"9,000원");
  assert.equal(events.easySource(id).descriptionText,conflict.description);
  assert.equal(events.easySource(id).fields.hours.value,"11:00~19:00");
  assert.equal(db.get("SELECT COUNT(*) n FROM events").n,1);
  const before=db.get("SELECT COUNT(*) n FROM changes").n;
  const matching={...shorten,price:"9,000원",description:conflict.description};
  assert.deepEqual(recordExternal(db,"official:renamed",newUrl,matching,official).changed,[]);
  assert.equal(db.get("SELECT COUNT(*) n FROM changes").n,before);
});

test("서울문화포털은 명시적 취소만 반영하고 목록 누락·상세 오류에는 전시를 보존한다", async t => {
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  const json = html=>({ raw:Buffer.from(html) });
  let mode="normal";
  const transport=async (url,options) => {
    if (mode==="connection") throw Object.assign(Error("reset"),{code:"ECONNRESET"});
    if (options.method==="POST") return json(mode==="missing" ? "" :
      '<a href="/culture/culture/cultureEvent/view.do?cultcode=371"><span class="label">전시</span><span class="tit">기억의 정원 전시</span></a>');
    if (mode==="detail-error") throw Error("HTTP_503");
    return json(`<h2>전시</h2><h3>기억의 정원 전시</h3>
      <div class="type-th">장소</div><div class="type-td">한빛미술관</div>
      <div class="type-th">기간</div><div class="type-td">${date(-1)} ~ ${date(4)}</div>
      <div class="type-th">전시 상태</div><div class="type-td">${mode==="cancel"?"전시 취소":"진행 중"}</div>`);
  };
  const run=()=>syncSeoulPortal(db,{transport,maxPages:1});
  assert.equal((await run()).added,1);
  const id="seoul:371",events=createEvents(db);
  for(const failure of ["missing","detail-error","connection"]) {
    mode=failure;
    if(failure==="connection" || failure==="detail-error") await assert.rejects(run(),/reset|HTTP_503/);
    else await run();
    assert.equal(events.isCancelled(id),false);
    assert.equal(events.easySource(id).fields.end.value,date(4));
  }
  mode="cancel";
  assert.equal((await run()).matched,1);
  assert.equal(events.isCancelled(id),true);
  assert.equal(events.list(new URLSearchParams("includeAccessibility=0")).total,0);
  assert.equal(events.exists(id),true);
});

test("기관 공식 목록의 대표 링크가 이동해도 같은 전시의 일정·휴관일·가격을 갱신한다",async t=>{
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  const list="https://museum.example/exhibitions/list", original="https://museum.example/exhibitions/42";
  db.run("INSERT INTO institutions(id,name,catalog_region,catalog_list_url) VALUES('museum','한빛미술관','서울',?)",[list]);
  let changed=false;
  const read=async url=>{
    if (url===list) return {url,labeledLinks:[{url:original,label:"기억의 정원 전시"}]};
    const title=changed?"기억의 정원과 바다":"기억의 정원 전시";
    return { url:changed?original+"-new":original, exhibitionNames:[title], text:"한빛미술관 "+title,
      exhibitionPeriod:`${date(-1)} ~ ${date(changed?1:5)}`, exhibitionClosed:changed?"매주 화요일":"매주 월요일",
      exhibitionHours:changed?"11:00~19:00":"10:00~18:00",exhibitionPrice:changed?"5,000원":"무료",paragraphs:[] };
  };
  assert.equal((await syncOfficialListings(db,{read})).added,1);
  const id=db.get("SELECT id FROM events").id;
  changed=true;
  assert.equal((await syncOfficialListings(db,{read})).matched,1);
  const {fields}=createEvents(db).easySource(id);
  assert.equal(fields.title.value,"기억의 정원과 바다");
  assert.equal(fields.eventUrl.value,original+"-new");
  assert.equal(fields.end.value,date(1));
  assert.equal(fields.closed.value,"매주 화요일");
  assert.equal(fields.price.value,"5,000원");
  assert.equal(db.get("SELECT COUNT(*) n FROM events").n,1);
});
