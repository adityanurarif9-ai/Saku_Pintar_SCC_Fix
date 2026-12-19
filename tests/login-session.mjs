// Component regressions: real React components in a disposable DOM; no database,
// real account, email provider, or browser session is accessed.
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import React,{act,StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

const dir=await mkdtemp(path.resolve('.auth-qa-'));
after(()=>rm(dir,{recursive:true,force:true}));
await build({entryPoints:['src/AuthGate.jsx'],outfile:path.join(dir,'gate.mjs'),bundle:true,format:'esm',platform:'node',external:['react','react-dom'],define:{'import.meta.env.PROD':'false','import.meta.env.DEV':'true'}});
let Gate;
const ready={checked:true,loaded:true,status:{maintenance:false,message:'Siap'},refresh:async()=>{}};
const user={id:'qa-user',email:'qa@example.test',display_name:'QA',role:'user',avatar_path:null};
const noSession=()=>Promise.reject(Object.assign(new Error('Login diperlukan.'),{status:401}));
const deferred=()=>{let resolve,reject;const promise=new Promise((ok,bad)=>{resolve=ok;reject=bad;});return {promise,resolve,reject};};
async function mount(t,{client,url='https://saku.test/',strict=false}={}){
 const dom=new JSDOM('<!doctype html><div id="root"></div>',{url});
 const previous={};
 for(const [key,value] of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,FormData:dom.window.FormData,IS_REACT_ACT_ENVIRONMENT:true})){
  previous[key]=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
 }
 dom.window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 Gate ||= (await import(pathToFileURL(path.join(dir,'gate.mjs')))).default;
 const root=createRoot(document.getElementById('root'));
 const contents=React.createElement(Gate,{client,runtime:ready},account=>React.createElement('main',null,React.createElement('h1',null,'Dompet '+account.profile.display_name),React.createElement('button',{onClick:()=>account.signOut()},'Keluar QA')));
 await act(async()=>{root.render(strict?React.createElement(StrictMode,null,contents):contents);});
 t.after(async()=>{await act(async()=>root.unmount());dom.window.close();for(const [key,descriptor] of Object.entries(previous)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
 return {text:()=>document.body.textContent,async click(label){const button=[...document.querySelectorAll('button')].find(b=>b.textContent===label);assert(button,'Missing button '+label);await act(async()=>button.click());},async login(){const form=document.querySelector('form');assert(form,'Login form missing');
  await act(async()=>{const input=document.querySelector('input[name="email"]');Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(input,'qa@example.test');input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));});
  document.querySelector('input[name="password"]').value='FixturePassword123!';
  if(document.querySelector('input[name="name"]'))document.querySelector('input[name="name"]').value='QA';
  if(document.querySelector('input[name="confirm"]'))document.querySelector('input[name="confirm"]').value='FixturePassword123!';
  await act(async()=>form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})));
 }};
}
test('a successful login renders the authenticated wallet immediately, without reload',async t=>{
 let calls=0;const view=await mount(t,{client:{me:()=>{calls++;return noSession();},login:async()=>user,logout:async()=>{}}});
 assert.match(view.text(),/Masuk ke SakuPintar/);await view.login();assert.match(view.text(),/Dompet QA/);assert.equal(calls,1);await view.click('Keluar QA');assert.match(view.text(),/Masuk ke SakuPintar/);
});
test('verified email resolves once under Strict Mode, then login reaches wallet without hard refresh',async t=>{
 const verify=deferred();let calls=0;
 const view=await mount(t,{strict:true,url:'https://saku.test/?verification=1&token=fixture-token',client:{me:noSession,verifyEmail:()=>{calls++;return verify.promise;},login:async()=>user,logout:async()=>{}}});
 await act(async()=>verify.resolve({}));assert.equal(calls,1);assert.match(view.text(),/Email terverifikasi/);await view.click('Masuk');await view.login();assert.match(view.text(),/Dompet QA/);
});
test('retry after invalid profile hydrates a corrected response with the same account ID',async t=>{
 let calls=0;const view=await mount(t,{client:{me:async()=>++calls===1?{...user,role:'invalid'}:user,logout:async()=>{}}});
 assert.match(view.text(),/Profil belum dapat dimuat/);await view.click('Coba Lagi');assert.match(view.text(),/Dompet QA/);
});
test('wrong password remains on login with a useful error and never mounts a wallet',async t=>{
 const view=await mount(t,{client:{me:noSession,login:async()=>{throw new Error('Email atau password salah.');}}});await view.login();assert.match(view.text(),/Email atau password salah/);assert.doesNotMatch(view.text(),/Dompet QA/);
});
test('a stored cookie session opens the wallet on a new mount',async t=>{
 const view=await mount(t,{client:{me:async()=>user}});assert.match(view.text(),/Dompet QA/);assert.doesNotMatch(view.text(),/Masuk ke SakuPintar/);
});
test('verification failure settles on a retryable error under Strict Mode',async t=>{
 const pending=deferred();let calls=0;const view=await mount(t,{strict:true,url:'https://saku.test/?verification=1&token=expired-fixture',client:{me:noSession,verifyEmail:()=>{calls++;return pending.promise;}}});
 await act(async()=>pending.reject(new Error('Tautan kedaluwarsa.')));assert.equal(calls,1);assert.match(view.text(),/Verifikasi gagal/);assert.match(view.text(),/Tautan kedaluwarsa/);
});
test('email-change confirmation resolves once under Strict Mode instead of hanging',async t=>{
 const pending=deferred();let calls=0;const view=await mount(t,{strict:true,url:'https://saku.test/?email-change=1&token=fixture-token',client:{me:noSession,confirmEmailChange:()=>{calls++;return pending.promise;}}});
 await act(async()=>pending.resolve({}));assert.equal(calls,1);assert.match(view.text(),/Email diperbarui/);
});

for(const [state,expected] of [['sent',/diterima layanan pengirim email/],['pending',/masih antre/],['skipped',/layanan email belum siap/]]){
 test(`signup reports ${state} delivery without falsely promising inbox delivery`,async t=>{
  const view=await mount(t,{client:{me:noSession,register:async()=>({emailDelivery:state})}});
  await view.click('Daftar');await view.login();assert.match(view.text(),expected);assert.match(view.text(),/bukan kode angka/);assert.doesNotMatch(view.text(),/Tautan verifikasi sudah dikirim ke emailmu/);
 });
}
