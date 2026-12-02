"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const social=require("../facility-social");
const {publicExhibitionDetailUrl}=require("../exhibition-url");

test("separates joined URLs and rejects Instagram profiles as exhibition details",()=>{
  const split=social.splitChannels("https://www.instagram.com/galleryjinsun/https://www.galleryjinsun.com/");
  assert.equal(split.website,"https://www.galleryjinsun.com/");
  assert.equal(split.instagram.username,"galleryjinsun");
  assert.equal(publicExhibitionDetailUrl(split.instagram.url),"");
  assert.equal(publicExhibitionDetailUrl("https://www.instagram.com/p/Fixture_9/"),"https://www.instagram.com/p/Fixture_9/");
});

test("discovers public post links, rejects a different author and reuses the same account fetch",async()=>{
  const calls=[];
  const urls=["https://www.instagram.com/museum/","https://www.instagram.com/p/Other/","https://www.instagram.com/reel/Matching/"];
  function html(author){return `<meta property="og:title" content="${author} on Instagram: &quot;전시 제목&quot;"><meta property="article:author" content="https://www.instagram.com/${author}/"><meta property="article:published_time" content="2026-11-30"></meta>`;}
  const pages=new Map([[urls[0],'<a href="/p/Other/">Other</a><a href="/reel/Matching/">Matching</a>'],[urls[1],html("other")],[urls[2],html("museum")]]);
  const discover=social.createDiscovery({request:async url=>{calls.push(url);return {url,raw:Buffer.from(pages.get(url))};}});
  const account={instagram_url:urls[0],instagram_username:"museum",sns_verified:1};
  const match={compare:()=>({state:"approval_candidate"}),titleMatches:line=>line==="전시 제목",introduction:()=>"전시 원문"};
  const result=await discover(account,match);
  assert.equal(result.url,urls[2]);
  assert.equal(result.original,"전시 원문");
  assert.equal(result.publishedAt,"2026-11-30T00:00:00.000Z");
  await discover(account,match);
  assert.deepEqual(calls,urls);
  assert.equal((await discover({...account,sns_verified:0},match)).status,"account_unverified");
});

test("distinguishes a confirmed removal response, missing profile, restriction and private account",()=>{
  assert.equal(social.unavailable(410,"","", "post"),"post_deleted");
  assert.equal(social.unavailable(404,"","", "profile"),"profile_not_found");
  assert.equal(social.unavailable(429,"","", "profile"),"rate_limited");
  assert.equal(social.unavailable(200,"","This account is private", "profile"),"private_account");
  assert.equal(social.unavailable(200,"https://www.instagram.com/accounts/login/","", "profile"),"login_required");
});

test("the scheduled refresh saves a matched social post independently of existing approval",async t=>{
  const {openDatabase}=require("../database");
  const {createCore}=require("../core");
  const {todayKST}=require("../http");
  const {createWorker}=require("../worker");
  const {createEvents}=require("../events");
  const {createAccessibilityStore}=require("../accessibility-api");
  const {createExhibitionRefresh}=require("../exhibition-refresh");
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  const core=createCore(db), access=createAccessibilityStore(db);
  const date=todayKST(), values={title:"지역 문화 전시",venue:"고루다 갤러리",region:"서울",genre:"전시",start:date,end:date};
  const id=core.merge("sns-fixture",values,{});
  db.run("INSERT INTO institutions(id,name,catalog_region) VALUES('sns-fixture','고루다 갤러리','서울')");
  db.run("INSERT INTO links(event_id,institution_id) VALUES(?,?)",[id,"sns-fixture"]);
  social.register(db,"sns-fixture",{instagram:social.instagram("https://www.instagram.com/museum/")},"admin:manual");
  const url="https://www.instagram.com/p/Fixture_9/",original="이 전시에서는 우리가 사는 동네를 주제로 그린 그림들을 만나 볼 수 있어요.";
  let fallback=0;
  const refresh=createExhibitionRefresh(core,access,{
    discoverSocial:async account=>{assert.equal(account.instagram_username,"museum");return {status:"collection_success",discovered:1,url,username:"museum",original,caption:original,method:"public_profile_links+public_post_metadata",doc:{}};},
    sources:{browserInput:()=>({roots:[]}),collectDirect:async()=>{fallback++;},extractFacts:()=>({}),
      storeSource:require("../../../admin/backend/naver-auto").storeSource,
      saveFacts:require("../../../admin/backend/naver-auto").saveFacts},
  });
  const worker=createWorker(core,{}, {},{refreshExhibition:id=>refresh.run(id,{allowSearch:false,generateEasy:false})});
  core.enqueue("refresh_exhibition",{event:id});
  assert.equal(await worker.processOne(),true);
  const detail=createEvents(db,access).detail(id);
  assert.equal(detail.publisherEventUrl,url);
  assert.equal(detail.descriptionText,original);
  assert.equal(fallback,0);
  assert.equal(db.get("SELECT username FROM facility_social_posts").username,"museum");
});

test("manual review persists an unreadable post and publishes it only after explicit same-account confirmation",async t=>{
  const {openDatabase}=require("../database");
  const {createCore}=require("../core");
  const {createSocialReview}=require("../../../admin/backend/social-review");
  const db=openDatabase(":memory:"); t.after(()=>db.close());
  const event=createCore(db).merge("social-review",{title:"전시",venue:"갤러리",region:"서울"},{});
  db.run("INSERT INTO institutions(id,name) VALUES('gallery','갤러리')");
  db.run("INSERT INTO links(event_id,institution_id) VALUES(?,'gallery')",[event]);
  social.register(db,"gallery",{instagram:social.instagram("https://instagram.com/gallery/")},"admin:manual");
  let attempts=0;
  const api=createSocialReview(db,{inspect:async()=>{attempts++;return {status:"login_required"};}});
  const url="https://instagram.com/p/Review_fixture/";
  await assert.rejects(api.register(event,{url:"https://instagram.com/gallery/"}));
  const {drafts}=await api.register(event,{url,author:"unrelated",original:"관리자가 공식 게시물에서 확인해 둔 전시 소개입니다."});
  assert.equal(drafts[0].inspection.status,"login_required");
  assert.throws(()=>api.approve(event,{id:drafts[0].id,confirmed:true}));
  await api.register(event,{url,author:"gallery",original:drafts[0].manual_original});
  const published=api.approve(event,{id:drafts[0].id,confirmed:true});
  assert.equal(attempts,1);
  assert.equal(published.approved[0].status,"manual_confirmation");
  assert.equal(db.get("SELECT original FROM gw_verified_sources").original,drafts[0].manual_original);
  assert.equal(published.account.instagram_username,"gallery");
});

test("direct-post inspection distinguishes real metadata from a different posting account",async ()=>{
  const html='<meta property="og:title" content="표시 이름 on Instagram: &quot;공개 전시&quot;"><meta property="og:url" content="https://www.instagram.com/different/p/X/">';
  const result=await social.inspectPost("https://www.instagram.com/p/X/",{instagram_username:"approved"},
    {},{load:async()=>({html,httpStatus:200,status:""})});
  assert.equal(result.status,"author_mismatch");
});

test("verified CSV accounts are reused only by the linked facility and cannot be overwritten or duplicated",t=>{
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
  const {openDatabase}=require("../database"),{createCore}=require("../core");
  const {syncFacilitySocialCatalog}=require("../venue-catalog");
  const {createSocialReview}=require("../../../admin/backend/social-review");
  const db=openDatabase(":memory:"),dir=fs.mkdtempSync(path.join(os.tmpdir(),"goruda-social-"));
  const file=path.join(dir,"source.csv");
  t.after(()=>{db.close();fs.unlinkSync(file);fs.rmdirSync(dir);});
  fs.writeFileSync(file,"시설 ID,시설명,공식 홈페이지 후보,검증 상태\nF1,같은 이름 미술관,https://www.instagram.com/official_museum/,검증\n");
  db.run("INSERT INTO institutions(id,name) VALUES('csv:F1','같은 이름 미술관'),('csv:F2','같은 이름 미술관')");
  const core=createCore(db),a=core.merge("verified",{title:"A",venue:"같은 이름 미술관"},{}),b=core.merge("unverified",{title:"B",venue:"같은 이름 미술관"},{});
  db.run("INSERT INTO links VALUES(?,'csv:F1'),(?,'csv:F2')",[a,b]);
  assert.equal(syncFacilitySocialCatalog(db,file),1);
  const service=createSocialReview(db);
  assert.equal(service.list(a).account.sns_verified,1);
  assert.equal(service.list(a).account.instagram_username,"official_museum");
  assert.equal(service.list(b).account.instagram_username,undefined);
  const account=social.instagram("https://instagram.com/official_museum/");
  assert.equal(social.register(db,"csv:F2",{instagram:account},"admin:manual"),false);
  social.register(db,"csv:F1",{instagram:social.instagram("https://instagram.com/replacement/")},"admin:manual");
  assert.equal(social.accountForFacility(db,"csv:F1").instagram_username,"official_museum");
  assert.equal(social.accountForFacility(db,"csv:F1").sns_verification_source,"catalog:verified");
});

test("a matching official post publishes its cleaned introduction on registration",async t=>{
  const {openDatabase}=require("../database"),{createCore}=require("../core");
  const {createSocialReview}=require("../../../admin/backend/social-review");
  const db=openDatabase(":memory:");t.after(()=>db.close());
  const event=createCore(db).merge("direct-sns",{title:"전시",venue:"갤러리",region:"서울"},{});
  db.run("INSERT INTO institutions(id,name) VALUES('gallery','갤러리')");
  db.run("INSERT INTO links VALUES(?,'gallery')",[event]);
  social.register(db,"gallery",{instagram:social.instagram("https://instagram.com/gallery/")},"admin:manual");
  const original="그림과 조각을 통해 우리가 사는 동네의 모습을 살펴보는 전시입니다.";
  const api=createSocialReview(db,{inspect:async()=>({status:"author_mismatch",author:"artist",httpStatus:200,
    original:"《되-됨》 프로젝트 전시\n2026.12.11-2026.12.17\n📍한강 플플 1F\n"+original+" #갤러리 @gallery\n문의: 02-000-0000\n프로필 링크에서 자세히 확인해 주세요."})});
  const result=await api.register(event,{url:"https://instagram.com/p/Direct_fixture/"});
  assert.equal(result.published,true);
  assert.equal(db.get("SELECT original FROM gw_verified_sources").original,original);
  assert.ok(result.drafts[0].approved_at);
});
