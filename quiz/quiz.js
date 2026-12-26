
let playerAuthStage='initialization',playerAuthPending=false;

function authDiagnostic(e){
 const code=typeof e?.code==='string'&&/^[a-z][a-z0-9-]*\/[a-z0-9-]+$/i.test(e.code)?e.code:null;
 return code||(['SecurityError','TypeError','ReferenceError','AbortError','Error'].includes(e?.name)?e.name:'unknown-error');
}

async function signInPlayer(){
 const recoverable=new Set([
  'auth/unsupported-persistence-type',
  'auth/web-storage-unsupported',
  'auth/operation-not-supported-in-this-environment',
  'auth/internal-error'
 ]);
 playerAuthStage='restore';
 const restored=await restoredUser();
 if(restored?.isAnonymous)return;
 if(restored){
  playerAuthStage='sign-out';
  await auth.signOut();
 }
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
  playerAuthStage='sign-in:'+mode;
  await auth.signInAnonymously();
  return;
 }
 throw lastError;
}

async function retryPlayer(){
 if(playerAuthPending)return;
 playerAuthPending=true;
 authStatus='loading';
 authError='';
 connectionText();
 render();
 try{
  await signInPlayer();
 }catch(e){
  authStatus='error';
  const code=authDiagnostic(e);
  const message=code==='auth/operation-not-allowed'
   ?'匿名認証が無効です。司会者に連絡してください。'
   :code==='auth/network-request-failed'
   ?'通信できません。接続を確認して再試行してください。'
   :'参加者の認証に失敗しました。再試行してください。';
  authError=message+'（診断: '+playerAuthStage+' / '+code+'）';
  console.error('[YABASUGI quiz auth]',playerAuthStage,code);
  connectionText();
  render();
 }finally{
  playerAuthPending=false;
 }
}

