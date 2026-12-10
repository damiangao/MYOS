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
    models, cwd: dir,
    // No tools in the fake child: this test is about orchestration, not tool use
    childExtensions: async () => [],
    resolveTier: () => ({ provider: m.provider, modelId: m.id, thinking: 'max' }),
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

test('the fan-out budget holds across calls in one parent turn', async () => {
  const { s, faux, home } = await setup([
    callDelegate({ tasks: ['a', 'b', 'c', 'd', 'e'] }),
    ...Array.from({ length: 5 }, () => fauxAssistantMessage([fauxText('ok')])),
    callDelegate({ tasks: ['f', 'g', 'h', 'i', 'j'] }),
    fauxAssistantMessage([fauxText('done')]),
  ]);
  try {
    const r = await s.ask('go');
    assert.equal(r.status, 'ok');
    // Five children ran; the second batch of five is refused, so five child model calls at most
    const kids = eventsOf(home).filter((e) => e.type === 'run.finished' && e.payload?.children);
    assert.equal(kids.length, 1); // the refused batch records nothing: no child was started
    const outs = r.events.filter((e) => e.type === 'tool.result').map((e) => String((e.payload as any).text)).join('\n');
    assert.match(outs, /超过上限 8/);
  } finally { await s.close(); }
});

test('delegation events point at the parent run and are written before children finish', async () => {
  const { s, home } = await setup([
    callDelegate({ tasks: ['a'] }),
    fauxAssistantMessage([fauxText('child')]),
    fauxAssistantMessage([fauxText('done')]),
  ]);
  try {
    const r = await s.ask('go');
    const ev = eventsOf(home);
    const parentRun = ev.find((e) => e.type === 'run.started' && e.payload?.via === 'session')?.run_id;
    const delegation = ev.filter((e) => e.payload?.parent_run_id);
    assert.equal(delegation.length, 2);
    assert.equal(delegation[0]!.payload.parent_run_id, parentRun);
    assert.equal(delegation[0]!.type, 'run.started');
    assert.ok(delegation[0]!.seq < delegation[1]!.seq);
    // Parent and child usage are separate ledgers: the parent's no longer sums the child's tokens
    const parentUsage = (r.events.find((e) => e.type === 'run.finished')?.payload as any).usage;
    const childUsage = delegation[1]!.payload.children[0].usage;
    assert.equal(typeof parentUsage.output, 'number');
    assert.ok(childUsage.output > 0, 'child usage must be recorded');
    // The parent wrote one short answer; a summed ledger would also carry the child's tokens
    assert.ok(parentUsage.output < 40, `parent ledger should only count its own turns, got ${parentUsage.output}`);
  } finally { await s.close(); }
});

test('a cancelled parent turn stops its child instead of waiting for it', async () => {
  const { s, faux } = await setup([callDelegate({ task: 'slow child' })]);
  let childSignal: AbortSignal | undefined;
  let entered!: () => void;
  const start = new Promise<void>((r) => { entered = r; });
  // Like a real provider, the child request respects its abort signal
  const childThatStopsWhenAborted = async (_ctx: any, opts: any) => {
    childSignal = opts?.signal;
    entered();
    if (childSignal?.aborted) return fauxAssistantMessage([fauxText('')], { stopReason: 'aborted' });
    await new Promise<void>((resolve) => childSignal?.addEventListener('abort', () => resolve(), { once: true }));
    return fauxAssistantMessage([fauxText('')], { stopReason: 'aborted' });
  };
  faux.setResponses([callDelegate({ task: 'slow child' }), childThatStopsWhenAborted]);
  const ctl = new AbortController();
  const pending = s.ask('go', { signal: ctl.signal }).then((r) => r.status).catch((e) => `threw: ${e.message}`);
  try {
    await start;
    ctl.abort();
    const settled = await Promise.race([pending, new Promise((r) => setTimeout(() => r('still waiting'), 3000))]);
    assert.notEqual(settled, 'still waiting');
    assert.equal(settled, 'aborted');
    assert.equal(childSignal?.aborted, true);
  } finally {
    await s.close();
  }
});

test('children get a read-only tool set: no writer, no shell, no nested delegate', async () => {
  const { s, models, m } = await setup([]);
  try {
    const exts = await s.childExtensions();
    const names = exts.flatMap((e: any) => (e.tools ?? []).map((t: any) => t.name));
    // skill stays: it only reads SKILL.md bodies, and a child may want a project skill
    assert.deepEqual(names.sort(), ['find', 'grep', 'ls', 'read', 'skill']);
    assert.ok(!names.includes('write') && !names.includes('edit') && !names.includes('bash'));
    assert.ok(!names.includes('delegate'));
    assert.equal(exts.length, 2); // tools + guard, mirroring the parent's shape
    void models; void m;
  } finally { await s.close(); }
});
