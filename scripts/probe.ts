/* 临时边缘阈值调参探针 */
import { DEFAULT_MACHINE, DEFAULT_POOL, DEFAULT_SAFETY } from '../src/core/defaults';
import { COURSE_SPECS, buildProgramFromSpec, buildStressProgram, calibrateProgram } from '../src/sim/programs';
import { WaveEngine } from '../src/sim/waveEngine';
import { computeMetrics, measureEdgeStats } from '../src/sim/analysis';

function run(prog: ReturnType<typeof buildProgramFromSpec>, tail: number) {
  const eng = new WaveEngine(DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY.edgeStrip);
  eng.loadProgram(prog);
  eng.runUntil(prog.duration + tail);
  return { eng, m: computeMetrics(eng, prog, DEFAULT_SAFETY), e: measureEdgeStats(eng) };
}

function edgeStr(e: ReturnType<typeof measureEdgeStats>): string {
  const f = (s: { median: number; p90: number; worst: number }) =>
    `med=${s.median.toFixed(2)} p90=${s.p90.toFixed(2)} worst=${s.worst.toFixed(2)}`;
  return `FAR[${f(e.far)}] LEFT[${f(e.left)}] RIGHT[${f(e.right)}]`;
}

for (const spec of COURSE_SPECS) {
  const raw = buildProgramFromSpec(spec, DEFAULT_POOL, DEFAULT_MACHINE);
  const cal = calibrateProgram(raw, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, { iterations: 3, tail: 10 });
  const { m, e } = run(cal.program, 14);
  console.log(`COURSE ${spec.key}: H中心=${m.height.toFixed(3)} err=${m.heightErrorPct.toFixed(1)}% breakX=${m.breakX?.toFixed(1)}`);
  console.log(`   ${edgeStr(e)}`);
}
const stress = buildStressProgram(DEFAULT_POOL, DEFAULT_MACHINE);
{
  const { m, e } = run(stress, 16);
  console.log(`STRESS: H中心=${m.height.toFixed(3)} breakX=${m.breakX?.toFixed(1)}`);
  console.log(`   ${edgeStr(e)}`);
}
// 再测一个中等偏强 sync（H=0.9 标定）作为课程上界参考
{
  const spec = { key: 's9', name: '', level: 'advanced' as const, targetHeight: 0.9, targetPeriod: 5.0, waves: 5, pattern: 'sync' as const, leadIn: 2, note: '' };
  const raw = buildProgramFromSpec(spec, DEFAULT_POOL, DEFAULT_MACHINE);
  const cal = calibrateProgram(raw, DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY, { iterations: 2, tail: 8 });
  const { m, e } = run(cal.program, 10);
  console.log(`SYNC-H0.9(cal): H=${m.height.toFixed(3)} err=${m.heightErrorPct.toFixed(1)}%`);
  console.log(`   ${edgeStr(e)}`);
}
