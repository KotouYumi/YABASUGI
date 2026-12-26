import crypto from 'node:crypto';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import { getAuth } from 'firebase-admin/auth';
import core from '../lib/cms-core.cjs';
const ADMIN_UID='lkp6jsCIM9hFomyCbH363Q6YMiG3';
const DB_URL='https://yabasugi-bf932-default-rtdb.asia-southeast1.firebasedatabase.app';
function app(){if(getApps().length)return getApps()[0];const credentials=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON||'{}');if(credentials.project_id!=='yabasugi-bf932')throw Error('Wrong or missing Firebase project');return initializeApp({credential:cert(credentials),databaseURL:DB_URL});}
const db=()=>getDatabase(app());
async function memberConfig(){const hash=(await db().ref('cmsSecurity/memberPasswordHash').get()).val();return core.passwordConfig({MEMBER_PASSWORD_HASH:hash,MEMBER_SESSION_SECRET:process.env.MEMBER_SESSION_SECRET});}
async function setPassword(request){
 if(!await admin(request))return json({error:'管理者認証が必要です'},403);
 if(!/^[a-f0-9]{64}$/.test(process.env.MEMBER_SESSION_SECRET||''))return json({error:'Vercelの秘密鍵を設定してください'},503);
 let body;try{const raw=await request.text();if(raw.length>4096)throw Error();body=JSON.parse(raw)}catch{return json({error:'入力を確認してください'},400)}
 const password=body?.password;if(typeof password!=='string'||Array.from(password).length<12||Buffer.byteLength(password)>256)return json({error:'12文字以上・UTF-8で256バイト以下にしてください'},400);
 const salt=crypto.randomBytes(16);const hash=await new Promise((resolve,reject)=>crypto.pbkdf2(password,salt,310000,32,'sha256',(e,k)=>e?reject(e):resolve(k)));
 await db().ref('cmsSecurity').update({memberPasswordHash:salt.toString('hex')+':'+hash.toString('hex'),changedAt:Date.now(),rate:null});
 return json({ok:true},200,{'Set-Cookie':core.cookie('',0)});
}
const base={'Cache-Control':'private, no-store, max-age=0','CDN-Cache-Control':'no-store','Vercel-CDN-Cache-Control':'no-store','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Vary':'Cookie'};
function json(value,status=200,extra={}){return new Response(JSON.stringify(value),{status,headers:{...base,'Content-Type':'application/json; charset=utf-8',...extra}})}
async function load(){const snap=await db().ref('cms').get();if(snap.child('migrated').val()===true)return core.normalizeContent(snap.child('content').val());return core.normalizeContent((await db().ref('site/content').get()).val())}
async function admin(request){const match=(request.headers.get('authorization')||'').match(/^Bearer (\S+)$/);if(!match)return false;try{const user=await getAuth(app()).verifyIdToken(match[1],true);return user.uid===ADMIN_UID&&user.firebase?.sign_in_provider!=='anonymous'}catch{return false}}
function sameOrigin(request){const origin=request.headers.get('origin');if(!origin)return false;return origin===new URL(request.url).origin&&request.headers.get('sec-fetch-site')!=='cross-site'}
// Persistent, atomic throttling across Vercel instances. Two buckets: global and source IP.
async function throttle(request,config){
 const ip=(request.headers.get('x-vercel-forwarded-for')||request.headers.get('x-forwarded-for')||'unknown').split(',')[0].trim().slice(0,100);
 const key=crypto.createHmac('sha256',Buffer.from(config.secret,'hex')).update('rate|'+ip).digest('hex');
 const t=Date.now(),win=Math.floor(t/(10*60*1000));
 const result=await db().ref('cmsSecurity/rate').transaction(current=>{
  const old=current?.window===win?current:{window:win,total:0,ips:{}};const ips=old.ips||{};
  const count=Number(ips[key]||0);if(old.total>=60||count>=8)return undefined;
  return {window:win,total:Number(old.total||0)+1,ips:{...ips,[key]:count+1}};
 },undefined,false);
 return result.committed;
}
async function migrate(request){
 if(!await admin(request))return json({error:'管理者認証が必要です'},403);
 // Read the actual remote value with an ETag; do not abort on the SDK's initially empty cache.
 // Only cms is written. Legacy content stays protected by the deployed v1.10 rules as a recovery copy.
 const {access_token}=await app().options.credential.getAccessToken();
 const url=DB_URL+'/cms.json';const headers={Authorization:'Bearer '+access_token};
 const old=await fetch(url,{headers:{...headers,'X-Firebase-ETag':'true'},cache:'no-store'});
 if(!old.ok)throw Error('Migration read failed');
 const etag=old.headers.get('etag'), current=await old.json();
 if(current?.migrated===true&&current.content&&typeof current.content==='object')return json({ok:true,already:true});
 if(current!==null||!etag)return json({error:'移行先に未確認のデータがあります。上書きせず中止しました。'},409);
 const legacy=(await db().ref('site/content').get()).val();
 if(!legacy||typeof legacy!=='object'||!Object.prototype.hasOwnProperty.call(legacy,'items'))return json({error:'旧記事データを確認できません。バックアップからの復旧が必要です。'},409);
 const content=core.normalizeContent(legacy);
 if(core.arr(legacy.items).length!==content.items.length)return json({error:'記事数が一致しないため移行を中止しました。'},409);
 const write=await fetch(url,{method:'PUT',headers:{...headers,'Content-Type':'application/json','if-match':etag},body:JSON.stringify({migrated:true,content:{...content,schemaVersion:110}}),cache:'no-store'});
 if(write.ok){await write.arrayBuffer();return json({ok:true});}
 if(write.status===412){const other=await write.json();if(other?.migrated===true&&other.content&&typeof other.content==='object')return json({ok:true,already:true});return json({error:'移行先が変更されました。上書きせず中止しました。'},409);}
 throw Error('Migration write failed: '+write.status);
}
export default {async fetch(request){
 try{
  const u=new URL(request.url),q=Object.fromEntries(u.searchParams),action=q.action||'list';
  if(action==='notfound')return json({error:'Not found'},404);
  if(request.method==='POST'){
   if(!sameOrigin(request))return json({error:'不正なリクエスト'},403);
   if(action==='migrate')return await migrate(request);
   if(action==='setPassword')return await setPassword(request);
   if(action==='logout')return json({ok:true},200,{'Set-Cookie':core.cookie('',0)});
   if(action!=='login')return json({error:'Not found'},404);
   const config=await memberConfig();
   if(!await throttle(request,config))return json({error:'試行回数の上限です。10分ほど置いてください。'},429,{'Retry-After':'600'});
   if(Number(request.headers.get('content-length')||0)>4096)return json({error:'入力が長すぎます'},400);
   let body;try{const raw=await request.text();if(raw.length>4096)throw Error();body=JSON.parse(raw)}catch{return json({error:'入力を確認してください'},400)}
   if(!await core.checkPassword(body?.password,config))return json({error:'パスワードが違います'},401);
   return json({ok:true},200,{'Set-Cookie':core.cookie(core.makeSession(config))});
  }
  if(request.method!=='GET')return json({error:'Method not allowed'},405,{'Allow':'GET, POST'});
  let member=false;const token=core.cookieValue(request.headers.get('cookie'));
  // Missing password configuration never grants access. Public articles remain readable.
  if(token){try{member=core.validSession(token,await memberConfig())}catch{member=false}}
  const c=await load(),now=Date.now();
  if(action==='list')return json(core.listing(c,member,now));
  if(action==='article'){
   const x=core.SLUG.test(q.slug||'')?c.items.find(x=>x.slug===q.slug):null,status=core.permit(x,c,member,now);
   return status===200?json({article:core.article(x),member}):json({error:status===401?'部員認証が必要です':'記事が見つかりません'},status);
  }
  if(action==='asset'){
   const a=core.asset(c,q,member,now);if(a.status!==200||!a.binary)return json({error:'取得できません'},a.status===200?404:a.status);
   const headers={...base,'Content-Type':a.binary.mime,'Content-Security-Policy':"default-src 'none'; sandbox"};
   if(a.name)headers['Content-Disposition']="attachment; filename=\"document.pdf\"; filename*=UTF-8''"+encodeURIComponent(a.name.replace(/[\r\n]/g,''));
   return new Response(a.binary.bytes,{headers});
  }
  return json({error:'Not found'},404);
 }catch(e){console.error('CMS operation failed',e?.code||e?.name||'Error');return json({error:'サーバー設定・通信を確認してください'},503)}
}};
