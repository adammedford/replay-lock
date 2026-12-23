import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture, put, command, digest } from '../helpers/dev-fixture.mjs';
import { createDevCandidate, toDevCase, devArtifactJson, devPassThrough, devCaseExternals } from '../../dist/dev-artifacts.js';
import { encodeDevValue, decodeDevValue, validateDevValue } from '../../dist/dev-values.js';
import { configureDevRuntime, replayDevTrace, runtimeProfile } from '../../dist/dev-runtime.js';
import { transformDevSource } from '../../dist/dev-transform.js';
import { resolveDevOptions } from '../../dist/dev-options.js';

const runtimeImport = new URL('../../dist/dev-runtime.js', import.meta.url).href;
const hooks = {
  'node_modules/hooks/package.json': '{"name":"hooks","version":"1.0.0","type":"module","exports":"./index.js"}',
  'node_modules/hooks/index.js': `
    let reads = 0;
    export function useStatus(name) { reads++; return { name: name ?? 'root', state: 'busy' }; }
    export function useForm(entries) { const form = new FormData(); for (const [name, value] of entries) form.append(name, value); return form; }
    export function useFile() { const form = new FormData(); form.append('upload', new Blob(['x']), 'x.txt'); return form; }
    export function useClient() { return { name: 'client', refresh() { return reads; } }; }
    export function tag(record) { record.tagged = true; return record.id; }
    export async function find(id) { return { id, visits: 2 }; }
    export function refuse() { throw new TypeError('refused'); }
    export const plain = 7;
    if (globalThis.__hooksForbidden) throw new Error('the real module was loaded');
  `,
};
const EXTERNAL = ['useStatus', 'useForm', 'useFile', 'useClient', 'tag', 'find', 'refuse'].map(name => `hooks#${name}`);

/** Records one live call of a transformed module in this process. */
let outputs = 0;
async function record(root, source, args) {
  const id = path.join(root, 'src/target.js');
  await put(root, 'src/target.js', source);
  const transformed = transformDevSource({ root, id, code: source, environment: 'node', generation: 'test', options: resolveDevOptions({ effects: { external: EXTERNAL } }), runtimeImport });
  assert.ok(transformed.targets.some(item => item.locator.namePath[0] === 'target'), JSON.stringify(transformed.diagnostics));
  const file = path.join(root, 'src', `recorded-${outputs++}.mjs`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, transformed.code);
  const module = await import(pathToFileURL(file).href);
  const observations = [], blocks = [];
  configureDevRuntime({ onObservation: value => observations.push(value), onBlock: value => blocks.push(value.code ?? value) });
  try { await module.target(...args); } finally { configureDevRuntime(undefined); }
  return { observation: observations.find(item => item.locator.namePath[0] === 'target'), blocks: JSON.stringify(blocks) };
}
async function saved(root, observation, configuration = { effects: { external: EXTERNAL } }) {
  const { locator, arguments: args, trace, completion } = observation;
  const artifact = toDevCase(createDevCandidate({ locator, sourceGraphDigest: digest, generation: 'test', environment: 'node', arguments: args, trace, completion }, digest, runtimeProfile('node')));
  await put(root, `.replaylock/cases/${artifact.caseId}.json`, devArtifactJson(artifact));
  await put(root, 'replaylock.config.js', `export default ${JSON.stringify(configuration)};`);
  return artifact;
}
const label = `import { useStatus } from 'hooks';\nexport function target(route) { const status = useStatus(route); return status.state !== 'idle' ? status.name + ' is busy' : null; }`;

test('declarations are validated and default to none', () => {
  assert.equal(resolveDevOptions().effects.external, undefined);
  assert.deepEqual(resolveDevOptions({ effects: { external: ['#app/auth.ts#getUserId'] } }).effects.external, ['#app/auth.ts#getUserId']);
  for (const entry of ['hooks', 'hooks#', '#x', 'hooks#a.b', 'a b#c', 7]) assert.throws(() => resolveDevOptions({ effects: { external: [entry] } }), /INVALID_POLICY/, String(entry));
});

test('a recorded declared call replays without loading its module, and logic changes are detected', { timeout: 180000 }, async t => {
  const root = await fixture(t, hooks);
  const { observation, blocks } = await record(root, label, ['users']);
  assert.equal(blocks, '[]');
  assert.deepEqual(observation.trace.map(event => event.operation ?? event.kind), ['external:hooks#useStatus', 'return']);
  const artifact = await saved(root, observation);
  assert.deepEqual(devCaseExternals(artifact), ['hooks#useStatus']);
  assert.equal(devPassThrough(artifact), undefined);
  await put(root, 'node_modules/hooks/index.js', `throw new Error('the real module was loaded');`);
  const passed = await command(root, ['verify']);
  assert.equal(passed.status, 0, passed.output);

  await put(root, 'src/target.js', label.replace(`const status = useStatus(route); return status.state !== 'idle'`, `const read = useStatus(route); const status = read; return !(status.state === 'idle')`));
  const refactored = await command(root, ['verify']);
  assert.equal(refactored.status, 0, refactored.output);

  await put(root, 'src/target.js', label.replace(`!== 'idle'`, `=== 'idle'`));
  const flipped = await command(root, ['verify']);
  assert.equal(flipped.status, 1, flipped.output);
  assert.match(flipped.output, /OUTPUT_MISMATCH/);

  await put(root, 'src/target.js', label.replace('useStatus(route)', `useStatus(route + '/edit')`));
  const argument = await command(root, ['verify']);
  assert.equal(argument.status, 1, argument.output);
  assert.match(argument.output, /TRACE_MISMATCH/);

  await put(root, 'src/target.js', label);
  await put(root, 'replaylock.config.js', 'export default {};');
  const undeclared = await command(root, ['verify']);
  assert.equal(undeclared.status, 2, undeclared.output);
  assert.match(undeclared.output, /EXTERNAL_UNDECLARED.*hooks#useStatus/);
});

test('a recorded promise replays as one, so removing its await is detected', { timeout: 60000 }, async t => {
  const root = await fixture(t, hooks);
  const source = `import { find } from 'hooks';\nexport async function target(id) { const user = await find(id); return user.visits > 1 ? 'returning' : 'new'; }`;
  const { observation } = await record(root, source, ['a']);
  assert.equal(observation.trace[1].settled, true);
  await saved(root, observation);
  const passed = await command(root, ['verify']);
  assert.equal(passed.status, 0, passed.output);
  await put(root, 'src/target.js', source.replace('await ', ''));
  const removed = await command(root, ['verify']);
  assert.equal(removed.status, 1, removed.output);
  assert.match(removed.output, /TRACE_MISMATCH/);
});

test('a declared binding re-exported by a project module replays through its stub', { timeout: 60000 }, async t => {
  const root = await fixture(t, hooks);
  const { observation } = await record(root, label, ['users']);
  await saved(root, observation);
  await put(root, 'node_modules/hooks/index.js', `throw new Error('the real module was loaded');`);
  await put(root, 'src/barrel.js', `export { useStatus as current } from 'hooks';`);
  await put(root, 'src/target.js', label.replace("{ useStatus } from 'hooks'", "{ current as useStatus } from './barrel.js'"));
  const result = await command(root, ['verify']);
  assert.equal(result.status, 0, result.output);
});

test('a project export that shadows a star re-export is the project\'s own code, not the declared one', { timeout: 60000 }, async t => {
  const root = await fixture(t, hooks);
  for (const own of ['export function useStatus(name) { return { name, state: "busy" }; }', 'const local = (name) => ({ name, state: "busy" }); export { local as useStatus };']) {
    await put(root, 'src/barrel.js', `export * from 'hooks';\n${own}`);
    const source = label.replace("'hooks'", "'./barrel.js'");
    await put(root, 'src/target.js', source);
    const transformed = transformDevSource({ root, id: path.join(root, 'src/target.js'), code: source, environment: 'node', generation: 'test', options: resolveDevOptions({ effects: { external: EXTERNAL } }), runtimeImport });
    assert.doesNotMatch(transformed.code, /external:hooks#useStatus/, own);
  }
});

test('a name two star exports may both provide is refused, not taken for the declared one', { timeout: 60000 }, async t => {
  const root = await fixture(t, { ...hooks,
    'src/own.js': 'export function useStatus(name) { return { name, state: "busy" }; }',
    'src/nested.js': "export * from './own.js';",
    'src/unrelated.js': 'export const other = 1;',
    'src/again.js': "export { useStatus } from 'hooks';",
  });
  const analyze = async barrel => {
    await put(root, 'src/barrel.js', barrel);
    const source = label.replace("'hooks'", "'./barrel.js'");
    await put(root, 'src/target.js', source);
    return transformDevSource({ root, id: path.join(root, 'src/target.js'), code: source, environment: 'node', generation: 'test', options: resolveDevOptions({ effects: { external: EXTERNAL } }), runtimeImport });
  };
  for (const barrel of ["export * from './own.js'; export * from 'hooks';", "export * from 'hooks'; export * from './own.js';", "export * from './nested.js'; export * from 'hooks';", "export * from 'missing-package'; export * from 'hooks';"]) {
    const result = await analyze(barrel);
    assert.equal(result.targets.length, 0, barrel);
    assert.ok(result.diagnostics.some(item => item.code === 'FUNCTION_VALUE'), JSON.stringify(result.diagnostics));
  }
  for (const barrel of ["export * from './unrelated.js'; export * from 'hooks';", "export * from './again.js'; export * from 'hooks';"]) assert.match((await analyze(barrel)).code, /external:hooks#useStatus/, barrel);
});

test('a type-only export does not shadow a star export at run time', async t => {
  const root = await fixture(t, { ...hooks, 'src/impl.ts': 'export function useStatus(name: string) { return { name, state: "busy" }; }' });
  await put(root, 'src/barrel.ts', "export type { useStatus } from './impl.ts'; export * from 'hooks';");
  const source = label.replace("'hooks'", "'./barrel.ts'");
  await put(root, 'src/target.js', source);
  const result = transformDevSource({ root, id: path.join(root, 'src/target.js'), code: source, environment: 'node', generation: 'test', options: resolveDevOptions({ effects: { external: EXTERNAL } }), runtimeImport });
  assert.match(result.code, /external:hooks#useStatus/);
});

test("a declared subpath import does not match a nested package's own", async t => {
  const root = await fixture(t, {
    'src/nested/package.json': '{"name":"nested","type":"module","imports":{"#fmt":"./fmt.js"}}',
    'src/nested/fmt.js': 'export function fmt(value) { return value + "!"; }',
  });
  const source = "import { fmt } from '#fmt';\nexport function target(value) { return fmt(value); }";
  await put(root, 'src/nested/target.js', source);
  const result = transformDevSource({ root, id: path.join(root, 'src/nested/target.js'), code: source, environment: 'node', generation: 'test', options: resolveDevOptions({ effects: { external: ['#fmt#fmt'] } }), runtimeImport });
  assert.doesNotMatch(result.code, /external:/);
});

test('a synchronous throw from a joined call replays before later calls run', { timeout: 60000 }, async t => {
  const root = await fixture(t, hooks);
  const { observation, blocks } = await record(root, `import { find, refuse } from 'hooks';\nexport async function target(id) { try { return await Promise.all([refuse(), find(id)]); } catch (error) { return error.message; } }`, ['a']);
  assert.equal(blocks, '[]');
  assert.equal(observation.trace.length, 2);
  await saved(root, observation);
  const result = await command(root, ['verify']);
  assert.equal(result.status, 0, result.output);
});

test('verify refuses a case whose module now touches a declared binding while loading', { timeout: 60000 }, async t => {
  const root = await fixture(t, hooks);
  const { observation } = await record(root, label, ['users']);
  await saved(root, observation);
  await put(root, 'src/helper.js', `import { useStatus } from 'hooks';\nlet name = 'none';\ntry { name = Reflect.get(useStatus, 'name'); } catch {}\nexport const booted = name;`);
  await put(root, 'src/target.js', `import './helper.js';\n${label}`);
  const result = await command(root, ['verify']);
  assert.equal(result.status, 2, result.output);
  assert.match(result.output, /REPLAY_SAFETY_REGRESSION.*EFFECTFUL_INITIALIZATION/);
});

test('replay rewrites every import and export form to stubs, whose touch fails even when the throw is caught', async t => {
  const root = await fixture(t, hooks);
  const load = async (name, source) => {
    const id = path.join(root, 'src', name);
    await put(root, `src/${name}`, source);
    const { code } = transformDevSource({ root, id, code: source, environment: 'node', generation: 'test', options: resolveDevOptions({ effects: { external: EXTERNAL } }), runtimeImport, replay: true });
    writeFileSync(id, code);
    return import(pathToFileURL(id).href);
  };
  const touched = (use) => assert.rejects(replayDevTrace([], () => { try { use(); } catch { /* application code may swallow it */ } }), error => error.code === 'EXTERNAL_OUTSIDE_CALL' && /hooks#useStatus/.test(error.message));
  const named = await load('named.mjs', `import { useStatus as read, plain } from 'hooks';\nexport const touch = () => read.name; export const other = () => plain;`);
  await touched(named.touch);
  assert.equal(named.other(), 7);
  const star = await load('star.mjs', `import * as all from 'hooks';\nexport const touch = () => all.useStatus.name; export const other = () => all.plain;`);
  await touched(star.touch);
  assert.equal(star.other(), 7);
  for (const [name, source] of [['reexport.mjs', `export { useStatus, plain } from 'hooks';`], ['wildcard.mjs', `export * from 'hooks';`]]) {
    const module = await load(name, source);
    await touched(() => module.useStatus());
    assert.equal(module.plain, 7);
  }
  const wrapped = await load('wrapped.mjs', `export * as all from 'hooks';`);
  await touched(() => wrapped.all.useStatus());
  // A clean replay afterwards is unaffected by the earlier touches.
  assert.equal(await replayDevTrace([], () => 1), 1);
});

test('argument mutation and results with methods block the recording', async t => {
  const root = await fixture(t, hooks);
  const mutated = await record(root, `import { tag } from 'hooks';\nexport function target(id) { const record = { id }; return tag(record); }`, ['a']);
  assert.equal(mutated.observation, undefined);
  assert.match(mutated.blocks, /MUTATED_INPUT/);
  const methods = await record(root, `import { useClient } from 'hooks';\nexport function target() { return useClient().name; }`, []);
  assert.equal(methods.observation, undefined);
  assert.match(methods.blocks, /UNSUPPORTED_VALUE/);
});

test('FormData results round-trip and replay; File entries and credentials are refused', { timeout: 60000 }, async t => {
  const root = await fixture(t, hooks);
  const source = `import { useForm } from 'hooks';\nexport function target(entries) { const form = useForm(entries); return form; }`;
  const { observation, blocks } = await record(root, source, [[['q', 'kody'], ['tag', 'b'], ['tag', 'a']]]);
  assert.equal(blocks, '[]');
  assert.deepEqual(observation.completion.value, { kind: 'formData', entries: [{ name: 'q', value: 'kody' }, { name: 'tag', value: 'b' }, { name: 'tag', value: 'a' }] });
  const artifact = await saved(root, observation);
  assert.equal(devPassThrough(artifact), 'external:hooks#useForm');
  const replayed = await command(root, ['verify']);
  assert.equal(replayed.status, 0, replayed.output);

  const file = await record(root, `import { useFile } from 'hooks';\nexport function target() { return useFile() === null; }`, []);
  assert.equal(file.observation, undefined);
  assert.match(file.blocks, /UNSUPPORTED_VALUE/);

  const form = new FormData(); form.append('a', '1'); form.append('a', '2');
  const encoded = encodeDevValue(form);
  assert.deepEqual([...decodeDevValue(encoded).entries()], [['a', '1'], ['a', '2']]);
  assert.deepEqual(validateDevValue(encoded), encoded);
  const login = new FormData(); login.append('password', 'hunter2');
  assert.throws(() => encodeDevValue(login), /SENSITIVE_VALUE/);
  const patched = new FormData(); patched.get = () => 'x';
  assert.throws(() => encodeDevValue(patched), /UNSUPPORTED_VALUE/);
});
