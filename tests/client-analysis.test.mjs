import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {createRequire} from 'node:module';
import {projectClientRows} from '../worker/client-report.js';
const require=createRequire(import.meta.url),E=require('../dist/engine.js'),{createRunner,manifestParts,correctionProgressKey}=require('../dist/analysis-worker.js'),{createClient,uploadParts}=require('../dist/client-analysis.js');
const hash=value=>createHash('sha256').update(value).digest('hex'),origin='https://claims-worker.example.test',tick=()=>new Promise(resolve=>setImmediate(resolve));
function sources(){
  const bh=Array(80).fill(null),ch=Array(40).fill(null);
  Object.assign(bh,{0:'Nº SGR',1:'Data RNC',3:'Mercado',6:'Situação',7:'Pendência',8:'Data ultima posição',9:'Data Fim Análise',10:'Motivo',13:'Abertura claim',19:'País',22:'Ordem',24:'NF',25:'Operação',28:'Negociação',31:'Cia Maritima',32:'Nº container',35:'Reclamado (USD)',40:'Recebido (USD)',46:'Data NF',49:'Causador',56:'Analista',57:'SLA 25 Dias',61:'Prazo Neg. Claims',62:'Media Abertura Claim',63:'Dias Sem Atualização',70:'PRIVATE UNUSED HEADER'});
  Object.assign(ch,{0:'Setor',1:'Ano Entrada',3:'Mercado',7:'Referência (Ordem/NF)',9:'N° Confissão',10:'Fornecedor',11:'Tipo de Negociação',12:'Status Pagamento',13:'Data Pagamento',14:'Valor USD',17:'Data compensação',19:'Valor Recebido USD',20:'Valor Integral Claim',21:'Valor negociado Claim',23:'Pagamento',30:'Ano Compensação',31:'Analista'});
  const claim=(id,year,status,supplier,amount)=>Object.assign(Array(80).fill(null),{0:'SGR '+id,1:year+'-01-02',3:'ME',6:status,7:'EM TRATATIVA',8:'2026-03-01',9:'2026-02-01',10:'AVARIA',13:'2026-01-03',19:'BRA',22:'ORDER '+id,24:'NF '+id,25:'EXPORTAÇÃO - CTNR',28:supplier,31:'Armador exemplo',32:'CONTAINER '+id,35:amount,40:amount/2,46:'2026-01-01',49:'Causador exemplo',56:'Analista exemplo',57:1,61:20,62:5,63:10,70:'PRIVATE UNUSED CONTENT'});
  const installment=(id,status,amount)=>Object.assign(Array(40).fill(null),{0:'SGR ME',1:2025,3:'MI',7:'ORDER '+id,9:'CONF '+id,10:'Fornecedor original',11:'Boleto',12:status,13:'2026-04-01',14:amount,17:status==='Pago'?'2026-02-01':null,19:status==='Pago'?amount:0,20:amount*2,21:amount*2,30:2026,31:'Analista recebimento',38:'PRIVATE UNUSED CONTROL'});
  const bd=[bh,claim('A',2026,'RESSARCIMENTO ENCAMINHADO','Fornecedor A',100.125),claim('B',2025,'EM NEGOCIAÇÃO - PROCEDENTE','Fornecedor B',300.5),claim('C',2026,'EM ANÁLISE','Fornecedor C',50),Object.assign(Array(80).fill(null),{4:'PRIVATE PRESENCE ONLY'})];
  const control=[ch,installment('A','Pago',50.125),installment('B','Vencido',70),installment('UNMATCHED','Pago',20),Object.assign(Array(40).fill(null),{5:'PRIVATE PRESENCE CONTROL'})];
  return {bd,control};
}
function manifestFixture(input=sources(),revision='revision-a'){
  const texts=new Map(),parts=[];
  for(const sheet of ['bd','control']){
    const rows=projectClientRows(sheet,input[sheet]);
    for(let firstRow=0,index=0;firstRow<rows.length;firstRow+=2,index++){
      const selected=rows.slice(firstRow,firstRow+2),url='/api/client-report/parts?revision='+revision+'&sheet='+sheet+'&index='+index,text=JSON.stringify({rows:selected});texts.set(origin+url,text);parts.push({sheet,index,firstRow,rowCount:selected.length,sha256:hash(text),url});
    }
  }
  const manifest={schemaVersion:2,projectionVersion:3,revision,parts,asOf:'2026-11-10',files:{bd:'Synthetic BD.xlsx',control:'Synthetic Control.xlsx'},updatedBy:'Example',updatedAt:'2026-11-10T12:00:00Z',progress:{entries:{},revision:'none'}};
  const reads=[],fetcher=async url=>{reads.push(url);assert(texts.has(url));return new Response(texts.get(url),{headers:{'content-type':'application/json'}});};
  return {input,texts,manifest,reads,runner:createRunner({engine:E,fetcher,crypto:webcrypto,baseURL:origin+'/analysis-worker.js'})};
}

test('projected browser calculation preserves every financial and audit result across full, original, filtered and supplier views',async()=>{
  const f=manifestFixture();const variants=[{}, {allYears:true},{allYears:true,correctionScenario:'original'},{claimStatuses:['RESSARCIMENTO ENCAMINHADO']},{allYears:true,suppliers:['Fornecedor A']},{allYears:true,reportView:'suppliers'}];
  for(const selection of variants){
    const options={years:[2026],asOf:'2026-11-10',lossFormula:'subtract-negotiating',...selection},actual=await f.runner.analyze(f.manifest,options),expected=E.analyze(f.input.bd,f.input.control,options);
    delete expected.unmatchedControls;expected.meta.correctionProgressRevision='none';
    for(const group of expected.correctionGroups||[])group.progress={key:await correctionProgressKey(group,webcrypto),progressRevision:'none',done:false,receiptDivergence:false,updatedAt:null,updatedBy:null};
    for(const {item,identity}of E.correctionReviewTargets(expected,f.input.bd,f.input.control)){const reviewProgress={key:hash(identity),progressRevision:'none',done:false,receiptDivergence:false,updatedAt:null,updatedBy:null};for(const source of [...item.groups,...item.audits,...item.issues])source.reviewProgress=reviewProgress;}
    assert.deepEqual(actual,expected,JSON.stringify(selection));assert(!JSON.stringify(actual).includes('PRIVATE UNUSED'));
  }
  assert.equal(f.reads.length,f.manifest.parts.length,'Subsequent filters reuse this revision only in memory');
});

test('worker verifies digest and exact part order before calculating and rejects external or original-data URLs',async()=>{
  const f=manifestFixture();f.texts.set(origin+f.manifest.parts[0].url,'{"rows":[]}');await assert.rejects(f.runner.analyze(f.manifest,{}),/integridade/);
  const g=manifestFixture();for(const change of [{url:'https://other.example.test/secret'},{url:g.manifest.parts[0].url+'&original=1'},{url:g.manifest.parts[0].url+'&sheet=bd'},{index:2},{firstRow:8},{sheet:'other'},{sha256:'bad'}]){const invalid={...g.manifest,parts:g.manifest.parts.map((part,index)=>index?part:{...part,...change})};assert.throws(()=>manifestParts(invalid,origin),/publicação|origem|sequência|manifesto/i);}
  const unauthorized=createRunner({engine:E,crypto:webcrypto,baseURL:origin,fetcher:async()=>new Response('{}',{status:403})});await assert.rejects(unauthorized.analyze(g.manifest,{}),error=>error.status===403);
});

test('worker hydrates every queue item and explicit new marks override legacy fallback without changing originals',async()=>{
 const f=manifestFixture(),options={allYears:true,asOf:'2026-11-10'},first=await f.runner.analyze(f.manifest,options),items=E.buildCorrectionReviewItems(first),baseline=JSON.stringify(f.input);
 assert(items.length);assert(items.every(item=>/^[a-f0-9]{64}$/.test(item.progress?.key)));
 for(const item of items)f.manifest.progress.entries[item.progress.key]={done:true,updatedAt:'2026-11-10T12:00:00Z',updatedBy:'QA Reviewer'};
 f.manifest.progress.revision='marked';const marked=await f.runner.analyze(f.manifest,options);assert(E.buildCorrectionReviewItems(marked).every(item=>item.progress.done));
 const key=items[0].progress.key;f.manifest.progress.entries[key].done=false;const undone=await f.runner.analyze(f.manifest,options);assert.equal(E.buildCorrectionReviewItems(undone).find(item=>item.progress.key===key).progress.done,false);assert.equal(JSON.stringify(f.input),baseline);assert.deepEqual(undone.summary,first.summary);assert.equal(f.reads.length,f.manifest.parts.length);
});

for(const sector of ['Gado Vivo','REEMBOLSO'])test('receipt divergence survives browser reloads and filters without changing finances or excluded '+sector+' scope',async()=>{
 const input=sources();input.control[0][2]='Setor';input.control[2][2]=sector;
 const f=manifestFixture(input),options={allYears:true,asOf:'2026-11-24'},first=await f.runner.analyze(f.manifest,options),items=E.buildCorrectionReviewItems(first);
 assert(items.length);assert(items.every(item=>!item.controlRows.includes(3)));
 const key=items[0].progress.key;f.manifest.progress={revision:'finance-review',entries:{[key]:{done:false,receiptDivergence:true,updatedAt:'2026-11-24T12:00:00Z',updatedBy:'Reviewer Example',responsible:'Financeiro Exemplo',note:'Conferir parcelas',dueDate:'2026-12-15',progressRevision:'review-details-v1'}}};
 const reads=f.reads.length,marked=await f.runner.analyze(f.manifest,options),current=E.buildCorrectionReviewItems(marked).find(item=>item.progress.key===key);
 assert.equal(current.progress.done,false);assert.equal(current.progress.receiptDivergence,true);assert.equal(current.progress.updatedBy,'Reviewer Example');assert.equal(current.progress.responsible,'Financeiro Exemplo');assert.equal(current.progress.note,'Conferir parcelas');assert.equal(current.progress.dueDate,'2026-12-15');assert.equal(current.progress.progressRevision,'review-details-v1');
 assert.deepEqual(marked.summary,first.summary);assert.equal(f.reads.length,reads);
 const next=manifestFixture(input);next.manifest.progress=f.manifest.progress;
 const reloaded=await next.runner.analyze(next.manifest,options);assert.equal(E.buildCorrectionReviewItems(reloaded).find(item=>item.progress.key===key).progress.receiptDivergence,true);
 f.manifest.progress.entries[key]={done:true,receiptDivergence:false,updatedAt:'2026-11-24T13:00:00Z',updatedBy:'Second Reviewer'};
 const adjusted=await f.runner.analyze(f.manifest,options),done=E.buildCorrectionReviewItems(adjusted).find(item=>item.progress.key===key).progress;
 assert.equal(done.done,true);assert.equal(done.receiptDivergence,false);assert.deepEqual(adjusted.summary,first.summary);
});

test('a legacy-only acknowledged correction is inherited and an explicit queue undo overrides it',async()=>{
 const input=sources();input.bd=[input.bd[0],input.bd[1]];input.control=[input.control[0],input.control[1]];
 Object.assign(input.control[1],{1:2025,3:'ME',10:'Fornecedor A',14:50.0625,19:50.0625,20:100.125,23:'Reembolsado'});
 const f=manifestFixture(input),options={allYears:true,asOf:'2026-11-10'},initial=await f.runner.analyze(f.manifest,options),group=initial.correctionGroups[0];assert(group);
 f.manifest.progress.entries[group.progress.key]={done:true,updatedAt:'2026-11-10T12:00:00Z',updatedBy:'Legacy reviewer'};
 const inherited=await f.runner.analyze(f.manifest,options),item=E.buildCorrectionReviewItems(inherited).find(item=>item.groups.length);assert.equal(item.progress.done,true);assert.notEqual(item.progress.key,group.progress.key);assert.equal(item.progress.progressRevision,'none');
 f.manifest.progress.entries[item.progress.key]={done:false,updatedAt:'2026-11-10T13:00:00Z',updatedBy:'Current reviewer'};
 const undone=await f.runner.analyze(f.manifest,options),current=E.buildCorrectionReviewItems(undone).find(candidate=>candidate.progress.key===item.progress.key);assert.equal(current.progress.done,false);assert.equal(undone.correctionGroups[0].progress.done,true);
});

test('progress rehydration uses the same canonical correction key and does not download unchanged bases',async()=>{
  const f=manifestFixture(),options={years:[2026],asOf:'2026-11-10'},model=await f.runner.analyze(f.manifest,options);assert(model.correctionGroups.length>0);const group=model.correctionGroups[0],key=await correctionProgressKey(group,webcrypto),reads=f.reads.length;
  f.manifest.progress={revision:'progress-2',entries:{[key]:{done:true,updatedAt:'2026-11-10T13:00:00Z',updatedBy:'Admin Example'}}};const updated=await f.runner.analyze(f.manifest,options);assert.equal(updated.correctionGroups[0].progress.done,true);assert.equal(updated.meta.correctionProgressRevision,'progress-2');assert.equal(f.reads.length,reads);f.runner.clear();await f.runner.analyze(f.manifest,options);assert.equal(f.reads.length,reads*2);
});

class FakeWorker{
  messages=[];listeners=new Map();terminated=false;
  addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn);}
  removeEventListener(type,fn){this.listeners.get(type)?.delete(fn);}
  postMessage(value){this.messages.push(value);}
  terminate(){this.terminated=true;}
  finish(model={meta:{},summary:{}}){for(const listener of this.listeners.get('message')||[])listener({data:{id:this.messages.at(-1).id,model}});}
  progress(progress,id=this.messages.at(-1).id){for(const listener of this.listeners.get('message')||[])listener({data:{id,type:'progress',progress}});}
}
function clientFixture(extra={}){const workers=[],client=createClient({makeWorker:()=>{const worker=new FakeWorker();workers.push(worker);return worker;},...extra}),manifest={revision:'a',projectionVersion:3,files:{},updatedBy:'Example'},api=async()=>manifest;return {workers,client,manifest,api};}

test('worker progress is forwarded without resolving a partial model and ignores stale or malformed events',async()=>{
 const f=clientFixture(),events=[],controller=new AbortController();let resolved=false;
 const pending=f.client.load({},{api:f.api,signal:controller.signal,onProgress:value=>events.push(value)}).then(value=>{resolved=true;return value;});await tick();
 f.workers[0].progress({phase:'download',loaded:10,total:231});f.workers[0].progress({phase:'download',loaded:999,total:231});f.workers[0].progress({phase:'analysis'},-1);await tick();
 assert.equal(resolved,false);assert.deepEqual(events,[{phase:'manifest'},{phase:'download',loaded:10,total:231}]);
 f.workers[0].progress({phase:'analysis'});f.workers[0].finish({complete:true});assert.deepEqual((await pending).model,{complete:true});assert.equal(events.at(-1).phase,'analysis');
});

test('231 delayed verified parts use at most eight simultaneous requests and report monotonic completion',async()=>{
 const input=sources();for(const sheet of ['bd','control'])input[sheet]=Array.from({length:sheet==='bd'?232:230},(_row,index)=>input[sheet][index?1:0].slice());
 const f=manifestFixture(input),events=[];let active=0,maxActive=0,reads=0;
 const runner=createRunner({engine:E,crypto:webcrypto,baseURL:origin,fetcher:async(url,options)=>{
  active++;maxActive=Math.max(active,maxActive);reads++;assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');assert(options.signal);
  await new Promise(resolve=>setTimeout(resolve,2));active--;return new Response(f.texts.get(url));
 }});
 const model=await runner.analyze(f.manifest,{years:[2026],asOf:'2026-11-10'},{onProgress:value=>events.push(value)});
 assert.equal(f.manifest.parts.length,231);assert.equal(reads,231);assert.equal(maxActive,8);assert.equal(model.summary.received,11478.63);
 assert.deepEqual(events.filter(value=>value.phase==='download').map(value=>value.loaded),Array.from({length:232},(_v,index)=>index));assert(events.filter(value=>value.phase==='download').every(value=>value.total===231));assert.equal(events.at(-1).phase,'analysis');
 events.length=0;await runner.analyze(f.manifest,{years:[2026],asOf:'2026-11-10'},{onProgress:value=>events.push(value)});assert.equal(reads,231);assert.deepEqual(events,[{phase:'analysis'}]);
});

test('aborting, changing revision and signing out terminate the worker and never accept a stale result',async()=>{
  const f=clientFixture(),controller=new AbortController(),first=f.client.load({years:[2026]},{api:f.api,signal:controller.signal});await tick();const rejected=assert.rejects(first,{name:'AbortError'});controller.abort();await rejected;assert(f.workers[0].terminated);
  const second=f.client.load({years:[2025]},{api:f.api});await tick();f.workers[0].finish({stale:true});f.workers[1].finish({current:true});assert.deepEqual((await second).model,{current:true});
  const third=f.client.load({years:[2026]},{api:f.api});await tick();assert.equal(f.workers.length,2);f.workers[1].finish();await third;
  f.manifest.revision='b';const fourth=f.client.load({},{api:f.api});await tick();assert(f.workers[1].terminated);const cancelled=assert.rejects(fourth,{name:'AbortError'});f.client.clear();await cancelled;assert(f.workers[2].terminated);
});

test('multipart upload preserves exact rows and UTF-8 limits and commits only after every part is confirmed',async()=>{
  const rows=Array.from({length:150},(_row,index)=>['ROW '+index,'Á😀'.repeat(50),index,null]),original=JSON.stringify(rows),parts=[...uploadParts('bd',rows)];assert(parts.length>=3);assert(parts.every(part=>new TextEncoder().encode(part.body).length<=65536&&part.rowCount<=64));assert.deepEqual(parts.flatMap(part=>JSON.parse(part.body).rows),rows);assert.equal(parts[0].firstRow,0);assert.equal(parts[1].firstRow,parts[0].rowCount);
  const f=clientFixture(),calls=[],api=async(url,opts)=>{const body=JSON.parse(opts.body);calls.push({url,body});if(url.endsWith('/start'))return {uploadId:'test-upload'};if(url.endsWith('/parts'))return {...body,rowCount:body.rows.length};return {revision:'published'};};
  const result=await f.client.publish({bd:rows,control:rows,files:{bd:'BD.xlsx',control:'Control.xlsx'},asOf:'2026-11-10'},{api,expectedRevision:'previous'});assert.equal(result.revision,'published');assert.equal(calls[0].body.expectedRevision,'previous');assert.deepEqual(calls[0].body.expectedRows,{bd:150,control:150});assert(calls.at(-1).url.endsWith('/commit'));assert.deepEqual(calls.at(-1).body,{});assert.equal(JSON.stringify(rows),original);
});

test('failed part confirmation and session cleanup stop publication before commit',async()=>{
  const payload={bd:[[1],[2]],control:[[1],[2]],files:{},asOf:'2026-11-10'},f=clientFixture(),calls=[];
  const api=async(url,opts)=>{calls.push(url);if(url.endsWith('/start'))return {uploadId:'test'};return {...JSON.parse(opts.body),rowCount:99};};await assert.rejects(f.client.publish(payload,{api,expectedRevision:'none'}),/confirmada/);assert(!calls.some(url=>url.endsWith('/commit')));
  let finish;const g=clientFixture(),pending=g.client.publish(payload,{expectedRevision:'none',api:()=>new Promise(resolve=>finish=resolve)});g.client.clear();finish({uploadId:'test'});await assert.rejects(pending,{name:'AbortError'});
});

test('optional maintenance is sequential, coalesces calls and honors the per-session limit',async()=>{
 const f=clientFixture(),calls=[];let active=0,maxActive=0;
 const api=async(url,options)=>{active++;maxActive=Math.max(maxActive,active);calls.push({url,options});await tick();active--;return {hasMore:true,cursor:'cursor-'+calls.length,deleted:12};};
 await f.client.maintain({api});assert.equal(calls.length,0,'Unapproved/read-only users never trigger cleanup');
 const first=f.client.maintain({api,allowed:()=>true}),second=f.client.maintain({api,allowed:()=>true});assert.equal(first,second);await first;
 assert.equal(calls.length,100);assert.equal(maxActive,1);assert.deepEqual(JSON.parse(calls[0].options.body),{cursor:null});assert.deepEqual(JSON.parse(calls[99].options.body),{cursor:'cursor-99'});assert(calls.every(call=>call.url==='/api/client-report/cleanup'&&call.options.method==='POST'));
 await f.client.maintain({api,allowed:()=>true});assert.equal(calls.length,100);
});

test('cleanup stops quietly on access change, logout, failure and invalid continuation',async()=>{
 for(const mode of ['access','logout','failure','cursor']){
  const f=clientFixture();let allowed=true,calls=0,signal;
  await f.client.maintain({allowed:()=>allowed,api:async(_url,options)=>{calls++;signal=options.signal;if(mode==='failure')throw Error('Temporary failure');if(mode==='logout')f.client.clear();if(mode==='access')allowed=false;return {hasMore:true,cursor:mode==='cursor'?'':'next'};}});
  assert.equal(calls,1);if(mode==='logout')assert(signal.aborted);
 }
});

const outdated=()=>Object.assign(Error('A leitura precisa ser preparada.'),{status:409,code:'REPORT_PROJECTION_OUTDATED'});
const upgradeState=(completed=0,ready=false)=>({revision:'a',projectionVersion:3,totalParts:4,completed,nextPart:completed,ready});
function upgradeFixture(f,startAt=0){
 let completed=startAt,ready=false;const calls=[];
 const api=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;calls.push({url,body,options});
  if(url==='/api/client-report'){if(!ready)throw outdated();return {...f.manifest,updatedAt:'2026-11-10T12:00:00Z'};}
  assert.equal(options.method,'POST');assert(options.signal);
  if(url.endsWith('/start')){assert.deepEqual(body,{});return upgradeState(completed,ready);}
  if(url.endsWith('/part')){assert.deepEqual(body,{revision:'a',part:completed});return upgradeState(++completed);}
  assert(url.endsWith('/commit'));assert.deepEqual(body,{revision:'a'});assert.equal(completed,4);ready=true;return upgradeState(completed,true);
 };
 return {api,calls,get completed(){return completed;}};
}
test('admin automatically resumes stored projection parts and commits without publishing or changing revision/date',async()=>{
 const f=clientFixture(),g=upgradeFixture(f,2),events=[];
 const loading=f.client.load({years:[2026]},{api:g.api,canUpgrade:()=>true,onProgress:p=>events.push(p)});await tick();f.workers[0].finish({complete:true});const result=await loading;
 assert.equal(result.revision,'a');assert.equal(result.projectionVersion,3);assert.equal(result.updatedAt,'2026-11-10T12:00:00Z');assert.deepEqual(result.model,{complete:true});
 assert.deepEqual(g.calls.map(c=>c.url),['/api/client-report','/api/client-report/upgrade/start','/api/client-report/upgrade/part','/api/client-report/upgrade/part','/api/client-report/upgrade/commit','/api/client-report']);
 assert.deepEqual(g.calls.filter(c=>c.url.endsWith('/part')).map(c=>c.body.part),[2,3]);assert.deepEqual(events.filter(p=>p.phase==='projection').map(p=>p.loaded),[0,2,3,4]);
 assert(g.calls.every(c=>!c.body||!('rows' in c.body)&&!('files' in c.body)&&!('expectedRevision' in c.body)));
});
test('viewer and editor never prepare stored projection or start analysis on the outdated response',async()=>{
 for(const role of ['viewer','editor']){const f=clientFixture(),calls=[];await assert.rejects(f.client.load({},{api:async url=>{calls.push(url);throw outdated();},canUpgrade:()=>role==='admin'}),e=>e.code==='REPORT_PROJECTION_OUTDATED');assert.deepEqual(calls,['/api/client-report']);assert.equal(f.workers.length,0);}
});
test('navigation cancellation stops projection work and a later load resumes the saved part',async()=>{
 const f=clientFixture(),g=upgradeFixture(f),controller=new AbortController();let held=false,signal;
 const api=async(url,options)=>{if(url.endsWith('/part')&&g.completed===1&&!held){held=true;signal=options.signal;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('Cancelled'),{name:'AbortError'})),{once:true}));}return g.api(url,options);};
 const first=f.client.load({},{api,signal:controller.signal,canUpgrade:()=>true});await tick();const rejected=assert.rejects(first,{name:'AbortError'});controller.abort();await rejected;
 assert(signal.aborted);assert.equal(g.completed,1);assert(!g.calls.some(c=>c.url.endsWith('/commit')));assert.equal(f.workers.length,0);
 const second=f.client.load({},{api,canUpgrade:()=>true});await tick();f.workers[0].finish();await second;assert.deepEqual(g.calls.filter(c=>c.url.endsWith('/part')).map(c=>c.body.part),[0,1,2,3]);
});
test('logout and revoked admin permission reject late preparation responses before any next write',async()=>{
 for(const mode of ['logout','role']){const f=clientFixture(),calls=[];let finish,allowed=true;
  const api=async(url)=>{calls.push(url);if(url==='/api/client-report')throw outdated();return new Promise(resolve=>finish=resolve);};
  const pending=f.client.load({},{api,canUpgrade:()=>allowed});await tick();const rejected=assert.rejects(pending,{name:'AbortError'});if(mode==='logout')f.client.clear();else allowed=false;finish(upgradeState());await rejected;
  assert.deepEqual(calls,['/api/client-report','/api/client-report/upgrade/start']);assert.equal(f.workers.length,0);
 }
});
test('each preparation request has a bounded timeout and leaves a resumable failure',async()=>{
 let timeout;const timers=new Set(),f=clientFixture({setTimer(fn,ms){assert.equal(ms,30000);timeout=fn;timers.add(fn);return fn;},clearTimer:fn=>timers.delete(fn)}),calls=[];
 const pending=f.client.load({},{canUpgrade:()=>true,api:async(url,options)=>{calls.push(url);if(url==='/api/client-report')throw outdated();return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Object.assign(Error('Cancelled'),{name:'AbortError'})),{once:true}));}});
 await tick();const rejected=assert.rejects(pending,e=>e.code==='UPGRADE_TIMEOUT'&&/retomar/.test(e.message));timeout();await rejected;assert.equal(timers.size,0);assert.equal(calls.length,2);assert.equal(f.workers.length,0);
});
test('stalled, malformed or changed revision preparation responses never commit or analyze',async()=>{
 for(const mode of ['stalled','malformed','changed']){const f=clientFixture(),calls=[];
  const api=async(url)=>{calls.push(url);if(url==='/api/client-report')throw outdated();if(url.endsWith('/start'))return upgradeState();if(mode==='changed')throw Object.assign(Error('Base mudou'),{status:409,code:'REPORT_CHANGED'});return mode==='stalled'?upgradeState():{...upgradeState(1),revision:'different'};};
  await assert.rejects(f.client.load({},{api,canUpgrade:()=>true}),/avançou|confirmada|mudou/);assert(!calls.some(url=>url.endsWith('/commit')));assert.equal(f.workers.length,0);
 }
});
test('same revision with a changed projection discards worker memory and old manifests cannot reuse cached rows',async()=>{
 const f=clientFixture();f.manifest.projectionVersion=2;const old=f.client.load({},{api:f.api});await tick();f.workers[0].finish();await old;
 f.manifest.projectionVersion=3;const current=f.client.load({},{api:f.api});await tick();assert(f.workers[0].terminated);assert.equal(f.workers.length,2);f.workers[1].finish();await current;
 const g=manifestFixture();await g.runner.analyze(g.manifest,{years:[2026],asOf:'2026-11-10'});const reads=g.reads.length;
 await assert.rejects(g.runner.analyze({...g.manifest,projectionVersion:2},{}),e=>e.code==='REPORT_PROJECTION_OUTDATED');assert.equal(g.reads.length,reads);
 const blocked=createRunner({engine:E,crypto:webcrypto,baseURL:origin,fetcher:async()=>new Response(JSON.stringify({code:'REPORT_PROJECTION_OUTDATED'}),{status:409})});await assert.rejects(blocked.analyze(g.manifest,{}),e=>e.status===409&&e.code==='REPORT_PROJECTION_OUTDATED');
});
test('outdated part responses can trigger preparation after worker failure and a completed concurrent upgrade is reused',async()=>{
 const f=clientFixture(),calls=[],api=async(url)=>{calls.push(url);if(url==='/api/client-report')return f.manifest;assert.equal(url,'/api/client-report/upgrade/start');return upgradeState(4,true);};
 const loading=f.client.load({},{api,canUpgrade:()=>true});await tick();const worker=f.workers[0];
 for(const listener of worker.listeners.get('message'))listener({data:{id:worker.messages[0].id,error:{message:'Preparar',status:409,code:'REPORT_PROJECTION_OUTDATED'}}});
 await tick();assert(worker.terminated);assert.equal(f.workers.length,2);f.workers[1].finish({complete:true});assert.deepEqual((await loading).model,{complete:true});
 assert.deepEqual(calls,['/api/client-report','/api/client-report/upgrade/start','/api/client-report']);
});
