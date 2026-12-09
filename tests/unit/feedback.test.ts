// 单元断言：判断采集（原文不变、绑定 run、可回读）
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addNote, readFeedback, latestRunId } from '../../src/harness/feedback.ts';
import { EventStore } from '../../src/store/events.ts';

test('判断写入事件流且可回读', () => {
  const home = mkdtempSync(join(tmpdir(), 'fb-'));
  const store = new EventStore(home);
  store.append({ type: 'run.started', run_id: 'r-abc', payload: {} });

  const r = addNote({ home, text: '这里少了分页', excerpt: '列表接口' });
  assert.equal(r.runId, 'r-abc');            // 自动绑定最近一次 run
  assert.equal(latestRunId(home), 'r-abc');

  const evs = store.readRun('r-abc').filter((e) => e.type === 'judgment.recorded');
  assert.equal(evs.length, 1);
  assert.equal((evs[0].payload as any).text, '这里少了分页');   // 原文不改
  assert.equal((evs[0].payload as any).target.run_id, 'r-abc');
  assert.equal((evs[0].payload as any).confirmed, false);

  const rows = readFeedback(home);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'open');
});

test('没有 run 时记为 unbound，不丢内容', () => {
  const home = mkdtempSync(join(tmpdir(), 'fb2-'));
  const r = addNote({ home, text: '场外想到的' });
  assert.equal(r.runId, 'unbound');
  assert.equal(readFeedback(home)[0].text, '场外想到的');
});
