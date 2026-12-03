import { strokeForWaveHeight, wavenumber } from './waveTheory';
import type { CompiledProgram, Keyframe, PaddleMachineConfig, PoolConfig, SafetyIssue, WaveProgram } from './types';
import { restDepthAt } from './geometry';

export const DEFAULT_SAMPLE_DT = 1 / 60;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothStep = (u: number) => u * u * (3 - 2 * u);

/** 单条轨道在 t 时刻的插值位移(m) */
export function trackPosition(frames: Keyframe[], t: number): number {
  if (frames.length === 0) return 0;
  if (t <= frames[0].t) return frames[0].ease === 'hold' ? frames[0].pos : frames[0].pos;
  for (let k = 0; k < frames.length - 1; k++) {
    const a = frames[k];
    const b = frames[k + 1];
    if (t <= b.t) {
      if (a.ease === 'hold') return a.pos;
      const u = clamp01((t - a.t) / Math.max(b.t - a.t, 1e-12));
      const w = a.ease === 'smooth' ? smoothStep(u) : u;
      return a.pos + w * (b.pos - a.pos);
    }
  }
  return frames[frames.length - 1].pos;
}

/** 单条轨道在 t 时刻的解析/中心差分速度(m/s) */
export function trackVelocity(frames: Keyframe[], t: number, dt = 1 / 240): number {
  return (trackPosition(frames, t + dt) - trackPosition(frames, t - dt)) / (2 * dt);
}

/** 把程序编译成固定采样率的位移/速度表,供引擎逐帧取数 */
export function compileProgram(prog: WaveProgram, sampleDt = DEFAULT_SAMPLE_DT): CompiledProgram {
  const steps = Math.max(1, Math.round(prog.duration / sampleDt));
  const indices = Object.keys(prog.tracks).map(Number).sort((a, b) => a - b);
  const positions: Float32Array[] = [];
  const velocities: Float32Array[] = [];
  for (const idx of indices) {
    const frames = prog.tracks[idx] ?? [];
    const p = new Float32Array(steps + 1);
    const v = new Float32Array(steps + 1);
    for (let s = 0; s <= steps; s++) {
      const t = s * sampleDt;
      p[s] = trackPosition(frames, t);
      v[s] = trackVelocity(frames, t);
    }
    positions[idx] = p;
    velocities[idx] = v;
  }
  return { duration: prog.duration, sampleDt, positions, velocities };
}

export interface RegularWaveOptions {
  /** 周期 s */
  period: number;
  /** 目标波高 m(优先于行程) */
  targetHeight?: number;
  /** 直接指定振幅(相对中位)m,与 targetHeight 二选一 */
  amplitude?: number;
  /** 预演/编排总时长 s */
  duration: number;
  /** 缓入缓出的周期个数 */
  rampCycles?: number;
  /** 各推板相对相位的 y 向波数 rad/m,0 = 平直浪 */
  transverseK?: number;
  /** 初始相位 rad */
  phase0?: number;
}

/** 生成规则正弦浪关键帧(可带横向相位差形成斜向/卷剥浪) */
export function buildRegularWaveTracks(
  pool: PoolConfig,
  machine: PaddleMachineConfig,
  opts: RegularWaveOptions,
): Record<number, Keyframe[]> {
  const h0 = restDepthAt(pool, cellCenterAtPaddle(pool));
  let amp: number;
  if (opts.amplitude !== undefined) {
    amp = opts.amplitude;
  } else if (opts.targetHeight !== undefined) {
    amp = strokeForWaveHeight(opts.targetHeight, opts.period, h0) / 2;
  } else {
    throw new Error('必须提供 targetHeight 或 amplitude');
  }
  const T = opts.period;
  const omega = (2 * Math.PI) / T;
  const dt = T / 24; // 每周期 24 个关键帧,保证平滑
  const ramp = opts.rampCycles ?? 1;
  const ky = opts.transverseK ?? 0;
  const span = machine.lastCenterY - machine.firstCenterY;
  const tracks: Record<number, Keyframe[]> = {};
  for (let p = 0; p < machine.count; p++) {
    const yc = machine.count === 1 ? span / 2 : (span * p) / (machine.count - 1);
    const phase = (opts.phase0 ?? 0) + ky * yc;
    const frames: Keyframe[] = [];
    const n = Math.ceil(opts.duration / dt);
    for (let s = 0; s <= n; s++) {
      const t = s * dt;
      const rampF = Math.min(1, t / (ramp * T));
      const pos = amp * rampF * Math.sin(omega * t - phase);
      frames.push({ t: Math.min(t, opts.duration), pos, ease: 'smooth' });
    }
    tracks[p] = frames;
  }
  return tracks;
}

function cellCenterAtPaddle(pool: PoolConfig): number {
  return pool.length * 0.02;
}

/** 单道平滑涌浪(高斯包络),用于高级课程的定点卷浪 */
export function buildSolitaryPulseTracks(
  _pool: PoolConfig,
  machine: PaddleMachineConfig,
  opts: { amplitude: number; duration: number; centerT: number; widthT: number; peelK?: number },
): Record<number, Keyframe[]> {
  const span = machine.lastCenterY - machine.firstCenterY;
  const tracks: Record<number, Keyframe[]> = {};
  const dt = opts.duration / 120;
  const peelK = opts.peelK ?? 0;
  for (let p = 0; p < machine.count; p++) {
    const yc = machine.count === 1 ? span / 2 : (span * p) / (machine.count - 1);
    const delay = peelK * yc;
    const frames: Keyframe[] = [];
    for (let s = 0; s <= 120; s++) {
      const t = s * dt;
      const g = Math.exp(-0.5 * ((t - opts.centerT - delay) / opts.widthT) ** 2);
      frames.push({ t, pos: opts.amplitude * g, ease: 'smooth' });
    }
    tracks[p] = frames;
  }
  return tracks;
}

/** 编排静态校验:行程/速度/时间轴合法性 */
export function validateProgram(
  prog: WaveProgram,
  machine: PaddleMachineConfig,
  pool: PoolConfig,
): SafetyIssue[] {
  const issues: SafetyIssue[] = [];
  const h0 = restDepthAt(pool, cellCenterAtPaddle(pool));
  for (const [key, frames] of Object.entries(prog.tracks)) {
    const idx = Number(key);
    if (idx < 0 || idx >= machine.count) {
      issues.push({ level: 'danger', code: 'TRACK_ID', message: `推板 #${idx} 不存在(共 ${machine.count} 块)` });
      continue;
    }
    if (frames.length < 2) {
      issues.push({ level: 'warn', code: 'TRACK_EMPTY', message: `推板 #${idx} 关键帧不足 2 个,将保持静止` });
      continue;
    }
    let min = Infinity;
    let max = -Infinity;
    let maxSpeed = 0;
    let prevT = -1;
    let ordered = true;
    for (const f of frames) {
      min = Math.min(min, f.pos);
      max = Math.max(max, f.pos);
      if (prevT >= f.t) ordered = false;
      prevT = f.t;
    }
    const p2p = max - min;
    if (p2p > machine.strokeP2PMax + 1e-9) {
      issues.push({
        level: 'danger',
        code: 'STROKE_EXCEED',
        message: `推板 #${idx} 行程 ${p2p.toFixed(3)}m 超过上限 ${machine.strokeP2PMax}m`,
      });
    }
    // 中心差分扫描速度
    const scan = compileProgram({ ...prog, duration: Math.max(prog.duration, 1) }, 1 / 120);
    const v = scan.velocities[idx];
    if (v) for (let s = 0; s < v.length; s++) maxSpeed = Math.max(maxSpeed, Math.abs(v[s]));
    if (maxSpeed > machine.speedMax + 1e-9) {
      issues.push({
        level: 'danger',
        code: 'SPEED_EXCEED',
        message: `推板 #${idx} 峰值速度 ${maxSpeed.toFixed(2)}m/s 超过上限 ${machine.speedMax}m/s`,
      });
    }
    if (!ordered) {
      issues.push({ level: 'danger', code: 'TIME_ORDER', message: `推板 #${idx} 关键帧时间未严格递增` });
    }
    if (Math.abs(max) > h0 * 0.6 || Math.abs(min) > h0 * 0.6) {
      issues.push({
        level: 'warn',
        code: 'STROKE_DEEP',
        message: `推板 #${idx} 位移超过当地水深 60%,浅水理论误差会增大`,
      });
    }
  }
  if (prog.targetWaveHeight > 0 && prog.targetPeriod > 0) {
    const k = wavenumber(prog.targetPeriod, h0);
    if (k * h0 < 0.3) {
      issues.push({ level: 'info', code: 'SHALLOW', message: '目标工况处于浅水区(kh<0.3),线性造波理论为近似值,以预演实测为准' });
    }
  }
  return issues;
}

/** 新建空白程序 */
export function emptyProgram(name: string, level: WaveProgram['level'], duration = 30): WaveProgram {
  const now = Date.now();
  return {
    id: `prog_${now.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    name,
    level,
    duration,
    targetWaveHeight: 0.4,
    targetPeriod: 4,
    tracks: {},
    notes: '',
    createdAt: now,
    updatedAt: now,
  };
}
