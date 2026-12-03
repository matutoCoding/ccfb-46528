import { describe, expect, it } from 'vitest';
import { buildSeedMachine, buildSeedPool } from '../src/core/seed';
import { CpuShallowWater, cpuValidateWaveHeight } from '../src/core/cpuReference';
import { measureWaves, pistonTransfer, strokeForWaveHeight } from '../src/core/waveTheory';
import { buildRegularWaveTracks } from '../src/core/timeline';
import type { PoolConfig, WaveProgram } from '../src/core/types';

const machine = buildSeedMachine();

/** 平底深水池:线性造波理论严格适用,用于 10% 精度验收 */
function flatPool(h = 2.5): PoolConfig {
  return {
    id: 'flat', name: 'flat', length: 48, width: 20, nominalDepth: h, wallFreeboard: 0.8,
    spongeLength: 0, bedProfile: [{ x: 0, bed: -h }, { x: 48, bed: -h }],
    grid: { nx: 144, ny: 48 }, updatedAt: 0,
  };
}

function stillProgram(duration: number): WaveProgram {
  const p: WaveProgram = {
    id: 'still', name: 'still', level: 'beginner', duration, targetWaveHeight: 0, targetPeriod: 4,
    tracks: {}, notes: '', createdAt: 0, updatedAt: 0,
  };
  for (let k = 0; k < machine.count; k++) p.tracks[k] = [{ t: 0, pos: 0, ease: 'linear' }];
  return p;
}

function totalVolume(sim: CpuShallowWater): number {
  const f = sim as unknown as { eta: Float32Array; bed: Float32Array };
  let v = 0;
  for (let k = 0; k < f.eta.length; k++) v += Math.max(0, f.eta[k] - f.bed[k]);
  return v;
}

describe('CPU 参考浅水求解器(与 WGSL 同方程同格式)', () => {
  it('静水池保持静止(C-property),平底零漂移', () => {
    const sim = new CpuShallowWater(flatPool(), machine);
    const v0 = totalVolume(sim);
    const { gaugeSeries } = sim.runProgram(stillProgram(16), 10, 10);
    let maxAbs = 0;
    for (const v of gaugeSeries) maxAbs = Math.max(maxAbs, Math.abs(v));
    expect(maxAbs).toBeLessThan(0.01);
    expect(Math.abs(totalVolume(sim) - v0) / v0).toBeLessThan(1e-6);
  });

  it('带岸坡的测试池静水质量守恒', () => {
    const sim = new CpuShallowWater(buildSeedPool(), machine);
    const v0 = totalVolume(sim);
    sim.runProgram(stillProgram(20), 8, 10);
    expect(Math.abs(totalVolume(sim) - v0) / v0).toBeLessThan(1e-6);
  });

  it('规则浪浪高测量误差 ≤10%(核心验收指标)', () => {
    const cases = [
      { H: 0.3, T: 4 },
      { H: 0.4, T: 4 },
      { H: 0.6, T: 5 },
    ];
    for (const c of cases) {
      const r = cpuValidateWaveHeight(flatPool(), machine, c.H, c.T, 36);
      expect(r.relErr, `H=${c.H} 实测=${r.measuredH.toFixed(3)}`).toBeLessThan(0.1);
      expect(Math.abs(r.measuredT - c.T) / c.T).toBeLessThan(0.15);
    }
  }, 60000);

  it('波高随推板行程单调增长', () => {
    const make = (amp: number): WaveProgram => ({
      id: 'mono', name: 'mono', level: 'intermediate', duration: 30,
      targetWaveHeight: 0.4, targetPeriod: 4,
      tracks: buildRegularWaveTracks(flatPool(), machine, { period: 4, amplitude: amp, duration: 30, rampCycles: 2 }),
      notes: '', createdAt: 0, updatedAt: 0,
    });
    const heights: number[] = [];
    for (const amp of [0.08, 0.16, 0.28]) {
      const sim = new CpuShallowWater(flatPool(), machine);
      const { gaugeSeries, gaugeDt } = sim.runProgram(make(amp), 8, 10);
      const steady = gaugeSeries.slice(Math.floor(gaugeSeries.length / 3));
      heights.push(measureWaves(steady, gaugeDt).meanWaveHeight);
    }
    expect(heights[1]).toBeGreaterThan(heights[0]);
    expect(heights[2]).toBeGreaterThan(heights[1]);
  }, 60000);

  it('理论行程反推与活塞传递函数自洽', () => {
    const h = 2.5;
    for (const [H, T] of [[0.3, 4], [0.6, 5]] as const) {
      const S = strokeForWaveHeight(H, T, h);
      expect(S * pistonTransfer(T, h)).toBeCloseTo(H, 9);
      expect(S).toBeLessThan(machine.strokeP2PMax);
    }
  });
});
