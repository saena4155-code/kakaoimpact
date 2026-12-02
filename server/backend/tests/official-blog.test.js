"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {setup,createBlogDiscovery}=require("../official-blog");
const matcher={searchTerm:"빛의 전시",titleLabelMatches:label=>label.includes("빛의 전시"),
  compare:page=>({state:page.headings.includes("빛의 전시")&&page.text.includes("서울미술관")?"approval_candidate":"insufficient_evidence"}),
  introduction:page=>page.paragraphs.join("\n")};
const body='<p>서울미술관에서 빛과 색을 담은 작품을 소개하는 전시입니다.</p><div class="comments"><p>광고 문구</p></div><img src="/poster.png">';
function transport(pages,calls=[]){
  return async url=>{calls.push(url);if(!pages[url])throw Error("HTTP_404");return {url,raw:Buffer.from(pages[url])};};
}

test("discovers and checks a same-owner Naver PostView iframe without accepting another blog",async ()=>{
 const root="https://blog.naver.com/museum", post=root+"/123", frame="https://blog.naver.com/PostView.naver?blogId=museum&logNo=123";
 const calls=[];
 const discover=createBlogDiscovery({request:transport({
  [root]:'<a href="/other/99">빛의 전시</a><a href="/museum/123">빛의 전시</a>',
  [post]:'<iframe src="'+frame+'"></iframe>',
  [frame]:'<meta property="og:title" content="빛의 전시 : 네이버 블로그"><div class="se-main-container">'+body+'</div>'
 },calls)});
 const result=await discover(root,matcher);
 assert.equal(result.status,"matched");
 assert.equal(result.url,post);
 assert.match(result.description,/작품을 소개/);
 assert.doesNotMatch(result.description,/광고 문구/);
 assert.deepEqual(result.images,["https://blog.naver.com/poster.png"]);
 assert.equal(calls.some(url=>url.includes("/other/")),false);
 await discover(root,matcher); assert.equal(calls.filter(url=>url===root).length,1);
 assert.equal(setup(root).address("https://blog.naver.com/PostView.naver?blogId=other&logNo=99"),null);
});

test("Tistory RSS and Blogger rel-next discover individual articles",async ()=>{
 const t="https://museum.tistory.com/", b="https://museum.blogspot.com/";
 const pages={
  [t]:"<h1>미술관</h1>",[t+"rss"]:"<rss><channel><item><title>빛의 전시</title><link>"+t+"142</link></item></channel></rss>",
  [t+"142"]:'<h1>빛의 전시</h1><div class="entry-content">'+body+'</div>',
  [b]:'<a rel="next" href="/search?max-results=10">Older posts</a>',
  [b+"search?max-results=10"]:'<a href="/2026/12/exhibition.html">빛의 전시</a>',
  [b+"2026/12/exhibition.html"]:'<h1>빛의 전시</h1><div class="post-body">'+body+'</div>',
 };
 const discover=createBlogDiscovery({request:transport(pages)});
 assert.equal((await discover(t,matcher)).url,t+"142");
 assert.equal((await discover(b,matcher)).url,b+"2026/12/exhibition.html");
});

test("stops on access restrictions without attempting other paths",async ()=>{
 let calls=0;
 const discover=createBlogDiscovery({request:async()=>{calls++;throw Error("HTTP_403");}});
 assert.equal((await discover("https://blog.naver.com/museum",matcher)).status,"access_blocked");
 assert.equal(calls,1);
});
