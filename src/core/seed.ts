import { buildRegularWaveTracks, buildSolitaryPulseTracks } from './timeline';
import type { GaugeSpec, PaddleMachineConfig, PoolConfig, SafetyRules, WaveProgram } from './types';

export const SEED_POOL_ID = 'pool_demo_48m';
export const SEED_MACHINE_ID = 'machine_32';

/** 测试池:48m × 20m,深水区 2.5m,末端 1:12 岸坡 */
export function buildSeedPool(): PoolConfig {
  return {
    id: SEED_POOL_ID,
    name: '测试池 A(48m 综合池)',
    length: 48,
    width: 20,
    nominalDepth: 2.5,
    wallFreeboard: 0.8,
    spongeLength: 0,
    bedProfile: [
      { x: 0, bed: -2.5 },
      { x: 30, bed: -2.5 },
      { x: 34, bed: -2.0 },
      { x: 38, bed: -1.5 },
      { x: 42, bed: -1.1 },
      { x: 45, bed: -0.9 },
      { x: 48, bed: -0.8 },
    ],
    grid: { nx: 240, ny: 100 },
    updatedAt: Date.now(),
  };
}

/** 32 块推板的造浪机 */
export function buildSeedMachine(): PaddleMachineConfig {
  return {
    id: SEED_MACHINE_ID,
    count: 32,
    strokeP2PMax: 1.2,
    speedMax: 2.0,
    thickness: 0.25,
    topAboveWater: 0.6,
    firstCenterY: 0.3125,
    lastCenterY: 19.6875,
    updatedAt: Date.now(),
  };
}

/** 初/中/高三套课程程序 + 一套理论校核程序 */
export function buildSeedPrograms(pool: PoolConfig, machine: PaddleMachineConfig): WaveProgram[] {
  const now = Date.now();
  const base = {
    duration: 40,
    notes: '',
    createdAt: now,
    updatedAt: now,
  };

  const beginner: WaveProgram = {
    ...base,
    id: 'prog_course_beginner',
    name: '初级 · 平直小浪',
    level: 'beginner',
    targetWaveHeight: 0.3,
    targetPeriod: 4,
    tracks: buildRegularWaveTracks(pool, machine, {
      period: 4,
      targetHeight: 0.3,
      duration: 40,
      rampCycles: 2,
    }),
    notes: '平直规则浪,H≈0.3m,适合入门起板与恢复练习',
  };

  const intermediate: WaveProgram = {
    ...base,
    id: 'prog_course_intermediate',
    name: '中级 · 斜向卷剥浪',
    level: 'intermediate',
    targetWaveHeight: 0.6,
    targetPeriod: 5,
    tracks: buildRegularWaveTracks(pool, machine, {
      period: 5,
      targetHeight: 0.6,
      duration: 40,
      rampCycles: 1,
      transverseK: 0.18,
    }),
    notes: '横向相位差形成斜向卷剥,练转向与切浪',
  };

  const advanced: WaveProgram = {
    ...base,
    id: 'prog_course_advanced',
    name: '高级 · 脉冲卷浪组',
    level: 'advanced',
    targetWaveHeight: 1.0,
    targetPeriod: 7,
    tracks: buildSolitaryPulseTracks(pool, machine, {
      amplitude: 0.55,
      duration: 40,
      centerT: 12,
      widthT: 2.2,
      peelK: 0.12,
    }),
    notes: '高斯包络脉冲组,岸坡前形成定点卷浪,练管浪动作',
  };

  const validation: WaveProgram = {
    ...base,
    id: 'prog_validation_regular',
    name: '理论校核 · 规则波 H=0.4m/T=4s',
    level: 'intermediate',
    targetWaveHeight: 0.4,
    targetPeriod: 4,
    tracks: buildRegularWaveTracks(pool, machine, {
      period: 4,
      targetHeight: 0.4,
      duration: 60,
      rampCycles: 2,
    }),
    notes: '与活塞造波传递函数理论值比对,验证测量误差',
  };

  return [beginner, intermediate, advanced, validation];
}

export function buildSeedGauges(): GaugeSpec[] {
  return [
    { id: 'gauge_g1', x: 8, y: 10 },
    { id: 'gauge_g2', x: 10, y: 10 },
    { id: 'gauge_g3', x: 26, y: 10 },
    { id: 'gauge_g4', x: 38, y: 10 },
  ];
}

export const DEFAULT_SAFETY_RULES: SafetyRules = {
  reflectionWaveLimit: 0.15,
  reflectionCoeffLimit: 0.35,
  freeboardMargin: 0.2,
  simDuration: 40,
};
