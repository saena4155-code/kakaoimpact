"use strict";
const cheerio=require("cheerio");
const network=require("./network");
const naver=/^(?:m\.)?blog\.naver\.com$/iu;
const platforms=host=>naver.test(host)?"naver":/(^|\.)tistory\.com$/iu.test(host)?"tistory":
  /(^|\.)blogspot\.com$/iu.test(host)?"blogger":"public";

function setup(value) {
  const root=new URL(network.urlcheck(value));
  const platform=platforms(root.hostname);
  const owner=platform==="naver"?(root.searchParams.get("blogId")||root.pathname.split("/").filter(Boolean)[0]||"").toLowerCase():"";
  const hosts=platform==="naver"?["blog.naver.com","m.blog.naver.com","rss.blog.naver.com"]:[root.hostname];
  function address(value,base=root.href) {
    try {
      const u=new URL(network.urlcheck(new URL(value,base).href));
      if(!hosts.includes(u.hostname))return null;
      u.hash="";
      if(platform==="naver"){
        const parts=u.pathname.split("/").filter(Boolean),name=(u.searchParams.get("blogId")||parts[0]||"").toLowerCase().replace(u.hostname==="rss.blog.naver.com"?/\.xml$/u:/$^/u,"");
        if(!owner||name!==owner)return null;
        const id=u.searchParams.get("logNo")||parts[1];
        if(/^\d+$/u.test(id||"")&&u.hostname!=="rss.blog.naver.com")
          return {url:"https://"+u.hostname+"/"+owner+"/"+id,key:owner+"/"+id,post:true};
        if(u.searchParams.has("logNo"))return null;
        return {url:u.href,key:u.href};
      }
      if(platform==="tistory"&&/^\/(?:\d+|entry\/[^/]+)\/?$/u.test(u.pathname)||
         platform==="blogger"&&/^\/\d{4}\/\d{2}\/[^/]+\.html$/u.test(u.pathname)||
         platform==="public"&&u.pathname!==root.pathname&&!/\/(?:category|tag|archive|search|feeds?)(?:\/|$)/iu.test(u.pathname))
        return {url:u.href,key:u.origin+u.pathname,post:true};
      return {url:u.href,key:u.href};
    }catch{return null;}
  }
  return {root:root.href,platform,hosts,address,feed:platform==="naver"&&owner?"https://rss.blog.naver.com/"+owner+".xml":
    platform==="tistory"?root.origin+"/rss":platform==="blogger"?root.origin+"/feeds/posts/default":""};
}

function scan(html,url,blog) {
  const $=cheerio.load(html,{xmlMode:/^\s*(?:<\?xml|<rss|<feed)/iu.test(html)});
  const posts=[], navigation=[];
  const add=(target,label,listing=false)=>{
    if(!target)return;
    const candidate=blog.address(target,url);
    if(!candidate)return;
    (candidate.post&&!listing?posts:navigation).push({...candidate,
      url:listing?new URL(target,url).href:candidate.url,label:network.normalize(label||"")});
  };
  $("item,entry").each((_,el)=>{
    const item=$(el);
    add(item.find("link[rel=alternate]").attr("href")||item.find("link").first().text(),item.find("title").first().text());
  });
  $("a[href],link[rel=next],link[type='application/rss+xml'],iframe[src]").each((_,el)=>{
    const a=$(el),label=a.text()||a.attr("aria-label")||a.attr("title")||"";
    const next=/^(?:다음(?:\s*페이지)?|next|older posts|[1-5])$/iu.test(network.normalize(label));
    const category=/전시|기획|특별|exhibition/iu.test(label)&&/category|list|search|archive/iu.test(a.attr("href")||"");
    const frame=el.name==="iframe";
    if(frame||a.attr("rel")==="next"||a.attr("type")==="application/rss+xml"||next||category)
      add(a.attr("src")||a.attr("href"),label,true);
    else if(el.name==="a"&&label)add(a.attr("href"),label);
  });
  return {posts,navigation};
}

function readPost(html,url,platform) {
  const $=cheerio.load(html);
  const selector=platform==="naver"?".se-main-container,#postViewArea,.post-view":
    platform==="tistory"?".tt_article_useless_p_margin,.entry-content,.article-view,.contents_style":
    platform==="blogger"?".post-body,[itemprop=articleBody]":"[itemprop=articleBody],.entry-content,article";
  const article=$(selector).first();
  if(!article.length)return null;
  article.find("script,style,nav,footer,aside,.adsbygoogle,.comments,.related-posts,.container_postbtn,.se-oglink").remove();
  const paragraphs=article.find("p,li,.se-text-paragraph").toArray().map(el=>network.normalize($(el).text())).filter(Boolean);
  const doc=network.parseDocument(html,url,{includeDetails:true});
  doc.text=network.normalize(article.text());
  doc.paragraphs=[...new Set(paragraphs.length?paragraphs:[doc.text])];
  doc.headings=[...new Set([$("meta[property='og:title']").attr("content"),$("h1").first().text(),
    $(".se-title-text,.entry-title,.post-title").first().text()].filter(Boolean).map(title=>title.replace(/\s*[:|]\s*네이버\s*블로그\s*$/u,"")))];
  doc.exhibitionBody="";
  const images=article.find("img").toArray().flatMap(el=>{
    const tag=$(el);
    try{return [network.urlcheck(new URL(tag.attr("data-src")||tag.attr("data-lazy-src")||tag.attr("src"),url).href)];}
    catch{return [];}
  }).slice(0,5);
  return {doc,images};
}

function createBlogDiscovery({request=network.request,cache=new Map()}={}) {
  return async (root,matcher)=>{
    let blog;
    try{blog=setup(root);}catch{return {status:"blog_access_failed"};}
    async function read(url) {
      const prior=cache.get(url);
      if(prior&&Date.now()-prior.at<3600000)return prior.pending;
      if(cache.size>=120)cache.delete(cache.keys().next().value);
      const pending=(async()=>{
        try{
          const res=await request(url,{hosts:blog.hosts,timeout:5500,limit:1500000});
          const final=res.url||url,html=res.raw.toString("utf8");
          if(/nid\.naver\.com|\/(?:login|signin)(?:\/|\?|$)/iu.test(final)||/<title[^>]*>\s*(?:로그인|Log in)/iu.test(html))return {status:"login_required"};
          if(/비공개 게시물|비공개 글입니다|This post is private/iu.test(html.slice(0,2000)))return {status:"private_post"};
          return {url:final,html};
        }catch(error){
          return {status:({HTTP_401:"login_required",HTTP_403:"access_blocked",HTTP_429:"rate_limited",HTTP_404:"not_found"})[error.message]||"blog_access_failed"};
        }
      })();
      cache.set(url,{at:Date.now(),pending});return pending;
    }
    const queue=[blog.root,blog.feed].filter(Boolean),visited=new Set(),posts=new Map();
    let status="post_list_unavailable",listing=false;
    while(queue.length&&visited.size<5){
      const url=queue.shift();if(visited.has(url))continue;visited.add(url);
      const response=await read(url);
      if(response.status){
        status=response.status;
        if(["access_blocked","rate_limited","login_required","private_post"].includes(status))return {status,pages:visited.size};
        if(url!==blog.root&&url!==blog.feed)status="pagination_failed";
        continue;
      }
      const page=scan(response.html,response.url,blog);
      for(const post of page.posts)if(!posts.has(post.key)||!posts.get(post.key).label)posts.set(post.key,post);
      const rootPost=blog.address(response.url);
      if(rootPost?.post && readPost(response.html,response.url,blog.platform))posts.set(rootPost.key,rootPost);
      queue.push(...page.navigation.map(item=>item.url).filter(u=>!queue.includes(u)&&!visited.has(u)).slice(0,6));
      listing ||= page.posts.length>0;
    }
    const candidates=[...posts.values()].filter(post=>!post.label||matcher.titleLabelMatches(post.label)||
      (matcher.searchTerm?.length>=3&&post.label.includes(matcher.searchTerm)));
    if(!candidates.length)return {status:listing?"post_not_found":status,pages:visited.size,posts:posts.size};
    let review;
    for(const item of candidates.slice(0,4)){
      const page=await read(item.url);
      if(page.status) {
        status=page.status==="not_found"?"post_access_failed":page.status;
        if(["access_blocked","rate_limited","login_required","private_post"].includes(status))break;
        continue;
      }
      const final=blog.address(page.url);
      if(!final?.post||final.key!==item.key){status="post_access_failed";continue;}
      let post=readPost(page.html,page.url,blog.platform);
      if(!post&&blog.platform==="naver"){
        const $=cheerio.load(page.html);
        const savedFrame=$("iframe[src]").toArray().map(node=>$(node).attr("src")).find(src=>blog.address(src,page.url)?.key===item.key);
        if(savedFrame){
          const frame=await read(new URL(savedFrame,page.url).href);
          if(frame.status){status=frame.status;continue;}
          if(blog.address(frame.url)?.key===item.key)post=readPost(frame.html,frame.url,blog.platform);
        }
      }
      if(!post){status=blog.platform==="naver"?"iframe_or_body_unavailable":"body_unavailable";continue;}
      const verification=matcher.compare(post.doc);
      if(verification.state!=="approval_candidate"){
        status="exhibition_mismatch";
        review={url:page.url,verification};
        continue;
      }
      return {status:"matched",url:page.url,description:matcher.introduction(post.doc),...post,pages:visited.size,posts:posts.size};
    }
    return {status,review,pages:visited.size,posts:posts.size};
  };
}

module.exports={setup,scan,readPost,createBlogDiscovery,platforms};
