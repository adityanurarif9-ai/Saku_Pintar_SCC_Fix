import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import React,{act} from 'react';


const dir=await mkdtemp(path.resolve('.auth-qa-'));
after(()=>rm(dir,{recursive:true,force:true}));
await build({entryPoints:['src/Dashboard.jsx'],outfile:path.join(dir,'dashboard.mjs'),bundle:true,format:'esm',platform:'node',external:['react','react-dom','exceljs'],define:{'import.meta.env.PROD':'false','import.meta.env.DEV':'true'}});
const empty={balance:100000,income:100000,expense:0,activities:[],goals:[{id:'goal-qa',name:'QA Laptop',target:50000,saved:0}]};
let Dashboard;
async function mount(t,api){
 const dom=new JSDOM('<div id="root"></div>',{url:'https://saku.test/'});
 const previous={};
 for(const [key,value] of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,localStorage:dom.window.localStorage,FormData:dom.window.FormData,IS_REACT_ACT_ENVIRONMENT:true})){
  previous[key]=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
 }
 dom.window.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 localStorage.setItem('sakupintar:preferences:v1:qa-user',JSON.stringify({onboarded:true}));
 Dashboard ||= (await import(pathToFileURL(path.join(dir,'dashboard.mjs')))).default;
 const {createRoot}=await import('react-dom/client');
 const root=createRoot(document.getElementById('root'));
 await act(async()=>root.render(React.createElement(Dashboard,{api,account:{user:{id:'qa-user'},profile:{role:'user',display_name:'QA'}}})));
 t.after(async()=>{await act(async()=>root.unmount());dom.window.close();for(const [key,descriptor] of Object.entries(previous)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
 return {text:()=>document.body.textContent,async click(label){const button=[...document.querySelectorAll('button')].find(b=>b.textContent===label);assert(button,'Missing button '+label);await act(async()=>button.click());},async save(){const form=document.querySelector('[role="dialog"] form');assert(form);form.querySelector('[name="amount"]').value='1000';if(form.querySelector('[name="name"]'))form.querySelector('[name="name"]').value='QA test';await act(async()=>form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true})));await act(async()=>new Promise(resolve=>setTimeout(resolve,10)));}};
}

for(const [type,open] of [['income','Tambah Saldo'],['expense','Catat Pengeluaran'],['goal','+ Buat target'],['transfer','Isi celengan']]){
 test(`${type} acknowledgement triggers a fresh wallet read instead of replacing the snapshot`,async t=>{
  let loads=0,writes=0;
  const view=await mount(t,{load:async()=>({...empty,balance:++loads===1?100000:99000}),submit:async actual=>{assert.equal(actual,type);writes++;return type==='goal'?{id:'new-goal'}:{duplicate:false,transaction:{id:'new-transaction'}};}});
  if(type==='goal'||type==='transfer')await view.click('Celengan');
  await view.click(open);await view.save();assert.equal(writes,1);assert.equal(loads,2);assert.equal(document.querySelector('[role="dialog"]'),null);assert.match(view.text(),/Berhasil disimpan|Pengeluaran berhasil/);
  await view.click('Beranda');assert.match(document.querySelector('.balance-number').textContent,/99\.000/);
 });
}
test('a failed refresh after a successful save retries only the read, never the transaction',async t=>{
 let loads=0,writes=0;const view=await mount(t,{load:async()=>{loads++;if(loads===2)throw new Error('Koneksi terputus saat memuat saldo.');return empty;},submit:async()=>{writes++;return {transaction:{id:'saved'}};}});
 await view.click('Tambah Saldo');await view.save();assert.match(view.text(),/Berhasil disimpan ke akunmu/);assert.match(view.text(),/Koneksi terputus/);assert.equal(document.querySelector('[role="dialog"]'),null);
 await view.click('Coba Lagi');assert.equal(writes,1);assert.equal(loads,3);assert.match(view.text(),/Saldo tersedia/);
});
