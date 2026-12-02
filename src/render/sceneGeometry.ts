// 场景几何构建：交错顶点 (pos3, normal3, color3) 的非索引三角形网格
// WebGPU 与 Canvas2D 回退渲染共用同一份场景描述。
import type { MachineConfig, PoolConfig } from '../core/types';
import type { WaveEngine } from '../sim/waveEngine';

export type RGB = [number, number, number];

const FLOATS_PER_VERTEX = 9;

export class MeshBuilder {
  private data: number[] = [];
  get vertexCount(): number {
    return this.data.length / FLOATS_PER_VERTEX;
  }
  toFloat32(): Float32Array {
    return new Float32Array(this.data);
  }
  reset(): void {
    this.data.length = 0;
  }
  private pushVertex(p: number[], n: number[], c: RGB): void {
    this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2]);
  }
  /** 轴对齐（可绕 Y 旋转）立方体，非索引 12 三角形 */
  addBox(
    cx: number, cy: number, cz: number,
    sx: number, sy: number, sz: number,
    color: RGB, yaw = 0,
  ): void {
    const hx = sx / 2; const hy = sy / 2; const hz = sz / 2;
    const cos = Math.cos(yaw); const sin = Math.sin(yaw);
    // 局部角点 -> 世界（绕 Y）
    const W = (lx: number, ly: number, lz: number): [number, number, number] => [
      cx + lx * cos + lz * sin,
      cy + ly,
      cz - lx * sin + lz * cos,
    ];
    const N = (nx: number, ny: number, nz: number): [number, number, number] => [
      nx * cos + nz * sin,
      ny,
      -nx * sin + nz * cos,
    ];
    // 8 角点
    const c000 = W(-hx, -hy, -hz); const c100 = W(hx, -hy, -hz);
    const c110 = W(hx, hy, -hz); const c010 = W(-hx, hy, -hz);
    const c001 = W(-hx, -hy, hz); const c101 = W(hx, -hy, hz);
    const c111 = W(hx, hy, hz); const c011 = W(-hx, hy, hz);
    const faces: { n: [number, number, number]; v: [number[], number[], number[], number[]] }[] = [
      { n: N(0, 0, 1), v: [c001, c101, c111, c011] }, // +z
      { n: N(0, 0, -1), v: [c100, c000, c010, c110] }, // -z
      { n: N(1, 0, 0), v: [c101, c100, c110, c111] }, // +x
      { n: N(-1, 0, 0), v: [c000, c001, c011, c010] }, // -x
      { n: N(0, 1, 0), v: [c010, c110, c111, c011] }, // +y
      { n: N(0, -1, 0), v: [c000, c100, c101, c001] }, // -y
    ];
    for (const f of faces) {
      const [a, b, c, d] = f.v;
      this.pushVertex(a, f.n, color);
      this.pushVertex(b, f.n, color);
      this.pushVertex(c, f.n, color);
      this.pushVertex(a, f.n, color);
      this.pushVertex(c, f.n, color);
      this.pushVertex(d, f.n, color);
    }
  }

  /** 水平四边形条带（4 点，法向近似 +y） */
  addQuad(p0: number[], p1: number[], p2: number[], p3: number[], color: RGB, normal: [number, number, number] = [0, 1, 0]): void {
    this.pushVertex(p0, normal, color);
    this.pushVertex(p1, normal, color);
    this.pushVertex(p2, normal, color);
    this.pushVertex(p0, normal, color);
    this.pushVertex(p2, normal, color);
    this.pushVertex(p3, normal, color);
  }
}

const CONCRETE: RGB = [0.62, 0.68, 0.74];
const CONCRETE_DARK: RGB = [0.42, 0.48, 0.55];
const DECK: RGB = [0.72, 0.76, 0.80];
const SAND: RGB = [0.78, 0.68, 0.50];
const SAND_DEEP: RGB = [0.55, 0.52, 0.46];
const METAL: RGB = [0.45, 0.56, 0.68];
const CYAN: RGB = [0.15, 0.85, 1.0];
const AMBER: RGB = [1.0, 0.72, 0.2];
const RED: RGB = [0.95, 0.25, 0.25];

/** 静态场景：池底（按底坡）、四壁、池岸甲板 */
export function buildStaticScene(pool: PoolConfig, machine: MachineConfig): Float32Array {
  const mb = new MeshBuilder();
  const L = pool.length;
  const W = pool.width;

  // ---- 池底网格（y = -depth(x)），颜色随水深 ----
  const nx = Math.round(L * pool.cellsPerMeter);
  const nz = Math.round(W * pool.cellsPerMeter);
  const dx = L / nx;
  const dz = W / nz;
  const depthAt = (x: number): number => {
    const p = pool.profile;
    if (x <= p[0].x) return p[0].depth;
    const last = p[p.length - 1];
    if (x >= last.x) return last.depth;
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i]; const b = p[i + 1];
      if (x >= a.x && x <= b.x) {
        const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
        return a.depth + (b.depth - a.depth) * t;
      }
    }
    return last.depth;
  };
  const floorColor = (d: number): RGB => {
    const t = Math.max(0, Math.min(1, (d - 0.1) / 1.7));
    return [
      SAND[0] + (SAND_DEEP[0] - SAND[0]) * t,
      SAND[1] + (SAND_DEEP[1] - SAND[1]) * t,
      SAND[2] + (SAND_DEEP[2] - SAND[2]) * t,
    ];
  };
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nz; k++) {
      const x0 = i * dx; const x1 = (i + 1) * dx;
      const z0 = k * dz; const z1 = (k + 1) * dz;
      const y0 = -depthAt(x0) - 0.02;
      const y1 = -depthAt(x1) - 0.02;
      const c = floorColor((depthAt(x0) + depthAt(x1)) / 2);
      mb.addQuad(
        [x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1], c,
      );
    }
  }

  // ---- 池岸甲板（四周条带，顶面 y≈0.12） ----
  mb.addBox(L / 2, 0.02, -1.6, L + 1.2, 0.24, 2.6, DECK); // 后侧(造浪机后方)
  mb.addBox(L / 2, 0.02, W + 1.6, L + 1.2, 0.24, 2.6, DECK); // 前侧
  mb.addBox(-1.6, 0.02, W / 2, 2.6, 0.24, W + 1.2, DECK); // 造浪端外侧
  mb.addBox(L + 1.6, 0.02, W / 2, 2.6, 0.24, W + 1.2, DECK); // 远端外侧

  // ---- 四壁（混凝土） ----
  const wallTop = 1.0;
  // 两侧长墙：底到 -1.8（深水区），顶 1.0
  mb.addBox(L / 2, (wallTop + -1.8) / 2, -0.18, L + 0.5, wallTop + 1.8, 0.36, CONCRETE);
  mb.addBox(L / 2, (wallTop + -1.8) / 2, W + 0.18, L + 0.5, wallTop + 1.8, 0.36, CONCRETE);
  // 远端墙（浅滩端，底部约 -0.2）
  mb.addBox(L + 0.18, (wallTop + -0.5) / 2, W / 2, 0.36, wallTop + 0.5, W + 0.7, CONCRETE_DARK);
  // 造浪机墙/梁（推板后方）
  mb.addBox(-0.22, (wallTop + -1.9) / 2, W / 2, 0.44, wallTop + 1.9, W + 0.7, CONCRETE_DARK);
  // 造浪机顶部横梁（32 板机组盖板）
  mb.addBox(0.05, 1.15, W / 2, 0.5, 0.35, W + 0.2, [0.30, 0.38, 0.48]);

  // 32 板位置刻度（池岸侧的小标记，帮助辨识板序）
  const bw = W / machine.boardCount;
  for (let b = 0; b < machine.boardCount; b++) {
    const zb = (b + 0.5) * bw;
    mb.addBox(-0.05, 1.36, zb, 0.12, 0.12, bw * 0.5, b % 4 === 0 ? CYAN : CONCRETE_DARK);
  }
  return mb.toFloat32();
}

export interface DynamicOpts {
  mode: 'orbit' | 'top' | 'surfer';
  surfer: { x: number; y: number; z: number; visible: boolean };
  breakX: number | null;
  edgeAlarm: boolean;
  alarmPulse: number; // 0..1
  showGauges: boolean;
}

/** 每帧动态几何：32 推板（实时位移）+ 冲浪者 + 测量/报警标记 */
export function buildDynamicScene(engine: WaveEngine, opts: DynamicOpts): Float32Array {
  const mb = new MeshBuilder();
  const pool = engine.pool;
  const W = pool.width;
  const L = pool.length;
  const nb = engine.boardCount;
  const bw = engine.boardWidth;

  // ---- 32 块推板（位移来自引擎当前帧） ----
  for (let b = 0; b < nb; b++) {
    const zb = (b + 0.5) * bw;
    const disp = engine.boardDisp[b];
    const x = 0.02 + disp * 0.92;
    // 板体：高 2.3m，覆盖深水到水面以上
    mb.addBox(x, -0.55, zb, 0.16, 2.3, bw * 0.92, METAL);
    // 板顶加强条
    mb.addBox(x, 0.62, zb, 0.2, 0.12, bw * 0.96, [0.30, 0.38, 0.48]);
  }

  // ---- 测量门（x=measureX）青色浮标线 + 两端标杆 ----
  if (opts.showGauges) {
    const gx = pool.measureX;
    mb.addBox(gx, 0.10, W / 2, 0.07, 0.06, W - 0.4, CYAN);
    mb.addBox(gx, 0.55, 0.18, 0.09, 1.1, 0.09, CYAN);
    mb.addBox(gx, 0.55, W - 0.18, 0.09, 1.1, 0.09, CYAN);

    // ---- 破碎位置标记（琥珀色旗杆） ----
    if (opts.breakX !== null) {
      const bx = opts.breakX;
      mb.addBox(bx, 0.75, W / 2, 0.09, 1.5, 0.09, AMBER);
      mb.addBox(bx + 0.28, 1.35, W / 2, 0.56, 0.32, 0.05, AMBER);
    }

    // ---- 池边反射报警红色警戒条（脉冲） ----
    if (opts.edgeAlarm) {
      const pulse = 0.55 + 0.45 * Math.sin(opts.alarmPulse * 9.0);
      const rc: RGB = [RED[0] * pulse + 0.25, RED[1] * pulse * 0.5, RED[2] * pulse * 0.5];
      mb.addBox(L - 0.12, 0.18, W / 2, 0.12, 0.16, W, rc); // 远端
      mb.addBox(L / 2, 0.18, 0.08, L, 0.16, 0.12, rc); // 左岸
      mb.addBox(L / 2, 0.18, W - 0.08, L, 0.16, 0.12, rc); // 右岸
    }
  }

  // ---- 冲浪者（轨道/俯瞰模式显示；冲浪者第一视角隐藏自身） ----
  if (opts.mode !== 'surfer' && opts.surfer.visible) {
    const s = opts.surfer;
    const boardColor: RGB = [0.98, 0.62, 0.16];
    const suit: RGB = [0.07, 0.12, 0.20];
    const skin: RGB = [0.92, 0.74, 0.56];
    mb.addBox(s.x, s.y + 0.05, s.z, 1.9, 0.09, 0.56, boardColor); // 板（长轴沿 x）
    mb.addBox(s.x - 0.1, s.y + 0.28, s.z, 0.52, 0.34, 0.30, suit); // 腿
    mb.addBox(s.x + 0.05, s.y + 0.66, s.z, 0.36, 0.52, 0.24, suit); // 躯干
    mb.addBox(s.x + 0.08, s.y + 1.02, s.z, 0.22, 0.22, 0.22, skin); // 头
    mb.addBox(s.x + 0.28, s.y + 0.72, s.z + 0.16, 0.5, 0.12, 0.12, suit); // 前手臂
  }

  return mb.toFloat32();
}

export const SCENE_STRIDE = FLOATS_PER_VERTEX;
