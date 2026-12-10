// Manual compaction really produces a summary entry and records an event.
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai';
import { openSession } from '../../src/harness/session.ts';

test('compact summarizes a long conversation and records it', async () => {
  const faux = fauxProvider({});
  const models = createModels(); models.setProvider(faux.provider);
  const m = faux.getModel();
  const big = 'y'.repeat(6000);
  // Last response is the summary the compactor asks for.
  faux.setResponses(Array.from({ length: 20 }, (_, i) => fauxAssistantMessage([fauxText(i === 19 ? 'SUMMARY-TEXT-1234567890' : 'ok')])));

  const home = mkdtempSync(join(tmpdir(), 'compact-'));
  const s = await openSession({
    home, cwd: '/tmp', models, model: { provider: m.provider, modelId: m.id },
    compaction: { enabled: true, reserveTokens: 2000, keepRecentTokens: 2000 },
  });
  for (let i = 0; i < 8; i++) await s.ask(`segment ${i} ${big}`);
  const r = await s.compact('summarize in one line');
  await s.close();

  assert.ok(r.summaryChars > 0, `summary should have text, got ${JSON.stringify(r)}`);
  const events = readdirSync(join(home, 'events'))
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => readFileSync(join(home, 'events', f), 'utf8'))
    .join('\n');
  assert.match(events, /"type":"context\.compacted"/);
  assert.match(events, /"trigger":"manual"/);
});
