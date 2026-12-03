'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../dist/correction-impact.js'),'utf8'),app=fs.readFileSync(require.resolve('../dist/app.js'),'utf8');
const between=(text,start,end)=>text.slice(text.indexOf(start),text.indexOf(end,text.indexOf(start)+start.length));
const plain=value=>JSON.parse(JSON.stringify(value));
const engine=require('../dist/engine.js');
function hydrateReview(model,done=()=>false){engine.buildCorrectionReviewItems(model).forEach((row,index)=>{const progress={key:'review-test-'+index,done:done(row),updatedBy:'Synthetic reviewer',updatedAt:'2026-11-10T10:00:00.000Z'};for(const source of [...row.groups,...row.audits,...row.issues])source.reviewProgress=progress;});}

function fixture(){
 const window={ClaimsEngine:engine},document={addEventListener(){}};vm.runInNewContext(source,{window,document});return window.MinervaCorrectionImpact;
}
function synthetic(){
 const g1={id:'g1',reference:'Order A',references:['NF A'],supplier:'Supplier A',suppliers:['Supplier A'],analysts:['Ana'],rows:[3],bdRows:[2],rncDates:['2026-01-02'],changes:[{row:3,cell:'B3',field:'Ano Entrada',original:2025,corrected:2026,bdRows:[2]}],progress:{key:'g1',done:false}},g2={...g1,id:'g2',references:['Order A'],rows:[4],changes:[{row:4,cell:'U4',field:'Valor integral',original:10,corrected:50,bdRows:[2]}],progress:{key:'g2',done:true}},g3={id:'g3',reference:'Same text',supplier:'Supplier B',analysts:['Bruna'],rows:[8],bdRows:[9],changes:[],progress:{done:false}};
 const a1={id:'audit1',reference:'Order A',supplier:'Supplier A',analysts:['Ana'],bdRows:[2],connectedBdRows:[2],controlRows:[3,4],claimed:50,originalClaimValue:10,bdReceived:30,controlExpected:20,deltaReceived:-10,prejudice:20,originalPrejudice:-10,hasClaimValueMismatch:true,hasReceivedMismatch:true,complete:true,status:'Divergência de valores',reasons:['Synthetic reason']},a2={id:'audit2',reference:'Verified',supplier:'Supplier C',bdRows:[15],controlRows:[16],claimed:99,complete:true,status:'Conferido'},a3={id:'audit3',reference:'Zero',supplier:'Supplier Z',bdRows:[20],controlRows:[],claimed:0,uncertain:true,status:'Sem correspondência'};
 const issues=[{kind:'INVALID_RECEIPT_AMOUNT',row:3,reference:'Order A',supplier:'Supplier A',analysts:['Ana'],detail:'Check T3',amount:null},{kind:'CLAIM_WITHOUT_LINK',row:20,reference:'Zero',supplier:'Supplier Z',bdRows:[20],detail:'No link',amount:0},{kind:'AMBIGUOUS_LINK',row:99,reference:'Same text',supplier:'Supplier B',bdRows:[2,9],detail:'Ambiguous references',amount:500},{kind:'INVALID_DUE_DATE',row:99,reference:'Same text',supplier:'Supplier B',detail:'Check N99',amount:500},{kind:'RECEIVED_ABOVE_FORWARDED',row:null,reference:'Same text',supplier:'Supplier B',detail:'Supplier-level concern',amount:-50}];
 return {correctionGroups:[g1,g2,g3],claimValueAudit:{rows:[a1,a2,a3]},issues,claims:[]};
}
test('queue unifies only explicit source rows and preserves every correction/audit/issue object once',()=>{
 const api=fixture(),model=synthetic(),before=JSON.stringify(model),rows=api.buildQueue(model);
 assert.equal(rows.length,5);const linked=rows.find(row=>row.groups.some(g=>g.id==='g1'));
 assert.equal(linked.groups.length,2);assert.equal(linked.audits.length,1);assert.equal(linked.issues.length,1);assert.equal(linked.referenceAmount,50,'Repeated correction groups never repeat the audit amount');assert.deepEqual(plain(linked.controlRows),[3,4]);assert.equal(linked.doneCount,1);
 const standalone=rows.find(row=>row.controlRows.includes(99));assert.equal(standalone.groups.length,0);assert.equal(standalone.audits.length,0);assert.equal(standalone.issues.length,2,'Same actual source row can carry multiple issues');assert.equal(standalone.referenceAmount,null,'Payment amount is not presented as reclaimed value');
 assert.equal(rows.filter(row=>row.reference==='Same text').length,3,'Reference text alone never merges records or supplier-level issues');
 assert.equal(rows.find(row=>row.audits.some(a=>a.id==='audit3')).referenceAmount,0);
 assert.deepEqual(new Set(rows.flatMap(row=>row.groups)),new Set(model.correctionGroups));assert.deepEqual(new Set(rows.flatMap(row=>row.issues)),new Set(model.issues));assert.equal(rows.flatMap(row=>row.issues).length,model.issues.length);assert.equal(JSON.stringify(model),before);
});
test('all issue kinds use the correct sheet namespace, even with coincident Excel row numbers',()=>{
 const api=fixture();assert.equal(api.issueSource({kind:'MISSING_CLAIM_STATUS'}),'BD');assert.equal(api.issueSource({kind:'INVALID_RNC_DATE'}),'BD');assert.equal(api.issueSource({kind:'PAYMENT_ON_NEGOTIATING_CLAIM'}),'Controle');
 const model={correctionGroups:[{id:'g',bdRows:[2],rows:[3],changes:[]}],claimValueAudit:{rows:[]},issues:[{kind:'MISSING_CLAIM_STATUS',row:2},{kind:'INVALID_RECEIPT_AMOUNT',row:2}]},rows=api.buildQueue(model);assert.equal(rows.length,2);assert.equal(rows.find(row=>row.groups.length).issues[0].kind,'MISSING_CLAIM_STATUS');assert.equal(api.buildQueue(null).length,0);
});
function appFixture(){
 const api=fixture(),model=synthetic(),applied={},sheets={},details=[],document={addEventListener(){},createElement(){let html='';return {set innerHTML(value){html=value;},content:{querySelectorAll:()=>[],get textContent(){return html.replace(/<[^>]*>/g,'');}}};}},window={MinervaCorrectionImpact:api,addEventListener(){}};
 hydrateReview(model,row=>row.groups.some(group=>group.id==='g1'));vm.runInNewContext(fs.readFileSync(require.resolve('../dist/table-filters.js'),'utf8'),{document,window,Intl});const F=window.MinervaTableFilters;
 const context={window,E:engine,F,$:()=>null,state:{model,controlName:'Synthetic.xlsx'},filterValue:id=>applied[id]||'',filterValues:id=>applied[id]||[],normalize:value=>String(value??'').toUpperCase(),esc:value=>String(value??'').replace(/</g,'&lt;'),money:String,moneyExact:value=>value==null?'—':String(value),integer:String,earliestDate:values=>(values||[]).slice().sort()[0]||null,date:String,correctionGroups:()=>model.correctionGroups,groupChanges:g=>g.changes||[],correctionProgressCell:g=>'MARK '+g.progress?.key,canMarkCorrections:()=>false,progressDate:String,worksheet:(_wb,name,headers,rows)=>sheets[name]={headers,rows},table:(headers,rows)=>JSON.stringify({headers,rows}),showDetail:(title,html)=>details.push({title,html}),activeDetail:null};
 vm.createContext(context);vm.runInContext([between(app,'  function table','  function paged'),between(app,'  function analystNames','  function populateAnalysts'),between(app,'  const ISSUE_HEADERS','  function correctionRows'),between(app,'  function rowRanges','  function renderCorrections'),between(app,'  function correctionFollowupForm','  async function toggleCorrectionProgress'),between(app,'  function correctionDetail','  function renderMethodExtra'),between(app,'  function correctionWorksheets','  function makeWorkbook')].join('\n'),context);const tables=[],renderTable=context.table;context.table=(headers,rows,options)=>{tables.push({headers,rows,options});return renderTable(headers,rows,options);};return {context,model,applied,F,sheets,details,tables};
}
test('one queue honors multi filters, exports only selected sources and keeps both financial values in detail',()=>{
 const h=appFixture();h.applied.analystFilter=['Ana','Bruna'];h.applied.correctionProgressFilter=['done','pending'];assert.equal(h.context.reviewRows().length,2);
 h.applied.correctionProgressFilter=['done'];const selected=h.context.reviewRows();assert.equal(selected.length,1);assert.equal(selected[0].groups.length,2);
 h.context.correctionWorksheets({});assert.equal(h.sheets['Fila de conferencia'].rows.length,1);assert.equal(h.sheets.Correcoes.rows.length,2);assert.equal(h.sheets['Auditoria correcoes'].rows.length,2);assert.equal(h.sheets.Conferencias.rows.length,1);
 h.context.correctionDetail(selected[0].id);const html=h.details[0].html;assert(html.includes('Valor integral · Controle · USD'));assert(html.includes('Valor reclamado · BD · USD'));assert(html.includes('Total das parcelas · Controle · USD'));assert(html.includes('Total registrado · BD · USD'));assert(html.includes('Já recebido · USD'));assert(html.includes('Previsto menos recebido · USD'));assert(!html.includes('Acordado O'));assert(!html.includes('Pendências vinculadas'));assert(html.includes('Synthetic reason'));assert(html.includes('B3'));assert(html.includes('U4'));assert(html.includes('Check T3'));assert(html.includes('MARK '+selected[0].progress.key));assert(!html.includes('MARK g1'));assert(!html.includes('MARK g2'));
 h.applied.analystFilter=[];h.applied.correctionProgressFilter=[];h.F.importState({tables:[{id:'correctionTable',filters:[{column:3,values:['0']}],sort:null}]});assert.equal(h.context.reviewRows().length,1);h.context.correctionWorksheets({});assert.equal(h.sheets.Correcoes.rows.length,0);assert.equal(h.sheets.Conferencias.rows.length,1);
 h.applied.correctionSearch='absent';assert.equal(h.context.reviewRows().length,0);h.context.correctionWorksheets({});assert.equal(h.sheets['Fila de conferencia'].rows.length,0);
});

test('source reconciliation remains pending even when every linked manual adjustment is marked done',()=>{
 const h=appFixture();h.model.correctionGroups.forEach(group=>group.progress.done=true);h.model.issues[0].reconciliation=true;hydrateReview(h.model);const row=vm.runInContext('reviewQueue()',h.context).find(item=>item.controlRows.includes(3));h.context.testRow=row;
 assert.equal(vm.runInContext('reviewProgress(testRow)',h.context),'Pendentes');assert(h.context.reviewCells(row).at(-1).includes('MARK '+row.progress.key));
 h.applied.correctionProgressFilter=['pending'];assert(h.context.reviewRows().some(item=>item.id===row.id));h.applied.correctionProgressFilter=['done'];assert(!h.context.reviewRows().some(item=>item.id===row.id));h.applied.correctionProgressFilter=['pending'];h.context.correctionWorksheets({});assert(h.sheets['Fila de conferencia'].rows.some(cells=>cells.includes('Pendentes')));
});

test('missing operation is searchable by SGR or exact source cell and exports its trace without a guessed correction',()=>{
 const h=appFixture(),issue={kind:'BD_MISSING_OPERATION',type:'Operação em branco',source:'BD',row:2,bdRows:[2],controlRows:[],sourceCells:['BD!Z2'],sgr:'SGR-QA-001',order:'Order A',nf:'NF-QA-001',reference:'Order A',supplier:'Supplier A',analysts:['Ana'],reconciliation:true,amount:null,detail:'BD!Z2: operação em branco. Corrigir na BD e importar novamente.'};
 h.model.baseReconciliation={rows:[issue]};h.model.correctionGroups.forEach(group=>group.progress.done=true);hydrateReview(h.model);
 for(const query of ['SGR-QA-001','BD!Z2','NF-QA-001','Operação em branco']){
  h.applied.correctionSearch=query;h.applied.correctionProgressFilter=['pending'];const rows=h.context.reviewRows();assert.equal(rows.length,1);assert.equal(rows[0].issues.filter(i=>i===issue).length,1);assert.equal(rows[0].referenceAmount,50,'Source warning never repeats or changes the amount');
 }
 const row=h.context.reviewRows()[0];assert(h.context.reviewCells(row)[0].includes('SGR-QA-001'));h.context.correctionDetail(row.id);assert(h.details[0].html.includes('SGR-QA-001'));assert(h.details[0].html.includes('BD!Z2'));assert(!h.details[0].html.includes('Operação sugerida'));
 h.context.correctionWorksheets({});const sheet=h.sheets.Conferencias,exported=sheet.rows.find(row=>row[0]==='Operação em branco');assert.equal(exported[sheet.headers.indexOf('SGR')],'SGR-QA-001');assert.equal(exported[sheet.headers.indexOf('NF')],'NF-QA-001');assert.equal(exported[sheet.headers.indexOf('Células de origem')],'BD!Z2');assert.equal(exported[sheet.headers.indexOf('Valor USD')],null);
 h.applied.correctionProgressFilter=['done'];assert.equal(h.context.reviewRows().length,0,'Manual marks cannot hide a blank source field');
});

test('review displays exact cells, original and proposed values, and receipt mismatch with cents without mutating sources',()=>{
 const h=appFixture();Object.assign(h.model.claimValueAudit.rows[0],{bdReceived:30.25,controlExpected:20.10,deltaReceived:-10.15});const before=JSON.stringify(h.model),row=h.context.reviewRows().find(item=>item.groups.some(group=>group.id==='g1')),html=h.context.reviewCells(row)[2];
 assert(html.includes('correction-problem-list'));assert(!html.includes('class="badge'));assert(html.includes('Controle!B3'));assert(html.includes('BD!B2'));assert(html.includes('2025 → 2026'));assert(html.includes('Controle!U4'));assert(html.includes('USD 10,00 → USD 50,00'));
 assert(html.includes('BD!AO2'));assert(html.includes('Controle!O3'));assert(html.includes('Controle!O4'));assert(html.includes('BD AO: USD 30,25; soma Controle O: USD 20,10; diferença O − AO: USD -10,15'));assert(html.includes('não é o recebido efetivo de T'));assert(!/Pendências|Acordado|Vínculo \/ dados/.test(html));
 h.applied.correctionSearch='BD AO: USD 30,25';assert.equal(h.context.reviewRows().length,1);h.context.correctionWorksheets({});const sheet=h.sheets['Fila de conferencia'];assert.equal(sheet.headers[2],'O que está errado e como conferir');assert(sheet.rows[0].at(-1).includes('BD AO: USD 30,25'));assert.equal(JSON.stringify(h.model),before);
});

test('missing control correspondence is one actionable problem and never asserts an absent payment',()=>{
 const api=fixture(),issue={kind:'CLAIM_FORWARDED_WITHOUT_CONTROL',row:7,source:'BD',bdRows:[7],controlRows:[],sourceCells:['BD!G7','BD!Q7','BD!W7','BD!Y7'],reconciliation:true,reference:'DEMO/7',detail:'Synthetic source'},legacy={kind:'CLAIM_WITHOUT_LINK',row:7,bdRows:[7],reference:'DEMO/7'},audit={reference:'DEMO/7',bdRows:[7],controlRows:[],status:'Sem correspondência',uncertain:true,complete:false,claimed:500,bdReceived:300};
 const model={baseReconciliation:{rows:[issue]},issues:[legacy],claimValueAudit:{rows:[audit]}},before=JSON.stringify(model),rows=api.buildQueue(model);assert.equal(rows.length,1);const problems=rows[0].problems;assert.equal(problems.length,1);assert.equal(problems[0].title,'Ressarcimento encaminhado sem registro correspondente no Controle');for(const cell of ['BD!G7','BD!Q7','BD!W7','BD!Y7'])assert(problems[0].where.includes(cell));assert(problems[0].action.includes('se o lançamento realmente não existir'));assert(problems[0].action.includes('não comprova ausência de pagamento'));assert.equal(rows[0].issues.length,2);assert.equal(rows[0].audits.length,1);assert.equal(JSON.stringify(model),before);
 const missingReference=api.issueProblem({kind:'MISSING_CLAIM_REFERENCE',row:8});assert.equal(missingReference.where,'BD!W8 / BD!Y8');assert(!missingReference.action.includes('Controle'),'A generic BD quality issue does not require an insurance claim to have a Control record');
});

test('repeated equivalent adjustments merge only their display cells and escape source text',()=>{
 const api=fixture(),group={bdRows:[2],rows:[3,4],changes:[{row:3,cell:'D3',field:'Mercado',original:'<img src=x onerror=alert(1)>',corrected:'ME',bdRows:[2]},{row:4,cell:'D4',field:'Mercado',original:'<img src=x onerror=alert(1)>',corrected:'ME',bdRows:[2]}]},model={correctionGroups:[group]},before=JSON.stringify(model),row=api.buildQueue(model)[0];
 assert.equal(row.problems.length,1);assert(row.problems[0].where.includes('Controle!D3'));assert(row.problems[0].where.includes('Controle!D4'));assert.equal(row.groups[0].changes.length,2);const html=api.problemMarkup(row.problems);assert(!html.includes('<img'));assert(html.includes('&lt;img'));assert.equal(JSON.stringify(model),before);
});

test('correction detail separates registered values from partial payments with cents and real independent table filters',()=>{
 const h=appFixture(),a=h.model.claimValueAudit.rows[0];Object.assign(a,{claimed:800.55,originalClaimValue:800.55,bdReceived:300.75,controlExpected:300.75,deltaReceived:0,prejudice:499.8,originalPrejudice:499.8,receivedConfirmed:20.12,remainingScheduled:280.63,installmentCount:3,receivedConfirmedCount:1,pendingInstallmentCount:2,unconfirmedPaidCount:0,hasClaimValueMismatch:false,hasReceivedMismatch:false,status:'Conferido',reasons:[]});
 const second={...a,id:'audit-payments-second',reference:'Order B',bdRows:[30],connectedBdRows:[30],controlRows:[31],receivedConfirmed:20.123,remainingScheduled:280.627};h.model.claimValueAudit.rows.push(second);h.model.correctionGroups[1].bdRows.push(30);h.context.moneyExact=value=>value==null?'—':new Intl.NumberFormat('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}).format(value);const before=JSON.stringify(h.model),row=h.context.reviewRows().find(row=>row.groups.some(group=>group.id==='g1'));
 h.F.importState({tables:[{id:'other-panel',filters:[{column:0,values:['keep']}]},{id:'detail-correction-payments',filters:[{column:0,values:['Order A','Order B']}],sort:{column:1,direction:'desc'}}]});h.context.correctionDetail(row.id);
 const finance=h.tables.find(table=>table.options.filterId==='detail-correction-financial'),payments=h.tables.find(table=>table.options.filterId==='detail-correction-payments'),html=h.details.at(-1).html;assert.deepEqual(plain(finance.options.sortValues[0].slice(1,4)),[800.55,800.55,'Confere']);const installmentComparison=h.tables.find(table=>table.options.filterId==='detail-correction-installments');assert.deepEqual(plain(installmentComparison.options.sortValues[0].slice(1,5)),[300.75,300.75,0,'Confere']);assert(!/prejuízo/i.test(html));assert.deepEqual(plain(payments.options.sortValues[0].slice(1,6)),[20.12,280.63,3,1,2]);assert.equal(payments.rows.length,2);assert.equal(finance.rows.length,2,'No multiplication by repeated integral or installment count');assert(html.includes('pagamento parcial não é divergência'));assert(html.includes('não substitui o saldo em aberto'));assert(html.includes('800,55'));assert(html.includes('20,12'));assert(html.includes('280,63'));
 for(const table of [finance,installmentComparison,payments]){assert.equal(table.options.types.length,table.headers.length);assert(html.includes('data-filter-table="'+table.options.filterId+'"'));}const paymentHtml=html.slice(html.indexOf('data-table-id="detail-correction-payments"'));assert(paymentHtml.indexOf('Order B')<paymentHtml.indexOf('Order A'),'Raw decimals control ordering even when two amounts display the same cents');
 h.F.importState({tables:[{id:'other-panel',filters:[{column:0,values:['keep']}]},{id:'detail-correction-payments',filters:[{column:0,values:['Order B']}],sort:{column:1,direction:'desc'}}]});h.context.activeDetail();const filtered=h.details.at(-1).html,paymentRows=filtered.slice(filtered.indexOf('data-table-id="detail-correction-payments"')).split('</table>')[0];assert(paymentRows.includes('Order B'));assert(!paymentRows.includes('<td class="text-cell">Order A</td>'));assert(filtered.slice(0,filtered.indexOf('Recebimento das parcelas')).includes('Order A'),'Payment detail filters never hide the source comparison');assert(h.F.exportState().tables.some(table=>table.id==='other-panel'));assert.equal(JSON.stringify(h.model),before);
});

test('invalid paid receipts stay unavailable instead of becoming zero, while negative scheduled differences stay exact',()=>{
 const h=appFixture(),a=h.model.claimValueAudit.rows[0];Object.assign(a,{receivedConfirmed:null,remainingScheduled:null,installmentCount:3,receivedConfirmedCount:1,pendingInstallmentCount:1,unconfirmedPaidCount:1});const row=h.context.reviewRows().find(row=>row.groups.some(group=>group.id==='g1'));h.context.correctionDetail(row.id);let payment=h.tables.find(table=>table.options.filterId==='detail-correction-payments');assert.deepEqual(plain(payment.rows[0].slice(1,3)),['—','—']);assert(payment.rows[0].at(-1).includes('sem data ou valor válido'));assert(payment.rows[0].at(-1).includes('Controle R/T nas linhas 3–4'));
 Object.assign(a,{receivedConfirmed:21.25,remainingScheduled:-1.25,unconfirmedPaidCount:0});h.tables.length=0;h.context.activeDetail();payment=h.tables.find(table=>table.options.filterId==='detail-correction-payments');assert.deepEqual(plain(payment.options.sortValues[0].slice(1,3)),[21.25,-1.25]);assert(payment.rows[0][2].includes('-1.25'));
 Object.assign(a,{receivedConfirmed:0,remainingScheduled:20,receivedConfirmedCount:0});h.tables.length=0;h.context.activeDetail();payment=h.tables.find(table=>table.options.filterId==='detail-correction-payments');assert.equal(payment.options.sortValues[0][1],0);assert.notEqual(payment.rows[0][1],'—');
});

test('the modal labels equal reclaimed and integral as correct even when BD total is zero and installments diverge',()=>{
 const h=appFixture(),a=h.model.claimValueAudit.rows[0];Object.assign(a,{claimed:700.25,originalClaimValue:700.25,bdReceived:0,controlExpected:500.35,deltaReceived:500.35,hasClaimValueMismatch:false,hasReceivedMismatch:true,complete:true,grouped:false,status:'Divergência de valores',receivedConfirmed:5,remainingScheduled:495.35,reasons:[]});h.model.correctionGroups.forEach(group=>group.changes=group.changes.filter(change=>!/^U/.test(change.cell)));const before=JSON.stringify(h.model),row=h.context.reviewRows().find(row=>row.groups.some(group=>group.id==='g1'));h.context.correctionDetail(row.id);
 const claim=h.tables.find(table=>table.options.filterId==='detail-correction-financial'),parts=h.tables.find(table=>table.options.filterId==='detail-correction-installments'),html=h.details.at(-1).html;assert(claim.rows[0][3].includes('comparison-result--ok'));assert(claim.rows[0][3].includes('>Confere</strong>'));assert(parts.rows[0][4].includes('comparison-result--error'));assert(parts.rows[0][4].includes('>Divergência</strong>')); assert.equal(parts.options.sortValues[0][1],0);assert.equal(parts.options.sortValues[0][2],500.35);assert(html.includes('<h3>Reclamado × integral</h3>'));assert(html.includes('<h3>Total registrado × parcelas</h3>'));assert(!/prejuízo/i.test(html));assert(!html.includes('Valor integral do claim diferente'));assert(html.includes('BD!AO2'));assert(html.includes('Controle!O3'));
 h.F.importState({tables:[{id:'detail-correction-financial',filters:[{column:3,values:['Confere']}]},{id:'detail-correction-installments',filters:[{column:4,values:['Divergência']}]}]});h.context.activeDetail();assert(h.details.at(-1).html.includes('data-filter-table="detail-correction-financial"'));assert(h.details.at(-1).html.includes('data-filter-table="detail-correction-installments"'));assert.equal(JSON.stringify(h.model),before);
});

function progressFixture(role='reviewer'){
 const h=appFixture(),calls=[],messages=[];let renders=0,respond=async payload=>({progress:{key:payload.key,done:payload.done,receiptDivergence:payload.receiptDivergence===true,updatedBy:'Synthetic reviewer',updatedAt:'2026-11-10T12:00:00.000Z'},correctionProgressRevision:'progress-new'});
 h.model.meta={years:[2026],allYears:true,asOf:'2026-11-10'};Object.assign(h.context.state,{view:'corrections',publishedMeta:{revision:'source-revision'},bd:null,control:null});
 h.context.window.MinervaTeam={getProfile:()=>({id:'synthetic-user',role}),setCorrectionProgress:async payload=>{calls.push(payload);return respond(payload);}};
 h.context.$=()=>({open:false});h.context.setText=(id,text)=>messages.push({id,text});h.context.currentScenario=()=> 'corrected';h.context.renderCorrections=()=>renders++;
 vm.runInContext(between(app,'  const progressDate','  const CORR_HEADERS'),h.context);
 const button=row=>({dataset:{correctionProgress:row.progress.key},disabled:false,attributes:{},setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];}});
 return{...h,calls,messages,button,get renders(){return renders;},respond(fn){respond=fn;}};
}

test('every queue item can be marked and unmarked without changing source problems or legacy marks',async()=>{
 const h=progressFixture();h.model.issues.push({kind:'BD_MISSING_OPERATION',source:'BD',row:55,bdRows:[55],reference:'',reconciliation:true,detail:'Synthetic blank operation'});h.model.claimValueAudit.rows.push({reference:'Audit only',bdRows:[72],controlRows:[73],claimed:50,originalClaimValue:50,bdReceived:0,controlExpected:25,deltaReceived:25,complete:true,hasReceivedMismatch:true,status:'Divergência de valores'});hydrateReview(h.model);
 const rows=h.context.reviewRows();assert(rows.some(row=>row.reference==='Sem referência'));assert(rows.some(row=>row.audits.length&&!row.groups.length&&!row.issues.length));assert(rows.some(row=>row.groups.length>1));
 for(const row of rows){const key=row.progress.key,problems=JSON.stringify(row.problems),legacy=row.groups.map(group=>JSON.stringify(group.progress)),button=h.button(row);assert(h.context.correctionProgressCell(row).includes('Já ajustei'));assert(!h.context.correctionProgressCell(row).includes(' disabled'));
  await h.context.toggleCorrectionProgress(button);const updated=h.context.reviewRows().find(item=>item.progress.key===key);assert.equal(updated.progress.done,true);assert.equal(JSON.stringify(updated.problems),problems);assert.deepEqual(updated.groups.map(group=>JSON.stringify(group.progress)),legacy);assert([...updated.groups,...updated.audits,...updated.issues].every(source=>source.reviewProgress.done));
  h.context.correctionDetail(updated.id);assert(h.details.at(-1).html.includes('Já ajustei'));assert(h.details.at(-1).html.includes('Synthetic reviewer'));
  h.context.correctionWorksheets({});h.context.testProgressRow=updated;const trace=vm.runInContext('reviewValues(testProgressRow)[5]',h.context),sheet=h.sheets['Fila de conferencia'],record=sheet.rows.find(cells=>cells[0]===updated.reference&&cells[5]===trace);assert.equal(record[sheet.headers.indexOf('Acompanhamento')],'Já ajustadas');assert.equal(record[sheet.headers.indexOf('Marcado por')],'Synthetic reviewer');
  await h.context.toggleCorrectionProgress(h.button(updated));assert.equal(h.context.reviewRows().find(item=>item.progress.key===key).progress.done,false);
 }
 assert.equal(h.calls.length,rows.length*2);assert(h.calls.every(call=>call.reportRevision==='source-revision'));assert.equal(h.model.meta.correctionProgressRevision,'progress-new');assert.equal(h.context.reviewRows().length,rows.length,'Manual acknowledgement never removes rows by itself');
 h.applied.correctionProgressFilter=['done'];assert.equal(h.context.reviewRows().length,0);h.applied.correctionProgressFilter=['pending'];assert.equal(h.context.reviewRows().length,rows.length);
});

test('read-only profiles, drafts and stale responses never apply a review acknowledgement',async()=>{
 for(const role of ['viewer','admin','editor','reviewer']){const h=progressFixture(role),row=h.context.reviewRows()[0];if(role==='viewer'){assert(h.context.correctionProgressCell(row).includes(' disabled'));await h.context.toggleCorrectionProgress(h.button(row));assert.equal(h.calls.length,0);}h.context.state.bd=[];await h.context.toggleCorrectionProgress(h.button(row));assert.equal(h.calls.length,0);}
 for(const type of ['new-model','new-revision','abort']){const h=progressFixture(),row=h.context.reviewRows()[0],before=JSON.stringify(h.model);let finish;h.respond(()=>new Promise((resolve,reject)=>{finish={resolve,reject};}));const pending=h.context.toggleCorrectionProgress(h.button(row));if(type==='new-model')h.context.state.model={meta:{}};else if(type==='new-revision')h.context.state.publishedMeta={revision:'different'};if(type==='abort')finish.reject(Object.assign(new Error('Session changed'),{name:'AbortError'}));else finish.resolve({progress:{key:row.progress.key,done:true},correctionProgressRevision:'late'});await pending;assert.equal(JSON.stringify(h.model),before);assert.equal(h.renders,0);assert.equal(h.messages.length,1,'Only the initial saving message was shown');}
});

for(const kind of ['AMBIGUOUS_LINK','NF_CONTEXT_COLLISION'])test(kind+' preserves declared BD source rows and the specific reason in the list, detail and Excel',()=>{
 const h=appFixture(),issue={kind,row:14,reference:'SYNTHETIC/TRACE',supplier:'Synthetic supplier',bdRows:[7,3],amount:123.45,detail:'Contextos distintos nas duas referências <synthetic>.'};Object.assign(h.model,{correctionGroups:[],claimValueAudit:{rows:[]},issues:[issue],claims:[]});hydrateReview(h.model);const before=JSON.stringify(h.model),row=h.context.reviewRows()[0];
 assert.deepEqual(plain(row.bdRows),[3,7]);assert.deepEqual(plain(row.controlRows),[14]);assert.equal(row.referenceAmount,null);assert.equal(row.groups.length,0);assert.equal(row.audits.length,0);
 const cells=h.context.reviewCells(row);assert.equal(cells[5],'BD: 3, 7 · Controle: 14');for(const cell of ['Controle!H14','BD!W3','BD!Y3','BD!W7','BD!Y7'])assert(cells[2].includes(cell));assert(cells[2].includes('Contextos distintos nas duas referências &lt;synthetic&gt;.'));assert(!cells[2].includes('<synthetic>'));
 h.context.correctionDetail(row.id);const detail=h.details.at(-1).html;assert(detail.includes('BD: <strong>3, 7</strong>'));assert(detail.includes('Controle: <strong>14</strong>'));assert(detail.includes('Contextos distintos nas duas referências'));
 h.applied.correctionSearch='BD!W7';assert.equal(h.context.reviewRows().length,1);h.context.correctionWorksheets({});assert(h.sheets['Fila de conferencia'].rows[0].at(-1).includes('Contextos distintos nas duas referências <synthetic>.'));assert.equal(h.sheets.Conferencias.rows[0][5],'7; 3');assert.equal(JSON.stringify(h.model),before);
});

test('mixed claim and insurance references explain the distinction without inventing a correction or payment allocation',()=>{
 const h=appFixture(),issue={kind:'INSURANCE_MIXED_REFERENCE',source:'Controle',row:14,reference:'CLAIM/ONE; INSURANCE/TWO',supplier:'Synthetic supplier',bdRows:[3,7],claimBdRows:[3],insuranceBdRows:[7],controlRows:[14],insuranceReferences:['INSURANCE/TWO'],sourceCells:['Controle!H14','BD!Q3','BD!W3','BD!Y3','BD!Q7','BD!W7','BD!Y7'],amount:null,detail:'Esta referência reúne claim e seguro. Confira a qual registro pertence o recebimento.'};
 Object.assign(h.model,{correctionGroups:[],claimValueAudit:{rows:[]},baseReconciliation:{rows:[issue]},issues:[],claims:[]});hydrateReview(h.model);const before=JSON.stringify(h.model),row=h.context.reviewRows()[0],problem=row.problems[0],html=h.context.reviewCells(row)[2];assert.equal(row.groups.length,0);assert.equal(row.audits.length,0);assert.equal(row.referenceAmount,null);assert.equal(problem.title,'Pagamentos de claim e seguro na mesma referência');assert(problem.action.includes(issue.detail));assert(problem.action.includes('Referência de seguro: INSURANCE/TWO'));assert(html.includes('BD!Q7'));assert(!/M = Pago|sem correspondência|correto|rateio/i.test(problem.action));
 h.context.correctionDetail(row.id);assert(h.details.at(-1).html.includes('BD: <strong>3, 7</strong>'));assert(h.details.at(-1).html.includes('Referência de seguro: INSURANCE/TWO'));h.context.correctionWorksheets({});assert(h.sheets['Fila de conferencia'].rows[0].at(-1).includes(issue.detail));assert.equal(JSON.stringify(h.model),before);
});


test('correction screen helpers, details and queue worksheets share the correction-only projection',()=>{
 const h=appFixture(),review=synthetic(),raw=h.model;
 raw.correctionGroups[0].reference='GADO EXCLUIDO';raw.correctionGroups[0].references=['GADO EXCLUIDO'];raw.correctionGroups[0].rows=[999];raw.issues[0].row=999;raw.issues[0].reference='GADO EXCLUIDO';
 raw.correctionReview={correctionGroups:[review.correctionGroups[2]],corrections:[],claimValueAudit:{rows:[]},issues:[],baseReconciliation:{rows:[]},meta:{}};
 vm.runInContext(between(app,'  function correctionGroups','  function groupChanges'),h.context);
 const before=JSON.stringify(raw),groups=h.context.correctionGroups(),rows=h.context.reviewRows();
 assert.deepEqual(plain(groups.map(group=>group.id)),['g3']);assert.equal(rows.length,1);assert(!rows[0].controlRows.includes(999));assert(!rows[0].reference.includes('GADO EXCLUIDO'));
 h.context.correctionDetail(rows[0].id);assert(!h.details[0].html.includes('GADO EXCLUIDO'));assert(!h.details[0].html.includes('999'));
 h.context.correctionWorksheets({});assert.equal(h.sheets.Correcoes.rows.length,1);assert.equal(h.sheets.Conferencias.rows.length,0);assert(!JSON.stringify(h.sheets).includes('GADO EXCLUIDO'));assert.equal(JSON.stringify(raw),before);
});


test('receipt divergence is exclusive, shared by list/detail/Excel and does not change financial diagnostics',async()=>{
 const h=progressFixture();hydrateReview(h.model);const item=h.context.reviewRows().find(row=>row.groups.length>1),key=item.progress.key,problems=JSON.stringify(item.problems),amount=item.referenceAmount;
 const divergent=row=>Object.assign(h.button(row),{dataset:{correctionProgress:row.progress.key,progressAction:'receipt-divergence'}}),current=()=>h.context.reviewRows().find(row=>row.progress.key===key);
 const initialHtml=h.context.correctionProgressCell(item);assert(initialHtml.includes('Divergência Recebimento'));assert(initialHtml.includes('data-progress-action="receipt-divergence"'));assert.equal((initialHtml.match(/aria-pressed="false"/g)||[]).length,2);
 await h.context.toggleCorrectionProgress(divergent(item));let row=current();assert.equal(row.progress.done,false);assert.equal(row.progress.receiptDivergence,true);assert.equal(JSON.stringify(row.problems),problems);assert.equal(row.referenceAmount,amount);
 const html=h.context.correctionProgressCell(row);assert(html.includes('data-progress-divergence="true"'));assert(html.includes('Desmarcar divergência recebimento'));assert(html.includes('Synthetic reviewer'));h.context.correctionDetail(row.id);assert(h.details.at(-1).html.includes('Divergência Recebimento'));
 h.applied.correctionProgressFilter=['pending'];assert(!h.context.reviewRows().some(row=>row.progress.key===key));h.applied.correctionProgressFilter=['done'];assert(!h.context.reviewRows().some(row=>row.progress.key===key));h.applied.correctionProgressFilter=['receipt-divergence'];assert.equal(h.context.reviewRows().length,1);
 h.context.correctionWorksheets({});const sheet=h.sheets['Fila de conferencia'];assert.equal(sheet.rows[0][sheet.headers.indexOf('Acompanhamento')],'Divergência Recebimento');assert.equal(sheet.rows[0][sheet.headers.indexOf('Marcado por')],'Synthetic reviewer');assert(sheet.rows[0][sheet.headers.indexOf('Marcado em (Brasília)')]);
 const changes=h.sheets.Correcoes;assert(changes.rows.length);for(const cells of changes.rows){assert.equal(cells[changes.headers.indexOf('Ajustado na planilha')],'Não');assert.equal(cells[changes.headers.indexOf('Acompanhamento')],'Divergência Recebimento');assert.equal(cells[changes.headers.indexOf('Marcado por')],'Synthetic reviewer');}
 h.applied.correctionProgressFilter=[];await h.context.toggleCorrectionProgress(h.button(row));row=current();assert.equal(row.progress.done,true);assert.equal(row.progress.receiptDivergence,false,'Marking corrected removes the pending-finance flag');await h.context.toggleCorrectionProgress(divergent(row));row=current();assert.equal(row.progress.done,false);assert.equal(row.progress.receiptDivergence,true,'Marking divergent removes completion');await h.context.toggleCorrectionProgress(divergent(row));row=current();assert.equal(row.progress.done,false);assert.equal(row.progress.receiptDivergence,false);assert.equal(JSON.stringify(row.problems),problems);assert.equal(row.referenceAmount,amount);assert(h.calls.every(call=>typeof call.done==='boolean'&&typeof call.receiptDivergence==='boolean'&&!(call.done&&call.receiptDivergence)));
});

test('divergence filter combines with completion and column filters without including unreviewed rows',()=>{
 const h=appFixture();hydrateReview(h.model);const rows=h.context.reviewRows(),marked=rows[0],divergent=rows[1];for(const source of [...marked.groups,...marked.audits,...marked.issues])source.reviewProgress.done=true;for(const source of [...divergent.groups,...divergent.audits,...divergent.issues])source.reviewProgress.receiptDivergence=true;
 h.applied.correctionProgressFilter=['done','receipt-divergence'];assert.equal(h.context.reviewRows().length,2);h.applied.correctionProgressFilter=['pending'];assert.equal(h.context.reviewRows().length,rows.length-2);h.applied.correctionProgressFilter=[];h.F.importState({tables:[{id:'correctionTable',filters:[{column:7,values:['Divergência Recebimento']}],sort:null}]});assert.equal(h.context.reviewRows().length,1);assert.equal(h.context.reviewRows()[0].progress.key,divergent.progress.key);
});

test('two status buttons for one item cannot send concurrent conflicting writes',async()=>{
 const h=progressFixture();hydrateReview(h.model);const row=h.context.reviewRows()[0];let finish;h.respond(()=>new Promise(resolve=>{finish=resolve;}));
 const first=h.context.toggleCorrectionProgress(h.button(row));await h.context.toggleCorrectionProgress({...h.button(row),dataset:{correctionProgress:row.progress.key,progressAction:'receipt-divergence'}});assert.equal(h.calls.length,1);finish({progress:{key:row.progress.key,done:true,receiptDivergence:false},correctionProgressRevision:'saved'});await first;
 h.respond(async payload=>({progress:{key:payload.key,done:payload.done,receiptDivergence:payload.receiptDivergence}}));await h.context.toggleCorrectionProgress({...h.button(row),dataset:{correctionProgress:row.progress.key,progressAction:'receipt-divergence'}});assert.equal(h.calls.length,2);assert.equal(h.context.reviewRows().find(item=>item.progress.key===row.progress.key).progress.receiptDivergence,true);
});

test('correction summary separates corrected, receipt divergence and pending counts',()=>{
 const h=appFixture();hydrateReview(h.model);const rows=h.context.reviewRows();for(const source of [...rows[0].groups,...rows[0].audits,...rows[0].issues])source.reviewProgress.done=true;for(const source of [...rows[1].groups,...rows[1].audits,...rows[1].issues])source.reviewProgress.receiptDivergence=true;
 const texts={},node={querySelectorAll:()=>[],setAttribute(){}};h.model.meta={months:[]};Object.assign(h.context,{$:()=>node,populateAnalysts(){},cleanMonths:()=>[],analysisPeriodLabel:()=>'',setText:(id,value)=>texts[id]=value,paged(){}});vm.runInContext(between(app,'  function renderCorrections','  function correctionDetail'),h.context);h.context.renderCorrections();assert(texts.correctionFilterSummary.includes('1 ajustados · 1 com divergência recebimento · '+(rows.length-2)+' pendentes'));assert.equal(texts.correctionCount,String(rows.length));
});


test('historical NA order uses the recorded NF through list, copy control, detail title and Excel',()=>{
 const h=appFixture(),bd=Array(64).fill(null);Object.assign(bd,{0:'NF-QA',1:'2022-01-13',3:'ME',6:'RESSARCIMENTO ENCAMINHADO',22:'NA',24:'000123',25:'EXPORTAÇÃO - CTNR',28:'Supplier QA',35:100,40:80});
 const bh=Object.assign(Array(64).fill(null),{0:'Nº SGR',1:'Data RNC',3:'Mercado',6:'Situação',10:'Motivo',22:'Ordem',24:'NF',25:'Operação',28:'Negociação',35:'Reclamado (USD)',40:'Recebido (USD)',56:'Analista'}),ch=Object.assign(Array(32).fill(null),{1:'Ano Entrada',2:'Setor',3:'Mercado',7:'Referência (Ordem/NF)',10:'Fornecedor',11:'Tipo de Negociação',12:'Status Pagamento',13:'Data Pagamento',14:'Valor USD',17:'Data compensação',19:'Valor Recebido USD',20:'Valor Integral Claim',30:'Ano Compensação',31:'Analista'});
 const model=engine.analyze([bh,bd],[ch],{allYears:false,years:[2026],asOf:'2026-11-24'});Object.assign(h.model,model);hydrateReview(h.model);vm.runInNewContext(fs.readFileSync(require.resolve('../dist/copy-reference.js'),'utf8'),{window:h.context.window,document:{addEventListener(){}}});
 const row=h.context.reviewRows().find(row=>row.bdRows.includes(2));assert(row);assert.equal(row.reference,'000123');const cells=h.context.reviewCells(row);assert(cells[0].includes('data-copy-reference="000123"'));assert(!cells[0].includes('>NA<'));
 h.context.correctionDetail(row.id);assert.equal(h.details.at(-1).title,'Conferência · 000123');h.context.correctionWorksheets({});assert.equal(h.sheets['Fila de conferencia'].rows[0][0],'000123');assert(h.sheets.Conferencias.rows.every(cells=>cells[2]==='000123'));assert.equal(bd[22],'NA');assert.equal(bd[24],'000123');
});

test('real Reembolso scope excludes linked and orphan receipts from the correction list, detail and Excel while keeping normal corrections',()=>{
 const h=appFixture(),bh=Object.assign(Array(64).fill(null),{0:'Nº SGR',1:'Data RNC',3:'Mercado',6:'Situação',10:'Motivo',22:'Ordem',24:'NF',25:'Operação',28:'Negociação',35:'Reclamado (USD)',40:'Recebido (USD)',56:'Analista'}),ch=Object.assign(Array(32).fill(null),{1:'Ano Entrada',2:'Área',3:'Mercado',7:'Referência (Ordem/NF)',10:'Fornecedor',11:'Tipo de Negociação',12:'Status Pagamento',13:'Data Pagamento',14:'Valor USD',17:'Data compensação',19:'Valor Recebido USD',20:'Valor Integral Claim',30:'Ano Compensação',31:'Analista'});
 const claim=ref=>Object.assign(Array(64).fill(null),{0:ref,1:'2026-01-01',3:'ME',6:'RESSARCIMENTO ENCAMINHADO',10:'AVARIA',22:ref,24:ref,25:'EXPORTAÇÃO - CTNR',28:'Supplier QA',35:100,40:80,56:'Reviewer QA'}),receipt=(ref,area)=>Object.assign(Array(32).fill(null),{1:2025,2:area,3:'ME',7:ref,10:'Supplier QA',11:'Depósito',12:'Pago',13:'2026-07-01',14:80,17:'2026-07-01',19:80,20:30,30:2026,31:'Reviewer QA'});
 const excluded='REEMBOLSO/EXCLUDED',orphan='REEMBOLSO/ORPHAN',normal='CLAIM/NORMAL',bd=[bh,claim(excluded),claim(normal)],control=[ch,receipt(excluded,'REEMBOLSO'),receipt(normal,'SGR ME'),receipt(orphan,'REEMBOLSO')],sources=JSON.stringify({bd,control}),model=engine.analyze(bd,control,{allYears:true,asOf:'2026-11-26'});
 assert(model.correctionGroups.some(group=>group.references.includes(excluded)),'The raw model contains excluded corrections, so the projection is exercised');assert(model.baseReconciliation.rows.some(row=>row.reference===orphan));assert.equal(model.controlReport.meta.receivedConfirmed,240,'Confirmed receipts remain included in other views');
 Object.assign(h.model,model);hydrateReview(h.model);vm.runInContext(between(app,'  function correctionGroups','  function groupChanges'),h.context);const before=JSON.stringify(h.model),rows=h.context.reviewRows();
 assert.equal(rows.length,1);assert.equal(rows[0].reference,normal);assert.deepEqual(plain(rows[0].controlRows),[3]);assert.deepEqual(plain(rows[0].bdRows),[3]);assert(rows[0].groups.length);assert(rows[0].audits.length);assert(!JSON.stringify(rows).includes('REEMBOLSO/'));
 const cells=h.context.reviewCells(rows[0]);assert(cells[0].includes(normal));h.context.correctionDetail(rows[0].id);assert.equal(h.details.at(-1).title,'Conferência · '+normal);assert(!h.details.at(-1).html.includes('REEMBOLSO/'));
 h.context.correctionWorksheets({});assert.equal(h.sheets['Fila de conferencia'].rows.length,1);assert.equal(h.sheets['Fila de conferencia'].rows[0][0],normal);assert(h.sheets.Correcoes.rows.length);assert(h.sheets['Auditoria correcoes'].rows.length);assert(!JSON.stringify(h.sheets).includes('REEMBOLSO/'));assert.equal(JSON.stringify(h.model),before,'Rendering and export do not mutate the financial model');assert.equal(JSON.stringify({bd,control}),sources);
});


test('follow-up editor, search, shared responses and Excel preserve responsible, note and due date independently of financial values',async()=>{
 const h=progressFixture(),item=h.context.reviewRows()[0],key=item.progress.key,financial=item.referenceAmount,problems=JSON.stringify(item.problems);
 for(const source of [...item.groups,...item.audits,...item.issues])Object.assign(source.reviewProgress,{receiptDivergence:true,done:false,progressRevision:'before-review'});
 h.respond(async payload=>({progress:{key,...payload,updatedBy:'Reviewer QA',updatedAt:'2026-12-03T12:00:00Z',progressRevision:'after-review'},correctionProgressRevision:'tracking-v2'}));
 const fields={responsible:'Pessoa QA',note:'Conferir <script>malicious()</script>\nPróxima ação',dueDate:'2026-12-15',progressRevision:'before-review'};
 await h.context.toggleCorrectionProgress(h.button(item),fields);assert.equal(h.calls.length,1);assert.equal(h.calls[0].progressRevision,'before-review');
 const row=h.context.reviewRows().find(r=>r.progress.key===key);assert.equal(row.referenceAmount,financial);assert.equal(JSON.stringify(row.problems),problems);assert.equal(row.progress.note,fields.note);
 h.context.correctionDetail(row.id);const html=h.details.at(-1).html;assert(html.includes('Acompanhamento Da Divergência'));assert(html.includes('name="responsible"'));assert(html.includes('name="dueDate"'));assert(html.includes('name="note"'));assert(!html.includes('<script>'));assert(html.includes('&lt;script>'));
 h.applied.correctionSearch='Pessoa QA';assert.equal(h.context.reviewRows().length,1);h.context.correctionWorksheets({});
 const exported=h.sheets['Fila de conferencia'];for(const [header,value]of [['Responsável Pelo Acompanhamento',fields.responsible],['Observação Do Acompanhamento',fields.note],['Prazo Do Acompanhamento',fields.dueDate]])assert.equal(exported.rows[0][exported.headers.indexOf(header)],value);
 h.context.window.MinervaTeam.getProfile=()=>({role:'viewer'});assert(h.context.correctionFollowupForm(row).includes('<fieldset disabled>'));assert(!h.context.correctionFollowupForm(row).includes('type="submit"'));
});

test('a conflict keeps the editor unsaved and reports another reviewer change without replacing the current model',async()=>{
 const h=progressFixture(),row=h.context.reviewRows()[0];for(const source of [...row.groups,...row.audits,...row.issues])Object.assign(source.reviewProgress,{receiptDivergence:true,done:false,progressRevision:'old'});
 const before=JSON.stringify(h.model);h.respond(async()=>{throw Object.assign(new Error('Changed'),{status:409,code:'CORRECTION_PROGRESS_CHANGED'});});const button=h.button(row);
 await h.context.toggleCorrectionProgress(button,{responsible:'QA',note:'Keep draft',dueDate:'',progressRevision:'old'});assert.equal(JSON.stringify(h.model),before);assert.equal(button.disabled,false);assert(h.messages.at(-1).text.includes('Outra pessoa'));assert.equal(h.renders,0);
});


test('sorting and filtering a detail retain typed follow-up values only for the same open item and revisions',()=>{
 const h=progressFixture(),row=h.context.reviewRows()[0],key=row.progress.key;
 for(const source of [...row.groups,...row.audits,...row.issues])Object.assign(source.reviewProgress,{done:false,receiptDivergence:true,progressRevision:'saved-v1',responsible:'Saved person',note:'Saved note',dueDate:'2026-12-10'});
 const typed={responsible:{value:'Typed person'},note:{value:'Typed note <keep>\nSecond line'},dueDate:{value:'2026-12-18'}},form={dataset:{correctionFollowupForm:key,progressRevision:'saved-v1',reportRevision:'source-revision'},elements:{namedItem:name=>typed[name]}},dialog={open:true};
 h.context.$=id=>id==='detailDialog'?dialog:id==='detailContent'?{querySelector:()=>form}:null;
 h.context.correctionDetail(row.id);
 h.F.importState({tables:[{id:'detail-correction-financial',filters:[],sort:{column:1,direction:'desc'}}]});h.context.activeDetail();
 let html=h.details.at(-1).html;assert(html.includes('value="Typed person"'));assert(html.includes('Typed note &lt;keep>\nSecond line'));assert(html.includes('value="2026-12-18"'));assert(!html.includes('value="Saved person"'));
 h.F.importState({tables:[{id:'detail-correction-financial',filters:[{column:3,values:['Divergência']}],sort:null}]});h.context.activeDetail();html=h.details.at(-1).html;assert(html.includes('value="Typed person"'));assert(html.includes('Typed note &lt;keep>'));
 const original=JSON.stringify(h.model);assert.equal(h.context.reviewRows().find(item=>item.progress.key===key).progress.note,'Saved note','Draft never mutates shared model');
 form.dataset.correctionFollowupForm='another-item';assert(!h.context.correctionFollowupForm(row).includes('Typed person'));form.dataset.correctionFollowupForm=key;
 form.dataset.progressRevision='old-revision';assert(!h.context.correctionFollowupForm(row).includes('Typed person'));form.dataset.progressRevision='saved-v1';
 form.dataset.reportRevision='other-publication';assert(!h.context.correctionFollowupForm(row).includes('Typed person'));form.dataset.reportRevision='source-revision';
 dialog.open=false;assert(!h.context.correctionFollowupForm(row).includes('Typed person'),'Closing the detail discards its local draft');assert.equal(JSON.stringify(h.model),original);
});

test('a delayed save for one item never displays a success message inside another open detail',async()=>{
 const h=progressFixture(),row=h.context.reviewRows()[0];for(const source of [...row.groups,...row.audits,...row.issues])Object.assign(source.reviewProgress,{done:false,receiptDivergence:true,progressRevision:'old'});
 let finish;h.respond(()=>new Promise(resolve=>finish=resolve));const status={textContent:'Draft not saved'},form={dataset:{correctionFollowupForm:'other-key',progressRevision:'other-revision'},querySelector:()=>status};
 h.context.$=id=>id==='detailDialog'?{open:true}:id==='detailContent'?{querySelector:()=>form}:null;h.context.activeDetail=()=>{};
 const pending=h.context.toggleCorrectionProgress(h.button(row),{responsible:'QA',note:'Save A',dueDate:'',progressRevision:'old'});h.context.activeDetail=()=>{};
 finish({progress:{key:row.progress.key,done:false,receiptDivergence:true,responsible:'QA',note:'Save A',dueDate:'',progressRevision:'new'},correctionProgressRevision:'global-new'});await pending;
 assert.equal(status.textContent,'Draft not saved');assert.equal(h.context.reviewRows().find(item=>item.progress.key===row.progress.key).progress.note,'Save A');
});


test('sorting during a save refreshes the same item and keeps edits typed after submission visibly unsaved',async()=>{
 const h=progressFixture(),row=h.context.reviewRows()[0],key=row.progress.key;for(const source of [...row.groups,...row.audits,...row.issues])Object.assign(source.reviewProgress,{done:false,receiptDivergence:true,progressRevision:'old'});
 const values={responsible:{value:'QA'},note:{value:'Sent note'},dueDate:{value:''}},status={textContent:''},form={dataset:{correctionFollowupForm:key,progressRevision:'old',reportRevision:'source-revision'},elements:{namedItem:name=>values[name]},querySelector:()=>status};
 h.context.$=id=>id==='detailDialog'?{open:true}:id==='detailContent'?{querySelector:()=>form}:null;let finish,refresh=0;h.respond(()=>new Promise(resolve=>finish=resolve));h.context.activeDetail=()=>{};
 const pending=h.context.toggleCorrectionProgress(h.button(row),{responsible:'QA',note:'Sent note',dueDate:'',progressRevision:'old'});
 values.note.value='New edit typed during save';h.context.activeDetail=()=>{refresh++;const html=h.context.correctionFollowupForm(h.context.reviewRows().find(item=>item.progress.key===key));assert(html.includes('New edit typed during save'));};
 finish({progress:{key,done:false,receiptDivergence:true,responsible:'QA',note:'Sent note',dueDate:'',progressRevision:'new'},correctionProgressRevision:'global-new'});await pending;
 assert.equal(refresh,1);assert.equal(form.dataset.progressRevision,'new');assert(status.textContent.includes('ainda não salvas'));assert.equal(h.context.reviewRows().find(item=>item.progress.key===key).progress.note,'Sent note');
});
