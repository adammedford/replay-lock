import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, put } from '../helpers/dev-fixture.mjs';
import { edit, recorder, refusal } from '../helpers/dev-recording.mjs';
import { createDevCandidate, parseDevCase, devArtifactJson } from '../../dist/dev-artifacts.js';
import { decodeDevValue, encodeDevValue, validateDevArguments, validateDevCallArguments, validateDevSettlement, validateDevValue } from '../../dist/dev-values.js';
import { configureDevRuntime, devEffect, flushDevRuntime, observeDevCall, replayDevArguments, replayDevTrace } from '../../dist/dev-runtime.js';

const session = 'en_session=c2Vzc2lvbi1zZWNyZXQ';
const files = {
  'node_modules/auth/package.json': '{"name":"auth","version":"1.0.0","type":"module","exports":"./index.js"}',
  'node_modules/auth/index.js': `
    export const seen = [];
    export async function requireAnonymous(request) { if (request.headers.get('cookie')) throw redirect('/'); }
    export async function audit(entry) { seen.push(entry.request.headers.get('cookie')); return { ok: true }; }
    export function redirect(url, init = {}) { return new Response(null, { status: 302, ...init, headers: { ...init.headers, Location: url } }); }
    export function page() { return new Response('a body'); }
    export class Sql { #text; constructor(text) { this.#text = text; } get text() { return this.#text; } }
    export function users(like) { if (like === '%throw%') throw new TypeError('bad term'); return new Sql('LIKE ' + like); }
    export const db = { async query(sql, limit) { return [{ text: sql.text, limit }]; } };
  `,
};
const names = ['requireAnonymous', 'audit', 'redirect', 'page', 'users', 'db'];
const { record, saved, verify, transform } = recorder({ effects: { external: names.map(name => `auth#${name}`) } });
const request = (url = 'http://localhost/login', init = {}) => new Request(url, { ...init, headers: { cookie: session, authorization: 'Bearer abc.def', ...init.headers } });
const guard = `import { requireAnonymous } from 'auth'
export async function target({ request }) {
  await requireAnonymous(request)
  return {}
}`;
const search = `import { db, redirect, users } from 'auth'
export async function target({ request }) {
  const term = new URL(request.url).searchParams.get('search')
  if (term === '') return redirect('/users')
  const like = \`%\${term ?? ''}%\`
  const rows = await db.query(users(like), 5)
  return { status: 'idle', rows }
}`;

test('a request is recorded as URL and method, passed on by reference, and never with its cookie', { timeout: 120000 }, async t => {
  const root = await fixture(t, files);
  const signedIn = await record(root, guard, [{ request: request() }]);
  assert.equal(signedIn.blocks, '[]');
  assert.equal(signedIn.thrown.status, 302);
  const { arguments: args, trace, completion } = signedIn.observation;
  assert.deepEqual(args.items[0].entries, [{ key: 'request', value: { kind: 'request', url: 'http://localhost/login', method: 'GET' } }]);
  assert.deepEqual(trace[0].arguments.items, [{ kind: 'argumentReference', path: [0, 'request'] }]);
  assert.equal(completion.kind, 'throw');
  assert.equal(completion.value.kind, 'response');
  const artifact = devArtifactJson(await saved(root, signedIn.observation));
  assert.doesNotMatch(artifact, /cookie|authorization|en_session|c2Vzc2lvbi1zZWNyZXQ|abc\.def/i);
  await put(root, 'node_modules/auth/index.js', `throw new Error('auth was loaded');`);
  await verify(root, guard, 0);
  await verify(root, edit(guard, '  await requireAnonymous(request)\n', ''), 1, /TRACE_MISMATCH/);
  // Passing anything but the same request fails.
  await verify(root, edit(guard, 'requireAnonymous(request)', 'requireAnonymous({ request })'), 1, /TRACE_MISMATCH/);
  // Only replay can see that this reads a header, and catching the error does not hide it.
  const alias = edit(guard, '  return {}', `  return {}`).replace('{ request })', 'args)').replace('await requireAnonymous(request)', `const current = args['request']; const held = current; try { if (held.headers) await requireAnonymous(held) } catch { await requireAnonymous(held) }`);
  await verify(root, alias, 2, /REQUEST_NOT_RECORDED.*headers/);
});

test("a nested request is a reference to its place in each frame's own arguments", async t => {
  const root = await fixture(t, files);
  const nested = await record(root, `import { audit } from 'auth'
    export async function target(options) { return audit({ request: options.inner[0], area: 'login' }) }`, [{ inner: [request()] }]);
  assert.equal(nested.blocks, '[]');
  assert.deepEqual(nested.observation.trace[0].arguments.items[0].entries, [{ key: 'area', value: { kind: 'string', value: 'login' } }, { key: 'request', value: { kind: 'argumentReference', path: [0, 'inner', 0] } }]);
  const helper = `import { audit } from 'auth'
    async function inner(request) { return audit({ request }) }
    export async function target(options) { return inner(options.list[0]) }`;
  const both = await record(root, helper, [{ list: [request()] }]);
  assert.equal(both.blocks, '[]');
  assert.deepEqual(both.observations.map(item => item.trace[0].arguments.items[0].entries[0].value.path), [[0], [0, 'list', 0]]);
  const unnamed = await record(root, helper, [{ list: [request()], render() {} }]);
  assert.equal(unnamed.blocks, '["UNSUPPORTED_VALUE"]', 'one block, for the outer callable');
  assert.deepEqual(unnamed.observations.map(item => item.locator.namePath[0]), ['inner']);
});

test('a frame whose arguments do not hold the request blocks with its callers, and its helpers keep theirs', async () => {
  const observations = [], blocks = [], value = request();
  const metadata = name => ({ locator: { module: 'src/a.js', kind: 'local', namePath: [name] }, sourceGraphDigest: 'x', generation: 'g', environment: 'node' });
  configureDevRuntime({ onObservation: item => observations.push(item.locator.namePath[0]), onBlock: item => blocks.push(`${item.locator.namePath[0]} ${item.code}`) });
  const helper = () => observeDevCall(metadata('helper'), [value], frame => devEffect(frame, 'external:auth#audit', [value], () => 1));
  // Analysis refuses code that builds a request, so the runtime is driven directly.
  assert.equal(observeDevCall(metadata('caller'), [], () => observeDevCall(metadata('builder'), [], helper)), 1);
  await flushDevRuntime(); configureDevRuntime(undefined);
  assert.deepEqual(observations, ['helper']);
  assert.deepEqual(blocks, ['builder UNSUPPORTED_VALUE', 'caller UNSUPPORTED_VALUE']);
});

test('requests outside plain arguments, with secrets in the URL or with attached state are refused', async t => {
  const root = await fixture(t, files);
  const url = 'export function target(request) { return new URL(request.url).pathname }';
  for (const secret of ['?code=1', '?a=1#token=2', '?redirectTo=%2Fverify%3Fcode%3D123', '?password=x', '?next=Bearer%20abcdef']) {
    assert.equal((await record(root, url, [request(`http://localhost/x${secret}`)])).blocks, '["SENSITIVE_VALUE"]', secret);
  }
  assert.equal((await record(root, url, [request('http://localhost/x?search=kody')])).blocks, '[]');
  assert.equal((await record(root, url, [Object.assign(request(), { user: 1 })])).blocks, '["UNSUPPORTED_VALUE"]');
  assert.equal((await record(root, 'export function target(request) { return request }', [request()])).blocks, '["UNSUPPORTED_VALUE"]');
  const same = request();
  assert.equal((await record(root, 'export function target(a, b) { return a.url + b.url }', [same, same])).blocks, '["UNSUPPORTED_VALUE"]');
  assert.throws(() => encodeDevValue(same), /UNSUPPORTED_VALUE/);
});

test('analysis refuses the request reads it can see', async t => {
  const root = await fixture(t, files);
  const attempt = async (source) => { await put(root, 'src/target.js', source); return transform(root, source).diagnostics.filter(item => item.locator?.namePath[0] === 'target').map(item => item.code); };
  assert.deepEqual(await attempt(`export function target({ request }) { return request.headers.get('x-forwarded-host') }`), ['REQUEST_READ']);
  assert.deepEqual(await attempt(`export function target(args) { return args.request.headers.get('cookie') }`), ['REQUEST_READ']);
  assert.ok((await attempt(`export async function target({ request }) { return request.formData() }`)).length);
  assert.deepEqual(await attempt(`export function target({ request }) { return request.method + request.url }`), []);
  assert.deepEqual(await attempt(`export function target({ response }) { return response.headers.get('x') }`), [], 'other values keep their reads');
  assert.equal(refusal(transform(root, `export function target() { return new Request('http://localhost/') }`)) !== undefined, true);
});

test('a declared call may return or throw a Response without a body', { timeout: 60000 }, async t => {
  const root = await fixture(t, files);
  const call = (expression) => `import { page, redirect } from 'auth'
export function target(to) { ${expression} }`;
  const returned = await record(root, call('return redirect(to)'), ['/users']);
  assert.equal(returned.blocks, '[]');
  assert.deepEqual(returned.observation.trace[1].value, returned.observation.completion.value);
  assert.equal(returned.result.headers.get('location'), '/users');
  await saved(root, returned.observation);
  await verify(root, call('return redirect(to)'), 0);
  await verify(root, call(`return redirect(to + 'x')`), 1, /TRACE_MISMATCH/);
  await verify(root, call(`redirect(to); return null`), 1, /OUTPUT_MISMATCH/);
  assert.equal((await record(root, call('throw redirect(to)'), ['/users'])).blocks, '[]');
  assert.equal((await record(root, call('return page()'), ['/users'])).blocks, '["UNSUPPORTED_VALUE"]');
  assert.equal((await record(root, call('return redirect(to, { headers: { "set-cookie": "a=b" } })'), ['/users'])).blocks, '["SENSITIVE_VALUE"]');
  assert.equal((await record(root, call('const cookies = { "x-a": "b" }; return redirect(to, { headers: cookies })'), ['/users?token=1'])).blocks, '["SENSITIVE_VALUE"]');
});

test("a declared call written as another's argument is recorded as a result reference", { timeout: 180000 }, async t => {
  const root = await fixture(t, files);
  const found = await record(root, search, [{ request: request('http://localhost/users?search=ko') }]);
  assert.equal(found.blocks, '[]');
  assert.deepEqual(found.result.rows, [{ text: 'LIKE %ko%', limit: 5 }], 'the application receives the real value');
  const { trace } = found.observation;
  assert.deepEqual(trace.slice(0, 3), [
    { kind: 'call', id: 0, operation: 'external:auth#users', arguments: { kind: 'array', items: [{ kind: 'string', value: '%ko%' }] } },
    { kind: 'return', id: 0, value: { kind: 'withheld' } },
    { kind: 'call', id: 1, operation: 'external:auth#db.query', arguments: { kind: 'array', items: [{ kind: 'resultReference', call: 0 }, { kind: 'number', value: 5 }] } },
  ]);
  const empty = await record(root, search, [{ request: request('http://localhost/users?search=') }]);
  await saved(root, found.observation); await saved(root, empty.observation);
  await put(root, 'node_modules/auth/index.js', `throw new Error('auth was loaded');`);
  await verify(root, search, 0);
  await verify(root, edit(edit(search, "const like = `%${term ?? ''}%`", "const text = term ?? ''; const like = '%' + text + '%'"), "{ status: 'idle', rows }", "{ rows, status: 'idle' }"), 0);
  await verify(root, edit(search, "`%${term ?? ''}%`", "`${term ?? ''}%`"), 1, /TRACE_MISMATCH.*%ko%/);
  await verify(root, edit(search, "term === ''", "term !== ''"), 1, /MISMATCH/);
  // Code that could read the value cannot be replayed from a case that withholds it.
  await verify(root, edit(search, 'await db.query(users(like), 5)', 'await db.query([users(like)], 5)'), 1, /TRACE_MISMATCH/);
  await put(root, 'node_modules/auth/index.js', files['node_modules/auth/index.js']);
  const read = await record(root, edit(search, 'await db.query(users(like), 5)', 'await db.query([users(like)], 5)').replace('[users(like)]', '{ sql: users(like) }'), [{ request: request('http://localhost/users?search=ko') }]);
  assert.match(read.blocks, /UNSUPPORTED_VALUE/, 'used any other way, the value itself must be recordable');
  const thrown = await record(root, search, [{ request: request('http://localhost/users?search=throw') }]);
  assert.equal(thrown.blocks, '[]');
  assert.deepEqual(thrown.observation.trace.map(event => event.kind), ['call', 'throw']);
});

test('a result reference uses the ids of each enclosing frame', async t => {
  const root = await fixture(t, files);
  const outcome = await record(root, `import { db, redirect, users } from 'auth'
    async function find(like) { return db.query(users(like), 1) }
    export async function target(a) { redirect('/first'); return [await find(a), await find('z')] }`, ['a']);
  assert.equal(outcome.blocks, '[]');
  const references = outcome.observations.map(item => item.trace.flatMap(event => event.kind === 'call' && event.operation.endsWith('query') ? [event.arguments.items[0].call] : []));
  assert.deepEqual(references, [[0], [0], [1, 3]]);
});

test('references and requests are valid only where they can be resolved', async t => {
  const array = (...items) => ({ kind: 'array', items });
  const node = { kind: 'request', url: 'http://localhost/', method: 'GET' };
  const reference = { kind: 'argumentReference', path: [0] };
  for (const value of [node, reference, { kind: 'resultReference', call: 0 }, { kind: 'withheld' }]) assert.throws(() => validateDevValue(array(value)), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevArguments(array({ kind: 'error', name: 'Error', message: '', fields: [{ key: 'cause', value: node }] })), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevArguments(array({ ...node, headers: [] })), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevArguments(array({ ...node, url: 'http://localhost/?token=1' })), /SENSITIVE_VALUE/);
  assert.throws(() => decodeDevValue(array(node)), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevCallArguments(array(reference), false), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevCallArguments(array(array({ kind: 'resultReference', call: 0 })), true), /UNSUPPORTED_VALUE/);
  const response = { kind: 'response', status: 200, statusText: '', headers: [], body: 'text' };
  assert.throws(() => validateDevSettlement(response, true, true), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevSettlement({ ...response, body: null }, false, true), /UNSUPPORTED_VALUE/);
  assert.throws(() => validateDevSettlement({ kind: 'withheld' }, true, false), /UNSUPPORTED_VALUE/);

  const root = await fixture(t, files);
  const { observation } = await record(root, search, [{ request: request('http://localhost/users?search=ko') }]);
  const profile = { environment: 'node', runtime: 'node:22', timezone: 'UTC', locale: 'en-US' };
  const digest = `sha256:${'a'.repeat(64)}`;
  const candidate = (change) => { const copy = structuredClone(observation); change(copy); return createDevCandidate({ ...copy, sourceGraphDigest: digest }, digest, profile); };
  const { occurrences: _, ...artifact } = candidate(() => {});
  parseDevCase(devArtifactJson(artifact));
  assert.throws(() => candidate(copy => { copy.trace[2].arguments.items[0].call = 1; }), /CASE_SCHEMA_UNSUPPORTED/);
  assert.throws(() => candidate(copy => { copy.trace[2].arguments.items[0] = { kind: 'argumentReference', path: [0, 'other'] }; }), /CASE_SCHEMA_UNSUPPORTED/);
});

test('a restored request answers its URL and method and fails replay on anything else', async () => {
  const args = { kind: 'array', items: [{ kind: 'request', url: 'http://localhost/a?b=1', method: 'POST' }] };
  const replay = (read) => { const [value] = replayDevArguments(args); return replayDevTrace([], async () => read(value), {}, [value]); };
  assert.deepEqual(await replay(value => [value.url, value.method, value instanceof Request]), ['http://localhost/a?b=1', 'POST', true]);
  for (const member of ['headers', 'body', 'signal', 'formData', 'json', 'clone']) {
    await assert.rejects(replay(value => { try { return value[member]; } catch { return null; } }), { code: 'REQUEST_NOT_RECORDED' }, member);
  }
  await replay(() => 1);
});
