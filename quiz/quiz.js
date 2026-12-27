/* YABASUGI v1.12.2 response system. No changes to /site or bingo data. */
'use strict';
const ADMIN=document.body.classList.contains('admin'), $=id=>document.getElementById(id), app=$('app');
const PHASE={lobby:'参加受付',question:'出題中',answer:'回答時間',closed:'回答紹介',revealed:'回答公開',points:'ポイント一覧',ranking:'ランキング',ended:'終了'};
const NORMAL='assets/mirai-normal.png',SUPER='assets/mirai-super.png';
const node=(tag,cls='',txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n};
const button=(txt,fn,cls='',disabled=false)=>{const b=node('button',cls,txt);b.type='button';b.disabled=disabled;b.onclick=fn;return b};
const obj=x=>x&&typeof x==='object'?x:{};
const uuid=()=>crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
let auth,db,user,transport=null,activeReady=false,authStatus='loading',authError='',authSequence=0,active=null,members={},drafts={},judges={},sessionListeners=[],roundListeners=[],sessionId='',roundKey='',mountedKey='',busy=false,selected='',editor=null,saveTimer=null,writeError='',memberLoaded=false,roundLoaded=false,adminAllowed=false,toastTimer,fxTimer,fxQueue=[],seenSuper=new Set(),memberInitial=false,scoreAnim=null,rankSeen='',pointSeen='';
const base=()=>db.ref('quiz');
const sref=()=>base().child('sessions/'+active.id);
const dref=(uid=user.uid)=>sref().child('drafts/'+active.round+'/'+uid);
const mref=(uid=user.uid)=>sref().child('members/'+uid);
const self=()=>members[user?.uid];
const people=()=>Object.entries(members).sort((a,b)=>(a[1].joinedAt||0)-(b[1].joinedAt||0)||a[0].localeCompare(b[0]));
const isMirai=()=>active?.settings?.mirai!==false;
const isMark=()=>active?.settings?.mark!==false;
const isScore=()=>active?.settings?.score!==false&&isMark();
function toast(t){$('toast').textContent=t;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4000)}
function err(e){console.error(e);toast('操作できません：'+(e?.message||e))}
const streamErrors=new Set();
function listen(ref,fn,list){
 const failed=()=>{streamErrors.add(ref);connectionText();render()};
 const cb=ref.on('value',s=>{streamErrors.delete(ref);fn(s.val());connectionText()},failed);
 list.push(()=>{streamErrors.delete(ref);ref.off('value',cb)});
}
function detach(list){list.splice(0).forEach(f=>f())}
function clearEditor(){closeFinishDialog();clearTimeout(saveTimer);saveTimer=null;editor=null;writeError=''}
function connected(){return transport===true&&authStatus==='ready'&&activeReady&&!streamErrors.size}
function requireOnline(){if(!connected())throw Error('通信が切断されています。接続を確認してください。')}
async function run(fn){if(busy)return;busy=true;try{requireOnline();await fn()}catch(e){err(e)}finally{busy=false;render()}}
const bgm=['question','thinking','tree'];
let audioVolume=.8;
const clips={super:{url:'assets/super.mp3'}};
if(ADMIN)Object.assign(clips,{
 question:{url:'assets/question.mp3'},thinking:{url:'assets/thinking.mp3?v=1.12.2'},
 tree:{url:'assets/tree-loop.wav',loop:true},correct:{url:'assets/correct.mp3'},
 bosshoot:{url:'assets/bosshoot.mp3'}
});
const sounds=YabasugiAudio(clips,{volume:audioVolume,change:soundStatus,error:()=>toast('音声を再生できません。音声ボタンをもう一度タップしてください。')});
function unlock(){return sounds.unlock()}
function stop(k){sounds.stop(k)}
function stopBgm(){bgm.forEach(stop)}
function play(k){if(bgm.includes(k))stopBgm();sounds.play(k)}
function soundStatus(){document.querySelectorAll('[data-sound]').forEach(b=>b.classList.toggle('playing',sounds.isPlaying(b.dataset.sound)))}
function tick(){if(ADMIN)sounds.tick()}
function finishFx(){clearTimeout(fxTimer);$('fx').hidden=true;stop('super');if(fxQueue.length)setTimeout(nextFx,40)}
function nextFx(){if(!$('fx').hidden||!fxQueue.length)return;const name=fxQueue.shift();$('fxName').textContent=name+' が使用！';$('fx').hidden=false;play('super');fxTimer=setTimeout(finishFx,1500)}
$('skip').onclick=finishFx;$('rotateDismiss').onclick=()=>document.body.classList.add('rotate-dismissed');
function addEvents(next){for(const [id,m] of Object.entries(next)){if(m.choice!=='super'||!m.choiceRound)continue;const key=JSON.stringify([sessionId,m.choiceRound,m.joinedAt,m.name]);if(seenSuper.has(key))continue;seenSuper.add(key);if(memberInitial&&active?.phase!=='ended'&&m.choiceRound>=active.round){fxQueue.push(m.name);nextFx()}}memberInitial=true}
function connectionText(){
 const text=authStatus==='error'?'● 認証エラー':authStatus==='denied'?'● 管理権限なし':
  streamErrors.size?'● 読み込みエラー':authStatus==='signed-out'?'● ログイン待ち':
  transport===false?'● サーバー未接続':connected()?'● 接続済み':'● 接続中…';
 $('connection').textContent=text;
 if(editor)updateEditorStatus();
}
function restoredUser(){
 return new Promise((resolve,reject)=>{
  const off=auth.onAuthStateChanged(value=>{off();resolve(value)},error=>{off();reject(error)});
 });
}
// Participant authentication hotfix: keep the named Firebase app separate from admin.
let playerAuthStage='initialization',playerAuthPending=false;
function authDiagnostic(e){
 const code=typeof e?.code==='string'&&/^[a-z][a-z0-9-]*\/[a-z0-9-]+$/i.test(e.code)?e.code:null;
 return code||(['SecurityError','TypeError','ReferenceError','AbortError','Error'].includes(e?.name)?e.name:'unknown-error');
}
async function signInPlayer(){
 const recoverable=new Set(['auth/unsupported-persistence-type','auth/web-storage-unsupported','auth/operation-not-supported-in-this-environment','auth/internal-error']);
 playerAuthStage='restore';
 const restored=await restoredUser();
 if(restored?.isAnonymous){if(user?.uid!==restored.uid||authStatus!=='ready')watchUser(restored);return;}
 if(restored){playerAuthStage='sign-out';await auth.signOut()}
 // The namespaced Firebase SDK accepts these documented string values.
 let lastError;
 for(const mode of ['local','session','none']){
  try{
   playerAuthStage='persistence:'+mode;
   await auth.setPersistence(mode);
  }catch(e){
   if(!recoverable.has(e?.code)&&e?.name!=='SecurityError')throw e;
   lastError=e;
   console.warn('[YABASUGI quiz auth]',playerAuthStage,authDiagnostic(e));
   continue;
  }
  // Once a supported persistence mode is selected, make one sign-in request.
  playerAuthStage='sign-in:'+mode;
  await auth.signInAnonymously();
  return;
 }
 throw lastError;
}
async function retryPlayer(){
 if(playerAuthPending)return;
 playerAuthPending=true;
 authStatus='loading';authError='';connectionText();render();
 try{await signInPlayer()}
 catch(e){
  authStatus='error';
  const code=authDiagnostic(e);
  const message=code==='auth/operation-not-allowed'?'匿名認証が無効です。司会者に連絡してください。':
   code==='auth/network-request-failed'?'通信できません。接続を確認して再試行してください。':
   '参加者の認証に失敗しました。再試行してください。';
  authError=message+'（診断: '+playerAuthStage+' / '+code+'）';
  console.error('[YABASUGI quiz auth]',playerAuthStage,code);
  connectionText();render();
 }finally{playerAuthPending=false}
}
function watchUser(u){
 const attempt=++authSequence;
 user=u;adminAllowed=false;activeReady=false;
 detach(sessionListeners);detach(roundListeners);
 base().child('active').off();streamErrors.clear();
 active=null;sessionId='';roundKey='';members={};drafts={};judges={};mountedKey='';clearEditor();memberLoaded=false;roundLoaded=false;
 authStatus=u?'loading':ADMIN?'signed-out':authStatus==='error'?'error':'loading';
 connectionText();render();
 if(!u)return;
 if(!ADMIN&&!u.isAnonymous)return;
 if(ADMIN&&u.isAnonymous){authStatus='denied';connectionText();return}
 const attach=()=>{
  if(attempt!==authSequence)return;
  authStatus='ready';adminAllowed=ADMIN;
  base().child('active').on('value',s=>{
   if(attempt!==authSequence)return;
   activeReady=true;connectionText();onActive(s.val());
  },()=>{
   if(attempt!==authSequence)return;
   activeReady=false;streamErrors.add('active');connectionText();render();
  });
 };
 if(!ADMIN){attach();return}
 base().child('adminAccess').once('value').then(attach,()=>{
  if(attempt!==authSequence)return;
  authStatus='denied';connectionText();render();
 });
}
async function boot(){
 try{
  const config=window.YABASUGI_FIREBASE_CONFIG;
  if(!config?.databaseURL||!window.firebase)throw Error('Firebase設定またはSDKが読み込めません。');
  const fb=ADMIN?firebase.initializeApp(config):firebase.initializeApp(config,'yabasugi-quiz-player');
  auth=fb.auth();db=fb.database();
  db.ref('.info/connected').on('value',s=>{
   const was=transport;
   transport=s.val()===true;
   if(was===false&&transport&&editor?.dirty)writeError='';
   connectionText();render();
  });
  auth.onAuthStateChanged(watchUser);
  if(!ADMIN)await retryPlayer();
 }catch(e){
  authStatus='error';connectionText();app.replaceChildren(node('p','error',e.message));
 }
}
function onActive(v){const old=active;active=v;if((active?.id||'')!==sessionId){detach(sessionListeners);detach(roundListeners);clearEditor();sessionId=active?.id||'';roundKey='';members={};drafts={};judges={};memberLoaded=false;memberInitial=false;roundLoaded=false;seenSuper.clear();fxQueue=[];if(!$('fx').hidden)finishFx();if(active?.id){listen(sref().child('members'),v=>{const next=obj(v);addEvents(next);if(!ADMIN&&self()&&!next[user.uid]){clearEditor();mountedKey=''}members=next;memberLoaded=true;render()},sessionListeners)}}if(active?.id&&active.round&&roundKey!==active.id+'/'+active.round){detach(roundListeners);clearEditor();roundKey=active.id+'/'+active.round;drafts={};judges={};roundLoaded=false;selected='';if(ADMIN){listen(sref().child('drafts/'+active.round),v=>{drafts=obj(v);roundLoaded=true;render()},roundListeners);listen(sref().child('judgments/'+active.round),v=>{judges=obj(v);render()},roundListeners)}else if(user){listen(dref(),v=>{roundLoaded=true;drafts={[user.uid]:v};if(editor&&v&&!editor.dirty&&!editor.inFlight&&(v.rev!==editor.value.rev||!!v.finished!==editor.value.finished)){editor.value=normalize(v);editor.strokes=getStrokes(v);redrawEditor();updateEditorStatus()}render()},roundListeners)}}
 if(old?.phase==='answer'&&active?.phase!=='answer'){clearTimeout(saveTimer);saveTimer=null;if(editor?.dirty||editor?.inFlight)toast('締切：サーバーに保存済みの内容が確定されました。');closeFinishDialog();editor=null}render()}
function render(){if(ADMIN){renderAdmin();return}renderPlayer()}
function viewKey(){return [active?.id,active?.round,active?.phase,!!self(),self()?.choiceRound===active?.round?self()?.choice:'',memberLoaded,roundLoaded].join(':')}
function lobbyPanel(title,text){const p=node('section','card lobby center');p.append(node('h1','',title),node('p','muted',text));return p}
function renderPlayer(){
 if(authStatus==='error'){const p=lobbyPanel('参加者認証エラー',authError);p.append(button('再試行',retryPlayer,'primary'));app.replaceChildren(p);return}
 if(streamErrors.size){const p=lobbyPanel('回答データを読み込めません','接続とアクセス権限を確認して再試行してください。');p.append(button('再読み込み',()=>location.reload(),'primary'));app.replaceChildren(p);return}
 if(!user||!activeReady){app.replaceChildren(lobbyPanel('接続中','参加情報を確認しています'));return}const phase=active?.phase;document.body.classList.toggle('landscape-needed',!!self()&&['question','answer','closed','revealed','points','ranking'].includes(phase));$('heading').textContent='回答システム'+(active?.title?' ｜ '+active.title:'');if(!active||!memberLoaded){app.replaceChildren(lobbyPanel('回答受付待機中','司会者の開始をお待ちください'));return}const m=self();if(!m){if(mountedKey===viewKey())return;mountedKey=viewKey();if(phase!=='lobby'){const p=lobbyPanel(phase==='ended'?'企画終了':'参加者の復帰','参加済みの場合は、司会者に復帰を依頼してください。');if(phase!=='ended')p.append(recoveryPanel());app.replaceChildren(p);return}const p=lobbyPanel(active.title||'参加登録','ニックネームを入力して参加してください。');const input=node('input');input.type='text';input.maxLength=24;input.placeholder='ニックネーム';try{input.value=localStorage.getItem('yb-quiz-name')||''}catch{}p.append(input,button('参加する',()=>{unlock();run(async()=>{const name=input.value.trim();if(!name)throw Error('ニックネームを入力してください');await mref().set({name,joinedAt:firebase.database.ServerValue.TIMESTAMP,remaining:Number(active.settings?.superLimit||0),choiceRound:0,choice:'none'});try{localStorage.setItem('yb-quiz-name',name)}catch{}})},'primary'),recoveryPanel());app.replaceChildren(p);return}
 const key=viewKey();if(phase==='answer'&&editor&&mountedKey===key){updateEditorStatus();return}if(mountedKey===key&&['lobby','question','ended','points','ranking'].includes(phase))return;mountedKey=key;
 if(phase==='lobby'){const p=lobbyPanel('参加登録完了',m.name+' さん｜回答受付をお待ちください。');if(isMirai())p.append(node('p','','スーパーみらいくん 残り '+m.remaining+' 回'));p.append(button('音声を有効にする',()=>{unlock();toast('音声を有効にしました')}));app.replaceChildren(p);return}
 if(phase==='question'){app.replaceChildren(questionView());return}
 if(phase==='answer'){if(isMirai()&&m.choiceRound!==active.round){showChoice(m);return}if(!roundLoaded){app.replaceChildren(lobbyPanel('解答準備中','回答パネルを読み込んでいます。'));return}showEditor(m);return}
 if(phase==='closed'){const p=node('section','card');p.append(node('h1','','回答紹介中'),node('p','muted','司会者による回答公開をお待ちください。'),makeBoard(drafts[user.uid]||{},false));app.replaceChildren(p);return}
 if(phase==='revealed'){const p=node('section');p.append(node('h1','','回答公開'),publicPanels());app.replaceChildren(p);return}
 if(phase==='points'){app.replaceChildren(pointsView());return}if(phase==='ranking'){app.replaceChildren(rankingView());return}app.replaceChildren(lobbyPanel('企画終了','ご参加ありがとうございました。'))}
function recoveryPanel(){
 const p=node('div','stack');p.style.marginTop='1em';p.style.textAlign='left';
 p.append(node('strong','','以前参加していた方：復帰用ID'),node('p','muted','同じ企画の元の席・得点に戻るには、このIDを司会者に伝えてください。IDを伝えた後は、画面を更新せずお待ちください。'));
 const code=node('input');code.type='text';code.readOnly=true;code.value=user?.uid||'';code.setAttribute('aria-label','復帰用ID');code.onclick=()=>code.select();
 p.append(code,button('復帰用IDをコピー',async()=>{try{await navigator.clipboard.writeText(code.value);toast('復帰用IDをコピーしました')}catch{code.focus();code.select();toast('選択したIDをコピーしてください')}}));return p;
}
function questionView(){
 const p=lobbyPanel('第'+active.round+'問 出題中','司会者の出題をお聞きください。回答開始までお待ちください。');
 p.style.maxWidth='none';p.style.minHeight='min(58dvh,340px)';p.style.display='flex';p.style.flexDirection='column';p.style.justifyContent='center';
 p.firstElementChild.style.fontSize='clamp(30px,8vw,100px)';p.firstElementChild.style.margin='0 0 .25em';
 return p;
}
function showChoice(m){const p=node('section');p.append(node('h2','center','どちらのみらいくんを使いますか？'));const g=node('div','choicegrid');for(const k of ['normal','super']){const b=button('',()=>{unlock();selected=k;showChoice(m)},'choice '+k+(selected===k?' selected':''),k==='super'&&m.remaining<=0);const im=node('img');im.src=k==='normal'?NORMAL:SUPER;im.alt=k==='normal'?'みらいくん':'スーパーみらいくん';b.append(im,node('strong','',im.alt),node('small','',k==='normal'?'正解で1ポイント':'正解で3ポイント ｜ 残り '+m.remaining+'回'));g.append(b)}const foot=node('div','choose-footer');foot.append(button('使用確定',()=>run(async()=>{const round=active.round,choice=selected;const res=await mref().transaction(cur=>{if(!cur||cur.choiceRound===round||!['normal','super'].includes(choice)||(choice==='super'&&cur.remaining<=0))return;return {...cur,choiceRound:round,choice,remaining:cur.remaining-(choice==='super'?1:0)}},undefined,false);if(!res.committed)throw Error('人形を確定できません。再読み込みしてください。') }),selected==='super'?'gold':'primary',!selected),node('span','choice-note','確定後は変更できません'));p.append(g,foot);app.replaceChildren(p)}
function normalize(v){return {mode:v?.mode==='text'?'text':'draw',text:typeof v?.text==='string'?v.text:'',ink:typeof v?.ink==='string'?v.ink:'[]',rev:typeof v?.rev==='string'?v.rev:uuid(),finished:!!v?.finished}}
function getStrokes(v){try{const s=JSON.parse(v?.ink||'[]');return Array.isArray(s)?s:[]}catch{return []}}
function drawCanvas(canvas,strokes,color='#151515'){const c=canvas.getContext('2d');c.clearRect(0,0,canvas.width,canvas.height);c.strokeStyle=c.fillStyle=color;c.lineWidth=8;c.lineCap='round';c.lineJoin='round';for(const s of strokes){if(!Array.isArray(s)||s.length<2)continue;c.beginPath();c.moveTo(s[0],s[1]);for(let i=2;i+1<s.length;i+=2)c.lineTo(s[i],s[i+1]);if(s.length===2)c.lineTo(s[0]+.1,s[1]);c.stroke()}}
// Fit actual rendered text to the answer board, not to the viewport.
const fittedBoards=new Map(),pendingFits=new Set();
let fitFrame=0;
function queueFit(n){
 pendingFits.add(n);if(fitFrame)return;
 fitFrame=requestAnimationFrame(()=>{
  fitFrame=0;
  for(const [board,old] of fittedBoards){if(!board.isConnected||old.parentElement!==board){fitObserver?.unobserve(board);fittedBoards.delete(board)}}
  const batch=[...pendingFits];pendingFits.clear();
  for(const el of batch){
   const board=el.parentElement;if(!el.isConnected||!board?.classList.contains('answerboard'))continue;
   if(fittedBoards.get(board)!==el){fittedBoards.set(board,el);fitObserver?.observe(board)}
   fitBoardText(el,board);
  }
 });
}
const fitObserver=typeof ResizeObserver==='function'?new ResizeObserver(entries=>{for(const entry of entries){const n=fittedBoards.get(entry.target);if(n)queueFit(n)}}):null;
function refitAll(){for(const n of fittedBoards.values())queueFit(n)}
window.addEventListener('resize',refitAll);
window.addEventListener('orientationchange',refitAll);
if(document.fonts){document.fonts.ready.then(refitAll);document.fonts.addEventListener?.('loadingdone',refitAll)}
const fitCleanup=new MutationObserver(()=>{for(const [board,n] of fittedBoards){if(!board.isConnected||n.parentElement!==board){fitObserver?.unobserve(board);fittedBoards.delete(board)}}});
fitCleanup.observe(document.body,{childList:true,subtree:true});
function fitBoardText(n,board){
 if(getComputedStyle(n).display==='none'||!board.clientWidth||!board.clientHeight)return;
 const margin=Math.max(2,Math.floor(Math.min(board.clientWidth,board.clientHeight)*.025));
 const width=board.clientWidth-2*margin,height=board.clientHeight-2*margin;
 if(width<1||height<1)return;
 Object.assign(n.style,{position:'absolute',left:margin+'px',right:'auto',top:'50%',bottom:'auto',transform:'translateY(-50%)',width:width+'px',height:'auto',maxHeight:'none',minHeight:'0',padding:'0',margin:'0',boxSizing:'border-box',whiteSpace:'pre-wrap',overflowWrap:'anywhere',wordBreak:'normal',textAlign:'center',fontWeight:'800',letterSpacing:'normal'});
 n.style.setProperty('line-height','1.05','important');
 const size=px=>n.style.setProperty('font-size',px+'px','important');
 if(!n.textContent.trim()){size(1);return}
 // Measure actual wrapping and line height. A single line cannot exceed the board height.
 let lo=1,hi=Math.max(1,Math.floor(height/1.05)),best=1;
 while(lo<=hi){const mid=Math.floor((lo+hi)/2);size(mid);
  if(n.scrollWidth<=width&&n.scrollHeight<=height&&n.getBoundingClientRect().height<=height+.01){best=mid;lo=mid+1}else hi=mid-1;
 }
 size(best);
}
function fitText(n,s){n.textContent=s||'';queueFit(n)}
function makeBoard(v,correct){const b=node('div','answerboard'+(correct?' correct':''));v=normalize(v);if(v.mode==='text'){const n=node('div','textanswer');fitText(n,v.text);b.append(n)}else{const c=node('canvas');c.width=1000;c.height=400;drawCanvas(c,getStrokes(v),correct?'#fff':'#111');b.append(c)}return b}
function showEditor(m){const v=normalize(drafts[user.uid]);const p=node('section');const top=node('div','answerhead');const left=node('div','row');if(isMirai()){const im=node('img');im.src=m.choice==='super'?SUPER:NORMAL;left.append(im,node('strong','',m.choice==='super'?'スーパーみらいくん':'みらいくん'))}left.append(node('span','',m.name));const status=node('span','progress');status.id='editorStatus';top.append(left,status,node('span','',isMirai()?'SUPER 残り '+m.remaining+'回':''));const body=node('div','answerbody'),board=node('div','answerboard'),tools=node('div','toolbar');const canvas=node('canvas');canvas.width=1000;canvas.height=400;const textDisplay=node('div','textanswer'),input=node('textarea','editor-text');input.rows=1;input.maxLength=180;input.placeholder='文字で解答を入力';input.value=v.text;const switcher=button('文字入力',()=>{unlock();if(!editor||editor.value.finished)return;editor.value.mode=editor.value.mode==='draw'?'text':'draw';changeDraft();redrawEditor()});const undo=button('一画戻す',()=>{editor.strokes.pop();changeDraft();redrawEditor()});const erase=button('全消去',()=>{if(editor.value.mode==='draw')editor.strokes=[];else{editor.value.text='';input.value=''}changeDraft();redrawEditor()});const done=button('解答終了',finishAnswer,'primary');board.append(canvas,textDisplay);tools.append(switcher,undo,erase,done);body.append(board,tools);p.append(top,body,input);app.replaceChildren(p);editor={value:v,strokes:getStrokes(v),canvas,textDisplay,input,switcher,undo,erase,done,status,dirty:false,drawing:false,stroke:null,saved:!!drafts[user.uid]};
 const point=e=>{const r=canvas.getBoundingClientRect();return [Math.max(0,Math.min(1000,Math.round((e.clientX-r.left)*1000/r.width))),Math.max(0,Math.min(400,Math.round((e.clientY-r.top)*400/r.height)))]};canvas.onpointerdown=e=>{unlock();if(editor.value.finished||editor.value.mode!=='draw'||editor.strokes.length>=300||editor.value.ink.length>260000)return;e.preventDefault();canvas.setPointerCapture(e.pointerId);editor.drawing=true;editor.stroke=point(e);editor.strokes.push(editor.stroke);changeDraft();redrawEditor()};canvas.onpointermove=e=>{if(!editor?.drawing||editor.value.finished)return;const p=point(e),s=editor.stroke;if(s.length>6000||editor.value.ink.length>260000)return;if(Math.abs(p[0]-s[s.length-2])+Math.abs(p[1]-s[s.length-1])<3)return;s.push(...p);changeDraft();redrawEditor()};const end=()=>{if(editor?.drawing){editor.drawing=false;editor.stroke=null;flushDraft()}};canvas.onpointerup=end;canvas.onpointercancel=end;input.oninput=()=>{editor.value.text=input.value;changeDraft();fitText(textDisplay,input.value)};redrawEditor();updateEditorStatus()}
function redrawEditor(){if(!editor)return;const e=editor,v=e.value;const draw=v.mode==='draw';e.canvas.style.display=draw?'block':'none';e.textDisplay.style.display=draw?'none':'block';e.input.style.display=draw?'none':'block';if(draw)drawCanvas(e.canvas,e.strokes);else{if(e.input.value!==v.text)e.input.value=v.text;fitText(e.textDisplay,v.text)}e.switcher.textContent=draw?'文字入力':'手書き入力';e.undo.disabled=v.finished||!draw;e.erase.disabled=v.finished;e.switcher.disabled=v.finished;e.input.disabled=v.finished;e.done.disabled=v.finished;e.done.textContent=v.finished?'解答確定済み':'解答終了';e.canvas.style.touchAction=v.finished?'auto':'none'}
function changeDraft(){
 const e=editor;if(!e||e.value.finished||active?.phase!=='answer')return;
 e.value.ink=JSON.stringify(e.strokes);e.value.rev=uuid();e.dirty=true;writeError='';updateEditorStatus();
}
async function flushDraft(){
 clearTimeout(saveTimer);saveTimer=null;
 const e=editor;
 if(!e?.dirty||e.inFlight||!connected()||active?.phase!=='answer')return;
 const payload={...e.value};
 e.dirty=false;e.inFlight=true;updateEditorStatus();
 try{
  await dref().set(payload);e.saved=true;
 }catch(ex){
  if(editor!==e||active?.phase!=='answer')return;
  e.dirty=true;writeError='保存を確認できません。再試行してください。';
  if(payload.finished){e.value.finished=false;redrawEditor();}
 }finally{
  e.inFlight=false;
  if(editor===e)updateEditorStatus();
 }
}
function updateEditorStatus(){
 if(!editor)return;const e=editor;
 e.done.disabled=e.value.finished||!connected();
 e.status.textContent=!connected()?(e.dirty||e.inFlight?'サーバー未接続・未保存の入力あり':'サーバー未接続'):
  e.inFlight?'保存中…':writeError|| (e.dirty?'保存待ち…':e.value.finished?'解答確定済み':e.saved?'保存済み':'未入力');
 if(writeError&&connected()&&!e.inFlight){
  e.status.append(' ',button('再試行',()=>{writeError='';flushDraft()}));
 }
 if(connected()&&e.dirty&&!e.inFlight&&!saveTimer&&active?.phase==='answer'&&!writeError)saveTimer=setTimeout(flushDraft,120);
}
let finishDialog=null;
function closeFinishDialog(){if(finishDialog){const d=finishDialog;finishDialog=null;if(d.open)d.close();d.remove()}}
function finishAnswer(){
 const e=editor;
 if(!e||e.value.finished||!connected()||active?.phase!=='answer'||finishDialog)return;
 const sid=active.id,round=active.round;
 const d=node('dialog','card');finishDialog=d;
 Object.assign(d.style,{width:'min(90vw,440px)',maxWidth:'440px',color:'var(--ink)',background:'var(--panel)',padding:'20px'});
 d.setAttribute('aria-labelledby','finishTitle');
 const title=node('h2','','解答を確定しますか？');title.id='finishTitle';
 const actions=node('div','row');actions.style.justifyContent='space-between';actions.style.gap='16px';
 const cancel=button('入力に戻る',closeFinishDialog);cancel.autofocus=true;
 const confirmBtn=button('解答を確定する',()=>{
  closeFinishDialog();
  if(editor!==e||e.value.finished||!connected()||active?.id!==sid||active?.round!==round||active?.phase!=='answer')return;
  e.value.finished=true;e.dirty=true;writeError='';redrawEditor();updateEditorStatus();flushDraft();
 },'danger');
 actions.append(cancel,confirmBtn);d.append(title,node('p','','確定後は回答を変更できません。'),actions);
 d.addEventListener('cancel',ev=>{ev.preventDefault();closeFinishDialog()});
 d.addEventListener('close',()=>{if(finishDialog===d)finishDialog=null;d.remove()});
 document.body.append(d);d.showModal();cancel.focus();
}
function memberIcon(m){if(!isMirai()||m?.choiceRound!==active.round)return null;const i=node('img');i.src=m.choice==='super'?SUPER:NORMAL;i.alt=m.choice==='super'?'SUPER':'通常';return i}
function correctFor(id,d){return !!d&&judges[id]?.rev===d.rev&&judges[id]?.mark==='right'}
function publicPanels(){const g=node('div','panelgrid');for(const [id,m] of people()){const r=obj(active.results)[id]||{},p=node('article','seat'),head=node('div','seatname');const im=memberIcon(m);if(im)head.append(im);head.append(node('span','',m.name));p.append(head,makeBoard(r.answer||{},r.mark==='right'));g.append(p)}return g}
function pointsView(){const p=node('section');p.append(node('h1','','ポイント一覧'));const g=node('div','pointsgrid');const key=active.id+'/'+active.round;const animate=pointSeen!==key;pointSeen=key;const cells=[];for(const [id,m] of people()){const card=node('div','pointcard'),score=node('div','score'),add=Number(obj(active.gains)[id]||0),final=Number(obj(active.scores)[id]||0);score.textContent=animate?final-add:final;card.append(node('strong','',m.name),score,node('div','add','+'+add+' pt'));g.append(card);cells.push({score,add,final})}p.append(g);if(animate){let step=0;const max=Math.max(0,...cells.map(c=>c.add));if(max){clearInterval(scoreAnim);scoreAnim=setInterval(()=>{step++;for(const c of cells)c.score.textContent=c.final-c.add+Math.min(c.add,step);tick();if(step>=max)clearInterval(scoreAnim)},300)}}return p}
function rankingView(){const p=node('section');p.append(node('h1','center','現在のランキング'));const g=node('div','ranking'),scores=obj(active.scores),all=people().sort((a,b)=>(scores[b[0]]||0)-(scores[a[0]]||0));const slots=Math.max(12,...all.map(([id])=>Number(scores[id]||0)));const key=active.id+'/'+active.round,animate=rankSeen!==key;rankSeen=key;for(const [id,m] of all){const n=Number(scores[id]||0),rank=1+all.filter(([uid])=>(scores[uid]||0)>n).length,r=node('div','rankrow'+(rank===1?' first':''));const dolls=node('div','rankdolls');dolls.style.setProperty('--slots',slots);for(let i=0;i<n;i++){const img=node('img');img.src=NORMAL;img.alt='';img.style.setProperty('--delay',animate?Math.min(i*50,600)+'ms':'0ms');if(!animate)img.style.animation='none';dolls.append(img)}const score=node('div','rankscore',n+' ');score.append(node('small','','pt'));r.append(node('div','ranknum',rank+'位'),node('div','rankname',m.name),dolls,score);g.append(r)}p.append(g);return p}
// Host console. Only the Firebase UID authorized by Security Rules may operate it.
let adminKey='',adminSeats=new Map(),adminGrid=null,adminStatus=null,adminProgress=null,adminView=null,adminFlow=null;
function loginView(){const p=lobbyPanel('司会者ログイン','既存YABASUGIの管理者アカウントを使います。');if(user&&!user.isAnonymous)p.append(node('p','error','このアカウントにはクイズ管理権限がありません。Firebaseルールの管理者UIDを確認してください。'),button('ログアウト',()=>auth.signOut().catch(err)));else{const email=node('input'),pass=node('input');email.type='email';email.placeholder='メールアドレス';pass.type='password';pass.placeholder='パスワード';const form=node('form','stack');const b=node('button','primary','ログイン');b.type='submit';form.append(email,pass,b);form.onsubmit=async e=>{e.preventDefault();try{await auth.signInWithEmailAndPassword(email.value.trim(),pass.value)}catch(ex){err(ex)}};p.append(form)}app.replaceChildren(p)}
function soundBar(){const p=node('section','sound');p.append(node('strong','','音響'));for(const [k,name] of Object.entries({question:'出題',thinking:'回答時間BGM',tree:'この木なんの木',correct:'正解',bosshoot:'ボッシュート'})){const b=button(name,()=>sounds.isPlaying(k)?stop(k):play(k),k==='correct'?'danger':'');b.dataset.sound=k;p.append(b)}const range=node('input');range.type='range';range.min=0;range.max=100;range.value=audioVolume*100;range.setAttribute('aria-label','音量');range.oninput=()=>{audioVolume=Number(range.value)/100;sounds.setVolume(audioVolume)};p.append(button('全音停止',()=>sounds.stopAll()),node('span','muted','音量'),range);return p}
function setting(form,label,initial){const wrap=node('label','row');const i=node('input');i.type='checkbox';i.checked=initial;wrap.append(i,node('span','',label));form.append(wrap);return i}
function setupView(){const p=node('section','card lobby');p.append(node('h1','','新規企画'),node('p','muted','問題数・問題文の登録は不要です。'));const f=node('div','stack'),title=node('input');title.type='text';title.value='なんかふしぎ発見！';title.maxLength=60;const lim=node('input');lim.type='number';lim.min=0;lim.max=99;lim.step=1;lim.value=1;f.append(node('label','','企画名'),title,node('label','','スーパーみらいくん使用可能回数（全員共通・1人あたり）'),lim);const mirai=setting(f,'みらいくん選択機能',true),mark=setting(f,'正誤判定機能',true),score=setting(f,'ポイント・ランキング機能',true),auto=setting(f,'回答公開時に「この木なんの木」を自動再生',true);mark.onchange=()=>{score.disabled=!mark.checked};mirai.onchange=()=>lim.disabled=!mirai.checked;f.append(button('参加受付を開始',()=>run(async()=>{const n=Number(lim.value);if(!Number.isInteger(n)||n<0||n>99)throw Error('使用回数は0〜99の整数で指定してください');const id=uuid(),a={id,title:title.value.trim()||'回答システム',phase:'lobby',round:0,settings:{mirai:mirai.checked,superLimit:mirai.checked?n:0,mark:mark.checked,score:mark.checked&&score.checked,autoAudio:auto.checked},createdAt:firebase.database.ServerValue.TIMESTAMP};const r=await base().child('active').transaction(cur=>{if(cur&&cur.phase!=='ended')return;return a},undefined,false);if(!r.committed)throw Error('別の企画が進行中です') }),'primary'));p.append(f);return p}
async function changePhase(expected,update){const id=active.id,round=active.round;const r=await base().child('active').transaction(cur=>{if(!cur||cur.id!==id||cur.round!==round||cur.phase!==expected)return;return update(cur)},undefined,false);if(!r.committed)throw Error('進行状態が変わりました。再確認してください');return r.snapshot.val()}
function askEnd(){if(!confirm('この企画を終了しますか？過去の回答データは保持されます。'))return;run(async()=>{await changePhase(active.phase,c=>({...c,phase:'ended'}));stopBgm()})}
function nextQuestion(){
 if(!people().length){toast('参加者がいません');return}
 const phase=active?.phase;if(!['lobby','ranking','revealed'].includes(phase)||(phase==='revealed'&&isScore()))return;
 run(async()=>{await changePhase(phase,c=>{const next={...c,round:c.round+1,phase:'question'};delete next.results;delete next.gains;return next});stopBgm()});
}
function startRound(){
 if(!people().length){toast('参加者がいません');return}
 if(active?.phase!=='question')return;
 // Round number was assigned when the question was announced. No automatic thinking BGM.
 run(()=>changePhase('question',c=>({...c,phase:'answer'})));
}
function closeRound(){run(async()=>{await changePhase('answer',c=>({...c,phase:'closed'}));stop('thinking')})}
async function makeResults(){const [ds,js,ms]=await Promise.all([sref().child('drafts/'+active.round).once('value'),sref().child('judgments/'+active.round).once('value'),sref().child('members').once('value')]);const d=obj(ds.val()),j=obj(js.val()),m=obj(ms.val());const res={};for(const id of Object.keys(m)){const raw=d[id],a=normalize(raw);const verdict=isMark()&&raw&&j[id]?.rev===raw.rev?j[id].mark:'none';res[id]={answer:a,mark:['right','wrong'].includes(verdict)?verdict:'none'}}return res}
function revealRound(){run(async()=>{const results=await makeResults();const r=await changePhase('closed',c=>({...c,results,phase:'revealed'}));if(!isScore())await base().child('sessions/'+r.id+'/history/'+r.round).set({results,closedAt:firebase.database.ServerValue.TIMESTAMP}).catch(e=>toast('履歴保存失敗：'+e.message));if(active.settings?.autoAudio!==false)play('tree')})}
function markAnswer(id,mark){run(async()=>{if(!['answer','closed','revealed'].includes(active.phase)||!isMark())return;const d=active.phase==='revealed'?obj(active.results)[id]?.answer:drafts[id];if(!d||!hasAnswer(d)){toast('回答内容がありません');return}const rev=d.rev,phase=active.phase;if(phase==='revealed'){await changePhase('revealed',c=>{if(!c.results?.[id]||c.results[id].answer.rev!==rev)return;return {...c,results:{...c.results,[id]:{...c.results[id],mark}}}})}await sref().child('judgments/'+active.round+'/'+id).set({rev,mark});if(phase==='revealed'&&!isScore())await sref().child('history/'+active.round+'/results/'+id+'/mark').set(mark)})}
function hasAnswer(d){if(!d)return false;return d.mode==='text'?!!d.text?.trim():getStrokes(d).length>0}
function award(){const results=obj(active.results);const unjudged=people().filter(([id])=>hasAnswer(results[id]?.answer)&&!['right','wrong'].includes(results[id]?.mark));if(unjudged.length&&!confirm(unjudged.length+'名が未判定です。0点としてポイントを確定しますか？'))return;run(async()=>{const ms=obj((await sref().child('members').once('value')).val()),id=active.id,round=active.round;const r=await changePhase('revealed',c=>{const gains={},scores={...obj(c.scores)};for(const [uid,m] of Object.entries(ms)){const hit=c.results?.[uid]?.mark==='right'&&hasAnswer(c.results[uid].answer);const n=hit?(c.settings?.mirai!==false&&m.choiceRound===round&&m.choice==='super'?3:1):0;gains[uid]=n;scores[uid]=(Number(scores[uid])||0)+n}return {...c,gains,scores,phase:'points'}});await base().child('sessions/'+id+'/history/'+round).set({results:obj(r.results),gains:obj(r.gains),scores:obj(r.scores),closedAt:firebase.database.ServerValue.TIMESTAMP}).catch(e=>toast('得点は確定済みですが履歴保存失敗：'+e.message))})}
function nextRanking(){run(()=>changePhase('points',c=>({...c,phase:'ranking'})))}
// Host-authorized seat recovery. Never authorize by nickname or by the public UID alone.
// The host checks the participant's device, then transfers the seat in one RTDB transaction.
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o||{},k);
function validRecoveryUid(uid){return typeof uid==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(uid)&&!own(Object.prototype,uid)&&uid!=='prototype'}
function transferredQuiz(current,sid,oldUid,newUid){
 if(!current?.active||current.active.id!==sid||current.active.phase==='ended'||!validRecoveryUid(oldUid)||!validRecoveryUid(newUid)||oldUid===newUid)return;
 const oldSession=current.sessions?.[sid];
 if(!oldSession||!own(oldSession.members,oldUid)||own(oldSession.members,newUid))return;
 const next=JSON.parse(JSON.stringify(current)),a=next.active,s=next.sessions[sid];
 const maps=[s.members,a.results,a.gains,a.scores];
 for(const round of Object.values(obj(s.drafts)))maps.push(round);
 for(const round of Object.values(obj(s.judgments)))maps.push(round);
 for(const h of Object.values(obj(s.history)))maps.push(h?.results,h?.gains,h?.scores);
 if(maps.some(m=>own(m,newUid)))return;
 for(const m of maps){if(own(m,oldUid)){m[newUid]=m[oldUid];delete m[oldUid]}}
 return next;
}
function showRecovery(){
 if(!ADMIN||!adminAllowed||!active?.id||active.phase==='ended')return;
 const sid=active.id,d=node('dialog','card');
 Object.assign(d.style,{width:'min(92vw,500px)',color:'var(--ink)',background:'var(--panel)',padding:'20px'});
 const select=node('select');select.setAttribute('aria-label','復帰させる元の参加者');select.style.width='100%';
 const empty=node('option','','元の参加者を選択');empty.value='';select.append(empty);
 for(const [id,m] of people()){const o=node('option','',m.name+'（'+id.slice(-6)+'）');o.value=id;select.append(o)}
 const input=node('input');input.type='text';input.autocomplete='off';input.spellcheck=false;input.placeholder='回答者画面の復帰用ID';input.setAttribute('aria-label','新しい復帰用ID');
 const status=node('p','muted','同姓同名に注意し、本人の端末に表示されたIDを確認してください。');
 const actions=node('div','row'),cancel=button('キャンセル',()=>d.close());
 const apply=button('元の席に復帰させる',async()=>{
  if(busy||!ADMIN||!adminAllowed||active?.id!==sid||active.phase==='ended')return;
  const from=select.value,to=input.value.trim();
  if(!validRecoveryUid(from)||!validRecoveryUid(to)||from===to||!own(members,from)||own(members,to)){status.textContent='元の参加者と、未登録の新しい復帰用IDを確認してください。';return}
  if(!confirm(members[from].name+' さん本人の端末を確認しましたか？ 元のIDから新しいIDへ席・得点・回答を移します。'))return;
  busy=true;apply.disabled=true;cancel.disabled=true;select.disabled=true;input.disabled=true;status.textContent='復帰処理中…';
  try{
   requireOnline();const ref=base();await ref.once('value');
   const result=await ref.transaction(cur=>transferredQuiz(cur,sid,from,to),undefined,false);
   if(!result.committed)throw Error('参加者または企画の状態が変わりました。再確認してください。');
   d.close();toast('参加者の復帰が完了しました。');
  }catch(e){status.textContent=e?.message||'復帰処理に失敗しました。';}
  finally{busy=false;apply.disabled=false;cancel.disabled=false;select.disabled=false;input.disabled=false;render()}
 },'primary');
 actions.append(cancel,apply);const form=node('div','stack');form.append(node('h2','','参加者の復帰'),node('p','muted','認証IDが変わった参加者の元の席・得点・スーパー残数・保存済み回答を引き継ぎます。'),select,input,status,actions);d.append(form);
 d.addEventListener('cancel',e=>{if(busy)e.preventDefault()});d.addEventListener('close',()=>d.remove());document.body.append(d);d.showModal();
}
function showHistory(){run(async()=>{const v=(await sref().child('history').once('value')).val()||{};const dialog=node('dialog','card'),h=node('h2','','回答履歴');dialog.append(h);const entries=Object.entries(v).sort((a,b)=>Number(a[0])-Number(b[0]));if(!entries.length)dialog.append(node('p','muted','まだ公開済みの履歴がありません。'));for(const [r,rec] of entries){const details=node('details');details.append(node('summary','','回答回 '+r));const grid=node('div','panelgrid');for(const [id,m] of people()){const s=node('div','seat'),x=rec.results?.[id]||{};s.append(node('strong','',m.name+'　+'+(rec.gains?.[id]||0)+'pt'),makeBoard(x.answer||{},x.mark==='right'));grid.append(s)}details.append(grid);dialog.append(details)}dialog.append(button('閉じる',()=>dialog.close()));dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal()})}
function adminSeatUpdate(){if(!adminGrid||!active)return;const phase=active.phase,all=people();if(adminProgress){const total=all.length,finished=all.filter(([id])=>drafts[id]?.finished).length,selectedCount=all.filter(([,m])=>m.choiceRound===active.round).length;adminProgress.textContent=phase==='answer'?`解答終了 ${finished} / ${total}人${isMirai()?' ｜ 人形選択 '+selectedCount+'/'+total+'人':''}`:`参加者 ${total}人`}
 for(const [id,m] of all){let c=adminSeats.get(id);if(!c){const p=node('article','seat'),head=node('div','seatname'),boardWrap=node('div'),status=node('div','muted'),marks=node('div','markbuttons'),buttons={};for(const [k,t] of Object.entries({none:'未判定',right:'正解',wrong:'不正解'})){const b=button(t,()=>markAnswer(id,k),k);buttons[k]=b;marks.append(b)}p.append(head,boardWrap,status,marks);adminGrid.append(p);c={p,head,boardWrap,status,marks,buttons,signature:'',headSignature:''};adminSeats.set(id,c)}const d=phase==='revealed'?obj(active.results)[id]?.answer:drafts[id];const mark=phase==='revealed'?(obj(active.results)[id]?.mark||'none'):judges[id]?.rev===d?.rev?(judges[id]?.mark||'none'):'none';const sig=JSON.stringify([d?.rev,d?.mode,d?.text,d?.ink,phase==='revealed'&&mark==='right']);if(c.signature!==sig){c.signature=sig;c.boardWrap.replaceChildren(makeBoard(d||{},phase==='revealed'&&mark==='right'))}const hs=JSON.stringify([m.name,m.choice,m.choiceRound,active.round]);if(hs!==c.headSignature){c.headSignature=hs;c.head.replaceChildren();const im=memberIcon(m);if(im)c.head.append(im);c.head.append(node('span','',m.name))}c.status.textContent=phase==='lobby'?(isMirai()?'スーパー残り '+m.remaining+'回':'登録済み'):phase==='answer'?(!d?(isMirai()&&m.choiceRound!==active.round?'人形選択待ち':'入力待ち'):d.finished?'解答終了':'入力中'):(hasAnswer(d)?'解答確定':'無回答');c.marks.hidden=phase==='lobby'||!isMark();c.marks.style.display=c.marks.hidden?'none':'flex';for(const [k,b] of Object.entries(c.buttons)){b.classList.toggle('active',mark===k);b.disabled=!hasAnswer(d)||!roundLoaded||busy}}
 // Fixed order by initial join time, not by score or arrival of drafts. Do not reorder existing DOM on stroke updates.
 const desired=all.map(([id])=>adminSeats.get(id).p);if(desired.some((p,i)=>adminGrid.children[i]!==p))desired.forEach(p=>adminGrid.append(p));for(const [id,c] of adminSeats)if(!members[id]){c.p.remove();adminSeats.delete(id)}
}
function renderAdmin(){if(authStatus==='loading'&&user){app.replaceChildren(lobbyPanel('接続中','司会者権限を確認しています'));return}if(!user||!adminAllowed){adminKey='';loginView();return}$('heading').textContent='司会者卓'+(active?.title?' ｜ '+active.title:'');const key=[active?.id,active?.phase,active?.round].join(':');if(adminKey!==key){adminKey=key;adminSeats=new Map();adminGrid=null;adminProgress=null;adminView=null;adminFlow=null;const p=node('section');const head=node('div','statehead');head.append(node('h1','',active?.phase==='question'?'第'+active.round+'問 出題中':active?.phase&&active.phase!=='ended'?PHASE[active.phase]:'回答システム'),button('ログアウト',()=>{stopBgm();auth.signOut().catch(err)}));p.append(head);if(!active||active.phase==='ended'){p.append(setupView())}else{const phase=active.phase,flow=node('div','phasebuttons');adminFlow=flow;const actions=[];if(phase==='lobby')actions.push(['第1問の出題へ',nextQuestion,'primary']);if(phase==='question')actions.push(['回答スタート',startRound,'primary']);if(phase==='answer')actions.push(['回答締切',closeRound,'danger']);if(phase==='closed')actions.push(['回答公開',revealRound,'primary']);if(phase==='revealed'){if(isScore())actions.push(['ポイント一覧',award,'primary']);else actions.push(['次の出題へ',nextQuestion,'primary'])}if(phase==='points')actions.push(['ランキング表示',nextRanking,'primary']);if(phase==='ranking')actions.push(['次の出題へ',nextQuestion,'primary']);for(const [t,f,c] of actions){const b=button(t,f,c);b.dataset.phaseaction='1';flow.append(b)}flow.append(button('参加者の復帰',showRecovery),button('履歴',showHistory),button('企画終了',askEnd,'danger'));p.append(flow);adminProgress=node('p','progress');p.append(adminProgress);if(phase==='question'){p.append(questionView())}else if(['lobby','answer','closed','revealed'].includes(phase)){adminGrid=node('div','panelgrid');p.append(adminGrid)}else if(phase==='points')p.append(pointsView());else if(phase==='ranking')p.append(rankingView())}app.replaceChildren(p,soundBar());soundStatus()}
 if(adminGrid)adminSeatUpdate();else if(adminProgress&&active?.phase==='question')adminProgress.textContent='参加者 '+people().length+'人';if(adminFlow)adminFlow.querySelectorAll('[data-phaseaction]').forEach(b=>b.disabled=busy||!connected()||!memberLoaded||(['lobby','question'].includes(active.phase)&&!people().length)||(['closed','revealed'].includes(active.phase)&&!roundLoaded));}
boot();
