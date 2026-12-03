import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {buildMigrationFiles} from '../worker/migration.js';
import {validateMigrationBackup,loadMigrationBackup,restoreMigrationObjects,prepareMigrationObjects} from '../migration/restore-data.mjs';
const E=createRequire(import.meta.url)('../dist/engine.js');
const hash=x=>createHash('sha256').update(x).digest('hex');
const keys=['private/report-latest-v1.json','private/correction-progress-v1.json','private/access-v3.json','private/material-inputs-v1.json'];
const stamp='2026-01-05T10:00:00.000Z';
class Bucket{
  objects=new Map();writes=[];
  constructor(objects={}){for(const[k,v]of Object.entries(objects))this.objects.set(k,{value:structuredClone(v),etag:'seed-'+k});}
  async get(key){const o=this.objects.get(key);return o?{etag:o.etag,json:async()=>structuredClone(o.value)}:null;}
  async head(key){const o=this.objects.get(key);return o?{etag:o.etag}:null;}
  async list(){return {objects:[...this.objects.keys()].map(key=>({key})),truncated:false};}
  async put(key,bytes,options){this.writes.push(key);if(this.objects.has(key)&&options.onlyIf.etagDoesNotMatch==='*')return null;const value=JSON.parse(new TextDecoder().decode(bytes));this.objects.set(key,{value,options,etag:'restored-'+key});return {etag:'restored-'+key};}
}
function fixtures(){
  const bh=Array(57).fill(null),ch=Array(32).fill(null),bd=Array(57).fill(null),cr=Array(32).fill(null);
  Object.assign(bh,{0:'Nº SGR',1:'Data RNC',3:'Mercado',6:'Situação',10:'Motivo',22:'Ordem',24:'NF',25:'Operação',28:'Negociação',35:'Reclamado (USD)',56:'Analista'});
  Object.assign(ch,{1:'Ano Entrada',3:'Mercado',7:'Referência (Ordem/NF)',9:'N° Confissão',10:'Fornecedor',11:'Tipo de Negociação',12:'Status Pagamento',13:'Data Pagamento',14:'Valor USD',17:'Data compensação',19:'Valor Recebido USD',23:'Pagamento',30:'ANO COMPENSAÇÃO',31:'ANALISTA'});
  Object.assign(bd,{0:'TESTE-1',1:'2025-01-01',3:'ME',6:'RESSARCIMENTO ENCAMINHADO',10:'AVARIA',22:'DEMO/1',24:90001,25:'EXPORTAÇÃO - CTNR',28:'FORNECEDOR DEMONSTRATIVO',35:1200,56:'Analista Exemplo'});
  Object.assign(cr,{1:2026,3:'MERCADO EXTERNO',7:'DEMO/1',9:'CONF. DEMO',10:'FORNECEDOR DEMONSTRATIVO',11:'Boleto',12:'Pago',13:'2026-01-01',14:300,17:'2026-01-01',19:300,23:'Reembolsado',30:2026,31:'Analista Exemplo'});
  return {
    [keys[0]]:{schemaVersion:1,revision:'report-example',updatedAt:stamp,updatedBy:'Responsável Exemplo',updatedByUserId:'owner',files:{bd:'BD exemplo.xlsx',control:'Controle exemplo.xlsx'},asOf:'2026-01-05',bd:[bh,bd],control:[ch,cr]},
    [keys[1]]:{schemaVersion:1,entries:{['a'.repeat(64)]:{done:true,updatedAt:stamp,updatedBy:'Responsável Exemplo',updatedByUserId:'owner',reportRevision:'older-report'}}},
    [keys[3]]:{schemaVersion:1,revision:'materials-example',updatedAt:stamp,updatedBy:'Responsável Exemplo',updatedByUserId:'owner',periods:{2026:{containerTotal:10,containerFrozen:7,containerChilled:3,containerDry:null,freightUsd:1234.56,note:'Revisado',agreements:{'ARMADOR EXEMPLO':{1:2,11:null}}},2027:{containerTotal:null,containerFrozen:null,containerChilled:null,containerDry:null,freightUsd:null,note:'',agreements:{}}}},
    [keys[2]]:{schemaVersion:3,revision:'acl-example',updatedAt:stamp,admins:{owner:{id:'owner',name:'Responsável Exemplo',email:'owner@example.test',activatedAt:stamp}},members:{'person-a':{id:'person-a',name:'Pessoa Exemplo',email:'person@example.test',status:'approved',role:'editor',requestCode:'ABCD-2345',requestedAt:stamp,approvedAt:stamp,approvedBy:'Responsável Exemplo'},'legacy-b':{id:'legacy-b',name:'Legado Exemplo',email:'legacy@example.test',status:'approved'}},audit:[{at:stamp,actorId:'owner',actorName:'Responsável Exemplo',action:'access_approved',target:'person-a'}]},
  };
}
async function pack(objects=fixtures()){
  const sourceData=new TextEncoder().encode('synthetic-source-fixture');
  const exported=await buildMigrationFiles({bucket:new Bucket(objects),source:{data:sourceData,sha256:hash(sourceData),commitSha:'b'.repeat(40),fileCount:1,restorationInstructions:'Instruções de restauração fictícias.'},now:()=>Date.parse(stamp)});
  return {manifest:exported.manifest,files:new Map(exported.files.filter(x=>x.name!=='MANIFESTO.json').map(x=>[x.name,x.data]))};
}

test('real export -> validate -> restore preserves published calculations, profiles and correction keys',async()=>{
  const original=fixtures(),backup=await pack(original),destination=new Bucket();
  const checked=await validateMigrationBackup(backup.manifest,backup.files);
  const result=await restoreMigrationObjects(destination,checked,{confirmNewEmptyBucket:true});
  assert.deepEqual(result.writtenKeys,keys);assert.equal(result.reportRevision,'report-example');
  for(const key of keys)assert.deepEqual(destination.objects.get(key).value,original[key]);
  const restored=destination.objects.get(keys[0]),options={years:[2025,2026],asOf:original[keys[0]].asOf,lossFormula:'subtract-negotiating'};
  assert.deepEqual(E.analyze(restored.value.bd,restored.value.control,options).summary,E.analyze(original[keys[0]].bd,original[keys[0]].control,options).summary);
  assert.deepEqual(restored.options.customMetadata,{revision:'report-example',updatedAt:stamp,updatedBy:'Responsável Exemplo',updatedByUserId:'owner',bdName:'BD exemplo.xlsx',controlName:'Controle exemplo.xlsx',asOf:'2026-01-05'});
  assert(destination.objects.get(keys[1]).value.entries['a'.repeat(64)].done);
  assert.equal(destination.objects.get(keys[2]).value.members['person-a'].role,'editor');
  assert.equal(destination.objects.get(keys[2]).value.members['legacy-b'].role,undefined);
  assert.equal([...destination.objects.keys()].some(k=>/sessions|rates/.test(k)),false);
});

test('restore rejects nonempty destination and damaged checksum before any writes',async()=>{
  const backup=await pack(),destination=new Bucket({'private/sessions/old':{private:true}});
  await assert.rejects(restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true}),/não está vazio/);assert.deepEqual(destination.writes,[]);
  const empty=new Bucket();backup.files.set('dados/bases-publicadas.json',new TextEncoder().encode('{}'));
  await assert.rejects(restoreMigrationObjects(empty,backup,{confirmNewEmptyBucket:true}),/divergente/);assert.deepEqual(empty.writes,[]);
  await assert.rejects(restoreMigrationObjects(empty,await pack()),/Confirme explicitamente/);assert.deepEqual(empty.writes,[]);
});

test('receipt divergence survives backup restore and malformed states fail before any writes',async()=>{
 const original=fixtures(),key='b'.repeat(64);original[keys[1]].entries[key]={done:false,receiptDivergence:true,updatedAt:stamp,updatedBy:'Financeiro Exemplo',updatedByUserId:'owner',reportRevision:'older-report',responsible:'Equipe Exemplo',note:'Conferência pendente',dueDate:'2026-12-15',entryRevision:'qa-review-revision'};
 const backup=await pack(original),destination=new Bucket();await restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true});assert.deepEqual(destination.objects.get(keys[1]).value,original[keys[1]],'New divergence and unchanged legacy done records both survive');
 for(const invalid of [{done:true,receiptDivergence:true},{done:false,receiptDivergence:'true'},{done:false,receiptDivergence:null}]){
  const altered=await pack(),file='dados/acompanhamento-correcoes.json',value=JSON.parse(new TextDecoder().decode(altered.files.get(file)));value.entries[key]=invalid;
  const bytes=new TextEncoder().encode(JSON.stringify(value));altered.files.set(file,bytes);Object.assign(altered.manifest.files.find(item=>item.path===file),{bytes:bytes.byteLength,sha256:hash(bytes)});
  const empty=new Bucket();await assert.rejects(restoreMigrationObjects(empty,altered,{confirmNewEmptyBucket:true}),/marcação inválida/);assert.deepEqual(empty.writes,[]);
 }
});

test('export and restore retain all approved roles and verified Access identity without migrating legacy records',async()=>{
 const original=fixtures(),acl=original[keys[2]];
 for(const role of ['admin','reviewer','viewer']){const id='qa-'+role,email=id+'@corp.example';acl.members[id]={id,name:'QA '+role,email,status:'approved',role,requestedAt:stamp,emailVerified:true,identity:{provider:'cloudflare-access',issuer:'https://qa-team.cloudflareaccess.com',subject:id,email}};}
 const backup=await pack(original),checked=await validateMigrationBackup(backup.manifest,backup.files),destination=new Bucket();
 await restoreMigrationObjects(destination,checked,{confirmNewEmptyBucket:true});assert.deepEqual(destination.objects.get(keys[2]).value,acl);
 assert.equal(destination.objects.get(keys[2]).value.members['person-a'].role,'editor');assert.equal(destination.objects.get(keys[2]).value.members['legacy-b'].role,undefined);
});

test('unknown storage key and credential fields cannot be imported even with a rewritten checksum',async()=>{
  const altered=await pack();altered.manifest.objects[0].key='private/sessions/forged';
  await assert.rejects(restoreMigrationObjects(new Bucket(),altered,{confirmNewEmptyBucket:true}),/desconhecido/);
  const backup=await pack(),file='dados/cadastros-perfis.json';
  const value=JSON.parse(new TextDecoder().decode(backup.files.get(file)));value.admins.owner.tokenHash='forged';
  const data=new TextEncoder().encode(JSON.stringify(value));backup.files.set(file,data);Object.assign(backup.manifest.files.find(x=>x.path===file),{bytes:data.length,sha256:hash(data)});
  const destination=new Bucket();await assert.rejects(restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true}),/campo não permitido/);assert.deepEqual(destination.writes,[]);
});

test('missing objects stay absent, without invented empty records',async()=>{
  const backup=await pack({}),destination=new Bucket();
  const result=await restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true});
  assert.deepEqual(result.absentKeys,keys);assert.deepEqual(result.writtenKeys,[]);assert.equal(result.reportRevision,null);assert.equal(destination.objects.size,0);
});

test('older three-object backups still restore and load without invented manual inputs',async()=>{
 const backup=await pack(),file='dados/campos-manuais-materiais.json';backup.files.delete(file);backup.manifest.files=backup.manifest.files.filter(item=>item.path!==file);backup.manifest.objects=backup.manifest.objects.filter(item=>item.key!==keys[3]);delete backup.manifest.counts.materialPeriods;
 const destination=new Bucket(),result=await restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true});assert.deepEqual(result.writtenKeys,keys.slice(0,3));assert(!destination.objects.has(keys[3]));
 const root=await mkdtemp(path.join(tmpdir(),'claims-legacy-migration-'));
 try{await mkdir(path.join(root,'dados'));await writeFile(path.join(root,'MANIFESTO.json'),JSON.stringify(backup.manifest));for(const[name,data]of backup.files)await writeFile(path.join(root,name),data);assert.equal((await loadMigrationBackup(root)).objects.length,3);}finally{await rm(root,{recursive:true,force:true});}
});

test('restore refuses injected manual fields and invalid values even with valid rewritten checksums',async()=>{
 const file='dados/campos-manuais-materiais.json';
 for(const mutate of [value=>value.token='forged',value=>value.periods[2026].token='forged',value=>value.periods[2026].freightUsd=-1,value=>value.periods[2026].agreements={'TEST':{'1':1.5}}]){
  const backup=await pack(),value=JSON.parse(new TextDecoder().decode(backup.files.get(file)));mutate(value);const bytes=new TextEncoder().encode(JSON.stringify(value));backup.files.set(file,bytes);Object.assign(backup.manifest.files.find(item=>item.path===file),{bytes:bytes.byteLength,sha256:hash(bytes)});
  const destination=new Bucket();await assert.rejects(restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true}),{code:'MIGRATION_INVALID_STORAGE'});assert.deepEqual(destination.writes,[]);
 }
});

test('conditional create blocks a concurrent destination write and reports partial import',async()=>{
  const backup=await pack(),destination=new Bucket(),put=destination.put.bind(destination);
  destination.put=async(key,...args)=>{if(key===keys[1])destination.objects.set(key,{value:{concurrent:true}});return put(key,...args);};
  await assert.rejects(restoreMigrationObjects(destination,backup,{confirmNewEmptyBucket:true}),error=>{assert.deepEqual(error.writtenKeys,[keys[0]]);return /interrompida/.test(error.message);});
  assert.deepEqual(destination.objects.get(keys[1]).value,{concurrent:true});assert(!destination.objects.has(keys[2]));
});

test('offline loader validates extracted package and preparation writes no existing directory',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'claims-migration-'));
  try{
    const backup=await pack();await mkdir(path.join(root,'dados'));await writeFile(path.join(root,'MANIFESTO.json'),JSON.stringify(backup.manifest));
    for(const[name,data]of backup.files)await writeFile(path.join(root,name),data);
    const checked=await loadMigrationBackup(root),prepared=path.join(root,'prepared');
    const plan=await prepareMigrationObjects(checked,prepared);assert.equal(plan.requiresNewEmptyBucket,true);assert.equal(plan.objects.length,4);
    assert.deepEqual(JSON.parse(await readFile(path.join(prepared,'report-latest-v1.json'),'utf8')),fixtures()[keys[0]]);
    assert.deepEqual(JSON.parse(await readFile(path.join(prepared,'material-inputs-v1.json'),'utf8')),fixtures()[keys[3]]);
    await assert.rejects(prepareMigrationObjects(checked,prepared),error=>error.code==='EEXIST');
  }finally{await rm(root,{recursive:true,force:true});}
});
