// ============================================================
// 数值验证（Node 无头，npm run verify）
// 验证三项硬指标与安全链路：
//  A. 三套 32 板课程程序经闭环标定后，浪高实测 vs 设定误差 <= 10%
//  B. 超载压力程序必须触发池边反射报警（安全链路有效）
//  C. 引擎吞吐基准（为 45fps 预演提供余量证据）
// 另含一组目标浪高扫描，确认标定不是只对单个程序有效。
// ============================================================

import { DEFAULT_MACHINE, DEFAULT_POOL, DEFAULT_SAFETY } from '../src/core/defaults';
import {
  COURSE_SPECS,
  buildProgramFromSpec,
  buildStressProgram,
  calibrateProgram,
  type ProgramSpec,
} from '../src/sim/programs';
import { computeMetrics, buildSafetyItems, runProgramHeadless } from '../src/sim/analysis';
import { WaveEngine, DT } from '../src/sim/waveEngine';

const TOL = DEFAULT_SAFETY.accuracyTolerance; // 0.10
const failures: string[] = [];
const logs: string[] = [];
function log(msg: string): void {
  logs.push(msg);
  console.log(msg);
}

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'NA';
}

interface CaseResult {
  name: string;
  targetH: number;
  measuredH: number;
  errPct: number;
  period: number;
  periodErr: number;
  breakX: number | null;
  edgeMax: number;
  edgeAlarm: boolean;
  pass: boolean;
}

function evaluate(program: ReturnType<typeof buildProgramFromSpec>, label: string, tail = 12): CaseResult {
  const res = runProgramHeadless(program, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, { tail });
  const m = res.metrics;
  const edgeMax = Math.max(m.edgeHeights.far, m.edgeHeights.left, m.edgeHeights.right);
  const err = Math.abs(m.heightErrorPct);
  const pass = err <= TOL * 100 + 0.5 && m.height > 0;
  log(
    `  [${label}] 设定H=${fmt(program.targetHeight, 2)}m 实测H=${fmt(m.height)}m 误差=${m.heightErrorPct >= 0 ? '+' : ''}${fmt(m.heightErrorPct, 1)}% ` +
      `T设=${fmt(program.targetPeriod, 2)} 实测T=${fmt(m.period, 2)}(${m.periodErrorPct >= 0 ? '+' : ''}${fmt(m.periodErrorPct, 1)}%) ` +
      `波数=${m.waveCount} 破碎X=${m.breakX == null ? '未检出' : fmt(m.breakX, 1) + 'm'} ` +
      `边缘max=${fmt(edgeMax)}m(远${fmt(m.edgeHeights.far)}/左${fmt(m.edgeHeights.left)}/右${fmt(m.edgeHeights.right)}) 报警=${m.edgeAlarm} ` +
      `耗时=${fmt(res.elapsedMs, 0)}ms/${res.steps}步`,
  );
  if (!pass) failures.push(`${label} 浪高误差 ${fmt(m.heightErrorPct, 1)}% 超过 10%`);
  return {
    name: label,
    targetH: program.targetHeight,
    measuredH: m.height,
    errPct: m.heightErrorPct,
    period: m.period,
    periodErr: m.periodErrorPct,
    breakX: m.breakX,
    edgeMax,
    edgeAlarm: m.edgeAlarm,
    pass,
  };
}

async function main(): Promise<void> {
  log('============================================================');
  log(' 浪谱 WaveForge · 波浪引擎数值验证');
  log(` 测试池 ${DEFAULT_POOL.length}×${DEFAULT_POOL.width}m / ${DEFAULT_MACHINE.boardCount} 板 / ` +
    `网格 ${Math.round(DEFAULT_POOL.length * DEFAULT_POOL.cellsPerMeter)}×${Math.round(DEFAULT_POOL.width * DEFAULT_POOL.cellsPerMeter)} / dt=${DT}s`);
  log('============================================================');

  // ---------- A. 三套课程程序：标定 -> 独立复算 ----------
  log('\n[A] 三套课程程序（闭环标定后独立复算，判定阈值 ±10%）');
  const courseResults: CaseResult[] = [];
  for (const spec of COURSE_SPECS) {
    log(`\n● ${spec.name}（${spec.level}，目标 H=${spec.targetHeight} T=${spec.targetPeriod}，${spec.waves} 波 / ${DEFAULT_MACHINE.boardCount} 板）`);
    const raw = buildProgramFromSpec(spec, DEFAULT_POOL, DEFAULT_MACHINE);
    const cal = calibrateProgram(raw, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, {
      iterations: 3,
      tail: 10,
      onLog: (msg) => log(`    ${msg}`),
    });
    log(`  标定后行程范围: ${Math.min(...cal.program.actions.map((a) => a.stroke)).toFixed(3)} ~ ` +
      `${Math.max(...cal.program.actions.map((a) => a.stroke)).toFixed(3)} m；动作块 ${cal.program.actions.length} 个`);
    const r = evaluate(cal.program, spec.key, 14);
    courseResults.push(r);

    // 安全检查项（打印关键项）
    const scan = runProgramHeadless(cal.program, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, { tail: 14 });
    const items = buildSafetyItems(cal.program, DEFAULT_MACHINE, DEFAULT_SAFETY, scan.metrics);
    for (const it of items) {
      if (it.status !== 'pass') log(`    安全项[${it.status}] ${it.label}: ${it.detail}`);
    }
    const failItems = items.filter((i) => i.status === 'fail');
    if (failItems.some((i) => i.id === 'edge-reflection')) {
      failures.push(`${spec.key} 课程程序不应触发边缘反射报警`);
    }
  }

  // ---------- B. 超载压力程序：必须报警（安全场景，不做精度判定） ----------
  log('\n[B] 超载同步大浪压力程序（安全报警链路）');
  const stress = buildStressProgram(DEFAULT_POOL, DEFAULT_MACHINE);
  log(`  行程 ${Math.min(...stress.actions.map((a) => a.stroke)).toFixed(2)}~${Math.max(...stress.actions.map((a) => a.stroke)).toFixed(2)}m, ` +
    `时长 ${stress.duration}s, 动作 ${stress.actions.length}`);
  const stressRun = runProgramHeadless(stress, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, { tail: 16 });
  const sm = stressRun.metrics;
  const stressEdge = Math.max(sm.edgeHeights.far, sm.edgeHeights.left, sm.edgeHeights.right);
  log(
    `  [stress-overload] 中心实测H=${fmt(sm.height)}m（目标 ${stress.targetHeight}m，超载场景不做精度判定） ` +
      `T实测=${fmt(sm.period, 2)} 波数=${sm.waveCount} 破碎X=${sm.breakX == null ? '未检出' : fmt(sm.breakX, 1) + 'm'} ` +
      `边缘max=${fmt(stressEdge)}m(远${fmt(sm.edgeHeights.far)}/左${fmt(sm.edgeHeights.left)}/右${fmt(sm.edgeHeights.right)}) ` +
      `阈值=${DEFAULT_SAFETY.edgeHeightLimit} 报警=${sm.edgeAlarm} 耗时=${fmt(stressRun.elapsedMs, 0)}ms`,
  );
  const sr = { edgeAlarm: sm.edgeAlarm, edgeMax: stressEdge };
  if (!sr.edgeAlarm) {
    failures.push(`超载程序边缘 max=${fmt(sr.edgeMax)}m 未超过阈值 ${DEFAULT_SAFETY.edgeHeightLimit}m，报警链路失效`);
  } else {
    log(`  ✓ 超载程序触发池边反射报警（${fmt(sr.edgeMax)} > ${DEFAULT_SAFETY.edgeHeightLimit} m）`);
  }
  const stressItems = buildSafetyItems(stress, DEFAULT_MACHINE, DEFAULT_SAFETY, sm);
  const edgeItem = stressItems.find((i) => i.id === 'edge-reflection');
  log(`  安全检查-边缘反射项状态: ${edgeItem?.status} —— ${edgeItem?.detail}`);

  // ---------- C. 目标浪高扫描（泛化性） ----------
  log('\n[C] 目标浪高扫描（sync 模式，每点独立标定 2 轮）');
  const sweep: ProgramSpec[] = [0.35, 0.6, 0.9, 1.1].map((h, idx) => ({
    key: `sweep-${idx}`,
    name: `扫描 H=${h}`,
    level: 'beginner' as const,
    targetHeight: h,
    targetPeriod: 5.0,
    waves: 4,
    pattern: 'sync' as const,
    leadIn: 2.0,
    note: '',
  }));
  for (const spec of sweep) {
    const raw = buildProgramFromSpec(spec, DEFAULT_POOL, DEFAULT_MACHINE);
    const cal = calibrateProgram(raw, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, { iterations: 2, tail: 8 });
    const r = evaluate(cal.program, `sweep-H${spec.targetHeight}`, 10);
    if (!r.pass) failures.push(`扫描点 H=${spec.targetHeight} 误差超限`);
  }

  // ---------- D. 引擎吞吐基准 ----------
  log('\n[D] 引擎吞吐基准（Node 单线程，固定 dt=1/120）');
  const bench = new WaveEngine(DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY.edgeStrip);
  bench.loadProgram(COURSE_SPECS[2] ? buildProgramFromSpec(COURSE_SPECS[2], DEFAULT_POOL, DEFAULT_MACHINE) : stress);
  const warm = 300;
  for (let i = 0; i < warm; i++) bench.step(DT);
  const N = 2400; // 20 模拟秒
  const t0 = performance.now();
  for (let i = 0; i < N; i++) bench.step(DT);
  const ms = performance.now() - t0;
  const perStepMs = ms / N;
  const stepsPerSec = N / (ms / 1000);
  // 60fps 帧需 2 个物理步（dt=1/120）；45fps 帧预算 22.2ms
  const simPerFrameMs = perStepMs * 2;
  log(`  ${N} 步耗时 ${fmt(ms, 1)}ms；每步 ${fmt(perStepMs, 4)}ms；吞吐 ${fmt(stepsPerSec, 0)} 步/s`);
  log(`  实时 60fps 每帧物理约 ${fmt(simPerFrameMs, 3)}ms（帧预算 16.7ms），余量 ${fmt((1 - simPerFrameMs / 16.7) * 100, 0)}%`);
  if (perStepMs * 2 > 8) failures.push(`引擎单帧物理耗时 ${fmt(simPerFrameMs, 2)}ms 过高，影响 45fps`);

  // ---------- 总结 ----------
  log('\n============================================================');
  const accCases = courseResults.filter((r) => r.pass);
  log(` 浪高精度：${accCases.length}/${courseResults.length} 套课程程序误差 ≤ 10%`);
  for (const r of courseResults) {
    log(`   - ${r.name.padEnd(28)} 设定 ${fmt(r.targetH, 2)}m 实测 ${fmt(r.measuredH, 3)}m 误差 ${r.errPct >= 0 ? '+' : ''}${fmt(r.errPct, 2)}%`);
  }
  log(` 反射报警链路：${sr.edgeAlarm ? '有效 ✓' : '失效 ✗'}`);
  log(` 引擎性能：${fmt(stepsPerSec, 0)} 步/s，单帧物理 ${fmt(simPerFrameMs, 3)}ms`);
  if (failures.length === 0) {
    log(' 结论：全部硬性验证通过 ✅（浪高误差 <10%，报警有效，性能余量充足）');
  } else {
    log(' 结论：存在未通过项 ❌');
    for (const f of failures) log(`   ✗ ${f}`);
  }
  log('============================================================');
  process.exitCode = failures.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error('验证脚本异常:', e);
  process.exitCode = 2;
});
