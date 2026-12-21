import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const yaml = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** The block of lines under one job. */
function job(name: string) {
  const m = yaml.match(new RegExp(`^ {2}${name}:\\s*\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm'));
  assert.ok(m, `no job ${name}`);
  return m[1];
}
/** The steps of a job, each as its own text. */
function steps(block: string) {
  const body = block.slice(block.search(/^ {4}steps:\s*$/m));
  return body.split(/\n(?= {6}- )/).slice(1);
}

test('B2.AC-1 staging and production are skipped, not failed, while the AWS deploy role is missing', () => {
  for (const name of ['staging', 'production']) {
    const all = steps(job(name));
    const [check, ...rest] = all;
    assert.match(check, /id:\s*aws\b/, `${name}: the first step should be the AWS check`);
    assert.match(check, /\$\{\{\s*secrets\.AWS_DEPLOY_ROLE_ARN\s*\}\}/, `${name}: the check should read the secret`);
    assert.match(check, /ready=true/, `${name}: the check should report ready=true`);
    assert.match(check, /ready=false/, `${name}: the check should report ready=false`);
    assert.match(check, /GITHUB_OUTPUT/, `${name}: the check should write a step output`);
    assert.match(check, /::notice/, `${name}: a skipped release should say so`);
    assert.ok(rest.length >= 4, `${name}: the release steps are still there`);
    for (const s of rest) assert.match(s, /if:\s*steps\.aws\.outputs\.ready == 'true'/, `${name}: a step runs without the role:\n${s}`);
    assert.doesNotMatch(job(name), /continue-on-error:\s*true/);
  }
  assert.match(job('staging'), /outputs:\s*\n\s+ready:\s*\$\{\{\s*steps\.aws\.outputs\.ready\s*\}\}/, 'staging should report ready');
  assert.match(job('production'), /^ {4}if:.*needs\.staging\.outputs\.ready == 'true'/m, 'production should start only when staging was ready');
});
