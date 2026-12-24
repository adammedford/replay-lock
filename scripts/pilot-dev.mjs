import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rename, readdir, rm, symlink, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import {seedReturnRegression,attachEpicMiddlewareHost,generateLogicMutants,editEpicLoader,LOADER_EDITS,AUTH_EDITS} from './pilot-dev-edit.mjs';
import { PILOTS, PILOT_SCHEMA_VERSION, MUTANT_LIMIT, MISMATCH_CODES, externalsFor, stagesFor, countKeysFor, sha256, parseScan, validatePilotReport } from './pilot-dev-manifest.mjs';
const REVIEW_LIMIT=2;
/** Callables the authentication edits target keep more cases, so signed-in and signed-out ones are both accepted. */
const AUTH_REVIEW_LIMIT=6;
/** The forms in which a session cookie could be written: raw, URL-decoded, and the session id inside its signed payload. */
function cookieForms(value){
  const forms=[value];
  try{forms.push(decodeURIComponent(value));}catch{}
  try{const payload=JSON.parse(Buffer.from(forms.at(-1).split('.')[0],'base64').toString('utf8'));if(typeof payload.sessionId==='string')forms.push(payload.sessionId);}catch{}
  return forms.filter(form=>form.length>=8);
}
async function filesUnder(directory){return (await readdir(directory,{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()).map(entry=>path.join(entry.parentPath,entry.name));}
const callableOf=artifact=>`${artifact.locator.module}#${artifact.locator.namePath.join('.')}`;
const RUN_COUNT_KEYS=countKeysFor(PILOT_SCHEMA_VERSION);
const repo=fileURLToPath(new URL('../',import.meta.url));
const options=process.argv.slice(2),option=name=>{const i=options.indexOf(name);return i<0?undefined:options[i+1];};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function execute(argv,cwd,timeout=300000,input='',env={}){
  return new Promise(resolve=>{
    const start=performance.now(),child=spawn(argv[0],argv.slice(1),{cwd,stdio:['pipe','pipe','pipe'],env:{...process.env,...env},detached:process.platform!=='win32'});let output='',errorCode=null;
    const stop=()=>{try{process.platform==='win32'?child.kill('SIGTERM'):process.kill(-child.pid,'SIGTERM');}catch{}};
    const timer=setTimeout(()=>{errorCode='TIMEOUT';stop();},timeout);
    child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);child.on('error',error=>errorCode=error.code??'SPAWN_FAILED');
    child.on('close',(exitCode,signal)=>{clearTimeout(timer);resolve({argv,cwd,exitCode,signal,errorCode,durationMs:performance.now()-start,outputSha256:sha256(output),outputBytes:Buffer.byteLength(output),excerpt:output.slice(-6000),output});});child.stdin.end(input);
  });
}
async function fileDigest(file){return sha256(await readFile(file));}
async function probeRecord(request){
  const {root,cli,id,output}=request;
  const child=spawn(process.execPath,[cli,'record','--','npm','run','dev'],{cwd:root,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32',env:{...process.env,NODE_ENV:'development',MOCKS:'true',...(id==='epic-stack'?{DATABASE_URL:'file:./data.db?connection_limit=1'}:{})}});
  let transcript='',ended=false,exited=false,status;child.stdout.on('data',d=>transcript+=d);child.stderr.on('data',d=>transcript+=d);child.on('exit',()=>{exited=true;});child.on('close',code=>{ended=true;status=code;});child.on('error',error=>{ended=true;exited=true;transcript+=error.code;});
  let browser,activeLaunch;
  const result={workflows:[],observations:null,candidates:null,session:null};
  const command=async(manifest,operation)=>{const response=await fetch(`${manifest.url}__replaylock/${operation}`,{method:'POST',headers:{'Content-Type':'application/json','X-ReplayLock-Token':manifest.token},body:'{}'});const value=await response.json();if(!response.ok)throw Error(value.code);return value;};
  try{
    let manifest;const deadline=Date.now()+40000;
    while(!manifest&&!ended&&Date.now()<deadline){try{for(const name of await readdir(path.join(root,'.replaylock/dev'))){const value=JSON.parse(await readFile(path.join(root,'.replaylock/dev',name),'utf8'));if(value.launch&&Number.isSafeInteger(value.pid)&&value.pid>0&&transcript.includes(`ReplayLock attached to ${value.url}`)){try{process.kill(value.pid,0);manifest=value;activeLaunch=value.launch;}catch{}}}}catch{}if(!manifest)await pause(100);}
    if(!manifest)throw Error(/NO_ELIGIBLE_TARGET/.test(transcript)?'NO_ELIGIBLE_TARGET':'PLUGIN_NOT_ACTIVE');
    const {chromium}=await import('playwright');browser=await chromium.launch({headless:true});const page=await browser.newPage();page.setDefaultNavigationTimeout(120000);
    // Workloads use only the application's bundled configuration / seeded data.
    await page.route('**/*',route=>{const url=new URL(route.request().url());return ['127.0.0.1','localhost','[::1]'].includes(url.hostname)?route.continue():route.abort();});
    await page.goto(manifest.url);await page.waitForLoadState('networkidle');
    if(id==='homer'){
      await page.locator('.service').first().waitFor();result.workflows.push({id:'bundled-dashboard',status:'passed',assertion:'Bundled dashboard renders service cards.'});
      const search=page.locator('input[type="search"],input[placeholder*="Search"]').first();await search.fill('replaylock-no-service');await page.waitForTimeout(250);assert.equal(await page.locator('.service:visible').count(),0);await search.fill('');result.workflows.push({id:'service-filter',status:'passed',assertion:'Existing search filters all nonmatching services and resets.'});
      const response=await page.request.get(`${manifest.url}dummy-data/pihole.json`);assert.equal(response.status(),200);JSON.parse(await response.text());result.workflows.push({id:'local-dummy-service',status:'passed',assertion:'Existing dummy service endpoint returns local JSON.'});
    }else{
      // First, while the group of useIsPending() calls with these arguments is
      // still open: retention keeps two per group, and every idle page adds one.
      let release;const held=new Promise(resolve=>{release=resolve;});
      await page.route(/\/users\.data/,async route=>{await held;await route.continue();});
      try{
        const form=page.locator('form[action="/users"]:visible').first();
        await form.getByRole('searchbox').fill('kody');await form.getByRole('button',{name:'Search'}).click();
        await form.getByRole('status').waitFor();
      }finally{release();}
      await page.waitForURL(/\/users\?search=kody/);await page.getByRole('link',{name:/kody/i}).first().waitFor();
      result.workflows.push({id:'pending-user-search',status:'passed',assertion:'Submitting the search form shows its pending status until the results load.'});
      await page.goto(`${manifest.url}users?search=kody`);await page.getByRole('link',{name:/kody/i}).first().waitFor();result.workflows.push({id:'seeded-user-search',status:'passed',assertion:'Existing search finds seeded user kody.'});
      await page.goto(`${manifest.url}users?search=replaylock-no-user`);assert.equal(await page.getByRole('link',{name:/kody/i}).count(),0);result.workflows.push({id:'missing-user-search',status:'passed',assertion:'Existing search excludes a nonexistent username.'});
      const missing=await page.goto(`${manifest.url}users/replaylock-no-user`);assert.equal(missing.status(),404);await page.getByText('No user with the username "replaylock-no-user" exists').waitFor();result.workflows.push({id:'missing-user-profile',status:'passed',assertion:'A nonexistent profile responds 404 and names the missing user.'});
      await page.goto(`${manifest.url}users/kody`);await page.locator('a[href="/users/kody/notes"]').waitFor();result.workflows.push({id:'profile-navigation',status:'passed',assertion:'Seeded profile renders a notes link.'});await page.locator('a[href="/users/kody/notes"]').click();await page.waitForURL(/notes/);result.workflows.push({id:'notes-navigation',status:'passed',assertion:'Existing notes navigation reaches seeded notes.'});
      const origin=manifest.url.replace(/\/$/,''),home=url=>url.pathname==='/';
      await page.goto(`${origin}/users?search=`);assert.equal(new URL(page.url()).search,'');result.workflows.push({id:'empty-user-search',status:'passed',assertion:'An empty search redirects to the unfiltered list.'});
      await page.goto(`${origin}/login`);await page.waitForLoadState('networkidle');const submit=page.getByRole('button',{name:'Log in',exact:true});await submit.waitFor();result.workflows.push({id:'signed-out-login-page',status:'passed',assertion:'A visitor without a session sees the login form.'});
      await page.getByLabel('Username').fill('kody');await page.getByLabel('Password').fill('kodylovesyou');await submit.click();
      await page.waitForURL(home);const menu=page.getByRole('link',{name:'User menu',exact:true});await menu.waitFor();
      const jar=(await page.context().cookies()).filter(cookie=>cookie.name==='en_session');assert.equal(jar.length,1,'SESSION_COOKIE_MISSING');
      result.workflows.push({id:'seeded-user-login',status:'passed',assertion:'Seeded user kody logs in and receives a session.'});
      await page.goto(`${origin}/login`);assert.ok(home(new URL(page.url())));await menu.waitFor();result.workflows.push({id:'signed-in-login-page',status:'passed',assertion:'A visitor with a session is redirected away from the login form.'});
      await page.waitForLoadState('networkidle');await menu.click();await page.getByRole('menuitem',{name:/logout/i}).click();await page.getByRole('link',{name:'Log In'}).first().waitFor();result.workflows.push({id:'seeded-user-logout',status:'passed',assertion:'Logging out ends the session.'});
      await page.goto(`${origin}/logout`);assert.ok(home(new URL(page.url())));result.workflows.push({id:'logout-page',status:'passed',assertion:'Opening the logout address redirects home.'});
      // Read once by the runner, which deletes it; the report holds counts only.
      await writeFile(request.cookies,JSON.stringify(jar.flatMap(cookie=>cookieForms(cookie.value))),{mode:0o600});
    }
    const stopped=await command(manifest,'stop');result.observations=stopped.observations;result.candidates=stopped.candidates;result.session=stopped.session;result.recordingBlocks=stopped.recordingBlocks;
    // A value block leaves one observation out of an otherwise sound session; integrity blocks do not.
    const reported=(await execute([process.execPath,cli,'report','--session',stopped.session,'--json'],root,60000)).output;result.blocks=JSON.parse(reported.slice(reported.indexOf('{'))).blocks;
    const integrity=Object.keys(result.blocks).filter(code=>!/^(?:UNSUPPORTED_VALUE|UNSUPPORTED_EFFECT|SENSITIVE_VALUE|OVERSIZED_OBSERVATION|MUTATED_INPUT|VALUE_ADAPTER_[A-Z_]+)$/.test(code));
    assert.ok(stopped.candidates>0,'NO_WORKFLOW_CANDIDATES');assert.deepEqual(integrity,[],'PARTIAL_CAPTURE');
    await writeFile(output,JSON.stringify(result));console.log('PILOT WORKLOAD RECORDED');
  }catch(error){result.code=error.message;await writeFile(path.join(path.dirname(output),'record-startup.log'),transcript);console.error(transcript.slice(-5000));console.error(error.message);process.exitCode=2;}
  finally{
    if(browser)await browser.close();
    // Give the controller time to finish its own stop and owned-process cleanup.
    for(let n=0;n<200&&!exited;n++)await pause(100);
    let signaledByProbe=false;
    if(!exited){signaledByProbe=true;try{process.platform==='win32'?child.kill('SIGTERM'):process.kill(-child.pid,'SIGTERM');}catch{}}
    for(let n=0;n<50&&!ended;n++)await pause(100);
    let discoveryRemoved=false;
    try{const directory=path.join(root,'.replaylock/dev');const entries=await readdir(directory);discoveryRemoved=!(await Promise.all(entries.filter(name=>name.endsWith('.json')).map(async name=>{try{return JSON.parse(await readFile(path.join(directory,name),'utf8')).launch===activeLaunch;}catch{return false;}}))).some(Boolean);}catch(error){discoveryRemoved=error.code==='ENOENT';}
    result.cleanup={controllerExited:exited,outputPipesClosed:ended,discoveryRemoved,signaledByProbe};
    if(!exited||!ended||!discoveryRemoved){
      // The first failure is the cause; a workload that stopped early also skips the controller's own stop.
      result.code??='PROCESS_CLEANUP_FAILED';process.exitCode=2;
      if(!ended&&process.platform!=='win32')try{process.kill(-child.pid,'SIGKILL');}catch{}
      child.stdout.destroy();child.stderr.destroy();}
    await writeFile(output,JSON.stringify(result));
  }
}
async function runPilot(pin,settings){
  const startedAt=new Date().toISOString(),start=performance.now(),temporary=await realpath(await mkdtemp(path.join(tmpdir(),`replaylock-${pin.id}-`))),root=path.join(temporary,'app'),consumer=path.join(temporary,'consumer');
  const result={id:pin.id,repository:pin.repository,revision:pin.revision,realm:pin.realm,status:'blocked',startedAt,finishedAt:startedAt,durationMs:0,data:'synthetic-local',humanReviewMs:null,reviewMode:'scripted-synthetic-only',packageManager:{name:pin.manager,version:pin.managerVersion},source:{},stages:Object.fromEntries(stagesFor(PILOT_SCHEMA_VERSION,pin).map(s=>[s,{status:'not-run',commandId:null}])),counts:Object.fromEntries(RUN_COUNT_KEYS.map(k=>[k,null])),commands:[],workflows:[],blocker:null,offline:false,regressionCodes:[],mutation:null,externals:null,loader:null,auth:null};
  const declared=externalsFor(pin,PILOT_SCHEMA_VERSION);
  let stage='checkout';
  // Every command's evidence is kept without its output; the current stage points at the latest one.
  const observe=async(argv,cwd=root,timeout=300000,input='',env={})=>{const evidence=await execute(argv,cwd,timeout,input,env);const {output,...record}=evidence;record.id=result.commands.length;result.commands.push(record);result.stages[stage]={status:'failed',commandId:record.id};return {...evidence,record};};
  const run=async(argv,cwd=root,timeout=300000,input='',env={})=>{const evidence=await observe(argv,cwd,timeout,input,env);if(evidence.exitCode!==0||evidence.errorCode||evidence.signal)throw Object.assign(Error(evidence.errorCode??'COMMAND_FAILED'),{evidence:evidence.record});result.stages[stage].status='passed';return evidence;};
  try{
    await mkdir(root);await run(['git','init',root],temporary);await run(['git','remote','add','origin',pin.repository]);
    const remote=settings.sourceCache?path.join(settings.sourceCache,pin.id):'origin';await run(['git','fetch','--depth','1',remote,pin.revision]);await run(['git','checkout','--detach',pin.revision]);
    const revision=await run(['git','rev-parse','HEAD']);assert.equal(revision.output.trim(),pin.revision);
    result.source={verifiedRevision:revision.output.trim(),packageJsonSha256:await fileDigest(path.join(root,'package.json')),lockfile:pin.lockfile,lockfileSha256:await fileDigest(path.join(root,pin.lockfile))};
    stage='install';
    const environment={npm_config_cache:settings.npmCache,COREPACK_HOME:settings.corepackCache,CI:'true'};
    const version=await run([pin.manager,'--version'],root,60000,'',environment);assert.deepEqual(version.output.split(/\r?\n/).filter(line=>/^\d+\.\d+\.\d+$/.test(line)),[pin.managerVersion]);
    await run(pin.manager==='pnpm'?['pnpm','install','--frozen-lockfile']:['npm','ci','--no-audit','--no-fund'],root,300000,'',environment);
    if(pin.id==='epic-stack'){
      await writeFile(path.join(root,'.env'),await readFile(path.join(root,'.env.example')));
      await writeFile(path.join(root,'prisma/data.db'),'',{flag:'wx'});
      const localEnvironment={...environment,PATH:path.join(root,'node_modules/.bin')+path.delimiter+process.env.PATH,DATABASE_URL:'file:./data.db?connection_limit=1',MOCKS:'true'};
      const prisma=path.join(root,'node_modules/prisma/build/index.js');
      await run([process.execPath,prisma,'migrate','deploy'],root,120000,'',localEnvironment);
      await run([process.execPath,prisma,'generate','--sql'],root,120000,'',localEnvironment);
      await run([process.execPath,prisma,'db','seed'],root,120000,'',localEnvironment);
      const hostFile=path.join(root,'server/index.ts');const before=await readFile(hostFile,'utf8');const after=attachEpicMiddlewareHost(before);
      await writeFile(hostFile,after);
      result.hostIntegration={kind:'vite-middleware-parent-server',path:'server/index.ts',beforeSha256:sha256(before),afterSha256:sha256(after)};
    }
    await mkdir(consumer);await writeFile(path.join(consumer,'package.json'),'{"name":"replaylock-pilot-consumer","private":true}');
    await run(['npm','install','--legacy-peer-deps','--no-audit','--no-fund','--ignore-scripts',settings.tarball],consumer,300000,'',environment);
    const installed=path.join(consumer,'node_modules/replaylock');await symlink(installed,path.join(root,'node_modules/replaylock'),process.platform==='win32'?'junction':'dir');result.installedReplaylockSha256=settings.tarballSha256;
    // Preserve config-relative paths and all application dependency declarations.
    const original=pin.config.replace('.config.','.pilot-original.config.');await writeFile(path.join(root,original),await readFile(path.join(root,pin.config)));
    await writeFile(path.join(root,pin.config),`import base from './${original}';import {replaylock} from 'replaylock/vite';export default async env=>{const config=typeof base==='function'?await base(env):await base;return {...config,plugins:[...(config.plugins??[]),replaylock({dev:true})],server:{...config.server,host:'127.0.0.1',fs:{allow:[${JSON.stringify(root)},${JSON.stringify(consumer)}]}}};};`);
    if(declared.length)await writeFile(path.join(root,'replaylock.config.mjs'),`export default ${JSON.stringify({effects:{external:declared},...(pin.trusted?{trustedPackages:pin.trusted}:{})})};\n`,{flag:'wx'});
    const cli=path.join(installed,'dist/cli.js');stage='scan';const scan=await run([process.execPath,cli,'scan','--dev'],root,120000);result.scanOutput=scan.output;const counts=parseScan(scan.output);
    for(const [realm,suffix]of [['node','Node'],['browser','Browser']]){result.counts[`eligible${suffix}`]=counts[realm].eligible;result.counts[`excluded${suffix}`]=counts[realm].excluded;}
    stage='record';const captureOutput=path.join(temporary,'capture.json');const request=path.join(temporary,'capture-request.json'),cookieFile=path.join(temporary,'cookies.json');await writeFile(request,JSON.stringify({root,cli,id:pin.id,output:captureOutput,cookies:cookieFile}));
    await run([process.execPath,fileURLToPath(import.meta.url),'--record-probe',request],root,300000);
    const captured=JSON.parse(await readFile(captureOutput,'utf8'));Object.assign(result.counts,{observations:captured.observations,candidates:captured.candidates});result.workflows=captured.workflows;result.stages.workload={...result.stages.record};
    const {parseDevExternal}=await import(pathToFileURL(path.join(installed,'dist/dev-contract.js')).href);
    const externalOperation=event=>event.kind==='call'&&event.operation.startsWith('external:')?[event.operation]:[];
    const {sortDevCandidates,devCaseExternals,devPassThrough}=await import(pathToFileURL(path.join(installed,'dist/dev-artifacts.js')).href);
    // Every case is replayed in its own process, once per mutant. The scripted
    // reviewer therefore accepts two cases per callable and realm and skips the
    // rest, in the order review presents them.
    const pendingDirectory=path.join(root,'.replaylock/observations/pending-v2'),accepting=new Map();
    const presented=sortDevCandidates(await Promise.all((await readdir(pendingDirectory)).filter(name=>name.endsWith('.json')).map(async name=>JSON.parse(await readFile(path.join(pendingDirectory,name),'utf8')))));
    const decisions=presented.map(candidate=>{const owner=`${candidate.environment} ${callableOf(candidate)}`;const count=(accepting.get(owner)??0)+1;accepting.set(owner,count);return count<=(AUTH_EDITS.some(edit=>edit.callable===callableOf(candidate))?AUTH_REVIEW_LIMIT:REVIEW_LIMIT)?'a':'s';});
    result.reviewLimit=REVIEW_LIMIT;
    let cookies;
    if(pin.authExternal){
      // Before review, while every candidate is still on disk; review only moves them.
      const values=JSON.parse(await readFile(cookieFile,'utf8'));await rm(cookieFile);
      const texts=await Promise.all((await filesUnder(path.join(root,'.replaylock'))).map(file=>readFile(file,'utf8')));
      cookies={valuesSearched:values.length,filesSearched:texts.length,valueMatches:texts.filter(text=>values.some(value=>text.includes(value)||text.includes(JSON.stringify(value).slice(1,-1)))).length,fieldMatches:texts.filter(text=>/"(?:key|name)":\s*"(?:set-)?(?:cookie|authorization)"|"(?:set-cookie|cookie|authorization)"\s*:/i.test(text)).length};
      assert.deepEqual([cookies.valueMatches,cookies.fieldMatches],[0,0],'COOKIE_RECORDED');
    }
    stage='review';await run([process.execPath,cli,'review'],root,60000,decisions.join('\n')+'\n');result.counts.accepted=(await readdir(path.join(root,'.replaylock/cases'))).length;
    const accepted=await Promise.all((await readdir(path.join(root,'.replaylock/cases'))).sort().map(async file=>JSON.parse(await readFile(path.join(root,'.replaylock/cases',file),'utf8'))));
    // Mid-navigation: a declared hook returned a form navigation that was not idle. A link navigation has no form data.
    const field=(event,name)=>event.kind==='return'&&event.value.kind==='record'?event.value.entries.find(entry=>entry.key===name)?.value:undefined;
    const pending=event=>['loading','submitting'].includes(field(event,'state')?.value)&&field(event,'formData')?.kind==='formData';
    result.externals={declared,cases:accepted.filter(artifact=>devCaseExternals(artifact).length).map(artifact=>({callable:callableOf(artifact),caseId:artifact.caseId,environment:artifact.environment,operations:artifact.trace.flatMap(externalOperation),pending:artifact.trace.some(pending),completion:artifact.completion,passThrough:devPassThrough(artifact)!==undefined}))};
    result.counts.passThrough=result.externals.cases.filter(entry=>entry.passThrough).length;
    // Native network during replay fails explicitly, while loopback serves Vitest.
    const guard=path.join(temporary,'offline.mjs');await writeFile(guard,`import http from 'node:http';import https from 'node:https';import net from 'node:net';const fail=()=>{throw Error('PILOT_OFFLINE_NETWORK')};globalThis.fetch=fail;https.request=fail;https.get=fail;const connect=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...args){const first=args[0];const host=typeof first==='object'?first.host:typeof args[1]==='string'?args[1]:undefined;if(host&&!['localhost','127.0.0.1','::1'].includes(host))fail();return connect.apply(this,args);};`);
    const replayEnv={NODE_OPTIONS:`--import=${guard}`};
    // From here on nothing can reach the database: its file is gone, and its module throws if anything loads it.
    const databaseFiles=pin.database?['','-journal','-wal','-shm'].map(suffix=>path.join(root,pin.database+suffix)):[];
    const databaseAbsent=()=>databaseFiles.every(file=>!existsSync(file));
    for(const file of databaseFiles)await rm(file,{force:true});
    if(pin.databaseModule)await writeFile(path.join(root,pin.databaseModule),"throw new Error('PILOT_DATABASE_LOADED');\nexport const prisma = undefined;\n");
    stage='offlineReplay';await run([process.execPath,cli,'verify'],root,600000,'',replayEnv);result.offline=true;result.counts.replayed=result.counts.accepted;
    const cases=await Promise.all((await readdir(path.join(root,'.replaylock/cases'))).map(async file=>JSON.parse(await readFile(path.join(root,'.replaylock/cases',file),'utf8'))));const module=path.join(root,cases[0].locator.module),before=await readFile(module,'utf8');await writeFile(module,'// Behavior-preserving pilot edit\n'+before);
    stage='refactorReplay';await run([process.execPath,cli,'verify'],root,600000,'',replayEnv);result.counts.refactorSurvived=result.counts.replayed;
    await writeFile(module,before);
    stage='regression';
    let regressed;
    for(const artifact of cases){
      if(artifact.completion.kind!=='return'||artifact.completion.value.kind==='undefined')continue;
      const file=path.join(root,artifact.locator.module),text=await readFile(file,'utf8'),changed=seedReturnRegression(text,artifact.locator,ts);
      if(changed){await writeFile(file,changed);regressed={file,text};break;}
    }
    if(!regressed)throw Error('NO_SUPPORTED_REGRESSION_EDIT');
    const changed=await observe([process.execPath,cli,'verify'],root,600000,'',replayEnv);assert.equal(changed.exitCode,1);assert.match(changed.output,/OUTPUT_MISMATCH/);result.stages.regression.status='passed';result.regressionCodes=['OUTPUT_MISMATCH'];result.counts.regressionsDetected=1;
    await writeFile(regressed.file,regressed.text);
    // Only the edited callable's cases run, so a detection is attributable to them.
    const caseDirectory=path.join(root,'.replaylock/cases'),allCases=path.join(temporary,'accepted-cases');await rename(caseDirectory,allCases);
    const keepOnly=async callable=>{
      await rm(caseDirectory,{recursive:true,force:true});await mkdir(caseDirectory);
      for(const artifact of cases)if(callableOf(artifact)===callable)await copyFile(path.join(allCases,`${artifact.caseId}.json`),path.join(caseDirectory,`${artifact.caseId}.json`));
    };
    // Verifies one edit of otherwise pristine source: the evidence and the mismatch codes it printed.
    const verifyEdit=async(file,pristine,edited)=>{
      await writeFile(file,edited);
      let evidence;
      try{evidence=await observe([process.execPath,cli,'verify'],root,600000,'',replayEnv);}finally{await writeFile(file,pristine);}
      return {evidence,codes:MISMATCH_CODES.filter(code=>new RegExp(`(?<![A-Z_])${code}`).test(evidence.output))};
    };
    if(pin.loader){
      stage='loaderEdits';await keepOnly(pin.loader);
      const file=path.join(root,pin.loader.split('#')[0]),pristine=await readFile(file,'utf8');
      const loaderCases=cases.filter(artifact=>callableOf(artifact)===pin.loader&&artifact.environment==='node').map(({caseId,completion,trace})=>({caseId,kind:completion.kind,localeRead:trace.some(event=>event.operation==='toLocaleDateString'),...(completion.value.kind==='response'?{status:completion.value.status}:{})}));
      const edits=[];
      for(const edit of LOADER_EDITS){
        const {evidence,codes}=await verifyEdit(file,pristine,editEpicLoader(pristine,edit));
        edits.push({id:edit.id,commandId:evidence.record.id,codes});
        if(evidence.exitCode!==(edit.code?1:0)||edit.code&&!codes.includes(edit.code))throw Object.assign(Error('LOADER_EDIT_UNEXPECTED'),{evidence:evidence.record});
      }
      assert.ok(databaseAbsent(),'PILOT_DATABASE_CREATED');
      result.loader={callable:pin.loader,cases:loaderCases,databaseAbsent:true,databaseModuleReplaced:true,edits};
      // The last pinned edit must pass, so its verify is the stage's evidence.
      result.stages.loaderEdits.status='passed';
    }
    if(pin.authExternal){
      stage='authEdits';
      const edits=[];
      for(const edit of AUTH_EDITS){
        await keepOnly(edit.callable);
        const file=path.join(root,edit.callable.split('#')[0]),pristine=await readFile(file,'utf8');
        const {evidence,codes}=await verifyEdit(file,pristine,editEpicLoader(pristine,edit));
        edits.push({id:edit.id,commandId:evidence.record.id,codes});
        if(evidence.exitCode!==(edit.code?1:0)||edit.code&&!codes.includes(edit.code))throw Object.assign(Error(`AUTH_EDIT_UNEXPECTED ${edit.id}`),{evidence:evidence.record});
      }
      // The login loader throws a Response only when requireAnonymous found a session.
      const signedInCases=cases.filter(artifact=>callableOf(artifact)===pin.signedIn&&artifact.completion.kind==='throw'&&artifact.completion.value.kind==='response').length;
      assert.ok(signedInCases>0,'NO_SIGNED_IN_CASE');
      result.auth={cookies,signedInCases,edits};
      result.stages.authEdits.status='passed';
    }
    // Mutation: each accepted callable's bounded logic mutants, applied one at a
    // time to otherwise pristine source. Detected means verify exited 1 with a
    // mismatch diagnostic; a mutant that breaks verify some other way fails the stage.
    stage='mutation';
    const grouped=new Map();
    for(const artifact of cases){const key=callableOf(artifact);grouped.set(key,{locator:artifact.locator,cases:(grouped.get(key)?.cases??0)+1});}
    result.mutation={limit:MUTANT_LIMIT,callables:[]};
    for(const [callable,{locator,cases:caseCount}] of [...grouped].sort(([a],[b])=>a.localeCompare(b))){
      const file=path.join(root,locator.module),pristine=await readFile(file,'utf8'),generated=generateLogicMutants(pristine,locator,ts,declared.map(declaration=>parseDevExternal(declaration).name));
      if(!generated)throw Error('MUTATION_TARGET_NOT_FOUND');
      await keepOnly(callable);
      const entry={callable,cases:caseCount,generated:generated.length,applied:0,detected:0,mutants:[]};
      for(const mutant of generated.slice(0,MUTANT_LIMIT)){
        const {evidence,codes:printed}=await verifyEdit(file,pristine,mutant.source);
        const detected=evidence.exitCode===1,codes=detected?printed:[];
        if(evidence.errorCode||evidence.signal||![0,1].includes(evidence.exitCode)||(detected&&!codes.length))throw Object.assign(Error(evidence.errorCode??'MUTANT_VERIFY_FAILED'),{evidence:evidence.record});
        entry.mutants.push({kind:mutant.kind,line:mutant.line,column:mutant.column,before:mutant.before,after:mutant.after,commandId:evidence.record.id,detected,codes});
        entry.applied++;if(detected)entry.detected++;
      }
      result.mutation.callables.push(entry);
    }
    if(!result.mutation.callables.some(entry=>entry.applied))throw Error('NO_MUTABLE_LOGIC');
    result.stages.mutation.status='passed';
    result.counts.mutantsApplied=result.mutation.callables.reduce((sum,entry)=>sum+entry.applied,0);result.counts.mutantsDetected=result.mutation.callables.reduce((sum,entry)=>sum+entry.detected,0);
    result.status='passed';
  }catch(error){
    if(stage==='record'){
      try {
        const probe=JSON.parse(await readFile(path.join(temporary,'capture.json'),'utf8'));
        result.workflows=probe.workflows;
        result.recordingProbe=probe;
        for(const key of ['observations','candidates'])if(probe[key]===0)result.counts[key]=0;
        if(/^[A-Z][A-Z_]+$/.test(probe.code??''))error.message=probe.code;
      }catch{}
    }
    // Validated evidence records mutation results for a passed stage alone.
    if(stage==='mutation')result.mutation=null;
    const last=result.commands.at(-1);result.stages[stage]={status:'failed',commandId:last?.id??null};const excerpt=last?.excerpt??'';const code=/NO_ELIGIBLE_TARGET/.test(excerpt)?'NO_ELIGIBLE_TARGET':/INSTRUMENTATION_UNSUPPORTED/.test(excerpt)?'INSTRUMENTATION_UNSUPPORTED':/PLUGIN_NOT_ACTIVE/.test(excerpt)?'PLUGIN_NOT_ACTIVE':error.message;
    result.blocker={stage,code,detail:`${error.message}\n${excerpt.slice(-1900)}`,commandId:last?.id??null,category:/ENOTFOUND|ECONN|ETIMEDOUT|network/i.test(excerpt)?'transport':stage==='install'||stage==='checkout'?'prerequisite':stage==='scan'||stage==='record'?'compatibility':'workflow'};
  }finally{
    if(result.source.packageJsonSha256){result.source.packageJsonAfterSha256=await fileDigest(path.join(root,'package.json'));result.source.lockfileAfterSha256=await fileDigest(path.join(root,pin.lockfile));}
    result.finishedAt=new Date().toISOString();result.durationMs=performance.now()-start;
    if(options.includes('--keep-workspace'))result.diagnosticWorkspace=temporary;
    else await rm(temporary,{recursive:true,force:true});
  }
  return result;
}
if(option('--record-probe'))await probeRecord(JSON.parse(await readFile(option('--record-probe'),'utf8')));
else if(option('--validate')){validatePilotReport(JSON.parse(await readFile(option('--validate'),'utf8')));console.log('PILOT EVIDENCE VALIDATED');}
else{
  const phase=option('--phase'),tarball=path.resolve(option('--tarball')??''),output=path.resolve(option('--output')??`docs/pilots/${phase}.json`),selected=option('--pilot')??'all';assert.ok(['baseline','final'].includes(phase),'--phase baseline|final is required');assert.match(process.versions.node,/^22\./);
  const tarballSha256=await fileDigest(tarball);const report={schemaVersion:PILOT_SCHEMA_VERSION,phase,generatedAt:new Date().toISOString(),runnerSha256:sha256(Buffer.concat(await Promise.all([fileURLToPath(import.meta.url),fileURLToPath(new URL('./pilot-dev-edit.mjs',import.meta.url))].map(file=>readFile(file))))),manifestSha256:await fileDigest(new URL('./pilot-dev-manifest.mjs',import.meta.url)),environment:{node:process.versions.node,platform:process.platform,arch:process.arch,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,locale:Intl.DateTimeFormat().resolvedOptions().locale},replaylock:{tarballSha256},pilots:[]};
  const cache=path.resolve('.unlazy/dev-usability/pilot-cache');await mkdir(cache,{recursive:true});
  for(const pin of PILOTS.filter(p=>selected==='all'||selected===p.id)){console.log(`Pilot ${phase}: ${pin.id} ${pin.revision}`);const result=await runPilot(pin,{tarball,tarballSha256,sourceCache:option('--source-cache')&&path.resolve(option('--source-cache')),npmCache:path.join(cache,'npm'),corepackCache:path.join(cache,'corepack')});report.pilots.push(result);console.log(`${pin.id}: ${result.status}${result.blocker?` at ${result.blocker.stage}: ${result.blocker.code}`:''}`);}
  await mkdir(path.dirname(output),{recursive:true});await writeFile(`${output}.partial`,JSON.stringify(report,null,2)+'\n');validatePilotReport(report,{requireBoth:selected==='all'});await writeFile(output,JSON.stringify(report,null,2)+'\n');await rm(`${output}.partial`,{force:true});console.log('PILOT EVIDENCE VALIDATED');
}
