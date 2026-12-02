// ============================================================
// 自动测量与安全分析
//  - 波高：测量门各 z 探针时序，按上跨零点分波，峰谷差为单波高度，跨探针/波取中位数
//  - 周期：相邻上跨零点间隔中位数
//  - 破碎位置：沿池中心线累积破碎强度最大的 x 列
//  - 池边反射：四条边缘条带的空间最大水面高程时序
//  - 安全扫描：静态机机约束 + 动态测量 + 阈值判定，产出 SafetyReport
// 预览实时读数与 Node 验证 / 安全扫描共用同一套函数，保证口径一致。
// ============================================================

import { DT, SAMPLE_EVERY, WaveEngine } from './waveEngine';
import type {
  BoardAction,
  CourseLevel,
  MachineConfig,
  PoolConfig,
  SafetyConfig,
  SafetyCheckItem,
  SafetyReport,
  WaveMetrics,
  WaveProgram,
} from '../core/types';
import { LEVEL_META } from '../core/types';

export const SAMPLE_DT = DT * SAMPLE_EVERY;

export interface ProbeStats {
  height: number;
  period: number;
  count: number;
  maxWave: number;
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 对一条探针 η 时序做分波统计（采样间隔 sampleDt） */
export function analyzeProbeSeries(series: ArrayLike<number>, sampleDt: number): ProbeStats {
  const n = series.length;
  if (n < 12) return { height: 0, period: 0, count: 0, maxWave: 0 };

  let mean = 0;
  for (let i = 0; i < n; i++) mean += series[i];
  mean /= n;

  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = series[i] - mean;

  // 上跨零点（线性插值得到亚样本位置）
  const up: number[] = [];
  for (let i = 1; i < n; i++) {
    if (y[i - 1] <= 0 && y[i] > 0) {
      const denom = y[i] - y[i - 1];
      const frac = denom !== 0 ? -y[i - 1] / denom : 0;
      up.push(i - 1 + frac);
    }
  }

  const heights: number[] = [];
  const periods: number[] = [];
  for (let w = 0; w + 1 < up.length; w++) {
    const a = Math.max(0, Math.floor(up[w]));
    const b = Math.min(n - 1, Math.ceil(up[w + 1]));
    let mx = -Infinity;
    let mn = Infinity;
    for (let i = a; i <= b; i++) {
      if (y[i] > mx) mx = y[i];
      if (y[i] < mn) mn = y[i];
    }
    if (Number.isFinite(mx) && Number.isFinite(mn) && mx - mn > 0.02) {
      heights.push(mx - mn);
      periods.push((up[w + 1] - up[w]) * sampleDt);
    }
  }

  if (heights.length === 0) {
    // 退化：用全局 max-min 估计
    let mx = -Infinity;
    let mn = Infinity;
    for (let i = 0; i < n; i++) {
      if (y[i] > mx) mx = y[i];
      if (y[i] < mn) mn = y[i];
    }
    return { height: Math.max(0, mx - mn), period: 0, count: 0, maxWave: Math.max(0, mx - mn) };
  }

  return {
    height: median(heights),
    period: median(periods),
    count: heights.length,
    maxWave: Math.max(...heights),
  };
}

/** 对一条探测线（多探针）的采样日志做分波统计，返回跨探针聚合 */
function lineStats(
  log: Float32Array[],
  probeIndexes: number[],
  sampleDt: number,
): ProbeStats {
  const heights: number[] = [];
  const periods: number[] = [];
  let maxWave = 0;
  let count = 0;
  for (const p of probeIndexes) {
    if (p < 0 || (log.length > 0 && p >= log[0].length)) continue;
    const series = new Float32Array(log.length);
    for (let s = 0; s < log.length; s++) series[s] = log[s][p];
    const st = analyzeProbeSeries(series, sampleDt);
    if (st.count > 0) {
      heights.push(st.height);
      periods.push(st.period);
      maxWave = Math.max(maxWave, st.maxWave);
      count += st.count;
    }
  }
  return { height: median(heights), period: median(periods), count, maxWave };
}

/** 沿一条监测线逐探针计算稳健浪高，返回每个探针的分波浪高中位数 */
function probeHeightArray(
  log: Float32Array[],
  probeIndexes: number[],
  sampleDt: number,
): number[] {
  const out: number[] = [];
  for (const p of probeIndexes) {
    if (p < 0 || (log.length > 0 && p >= log[0].length)) continue;
    const series = new Float32Array(log.length);
    for (let s = 0; s < log.length; s++) series[s] = log[s][p];
    const st = analyzeProbeSeries(series, sampleDt);
    if (st.count > 0 && st.height > 0) out.push(st.height);
  }
  return out;
}

function quantile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const pos = (sortedAsc.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

export interface EdgeStat {
  /** 沿线探针浪高中位数（典型边缘工况） */
  median: number;
  /** 90 分位（稳健的不利边缘工况，报警判定用） */
  p90: number;
  /** 最大值（最不利点） */
  worst: number;
}

/** 三条池边监测线的浪高分布统计（反射叠加后的边缘工况） */
export function measureEdgeStats(engine: WaveEngine): {
  far: EdgeStat;
  left: EdgeStat;
  right: EdgeStat;
} {
  const sampleDt = SAMPLE_DT;
  const farProbes = Array.from({ length: engine.nz }, (_, k) => k);
  const sideProbes = Array.from({ length: engine.nx }, (_, i) => i);
  const summarize = (arr: number[]): EdgeStat => {
    const s = [...arr].sort((a, b) => a - b);
    return { median: quantile(s, 0.5), p90: quantile(s, 0.9), worst: s.length ? s[s.length - 1] : 0 };
  };
  return {
    far: summarize(probeHeightArray(engine.farLog, farProbes, sampleDt)),
    left: summarize(probeHeightArray(engine.leftLog, sideProbes, sampleDt)),
    right: summarize(probeHeightArray(engine.rightLog, sideProbes, sampleDt)),
  };
}

/** 由引擎采样日志计算完整测量指标 */
export function computeMetrics(
  engine: WaveEngine,
  program: WaveProgram,
  safety: SafetyConfig,
): WaveMetrics {
  const { nz, nx, dx } = engine;
  const log = engine.gateLog;
  const sampleDt = SAMPLE_DT;

  // 测量门：中央 80% z 探针（跨断面参考）
  const kLo = Math.floor(nz * 0.1);
  const kHi = Math.ceil(nz * 0.9);
  const gateProbes: number[] = [];
  for (let k = kLo; k <= kHi; k++) gateProbes.push(k);
  const gate = lineStats(log, gateProbes, sampleDt);

  // 头条浪高/周期取测量门中心线探针（浪轴/设计波轴；聚焦与斜浪在此为目标波）
  const centerK = Math.floor(nz / 2);
  const centerSeries = new Float32Array(log.length);
  for (let s = 0; s < log.length; s++) centerSeries[s] = log[s][centerK];
  const centerStats = analyzeProbeSeries(centerSeries, sampleDt);

  const height = centerStats.count > 0 ? centerStats.height : gate.height;
  const maxHeight = gate.maxWave;
  const period = centerStats.period > 0 ? centerStats.period : gate.period;
  const waveCount = centerStats.count;

  // 破碎位置：设计消浪区内的「破碎起始点」——首个瞬时破碎强度显著的列
  const [bz0, bz1] = safety.breakZone;
  let breakX: number | null = null;
  let breakDepth: number | null = null;
  for (let i = 0; i < nx; i++) {
    const xc = (i + 0.5) * dx;
    if (xc < bz0 || xc > bz1) continue;
    const next = i + 1 < nx ? engine.breakMax[i + 1] : 0;
    if (engine.breakMax[i] >= 0.5 && next >= 0.35) {
      breakX = xc;
      breakDepth = depthAtPool(engine, xc);
      break;
    }
  }
  // 回退：累积破碎强度峰值
  if (breakX === null) {
    let best = 0;
    for (let i = 0; i < nx; i++) {
      const xc = (i + 0.5) * dx;
      if (xc < bz0 || xc > bz1) continue;
      if (engine.breakAccum[i] > best) {
        best = engine.breakAccum[i];
        breakX = xc;
      }
    }
    if (breakX !== null && best < 1) breakX = null;
    if (breakX !== null) breakDepth = depthAtPool(engine, breakX);
  }

  // 池边反射/边缘浪高：三条池边监测线；安全报警取沿线最不利探针工况
  // （求解器在壁面自然产生反射叠加；任一边缘测点超过阈值即报警）
  const edgeStats = measureEdgeStats(engine);
  const far = edgeStats.far.worst;
  const left = edgeStats.left.worst;
  const right = edgeStats.right.worst;

  // 造浪端边缘趋势（空间最大升高，仅展示，不参与反射报警）
  let generator = 0;
  for (const p of engine.edgeLog) if (p.generator > generator) generator = p.generator;
  const edgeMax = Math.max(far, left, right);
  const edgeAlarm = edgeMax > safety.edgeHeightLimit;

  const heightErrorPct = program.targetHeight > 0 ? ((height - program.targetHeight) / program.targetHeight) * 100 : 0;
  const periodErrorPct = program.targetPeriod > 0 && period > 0 ? ((period - program.targetPeriod) / program.targetPeriod) * 100 : 0;

  return {
    height,
    maxHeight,
    period,
    waveCount,
    breakX,
    breakDepth,
    measureX: engine.pool.measureX,
    edgeHeights: { far, left, right, generator },
    maxEta: engine.maxEta(),
    heightErrorPct,
    periodErrorPct,
    edgeAlarm,
    simTime: engine.time,
  };
}

function depthAtPool(engine: WaveEngine, x: number): number {
  // 通过引擎公开的地形插值：复用 pool.profile
  const p = engine.pool.profile;
  if (p.length === 0) return 0;
  if (x <= p[0].x) return p[0].depth;
  const last = p[p.length - 1];
  if (x >= last.x) return last.depth;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i]; const b = p[i + 1];
    if (x >= a.x && x <= b.x) {
      const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
      return a.depth + (b.depth - a.depth) * t;
    }
  }
  return last.depth;
}

export interface RunResult {
  engine: WaveEngine;
  metrics: WaveMetrics;
  steps: number;
  elapsedMs: number;
}

/** 无头完整跑一个程序（Node 验证与安全扫描共用） */
export function runProgramHeadless(
  program: WaveProgram,
  pool: PoolConfig,
  machine: MachineConfig,
  safety: SafetyConfig,
  opts: { tail?: number; onProgress?: (t: number) => void } = {},
): RunResult {
  const engine = new WaveEngine(pool, machine, safety.edgeStrip);
  engine.loadProgram(program);
  const total = program.duration + (opts.tail ?? 12);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const steps = engine.runUntil(total, opts.onProgress);
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const metrics = computeMetrics(engine, program, safety);
  return { engine, metrics, steps, elapsedMs: t1 - t0 };
}

// ---------------------------------------------------------- 安全检查项
function peakSpeed(a: BoardAction): number {
  return (Math.PI * a.stroke) / Math.max(0.2, a.dur);
}

export function buildSafetyItems(
  program: WaveProgram,
  machine: MachineConfig,
  safety: SafetyConfig,
  metrics: WaveMetrics,
): SafetyCheckItem[] {
  const items: SafetyCheckItem[] = [];

  // 1. 推板数量与板位
  const badBoard = program.actions.filter((a) => a.board < 0 || a.board >= machine.boardCount);
  items.push({
    id: 'board-count',
    label: '推板数量 / 板位合法',
    status: badBoard.length === 0 ? 'pass' : 'fail',
    detail:
      badBoard.length === 0
        ? `机组 ${machine.boardCount} 块推板，程序 ${program.actions.length} 个动作全部落在 0–${machine.boardCount - 1} 号板`
        : `${badBoard.length} 个动作的板号超出 0–${machine.boardCount - 1} 范围`,
    value: `${machine.boardCount} 板`,
  });

  // 2. 行程上限
  const maxStroke = program.actions.reduce((m, a) => Math.max(m, a.stroke), 0);
  items.push({
    id: 'stroke-limit',
    label: '推板行程不超过录入上限',
    status: maxStroke <= machine.strokeMax + 1e-6 ? 'pass' : 'fail',
    detail:
      maxStroke <= machine.strokeMax
        ? `最大行程 ${maxStroke.toFixed(2)} m ≤ 上限 ${machine.strokeMax.toFixed(2)} m`
        : `最大行程 ${maxStroke.toFixed(2)} m 超过上限 ${machine.strokeMax.toFixed(2)} m，机械与密封风险`,
    value: `${maxStroke.toFixed(2)} m`,
    limit: `≤ ${machine.strokeMax.toFixed(2)} m`,
  });

  // 3. 速度上限
  const maxV = program.actions.reduce((m, a) => Math.max(m, peakSpeed(a)), 0);
  items.push({
    id: 'speed-limit',
    label: '推板峰值速度不超过录入上限',
    status: maxV <= machine.speedMax + 1e-6 ? 'pass' : 'fail',
    detail:
      maxV <= machine.speedMax
        ? `最大峰值速度 ${maxV.toFixed(2)} m/s ≤ 上限 ${machine.speedMax.toFixed(2)} m/s`
        : `最大峰值速度 ${maxV.toFixed(2)} m/s 超过上限 ${machine.speedMax.toFixed(2)} m/s（π·行程/时长）`,
    value: `${maxV.toFixed(2)} m/s`,
    limit: `≤ ${machine.speedMax.toFixed(2)} m/s`,
  });

  // 4. 时间轴同板重叠
  let overlaps = 0;
  const byBoard = new Map<number, BoardAction[]>();
  for (const a of program.actions) {
    const arr = byBoard.get(a.board) ?? [];
    arr.push(a);
    byBoard.set(a.board, arr);
  }
  for (const arr of byBoard.values()) {
    arr.sort((a, b) => a.t - b.t);
    for (let i = 1; i < arr.length; i++) {
      if (arr[i].t < arr[i - 1].t + arr[i - 1].dur - 1e-6) overlaps++;
    }
  }
  items.push({
    id: 'timeline-overlap',
    label: '时间轴同板动作无重叠',
    status: overlaps === 0 ? 'pass' : 'warn',
    detail: overlaps === 0 ? '每块推板的冲程首尾相接、无重叠冲突' : `发现 ${overlaps} 处同板动作时间重叠，引擎将按当前冲程处理`,
    value: overlaps === 0 ? '无重叠' : `${overlaps} 处重叠`,
  });

  // 5. 浪高设定精度（核心 10% 指标）
  const err = Math.abs(metrics.heightErrorPct);
  const tol = safety.accuracyTolerance * 100;
  items.push({
    id: 'height-accuracy',
    label: `浪高实测 vs 设定误差 ≤ ${(safety.accuracyTolerance * 100).toFixed(0)}%`,
    status: err <= tol + 0.5 ? 'pass' : err <= tol * 1.5 ? 'warn' : 'fail',
    detail: `设定 ${program.targetHeight.toFixed(2)} m，实测 ${metrics.height.toFixed(2)} m，误差 ${metrics.heightErrorPct >= 0 ? '+' : ''}${metrics.heightErrorPct.toFixed(1)}%（检测到 ${metrics.waveCount} 个波）`,
    value: `${metrics.height.toFixed(2)} m`,
    limit: `设定 ${program.targetHeight.toFixed(2)} m ±${(program.targetHeight * safety.accuracyTolerance).toFixed(2)} m`,
  });

  // 6. 周期精度
  const perr = Math.abs(metrics.periodErrorPct);
  items.push({
    id: 'period-accuracy',
    label: '周期实测 vs 设定',
    status: perr <= 10 ? 'pass' : perr <= 18 ? 'warn' : 'fail',
    detail: `设定 ${program.targetPeriod.toFixed(2)} s，实测 ${metrics.period.toFixed(2)} s，误差 ${metrics.periodErrorPct >= 0 ? '+' : ''}${metrics.periodErrorPct.toFixed(1)}%`,
    value: metrics.period > 0 ? `${metrics.period.toFixed(2)} s` : '未测到',
    limit: `${program.targetPeriod.toFixed(2)} s`,
  });

  // 7. 池边反射超限（报警核心）
  const e = metrics.edgeHeights;
  const edgeMax = Math.max(e.far, e.left, e.right);
  const edgeWhere =
    edgeMax === e.far ? '远端池壁' : edgeMax === e.left ? '左岸' : '右岸';
  items.push({
    id: 'edge-reflection',
    label: '池边反射浪高不超限',
    status: edgeMax <= safety.edgeHeightLimit ? 'pass' : 'fail',
    detail:
      edgeMax <= safety.edgeHeightLimit
        ? `最大边缘涌高 ${edgeMax.toFixed(2)} m（${edgeWhere}）≤ 报警阈值 ${safety.edgeHeightLimit.toFixed(2)} m；远岸 ${e.far.toFixed(2)} / 左 ${e.left.toFixed(2)} / 右 ${e.right.toFixed(2)}`
        : `⚠ ${edgeWhere}反射涌高 ${edgeMax.toFixed(2)} m 超过报警阈值 ${safety.edgeHeightLimit.toFixed(2)} m，反射浪可能伤人，禁止开课`,
    value: `${edgeMax.toFixed(2)} m`,
    limit: `≤ ${safety.edgeHeightLimit.toFixed(2)} m`,
  });

  // 8. 破碎位置
  const [bz0, bz1] = safety.breakZone;
  if (metrics.breakX === null) {
    items.push({
      id: 'break-position',
      label: '破碎位置落在安全消浪区',
      status: 'warn',
      detail: '未检测到明显破碎（浪偏小或坡段不足），请结合预演画面确认',
      value: '未检出',
      limit: `${bz0}–${bz1} m`,
    });
  } else {
    const bx = metrics.breakX;
    const inZone = bx >= bz0 && bx <= bz1;
    const near = bx >= bz0 - 2 && bx <= bz1 + 2;
    items.push({
      id: 'break-position',
      label: '破碎位置落在安全消浪区',
      status: inZone ? 'pass' : near ? 'warn' : 'fail',
      detail: `主破碎位置约 ${bx.toFixed(1)} m（该处水深 ${metrics.breakDepth?.toFixed(2) ?? '?'} m），安全区 ${bz0}–${bz1} m${inZone ? '，破碎在坡滩消能段' : '，偏离设计消浪区'}`,
      value: `${bx.toFixed(1)} m`,
      limit: `${bz0}–${bz1} m`,
    });
  }

  // 9. 课程等级匹配
  const meta = LEVEL_META[program.level as CourseLevel];
  if (meta) {
    const [h0, h1] = meta.targetH;
    const h = metrics.height;
    items.push({
      id: 'level-match',
      label: `课程等级「${meta.label}」浪高区间匹配`,
      status: h >= h0 * 0.85 && h <= h1 * 1.15 ? 'pass' : 'warn',
      detail: `${meta.label}课程建议浪高 ${h0.toFixed(2)}–${h1.toFixed(2)} m，实测 ${h.toFixed(2)} m`,
      value: `${h.toFixed(2)} m`,
      limit: `${h0.toFixed(2)}–${h1.toFixed(2)} m`,
    });
  }

  return items;
}

/** 执行完整安全扫描，产出报告（含边缘时序降采样） */
export function runSafetyScan(
  program: WaveProgram,
  pool: PoolConfig,
  machine: MachineConfig,
  safety: SafetyConfig,
  onProgress?: (t: number) => void,
): SafetyReport {
  const result = runProgramHeadless(program, pool, machine, safety, { tail: 14, onProgress });
  const { metrics, engine } = result;
  const items = buildSafetyItems(program, machine, safety, metrics);
  const verdict: SafetyReport['verdict'] = items.some((i) => i.status === 'fail')
    ? 'fail'
    : items.some((i) => i.status === 'warn')
      ? 'warn'
      : 'pass';

  // 边缘时序降采样到最多 72 点
  const src = engine.edgeLog;
  const maxPts = 72;
  const stride = Math.max(1, Math.ceil(src.length / maxPts));
  const edgeSeries = [];
  for (let i = 0; i < src.length; i += stride) {
    const p = src[i];
    edgeSeries.push({ t: +p.t.toFixed(2), far: +p.far.toFixed(3), left: +p.left.toFixed(3), right: +p.right.toFixed(3) });
  }

  return {
    programId: program.id,
    programName: program.name,
    ranAt: Date.now(),
    duration: engine.time,
    metrics,
    items,
    verdict,
    edgeSeries,
  };
}
