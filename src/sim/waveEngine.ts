// ============================================================
// 自研波浪传播引擎（WaveForge 核心）
// 二维变水深线性浅水波方程（保守形式，显式蛙跳 + 阻尼）：
//   η_tt = ∇·(c² ∇η) − D(x,z) η_t,   c² = g·h(x)
//  - 单元中心网格；x 向面系数用底坡剖面水深，z 向沿 x 取 cell 水深
//  - x=0 造浪机边界：按 32 块推板时间轴输出每块板的造波信号（正弦波包，
//    单块动作 = 一个周期的浪；板的实际机械位移仍由动作轮廓解析驱动渲染）
//  - x=L 远岸、z=0/W 两侧为固体壁面（零法向通量 / Neumann 镜像）→ 真实反射
//  - 底坡使 c 减小 → 浅化；深度比/陡度判据 → 破碎区强阻尼耗散 + 泡沫场
//  - 固定步长 DT=1/120，确定性，Node 无头复算（精度验证 / 安全扫描 / 浏览器预演共用）
// ============================================================

import type { MachineConfig, PoolConfig, WaveProgram } from '../core/types';

export const G = 9.81;
/** 物理固定步长 s */
export const DT = 1 / 120;
/** 测量采样间隔（每 N 步采一次，约 30Hz） */
export const SAMPLE_EVERY = 4;
/** 破碎区附加阻尼率 1/s */
const BREAK_LAMBDA = 10.0;
/** 全局底摩擦/数值阻尼 1/s */
const FRICTION = 0.03;
/** 造波边界：边界波峰振幅 = GEN_AMP_GAIN × 推板行程（经闭环标定收敛到目标浪高） */
export const GEN_AMP_GAIN = 0.62;
/** η 安全限幅（防极端参数数值发散） */
const ETA_LIMIT = 3.0;

export interface EdgeSeriesPoint {
  t: number;
  far: number;
  left: number;
  right: number;
  generator: number;
}

interface BoardEvent {
  t0: number;
  dur: number;
  stroke: number;
}

export class WaveEngine {
  readonly pool: PoolConfig;
  readonly machine: MachineConfig;
  readonly nx: number;
  readonly nz: number;
  readonly dx: number;
  readonly dz: number;
  readonly nodeNx: number; // nx+1
  readonly nodeNz: number; // nz+1
  readonly boardWidth: number;
  readonly boardCount: number;
  /** 边缘条带宽度 m（安全测量趋势用） */
  readonly edgeStrip: number;
  /** 测量门所在 x 列（单元索引） */
  readonly gateI: number;
  /** 远岸探测线 x 列 */
  readonly farI: number;
  /** 左岸探测线 z 行 */
  readonly leftK: number;
  /** 右岸探测线 z 行 */
  readonly rightK: number;

  /** 单元中心静水深 h[i]（沿 x，长度 nx） */
  private h: Float64Array;
  /** x 面处水深 hFaceX[i]，i=0..nx */
  private hFaceX: Float64Array;
  /** x 向面波速平方 c2X[i]=g·hFaceX[i] */
  private c2X: Float64Array;

  /** 当前水面高程 η（单元中心，长度 nx*nz） */
  eta: Float64Array;
  /** 上一时步 η */
  private etaPrev: Float64Array;
  /** 下一時步暂存（蛙跳输出，交换引用） */
  private etaTmp: Float64Array;
  /** 拉普拉斯暂存 */
  private lap: Float64Array;
  /** 本步破碎强度 0..1 */
  private brk: Float64Array;
  /** 泡沫强度 0..1 */
  foam: Float64Array;
  /** 各 x 列累积破碎强度（破碎位置测量） */
  breakAccum: Float64Array;
  /** 各 x 列历史最大破碎强度（破碎起始点测量） */
  breakMax: Float64Array;

  time = 0;
  private stepCount = 0;

  /** 每块板的事件序列（按时间排序） */
  private boardEvents: BoardEvent[][] = [];

  /** 测量门历史：每采样点为长度 nz 的 η（Float32） */
  gateLog: Float32Array[] = [];
  /** 远岸探测线历史（长度 nz） */
  farLog: Float32Array[] = [];
  /** 左岸探测线历史（长度 nx） */
  leftLog: Float32Array[] = [];
  /** 右岸探测线历史（长度 nx） */
  rightLog: Float32Array[] = [];
  /** 边缘条带空间最大 η 时序（安全趋势图） */
  edgeLog: EdgeSeriesPoint[] = [];
  private sampleTick = 0;

  boardDisp: Float32Array;
  boardVel: Float32Array;
  nodeHeight: Float32Array;
  nodeFoam: Float32Array;

  constructor(pool: PoolConfig, machine: MachineConfig, edgeStrip = 1.2) {
    this.pool = pool;
    this.machine = machine;
    this.edgeStrip = edgeStrip;
    this.boardCount = machine.boardCount;
    this.boardWidth = pool.width ? pool.width / machine.boardCount : machine.boardWidth;

    const ppm = Math.max(2, Math.round(pool.cellsPerMeter || 4));
    this.nx = Math.max(24, Math.round(pool.length * ppm));
    this.nz = Math.max(12, Math.round(pool.width * ppm));
    this.dx = pool.length / this.nx;
    this.dz = pool.width / this.nz;
    this.nodeNx = this.nx + 1;
    this.nodeNz = this.nz + 1;

    const n = this.nx * this.nz;
    this.h = new Float64Array(this.nx);
    this.hFaceX = new Float64Array(this.nx + 1);
    this.c2X = new Float64Array(this.nx + 1);
    this.eta = new Float64Array(n);
    this.etaPrev = new Float64Array(n);
    this.etaTmp = new Float64Array(n);
    this.lap = new Float64Array(n);
    this.brk = new Float64Array(n);
    this.foam = new Float64Array(n);
    this.breakAccum = new Float64Array(this.nx);
    this.breakMax = new Float64Array(this.nx);
    this.boardDisp = new Float32Array(this.boardCount);
    this.boardVel = new Float32Array(this.boardCount);
    this.nodeHeight = new Float32Array(this.nodeNx * this.nodeNz);
    this.nodeFoam = new Float32Array(this.nodeNx * this.nodeNz);

    this.buildBathymetry();
    // 测量门：单元中心 x=(i+0.5)dx 最接近 measureX 的列
    this.gateI = Math.min(this.nx - 3, Math.max(2, Math.round(pool.measureX / this.dx - 0.5)));
    // 池边探测线：距墙约 0.6m 的内侧线
    this.farI = Math.min(this.nx - 2, Math.max(this.gateI + 2, this.nx - Math.round(0.6 / this.dx) - 1));
    this.leftK = Math.min(this.nz - 2, Math.max(1, Math.round(0.6 / this.dz)));
    this.rightK = Math.max(0, this.nz - 1 - this.leftK);
    this.resetState();
  }

  // ---------------------------------------------------------- 地形
  depthAt(x: number): number {
    const p = this.pool.profile;
    if (p.length === 0) return 1.5;
    if (x <= p[0].x) return p[0].depth;
    const last = p[p.length - 1];
    if (x >= last.x) return last.depth;
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      if (x >= a.x && x <= b.x) {
        const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
        return a.depth + (b.depth - a.depth) * t;
      }
    }
    return last.depth;
  }

  /** 单元中心静水深 */
  cellDepth(i: number): number {
    return this.h[Math.max(0, Math.min(this.nx - 1, i))];
  }

  private buildBathymetry(): void {
    for (let i = 0; i < this.nx; i++) {
      const xc = (i + 0.5) * this.dx;
      this.h[i] = Math.max(0.08, this.depthAt(xc));
    }
    for (let i = 0; i <= this.nx; i++) {
      const xf = i * this.dx;
      this.hFaceX[i] = Math.max(0.08, this.depthAt(xf));
      this.c2X[i] = G * this.hFaceX[i];
    }
  }

  // ---------------------------------------------------------- 程序装载
  loadProgram(program: WaveProgram): void {
    const evs: BoardEvent[][] = Array.from({ length: this.boardCount }, () => []);
    for (const a of program.actions) {
      const b = Math.max(0, Math.min(this.boardCount - 1, a.board | 0));
      evs[b].push({ t0: a.t, dur: Math.max(0.2, a.dur), stroke: Math.max(0, a.stroke) });
    }
    for (const list of evs) list.sort((p, q) => p.t0 - q.t0);
    this.boardEvents = evs;
    this.resetState();
  }

  resetState(): void {
    this.eta.fill(0);
    this.etaPrev.fill(0);
    this.etaTmp.fill(0);
    this.lap.fill(0);
    this.brk.fill(0);
    this.foam.fill(0);
    this.breakAccum.fill(0);
    this.breakMax.fill(0);
    this.time = 0;
    this.stepCount = 0;
    this.sampleTick = 0;
    this.gateLog = [];
    this.farLog = [];
    this.leftLog = [];
    this.rightLog = [];
    this.edgeLog = [];
    this.boardDisp.fill(0);
    this.boardVel.fill(0);
    this.updateRenderArrays();
    this.recordSample();
  }

  private idx(i: number, k: number): number {
    return i * this.nz + k;
  }

  private boardAtZ(z: number): number {
    const b = Math.floor(z / this.boardWidth);
    return Math.max(0, Math.min(this.boardCount - 1, b));
  }

  /** 推板 b 的机械运动学（渲染推板用）：轮廓 p=stroke·0.5(1-cos(2πτ/dur)) */
  boardKinematics(b: number, t: number): { pos: number; vel: number } {
    const list = this.boardEvents[b];
    if (!list || list.length === 0) return { pos: 0, vel: 0 };
    for (const ev of list) {
      if (t >= ev.t0 && t <= ev.t0 + ev.dur) {
        const tau = t - ev.t0;
        const w = (2 * Math.PI) / ev.dur;
        return {
          pos: ev.stroke * 0.5 * (1 - Math.cos(w * tau)),
          vel: ev.stroke * (Math.PI / ev.dur) * Math.sin(w * tau),
        };
      }
    }
    return { pos: 0, vel: 0 };
  }

  /** 造波边界信号：板 b 在时刻 t 注入的水面高程（一个动作块 = 一个正弦波周期） */
  boardWave(b: number, t: number): number {
    const list = this.boardEvents[b];
    if (!list || list.length === 0) return 0;
    for (const ev of list) {
      if (t >= ev.t0 && t <= ev.t0 + ev.dur) {
        const tau = t - ev.t0;
        const A = GEN_AMP_GAIN * ev.stroke;
        return A * Math.sin((2 * Math.PI * tau) / ev.dur);
      }
    }
    return 0;
  }

  // ---------------------------------------------------------- 拉普拉斯
  private computeLaplacian(t: number): void {
    const { nx, nz, dx, dz, eta, lap, c2X, h } = this;
    for (let i = 0; i < nx; i++) {
      const c2z = G * h[i];
      const iBase = i * nz;
      for (let k = 0; k < nz; k++) {
        const id = iBase + k;

        // ---- x 向（传播方向）保守差分 ----
        let fluxL: number;
        if (i === 0) {
          // 造波边界：ghost 单元值 = 该 z 处推板造波信号
          const zc = (k + 0.5) * dz;
          const gen = this.boardWave(this.boardAtZ(zc), t);
          const g = (eta[id] - gen) / dx;
          fluxL = c2X[0] * g;
        } else {
          const g = (eta[id] - eta[(i - 1) * nz + k]) / dx;
          fluxL = c2X[i] * g;
        }
        let fluxR: number;
        if (i === nx - 1) {
          fluxR = 0; // 远岸固体壁面：零法向通量（Neumann 反射）
        } else {
          const g = (eta[(i + 1) * nz + k] - eta[id]) / dx;
          fluxR = c2X[i + 1] * g;
        }
        const Lx = (fluxR - fluxL) / dx;

        // ---- z 向（沿推板排列方向），两侧固体壁面 ----
        let fluxZLo: number;
        if (k === 0) {
          fluxZLo = 0; // 左岸壁
        } else {
          fluxZLo = c2z * ((eta[id] - eta[iBase + k - 1]) / dz);
        }
        let fluxZHi: number;
        if (k === nz - 1) {
          fluxZHi = 0; // 右岸壁
        } else {
          fluxZHi = c2z * ((eta[iBase + k + 1] - eta[id]) / dz);
        }
        const Lz = (fluxZHi - fluxZLo) / dz;

        lap[id] = Lx + Lz;
      }
    }
  }

  // ---------------------------------------------------------- 破碎/泡沫
  private computeBreakAndFoam(dt: number): void {
    const { nx, nz, dx, dz, eta, brk, foam, breakAccum, breakMax } = this;
    for (let i = 0; i < nx; i++) {
      const hh = this.h[i];
      const iBase = i * nz;
      for (let k = 0; k < nz; k++) {
        const id = iBase + k;
        const e = eta[id];
        // 传播向(x)陡度：边界用单侧差分（正确除以实际距离 dx）
        const sx =
          i === 0
            ? (eta[(i + 1) * nz + k] - e) / dx
            : i === nx - 1
              ? (e - eta[(i - 1) * nz + k]) / dx
              : (eta[(i + 1) * nz + k] - eta[(i - 1) * nz + k]) / (2 * dx);
        const sz =
          k === 0
            ? (eta[iBase + k + 1] - e) / dz
            : k === nz - 1
              ? (e - eta[iBase + k - 1]) / dz
              : (eta[iBase + k + 1] - eta[iBase + k - 1]) / (2 * dz);
        void sz; // z 向梯度主要用于渲染/参考，破碎以水深限制与传播陡度为准
        const steepX = Math.abs(sx);
        const depthRatio = e / hh; // 波峰高程相对水深
        // 水深限制破碎（主判据，坡滩上主导）
        const b1 = Math.max(0, Math.min(1, (depthRatio - 0.42) / 0.22));
        // 传播向陡度破碎（次判据，阈值较高，避免把斜浪的 z 相位梯度误判为破碎）
        const b2 = Math.max(0, Math.min(1, (steepX - 0.22) / 0.14));
        const br = Math.max(b1, b2);
        // 造波边界首两格是机器造波区，数值前锋不是真实破碎，不参与破碎耗散/泡沫/定位
        const brEff = i < 2 ? 0 : br;
        brk[id] = brEff;

        const target = brEff * 0.9;
        // 泡沫：破碎时生成，约 0.9s 指数消退（避免白色毯面长期残留）
        foam[id] = Math.min(0.95, Math.max(foam[id] * Math.exp(-dt / 0.9), target));

        if (k >= Math.floor(nz * 0.25) && k <= Math.ceil(nz * 0.75)) {
          breakAccum[i] += brEff * dt;
          if (brEff > breakMax[i]) breakMax[i] = brEff;
        }
      }
    }
  }

  // ---------------------------------------------------------- 步进
  step(dt: number = DT): void {
    this.computeBreakAndFoam(dt);
    this.computeLaplacian(this.time);

    const n = this.nx * this.nz;
    const { eta, etaPrev, etaTmp, lap, brk } = this;
    for (let id = 0; id < n; id++) {
      const damp = FRICTION + BREAK_LAMBDA * brk[id];
      let en = 2 * eta[id] - etaPrev[id] + dt * dt * lap[id] - damp * dt * (eta[id] - etaPrev[id]);
      if (en > ETA_LIMIT) en = ETA_LIMIT;
      else if (en < -ETA_LIMIT) en = -ETA_LIMIT;
      etaTmp[id] = en;
    }
    // 交换：etaPrev <- 旧 eta；eta <- 新场；etaTmp <- 旧 eta（下轮覆盖）
    const oldPrev = this.etaPrev;
    this.etaPrev = this.eta;
    this.eta = this.etaTmp;
    this.etaTmp = oldPrev;

    this.time += dt;
    this.stepCount++;
    this.updateBoardKinematics();

    this.sampleTick++;
    if (this.sampleTick >= SAMPLE_EVERY) {
      this.sampleTick = 0;
      this.recordSample();
    }
  }

  private updateBoardKinematics(): void {
    for (let b = 0; b < this.boardCount; b++) {
      const kin = this.boardKinematics(b, this.time);
      this.boardDisp[b] = kin.pos;
      this.boardVel[b] = kin.vel;
    }
  }

  // ---------------------------------------------------------- 采样
  private pushRow(target: Float32Array[], iOrK: number, axis: 'x' | 'z'): void {
    const row = new Float32Array(axis === 'x' ? this.nz : this.nx);
    if (axis === 'x') {
      // 固定 x 列 iOrK：长度 nz
      for (let k = 0; k < this.nz; k++) row[k] = this.eta[this.idx(iOrK, k)];
    } else {
      // 固定 z 行 k=iOrK：长度 nx
      for (let i = 0; i < this.nx; i++) row[i] = this.eta[this.idx(i, iOrK)];
    }
    target.push(row);
  }

  private recordSample(): void {
    this.pushRow(this.gateLog, this.gateI, 'x');
    this.pushRow(this.farLog, this.farI, 'x');
    this.pushRow(this.leftLog, this.leftK, 'z');
    this.pushRow(this.rightLog, this.rightK, 'z');

    const strip = Math.max(2, Math.round(this.edgeStrip / this.dx));
    let far = -Infinity; let left = -Infinity; let right = -Infinity; let gen = -Infinity;
    const iFar0 = Math.max(0, this.nx - strip);
    const iGen1 = Math.min(this.nx - 1, strip);
    const kSide = Math.max(1, Math.round(this.edgeStrip / this.dz));
    for (let i = 0; i < this.nx; i++) {
      for (let k = 0; k < this.nz; k++) {
        const e = this.eta[this.idx(i, k)];
        if (i >= iFar0 && e > far) far = e;
        if (i <= iGen1 && e > gen) gen = e;
        if (k < kSide && e > left) left = e;
        if (k >= this.nz - kSide && e > right) right = e;
      }
    }
    this.edgeLog.push({ t: this.time, far, left, right, generator: gen });
  }

  /** 推进到指定 sim 时间（秒），返回步数 */
  runUntil(tEnd: number, onProgress?: (t: number) => void): number {
    let steps = 0;
    while (this.time < tEnd - 1e-9) {
      this.step(DT);
      steps++;
      if (onProgress && steps % 480 === 0) onProgress(this.time);
    }
    this.updateRenderArrays();
    return steps;
  }

  /** 当前水面最大升高（全池） */
  maxEta(): number {
    let m = -Infinity;
    const e = this.eta;
    for (let id = 0; id < e.length; id++) if (e[id] > m) m = e[id];
    return m;
  }

  // ---------------------------------------------------------- 渲染数组
  /** 由单元中心 η/foam 生成角点节点网格（相邻单元平均），供 WebGPU/Canvas 渲染 */
  updateRenderArrays(): void {
    const { nx, nz, nodeNx, nodeNz } = this;
    const etaAt = (i: number, k: number): number => this.eta[this.idx(Math.max(0, Math.min(nx - 1, i)), Math.max(0, Math.min(nz - 1, k)))];
    const foamAt = (i: number, k: number): number => this.foam[this.idx(Math.max(0, Math.min(nx - 1, i)), Math.max(0, Math.min(nz - 1, k)))];
    for (let ni = 0; ni < nodeNx; ni++) {
      const iL = ni - 1;
      const iR = ni;
      for (let nk = 0; nk < nodeNz; nk++) {
        const kD = nk - 1;
        const kU = nk;
        let se = 0; let sf = 0; let cnt = 0;
        for (const ii of [iL, iR]) {
          if (ii < 0 || ii >= nx) continue;
          for (const kk of [kD, kU]) {
            if (kk < 0 || kk >= nz) continue;
            se += etaAt(ii, kk);
            sf += foamAt(ii, kk);
            cnt++;
          }
        }
        const nid = ni * nodeNz + nk;
        this.nodeHeight[nid] = cnt ? se / cnt : 0;
        this.nodeFoam[nid] = cnt ? sf / cnt : 0;
      }
    }
    this.updateBoardKinematics();
  }
}
