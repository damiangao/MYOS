// Unit assertion (agent-owned): one source of truth for the version; the CLI must not diverge from package.json
// proves: CLI --version and package.json share one source; proves no user-facing capability
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { main } from '../../src/cli.ts';

test('version 与 package.json 一致', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  // @ts-expect-error test double
  process.stdout.write = (c: string) => (chunks.push(String(c)), true);
  let code: number;
  try {
    code = await main(['node', 'myos', '--version']);
  } finally {
    process.stdout.write = orig;
  }
  assert.equal(code, 0);
  assert.equal(chunks.join('').trim(), pkg.version);
});
