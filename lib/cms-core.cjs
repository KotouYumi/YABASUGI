'use strict';
const crypto = require('node:crypto');
const LEGACY_BASE = Date.parse('2026-11-23T13:18:19+09:00');
const SLUG = /^[a-f0-9]{32}$/;
const arr = value => Array.isArray(value) ? value.filter(x=>x!=null) : value && typeof value==='object' && Object.keys(value).every(k=>/^\d+$/.test(k)) ? Object.keys(value).sort((a,b)=>+a-+b).map(k=>value[k]).filter(x=>x!=null) : [];
const copy = value=>JSON.parse(JSON.stringify(value));
const randomSlug = ()=>crypto.randomBytes(16).toString('hex');
// Deterministic legacy assignment makes pre-migration links stable; it is not an authorization mechanism.
function normalizeContent(raw){
 const c=raw&&typeof raw==='object'?copy(raw):{};
 for(const k of ['items','slides','products','productCategories'])c[k]=arr(c[k]);
 delete c.bingo;delete c.merchCatalogVersion;
 c.eventMode=c.eventMode===true;
 const used=new Set(),ids=new Set(),dates=new Set();
 c.items=c.items.filter(x=>x&&typeof x==='object');
 c.items.forEach((x,i)=>{
  if(typeof x.id!=='string'||!x.id||ids.has(x.id))x.id='legacy-'+i+'-'+crypto.createHash('sha256').update(String(x.id||'')+'|'+String(x.title||'')).digest('hex').slice(0,16);
  ids.add(x.id);
  let slug=x.slug;
  if(!SLUG.test(String(slug||''))||used.has(slug)){
   let n=0;do{slug=crypto.createHash('sha256').update('yabasugi-article-v110|'+x.id+'|'+i+'|'+n++).digest('hex').slice(0,32)}while(used.has(slug));
  }
  x.slug=slug;used.add(slug);
  x.access=['public','members','admin'].includes(x.access)?x.access:(x.access==null?'public':'admin');
  x.listed=x.listed!==false;x.isPublished=x.isPublished!==false;
  if(typeof x.blocks==='string'){try{x.blocks=JSON.parse(x.blocks)}catch{ x.blocks=[] }}
  x.blocks=arr(x.blocks);x.blocks.forEach((b,j)=>{if(b&&typeof b==='object'&&!b.uid)b.uid=x.id+'-block-'+(j+1)});
  x.pdfs=arr(x.pdfs);
  delete x.showProducts;
  if(Number.isFinite(+x.publishAt)&&+x.publishAt>0&&Math.floor(+x.publishAt)===+x.publishAt){let d=Math.floor(+x.publishAt/1000)*1000;while(dates.has(d))d+=1000;x.publishAt=d;dates.add(d)}else delete x.publishAt;
 });
 let d=LEGACY_BASE;for(const x of c.items.slice().reverse()){if(x.publishAt)continue;while(dates.has(d))d+=1000;x.publishAt=d;dates.add(d);d+=1000;}
 return c;
}
function visible(x,c,now){return x.isPublished!==false&&Number(x.publishAt)<=now&&(!c.eventMode||x.category==='オフライン特典会')&&x.access!=='admin'}
function permit(x,c,member,now){if(!x||!visible(x,c,now))return 404;if(x.access==='members'&&!member)return 401;return 200}
function assetURL(params){return '/api/cms?'+new URLSearchParams({action:'asset',...params}).toString()}
const raster=/^data:(image\/(?:jpeg|png|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon));base64,([A-Za-z0-9+/=\r\n]+)$/i;
const pdf=/^data:(application\/pdf);base64,([A-Za-z0-9+/=\r\n]+)$/i;
function imageRef(value,params){if(typeof value!=='string')return '';if(/^data:image\//i.test(value))return raster.test(value)?assetURL(params):'';return /^https?:\/\//i.test(value)?value:''}
function publicTeaser(x,c,now){
 return Boolean(x && x.access==='members' && x.publicTeaser===true && x.listed && visible(x,c,now));
}
function listing(c,member,now){
 const items=c.items.filter(x=>visible(x,c,now)&&x.listed).map(x=>{
  if(x.access==='members'&&!member){
   const teaser=publicTeaser(x,c,now);
   return {id:x.slug,slug:x.slug,title:teaser?(x.title||'部員限定記事'):'部員限定記事',category:teaser?(x.category||''):'全て',publishAt:x.publishAt,isPublished:true,access:'members',listed:true,locked:true,
    image:teaser&&raster.test(x.image||'')?assetURL({kind:'article',slug:x.slug,part:'thumb'}):'',crop:teaser?x.crop||null:null};
  }
  return {id:x.id,slug:x.slug,title:x.title||'',category:x.category||'',publishAt:x.publishAt,isPublished:true,access:x.access,listed:true,image:imageRef(x.image,{kind:'article',slug:x.slug,part:'thumb'}),crop:x.crop||null};
 });
 const slides=c.slides.map((s,i)=>({...s,image:imageRef(s.image,{kind:'slide',index:String(i)})}));
 const products=c.products.map((p,i)=>({...p,image:imageRef(p.image,{kind:'product',index:String(i)})}));
 // Only intended public site-level fields, never the canonical content object.
 return {items,slides,products,productCategories:c.productCategories,eventMode:c.eventMode,member};
}
function article(x){
 return {id:x.id,slug:x.slug,title:x.title||'',category:x.category||'',description:x.description||'',image:imageRef(x.image,{kind:'article',slug:x.slug,part:'thumb'}),crop:x.crop||null,link:x.link||'',bingoLink:!!x.bingoLink,access:x.access,listed:x.listed,isPublished:x.isPublished,publishAt:x.publishAt,
 blocks:x.blocks.filter(b=>b&&typeof b==='object').map(b=>{const i=x.blocks.indexOf(b);return b.type==='image'?{type:'image',uid:b.uid,alt:b.alt||'',src:imageRef(b.src,{kind:'article',slug:x.slug,part:'block',index:String(i)})}:b}),
 pdfs:x.pdfs.map((p,i)=>({name:String(p.name||'添付資料.pdf'),url:assetURL({kind:'article',slug:x.slug,part:'pdf',index:String(i)})}))};
}
function binary(value,isPdf){const m=String(value||'').match(isPdf?pdf:raster);if(!m)return null;const bytes=Buffer.from(m[2],'base64');if(!bytes.length||bytes.length>4*1024*1024)return null;if(isPdf&&bytes.subarray(0,5).toString()!=='%PDF-')return null;return {mime:m[1].toLowerCase(),bytes}}
function asset(c,q,member,now){
 const i=/^\d{1,7}$/.test(q.index||'')?Number(q.index):-1;
 if(q.kind==='slide'||q.kind==='product'){const x=(q.kind==='slide'?c.slides:c.products)[i];return x?{status:200,binary:binary(x.image,false)}:{status:404};}
 if(q.kind!=='article'||!SLUG.test(q.slug||''))return {status:404};
 const x=c.items.find(x=>x.slug===q.slug),status=permit(x,c,member,now);
 if(status!==200){
  if(status===401&&q.part==='thumb'&&publicTeaser(x,c,now))return {status:200,binary:binary(x.image,false)};
  return {status};
 }
 if(q.part==='thumb')return {status,binary:binary(x.image,false)};
 if(q.part==='block'&&x.blocks[i]?.type==='image')return {status,binary:binary(x.blocks[i].src,false)};
 if(q.part==='pdf'&&x.pdfs[i])return {status,binary:binary(x.pdfs[i].data,true),name:String(x.pdfs[i].name||'document.pdf')};
 return {status:404};
}
function safeEqual(a,b){a=Buffer.from(a);b=Buffer.from(b);return a.length===b.length&&crypto.timingSafeEqual(a,b)}
function passwordConfig(env){const hash=String(env.MEMBER_PASSWORD_HASH||'');const secret=String(env.MEMBER_SESSION_SECRET||'');if(!/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(hash)||!(/^[a-f0-9]{64}$/).test(secret))throw new Error('Member env missing/invalid');return {hash,secret}}
async function checkPassword(password,config){if(typeof password!=='string'||!password.length||Buffer.byteLength(password)>256)return false;const [salt,hash]=config.hash.split(':');const value=await new Promise((resolve,reject)=>crypto.pbkdf2(password,Buffer.from(salt,'hex'),310000,32,'sha256',(e,k)=>e?reject(e):resolve(k)));return safeEqual(value,Buffer.from(hash,'hex'))}
const MAX_AGE=30*86400;
function signature(payload,config){return crypto.createHmac('sha256',Buffer.from(config.secret,'hex')).update('member-v1|'+config.hash+'|'+payload).digest('base64url')}
function makeSession(config,now=Date.now()){const payload=Math.floor(now/1000+MAX_AGE)+'.'+crypto.randomBytes(24).toString('base64url');return payload+'.'+signature(payload,config)}
function validSession(token,config,now=Date.now()){if(typeof token!=='string'||!/^\d{10,12}\.[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(token))return false;const [exp,nonce,sig]=token.split('.');return +exp>Math.floor(now/1000)&&+exp<=Math.floor(now/1000)+MAX_AGE+5&&safeEqual(sig,signature(exp+'.'+nonce,config))}
function cookieValue(header){const m=String(header||'').match(/(?:^|;\s*)__Host-yb_member=([^;]+)/);return m?.[1]||''}
function cookie(token,age=MAX_AGE){return `__Host-yb_member=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`}
module.exports={arr,normalizeContent,visible,permit,listing,article,asset,randomSlug,SLUG,passwordConfig,checkPassword,makeSession,validSession,cookieValue,cookie,MAX_AGE};
