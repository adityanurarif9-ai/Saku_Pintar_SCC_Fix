import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('browser API contract uses cookies, preserves recovery link in memory, and revalidates cross-tab sessions',async()=>{
 const saved={window:globalThis.window,history:globalThis.history,fetch:globalThis.fetch,BroadcastChannel:globalThis.BroadcastChannel};
 const channels=[],calls=[],events=[],replaced=[];let session={user:{id:'member-id',email:'member@example.test'},access_token:'cookie-session'};
 globalThis.window={location:{hash:'#action=reset&token=fixture-token',pathname:'/',search:''}};
 globalThis.history={replaceState:(...args)=>replaced.push(args)};
 globalThis.BroadcastChannel=class{constructor(){channels.push(this);}postMessage(value){assert.equal(value,'session-changed');}};
 globalThis.fetch=async(url,options)=>{calls.push([url,options]);return new Response(JSON.stringify(url==='/api/auth/session'||url==='/api/auth/login'?{session}:url==='/api/wallet'?{balance:1000}:{}),{status:200,headers:{'Content-Type':'application/json'}});};
 try{
  const source=(await readFile(new URL('../src/api-client.js',import.meta.url),'utf8')).replace("'./auth-errors'",JSON.stringify(new URL('../src/auth-errors.js',import.meta.url).href));
  const {apiClient,emailLink}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  assert.equal(replaced[0][2],'/');assert.equal(emailLink.token,'fixture-token');
  const sub=apiClient.auth.onAuthStateChange((event,next)=>events.push([event,next]));await Promise.resolve();assert.equal(events[0][0],'PASSWORD_RECOVERY');
  const signed=await apiClient.auth.signInWithPassword({email:'member@example.test',password:'fixture'});assert.equal(signed.error,null);assert.equal(signed.data.session.user.id,'member-id');
  const controller=new AbortController();assert.equal((await apiClient.rpc('wallet_snapshot').abortSignal(controller.signal)).data.balance,1000);
  assert.equal(calls.at(-1)[1].signal,controller.signal);assert(calls.every(([,o])=>o.credentials==='same-origin'&&o.cache==='no-store'&&o.headers['X-Saku-Request']==='1'));
  session=null;await channels[0].onmessage();assert.equal(events.at(-1)[0],'SIGNED_OUT');
  const reset=await apiClient.auth.updateUser({password:'fixture-new-password'});assert.equal(reset.error,null);assert.equal(emailLink.token,null);
  assert.equal(JSON.parse(calls.at(-1)[1].body).token,'fixture-token');sub.data.subscription.unsubscribe();
 }finally{for(const [name,value] of Object.entries(saved)){if(value===undefined)delete globalThis[name];else globalThis[name]=value;}}
});
