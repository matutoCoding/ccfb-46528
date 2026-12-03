import { describe, expect, it } from 'vitest';
import { buildBedField, bedAt, cellCenterX, cellSize, paddleCenters, paddleWidth, restDepthAt, worldToCell } from '../src/core/geometry';
import { buildSeedMachine, buildSeedPool } from '../src/core/seed';
import { buildRegularWaveTracks, compileProgram, trackPosition, trackVelocity, validateProgram } from '../src/core/timeline';

import type { CourseLevel, WaveProgram } from '../src/core/types';

const pool = buildSeedPool();
const machine = buildSeedMachine();

describe('池体几何', () => {
  it('底坡剖面插值', () => {
    expect(bedAt(pool, 0)).toBe(-2.5);
    expect(bedAt(pool, 24)).toBe(-2.5);
    expect(restDepthAt(pool, 10)).toBe(2.5);
    // 30→34 之间线性:-2.5 到 -2.0
    expect(bedAt(pool, 32)).toBeCloseTo(-2.25, 6);
    expect(restDepthAt(pool, 48)).toBeCloseTo(0.8, 6);
  });

  it('32 推板中心等间距且落在池宽内', () => {
    const c = paddleCenters(machine);
    expect(c).toHaveLength(32);
    expect(c[0]).toBeCloseTo(0.3125, 6);
    expect(c[31]).toBeCloseTo(19.6875, 6);
    const w = paddleWidth(machine);
    expect(w).toBeCloseTo(19.375 / 31, 6);
    expect(c[0] - w / 2).toBeGreaterThanOrEqual(0);
    expect(c[31] + w / 2).toBeLessThanOrEqual(20);
  });

  it('网格映射与底床场', () => {
    const { dx, dy } = cellSize(pool);
    expect(dx).toBeCloseTo(48 / 240, 9);
    expect(dy).toBeCloseTo(20 / 100, 9);
    const c = worldToCell(pool, 8, 10);
    expect(c.i).toBe(Math.floor(8 / dx));
    expect(c.j).toBe(Math.floor(10 / dy));
    const bed = buildBedField(pool);
    expect(bed).toHaveLength(240 * 100);
    expect(bed[0]).toBeCloseTo(bedAt(pool, cellCenterX(pool, 0)), 6);
  });
});

describe('时间轴编排', () => {
  it('规则浪轨道:32 板、关键帧、缓入从零起步', () => {
    const tracks = buildRegularWaveTracks(pool, machine, { period: 4, targetHeight: 0.4, duration: 40, rampCycles: 2 });
    expect(Object.keys(tracks)).toHaveLength(32);
    expect(trackPosition(tracks[0], 0)).toBeCloseTo(0, 6);
    // 稳态后振幅约等于理论行程之半
    const compiled = compileProgram({ ...dummy(), tracks });
    const p0 = compiled.positions[0]!;
    let max = 0;
    for (const v of p0) max = Math.max(max, Math.abs(v));
    expect(max).toBeGreaterThan(0.1);
    expect(max).toBeLessThan(machine.strokeP2PMax);
  });

  it('斜向浪相邻板存在相位差', () => {
    const tracks = buildRegularWaveTracks(pool, machine, { period: 5, targetHeight: 0.6, duration: 30, transverseK: 0.2 });
    const a = trackPosition(tracks[0]!, 10);
    const b = trackPosition(tracks[10]!, 10);
    expect(Math.abs(a - b)).toBeGreaterThan(1e-4);
  });

  it('速度解析:正弦峰附近速度趋零、过零处最大', () => {
    const frames = [
      { t: 0, pos: 0, ease: 'linear' as const },
      { t: 1, pos: 1, ease: 'linear' as const },
      { t: 2, pos: 0, ease: 'linear' as const },
    ];
    expect(trackVelocity(frames, 1)).toBeCloseTo(0, 5);
    expect(Math.abs(trackVelocity(frames, 0.5))).toBeCloseTo(1, 4);
  });

  it('静态校验拦截超行程与超速', () => {
    const bad = dummy();
    bad.tracks = {
      0: [
        { t: 0, pos: 0, ease: 'linear' as const },
        { t: 0.1, pos: machine.strokeP2PMax, ease: 'linear' as const },
        { t: 1, pos: 0, ease: 'linear' as const },
      ],
    };
    const issues = validateProgram(bad, machine, pool);
    expect(issues.some((i) => i.code === 'SPEED_EXCEED')).toBe(true);
    const over = dummy();
    over.tracks = {
      0: [
        { t: 0, pos: -1, ease: 'linear' as const },
        { t: 2, pos: 1, ease: 'linear' as const },
      ],
    };
    const issues2 = validateProgram(over, { ...machine, strokeP2PMax: 0.5 }, pool);
    expect(issues2.some((i) => i.code === 'STROKE_EXCEED')).toBe(true);
  });

  it('合法程序校验无危险项', () => {
    const tracks = buildRegularWaveTracks(pool, machine, { period: 4, targetHeight: 0.3, duration: 30 });
    const issues = validateProgram({ ...dummy(), tracks }, machine, pool);
    expect(issues.some((i) => i.level === 'danger')).toBe(false);
  });
});

function dummy(): WaveProgram {
  return {
    id: 't',
    name: 't',
    level: 'intermediate' as CourseLevel,
    duration: 30,
    targetWaveHeight: 0.4,
    targetPeriod: 4,
    tracks: {},
    notes: '',
    createdAt: 0,
    updatedAt: 0,
  };
}
