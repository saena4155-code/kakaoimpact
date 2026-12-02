"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync,backup } = require("node:sqlite");
const { config,redact } = require("./config");
const { createCore } = require("./core");
const { createEvents } = require("./events");
const { openDatabase } = require("./database");
const { createAccessibilityStore,normalize } = require("./accessibility-api");
const { createEasyDescription } = require("./easy-description");
const { createExhibitionRefresh } = require("./exhibition-refresh");
const { todayKST } = require("./http");

const known = value => Boolean(String(value ?? "").trim() && !/^(?:정보\s*미확인|미확인|미정|[-–—])$/u.test(String(value).trim()));
const factNames = ["address","price","phone","hours"];
const refreshVersion = "active-review-v1";

async function main() {
  const missingOnly = process.argv.includes("--missing-only");
  const dir = path.resolve(__dirname,"../reports");
  const backups = path.resolve(__dirname,"../data/backups");
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(backups,{recursive:true});
  const prefix = path.join(dir,(missingOnly?"missing-exhibitions-":"active-exhibitions-")+todayKST());
  const manifestPath = prefix+".json", logPath = prefix+".jsonl";
  const lockPath = prefix+".lock";
  try {
    fs.writeFileSync(lockPath,String(process.pid),{flag:"wx"});
  } catch (error) {
    if(error.code!=="EEXIST")throw error;
    const pid=Number(fs.readFileSync(lockPath,"utf8"));
    try { process.kill(pid,0); throw Error("RECHECK_ALREADY_RUNNING"); }
    catch(status) { if(status.code!=="ESRCH")throw status; }
    fs.unlinkSync(lockPath);
    fs.writeFileSync(lockPath,String(process.pid),{flag:"wx"});
  }
  process.once("exit",()=>{ try { if(fs.readFileSync(lockPath,"utf8")===String(process.pid))fs.unlinkSync(lockPath); } catch {} });
  const db = openDatabase(config.db);
  const core=createCore(db), access=createAccessibilityStore(db), events=createEvents(db,access);
  const easy=createEasyDescription(core,events);
  const documents=new Map();
  const queryResults=new Map();
  const collectors=Array.from({length:4},()=>createExhibitionRefresh(core,access,{documents,queryResults}));
  let manifest;
  const stats = ids => {
    const summary = {total:ids.length,homepage:0,address:0,detail:0,original:0,price:0,phone:0,hours:0,accessibility:0,easy:0,naverFallback:0};
    for (const id of ids) {
      const e=events.detail(id);
      if (e.publicInstitutionUrl||e.publicCatalogHomepageUrl||e.portalHomepageUrl) summary.homepage++;
      for (const key of factNames) if(known(e.fields[key]?.value)) summary[key]++;
      if(e.publisherEventUrl)summary.detail++;else summary.naverFallback++;
      if(e.descriptionText)summary.original++;
      if(e.accessibility.state==="matched")summary.accessibility++;
      if(easy.cachedText(id))summary.easy++;
    }
    return summary;
  };
  const record = item => fs.appendFileSync(logPath,JSON.stringify(item)+"\n");
  try {
    if (fs.existsSync(manifestPath)) {
      manifest=JSON.parse(fs.readFileSync(manifestPath,"utf8"));
      if(manifest.database!==config.db||manifest.version!==refreshVersion) throw Error("RECHECK_MANIFEST_MISMATCH");
    } else {
      const copy=path.join(backups,"pre-active-recheck-"+new Date().toISOString().replace(/[:.]/gu,"-")+".sqlite3");
      const input=new DatabaseSync(config.db,{readOnly:true});
      try { await backup(input,copy); } finally { input.close(); }
      const check=new DatabaseSync(copy,{readOnly:true});
      try { if(check.prepare("PRAGMA quick_check").get().quick_check!=="ok")throw Error("BACKUP_CHECK_FAILED"); } finally {check.close();}
      const ids=[];
      for(let page=1;;page++){
        const batch=events.list(new URLSearchParams({status:"active",page:String(page),includeAccessibility:"0"})).items;
        if(!batch.length)break;
        ids.push(...batch.map(e=>e.id));
      }
      if(!ids.length)throw Error("ACTIVE_EXHIBITIONS_NOT_FOUND");
      manifest={version:refreshVersion,database:config.db,backup:copy,startedAt:new Date().toISOString(),ids,before:stats(ids)};
      fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2));
      console.log(JSON.stringify({before:manifest.before,backup:copy}));
    }
    const previous=fs.existsSync(logPath)?fs.readFileSync(logPath,"utf8").split("\n").filter(Boolean).flatMap(line=>{
      try{return [JSON.parse(line)];}catch{return [];}
    }):[];
    const completed=new Map();
    for(const row of previous){
      const prior=completed.get(row.id);
      completed.set(row.id,prior?.easy==="generated"&&row.easy==="reused"?{...row,easy:"generated"}:row);
    }
    const retryFailed=process.argv.includes("--retry-failed");
    const selected=manifest.selected || (missingOnly ? manifest.ids.filter(id=>{
      const e=events.detail(id);
      return !e.publisherEventUrl || !known(e.fields.address?.value) || !e.descriptionText || e.accessibility.state!=="matched";
    }):manifest.ids);
    if(!manifest.selected){manifest.selected=selected;fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2));}
    const pending=selected.filter(id=>!completed.has(id) || (retryFailed && completed.get(id).refresh==="failed"));
    const naver=require("../../admin/backend/naver-search");
    const {createCultureAPI,fields,SOURCE}=require("./culture-api");
    const {createWorker}=require("./worker");
    const api=createCultureAPI(core);
    const worker=createWorker(core,api,{});
    // Copy an address only from unanimous event addresses attached to the same facility ID.
    const places = new Map();
    for (const row of db.all("SELECT l.institution_id,e.fields FROM links l JOIN events e ON e.id=l.event_id")) {
      const f=JSON.parse(row.fields), value=f.address?.value;
      if(!known(value)||!/(?:대로|로|길)\s*\d/u.test(value))continue;
      if(!places.has(row.institution_id))places.set(row.institution_id,new Map());
      places.get(row.institution_id).set(normalize(value),value);
    }
    for(const [id,addresses] of places)if(addresses.size===1)
      db.run("UPDATE institutions SET api_address=? WHERE id=? AND (api_address IS NULL OR trim(api_address)='')",
        [addresses.values().next().value,id]);
    for(let base=0;base<pending.length;base+=12) {
      const chunk=pending.slice(base,base+12);
      let cursor=0;
      await Promise.all(collectors.map(async collector=>{
        for(let index=cursor++;index<chunk.length;index=cursor++){
          const id=chunk[index], row={id};
          const initial=events.detail(id);
          row.title=initial.fields.title?.value||"";
          row.venue=initial.fields.venue?.value||"";
          const last=db.get("SELECT value,checked_at FROM gw_source_facts WHERE event_id=? AND field='automatic_refresh'",[id]);
          const previous=last ? JSON.parse(last.value) : null;
          if(previous && Date.now()-Date.parse(last.checked_at)<3600000 &&
              ["homepage","detail","description","price","phone","hours"].every(k=>previous[k]==="known") && known(initial.fields.address?.value)) {
            row.refresh="recently_verified";
          } else {
            const stored=db.get("SELECT seq,fields,api_checked FROM events WHERE id=?",[id]);
            const seq=id.startsWith("culture:")?stored.seq:null;
            if(config.apiKey && seq && /^\d+$/u.test(String(seq)) &&
                (!stored.api_checked || Date.now()-Date.parse(stored.api_checked)>=config.interval*3600000)){
              try{const item=await api.detail(seq);core.merge(seq,fields(item),{...SOURCE,operation:"detail2",seq},"api",id);}
              catch(error){row.publicError=redact(error.message).slice(0,120);}
            }
            try{worker.institute(id);await collector.run(id,{generateEasy:false});row.refresh="checked";}
            catch(error){row.refresh="failed";row.refreshError=redact(error.message).slice(0,120);}
          }
          const current=events.detail(id);
          const currentCheck=db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='automatic_refresh'",[id])?.value;
          row.sources=currentCheck?JSON.parse(currentCheck):{};
          if(easy.cachedText(id))row.easy="reused";
          else if(current.descriptionText){
            const [status,result]=await easy.generate(id);
            row.easy=status===200?"generated":result.code||"EASY_GENERATION_FAILED";
          } else row.easy="no_original";
          const missing=factNames.filter(key=>!known(current.fields[key]?.value));
          if(!current.publisherEventUrl)missing.push("detail");
          if(!current.descriptionText)missing.push("original");
          if(current.accessibility.state!=="matched")missing.push("accessibility");
          if(!current.publicCatalogHomepageUrl&&!current.publicInstitutionUrl&&!current.portalHomepageUrl)missing.push("homepage");
          if(!easy.cachedText(id))missing.push("easy");
          row.missing=missing;
          record(row);completed.set(id,row);
        }
      }));
      console.log(JSON.stringify({processed:completed.size,total:selected.length,naverCallsToday:naver.usageToday(db)}));
    }
    const results=[...completed.values()].map(row=>{
      const current=events.detail(row.id);
      const missing=factNames.filter(key=>!known(current.fields[key]?.value));
      if(!current.publisherEventUrl)missing.push("detail");
      if(!current.descriptionText)missing.push("original");
      if(current.accessibility.state!=="matched")missing.push("accessibility");
      if(!current.publicCatalogHomepageUrl&&!current.publicInstitutionUrl&&!current.portalHomepageUrl)missing.push("homepage");
      if(!easy.cachedText(row.id))missing.push("easy");
      return {...row,missing};
    }), after=stats(manifest.ids);
    const linkReasons=results.reduce((out,row)=>{
      if(!row.missing.includes("detail"))return out;
      const classification=row.sources.detailReason==="공식 SNS 제공" ? "공식 SNS 경로 확인, 상세 미확보" :
        row.sources.detailReason||"실패 단계 미기록";
      out[classification]=(out[classification]||0)+1;
      return out;
    },{});
    const summary={before:manifest.before,after,processed:results.length,selected:selected.length,linkReasons,
      deferredSearch:results.filter(row=>row.sources.search==="daily_limit").length,
      generation:results.reduce((out,row)=>(out[row.easy]=(out[row.easy]||0)+1,out),{}),
      refreshFailures:results.filter(row=>row.refresh==="failed").length};
    fs.writeFileSync(prefix+"-summary.json",JSON.stringify(summary,null,2));
    const labels={homepage:"공식 홈페이지",address:"주소",detail:"상세 URL",original:"원문",price:"요금",phone:"문의",hours:"관람 시간",accessibility:"배리어프리",easy:"쉬운 글"};
    const reasons={homepage:"공식 채널 확인 자료 부족",address:"같은 시설의 검증된 주소 미확보",detail:"검증된 개별 주소 미확보",original:"공개 전시 소개 미확보",price:"확인 가능한 요금 표기 미확보",phone:"확인 가능한 문의처 미확보",hours:"확인 가능한 운영 시간 미확보",accessibility:"같은 시설의 접근성 자료 미확보",easy:"유효한 쉬운 글 캐시 미확보"};
    const clean=value=>String(value||"").replace(/[\r\n|]/gu," ");
    const rows=["# 기존 전시 보완 수집 — 미확보 항목","",
      "| 전시 | 시설 | 미확보 항목 및 사유 | 실행 상태 |","| --- | --- | --- | --- |"];
    for(const row of results){
      const current=events.detail(row.id);
      const missing=row.missing.filter(k=>k!=="address"||!known(current.fields.address?.value));
      if(!missing.length&&row.refresh!=="failed")continue;
      const details=missing.map(k=>labels[k]+" — "+(k==="easy"&&row.easy!=="no_original" ? row.easy : reasons[k]));
      const state=[row.refreshError,row.publicError,row.sources.search,row.sources.browser==="not_needed"?"":row.sources.browser].filter(Boolean).join(", ");
      rows.push("| "+[row.title,row.venue,details.join(" · "),state||"공개 근거 부족"].map(clean).join(" | ")+" |");
    }
    fs.writeFileSync(prefix+"-unresolved.md",rows.join("\n")+"\n");
    console.log(JSON.stringify(summary));
  } finally { await Promise.allSettled(collectors.map(c=>c.close())); db.close(); }
}

main().catch(error=>{console.error(redact(error.message));process.exitCode=1;});
