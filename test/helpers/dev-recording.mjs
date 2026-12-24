import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { put, command, digest } from './dev-fixture.mjs';
import { createDevCandidate, toDevCase, devArtifactJson } from '../../dist/dev-artifacts.js';
import { configureDevRuntime, flushDevRuntime, runtimeProfile } from '../../dist/dev-runtime.js';
import { transformDevSource } from '../../dist/dev-transform.js';
import { resolveDevOptions } from '../../dist/dev-options.js';

export const runtimeImport = new URL('../../dist/dev-runtime.js', import.meta.url).href;
export const refusal = (result) => result.diagnostics.find(item => item.locator?.namePath[0] === 'target')?.code;
export function edit(source, from, to) { assert.ok(source.includes(from)); return source.replace(from, to); }

/** Records, saves and verifies `src/target.js#target` of a fixture under one default configuration. */
export function recorder(configuration) {
  let outputs = 0;
  function transform(root, source, options = configuration) {
    return transformDevSource({ root, id: path.join(root, 'src/target.js'), code: source, environment: 'node', generation: 'test', options: resolveDevOptions(options), runtimeImport });
  }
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
    return { observations, observation: observations.find(item => item.locator.namePath[0] === 'target'), blocks: JSON.stringify(blocks), result, thrown };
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
  return { transform, record, saved, verify };
}
