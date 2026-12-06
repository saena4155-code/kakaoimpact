"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {openDatabase}=require("../database");
const {createCore}=require("../core");
const {createEvents}=require("../events");
const {createEasyDescription}=require("../easy-description");
const {exhibitionQuality}=require("../collection-status");
const {createKoreanOriginals,languageOf,originalsFor}=require("../korean-originals");
const {todayKST}=require("../http");
const {parseDocument}=require("../network");
const {createWorker}=require("../worker");

const english="This exhibition brings together paintings collected from several European galleries and studio archives.";
const korean="이번 전시는 지역을 기록한 그림을 모았습니다. 여러 작가가 함께 도시의 옛날과 오늘을 그렸습니다.";
const originalUrl="https://museum.example/en/exhibition/7";
const koreanUrl="https://museum.example/kr/exhibition/7";
function fixture(t) {
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  const core=createCore(db),events=createEvents(db),today=todayKST();
  const id=core.merge("bilingual",{title:"기억의 정원",venue:"한빛미술관",genre:"전시",region:"서울",
    start:today,end:today,eventUrl:originalUrl},{provider:"fixture"});
  core.saveVerifiedOriginal(id,english,originalUrl,"human_verified");
  const page=(url,venue="한빛미술관",body=korean)=>parseDocument(
    `<html lang="ko"><head><title>기억의 정원</title></head><body><main><h1>기억의 정원</h1>
      <dl><dt>전시 기간</dt><dd>${today} ~ ${today}</dd><dt>전시 장소</dt><dd>${venue}</dd></dl>
      <article><p>${body}</p></article></main></body></html>`,url,{includeDetails:true});
  return {db,core,events,id,today,page};
}

test("Korean source discovery preserves the English source and de-duplicates the scheduled job",async t=>{
  const {db,core,events,id,today,page}=fixture(t);
  const before=events.easySource(id);
  const read=[];
  const koreanOriginals=createKoreanOriginals(core,events,{read:async url=>{read.push(url);return page(url);}});
  assert.equal(koreanOriginals.schedule(),1);
  assert.equal(koreanOriginals.schedule(),0);
  const worker=createWorker(core,{},{},{koreanOriginals});
  assert.equal(await worker.processOne(),true);
  assert.deepEqual(read,[koreanUrl]);
  assert.deepEqual(events.easySource(id),before);
  assert.deepEqual(originalsFor(db,id).map(x=>[x.language,x.status]).sort(),[["en","existing"],["ko","verified"]]);
  assert.equal(koreanOriginals.schedule(),0);
  const easy=createEasyDescription(core,events);
  const quality=exhibitionQuality(db,easy.scanAutomatic({today,includeOutside:true}),today).korean;
  assert.deepEqual([quality.total,quality.ko,quality.en,quality.attempted,quality.success],[1,1,0,1,1]);
  assert.equal(quality.channels.website,1);
});

test("a Korean page for another venue goes to review and does not increase coverage",async t=>{
  const {db,core,events,id,page}=fixture(t);
  const runner=createKoreanOriginals(core,events,{read:async url=>page(url,"다른미술관")});
  assert.equal(await runner.run(id),"manual_review");
  const row=originalsFor(db,id).find(r=>r.language==="ko");
  assert.equal(row.status,"manual_review");
  assert.equal(row.evidence.match.venue.match,"mismatch");
  assert.equal(events.easySource(id).descriptionText,english);
});

test("English-only material is kept without producing a translation and explicit alternates are parsed",async t=>{
  const {db,core,events,id,page}=fixture(t);
  assert.equal(languageOf(english),"en");
  assert.deepEqual(parseDocument('<link rel="alternate" hreflang="ko-KR" href="/info/ko">',originalUrl,{includeDetails:true}).koreanAlternates,
    ["https://museum.example/info/ko"]);
  const runner=createKoreanOriginals(core,events,{read:async url=>page(url,"한빛미술관",english)});
  assert.equal(await runner.run(id),"not_found");
  assert.deepEqual(originalsFor(db,id).map(r=>[r.language,r.status]),[["en","existing"]]);
});

test("a current Naver cache supplies a press URL without a provider call, and earlier event dates do not count",async t=>{
  const {db,core,events,id,today,page}=fixture(t);
  const naver=require("../../../admin/backend/naver-search");
  const press="https://www.mcst.go.kr/press/detail.do?id=7";
  const identity=naver.cacheState(db,id,events.easySource(id).fields).identity.key;
  db.run("INSERT INTO gw_naver_search VALUES(?,?,?,?,?,?)",
    [id,identity,new Date().toISOString(),"ok",JSON.stringify([{url:press}]),""]);
  const runner=createKoreanOriginals(core,events,{read:async url=>page(url,"한빛미술관",url===press?korean:english)});
  assert.equal(await runner.run(id),"verified");
  assert.equal(originalsFor(db,id).find(r=>r.channel==="press").status,"verified");
  assert.equal(db.get("SELECT count(*) n FROM gw_naver_usage").n,0);
  const next=new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  const changed=events.easySource(id).fields;
  changed.end={value:next};
  db.run("UPDATE events SET fields=? WHERE id=?",[JSON.stringify(changed),id]);
  const easy=createEasyDescription(core,events);
  const quality=exhibitionQuality(db,easy.scanAutomatic({today,includeOutside:true}),today).korean;
  assert.deepEqual([quality.ko,quality.en,quality.success],[0,1,0]);
});

test("records legacy 401 as unknown and takes a public browser fallback without auto-approval",async t=>{
  const {db,core,events,id,page}=fixture(t);
  db.run("INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates,error) VALUES(?,?,?,?,?,?)",
    [id,"legacy",new Date().toISOString(),"error","[]","HTTP_401"]);
  const runner=createKoreanOriginals(core,events,{
    read:async()=>{throw Error("HTTP_401");},
    browser:async()=>({detailUrl:koreanUrl,direct:"verified",document:page(koreanUrl),description:korean}),
  });
  assert.equal(await runner.run(id),"verified");
  const attempt=JSON.parse(db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='korean_original_search'",[id]).value);
  assert.equal(attempt.legacyClassification,"unknown_401");
  assert.equal(originalsFor(db,id).find(row=>row.language==="ko").approved_at,null);
});

test("a same-title and same-date event for another city stays out of verified sources",async t=>{
  const {db,core,events,id,page}=fixture(t);
  const r=createKoreanOriginals(core,events,{read:async url=>page(url,"대구 한빛미술관")});
  assert.equal(await r.run(id),"manual_review");
  assert.ok(originalsFor(db,id).some(row=>row.language==="ko" && row.status==="manual_review"));
  assert.ok(originalsFor(db,id).every(row=>row.status!=="verified"));
});

test("reviewed artist bios and standalone artwork notes stay out of approved introductions",async t=>{
  const {db,core,events,id,page}=fixture(t);
  const {approveKoreanOriginal,approvedKoreanOriginal}=require("../korean-originals");
  const runner=createKoreanOriginals(core,events,{read:async url=>page(url)});
  assert.equal(await runner.run(id),"verified");
  const row=originalsFor(db,id).find(row=>row.language==="ko");
  const fields=events.easySource(id).fields;
  const source={sourceUrl:row.source_url,bodyHash:row.body_hash,channel:row.channel};
  assert.equal(approveKoreanOriginal(db,id,fields,source),true);
  for (const type of ["artist_profile","artwork_description"]) {
    db.run("UPDATE gw_exhibition_originals SET evidence=json_set(evidence,'$.contentType',?) WHERE event_id=? AND body_hash=?",
      [type,id,row.body_hash]);
    assert.equal(approvedKoreanOriginal(db,id,fields),undefined);
    assert.ok(originalsFor(db,id).find(item=>item.body_hash===row.body_hash).approved_at);
  }
});
