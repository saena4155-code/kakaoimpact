"use strict";
const {createHash}=require("node:crypto");
const {chromium}=require("playwright-core");
const {createAI}=require("./ai");
const network=require("./network");
const {publicExhibitionUrl}=require("./exhibition-url");

const FIELDS=["title","artist","period","venue","fee","hours","phone","introduction","artworkDescription"];
function evidence(result={}) {
  return Object.fromEntries(FIELDS.map(key=>{
    const row=result?.[key];
    const text=typeof row?.text==="string"?row.text.trim().slice(0,6000):"";
    const quote=typeof row?.quote==="string"?row.quote.trim().slice(0,6000):"";
    const box=row?.box;
    if (!text||!quote||/^(?:미기재|없음|확인 불가)$/u.test(text)||!Array.isArray(box)||box.length!==4||
        box.some(v=>!Number.isFinite(v)||v<0||v>1000)||box[0]>=box[2]||box[1]>=box[3]) return [key,null];
    const fold=value=>value.normalize("NFKC").replace(/[\s\p{P}]/gu,"").toLowerCase();
    if (!fold(text)||!fold(quote).includes(fold(text)))return [key,null];
    return [key,{text,quote,box:box.map(Math.round),confidence:["high","medium","low"].includes(row.confidence)?row.confidence:"low"}];
  }));
}

async function preparePoster(raw,mime) {
  const browser=await chromium.launch({headless:true,timeout:15000,
    ...(process.env.GORUDA_BROWSER_BINARY?{executablePath:process.env.GORUDA_BROWSER_BINARY}:
      process.platform==="win32"?{channel:"msedge"}:{})});
  try {
    const page=await browser.newPage();
    return await page.evaluate(async ({data,type})=>{
      const input=Uint8Array.from(atob(data),character=>character.charCodeAt(0));
      const source=await createImageBitmap(new Blob([input],{type}),{imageOrientation:"from-image"});
      const {width,height}=source;
      if (!width||!height||width*height>24_000_000)throw Error("IMAGE_SIZE");
      const canvas=(w,h)=>{const c=document.createElement("canvas");c.width=w;c.height=h;return c;};
      const ratio=Math.min(1,1600/Math.max(width,height));
      const full=canvas(Math.max(1,Math.round(width*ratio)),Math.max(1,Math.round(height*ratio)));
      const base=full.getContext("2d");
      base.fillStyle="#fff";base.fillRect(0,0,full.width,full.height);base.drawImage(source,0,0,full.width,full.height);
      const region=Math.max(1,Math.ceil(height*0.42));
      const scale=Math.min(2,1200/width,700/region);
      const panelW=Math.max(1,Math.round(width*scale)), panelH=Math.max(1,Math.round(region*scale));
      const sheet=canvas(panelW,panelH*3+16),ctx=sheet.getContext("2d");
      ctx.fillStyle="#fff";ctx.fillRect(0,0,sheet.width,sheet.height);
      ctx.filter="grayscale(100%) contrast(125%)";
      [0,0.5,1].forEach((offset,index)=>ctx.drawImage(source,0,Math.round((height-region)*offset),width,region,0,index*(panelH+8),panelW,panelH));
      source.close();
      return {width,height,variants:[full,sheet].map(c=>c.toDataURL("image/jpeg",0.91).split(",")[1])};
    },{data:raw.toString("base64"),type:mime});
  } finally {await browser.close();}
}

function createPosterReview(core,{prepare=preparePoster,read=createAI(core).readExhibitionPoster}={}) {
  const {db}=core;
  return async (eventId,sourceUrl,raw,mime,imageUrl)=>{
    const imageHash=createHash("sha256").update(raw).digest("hex");
    const cached=db.get("SELECT id,result,status FROM gw_poster_reviews WHERE event_id=? AND source_url=? AND image_hash=?",[eventId,sourceUrl,imageHash]);
    if(cached && cached.status!=="ocr_failed")return {id:cached.id,status:cached.status,...JSON.parse(cached.result)};
    const result={fields:evidence(),width:null,height:null,method:"original",stage:"preprocessing",
      ...(imageUrl ? {imageUrl:publicExhibitionUrl(imageUrl)} : {})};
    let status;
    try {
      let variants=[{raw,type:mime}];
      try {
        const prepared=await prepare(raw,mime);
        result.width=prepared.width;result.height=prepared.height;
        result.method="orientation_corrected+contrast_tiles";
        variants=prepared.variants.map(value=>({raw:Buffer.from(value,"base64"),type:"image/jpeg"}));
      } catch(error) {result.preprocessError=error.message.split("\n")[0].slice(0,100);}
      result.stage="inference";
      result.fields=evidence(await read(variants));
      result.stage="validation";
      status=Object.values(result.fields).some(Boolean)?"pending_review":"no_evidence";
    } catch(error) {
      status="ocr_failed";
      result.error=/^[A-Z0-9_]+$/u.test(error.code||error.message)?error.code||error.message:"OCR_PROVIDER_ERROR";
    }
    const row=db.tx(() => db.get(`INSERT INTO gw_poster_reviews(event_id,source_url,image_hash,mime,image,result,status,checked_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(event_id,source_url,image_hash) DO UPDATE SET result=excluded.result,status=excluded.status,checked_at=excluded.checked_at RETURNING id`,
      [eventId,sourceUrl,imageHash,mime,raw,JSON.stringify(result),status,new Date().toISOString()]));
    return {id:row.id,status,...result};
  };
}

async function collectPosterEvidence(eventId, pageUrl, candidates, review, request = network.request) {
  const origin = new URL(pageUrl).origin;
  const image = candidates.flatMap(candidate=>{
    if (!candidate) return [];
    try {
      const url = new URL(network.urlcheck(new URL(candidate,pageUrl).href));
      return url.origin === origin ? [url.href] : [];
    } catch { return []; }
  })[0];
  if (!image) return "source_unconfirmed";
  let response;
  try {
    response = await request(image,{hosts:[new URL(pageUrl).hostname],limit:2500000,timeout:10000});
  } catch { return "image_fetch_failed"; }
  if (response.url && new URL(response.url).origin !== origin) return "source_unconfirmed";
  const mime = response.type.split(";")[0];
  if (!/^image\/(?:png|jpeg|webp)$/iu.test(mime) || !response.raw?.length) return "image_invalid";
  const result = await review(eventId,pageUrl,response.raw,mime,response.url || image);
  return result.status;
}

module.exports={ evidence, createPosterReview, collectPosterEvidence };
