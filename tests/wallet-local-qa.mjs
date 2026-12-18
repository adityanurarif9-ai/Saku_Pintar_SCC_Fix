import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import {localApp} from './helpers/local-app.mjs';
import {statisticsExcel} from '../src/statistics-export.js';
import {schoolReport} from '../src/school-report.js';
const qa=await localApp();const server=qa.app.listen(0,'127.0.0.1');await once(server,'listening');
after(async()=>{await new Promise(resolve=>server.close(resolve));await qa.close();});
const base='http://127.0.0.1:'+server.address().port;
async function request(url,{cookie,body,method=body===undefined?'GET':'POST',key}={}){
 const response=await fetch(base+url,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(key?{'Idempotency-Key':key}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0],cache:response.headers.get('cache-control')};
}
let cookie,goalId;
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
test('anonymous admin access returns 401 instead of a server error; private responses are not cached',async()=>{
 const result=await request('/api/admin/users');assert.equal(result.status,401);assert.equal(result.cache,'no-store');
});
test('the built application opens from a checkout under a hidden directory',async()=>{
 const response=await fetch(base+'/');assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/html/);assert.match(await response.text(),/id="root"/);
});
test('verified local account logs in and its cookie immediately loads the correct wallet',async()=>{
 const result=await request('/api/auth/login',{body:{email:'qa-member@example.test',password:qa.password}});assert.equal(result.status,200);assert.equal(result.body.data.id,qa.member);cookie=result.cookie;
 const me=await request('/api/auth/me',{cookie});assert.equal(me.body.data.id,qa.member);assert.equal(me.cache,'no-store');assert.equal((await request('/api/wallet/summary',{cookie})).body.data.balance,0);
 assert.equal((await request('/api/admin/users',{cookie})).status,403);
});
test('income and expense save once, retries do not double debit, invalid expenses roll back',async()=>{
 const key=crypto.randomUUID(),income={amount:100000,name:'QA pemasukan',date:day,notes:'Fixture lokal'};
 assert.equal((await request('/api/wallet/income',{cookie,key,body:income})).status,201);
 assert.equal((await request('/api/wallet/income',{cookie,key,body:income})).body.data.duplicate,true);
 assert.equal((await request('/api/wallet/income',{cookie,key,body:{...income,amount:200000}})).status,409);
 assert.equal((await request('/api/wallet/expense',{cookie,key:crypto.randomUUID(),body:{amount:25000,name:'QA makan',category:'Makanan',date:day}})).status,201);
 assert.equal((await request('/api/wallet/expense',{cookie,key:crypto.randomUUID(),body:{amount:999999,name:'Ditolak',category:'Makanan',date:day}})).status,400);
 const summary=(await request('/api/wallet/summary',{cookie})).body.data;assert.equal(summary.balance,75000);assert.equal(summary.activities.length,2);assert.equal(summary.income,100000);assert.equal(summary.expense,25000);
 assert.equal((await qa.pool.query('SELECT balance FROM wallet_accounts WHERE user_id=$1',[qa.other])).rows[0].balance,0);
});
test('savings creation and transfer preserve ownership, target bounds and available balance',async()=>{
 const goal=await request('/api/savings/goals',{cookie,body:{name:'QA celengan',target:50000,initialAmount:0}});assert.equal(goal.status,201);goalId=goal.body.data.id;
 const transfer={goalId,amount:15000,date:day,notes:'QA transfer'};
 assert.equal((await request('/api/savings/transfer',{cookie,key:crypto.randomUUID(),body:transfer})).status,201);
 assert.equal((await request('/api/savings/transfer',{cookie,key:crypto.randomUUID(),body:{...transfer,amount:40000}})).status,400);
 const other=(await request('/api/auth/login',{body:{email:'qa-other@example.test',password:qa.password}})).cookie;
 assert.equal((await request('/api/savings/transfer',{cookie:other,key:crypto.randomUUID(),body:{...transfer,amount:1}})).status,404);
 const summary=(await request('/api/wallet/summary',{cookie})).body.data;assert.equal(summary.balance,60000);assert.equal(summary.goals[0].saved,15000);assert.equal(summary.activities.length,3);
});
test('Excel export from the actual HTTP wallet snapshot reconciles income, expense, savings and dates',async()=>{
 const summary=(await request('/api/wallet/summary',{cookie})).body.data;
 const month=day.slice(0,7);const buffer=await statisticsExcel(summary.activities,month,{studentName:'QA Lokal',className:'X QA',currentBalance:summary.balance});
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(buffer);assert.equal(workbook.worksheets.length,5);
 const rows=workbook.getWorksheet('Transaksi');const values=[];rows.eachRow(row=>values.push(row.values));
 assert(values.flat(2).some(value=>value==='QA pemasukan'));assert(values.flat(2).some(value=>value==='QA makan'));
 const text=JSON.stringify(workbook.getWorksheet('Ringkasan').getSheetValues());assert(text.includes('60000'));assert(text.includes('100000'));assert(text.includes('25000'));assert(text.includes('15000'));
});
test('initial savings allocation appears in the ledger and retrying goal creation cannot deduct twice',async()=>{
 const body={name:'QA celengan awal',target:20000,initialAmount:5000,date:day,notes:'Setoran awal QA'},key=crypto.randomUUID();
 const first=await request('/api/savings/goals',{cookie,key,body});assert.equal(first.status,201);
 const repeat=await request('/api/savings/goals',{cookie,key,body});assert.equal(repeat.status,200);assert.equal(repeat.body.data.id,first.body.data.id);
 const summary=(await request('/api/wallet/summary',{cookie})).body.data;assert.equal(summary.balance,55000);assert.equal(summary.goals.length,2);
 const initial=summary.activities.filter(a=>a.goal_id===first.body.data.id);assert.equal(initial.length,1);assert.equal(initial[0].kind,'transfer');assert.equal(initial[0].amount,5000);
 const report=schoolReport(summary.activities,day.slice(0,7),{currentBalance:summary.balance});assert.equal(report.opening,0);assert.equal(report.closing,55000);assert.equal(report.transfer,20000);
 const changed=await request('/api/savings/goals',{cookie,key,body:{...body,initialAmount:6000}});assert.equal(changed.status,409);
});
