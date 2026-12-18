// Disposable UI QA. No real database or email provider is connected.
import {localApp} from './local-app.mjs';
const qa=await localApp();
const server=qa.app.listen(5186,'127.0.0.1',()=>console.log('Local QA ready: http://127.0.0.1:5186 — qa-member@example.test / Local-QA-Password123!'));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(async()=>{await qa.close();process.exit(0);}));
