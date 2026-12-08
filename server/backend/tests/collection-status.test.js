const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createWorker } = require("../worker");
const { readCollection, saveCollection, coverage } = require("../collection-status");
const { cleanExhibitionDescription } = require("../exhibition-description");

test("저작권 안내만 있는 전시는 본문 확보로 집계하지 않는다", () => {
  const notice = "서울식물원이 보유한 본 저작물은 '공공누리'공공누리 4유형 : 출처표시 + 상업적이용금지 + 변경금지 조건에 따라 이용할 수 있습니다.";
  const original = "이번 전시는 자연에서 발견한 균형을 조명합니다.";
  assert.equal(cleanExhibitionDescription(notice),"");
  assert.equal(cleanExhibitionDescription(original + "\n" + notice),original);
  assert.equal(cleanExhibitionDescription(original + " " + notice),original);
});

test("전체 수집 완료는 같은 배치에서 두 지역이 성공했을 때만 집계한다", t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const put = (region, fullBatch, state) => saveCollection(db,"culture_api",region,{fullBatch},state);
  put("서울","first","success");
  put("경기","first","failed");
  put("경기","second","success");
  put("경기",null,"success");
  assert.equal(readCollection(db).lastCompleteSync,null);
  put("경기","first","success");
  const complete = readCollection(db).lastCompleteSync;
  assert.ok(complete);
  put("서울","second","empty");
  const status = readCollection(db);
  assert.equal(status.lastCompleteSync,complete);
  assert.equal(status.collection.find(row => row.region === "서울").state,"empty");
  assert.ok(status.collection.find(row => row.region === "서울").last_success);
});

test("다른 지역이 빈 응답이면 워커는 전체 수집 성공으로 기록하지 않는다", async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const worker = createWorker(createCore(db),{
    listing:async (page, query, region) => region === "서울" ? {items:[{}],total:1} : {items:[],total:0},
  },{});
  const result = worker.schedule();
  assert.equal(result.queued.length,2);
  for (let i=0;i<2;i++) await worker.processOne();
  const status = readCollection(db);
  assert.equal(status.lastCompleteSync,null);
  assert.deepEqual(Object.fromEntries(status.collection.map(row => [row.region,row.state])),{"서울":"success","경기":"empty"});
});

test("쉬운 설명은 유효한 AI 캐시와 직접 작성 결과를 중복 없이 센다", () => {
  assert.deepEqual(coverage([{hasOriginal:true,verifiedOriginal:true,cached:true,manual:true,allowed:true},
    {hasOriginal:true,allowed:false,status:"source_review"},{}]),
    {total:3,original:2,verified:1,easy:1,permissionReview:1,aiReview:0,cachedPermissionReview:0});
});
