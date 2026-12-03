/**
 * CPU 参考浅水求解器
 *
 * 与 src/engine/shaders.ts 的 WGSL 计算核保持同一套方程与离散:
 *  - 守恒型浅水方程,Kurganov-Petrova 平衡格式 + Rusanov 通量
 *  - hydrostatic reconstruction 保证静水平衡
 *  - 活塞推板西边界、曼宁底摩擦、破碎涡黏、反射壁
 *
 * 仅用于无 WebGPU 环境下的数值正确性验证(小网格);
 * 生产路径始终走 WebGPU 计算着色器。
 */
import { pistonTransfer } from './waveTheory';
import type { PaddleMachineConfig, PoolConfig, WaveProgram } from './types';
import { buildBedField, cellSize, paddleCenters } from './geometry';
import { compileProgram } from './timeline';
import { measureWaves } from './waveTheory';

export interface CpuSimResult {
  /** 浪高仪位置 (x,y) 的 eta 时序 */
  gaugeSeries: Float32Array;
  gaugeDt: number;
  /** 全程最大 eta */
  maxEta: number;
}

export class CpuShallowWater {
  private nx: number;
  private ny: number;
  private stride: number;
  private dx: number;
  private dy: number;
  private eta: Float32Array;
  private hu: Float32Array;
  private hv: Float32Array;
  private bed: Float32Array;
  private brk: Float32Array;
  private pool: PoolConfig;
  private machine: PaddleMachineConfig;
  private readonly g = 9.81;
  private readonly hDry = 0.005;
  private readonly manning = 0.018;
  private readonly viscBg = 0.0008;
  private readonly viscBreak = 0.25;
  private paddleRows: number[] = [];

  constructor(pool: PoolConfig, machine: PaddleMachineConfig) {
    // CPU 参考用小网格,保证测试可在秒级完成
    this.pool = { ...pool, grid: { nx: 96, ny: 40 } };
    this.machine = machine;
    this.nx = this.pool.grid.nx;
    this.ny = this.pool.grid.ny;
    this.stride = this.ny;
    const cs = cellSize(this.pool);
    this.dx = cs.dx;
    this.dy = cs.dy;
    this.bed = buildBedField(this.pool);
    const n = this.nx * this.ny;
    this.eta = new Float32Array(n); // 静水面 eta=0,水深 h = eta − bed
    this.hu = new Float32Array(n);
    this.hv = new Float32Array(n);
    this.brk = new Float32Array(n);
    this.mapPaddles();
  }

  private mapPaddles() {
    const centers = paddleCenters(this.machine);
    for (let j = 0; j < this.ny; j++) {
      const yc = (j + 0.5) * this.dy;
      let best = 0;
      let bestD = Infinity;
      for (let p = 0; p < centers.length; p++) {
        const d = Math.abs(centers[p] - yc);
        if (d < bestD) { bestD = d; best = p; }
      }
      this.paddleRows[j] = best;
    }
  }

  private id(i: number, j: number) { return i * this.stride + j; }
  private depth(i: number, j: number) { return Math.max(0, this.eta[this.id(i, j)] - this.bed[this.id(i, j)]); }

  /** 一个子步,dt 由 CFL 外定。所有边界用幽灵单元,与内部走同一通量函数。 */
  private substep(dt: number, _paddleX: Float32Array, paddleV: Float32Array) {
    const { nx, ny, dx, dy, g, hDry } = this;
    const etaN = Float32Array.from(this.eta);
    const huN = Float32Array.from(this.hu);
    const hvN = Float32Array.from(this.hv);

    // 幽灵单元状态:反射壁镜像(h 相同、法向速度取反);床高取邻格(平底化,保证静水零通量)
    const ghost = (i: number, j: number) => {
      const ci = Math.min(nx - 1, Math.max(0, i));
      const cj = Math.min(ny - 1, Math.max(0, j));
      const id = this.id(ci, cj);
      let eta = etaN[id];
      let hu = huN[id];
      let hv = hvN[id];
      const bed = this.bed[id];
      if (i < 0) hu = -huN[id]; // 西墙法向速度反向
      if (i >= nx) hu = -huN[id]; // 东墙
      if (j < 0) hv = -hvN[id]; // 南墙
      if (j >= ny) hv = -hvN[id]; // 北墙
      return { eta, hu, hv, bed };
    };

    // 通用 x 通量(输入左右两格的完整状态),Audusse HR
    const xFluxStates = (L: ReturnType<typeof ghost>, R: ReturnType<typeof ghost>) => {
      const eL = L.eta, eR = R.eta, zL = L.bed, zR = R.bed;
      const hL0 = Math.max(0, eL - zL), hR0 = Math.max(0, eR - zR);
      const zMax = Math.max(zL, zR);
      const hL = Math.max(0, eL - zMax), hR = Math.max(0, eR - zMax);
      const uL = hL0 > hDry ? L.hu / hL0 : 0;
      const uR = hR0 > hDry ? R.hu / hR0 : 0;
      const cL = Math.sqrt(g * Math.max(hL, hDry)), cR = Math.sqrt(g * Math.max(hR, hDry));
      const aP = Math.max(uL + cL, uR - cR, 0);
      const aM = Math.min(uL + cL, uR - cR, 0);
      const den = aP - aM;
      const fML = hL * uL, fMR = hR * uR;
      const fQL = hL * uL * uL + 0.5 * g * hL * hL, fQR = hR * uR * uR + 0.5 * g * hR * hR;
      let Fm: number, Fq: number;
      if (den < 1e-7) { Fm = 0.5 * (fML + fMR); Fq = 0.5 * (fQL + fQR); }
      else {
        Fm = (aP * fML - aM * fMR + aP * aM * (hR - hL)) / den;
        Fq = (aP * fQL - aM * fQR + aP * aM * (R.hu - L.hu)) / den;
      }
      const src = 0.5 * g * (hL0 * hL0 - hR0 * hR0) - 0.5 * g * (hL * hL - hR * hR);
      return { m: Fm, q: Fq + src };
    };

    const yFluxStates = (B: ReturnType<typeof ghost>, T: ReturnType<typeof ghost>) => {
      const eB = B.eta, eT = T.eta, zB = B.bed, zT = T.bed;
      const hB0 = Math.max(0, eB - zB), hT0 = Math.max(0, eT - zT);
      const zMax = Math.max(zB, zT);
      const hB = Math.max(0, eB - zMax), hT = Math.max(0, eT - zMax);
      const vB = hB0 > hDry ? B.hv / hB0 : 0;
      const vT = hT0 > hDry ? T.hv / hT0 : 0;
      const cB = Math.sqrt(g * Math.max(hB, hDry)), cT = Math.sqrt(g * Math.max(hT, hDry));
      const aP = Math.max(vB + cB, vT - cT, 0);
      const aM = Math.min(vB + cB, vT - cT, 0);
      const den = aP - aM;
      const fMB = hB * vB, fMT = hT * vT;
      const fQB = hB * vB * vB + 0.5 * g * hB * hB, fQT = hT * vT * vT + 0.5 * g * hT * hT;
      let Fm: number, Fq: number;
      if (den < 1e-7) { Fm = 0.5 * (fMB + fMT); Fq = 0.5 * (fQB + fQT); }
      else {
        Fm = (aP * fMB - aM * fMT + aP * aM * (hT - hB)) / den;
        Fq = (aP * fQB - aM * fQT + aP * aM * (T.hv - B.hv)) / den;
      }
      const src = 0.5 * g * (hB0 * hB0 - hT0 * hT0) - 0.5 * g * (hB * hB - hT * hT);
      return { m: Fm, q: Fq + src };
    };

    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const id = this.id(i, j);
        const h0 = this.depth(i, j);

        // 东/南/北界面用反射幽灵单元;西界面(i=0)由活塞边界单独构造
        const FxE = xFluxStates(ghost(i, j), ghost(i + 1, j));
        const FyS = yFluxStates(ghost(i, j - 1), ghost(i, j));
        const FyN = yFluxStates(ghost(i, j), ghost(i, j + 1));

        let FxW: { m: number; q: number };
        if (i === 0) {
          // 活塞边界:板速度 up 直接规定界面质量通量 h·up;
          // 动量通量取板参考系下的静水压力(与内部 HR 同量级,不额外加底坡源)
          const up = paddleV[this.paddleRows[j]];
          FxW = { m: h0 * up, q: 0.5 * g * h0 * h0 };
        } else {
          FxW = xFluxStates(ghost(i - 1, j), ghost(i, j));
        }

        let hNew = h0 - dt * (FxE.m - FxW.m + FyN.m - FyS.m) / dx;
        let huNew = huN[id] - dt * (FxE.q - FxW.q) / dx - dt * (FyN.q - FyS.q) / dy;
        // 横向 v 动量:平直浪 v≈0,仅保留 y 方向动量通量(斜向耦合经 yFlux 体现)
        let hvNew = hvN[id] - dt * (FyN.q - FyS.q) / dy;

        // 曼宁摩擦
        const u0 = hNew > hDry ? huNew / hNew : 0;
        const v0 = hNew > hDry ? hvNew / hNew : 0;
        const speed = Math.max(Math.hypot(u0, v0), 1e-6);
        const cF = (g * this.manning * this.manning * speed) / Math.pow(Math.max(hNew, hDry), 4 / 3);
        const damp = 1 / (1 + dt * cF);
        huNew *= damp; hvNew *= damp;

        // 涡黏(边界外推)
        const idE = this.id(Math.min(nx - 1, i + 1), j), idW = this.id(Math.max(0, i - 1), j);
        const idN = this.id(i, Math.min(ny - 1, j + 1)), idS = this.id(i, Math.max(0, j - 1));
        const nu = this.viscBg + this.viscBreak * this.brk[id];
        const lapHu = (huN[idE] - 2 * huN[id] + huN[idW]) / (dx * dx) + (huN[idN] - 2 * huN[id] + huN[idS]) / (dy * dy);
        const lapHv = (hvN[idE] - 2 * hvN[id] + hvN[idW]) / (dx * dx) + (hvN[idN] - 2 * hvN[id] + hvN[idS]) / (dy * dy);
        huNew += dt * nu * lapHu;
        hvNew += dt * nu * lapHv;

        // 海绵消波层(与 WGSL 同公式):末端指数衰减,吸收反射波
        if (this.pool.spongeLength > 0) {
          const xc = (i + 0.5) * dx;
          const start = this.pool.length - this.pool.spongeLength;
          if (xc >= start) {
            const kd = Math.min(0.5, dt * 2.0 * (xc - start) / dx);
            hNew *= 1 - kd;
            huNew *= 1 - kd;
            hvNew *= 1 - kd;
          }
        }

        // 干格:水深自然趋零,动量清零(不强制最小水深)
        if (hNew < hDry) {
          hNew = Math.max(0, hNew);
          huNew = 0;
          hvNew = 0;
        }
        let etaNew = hNew + this.bed[id];

        // 破碎判据
        const uu = hNew > hDry ? huNew / hNew : 0;
        const vv = hNew > hDry ? hvNew / hNew : 0;
        const c = Math.sqrt(g * Math.max(hNew, hDry));
        const fr = Math.hypot(uu, vv) / Math.max(c, 1e-6);
        const slopeX = (etaN[idE] - etaN[idW]) / (2 * dx);
        const steep = Math.max(0, -slopeX);
        let brNew = Math.max(0, this.brk[id] - dt * 0.8);
        if (fr > 0.78 || steep > 0.55) brNew = 1;

        // 西边界推板:完全由活塞质量通量驱动,不强制覆盖首列水深
        // (覆盖会在板/第二列界面造成振幅突变),板位置仅用于可视化
        this.eta[id] = etaNew;
        this.hu[id] = huNew;
        this.hv[id] = hvNew;
        this.brk[id] = brNew;
      }
    }
  }

  /** CFL 自适应时间步 */
  private cflDt(): number {
    const { g, dx, dy, hDry } = this;
    let maxWave = 0;
    for (let k = 0; k < this.eta.length; k++) {
      const h = Math.max(0, this.eta[k] - this.bed[k]);
      const c = Math.sqrt(g * Math.max(h, hDry));
      const u = h > hDry ? this.hu[k] / h : 0;
      const v = h > hDry ? this.hv[k] / h : 0;
      maxWave = Math.max(maxWave, Math.abs(u) + c, Math.abs(v) + c);
    }
    return 0.45 * Math.min(dx, dy) / Math.max(maxWave, 1e-6);
  }

  /**
   * 跑一个完整程序,在 (gaugeX, gaugeY) 记录 eta 时序。
   * 返回零点跨阈测量结果与理论目标的偏差。
   */
  runProgram(prog: WaveProgram, gaugeX: number, gaugeY: number, sampleHz = 20): CpuSimResult {
    const compiled = compileProgram(prog, 1 / 60);
    const gi = Math.min(this.nx - 1, Math.floor(gaugeX / this.dx));
    const gj = Math.min(this.ny - 1, Math.floor(gaugeY / this.dy));
    const gaugeId = this.id(gi, gj);
    const totalSteps = Math.ceil(prog.duration / this.cflDt());
    const sampleEvery = Math.max(1, Math.round(1 / this.cflDt() / sampleHz));
    const series: number[] = [];
    let maxEta = -Infinity;
    let t = 0;
    const paddleX = new Float32Array(32);
    const paddleV = new Float32Array(32);
    const sampleDtActual: number[] = [];

    for (let step = 0; step < totalSteps * 1.2 && t < prog.duration; step++) {
      const dt = Math.min(this.cflDt(), prog.duration - t);
      const s = Math.min((compiled.positions[0]?.length ?? 1) - 1, Math.floor(t / compiled.sampleDt));
      for (let p = 0; p < this.machine.count; p++) {
        const pa = compiled.positions[p], va = compiled.velocities[p];
        paddleX[p] = pa ? pa[Math.min(s, pa.length - 1)] : 0;
        paddleV[p] = va ? va[Math.min(s, va.length - 1)] : 0;
      }
      this.substep(dt, paddleX, paddleV);
      t += dt;
      if (step % sampleEvery === 0) {
        series.push(this.eta[gaugeId]);
        sampleDtActual.push(t);
      }
      for (let k = 0; k < this.eta.length; k++) maxEta = Math.max(maxEta, this.eta[k]);
    }
    const arr = new Float32Array(series);
    const gaugeDt = sampleDtActual.length > 1 ? (sampleDtActual.at(-1)! - sampleDtActual[0]) / (sampleDtActual.length - 1) : 1 / sampleHz;
    return { gaugeSeries: arr, gaugeDt, maxEta };
  }
}

/** 理论校核:设计 H/T → 跑 CPU 求解器 → 实测,返回相对误差 */
export function cpuValidateWaveHeight(
  pool: PoolConfig,
  machine: PaddleMachineConfig,
  targetH: number,
  T: number,
  duration = 36,
): { targetH: number; measuredH: number; measuredT: number; relErr: number; theoryTransfer: number } {
  const prog: WaveProgram = {
    id: 'cpu-val',
    name: 'cpu',
    level: 'intermediate',
    duration,
    targetWaveHeight: targetH,
    targetPeriod: T,
    tracks: {},
    notes: '',
    createdAt: 0,
    updatedAt: 0,
  };
  // 直接按理论行程造规则波(与 buildRegularWaveTracks 同公式)
  const h0 = 2.5;
  const tf = pistonTransfer(T, h0);
  const amp = targetH / tf / 2;
  const omega = (2 * Math.PI) / T;
  const dt = T / 24;
  for (let p = 0; p < machine.count; p++) {
    const frames = [];
    const n = Math.ceil(duration / dt);
    for (let s = 0; s <= n; s++) {
      const tt = s * dt;
      const ramp = Math.min(1, tt / (2 * T));
      frames.push({ t: Math.min(tt, duration), pos: amp * ramp * Math.sin(omega * tt), ease: 'smooth' as const });
    }
    prog.tracks[p] = frames;
  }
  const sim = new CpuShallowWater(pool, machine);
  // 测波点取深水平直区 x=8m
  const { gaugeSeries, gaugeDt } = sim.runProgram(prog, 8, pool.width / 2);
  // 丢掉前 1/3 瞬态,取稳态窗口
  const warm = Math.floor(gaugeSeries.length / 3);
  const steady = gaugeSeries.slice(warm);
  const m = measureWaves(steady, gaugeDt);
  return {
    targetH,
    measuredH: m.meanWaveHeight,
    measuredT: m.meanPeriod,
    relErr: Math.abs(m.meanWaveHeight - targetH) / targetH,
    theoryTransfer: tf,
  };
}
