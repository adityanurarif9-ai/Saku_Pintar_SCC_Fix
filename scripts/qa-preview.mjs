// Local disposable UI preview with synthetic test accounts only; never for production.
import {setup} from '../tests/vps-helpers.mjs';
const cleanup=[];
await setup({after:fn=>cleanup.push(fn)},{port:5179,origin:'http://127.0.0.1:5179'});
console.log('Synthetic SakuPintar UI: http://127.0.0.1:5179 (member@example.test / Fixture-old-password!)');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{for(const close of cleanup)await close();process.exit(0);});
