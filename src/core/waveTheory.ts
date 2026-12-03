/**
 * 波浪理论与测量数学
 *
 * 参考:
 *  - Dean & Dalrymple, Water Wave Mechanics for Engineers and Scientists (1991)
 *  - Goda & Suzuki (1976) 二分点浪高仪入射/反射分离法
 *  - McCowan 破碎判据 H_b = γ·d_b(γ≈0.78)
 */
export const GRAVITY = 9.81;
/** McCowan 破碎指标 */
export const MCCOWAN_GAMMA = 0.78;

const EPS = 1e-10;

/** 色散关系 ω² = g·k·tanh(k·h),由 k,h 求角频率 ω */
export function angularFreq(k: number, h: number): number {
  return Math.sqrt(GRAVITY * k * Math.tanh(k * h));
}

/** 由周期 T、水深 h 牛顿迭代求波数 k */
export function wavenumber(T: number, h: number): number {
  if (!(T > 0) || !(h > 0)) return NaN;
  const omega = (2 * Math.PI) / T;
  const omega2 = omega * omega;
  // 初值:深水波数与浅水波数的调和近似
  let k = omega2 / GRAVITY;
  const kShallow = omega / Math.sqrt(GRAVITY * h);
  k = Math.max(k, kShallow * 0.5);
  for (let i = 0; i < 60; i++) {
    const kh = k * h;
    const f = GRAVITY * k * Math.tanh(kh) - omega2;
    const df = GRAVITY * (Math.tanh(kh) + (k * h) * (1 - Math.tanh(kh) ** 2));
    const step = f / Math.max(df, EPS);
    const kNext = k - step;
    if (!Number.isFinite(kNext) || kNext <= 0) break;
    if (Math.abs((kNext - k) / k) < 1e-12) return kNext;
    k = kNext;
  }
  return k;
}

/** 波长 L */
export function wavelength(T: number, h: number): number {
  return (2 * Math.PI) / wavenumber(T, h);
}

/**
 * 活塞式造波机传递函数 H/S
 * H: 波高,S: 推板行程(峰-峰)
 * H/S = 2(cosh(2kh) − 1) / (2kh + sinh(2kh))
 */
export function pistonTransfer(T: number, h: number): number {
  const k = wavenumber(T, h);
  const kh = k * h;
  return (2 * (Math.cosh(2 * kh) - 1)) / (2 * kh + Math.sinh(2 * kh));
}

/** 由目标波高反推所需推板峰-峰行程 */
export function strokeForWaveHeight(targetH: number, T: number, h: number): number {
  const tf = pistonTransfer(T, h);
  if (!(tf > EPS)) return NaN;
  return targetH / tf;
}

/** 由行程与周期预测理论波高 */
export function waveHeightFromStroke(strokeP2P: number, T: number, h: number): number {
  return strokeP2P * pistonTransfer(T, h);
}

/** 相速度 c = ω/k */
export function phaseVelocity(T: number, h: number): number {
  const k = wavenumber(T, h);
  return angularFreq(k, h) / k;
}

/**
 * McCowan 破碎水深:首次满足 H = γ·d 的水深
 * @param H 传入该位置波高
 */
export function mccowanBreakingDepth(H: number): number {
  return H / MCCOWAN_GAMMA;
}

/** 零点上跨(up-crossing)法逐波统计 */
export function measureWaves(eta: ArrayLike<number>, dt: number) {
  const heights: number[] = [];
  const periods: number[] = [];
  let crest = -Infinity;
  let trough = Infinity;
  let lastUp: number | null = null;
  let crestMax = -Infinity;
  let troughMin = Infinity;

  for (let i = 1; i < eta.length; i++) {
    const prev = eta[i - 1];
    const cur = eta[i];
    if (cur > prev) crest = Math.max(crest, cur);
    if (cur < prev) trough = Math.min(trough, cur);
    crestMax = Math.max(crestMax, cur);
    troughMin = Math.min(troughMin, cur);
    // 上跨零点
    if (prev <= 0 && cur > 0) {
      if (lastUp !== null && Number.isFinite(crest) && Number.isFinite(trough)) {
        heights.push(crest - trough);
        periods.push((i - lastUp) * dt);
      }
      lastUp = i;
      crest = cur;
      trough = cur;
    }
  }

  const sorted = [...heights].sort((a, b) => b - a);
  const nThird = Math.max(1, Math.floor(sorted.length / 3));
  const topThird = sorted.slice(0, nThird);
  const mean = (arr: number[]) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);

  return {
    meanWaveHeight: mean(heights),
    significantWaveHeight: mean(topThird),
    maxWaveHeight: sorted[0] ?? 0,
    meanPeriod: mean(periods),
    waveCount: heights.length,
    crestMax: Number.isFinite(crestMax) ? crestMax : 0,
    troughMin: Number.isFinite(troughMin) ? troughMin : 0,
    heights,
    periods,
  };
}

/** 4×4 高斯消元(带主元选取) */
function solve4(A: number[][], b: number[]): number[] {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 4; col++) {
    let piv = col;
    for (let r = col + 1; r < 4; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    [M[col], M[piv]] = [M[piv], M[col]];
    const pivVal = M[col][col];
    if (Math.abs(pivVal) < 1e-14) throw new Error('奇异矩阵,反射分解失败');
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = M[r][col] / pivVal;
      for (let c = col; c <= 4; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[4] / row[i]);
}

/**
 * 合田二分点法:两只沿浪向间距 dx 的浪高仪,最小二乘分解入射/反射波。
 *
 * eta_1(t) = a_i cos(ωt+φ_i) + a_r cos(ωt+φ_r)
 * eta_2(t) 入射分量相位 +k·dx,反射分量相位 −k·dx
 *
 * @param eta1 上游浪高仪时序
 * @param eta2 下游浪高仪时序(浪向为 1→2)
 * @param dx   两仪间距 m
 * @param dt   采样间隔 s
 * @param h    当地水深 m
 */
export function decomposeReflection(
  eta1: ArrayLike<number>,
  eta2: ArrayLike<number>,
  dx: number,
  dt: number,
  h: number,
): { incidentHeight: number; reflectedHeight: number; reflectionCoefficient: number; frequency: number; residual: number } {
  const n = Math.min(eta1.length, eta2.length);
  if (n < 16) throw new Error('反射分解样本不足(至少 16 点)');

  // 先用上跨法估主频,再在 ±30% 范围精扫
  const meas = measureWaves(eta1, dt);
  const fGuess = meas.meanPeriod > 0 ? 1 / meas.meanPeriod : 1;
  let best: { f: number; res: number; x: number[] } | null = null;

  for (let m = 0; m < 31; m++) {
    const f = fGuess * (0.7 + (0.6 * m) / 30);
    const omega = 2 * Math.PI * f;
    const k = wavenumber(1 / f, h);
    const kdx = k * dx;
    // 基函数:1,2 入射;3,4 反射
    const basis = (t: number): [number, number, number, number, number, number, number, number] => [
      Math.cos(omega * t),
      Math.sin(omega * t),
      Math.cos(omega * t),
      Math.sin(omega * t),
      Math.cos(omega * t + kdx),
      Math.sin(omega * t + kdx),
      Math.cos(omega * t - kdx),
      Math.sin(omega * t - kdx),
    ];
    const ATA = Array.from({ length: 4 }, () => new Array(4).fill(0));
    const ATb = new Array(4).fill(0);
    let norm = 0;
    for (let i = 0; i < n; i++) {
      const bv = basis(i * dt);
      const rows = [
        [bv[0], bv[1], bv[2], bv[3], eta1[i]],
        [bv[4], bv[5], bv[6], bv[7], eta2[i]],
      ];
      for (const row of rows) {
        const y = row[4];
        norm += y * y;
        for (let p = 0; p < 4; p++) {
          ATb[p] += row[p] * y;
          for (let q = 0; q < 4; q++) ATA[p][q] += row[p] * row[q];
        }
      }
    }
    try {
      const x = solve4(ATA, ATb);
      let ss = 0;
      for (let i = 0; i < n; i++) {
        const bv = basis(i * dt);
        const e1 = x[0] * bv[0] + x[1] * bv[1] + x[2] * bv[2] + x[3] * bv[3];
        const e2 = x[0] * bv[4] + x[1] * bv[5] + x[2] * bv[6] + x[3] * bv[7];
        ss += (eta1[i] - e1) ** 2 + (eta2[i] - e2) ** 2;
      }
      const res = Math.sqrt(ss / Math.max(norm, EPS));
      if (!best || res < best.res) best = { f, res, x };
    } catch {
      // 该频率奇异,跳过
    }
  }

  if (!best) throw new Error('反射分解失败:所有频率均无法拟合');
  const ai = Math.hypot(best.x[0], best.x[1]);
  const ar = Math.hypot(best.x[2], best.x[3]);
  const Hi = 2 * ai;
  const Hr = 2 * ar;
  return {
    incidentHeight: Hi,
    reflectedHeight: Hr,
    reflectionCoefficient: Hi > EPS ? Hr / Hi : 0,
    frequency: best.f,
    residual: best.res,
  };
}

/** 线性波理论:由波高与水深估计当地近底轨道速度幅值(用于信息展示) */
export function bottomOrbitalVelocity(H: number, T: number, h: number): number {
  const k = wavenumber(T, h);
  return (Math.PI * H) / (T * Math.sinh(k * h));
}
