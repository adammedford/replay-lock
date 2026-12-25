import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import ts from 'typescript';
import { validatePilotReport, parseScan, PILOTS, externalsFor, stagesFor, workflowsFor } from '../../scripts/pilot-dev-manifest.mjs';
import { seedReturnRegression, attachEpicMiddlewareHost, AUTH_EDITS, editEpicLoader, generateLogicMutants, LOADER_EDITS } from '../../scripts/pilot-dev-edit.mjs';
import { checkBudget } from '../../scripts/bench-dev.mjs';
import { compareBrowserLatency, observeHeading } from '../../scripts/bench-dev-browser.mjs';
const report=async phase=>JSON.parse(await readFile(new URL(`../../docs/pilots/${phase}.json`,import.meta.url),'utf8'));
const command=(id,exitCode,argv=['node','verify'])=>({id,argv,cwd:'/app',exitCode,signal:null,errorCode:null,durationMs:1,outputSha256:'a'.repeat(64),outputBytes:1,excerpt:''});
/** A synthetic schema 2 Epic pilot that completed the whole journey, for exercising the validator's mutation rules. */
function passedEpicReport(){
  const pin=PILOTS.find(p=>p.id==='epic-stack'),digest='c'.repeat(64),stamp='2026-09-26T00:00:00.000Z';
  const stages=Object.fromEntries(stagesFor(2).map((stage,index)=>[stage,{status:'passed',commandId:index}]));
  const commands=stagesFor(2).map((stage,index)=>command(index,stage==='regression'?1:0));
  return {schemaVersion:2,phase:'final',generatedAt:stamp,runnerSha256:digest,manifestSha256:digest,environment:{node:'22.19.0',platform:'darwin',arch:'arm64',timezone:'UTC',locale:'en-US'},replaylock:{tarballSha256:digest},pilots:[{
    id:pin.id,repository:pin.repository,revision:pin.revision,realm:pin.realm,status:'passed',startedAt:stamp,finishedAt:stamp,durationMs:1,data:'synthetic-local',humanReviewMs:null,reviewMode:'scripted-synthetic-only',
    packageManager:{name:pin.manager,version:pin.managerVersion},source:{verifiedRevision:pin.revision,packageJsonSha256:digest,lockfile:pin.lockfile,lockfileSha256:digest,packageJsonAfterSha256:digest,lockfileAfterSha256:digest},installedReplaylockSha256:digest,
    stages,counts:{eligibleNode:1,eligibleBrowser:1,excludedNode:0,excludedBrowser:0,observations:4,candidates:4,accepted:4,replayed:4,refactorSurvived:4,regressionsDetected:1,mutantsApplied:null,mutantsDetected:null},commands,
    scanOutput:'Scanned node: 1 eligible, 0 skipped findings\nSCAN_ELIGIBLE node x\nScanned browser: 1 eligible, 0 skipped findings\nSCAN_ELIGIBLE browser x\n',
    workflows:workflowsFor(pin,2).map(id=>({id,status:'passed',assertion:'synthetic'})),blocker:null,offline:true,regressionCodes:['OUTPUT_MISMATCH'],mutation:null,
  }]};
}
test('pilot host integration preserves application logic and rejects changed source',()=>{
  const source="const app = express()\nconst vite = createServer({server: { middlewareMode: true }})\nconst server = app.listen(portToUse, () => { console.log('ready') })";
  const changed=attachEpicMiddlewareHost(source);
  assert.match(changed,/middlewareMode: \{ server: replaylockPilotHttpServer \}/);
  assert.match(changed,/hmr: \{ server: replaylockPilotHttpServer \}/);
  assert.match(changed,/listen\(portToUse, '127.0.0.1'/);
  assert.match(changed,/console.log\('ready'\)/);
  assert.throws(()=>attachEpicMiddlewareHost(changed),/PILOT_HOST_SOURCE_CHANGED/);
  assert.throws(()=>attachEpicMiddlewareHost(source.replace('middlewareMode: true','middlewareMode: false')),/PILOT_HOST_SOURCE_CHANGED/);
});
test('committed baseline and final pilots contain pinned, consistent measured evidence',async()=>{
  for(const phase of ['baseline','final']){const evidence=validatePilotReport(await report(phase));assert.equal(evidence.phase,phase);assert.equal(evidence.pilots.length,2);for(const pilot of evidence.pilots)assert.equal(pilot.humanReviewMs,null);}
});
test('pilot validation rejects fabricated success, unperformed counts, changed application dependencies and baseline drift',async()=>{
  const evidence=await report('baseline');
  for(const mutate of [r=>r.replaylock.tarballSha256='b'.repeat(64),r=>r.pilots[0].status='passed',r=>r.pilots[0].counts.replayed=1,r=>r.pilots[0].revision='0'.repeat(40),r=>r.pilots[0].source.lockfileAfterSha256='f'.repeat(64)]){const copy=structuredClone(evidence);mutate(copy);assert.throws(()=>validatePilotReport(copy));}
  assert.throws(()=>parseScan('Scanned node: 2 eligible, 0 skipped findings\nScanned browser: 0 eligible, 0 skipped findings'),/summary disagrees/);
});
test('committed Epic mutation evidence measures every accepted callable against seeded logic mutants',async()=>{
  const evidence=validatePilotReport(await report('epic-mutation-2026-09-27'),{requireBoth:false});
  const [epic]=evidence.pilots;
  assert.equal(evidence.schemaVersion,2);assert.equal(epic.id,'epic-stack');assert.equal(epic.status,'passed');assert.equal(epic.humanReviewMs,null);
  assert.deepEqual(epic.mutation.callables.map(entry=>[entry.callable,entry.cases,entry.applied,entry.detected]),[
    ['app/routes/_marketing/index.tsx#meta',2,1,1],['app/utils/misc.tsx#getUserImgSrc',2,3,2],['app/utils/user.ts#isUser',2,6,2],
  ]);
  assert.equal(epic.mutation.callables.reduce((sum,entry)=>sum+entry.cases,0),epic.counts.accepted,'every accepted case belongs to a measured callable');
});
test('committed Epic declared-call evidence protects useIsPending during a form navigation',async()=>{
  const evidence=validatePilotReport(await report('epic-external-2026-12-23'),{requireBoth:false});
  const [epic]=evidence.pilots,name='app/utils/misc.tsx#useIsPending';
  assert.equal(evidence.schemaVersion,3);assert.equal(epic.status,'passed');assert.equal(epic.humanReviewMs,null);
  assert.deepEqual(epic.externals.cases.map(entry=>[entry.callable,entry.environment,entry.pending,entry.completion.value.value]),[[name,'node',false,false],[name,'node',false,false],[name,'browser',true,true],[name,'browser',false,false]]);
  assert.equal(epic.counts.passThrough,0);
  const {mutants}=epic.mutation.callables.find(entry=>entry.callable===name);
  assert.deepEqual(mutants.filter(mutant=>mutant.kind==='argument').map(mutant=>mutant.codes),[['EFFECT_TRACE_MISMATCH'],['EFFECT_TRACE_MISMATCH']]);
  assert.deepEqual(mutants.find(mutant=>mutant.line===159&&mutant.kind==='comparison').codes,['OUTPUT_MISMATCH']);
});
test('committed Epic loader evidence replays both cases without the database and detects every pinned edit',async()=>{
  const evidence=validatePilotReport(await report('epic-loader-2026-12-23'),{requireBoth:false}),[epic]=evidence.pilots;
  assert.equal(evidence.schemaVersion,4);assert.equal(epic.status,'passed');assert.equal(epic.humanReviewMs,null);
  assert.deepEqual([epic.counts.eligibleNode,epic.counts.eligibleBrowser,epic.counts.accepted,epic.counts.replayed],[26,26,19,19]);
  assert.deepEqual(epic.loader.cases.map(({kind,status,localeRead})=>[kind,status,localeRead]).sort(),[['return',undefined,true],['throw',404,false]]);
  assert.deepEqual(epic.loader.edits.map(entry=>entry.codes),[['EFFECT_TRACE_MISMATCH'],['OUTPUT_MISMATCH'],['OUTPUT_MISMATCH'],[]]);
  const loader=epic.mutation.callables.find(entry=>entry.callable===epic.loader.callable);assert.deepEqual([loader.detected,loader.applied],[3,3]);
});
test('committed Epic authentication evidence records no session cookie and detects every pinned edit',async()=>{
  const evidence=validatePilotReport(await report('epic-auth-2026-12-24'),{requireBoth:false}),[epic]=evidence.pilots;
  assert.equal(evidence.schemaVersion,5);assert.equal(epic.status,'passed');assert.equal(epic.humanReviewMs,null);
  assert.deepEqual([epic.counts.eligibleNode,epic.counts.eligibleBrowser,epic.counts.accepted,epic.counts.replayed,epic.counts.refactorSurvived],[42,28,47,47,47]);
  assert.ok(epic.auth.cookies.valuesSearched>0&&epic.auth.cookies.filesSearched>epic.counts.accepted);
  assert.deepEqual([epic.auth.cookies.valueMatches,epic.auth.cookies.fieldMatches,epic.auth.signedInCases],[0,0,1]);
  assert.deepEqual(epic.auth.edits.map(({id,codes})=>[id,...codes]),[['login-guard','EFFECT_TRACE_MISMATCH'],['logout-target','EFFECT_TRACE_MISMATCH'],['optional-user-check','OUTPUT_MISMATCH'],['search-term','EFFECT_TRACE_MISMATCH'],['empty-search-check','EFFECT_TRACE_MISMATCH'],['search-refactor']]);
  const recorded=new Set(epic.externals.cases.map(entry=>`${entry.environment} ${entry.callable}`));
  for(const target of ['node app/routes/users/index.tsx#loader','node app/routes/_auth/login.tsx#loader','node app/routes/_auth/logout.tsx#loader','browser app/utils/user.ts#useOptionalUser','browser app/utils/user.ts#useUser'])assert.ok(recorded.has(target),target);
});
test('schema 2 evidence records per-callable mutation results and rejects claims its commands do not support',async()=>{
  const v1=await report('baseline');
  assert.equal(validatePilotReport(v1).schemaVersion,1);
  // A version 2 report with an unrun mutation stage validates like version 1.
  const v2=structuredClone(v1);v2.schemaVersion=2;
  for(const pilot of v2.pilots){pilot.stages.mutation={status:'not-run',commandId:null};pilot.counts.mutantsApplied=null;pilot.counts.mutantsDetected=null;pilot.mutation=null;}
  assert.equal(validatePilotReport(v2).schemaVersion,2);
  assert.throws(()=>validatePilotReport({...structuredClone(v1),schemaVersion:2}),/mutant|mutation/);
  // Mutation evidence: one verify command per mutant, exit 1 with a mismatch for a detected mutant, exit 0 for a survivor.
  const measured=passedEpicReport();const pilot=measured.pilots[0];
  pilot.commands.push(command(90,1),command(91,0),command(92,1));
  pilot.stages.mutation={status:'passed',commandId:92};pilot.counts.mutantsApplied=3;pilot.counts.mutantsDetected=2;
  pilot.mutation={limit:12,callables:[
    {callable:'src/a.ts#isUser',cases:2,generated:2,applied:2,detected:1,mutants:[{kind:'logical',line:3,column:14,before:'&&',after:'||',commandId:90,detected:true,codes:['OUTPUT_MISMATCH']},{kind:'string',line:3,column:32,before:"'object'",after:"'object_mutant'",commandId:91,detected:false,codes:[]}]},
    {callable:'src/b.ts#meta',cases:1,generated:1,applied:1,detected:1,mutants:[{kind:'string',line:1,column:40,before:"'Epic'",after:"'Epic_mutant'",commandId:92,detected:true,codes:['OUTPUT_MISMATCH']}]},
    {callable:'src/c.ts#identity',cases:1,generated:0,applied:0,detected:0,mutants:[]},
  ]};
  assert.equal(validatePilotReport(measured,{requireBoth:false}).pilots[0].status,'passed');
  for(const [name,mutate] of [
    ['detected mutant whose verify exited 0',r=>{r.pilots[0].commands.find(c=>c.id===90).exitCode=0;}],
    ['passing pilot without the mutation stage',r=>{r.pilots[0].stages.mutation={status:'not-run',commandId:null};r.pilots[0].mutation=null;r.pilots[0].counts.mutantsApplied=null;r.pilots[0].counts.mutantsDetected=null;}],
    ['mutation measured before regression passed',r=>{r.pilots[0].stages.regression.status='failed';r.pilots[0].status='blocked';r.pilots[0].blocker={stage:'regression',code:'X',detail:'x',commandId:r.pilots[0].stages.regression.commandId,category:'workflow'};}],
    ['undetected mutant claimed detected',r=>r.pilots[0].mutation.callables[0].mutants[1].detected=true],
    ['detected mutant without a mismatch code',r=>r.pilots[0].mutation.callables[0].mutants[0].codes=[]],
    ['detected count disagrees with mutants',r=>r.pilots[0].mutation.callables[0].detected=2],
    ['summary count disagrees with callables',r=>r.pilots[0].counts.mutantsDetected=3],
    ['more applied than generated',r=>r.pilots[0].mutation.callables[1].generated=0],
    ['mutant beyond the bound',r=>r.pilots[0].mutation.limit=0],
    ['command evidence missing',r=>r.pilots[0].mutation.callables[1].mutants[0].commandId=77],
    ['more callables than accepted cases',r=>r.pilots[0].counts.accepted=2],
    ['passed stage without measured callables',r=>r.pilots[0].mutation.callables=[]],
    ['mutation results without a run stage',r=>r.pilots[0].stages.mutation={status:'not-run',commandId:null}],
    ['one verify command backing two mutants',r=>r.pilots[0].mutation.callables[1].mutants[0].commandId=90],
    ['the regression verify backing a mutant',r=>{r.pilots[0].mutation.callables[1].mutants[0].commandId=r.pilots[0].stages.regression.commandId;}],
    ['stage evidence that is not a mutant verify',r=>{r.pilots[0].stages.mutation.commandId=r.pilots[0].stages.regression.commandId;}],
    ['accepted cases outside the measured callables',r=>r.pilots[0].mutation.callables[2].cases=2],
    ['mutant without a column',r=>delete r.pilots[0].mutation.callables[1].mutants[0].column],
  ]){const copy=structuredClone(measured);mutate(copy);assert.throws(()=>validatePilotReport(copy,{requireBoth:false}),name);}
  // Scripted review keeps human review time null.
  const scripted=structuredClone(measured);scripted.pilots[0].humanReviewMs=900;assert.throws(()=>validatePilotReport(scripted,{requireBoth:false}),/no human review time/);
});
test('seeded regression changes the chosen return while evaluating its original effects and leaving other functions intact',()=>{
  const source='function other(){return 10;} export function chosen(){return Math.random()+1;}';
  const changed=seedReturnRegression(source,{module:'source.js',namePath:['chosen']},ts);assert.match(changed,/function other\(\)\{return 10;\}/);assert.match(changed,/return \(\(Math.random\(\)\+1\), void 0\)/);
  assert.equal(seedReturnRegression('export async function chosen(){return fetch("x");}',{module:'source.js',namePath:['chosen']},ts),undefined);
});
test('logic mutants each flip one operator, branch or literal of the chosen callable and leave other functions unchanged',()=>{
  const other='function other(a){return a===1&&"x";}';
  const source=`${other}\nexport function chosen(user,limit=3){\n  if(user&&typeof user==='object'){return user.id!==limit?'same':\`k=\${limit}\`;}\n  return limit<10||limit>=20?[{title:'Epic Notes'}]:null;\n}`;
  const mutants=generateLogicMutants(source,{module:'source.ts',namePath:['chosen']},ts);
  const edits=mutants.map(mutant=>`${mutant.line} ${mutant.kind}:${mutant.before}→${mutant.after}`);
  assert.deepEqual(edits,[
    '3 logical:&&→||','3 comparison:===→!==','3 string:\'object\'→\'object_mutant\'',
    '3 branch:user.id!==limit?\'same\':`k=${limit}`→user.id!==limit?`k=${limit}`:\'same\'','3 comparison:!==→===','3 string:\'same\'→\'same_mutant\'','3 string:`k=${→`k=_mutant${',
    '4 branch:limit<10||limit>=20?[{title:\'Epic Notes\'}]:null→limit<10||limit>=20?null:[{title:\'Epic Notes\'}]',
    '4 logical:||→&&','4 comparison:<→>=','4 number:10→(10 + 1)','4 comparison:>=→<','4 number:20→(20 + 1)','4 string:\'Epic Notes\'→\'Epic Notes_mutant\'',
  ]);
  for(const mutant of mutants){
    assert.ok(mutant.source.startsWith(other+'\n'),`${mutant.kind} changed another function`);
    assert.equal(mutant.source.split('\n').length,source.split('\n').length);
    assert.equal(mutant.source.split('\n')[mutant.line-1].includes(mutant.after),true);
  }
  assert.equal(mutants[3].source.split('\n')[2],"  if(user&&typeof user==='object'){return user.id!==limit?`k=${limit}`:'same';}");
  // Two mutants on one line are told apart by column.
  assert.deepEqual(mutants.filter(mutant=>mutant.kind==='logical').map(mutant=>[mutant.line,mutant.column]),[[3,10],[4,18]]);
  const numeric=generateLogicMutants('export const scale=(n)=>n*2.5;',{module:'m.ts',namePath:['scale']},ts);
  assert.deepEqual(numeric.map(mutant=>[mutant.kind,mutant.after,mutant.source]),[['number','(2.5 + 1)','export const scale=(n)=>n*(2.5 + 1);']]);
  const loose=generateLogicMutants('export const cmp=(a,b)=>[a==b,a!=b,a>b,a<=b];',{module:'m.ts',namePath:['cmp']},ts);
  assert.deepEqual(loose.map(mutant=>`${mutant.before}→${mutant.after}`),['==→!=','!=→==','>→<=','<=→>']);
  // if/else branches swap; object keys and nested named functions are left alone.
  const branches=generateLogicMutants('function f(c){function inner(){return 1;}if(c){return {1:c,"b":c,["k"]:c};}else{return inner();}}',{module:'m.ts',namePath:['f']},ts);
  assert.deepEqual(branches.map(mutant=>mutant.kind),['branch']);
  assert.equal(branches[0].source,'function f(c){function inner(){return 1;}if(c){return inner();}else{return {1:c,"b":c,["k"]:c};}}');
  // Literals in type positions are erased before verify; module specifiers are not the callable's logic.
  const erased=generateLogicMutants("export const typed=async(v:'a'|'b')=>{const k:'x'='y' as 'x';const m=await import('./m.ts');return [k,v as 'a',m,require('n')];};",{module:'m.ts',namePath:['typed']},ts);
  assert.deepEqual(erased.map(mutant=>mutant.before),["'y'"]);
  // A callable without mutable logic yields nothing rather than a pass.
  assert.deepEqual(generateLogicMutants('export const identity=(value)=>value;',{module:'m.ts',namePath:['identity']},ts),[]);
  assert.equal(generateLogicMutants(source,{module:'source.ts',namePath:['missing']},ts),undefined);
});
test('argument mutants change only calls of declared externals',()=>{
  const source="export function pending(id){const route=useFormAction();const nav=useNavigation(id);return other(nav)===route;}";
  const mutants=generateLogicMutants(source,{module:'m.ts',namePath:['pending']},ts,['useFormAction','useNavigation']).filter(mutant=>mutant.kind==='argument');
  assert.deepEqual(mutants.map(mutant=>mutant.after),["useFormAction('_mutant')","useNavigation(id, '_mutant')"]);
});
test('schema 3 evidence requires an accepted case recorded during a navigation',()=>{
  const report=passedEpicReport(),pilot=report.pilots[0],pin=PILOTS.find(item=>item.id==='epic-stack');
  report.schemaVersion=3;pilot.workflows=workflowsFor(pin,3).map(id=>({id,status:'passed',assertion:'synthetic'}));
  pilot.commands.push(command(90,1));pilot.stages.mutation={status:'passed',commandId:90};
  const callable='app/utils/misc.tsx#useIsPending';
  pilot.mutation={limit:12,callables:[{callable,cases:4,generated:1,applied:1,detected:1,mutants:[{kind:'argument',line:1,column:1,before:'useFormAction()',after:"useFormAction('_mutant')",commandId:90,detected:true,codes:['EFFECT_TRACE_MISMATCH']}]}]};
  Object.assign(pilot.counts,{mutantsApplied:1,mutantsDetected:1,passThrough:0});
  pilot.externals={declared:externalsFor(pin,3),cases:[{callable,caseId:'a',environment:'browser',operations:['external:react-router#useNavigation'],pending:true,passThrough:false}]};
  assert.equal(validatePilotReport(report,{requireBoth:false}).schemaVersion,3);
  for(const [name,mutate] of [
    ['idle-only cases',p=>{p.externals.cases[0].pending=false;}],
    ['an operation outside the declarations',p=>{p.externals.cases[0].operations=['external:react-router#useSubmit'];}],
    ['pass-through count',p=>{p.counts.passThrough=1;}],
    ['missing pending workflow',p=>{p.workflows=p.workflows.filter(item=>item.id!=='pending-user-search');}],
    ['argument mutant without a trace mismatch',p=>{p.mutation.callables[0].mutants[0].codes=['OUTPUT_MISMATCH'];}],
  ]){const copy=structuredClone(report);mutate(copy.pilots[0]);assert.throws(()=>validatePilotReport(copy,{requireBoth:false}),name);}
});
/** A synthetic Epic pilot that also passed the loader stage. */
function passedLoaderReport(){
  const report=passedEpicReport(),pilot=report.pilots[0],pin=PILOTS.find(item=>item.id==='epic-stack');
  report.schemaVersion=4;pilot.workflows=workflowsFor(pin,4).map(id=>({id,status:'passed',assertion:'synthetic'}));
  pilot.commands.push(command(90,1),...LOADER_EDITS.map((edit,index)=>command(100+index,edit.code?1:0)));
  pilot.stages.mutation={status:'passed',commandId:90};pilot.stages.loaderEdits={status:'passed',commandId:100+LOADER_EDITS.length-1};
  pilot.mutation={limit:12,callables:[{callable:pin.loader,cases:4,generated:1,applied:1,detected:1,mutants:[{kind:'argument',line:1,column:1,before:'a()',after:"a('_mutant')",commandId:90,detected:true,codes:['EFFECT_TRACE_MISMATCH']}]}]};
  Object.assign(pilot.counts,{mutantsApplied:1,mutantsDetected:1,passThrough:0});
  const loaderCase=(caseId,pending=false)=>({callable:pin.loader,caseId,environment:'node',operations:['external:#app/utils/db.server.ts#prisma.user.findFirst'],pending,passThrough:false});
  pilot.externals={declared:externalsFor(pin,4),cases:[loaderCase('found'),loaderCase('missing'),{...loaderCase('hook',true),callable:'app/utils/misc.tsx#useIsPending',operations:['external:react-router#useNavigation']}]};
  pilot.loader={callable:pin.loader,cases:[{caseId:'found',kind:'return',localeRead:true},{caseId:'missing',kind:'throw',status:404}],databaseAbsent:true,databaseModuleReplaced:true,edits:LOADER_EDITS.map((edit,index)=>({id:edit.id,commandId:100+index,codes:edit.code?[edit.code]:[]}))};
  return report;
}
test('schema 4 evidence requires both loader cases, no database, and every pinned edit with its own result',()=>{
  const report=passedLoaderReport();
  assert.equal(validatePilotReport(report,{requireBoth:false}).schemaVersion,4);
  for(const [name,mutate] of [
    ['no thrown case',p=>{p.loader.cases.pop();}],
    ['a thrown case that is not a 404',p=>{p.loader.cases[1].status=500;}],
    ['no recorded locale read',p=>{p.loader.cases[0].localeRead=false;}],
    ['a loader case nobody accepted',p=>{p.loader.cases[0].caseId='other';}],
    ['a database file present during replay',p=>{p.loader.databaseAbsent=false;}],
    ['a loadable database module',p=>{p.loader.databaseModuleReplaced=false;}],
    ['a skipped edit',p=>{p.loader.edits.shift();}],
    ['an undetected edit',p=>{p.commands.find(item=>item.id===100).exitCode=0;}],
    ['a failing refactor',p=>{p.commands.at(-1).exitCode=1;}],
    ['the wrong mismatch',p=>{p.loader.edits[0].codes=['OUTPUT_MISMATCH'];}],
    ['no loader stage',p=>{delete p.stages.loaderEdits;}],
    ['missing workflow',p=>{p.workflows=p.workflows.filter(item=>item.id!=='missing-user-profile');}],
    ['schema 3 with schema 4 declarations',(p,r)=>{r.schemaVersion=3;}],
  ]){const copy=structuredClone(report);mutate(copy.pilots[0],copy);assert.throws(()=>validatePilotReport(copy,{requireBoth:false}),name);}
  assert.throws(()=>editEpicLoader('export async function loader() {}',LOADER_EDITS[0]),/PILOT_LOADER_SOURCE_CHANGED/);
  const mutants=generateLogicMutants('export async function load(id){return await db.user.find(id)??other.user.find(id);}',{module:'m.ts',namePath:['load']},ts,['db']).filter(mutant=>mutant.kind==='argument');
  assert.deepEqual(mutants.map(mutant=>mutant.after),["db.user.find(id, '_mutant')"]);
});
test('schema 5 evidence requires a session, a cookie search that found nothing, and every pinned authentication edit',()=>{
  const report=passedLoaderReport(),pilot=report.pilots[0],pin=PILOTS.find(item=>item.id==='epic-stack');
  report.schemaVersion=5;pilot.workflows=workflowsFor(pin,5).map(id=>({id,status:'passed',assertion:'synthetic'}));
  pilot.commands.push(...AUTH_EDITS.map((edit,index)=>command(200+index,edit.code?1:0)));
  pilot.stages.authEdits={status:'passed',commandId:200+AUTH_EDITS.length-1};
  pilot.externals.declared=externalsFor(pin,5);
  pilot.externals.cases.push({callable:pin.signedIn,caseId:'signed-in',environment:'node',operations:['external:#app/utils/auth.server.ts#requireAnonymous'],pending:false,passThrough:true,completion:{kind:'throw',value:{kind:'response'}}});
  pilot.counts.passThrough=1;
  pilot.auth={cookies:{valuesSearched:3,filesSearched:9,valueMatches:0,fieldMatches:0},signedInCases:1,edits:AUTH_EDITS.map((edit,index)=>({id:edit.id,commandId:200+index,codes:edit.code?[edit.code]:[]}))};
  assert.equal(validatePilotReport(report,{requireBoth:false}).schemaVersion,5);
  for(const [name,mutate] of [
    ['a recorded cookie value',p=>{p.auth.cookies.valueMatches=1;}],
    ['a recorded cookie field',p=>{p.auth.cookies.fieldMatches=1;}],
    ['no cookie to search for',p=>{p.auth.cookies.valuesSearched=0;}],
    ['fewer files than candidates',p=>{p.auth.cookies.filesSearched=3;}],
    ['a cookie value in the report',p=>{p.auth.cookies.values=['secret'];}],
    ['no signed-in case',p=>{p.auth.signedInCases=0;p.externals.cases.pop();p.counts.passThrough=0;}],
    ['a signed-in case nobody accepted',p=>{p.externals.cases.at(-1).completion.kind='return';}],
    ['a skipped edit',p=>{p.auth.edits.shift();}],
    ['an undetected edit',p=>{p.commands.find(item=>item.id===200).exitCode=0;}],
    ['the wrong mismatch',p=>{p.auth.edits[0].codes=['OUTPUT_MISMATCH'];}],
    ['no authentication stage',p=>{delete p.stages.authEdits;}],
    ['missing workflow',p=>{p.workflows=p.workflows.filter(item=>item.id!=='seeded-user-login');}],
    ['schema 4 with schema 5 declarations',(p,r)=>{r.schemaVersion=4;}],
  ]){const copy=structuredClone(report);mutate(copy.pilots[0],copy);assert.throws(()=>validatePilotReport(copy,{requireBoth:false}),name);}
});
test('timing budget oracle requires complete pairs and fails a known slow control without running timings in correctness CI',()=>{
  const fixture={schemaVersion:1,pairs:5,baseline:{sha256:'a'.repeat(64)},final:{sha256:'b'.repeat(64)},runs:[]};
  for(let pair=0;pair<5;pair++)for(const phase of ['baseline','final']){
    for(const size of [10,100,1000])fixture.runs.push({pair,phase,kind:'load',size,coldLoadMs:phase==='baseline'?100:40,editToReadyMs:1,peakKiB:100});
    for(const size of [1,10,100])fixture.runs.push({pair,phase,kind:'replay',size,replayMs:10,peakKiB:100,processes:size+1});
  }
  assert.equal(checkBudget(fixture).improvementPercent,60);
  const incomplete=structuredClone(fixture);incomplete.runs.pop();assert.throws(()=>checkBudget(incomplete));
  const slow=structuredClone(fixture);for(const row of slow.runs)if(row.phase==='final'&&row.kind==='load'&&row.size===1000)row.coldLoadMs=80;assert.throws(()=>checkBudget(slow),/below 50%/);
  const small=structuredClone(fixture);for(const row of small.runs)if(row.phase==='final'&&row.kind==='load'&&row.size===10)row.coldLoadMs=130;assert.throws(()=>checkBudget(small),/regression exceeded/);
});
test('browser latency comparison requires complete successful pairs and rejects a known over-budget control',()=>{
  const report={schemaVersion:1,pairs:5,runs:[]};
  for(let pair=0;pair<5;pair++)for(const mode of ['disabled','enabled'])report.runs.push({pair,mode,status:'passed',coldPageMs:mode==='enabled'?120:100,navigationMs:mode==='enabled'?60:50,visibleHmrMs:mode==='enabled'?220:200,cleanup:{ownedGroupExited:true}});
  const limits={coldPageMs:30,navigationMs:20,visibleHmrMs:30};
  assert.equal(compareBrowserLatency(report,limits).coldPageMs.overheadMs,20);
  const missing=structuredClone(report);missing.runs.pop();assert.throws(()=>compareBrowserLatency(missing,limits),/missing paired browser runs/);
  const timeout=structuredClone(report);timeout.runs[0].status='failed';assert.throws(()=>compareBrowserLatency(timeout,limits),/did not complete/);
  const leaking=structuredClone(report);leaking.runs[0].cleanup.ownedGroupExited=false;assert.throws(()=>compareBrowserLatency(leaking,limits),/leaked/);
  const slow=structuredClone(report);for(const row of slow.runs)if(row.mode==='enabled')row.visibleHmrMs=300;
  assert.throws(()=>compareBrowserLatency(slow,limits),/overhead exceeded budget/);
  const loaded=structuredClone(report);loaded.schemaVersion=2;assert.throws(()=>compareBrowserLatency(loaded,limits),/missing host load/);
  for(const row of loaded.runs)row.hostBusyPercent=5;
  assert.equal(compareBrowserLatency(loaded,limits).visibleHmrMs.overheadMs,20);
  assert.throws(()=>compareBrowserLatency({...report,schemaVersion:3},limits),/unsupported browser latency schema/);
});
test('the benchmark times a heading when it appears, not when a poll finds it',async()=>{
  // 300 ms falls in the gap between Playwright's polls, which reported such changes about 500 ms late (#137).
  const page=(title,script)=>`<!doctype html><h1>${title}</h1><script>${script}</script>`;
  const server=createServer((request,response)=>{
    response.setHeader('Content-Type','text/html');
    response.end(request.url==='/reloaded'?page('Changed','window.at=Date.now()'):page('Original',request.url==='/reload'
      ?"window.change=()=>setTimeout(()=>location.assign('/reloaded'),300)"
      :"window.change=()=>setTimeout(()=>{window.at=Date.now();document.querySelector('h1').textContent='Changed'},300)"));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  try{
    for(const route of ['update','reload']){
      const tab=await browser.newPage(),visible=await observeHeading(tab,'Changed');
      await tab.goto(`http://127.0.0.1:${server.address().port}/${route}`);
      await assert.rejects(visible(50),/EDIT_NOT_VISIBLE/);
      await tab.evaluate(()=>window.change());
      const seen=await visible(10000);
      await tab.waitForFunction(()=>window.at);
      const delay=Math.abs(seen-await tab.evaluate(()=>window.at));
      assert.ok(delay<100,`${route} was reported ${delay} ms away from the change`);
    }
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
