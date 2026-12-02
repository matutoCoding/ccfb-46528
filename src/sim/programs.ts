// ============================================================
// 浪型程序工厂：按课程/模式生成 32 板时间轴动作，并提供浪高闭环标定
// 标定原理：同一引擎无头复算 -> 测量门实测 H -> 按 H_set/H_meas 整体修正行程
// （测量门位于深水区、线性传播段，幅值近似线性，1–2 次迭代即可把误差压到 <5%）
// ============================================================

import type {
  BoardAction,
  CourseLevel,
  MachineConfig,
  PatternId,
  PoolConfig,
  SafetyConfig,
  WaveProgram,
} from '../core/types';
import { uid } from '../core/types';
import { runProgramHeadless } from './analysis';

export interface ProgramSpec {
  key: string;
  name: string;
  level: CourseLevel;
  targetHeight: number;
  targetPeriod: number;
  waves: number;
  pattern: PatternId;
  leadIn: number;
  note: string;
  /** 相位偏移强度系数（秒），由 pattern 决定默认形状 */
  phaseAmp?: number;
}

/** 三套课程测试程序（自建，32 板） */
export const COURSE_SPECS: ProgramSpec[] = [
  {
    key: 'course-beginner',
    name: '初级课程 · 平推长涌',
    level: 'beginner',
    targetHeight: 0.45,
    targetPeriod: 6.0,
    waves: 5,
    pattern: 'sync',
    leadIn: 2.0,
    note: '32 板同相同步、小浪长周期，浪面整齐，适合初级学员起乘与站板平衡。',
  },
  {
    key: 'course-intermediate',
    name: '中级课程 · 阶梯排浪',
    level: 'intermediate',
    targetHeight: 0.72,
    targetPeriod: 5.2,
    waves: 6,
    pattern: 'stagger',
    leadIn: 2.0,
    note: '推板沿宽度线性阶梯延迟，形成略带角度的排浪，练习切浪与转向。',
  },
  {
    key: 'course-advanced',
    name: '高级课程 · 中心聚焦 A 字浪',
    level: 'advanced',
    targetHeight: 1.0,
    targetPeriod: 4.4,
    waves: 6,
    pattern: 'focus',
    leadIn: 2.0,
    note: '中间板领先、两侧滞后，波峰向中心聚焦成 A 字卷浪，供高级学员走板扣浪。',
  },
];

/** 安全演示用超载程序（强相干同步大浪、满行程、短周期、多波列，用于验证池边反射报警） */
export const STRESS_SPEC: ProgramSpec = {
  key: 'stress-overload',
  name: '安全测试 · 超载同步大浪（勿开课）',
  level: 'advanced',
  targetHeight: 1.4,
  targetPeriod: 3.4,
  waves: 10,
  pattern: 'sync',
  leadIn: 1.5,
  note: '用于安全检查演练：行程打满 1.5m、短周期、10 列强相干浪，制造池边浪高/反射超限场景。',
};

/** 厂家固定程序（编辑器中可一键载入的几套原厂时序） */
export const FACTORY_SPECS: ProgramSpec[] = [
  {
    key: 'factory-f1',
    name: '厂家 F1 · 长涌',
    level: 'beginner',
    targetHeight: 0.4,
    targetPeriod: 6.5,
    waves: 6,
    pattern: 'factory1',
    leadIn: 2.5,
    note: '厂家固定程序 F1：低幅长周期持续涌浪。',
  },
  {
    key: 'factory-f2',
    name: '厂家 F2 · 节拍排浪',
    level: 'intermediate',
    targetHeight: 0.65,
    targetPeriod: 5.0,
    waves: 7,
    pattern: 'factory2',
    leadIn: 2.0,
    note: '厂家固定程序 F2：中等周期、逐板接力的节拍排浪。',
  },
  {
    key: 'factory-f3',
    name: '厂家 F3 · 强卷浪',
    level: 'advanced',
    targetHeight: 0.95,
    targetPeriod: 4.2,
    waves: 6,
    pattern: 'factory3',
    leadIn: 2.0,
    note: '厂家固定程序 F3：大行程短周期、中心聚焦强卷浪。',
  },
];

/** 每块板的相位时间偏移（秒）：正=延迟动作 */
export function phaseOffset(pattern: PatternId, b: number, boardCount: number, ampOverride?: number): number {
  const nb = boardCount;
  const u = nb > 1 ? b / (nb - 1) - 0.5 : 0; // -0.5 .. 0.5
  const c = nb > 1 ? (b - (nb - 1) / 2) / ((nb - 1) / 2) : 0; // -1 .. 1
  switch (pattern) {
    case 'sync':
      return 0;
    case 'stagger':
      return u * 0.5; // ±0.25s 柔和线性阶梯（整齐斜排，边缘反射可控）
    case 'diagonal':
      return u * (ampOverride ?? 2.4); // ±1.2s 强对角
    case 'focus':
      return 0.4 * c * c; // 中心 0、两侧 +0.4s（温和 A 字聚焦）
    case 'factory1':
      return u * 0.4; // 近乎同步的长涌
    case 'factory2':
      return u * 1.0; // 明显逐板接力
    case 'factory3':
      return 0.8 * c * c + u * 0.3; // 聚焦 + 轻微斜
    default:
      return 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

let actionCounter = 0;
function makeAction(board: number, t: number, dur: number, stroke: number, label: string): BoardAction {
  actionCounter++;
  return {
    id: `act_${Date.now().toString(36)}_${actionCounter}_${Math.random().toString(36).slice(2, 6)}`,
    board,
    t: Math.round(t * 1000) / 1000,
    dur: Math.round(dur * 1000) / 1000,
    stroke: Math.round(stroke * 10000) / 10000,
    label,
  };
}

/** 由规格构建一个程序（行程用粗略增益初估，后续可闭环标定） */
export function buildProgramFromSpec(
  spec: ProgramSpec,
  pool: PoolConfig,
  machine: MachineConfig,
  opts: { strokeScale?: number; id?: string; builtin?: boolean } = {},
): WaveProgram {
  const nb = machine.boardCount;
  const T = spec.targetPeriod;
  const dur = T; // 一次推板冲程（推出+回位）时长 ≈ 目标周期
  const roughGain = machine.calibGain > 0 ? machine.calibGain : 0.9;
  const stroke0 = clamp((spec.targetHeight / roughGain) * (opts.strokeScale ?? 1), machine.strokeMin, machine.strokeMax);

  const actions: BoardAction[] = [];
  let maxPhase = 0;
  for (let w = 0; w < spec.waves; w++) {
    const base = spec.leadIn + w * T;
    for (let b = 0; b < nb; b++) {
      const phi = phaseOffset(spec.pattern, b, nb, spec.phaseAmp);
      if (phi > maxPhase) maxPhase = phi;
      actions.push(makeAction(b, base + phi, dur, stroke0, `${spec.pattern}·w${w + 1}`));
    }
  }
  const lastEnd = spec.leadIn + (spec.waves - 1) * T + maxPhase + dur;
  const now = Date.now();
  return {
    id: opts.id ?? uid('prog'),
    name: spec.name,
    level: spec.level,
    targetHeight: spec.targetHeight,
    targetPeriod: spec.targetPeriod,
    duration: Math.ceil(lastEnd * 10) / 10,
    actions,
    pattern: spec.pattern,
    calibrated: false,
    createdAt: now,
    updatedAt: now,
    builtin: opts.builtin ?? true,
    note: spec.note,
  };
}

export interface CalibrationResult {
  program: WaveProgram;
  measuredByIter: number[];
  errorByIterPct: number[];
}

/**
 * 浪高闭环标定：运行引擎 -> 实测 -> 按比例修正所有行程。
 * 迭代到误差 < 4% 或达到上限次数。返回标定后的程序（深拷贝，不改原对象）。
 */
export function calibrateProgram(
  program: WaveProgram,
  pool: PoolConfig,
  machine: MachineConfig,
  safety: SafetyConfig,
  opts: { iterations?: number; tail?: number; onLog?: (msg: string) => void } = {},
): CalibrationResult {
  const iterations = opts.iterations ?? 3;
  const tail = opts.tail ?? 10;
  const prog: WaveProgram = {
    ...program,
    actions: program.actions.map((a) => ({ ...a, id: a.id })),
  };
  const measuredByIter: number[] = [];
  const errorByIterPct: number[] = [];

  for (let iter = 0; iter < iterations; iter++) {
    const res = runProgramHeadless(prog, pool, machine, safety, { tail });
    const m = res.metrics;
    measuredByIter.push(m.height);
    errorByIterPct.push(m.heightErrorPct);
    opts.onLog?.(
      `标定第 ${iter + 1} 轮：设定 ${prog.targetHeight.toFixed(2)}m / 实测 ${m.height.toFixed(3)}m / 误差 ${m.heightErrorPct >= 0 ? '+' : ''}${m.heightErrorPct.toFixed(1)}%`,
    );
    if (m.height <= 1e-3) break;
    if (Math.abs(m.heightErrorPct) <= 4) {
      prog.calibrated = true;
      prog.lastMeasuredHeight = m.height;
      break;
    }
    const factor = clamp(prog.targetHeight / m.height, 0.4, 2.2);
    for (const a of prog.actions) {
      a.stroke = clamp(a.stroke * factor, machine.strokeMin, machine.strokeMax);
    }
    prog.calibrated = true;
    prog.lastMeasuredHeight = m.height;
  }
  prog.updatedAt = Date.now();
  return { program: prog, measuredByIter, errorByIterPct };
}

/** 生成三套已标定的课程种子程序（应用首次启动与验证脚本共用） */
export async function createSeedPrograms(
  pool: PoolConfig,
  machine: MachineConfig,
  safety: SafetyConfig,
  onProgress?: (msg: string) => void,
): Promise<WaveProgram[]> {
  const seeds: WaveProgram[] = [];
  for (const spec of COURSE_SPECS) {
    onProgress?.(`正在生成并标定「${spec.name}」…`);
    const raw = buildProgramFromSpec(spec, pool, machine);
    // 让 UI 有机会渲染进度
    await new Promise((r) => setTimeout(r, 0));
    const cal = calibrateProgram(raw, pool, machine, safety, {
      iterations: 3,
      tail: 10,
      onLog: onProgress,
    });
    seeds.push(cal.program);
  }
  return seeds;
}

/** 构造超载压力测试程序（不标定，供安全报警演示与验证） */
export function buildStressProgram(pool: PoolConfig, machine: MachineConfig): WaveProgram {
  return buildProgramFromSpec(STRESS_SPEC, pool, machine, { id: 'prog-stress-overload', builtin: true });
}

/** 载入厂家固定程序（返回未标定程序，编辑器可再标定/编辑） */
export function buildFactoryProgram(spec: ProgramSpec, pool: PoolConfig, machine: MachineConfig): WaveProgram {
  return buildProgramFromSpec(spec, pool, machine, { id: uid('prog_factory'), builtin: false });
}
