// `delegate`: children run isolated, in parallel, and a failure stays a failure of that child.
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from '@earendil-works/pi-ai';
import { openSession, type HarnessSession } from '../../src/harness/session.ts';

async function setup(script: any[]) {
  const dir = mkdtempSync(join(tmpdir(), 'delegate-'));
  const faux = fauxProvider({});
  const models = createModels(); models.setProvider(faux.provider);
  const m = faux.getModel();
  faux.setResponses(script);
  const rt = {
    models, cwd: dir, extensionNames: [] as string[],
    resolveTier: () => ({ provider: m.provider, modelId: m.id }),
  };
  let session: HarnessSession | undefined;
  const s = await openSession({
    home: join(dir, 'data'), cwd: dir, models, model: { provider: m.provider, modelId: m.id },
    policy: { delegate: () => (session ? { run: (rq: any, r: any) => session!.delegate(rq, r), rt } : undefined) },
  });
  session = s;
  return { s, dir, faux, home: join(dir, 'data'), models, m };
}

function eventsOf(home: string): any[] {
  return readdirSync(join(home, 'events'))
    .filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => readFileSync(join(home, 'events', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

const callDelegate = (args: Record<string, unknown>) =>
  fauxAssistantMessage([fauxToolCall('delegate', args, { id: 'd1' })], { stopReason: 'toolUse' });

test('one call with two tasks runs both children and returns both conclusions', async () => {
  const { s, faux, home } = await setup([
    callDelegate({ tasks: ['scan A', 'scan B'] }),
    fauxAssistantMessage([fauxText('CHILD-A')]),
    fauxAssistantMessage([fauxText('CHILD-B')]),
    fauxAssistantMessage([fauxText('parent picked both')]),
  ]);
  try {
    const r = await s.ask('go');
    assert.equal(r.status, 'ok');
    assert.equal(r.answer, 'parent picked both');
    const out = r.events.filter((e) => e.type === 'tool.result').map((e) => String((e.payload as any).text)).join('\n');
    assert.match(out, /CHILD-A/);
    assert.match(out, /CHILD-B/);
    assert.equal(faux.state.callCount, 4); // parent turn + 2 children + parent's second turn
    // Parent-child relation is in the stream, with tier and model per child
    const ev = eventsOf(home).filter((e) => e.type === 'run.finished' && e.payload?.children);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].payload.children.length, 2);
    assert.equal(ev[0].payload.children[0].tier, 'weak');
  } finally { await s.close(); }
});

test('a failing child does not take the parent down and its reason is readable', async () => {
  const { s } = await setup([
    callDelegate({ task: 'only one' }),
    fauxAssistantMessage([fauxText('')], { stopReason: 'error', errorMessage: 'child provider down' }),
    fauxAssistantMessage([fauxText('parent continues')]),
  ]);
  try {
    const r = await s.ask('go');
    assert.equal(r.status, 'ok');
    assert.equal(r.answer, 'parent continues');
    const out = String((r.events.find((e) => e.type === 'tool.result')?.payload as any)?.text ?? '');
    assert.match(out, /失败/);
    assert.match(out, /child provider down/);
  } finally { await s.close(); }
});

test('more than eight children in one call is refused before spending anything', async () => {
  const { s, faux } = await setup([
    callDelegate({ tasks: Array.from({ length: 9 }, (_, i) => `task ${i}`) }),
    fauxAssistantMessage([fauxText('done')]),
  ]);
  try {
    const r = await s.ask('go');
    const out = String((r.events.find((e) => e.type === 'tool.result')?.payload as any)?.text ?? '');
    assert.match(out, /最多 8 个/);
    assert.equal(faux.state.callCount, 2); // parent turn + follow-up only: no child was started
  } finally { await s.close(); }
});

test('children are separate conversations with their own usage', async () => {
  const { s, home } = await setup([
    callDelegate({ tasks: ['a', 'b'] }),
    fauxAssistantMessage([fauxText('X')]),
    fauxAssistantMessage([fauxText('Y')]),
    fauxAssistantMessage([fauxText('done')]),
  ]);
  try {
    await s.ask('go');
    const kids = eventsOf(home).filter((e) => e.type === 'run.finished' && e.payload?.children)
      .flatMap((e) => e.payload.children);
    assert.equal(new Set(kids.map((k: any) => k.conversation_id)).size, 2);
  } finally { await s.close(); }
});
