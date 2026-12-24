import assert from 'node:assert/strict';
import test from 'node:test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture, put, command, digest } from '../helpers/dev-fixture.mjs';
import { createDevCandidate, toDevCase, devArtifactJson } from '../../dist/dev-artifacts.js';
import { encodeDevCompletion, encodeDevValue, validateDevArguments, validateDevCompletion, validateDevValue } from '../../dist/dev-values.js';
import { configureDevRuntime, devEffect, flushDevRuntime, replayDevTrace, runtimeProfile } from '../../dist/dev-runtime.js';
import { transformDevSource } from '../../dist/dev-transform.js';
import { analyzeDevProject } from '../../dist/dev-analysis.js';
import { resolveDevOptions } from '../../dist/dev-options.js';

const runtimeImport = new URL('../../dist/dev-runtime.js', import.meta.url).href;
/** A lazy query client, as database libraries provide: the query starts when `then` is called. */
const database = `
  export const log = [];
  const users = { kody: { id: 1, username: 'kody', createdAt: new Date('2024-03-05T12:00:00Z') } };
  const lazy = (run) => ({ then(resolve, reject) { log.push('started'); return Promise.resolve().then(run).then(resolve, reject); } });
  export const db = { user: {
    findFirst(query) { return lazy(() => users[query.where.username] ?? null); },
    refuse(message) { return lazy(() => { throw new TypeError(message); }); },
    custom() { return lazy(() => { throw new (class QueryError extends Error {})('x'); }); },
  } };
`;
const invariant = `
  export function ensure(condition, message, init) { if (!condition) throw new Response(typeof message === 'function' ? message() : message, { status: 400, ...init }); }
  export function shared(value) { return typeof value === 'function' ? value() : value; }
  const settings = { size: 1, tags: [] };
  export function defaults() { return settings; }
  export function stamp() { return Date.now(); }
`;
const files = {
  'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/ensure': { version: '1.2.0' }, 'node_modules/db': { version: '1.0.0' } } }),
  'node_modules/db/package.json': '{"name":"db","version":"1.0.0","type":"module","exports":"./index.js"}',
  'node_modules/db/index.js': database,
  'node_modules/ensure/package.json': '{"name":"ensure","version":"1.2.0","type":"module","exports":"./index.js"}',
  'node_modules/ensure/index.js': invariant,
};
const trust = (versions = '^1.0.0', names = ['ensure', 'shared', 'defaults', 'stamp']) => [{ package: 'ensure', exports: names.map(name => ({ export: name, versions })) }];
const configuration = { effects: { external: ['db#db'] }, trustedPackages: trust() };
const loader = `import { db } from 'db'
import { ensure } from 'ensure'
export async function target({ params }) {
  const user = await db.user.findFirst({ where: { username: params.username } })
  ensure(user, 'User not found', { status: 404 })
  return { user, joined: user.createdAt.toLocaleDateString() }
}`;
const request = username => ({ params: { username }, request: new Request('http://localhost/'), context: { get() {} } });

function transform(root, source, options = configuration) {
  return transformDevSource({ root, id: path.join(root, 'src/target.js'), code: source, environment: 'node', generation: 'test', options: resolveDevOptions(options), runtimeImport });
}
const refusal = (result) => result.diagnostics.find(item => item.locator?.namePath[0] === 'target')?.code;
let outputs = 0;
/** Runs one live call of the transformed module in this process. */
async function record(root, source, args, options = configuration) {
  await put(root, 'src/target.js', source);
  const transformed = transform(root, source, options);
  assert.ok(transformed.targets.some(item => item.locator.namePath[0] === 'target'), JSON.stringify(transformed.diagnostics));
  const file = path.join(root, 'src', `recorded-${outputs++}.mjs`);
  await writeFile(file, transformed.code);
  const module = await import(pathToFileURL(file).href);
  const observations = [], blocks = [];
  configureDevRuntime({ onObservation: value => observations.push(value), onBlock: value => blocks.push(value.code ?? value) });
  let result, thrown;
  try { result = await module.target(...args); } catch (error) { thrown = error; }
  await flushDevRuntime(); configureDevRuntime(undefined);
  await rm(file);
  return { observation: observations.find(item => item.locator.namePath[0] === 'target'), blocks: JSON.stringify(blocks), result, thrown };
}
async function saved(root, observation, options = configuration) {
  assert.ok(observation);
  const { locator, arguments: args, trace, completion } = observation;
  const artifact = toDevCase(createDevCandidate({ locator, sourceGraphDigest: digest, generation: 'test', environment: 'node', arguments: args, trace, completion }, digest, runtimeProfile('node')));
  await put(root, `.replaylock/cases/${artifact.caseId}.json`, devArtifactJson(artifact));
  await put(root, 'replaylock.config.js', `export default ${JSON.stringify(options)};`);
  return artifact;
}
/** Verifies the saved cases against one edit of the source. */
async function verify(root, source, status, pattern) {
  await put(root, 'src/target.js', source);
  const result = await command(root, ['verify']);
  assert.equal(result.status, status, result.output);
  if (pattern) assert.match(result.output, pattern);
}
function edit(source, from, to) { assert.ok(source.includes(from)); return source.replace(from, to); }

test('a database-backed loader records a found and a missing user, and replays without its database', { timeout: 240000 }, async t => {
  const root = await fixture(t, files);
  const found = await record(root, loader, [request('kody')]);
  assert.equal(found.blocks, '[]');
  assert.deepEqual(found.observation.trace.map(event => event.operation ?? `${event.kind}:${event.settled ?? 'now'}`), ['external:db#db.user.findFirst', 'return:lazy', 'toLocaleDateString', 'return:now']);
  assert.deepEqual(found.observation.arguments.items[0].kind, 'bound');
  assert.deepEqual(found.observation.arguments.items[0].entries.map(entry => entry.key), ['params']);
  const missing = await record(root, loader, [request('nobody')]);
  assert.equal(missing.blocks, '[]');
  assert.equal(missing.thrown.status, 404);
  assert.equal(await missing.thrown.text(), 'User not found');
  assert.equal(missing.observation.completion.kind, 'throw');
  assert.deepEqual({ ...missing.observation.completion.value, headers: [] }, { kind: 'response', status: 404, statusText: '', headers: [], body: 'User not found' });
  await saved(root, found.observation); await saved(root, missing.observation);
  await put(root, 'node_modules/db/index.js', `throw new Error('the database was loaded');`);
  await verify(root, loader, 0);
  await verify(root, edit(loader, 'return { user, joined: user.createdAt.toLocaleDateString() }', 'const created = user.createdAt; const joined = created.toLocaleDateString(); return { joined, user };'), 0);
  await verify(root, edit(loader, 'username: params.username', 'id: params.username'), 1, /TRACE_MISMATCH/);
  await verify(root, edit(loader, 'return { user, joined', 'return { joined'), 1, /OUTPUT_MISMATCH/);
  await verify(root, edit(loader, 'status: 404', 'status: 410'), 1, /OUTPUT_MISMATCH.*\$\.value\.status.*404.*410/);
  await verify(root, edit(loader, "ensure(user, 'User not found', { status: 404 })", 'if (!user) return null'), 1, /OUTPUT_MISMATCH/);
  await put(root, 'node_modules/ensure/package.json', files['node_modules/ensure/package.json'].replace('1.2.0', '1.3.0'));
  await verify(root, loader, 2, /REPLAY_SAFETY_REGRESSION/);
  await put(root, 'node_modules/ensure/package.json', files['node_modules/ensure/package.json']);
  // Reading a property the recording left out is not a pass.
  await verify(root, edit(loader, '{ params }', '{ params, request }'), 2, /ARGUMENT_NOT_RECORDED.*arguments\[0\]\.request/);
  await verify(root, edit(edit(loader, '{ params }', 'args'), 'params.username', 'args.params.username'), 2, /ARGUMENT_NOT_RECORDED.*all of arguments\[0\]/);
});

test('a rest pattern, a plain parameter and an exact match record the whole argument', async t => {
  const root = await fixture(t, files);
  const whole = async (parameter, argument) => (await record(root, `export function target(${parameter}) { return 1; }`, [argument])).observation?.arguments.items[0];
  for (const parameter of ['{ a, ...rest }', 'options', '{ a, b }']) assert.deepEqual((await whole(parameter, { a: 1, b: 2 })).kind, 'record', parameter);
  assert.equal(await whole('{ a, ...rest }', { a: 1, b() {} }), undefined);
  assert.deepEqual(await whole('{ a }', { a: 1, b() {} }), { kind: 'bound', entries: [{ key: 'a', value: { kind: 'number', value: 1 } }] });
  const absent = await whole('{ a = 5 }', { b: 2 });
  assert.deepEqual(absent, { kind: 'bound', entries: [{ key: 'a', value: { kind: 'undefined' } }] });
  let read = 0;
  assert.equal(await whole('{ a }', { get a() { read++; return 1; }, b: 2 }), undefined);
  assert.equal(read, 1, 'only the application reads an accessor');
  const mutated = await record(root, 'export function target({ a }) { a.push(1); return a.length; }', [{ a: [], b() {} }]).catch(() => undefined);
  assert.equal(mutated?.observation, undefined);
  assert.throws(() => validateDevValue({ kind: 'bound', entries: [] }), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevArguments({ kind: 'array', items: [{ kind: 'array', items: [{ kind: 'bound', entries: [] }] }] }), /UNSUPPORTED_VALUE/);
});

test('trust applies only to the installed version the lockfile pins', async t => {
  const root = await fixture(t, files);
  await put(root, 'src/target.js', loader);
  const attempt = options => refusal(transform(root, loader, { ...configuration, ...options }));
  assert.equal(attempt({}), undefined);
  const untrusted = attempt({ trustedPackages: [] });
  assert.ok(untrusted, 'the export is not analyzable without trust');
  assert.equal(attempt({ trustedPackages: trust('^2.0.0') }), untrusted);
  assert.equal(attempt({ trustedPackages: trust('^1.0.0', ['shared']) }), untrusted);
  await put(root, 'node_modules/ensure/package.json', '{"name":"ensure","version":"1.3.0","type":"module","exports":"./index.js"}');
  assert.equal(attempt({}), untrusted, 'the installed files are not the locked version');
  await put(root, 'node_modules/ensure/package.json', files['node_modules/ensure/package.json']);
  await put(root, 'yarn.lock', '');
  assert.equal(attempt({}), untrusted, 'two lockfiles do not agree on one version');
  await rm(path.join(root, 'yarn.lock'));
  await rm(path.join(root, 'package-lock.json'));
  assert.equal(attempt({}), untrusted, 'no lockfile');
});

test('trust never covers effects analysis identifies, values that are not data, or a declared call', async t => {
  const root = await fixture(t, files);
  const refused = async (source, options) => { await put(root, 'src/target.js', source); return refusal(transform(root, source, options)); };
  assert.equal(await refused(`import { stamp } from 'ensure';\nexport function target() { return stamp(); }`), 'CLOCK_ACCESS');
  assert.equal(await refused(`import { shared } from 'ensure';\nexport function target() { const run = shared; return run(1); }`), 'FUNCTION_VALUE');
  await put(root, 'node_modules/ensure/index.js', `import { db } from 'db';\n${invariant}\nexport const users = () => db;`);
  assert.equal(await refused(loader), 'UNINSTRUMENTED_EFFECT');
  await put(root, 'node_modules/ensure/index.js', invariant);
  const source = `import { shared } from 'ensure';\nexport function target(value) { return shared(value); }`;
  const { observation } = await record(root, source, [3]);
  assert.deepEqual(observation.trace, [], 'a trusted call runs for real and is not a recorded input');
  // The package shares this object, so a write would leak into later calls; an alias hides it from analysis.
  const wrote = await record(root, `import { defaults } from 'ensure';\nexport function target() { const value = defaults(); value.size = 2; return 1; }`, []);
  assert.equal(wrote.observation, undefined); assert.match(wrote.blocks, /MUTATED_INPUT/);
  const promised = await record(root, `import { shared } from 'ensure';\nexport function target() { return shared(() => Promise.resolve(1)) ? 1 : 2; }`, []).catch(() => undefined);
  assert.equal(promised?.observation, undefined);
});

test('locale reads replay their recorded result and accept only a Date', { timeout: 120000 }, async t => {
  const root = await fixture(t, files);
  const source = `export function target(at) { return 'Joined ' + at.toLocaleDateString('de-DE', { timeZone: 'UTC' }); }`;
  const { observation, blocks } = await record(root, source, [new Date('2024-03-05T12:00:00Z')]);
  assert.equal(blocks, '[]');
  // A result no locale produces proves that replay does not compute it again.
  observation.trace[1].value.value = 'RECORDED'; observation.completion.value.value = 'Joined RECORDED';
  await saved(root, observation);
  await verify(root, source, 0);
  await verify(root, edit(source, 'de-DE', 'en-US'), 1, /TRACE_MISMATCH/);
  for (const receiver of [1234.5, ['a'], 'text']) {
    const other = await record(root, 'export function target(at) { return at.toLocaleString(); }', [receiver]);
    assert.equal(other.observation, undefined); assert.match(other.blocks, /UNSUPPORTED_VALUE/); assert.equal(other.result, receiver.toLocaleString());
  }
  const compare = 'export function target(a, b) { return a.localeCompare(b).toLocaleString(); }';
  await put(root, 'src/target.js', compare);
  assert.ok(refusal(transform(root, compare)), 'tracing one locale call does not cover another in its receiver');
});

test('a promise-like result starts once, and its rejection replays', { timeout: 120000 }, async t => {
  const root = await fixture(t, files);
  const { log } = await import(pathToFileURL(path.join(root, 'node_modules/db/index.js')).href);
  const source = `import { db } from 'db';\nexport async function target(message) { try { await db.user.refuse(message); return 'ok'; } catch (error) { return error.name + ': ' + error.message; } }`;
  const { observation, result } = await record(root, source, ['offline']);
  assert.equal(result, 'TypeError: offline');
  assert.deepEqual(log, ['started']);
  assert.deepEqual([observation.trace[1].kind, observation.trace[1].settled], ['throw', 'lazy']);
  await saved(root, observation);
  await put(root, 'node_modules/db/index.js', `throw new Error('the database was loaded');`);
  await verify(root, source, 0);
  await verify(root, edit(source, 'await db', 'db'), 1, /TRACE_MISMATCH/);
  await put(root, 'node_modules/db/index.js', database);
  const custom = await record(root, `import { db } from 'db';\nexport async function target() { return await db.user.custom(); }`, []);
  assert.equal(custom.observation, undefined); assert.match(custom.blocks, /UNSUPPORTED_VALUE/); assert.equal(custom.thrown.message, 'x');
});

test('a synchronous read between parallel declared calls does not stall replay', { timeout: 20000 }, async () => {
  const value = encodeDevValue, none = value([]);
  const trace = [
    { kind: 'call', id: 0, operation: 'external:a#one', arguments: none }, { kind: 'call', id: 1, operation: 'external:a#two', arguments: none },
    { kind: 'return', id: 0, value: value(1), settled: true }, { kind: 'call', id: 2, operation: 'Date.now', arguments: none },
    { kind: 'return', id: 2, value: value(5) }, { kind: 'return', id: 1, value: value(2), settled: true },
  ];
  const offline = () => assert.fail('native call');
  const result = await replayDevTrace(trace, async frame => Promise.all([
    (async () => { const one = await devEffect(frame, 'external:a#one', [], offline, true); return one + devEffect(frame, 'Date.now', [], offline); })(),
    (async () => devEffect(frame, 'external:a#two', [], offline, true))(),
  ]));
  assert.deepEqual(result, [6, 2]);
});

test('a whole Response is recorded as a completion only when it can be compared', async () => {
  const seal = async (body, init) => encodeDevCompletion(new Response(body, init));
  const json = await seal('{"a":1}', { status: 201, headers: { 'Content-Type': 'application/json' } });
  assert.deepEqual(json, { kind: 'response', status: 201, statusText: '', headers: [{ name: 'content-type', value: 'application/json' }], body: '{"a":1}' });
  assert.deepEqual(validateDevCompletion(json), json);
  assert.equal((await seal(null, { status: 204 })).body, null);
  const live = new Response('kept'); await encodeDevCompletion(live); assert.equal(await live.text(), 'kept');
  const rejects = (run, code) => assert.rejects(async () => run(), code);
  await rejects(() => seal('x', { headers: { 'Set-Cookie': 'a=b' } }), /SENSITIVE_VALUE/);
  await rejects(() => seal(null, { status: 302, headers: { Location: '/cb?code=abc' } }), /SENSITIVE_VALUE/);
  await rejects(() => seal('{"password":"x"}'), /SENSITIVE_VALUE/);
  await rejects(() => seal(new Uint8Array([255, 254, 0])), /UNSUPPORTED_VALUE/);
  await rejects(() => seal('x'.repeat(300 * 1024)), /OVERSIZED_OBSERVATION/);
  await rejects(() => seal(new ReadableStream({})), /UNSUPPORTED_VALUE/);
  await rejects(() => encodeDevCompletion(Response.error()), /UNSUPPORTED_VALUE/);
  const used = new Response('x'); await used.text();
  await rejects(() => encodeDevCompletion(used), /UNSUPPORTED_VALUE/);
  await rejects(() => encodeDevCompletion({ nested: new Response('x') }), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevValue(json), /UNSUPPORTED_VALUE/);
  assert.throws(() => encodeDevValue('$2b$10$' + 'a'.repeat(53)), /SENSITIVE_VALUE/);
});

test('rewritten calls stay separate from the code around them', { timeout: 60000 }, async t => {
  const root = await fixture(t, files);
  // Without semicolons a statement ends only because the next line cannot continue it.
  const source = `import { ensure } from 'ensure'
import { db } from 'db'
function note(list) { return list.length }
export async function target(items) {
  const first = items[0]
  ensure(first, 'none')
  const count = note(items)
  note(items)
  const at = Date.now()
  Date.now()
  const user = await db.user.findFirst({ where: { username: first } })
  note(items)
  if(at)return(note)(items) + count + user.id
  return[at].length
}`;
  const { observation, blocks, thrown } = await record(root, source, [['kody', 'b']]);
  assert.equal(thrown, undefined); assert.equal(blocks, '[]');
  assert.deepEqual(observation.completion.value, { kind: 'number', value: 5 });
  await saved(root, observation);
  await verify(root, source, 0);
});

test('trust is refused when the package can reach a declared external by any import form', async t => {
  const root = await fixture(t, files);
  await put(root, 'node_modules/ensure/bare', `module.exports = require('db');`);
  await put(root, 'node_modules/mid/package.json', '{"name":"mid","version":"1.0.0","exports":{"import":"./e.mjs","require":"./i.cjs"}}');
  await put(root, 'node_modules/mid/e.mjs', 'export const db = null;');
  await put(root, 'node_modules/mid/i.cjs', `module.exports = require('db');`);
  const uses = 'export function ensure(x) { return db.user.findFirst(x); }';
  await put(root, 'src/target.js', loader);
  const cjs = (load) => `exports.ensure = (x) => { ${load}; return db.user.findFirst(x); };`;
  for (const [name, entry, client] of [
    ['aliased require', cjs(`const load = require; const { db } = load('db')`), ''],
    ['indirect require', cjs(`const { db } = (0, require)('db')`), ''],
    ['computed require', cjs(`const { db } = require('d' + 'b')`), ''],
    ['require of an extensionless file', cjs(`const { db } = require('./bare')`), ''],
    ['require condition', cjs(`const { db } = require('mid')`), ''],
    ['createRequire', `import { createRequire } from 'node:module'; export function ensure(x) { return createRequire(import.meta.url)('db').db.user.findFirst(x); }`, ''],
    ['computed import', `export async function ensure(x) { return (await import('d' + 'b')).db.user.findFirst(x); }`, ''],
    ['re-export', `import { db } from './client.js'; ${uses}`, `export { db } from 'db';`],
    ['star re-export', `import { db } from './client.js'; ${uses}`, `export * from 'db';`],
    ['require', `const { db } = require('./client.js'); exports.ensure = (x) => db.user.findFirst(x);`, `module.exports = require('db');`],
    ['dynamic import', `export async function ensure(x) { const { db } = await import('db'); return db.user.findFirst(x); }`, ''],
  ]) {
    await put(root, 'node_modules/ensure/package.json', JSON.stringify({ name: 'ensure', version: '1.2.0', type: /exports\./.test(entry) ? 'commonjs' : 'module', exports: './index.js' }));
    await put(root, 'node_modules/ensure/index.js', entry);
    await put(root, 'node_modules/ensure/client.js', client);
    const result = transform(root, loader);
    assert.ok(result.diagnostics.some(item => item.locator?.namePath[0] === 'target' && item.code === 'UNINSTRUMENTED_EFFECT'), name);
  }
  // Ordinary CommonJS stays trusted.
  await put(root, 'node_modules/ensure/package.json', JSON.stringify({ name: 'ensure', version: '1.2.0', type: 'commonjs', exports: './index.js' }));
  await put(root, 'node_modules/ensure/client.js', 'module.exports = { check: Boolean };');
  await put(root, 'node_modules/ensure/index.js', `const { check } = require('./client.js'); exports.ensure = (x) => check(x);`);
  assert.equal(refusal(transform(root, loader)), undefined);
});

test('an effect in the initializer of a trusted export still counts', async t => {
  const root = await fixture(t, files);
  await put(root, 'node_modules/ensure/index.js', `const make = (n) => (x) => x + (n > 0 ? 1 : 0);\nexport const shared = make(Date.now());`);
  await put(root, 'src/barrel.js', `export { shared } from 'ensure';`);
  await put(root, 'src/star.js', `export * from './barrel.js';`);
  for (const [source, name] of [[`import { shared } from 'ensure';`, 'shared'], [`import * as all from 'ensure';`, 'all.shared'], [`import * as all from './barrel.js';`, 'all.shared'], [`import * as all from './star.js';`, 'all.shared']]) {
    const target = `${source}\nexport function target(x) { return ${name}(x); }`;
    await put(root, 'src/target.js', target);
    assert.equal(refusal(transform(root, target)), 'EFFECTFUL_INITIALIZATION', name);
  }
});

test('shorthand properties do not hide undeclared names', async t => {
  const root = await fixture(t, files);
  for (const [name, code] of [['arguments', 'UNSUPPORTED_CALLABLE'], ['process', 'AMBIENT_STATE'], ['FLAG', 'UNKNOWN_REFERENCE']]) {
    const source = `export function target({ a }) { const all = { ${name} }; return all.${name} ? a : 0; }`;
    await put(root, 'src/target.js', source);
    assert.ok(transform(root, source).diagnostics.some(item => item.code === code), name);
  }
});

test('recording never reads a stream the application made', async () => {
  let pulls = 0;
  await assert.rejects(async () => encodeDevCompletion(new Response(new ReadableStream({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(1)); } }))), /UNSUPPORTED_VALUE/);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(pulls <= 1, `${pulls} chunks were pulled`);
  // The application's own byte stream cannot be told apart from data, only bounded.
  let chunks = 0;
  const bytes = new ReadableStream({ type: 'bytes', pull(controller) { chunks++; controller.enqueue(new Uint8Array(1)); } });
  await assert.rejects(async () => encodeDevCompletion(new Response(bytes)), /OVERSIZED_OBSERVATION/);
  assert.ok(chunks <= 6, `${chunks} chunks were pulled`);
  const large = 'x'.repeat(200 * 1024);
  for (const body of [large, new Blob([large])]) assert.equal((await encodeDevCompletion(new Response(body))).body.length, large.length);
});

test('promise-like and native results running in parallel replay in their recorded order', { timeout: 60000 }, async t => {
  const root = await fixture(t, files);
  await put(root, 'node_modules/db/index.js', `const now = (value) => ({ then(resolve) { resolve(value); } });
    const later = (value) => ({ then(resolve) { setTimeout(() => resolve(value), 5); } });
    export const db = { now, later, native: (value) => Promise.resolve(value) };`);
  for (const first of ['now', 'later']) {
    const source = `import { db } from 'db';
async function one(x) { const a = await db.${first}(x); const b = await db.${first}(a + 1); return a + b; }
async function two(x) { const a = await db.native(x); const b = await db.native(a + 2); return a + b; }
export async function target(x) { return await Promise.all([one(x), two(x)]); }`;
    const { observation, blocks } = await record(root, source, [first === 'now' ? 1 : 2]);
    assert.equal(blocks, '[]');
    await rm(path.join(root, '.replaylock'), { recursive: true, force: true });
    await saved(root, observation);
    await verify(root, source, 0);
  }
});

test('eligibility is unchanged when nothing is trusted', async t => {
  const root = await fixture(t, { ...files, 'src/target.js': 'export function target(a) { return a + 1; }' });
  assert.equal(Object.hasOwn(resolveDevOptions({}), 'trustedPackages'), false);
  assert.equal(analyzeDevProject(root, resolveDevOptions({}), 'node').targets.length, 1);
  assert.throws(() => resolveDevOptions({ trustedPackages: [{ package: 'ensure', exports: [{ export: 'a', versions: 'latest' }] }] }), /TRUSTED_PACKAGE_VERSION_RANGE_INVALID/);
});
