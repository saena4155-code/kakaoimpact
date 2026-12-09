"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../database");
const { createEvents } = require("../events");
const { reconcile } = require("../exhibition-duplicates");
const { recordExternal, existingExternalId } = require("../seoul-portal");

test("부제와 주최기관 표기가 다른 전시는 별도 근거와 기간을 확인한다", () => {
  const {compare,identity} = require("../exhibition-duplicates");
  const base = {region:"서울",genre:"전시",venue:"예술미술관",start:"2035-01-01",end:"2035-02-01"};
  const make = (values, room) => identity(Object.fromEntries(Object.entries({...base,...values})
    .map(([key,value]) => [key,{value}])), "fixture:venue", {subVenue:room});
  const title = "도시를 바라보는 또 다른 방법";
  const image = "https://museum.example/posters/city.jpg";
  const first = make({title:"[예술미술관 기획전] 《"+title+"》",image},"1전시실");
  const other = {title:title+" A New Way to See the City"};
  assert.equal(compare(first,make(other,"1전시실")),"review");
  assert.equal(compare(first,make({...other,image},"1전시실")),"confirmed");
  assert.equal(compare(first,make({...other,image},"2전시실")),"");
  assert.equal(compare(first,make({...other,image,start:"2035-01-03"},"1전시실")),"");
});

test("짧은 제목과 대괄호 제목은 같은 기간·시설에 같은 상세 글이 확인될 때만 통합한다", () => {
  const {compare,identity} = require("../exhibition-duplicates");
  const base = {region:"서울",genre:"전시",venue:"와이아트갤러리",start:"2035-11-27",end:"2035-12-07"};
  const make = (values, details = []) => identity(Object.fromEntries(Object.entries({...base,...values})
    .map(([key,value]) => [key,{value}])), "fixture:gallery", {}, details);
  const post = "https://blog.naver.com/gallery/224494643497";
  const api = make({title:"찰나의 공명",eventUrl:post,image:"https://www.culture.go.kr/upload/a.jpg"});
  const portal = {title:"이미리 개인전 [찰나의 공명]",eventUrl:"https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=160362",
    image:"https://culture.seoul.go.kr/getImage.do?id=b"};
  assert.ok(make(portal).variants.includes("찰나의공명"));
  assert.equal(compare(api,make(portal)),"review");
  assert.equal(compare(api,make(portal,[post])),"confirmed");
  assert.equal(compare(api,make({...portal,end:"2035-12-08"},[post])),"");
  assert.equal(compare(make({title:"봄의 정원",eventUrl:post}),make(portal,[post])),"");
  assert.ok(!make({title:"[와이아트 기획전] 찰나의 공명"}).variants.includes("와이아트기획전"));
});

test("동일 전시만 대표 카드로 통합하고 기존 ID 및 저장 정보를 보존한다", t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const base = { title:"겉은 바삭하게, 속은 과학으로", venue:"서울시립과학관", region:"서울",
    genre:"전시", start:"2035-01-01", end:"2035-02-01" };
  const insert = (id, values, actor = "api") => {
    const fields = Object.fromEntries(Object.entries(values).map(([key,value]) => [key,{value,actor}]));
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)",[id,id,JSON.stringify(fields),"2034-01-01"]);
  };
  insert("a", {...base,price:"무료"}, "administrator");
  insert("b", {...base,title:"『겉은 바삭하게 속은 과학으로』",price:"1000원",hours:"10:00~18:00"});
  insert("c", {...base,venue:"미정"});
  insert("d", {...base,venue:"국립과천과학관",region:"경기"});
  insert("e", {...base,start:"2035-02-01",end:"2035-03-01"});
  db.run("INSERT INTO gw_session_explanations VALUES(?,?,?)",["vote","b","예전 투표 설명"]);
  const events = createEvents(db, {forFields:() => null});
  const query = () => events.list(new URLSearchParams({includeAccessibility:"0"}));
  assert.equal(query().total,5);
  assert.equal(reconcile(db).confirmed,1);
  assert.ok(reconcile(db).reviewPairs > 0);
  assert.deepEqual(new Set(query().items.map(row=>row.id)),new Set(["a","c","d","e"]));
  const representative = events.detail("a");
  assert.equal(representative.fields.price.value,"무료");
  assert.equal(representative.fields.hours.value,"10:00~18:00");
  assert.equal(events.detail("b").fields.price.value,"1000원");
  assert.equal(db.get("SELECT explanation FROM gw_session_explanations WHERE event_id='b'").explanation,"예전 투표 설명");
  assert.equal(existingExternalId(db,"123",base),"a");
  for (let i=0;i<2;i++)
    assert.equal(recordExternal(db,"seoul:234","https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=234",
      base,"seoul_culture_portal").id,"a");
  const priorUrl = "https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=235";
  db.run("INSERT OR REPLACE INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,?,?,?,?)",
    ["a","seoul_culture_portal",priorUrl,priorUrl,"2034-01-01"]);
  for (let i=0;i<2;i++)
    assert.equal(recordExternal(db,"b",priorUrl,base,"seoul_culture_portal").id,"b");
  assert.equal(reconcile(db).confirmed,1);
  assert.equal(db.get("SELECT count(*) n FROM events").n,5);
  assert.equal(db.get("PRAGMA quick_check").quick_check,"ok");
  assert.deepEqual(db.all("PRAGMA foreign_key_check"),[]);
});

test("관리자가 직접 합친 전시는 다시 계산해도 유지되고, 고른 전시만 보이며 취소할 수 있다", t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const {manualMerge,cancelManualMerge,mergeInfo} = require("../exhibition-duplicates");
  const insert = (id, values) => {
    const fields = Object.fromEntries(Object.entries({region:"서울",genre:"전시",...values}).map(([key,value]) => [key,{value,actor:"api"}]));
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)",[id,id,JSON.stringify(fields),"2034-01-01"]);
  };
  // 제목·기간·장소 표기가 달라 자동으로는 합쳐지지 않는 같은 전시
  insert("culture:1", {title:"2035 예술로 탐험대 성과전시회 <안녕 다름, 안녕 닮음>",venue:"갤러리허브",start:"2035-12-06",end:"2035-12-13"});
  insert("seoul:1", {title:"[성동문화재단] '예술로 탐험대' 성과 전시 [안녕 다름, 안녕 닮음]",venue:"갤러리 허브",start:"2035-12-02",end:"2035-12-12"});
  insert("other", {title:"전혀 다른 전시",venue:"다른미술관",start:"2035-12-01",end:"2035-12-31"});
  const events = createEvents(db, {forFields:() => null});
  const shown = () => new Set(events.list(new URLSearchParams({includeAccessibility:"0"})).items.map(row => row.id));
  assert.equal(reconcile(db).confirmed,0);
  assert.deepEqual(shown(),new Set(["culture:1","seoul:1","other"]));

  assert.deepEqual(manualMerge(db,"seoul:1","culture:1"),{ok:true});
  assert.deepEqual(shown(),new Set(["culture:1","other"]));
  reconcile(db);
  assert.deepEqual(shown(),new Set(["culture:1","other"]));
  assert.equal(mergeInfo(db,"seoul:1").shown,false);
  assert.equal(mergeInfo(db,"seoul:1").representative.id,"culture:1");
  assert.deepEqual(mergeInfo(db,"culture:1").hidden.map(item => item.id),["seoul:1"]);
  assert.equal(manualMerge(db,"seoul:1","culture:1").status,409);
  assert.equal(manualMerge(db,"seoul:1","seoul:1").error.length > 0,true);
  assert.equal(manualMerge(db,"seoul:1","missing").status,404);

  // 남길 전시를 바꾸면 반대 방향 기록으로 바뀐다.
  assert.deepEqual(manualMerge(db,"culture:1","seoul:1"),{ok:true});
  assert.deepEqual(shown(),new Set(["seoul:1","other"]));
  assert.equal(db.get("SELECT count(*) n FROM gw_exhibition_manual_merges").n,1);

  assert.equal(cancelManualMerge(db,"other","seoul:1").status,409);
  assert.deepEqual(cancelManualMerge(db,"seoul:1","culture:1"),{ok:true});
  assert.deepEqual(shown(),new Set(["culture:1","seoul:1","other"]));
  assert.equal(db.get("SELECT count(*) n FROM events").n,3);
});

test("자동으로 묶인 전시를 다른 전시에 합치면 묶음 전체가 관리자가 고른 전시 아래로 간다", t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const {manualMerge,mergeInfo} = require("../exhibition-duplicates");
  const base = {title:"겉은 바삭하게, 속은 과학으로", venue:"서울시립과학관", region:"서울", genre:"전시", start:"2035-01-01", end:"2035-02-01"};
  const insert = (id, values, actor = "api") => {
    const fields = Object.fromEntries(Object.entries(values).map(([key,value]) => [key,{value,actor}]));
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)",[id,id,JSON.stringify(fields),"2034-01-01"]);
  };
  insert("a", base, "administrator");
  insert("b", {...base,title:"『겉은 바삭하게 속은 과학으로』"});
  insert("c", {...base,title:"과학관 특별전 겉바속과",start:"2035-01-02"});
  assert.equal(reconcile(db).confirmed,1);
  assert.equal(mergeInfo(db,"b").representative.id,"a");
  assert.deepEqual(manualMerge(db,"a","c"),{ok:true});
  assert.equal(mergeInfo(db,"a").representative.id,"c");
  assert.deepEqual(mergeInfo(db,"c").hidden.map(item => item.id),["a","b"]);
  // 자동 묶음 안에서 대표만 바꾸는 것도 된다.
  assert.deepEqual(manualMerge(db,"c","b"),{ok:true});
  assert.equal(mergeInfo(db,"a").representative.id,"b");
  assert.deepEqual(db.all("PRAGMA foreign_key_check"),[]);
});
