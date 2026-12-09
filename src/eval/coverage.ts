/**
 * 覆盖率（DESIGN §1.2 生死判据）。
 *
 * 核心：**用区间并集，不用求和**。同一时间跑两个 run 不能算两倍；一个 40 分钟的长会话
 * 也不算 40 次交互。求和会让覆盖率轻松超过 100%，那是自欺。
 *
 * 分母里的「外部工作」只能靠间接证据（pi/claude 会话文件、git commit），
 * 所以这个数字**天然是上界**——真实覆盖率只会更低，不会更高。报告必须写明这一点。
 */
export interface Interval { start: number; end: number }

export function mergeIntervals(ivs: Interval[], minGapMs = 120_000): Interval[] {
  const s = ivs.filter((i) => i.end >= i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv.start - last.end <= minGapMs) last.end = Math.max(last.end, iv.end);
    else out.push({ ...iv });
  }
  return out;
}

export function totalMs(ivs: Interval[]): number {
  return mergeIntervals(ivs).reduce((s, i) => s + (i.end - i.start), 0);
}

/** base 中不与 remove 重叠的部分 */
export function subtractIntervals(base: Interval[], remove: Interval[]): Interval[] {
  const rm = mergeIntervals(remove, 0);
  const out: Interval[] = [];
  for (const b of base) {
    let cur = b.start;
    for (const r of rm) {
      if (r.end <= cur || r.start >= b.end) continue;
      if (r.start > cur) out.push({ start: cur, end: r.start });
      cur = Math.max(cur, r.end);
      if (cur >= b.end) break;
    }
    if (cur < b.end) out.push({ start: cur, end: b.end });
  }
  return out;
}

export interface CoverageDay {
  day: string;
  myosMs: number;
  externalMs: number;
  /** 时长口径：MYOS 时长 / 总时长 */
  coverage: number;
  /** 时间片口径（主）：有 MYOS 活动的时间片 / 有工作的所有时间片 */
  myosBuckets: number;
  externalBuckets: number;
  bucketCoverage: number;
}

/** 把区间拍平成「有哪些时间片被覆盖」 */
export function buckets(ivs: Interval[], sizeMs: number): Set<number> {
  const s = new Set<number>();
  for (const iv of ivs) {
    for (let t = Math.floor(iv.start / sizeMs) * sizeMs; t <= iv.end; t += sizeMs) s.add(t);
  }
  return s;
}

export interface CoverageReport {
  days: CoverageDay[];
  /** 时长口径（辅助）：run 短时会低估 */
  overall: number;
  /** 时间片口径（主）：30 分钟一片，有 MYOS 活动即算覆盖 */
  overallBuckets: number;
  sources: { name: string; intervals: number; counted: boolean }[];
  blindSpots: string[];
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function split(day: string, ivs: Interval[]): Interval[] {
  return ivs.filter((i) => dayKey(i.start) === day || dayKey(i.end) === day);
}

export function computeCoverage(
  myos: Interval[],
  external: Interval[],
  opts: { days?: string[]; bucketMs?: number } = {},
): CoverageReport {
  const bucketMs = opts.bucketMs ?? 30 * 60_000;
  const all = [...myos, ...external];
  const days = opts.days ?? [...new Set(all.map((i) => dayKey(i.start)))].sort();
  const rows: CoverageDay[] = [];
  for (const day of days) {
    const m = split(day, myos);
    const eOnly = subtractIntervals(split(day, external), m);
    const myosMs = totalMs(m);
    const externalMs = totalMs(eOnly);
    const denom = myosMs + externalMs;

    // 时间片口径：run 几十秒也不会被压成 0
    const bm = buckets(m, bucketMs);
    const be = buckets(eOnly, bucketMs);
    const myosBuckets = bm.size;
    const externalBuckets = [...be].filter((b) => !bm.has(b)).length;
    const bDenom = myosBuckets + externalBuckets;

    rows.push({
      day, myosMs, externalMs,
      coverage: denom ? myosMs / denom : 0,
      myosBuckets, externalBuckets,
      bucketCoverage: bDenom ? myosBuckets / bDenom : 0,
    });
  }
  const sumM = rows.reduce((s, r) => s + r.myosMs, 0);
  const sumE = rows.reduce((s, r) => s + r.externalMs, 0);
  const bM = rows.reduce((s, r) => s + r.myosBuckets, 0);
  const bE = rows.reduce((s, r) => s + r.externalBuckets, 0);
  return {
    days: rows,
    overall: sumM + sumE ? sumM / (sumM + sumE) : 0,
    overallBuckets: bM + bE ? bM / (bM + bE) : 0,
    sources: [
      { name: 'myos', intervals: myos.length, counted: true },
      { name: 'pi-sessions', intervals: external.length, counted: true },
    ],
    blindSpots: ['微信/手机上的对话', '纯终端手打（不经 agent）', 'IDE 内的手写编辑', '思考与阅读时间'],
  };
}

export function formatCoverage(r: CoverageReport): string {
  const h = (ms: number) => (ms / 3_600_000).toFixed(1) + 'h';
  const lines = ['日期         MYOS时长   外部时长   时长口径   时间片口径（主）'];
  for (const d of r.days) {
    lines.push(`${d.day}   ${h(d.myosMs).padStart(7)}   ${h(d.externalMs).padStart(7)}   ${(d.coverage * 100).toFixed(0).padStart(6)}%   ${d.myosBuckets}/${d.myosBuckets + d.externalBuckets} → ${(d.bucketCoverage * 100).toFixed(0)}%`);
  }
  lines.push(`合计 时长 ${(r.overall * 100).toFixed(0)}%  ·  时间片 ${(r.overallBuckets * 100).toFixed(0)}%`);
  lines.push('注意：外部工作只能靠间接证据，所以这是**上界**；真实覆盖率只会更低。');
  lines.push('未覆盖：' + r.blindSpots.join(' · '));
  return lines.join('\n');
}
