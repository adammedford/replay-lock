/** Portable, deterministic program generation and behavioral oracle, shared by Node and Chromium. */
export const SETTLEMENTS = ['normal','reverse','interleaved'];
export function generatedProgram(seed) {
  let state=seed>>>0;
  const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state;};
  const constant=next()%17+1, variant=seed%8;
  const programs=[
    `function child(n){return n * ${constant} + Math.random();} export function main(n){return {items:[child(n),Date.now()],input:n};}`,
    `function combine(a,b,c){return [a,b,c];} export function main(n){return combine(Math.random(),Date.now(),Math.random()+n);}`,
    `export function main(n){return n % 3 ? Math.random()+${constant} : Date.now()-n;}`,
    `async function read(url){const response=await fetch(url);return await response.text();} export async function main(n){const [x,y]=await Promise.all([read('https://fixture.test/a'),read('https://fixture.test/b')]);return [x,y,n+${constant}];}`,
    `export async function main(n){try{const response=await fetch('https://fixture.test/reject');return await response.text();}catch(error){return {kind:'rejected',input:n};}}`,
    `export function main(n){function nested(x){return x+Math.random();}return nested(n)+nested(${constant});}`,
    `export function main(n){const x=Math.random();if(n%3)throw new Error('generated failure');return x+${constant};}`,
    `export function main(input){input[0]+=Math.random();return input[0]+${constant};}`,
  ];
  return {seed,variant,code:programs[variant],args:variant===7?[[seed]]:[seed],eligible:variant!==7};
}
/** Idiomatic programs: deterministic built-ins, tables, callbacks and initializers beside traced effects. */
export function generatedIdiomProgram(seed) {
  let state=seed>>>0;
  const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state;};
  const constant=next()%17+1;
  const programs=[
    [`export function main(n){const copy=JSON.parse(JSON.stringify({n,k:${constant}}));return [copy.n+copy.k,Object.keys(copy).length,Math.random()];}`,true],
    [`const T=Object.freeze({a:${constant},b:2});export function main(n){return T[n%2?'a':'b']*Math.random();}`,true],
    [`const boot=Date.now();export function main(n){return n+${constant}+Math.random();}`,true],
    [`const boot=Date.now();export function main(n){return n+(boot>0?${constant}:0);}`,false],
    [`export function main(n){return String(n*${constant}).split('').map(d=>Number(d)).reduce((a,b)=>a+b,0)+Math.random();}`,true],
    [`export function main(n){const counts={};[n%3,${constant}%3,n%3].forEach(k=>{counts[k]=(counts[k]??0)+1;});return [counts,[...[n,${constant},1]].sort((a,b)=>a-b),Date.now()];}`,true],
    [`export function main(n){return [1,2,3].map(x=>{const r=Math.random();if(x===2&&n%2===1)throw new RangeError('stop');return x+r;});}`,true],
    [`export function main(n){return [n,${constant}].map(x=>x+Math.random());}`,true],
    [`export function main(n){return [n,${constant},3].sort(()=>Math.random()-0.5);}`,true],
  ];
  const variant=seed%programs.length;
  const [code,eligible]=programs[variant];
  return {seed,variant,code,args:[seed],eligible};
}
function assert(condition, message) {if(!condition)throw new Error(message);}
const same=(a,b,label)=>assert(JSON.stringify(a)===JSON.stringify(b),`${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const completion=async fn=>{try{return {kind:'return',value:await fn()};}catch(error){return {kind:'throw',value:{name:error.name,message:error.message}};}};
function controlled(seed,schedule,offline=false){
  const saved={random:Math.random,now:Date.now,fetch:globalThis.fetch,text:Response.prototype.text};
  let randomState=seed>>>0, fetchIndex=0;
  const log=[],pending=[];
  let scheduled=false;
  const forbidden=()=>{throw new Error('NATIVE_EFFECT_DURING_REPLAY');};
  Math.random=offline?forbidden:()=>{randomState=(Math.imul(randomState,1664525)+1013904223)>>>0;log.push('random');return randomState/4294967296;};
  Date.now=offline?forbidden:()=>{log.push('time');return 1700000000000+seed;};
  globalThis.fetch=offline?forbidden:url=>{
    const index=fetchIndex++;log.push(`fetch:${index}:${url}`);
    const promise=new Promise((resolve,reject)=>pending.push(()=>{log.push(`settled:${index}`);String(url).endsWith('/reject')?reject(new TypeError('synthetic rejection')):resolve(new Response(`body-${seed}-${index}`));}));
    if(!scheduled){scheduled=true;queueMicrotask(()=>{scheduled=false;const jobs=pending.splice(0);if(schedule==='reverse')jobs.reverse();if(schedule==='interleaved'){jobs.filter((_,i)=>i%2).forEach(run=>run());queueMicrotask(()=>jobs.filter((_,i)=>!(i%2)).forEach(run=>run()));}else jobs.forEach(run=>run());});}
    return promise;
  };
  Response.prototype.text=offline?forbidden:function(){log.push('body');return saved.text.call(this);};
  return {log,restore(){Math.random=saved.random;Date.now=saved.now;globalThis.fetch=saved.fetch;Response.prototype.text=saved.text;}};
}
export async function evaluatePrograms(programs,api,load){
  let executed=0,replayed=0,excluded=0,throws=0;
  for(const program of programs)for(const schedule of SETTLEMENTS){
    const original=await load(program.code),instrumented=await load(program.instrumented);
    const run=async(module,record)=>{
      const observations=[],blocks=[],args=structuredClone(program.args),native=controlled(program.seed,schedule);
      api.configureDevRuntime(record?{onObservation:o=>observations.push(o),onBlock:b=>blocks.push(b)}:undefined);
      try{return {completion:await completion(()=>module.main(...args)),args,log:native.log,observations,blocks};}
      finally{native.restore();api.configureDevRuntime(undefined);}
    };
    try{
      const baseline=await run(original,false),captured=await run(instrumented,true);executed++;if(baseline.completion.kind==='throw')throws++;
      same(captured.completion,baseline.completion,'completion');same(captured.args,baseline.args,'mutation');same(captured.log,baseline.log,'evaluation order / native effect count');
      if(!program.eligible){assert(program.diagnostics.length>0,'unsafe program lacked diagnostic');assert(captured.observations.length===0,'excluded mutation was recorded');excluded++;continue;}
      same(captured.blocks,[],'unexpected capture blocks');
      const observation=captured.observations.find(o=>o.locator.namePath.join('.')==='main');assert(observation,'missing main observation');
      const native=controlled(program.seed,schedule,true);
      try{const actual=await api.replayDevTrace(observation.trace,()=>completion(()=>instrumented.main(...structuredClone(program.args))));same(actual,baseline.completion,'offline completion');assert(native.log.length===0,'native reads during replay');replayed++;}
      finally{native.restore();}
    }catch(error){throw new Error(`CONFORMANCE_FAILURE seed=${program.seed} schedule=${schedule} variant=${program.variant}: ${error.message}`,{cause:error});}
  }
  return {executed,replayed,excluded,throws};
}
/** A loader-shaped call: bound parameters, a lazy query, a locale read, and a returned record or a thrown Response. */
export async function evaluateLoader(api){
  const metadata={locator:{module:'loader.js',kind:'export',namePath:['loader']},environment:typeof process==='undefined'?'browser':'node',generation:'loader',sourceGraphDigest:'a'.repeat(64)};
  const created=new Date(1700000000000),observations=[],blocks=[];let started=0;
  const query=id=>({then(resolve){started++;return Promise.resolve(id==='known'?{created,id}:null).then(resolve);}});
  const loader=(frame,{params},live)=>(async()=>{
    const user=await api.devEffect(frame,'external:db#find',[params.id],live?()=>query(params.id):()=>{throw new Error('NATIVE_EFFECT_DURING_REPLAY');},true);
    api.devTrusted(frame,'ensure#ensure',[user,'missing'],()=>{if(!user)throw new Response('missing',{status:404});});
    return {user,joined:api.devEffect(frame,'toLocaleDateString',[user.created],live?()=>user.created.toLocaleDateString():()=>{throw new Error('NATIVE_EFFECT_DURING_REPLAY');})};
  })();
  const settle=async promise=>{try{return {kind:'return',value:await promise};}catch(error){if(!(error instanceof Response))throw error;return {kind:'throw',value:[error.status,await error.text()]};}};
  api.configureDevRuntime({onObservation:o=>observations.push(o),onBlock:b=>blocks.push(b.code)});
  try{
    for(const id of ['known','unknown']){
      const args=[{params:{id},request:new Request('https://fixture.test/')}];
      const live=await settle(api.observeDevCall(metadata,args,frame=>loader(frame,args[0],true),true,{bindings:[['params']]}));
      await api.flushDevRuntime();api.configureDevRuntime({onObservation:o=>observations.push(o),onBlock:b=>blocks.push(b.code)});
      same(blocks,[],'loader capture blocks');
      const observation=observations.at(-1);same(observation.arguments.items[0].kind,'bound','loader arguments');same(observation.completion.kind,live.kind,'loader completion');
      if(id==='unknown')same([observation.completion.value.kind,observation.completion.value.status,observation.completion.value.body],['response',404,'missing'],'recorded Response');
      same(await settle(api.replayDevTrace(observation.trace,frame=>loader(frame,{params:{id}},false))),live,'offline loader');
    }
    same([started,observations.length],[2,2],'loader query count');
    return {captured:2,queriesStarted:started};
  }finally{api.configureDevRuntime(undefined);}
}
/** A request passed by reference, a withheld result passed on, and a declared redirect without a body. */
export async function evaluateRequests(api){
  const metadata={locator:{module:'request.js',kind:'export',namePath:['request']},environment:typeof process==='undefined'?'browser':'node',generation:'request',sourceGraphDigest:'a'.repeat(64)};
  const observations=[],blocks=[],offline=()=>{throw new Error('NATIVE_EFFECT_DURING_REPLAY');};
  class Query{#term;constructor(term){this.#term=term;}rows(){return [this.#term];}}
  const search=(frame,request,live)=>{
    const term=new URL(request.url).searchParams.get('q');
    if(term==='')return api.devEffect(frame,'external:router#redirect',['/all'],live?()=>new Response(null,{status:302,headers:{location:'/all'}}):offline);
    const args=[request,api.devHeld(frame,'external:sql#find',[term],live?()=>new Query(term):offline)];
    return api.devEffect(frame,'external:db#run',args,live?()=>{const [passed,query]=api.devRelease(args);assert(passed===request,'the request itself is passed on');return query.rows();}:offline);
  };
  const plain=value=>value instanceof Response?[value.status,value.headers.get('location')]:value;
  api.configureDevRuntime({onObservation:o=>observations.push(o),onBlock:b=>blocks.push(b.code)});
  try{
    for(const url of ['https://fixture.test/?q=a','https://fixture.test/?q=']){
      const request=new Request(url,{headers:{'x-private':'private-value'}});
      const live=api.observeDevCall(metadata,[request],frame=>search(frame,request,true));
      const {arguments:args,trace}=observations.at(-1)??{};same(blocks,[],'request capture blocks');
      same(args.items,[{kind:'request',url,method:'GET'}],'recorded request');assert(!JSON.stringify(observations).includes('private'),'a header was recorded');
      const [restored]=api.replayDevArguments(args);
      same(plain(await api.replayDevTrace(trace,frame=>search(frame,restored,false),{},[restored])),plain(live),'offline request');
      let code;try{await api.replayDevTrace([],()=>{try{return restored.headers;}catch{return null;}},{},[restored]);}catch(error){code=error.code;}
      same(code,'REQUEST_NOT_RECORDED','unrecorded read');
    }
    return {captured:observations.length};
  }finally{api.configureDevRuntime(undefined);}
}
export async function evaluateFaults(api){
  const metadata={locator:{module:'faults.js',kind:'export',namePath:['main']},environment:typeof process==='undefined'?'browser':'node',generation:'faults',sourceGraphDigest:'a'.repeat(64)};
  let native=0;const blocks=[],observations=[];
  const run=()=>api.observeDevCall(metadata,[],frame=>api.devEffect(frame,'Math.random',[],()=>++native));
  try{
    api.configureDevRuntime({onActivity(){throw new Error('observer');},onObservation(){throw new Error('sink');},onBlock:b=>blocks.push(b.code)});
    assert(run()===1&&native===1,'observer changed completion');assert(blocks.includes('STORAGE_FAILURE'),'sink failure not diagnosed');
    blocks.length=0;api.configureDevRuntime({onObservation:o=>observations.push(o),onBlock:b=>blocks.push(b.code)});
    let finish;const pending=new Promise(r=>finish=r);const calls=[];
    for(let i=0;i<1001;i++)calls.push(api.observeDevCall(metadata,[],()=>pending,true));
    assert(blocks.includes('PENDING_LIMIT'),'capacity was not bounded');finish(4);same(await Promise.all(calls),Array(1001).fill(4),'capacity changed application promises');assert(observations.length===1000,'capacity did not bound observations');
    api.configureDevRuntime(undefined);blocks.length=0;observations.length=0;
    api.configureDevRuntime({onObservation:o=>observations.push(o),onBlock:b=>blocks.push(b.code)});
    let settle;const detached=new Promise(r=>settle=r);
    assert(api.observeDevCall(metadata,[],frame=>{api.devEffect(frame,'fs.readFile',[],()=>detached);return 9;})===9,'detached completion changed');
    assert(blocks.includes('INCOMPLETE_OBSERVATION'),'detached work was captured');settle('done');await detached;await Promise.resolve();assert(observations.length===0,'incomplete observation escaped');
    blocks.length=0;const stringify=JSON.stringify;JSON.stringify=(...args)=>stringify(...args);
    try{
      assert(api.observeDevCall(metadata,[],()=>5)===5,'guard changed completion');assert(blocks.includes('INTRINSIC_MODIFIED')&&observations.length===0,'replaced built-in was captured');
      let rejected=false;try{await api.replayDevTrace([],()=>1);}catch(error){rejected=/INTRINSIC_MODIFIED/.test(error.message);}assert(rejected,'replay ran with a replaced built-in');
    }finally{JSON.stringify=stringify;}
    return {observerFailures:true,capacity:1001,detachedRejected:true,intrinsicsGuarded:true};
  }finally{api.configureDevRuntime(undefined);}
}
