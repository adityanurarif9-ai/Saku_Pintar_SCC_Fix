// Same-origin API. Credentials live only in an HttpOnly cookie, never localStorage.
export {authMessage} from './auth-errors';
export const authConfigured=true;
export const authLinkIssue='';
const listeners=new Set();
const params=typeof window==='undefined'?new URLSearchParams():new URLSearchParams(window.location.hash.slice(1));
export const emailLink={action:params.get('action'),token:params.get('token')};
if(emailLink.token&&typeof window!=='undefined')history.replaceState(null,'',window.location.pathname+window.location.search);
const channel=typeof window!=='undefined'&&typeof BroadcastChannel!=='undefined'?new BroadcastChannel('sakupintar-session'):null;
const emit=(event,session,broadcast=true)=>{for(const fn of listeners)fn(event,session);if(broadcast)channel?.postMessage('session-changed');};
if(channel)channel.onmessage=async()=>{try{const {session}=await request('/auth/session');emit(session?'SIGNED_IN':'SIGNED_OUT',session,false);}catch{/* Retry on the next explicit reload. */}};
export async function request(url,{method='GET',body,signal,raw=false}={}){
 const response=await fetch('/api'+url,{method,credentials:'same-origin',cache:'no-store',signal,headers:{'X-Saku-Request':'1',...(body===undefined?{}:{'Content-Type':raw?'image/jpeg':'application/json'})},body:body===undefined?undefined:raw?body:JSON.stringify(body)});
 const value=await response.json();if(!response.ok)throw Object.assign(new Error(value.error?.message||'Permintaan gagal.'),value.error,{status:response.status,accountMessage:true});return value;
}
const result=work=>Promise.resolve().then(work).then(data=>({data,error:null}),error=>({data:null,error}));
function task(work){let signal;return {abortSignal(s){signal=s;return this;},then(ok,bad){return result(()=>work(signal)).then(ok,bad);}};}
const rpcRoutes={wallet_snapshot:['GET','/wallet'],wallet_mutate:['POST','/wallet'],admin_members:['GET','/admin/members'],app_runtime_status:['GET','/status'],set_app_maintenance:['POST','/admin/maintenance']};
export const apiClient={
 rpc(name,args={}){return task(signal=>{const route=rpcRoutes[name];if(!route)throw new Error('Endpoint tidak tersedia.');const body=name==='set_app_maintenance'?{enabled:args.p_enabled,message:args.p_message}:args;return request(route[1],{method:route[0],signal,...(route[0]==='POST'?{body}:{})});});},
 profile(signal){return task(s=>request('/profile',{signal:signal||s}));},
 auth:{
  onAuthStateChange(fn){listeners.add(fn);if(emailLink.action==='reset'&&emailLink.token)queueMicrotask(()=>{if(listeners.has(fn))fn('PASSWORD_RECOVERY',null);});return {data:{subscription:{unsubscribe(){listeners.delete(fn);}}}};},
  getSession(){return result(()=>request('/auth/session'));},
  signInWithPassword(values){return result(async()=>{const data=await request('/auth/login',{method:'POST',body:values});emit('SIGNED_IN',data.session);return data;});},
  signOut(){return result(async()=>{await request('/auth/logout',{method:'POST',body:{}});emit('SIGNED_OUT',null);return {};});},
  signUp({email,password,options}){return result(()=>request('/auth/signup',{method:'POST',body:{email,password,name:options?.data?.display_name}}));},
  resetPasswordForEmail(email){return result(()=>request('/auth/forgot',{method:'POST',body:{email}}));},
  resend({email}){return result(()=>request('/auth/resend',{method:'POST',body:{email}}));},
  updateUser({password}){return result(async()=>{await request('/auth/reset',{method:'POST',body:{token:emailLink.token,password}});emailLink.token=null;emit('SIGNED_OUT',null);return {};});},
 }
};
