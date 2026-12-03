import { describe, expect, it } from 'vitest';
import {
  angularFreq,
  bottomOrbitalVelocity,
  decomposeReflection,
  GRAVITY,
  MCCOWAN_GAMMA,
  mccowanBreakingDepth,
  measureWaves,
  phaseVelocity,
  pistonTransfer,
  strokeForWaveHeight,
  wavelength,
  wavenumber,
  waveHeightFromStroke,
} from '../src/core/waveTheory';

describe('色散关系', () => {
  it('深水极限 k ≈ ω²/g', () => {
    const T = 6;
    const h = 1000; // 极深水
    const k = wavenumber(T, h);
    const expected = Math.pow((2 * Math.PI) / T, 2) / GRAVITY;
    expect(Math.abs(k - expected) / expected).toBeLessThan(1e-4);
  });

  it('浅水极限 L ≈ T·√(gh)', () => {
    const T = 10;
    const h = 1;
    const L = wavelength(T, h);
    const expected = T * Math.sqrt(GRAVITY * h);
    expect(Math.abs(L - expected) / expected).toBeLessThan(0.02);
  });

  it('色散方程残差为零', () => {
    for (const [T, h] of [[4, 2.5], [6, 1.2], [8, 3]] as const) {
      const k = wavenumber(T, h);
      const omega = (2 * Math.PI) / T;
      const resid = Math.abs(angularFreq(k, h) - omega) / omega;
      expect(resid).toBeLessThan(1e-9);
      expect(phaseVelocity(T, h)).toBeCloseTo(angularFreq(k, h) / k, 9);
    }
  });
});

describe('活塞造波传递函数', () => {
  it('深水极限 H/S → 2', () => {
    const tf = pistonTransfer(5, 1000);
    expect(tf).toBeGreaterThan(1.9);
    expect(tf).toBeLessThanOrEqual(2);
  });

  it('浅水极限 H/S ≈ kh(kh→0,线性长波)', () => {
    const T = 60;
    const h = 0.5;
    const k = wavenumber(T, h);
    expect(k * h).toBeLessThan(0.05); // 严格浅水区
    const tf = pistonTransfer(T, h);
    // 小 kh 展开:2(cosh2kh−1)/(2kh+sinh2kh) = kh + O(kh³)
    expect(Math.abs(tf - k * h) / (k * h)).toBeLessThan(0.02);
    // 浅水区波高远小于板行程
    expect(tf).toBeLessThan(0.05);
  });

  it('行程与波高互逆,传递函数随水深单调变化', () => {
    const T = 4;
    const h = 2.5;
    const H = 0.4;
    const S = strokeForWaveHeight(H, T, h);
    expect(waveHeightFromStroke(S, T, h)).toBeCloseTo(H, 10);
    // 4s/2.5m:kh≈0.84 属过渡水区,H/S≈0.876
    const tf = pistonTransfer(T, h);
    expect(tf).toBeGreaterThan(0.7);
    expect(tf).toBeLessThan(1);
    // 同周期水深加大后传递函数升高,深水趋于 2
    expect(pistonTransfer(T, 10)).toBeGreaterThan(tf);
    expect(pistonTransfer(T, 1000)).toBeGreaterThan(1.9);
  });

  it('McCowan 破碎水深', () => {
    expect(mccowanBreakingDepth(0.78)).toBeCloseTo(1, 6);
    expect(bottomOrbitalVelocity(0.4, 4, 2.5)).toBeGreaterThan(0);
    expect(MCCOWAN_GAMMA).toBeCloseTo(0.78, 6);
  });
});

describe('零点跨阈测量', () => {
  it('纯正弦波恢复波高与周期', () => {
    const dt = 0.05;
    const T = 4;
    const H = 0.5;
    const eta = new Float32Array(Math.ceil(40 / dt));
    for (let i = 0; i < eta.length; i++) {
      eta[i] = (H / 2) * Math.sin((2 * Math.PI * i * dt) / T);
    }
    const m = measureWaves(eta, dt);
    expect(m.waveCount).toBeGreaterThan(8);
    expect(Math.abs(m.meanWaveHeight - H) / H).toBeLessThan(0.02);
    expect(Math.abs(m.meanPeriod - T) / T).toBeLessThan(0.02);
    expect(m.significantWaveHeight).toBeGreaterThan(0);
    expect(m.maxWaveHeight).toBeGreaterThanOrEqual(m.meanWaveHeight - 1e-9);
  });

  it('静水面返回零值不崩溃', () => {
    const m = measureWaves(new Float32Array(100), 0.1);
    expect(m.waveCount).toBe(0);
    expect(m.meanWaveHeight).toBe(0);
  });
});

describe('合田二分点反射分解', () => {
  it('纯入射无反射时 Kr≈0', () => {
    const dt = 0.05;
    const T = 4;
    const h = 2.5;
    const k = wavenumber(T, h);
    const dx = 2;
    const n = Math.ceil(40 / dt);
    const e1 = new Float32Array(n);
    const e2 = new Float32Array(n);
    const ai = 0.2;
    for (let i = 0; i < n; i++) {
      const t = i * dt;
      e1[i] = ai * Math.cos((2 * Math.PI * t) / T);
      e2[i] = ai * Math.cos((2 * Math.PI * t) / T + k * dx);
    }
    const r = decomposeReflection(e1, e2, dx, dt, h);
    expect(r.reflectionCoefficient).toBeLessThan(0.08);
    expect(r.incidentHeight).toBeCloseTo(2 * ai, 1);
    expect(Math.abs(r.frequency - 1 / T) / (1 / T)).toBeLessThan(0.05);
  });

  it('入射+反射合成信号可还原两个振幅', () => {
    const dt = 0.05;
    const T = 5;
    const h = 2;
    const k = wavenumber(T, h);
    const dx = 1.5;
    const n = Math.ceil(50 / dt);
    const e1 = new Float32Array(n);
    const e2 = new Float32Array(n);
    const ai = 0.25;
    const ar = 0.1;
    for (let i = 0; i < n; i++) {
      const t = i * dt;
      const w = (2 * Math.PI * t) / T;
      e1[i] = ai * Math.cos(w) + ar * Math.cos(w + 1.1);
      e2[i] = ai * Math.cos(w + k * dx) + ar * Math.cos(w + 1.1 - k * dx);
    }
    const r = decomposeReflection(e1, e2, dx, dt, h);
    expect(r.incidentHeight).toBeCloseTo(2 * ai, 1);
    expect(r.reflectedHeight).toBeCloseTo(2 * ar, 1);
    expect(r.reflectionCoefficient).toBeCloseTo(ar / ai, 1);
    expect(r.residual).toBeLessThan(0.1);
  });
});
