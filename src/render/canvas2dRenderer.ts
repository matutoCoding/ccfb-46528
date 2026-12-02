// Canvas2D 回退渲染器：当浏览器无 WebGPU 时接管预演。
// 用同一套 VP 矩阵把高度场网格投影到 2D，按深度排序绘制着色四边形，
// 并绘制池壁、32 推板、冲浪者与测量/报警标记。性能优先（网格抽稀）。
import type { MachineConfig, PoolConfig } from '../core/types';
import type { WaveEngine } from '../sim/waveEngine';
import { projectToCanvas, type Mat4, type Vec3 } from './math';
import type { RenderFrame, Renderer } from './webgpuRenderer';

interface P2 { x: number; y: number; depth: number; visible: boolean }

export class Canvas2DRenderer implements Renderer {
  readonly kind = 'canvas2d' as const;
  quality = 1;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private pool: PoolConfig;
  private machine: MachineConfig;
  private w = 800;
  private h = 500;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, pool: PoolConfig, machine: MachineConfig) {
    this.canvas = canvas;
    this.pool = pool;
    this.machine = machine;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas2D 不可用');
    this.ctx = ctx;
    this.resize();
  }

  resize(): void {
    const cw = this.canvas.clientWidth || 900;
    const ch = this.canvas.clientHeight || 560;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5) * this.quality;
    this.w = Math.max(2, Math.floor(cw * this.dpr));
    this.h = Math.max(2, Math.floor(ch * this.dpr));
    this.canvas.width = this.w;
    this.canvas.height = this.h;
  }

  destroy(): void { /* noop */ }

  private depthAt(x: number): number {
    const p = this.pool.profile;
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
  }

  private proj(vp: Mat4, p: Vec3): P2 {
    return projectToCanvas(vp, p, this.w, this.h);
  }

  private shade(eta: number, depth: number, foam: number, dhdx: number, dhdz: number, time: number): string {
    // 由高度梯度近似法线，固定太阳方向光照（与 WGSL 片元大致一致）
    const nx = -dhdx; const ny = 1; const nz = -dhdz;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const Lx = 0.45; const Ly = 0.82; const Lz = 0.35; const ll = Math.hypot(Lx, Ly, Lz);
    const diff = Math.max(0, (nx * Lx + ny * Ly + nz * Lz) / (nl * ll));
    const d = Math.max(0, Math.min(1, depth / 2));
    let r = 0.10 * 255 * (1 - d) + 0.012 * 255 * d;
    let g = 0.52 * 255 * (1 - d) + 0.14 * 255 * d;
    let b = 0.60 * 255 * (1 - d) + 0.28 * 255 * d;
    const light = 0.5 + 0.6 * diff;
    r *= light; g *= light; b *= light;
    // Fresnel 天空色近似
    const fres = 0.25;
    r = r * (1 - fres) + 0.55 * 255 * fres;
    g = g * (1 - fres) + 0.72 * 255 * fres;
    b = b * (1 - fres) + 0.90 * 255 * fres;
    // 泡沫（平滑阈值）
    const f = Math.max(0, Math.min(1, (foam - 0.22) / 0.48));
    if (f > 0) {
      r = r * (1 - f * 0.92) + 240 * f * 0.92;
      g = g * (1 - f * 0.92) + 247 * f * 0.92;
      b = b * (1 - f * 0.92) + 255 * f * 0.92;
    }
    const shimmer = 5 * Math.sin(eta * 12 + time * 2) ;
    return `rgb(${Math.max(0, Math.min(255, r + shimmer)) | 0},${Math.max(0, Math.min(255, g + shimmer)) | 0},${Math.max(0, Math.min(255, b + shimmer)) | 0})`;
  }

  render(f: RenderFrame): void {
    const ctx = this.ctx;
    const { engine, camera } = f;
    const vp = camera.vp;
    const W = this.w; const H = this.h;

    // 背景
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a1830');
    bg.addColorStop(1, '#0e2238');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const L = engine.pool.length;
    const PW = engine.pool.width;

    // ---- 池岸/池壁（投影多边形） ----
    this.drawBox2D(vp, 0, 0.02, -1.6, L + 1.2, 0.24, 2.6, '#5b6672');
    this.drawBox2D(vp, L / 2, (1 + -1.8) / 2, -0.18, L + 0.5, 2.8, 0.36, '#8a97a5');
    this.drawBox2D(vp, L / 2, (1 + -1.8) / 2, PW + 0.18, L + 0.5, 2.8, 0.36, '#8a97a5');
    this.drawBox2D(vp, L + 0.18, 0.25, PW / 2, 0.36, 1.5, PW + 0.7, '#74808d');
    this.drawBox2D(vp, -0.22, -0.45, PW / 2, 0.44, 2.9, PW + 0.7, '#74808d');

    // ---- 水面网格（粗网格抽稀 stride=2，角点对齐无空洞，按深度排序） ----
    const stride = 2;
    const nnx = engine.nodeNx; const nnz = engine.nodeNz;
    const cells: { ni: number; nk: number; ni2: number; nk2: number; d: number }[] = [];
    for (let ni = 0; ni < nnx - 1; ni += stride) {
      const ni2 = Math.min(nnx - 1, ni + stride);
      for (let nk = 0; nk < nnz - 1; nk += stride) {
        const nk2 = Math.min(nnz - 1, nk + stride);
        const cx = ((ni + ni2) / 2) * engine.dx;
        const cz = ((nk + nk2) / 2) * engine.dz;
        const p = this.proj(vp, [cx, 0, cz]);
        if (p.visible) cells.push({ ni, nk, ni2, nk2, d: p.depth });
      }
    }
    cells.sort((a, b) => b.d - a.d); // 远的先画
    for (const c of cells) {
      const { ni, nk, ni2, nk2 } = c;
      const ids = [ni * nnz + nk, ni2 * nnz + nk, ni2 * nnz + nk2, ni * nnz + nk2];
      const pts = ids.map((id) => {
        const nxPos = (id / nnz | 0) * engine.dx;
        const nzPos = (id % nnz) * engine.dz;
        const y = Math.max(engine.nodeHeight[id], -this.depthAt(nxPos) + 0.02); // 干床钳制
        return this.proj(vp, [nxPos, y, nzPos]);
      });
      if (pts.some((p) => !p.visible)) continue;
      const hMid = (engine.nodeHeight[ids[0]] + engine.nodeHeight[ids[2]]) / 2;
      const foam = (engine.nodeFoam[ids[0]] + engine.nodeFoam[ids[2]]) / 2;
      const depth = this.depthAt(((ni + ni2) / 2) * engine.dx);
      const kcm = Math.round((nk + nk2) / 2);
      const nim = Math.round((ni + ni2) / 2);
      const hAt = (niCol: number, nkRow: number): number => engine.nodeHeight[niCol * nnz + nkRow];
      const dhdx = (hAt(ni2, kcm) - hAt(ni, kcm)) / ((ni2 - ni) * engine.dx);
      const dhdz = (hAt(nim, nk2) - hAt(nim, nk)) / ((nk2 - nk) * engine.dz);
      ctx.fillStyle = this.shade(hMid, depth, foam, dhdx, dhdz, camera.time);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let q = 1; q < 4; q++) ctx.lineTo(pts[q].x, pts[q].y);
      ctx.closePath();
      ctx.fill();
    }

    // ---- 32 推板（投影竖板） ----
    for (let b = 0; b < engine.boardCount; b++) {
      const zb = (b + 0.5) * engine.boardWidth;
      const x = 0.02 + engine.boardDisp[b] * 0.92;
      const top = this.proj(vp, [x, 0.62, zb]);
      const bot = this.proj(vp, [x, -1.6, zb]);
      if (!top.visible || !bot.visible) continue;
      ctx.strokeStyle = b % 4 === 0 ? '#9fd8ff' : '#7d93a8';
      ctx.lineWidth = Math.max(1, 3 * this.dpr);
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(bot.x, bot.y);
      ctx.stroke();
    }

    // ---- 测量门 / 破碎标记 / 报警条 ----
    if (f.showGauges) {
      const gx = engine.pool.measureX;
      const a = this.proj(vp, [gx, 0.12, 0.2]);
      const b = this.proj(vp, [gx, 0.12, PW - 0.2]);
      if (a.visible && b.visible) {
        ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2.5 * this.dpr;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      if (f.breakX !== null) {
        const p = this.proj(vp, [f.breakX, 1.5, PW / 2]);
        if (p.visible) {
          ctx.fillStyle = '#fbbf24';
          ctx.fillRect(p.x - 3 * this.dpr, p.y - 10 * this.dpr, 6 * this.dpr, 14 * this.dpr);
        }
      }
      if (f.edgeAlarm) {
        const pulse = 0.5 + 0.5 * Math.sin(f.alarmPulse * 9);
        ctx.strokeStyle = `rgba(239,68,68,${0.5 + 0.5 * pulse})`;
        ctx.lineWidth = 5 * this.dpr;
        const e1 = this.proj(vp, [L - 0.1, 0.2, 0]); const e2 = this.proj(vp, [L - 0.1, 0.2, PW]);
        if (e1.visible && e2.visible) { ctx.beginPath(); ctx.moveTo(e1.x, e1.y); ctx.lineTo(e2.x, e2.y); ctx.stroke(); }
      }
    }

    // ---- 冲浪者标记 ----
    if (f.mode !== 'surfer' && f.surfer.visible) {
      const p = this.proj(vp, [f.surfer.x, f.surfer.y + 0.1, f.surfer.z]);
      if (p.visible) {
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, 10 * this.dpr, 4 * this.dpr, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.arc(p.x, p.y - 8 * this.dpr, 3.5 * this.dpr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 回退标识
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = `${11 * this.dpr}px system-ui, sans-serif`;
    ctx.fillText('Canvas2D 兼容渲染（WebGPU 不可用）', 10 * this.dpr, H - 10 * this.dpr);
  }

  /** 绘制一个投影立方体的可见轮廓/填充（简化为底面+顶面多边形） */
  private drawBox2D(vp: Mat4, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, color: string): void {
    const hx = sx / 2; const hy = sy / 2; const hz = sz / 2;
    const corners: Vec3[] = [
      [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
      [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
      [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
      [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
    ];
    const pts = corners.map((c) => this.proj(vp, c));
    if (pts.every((p) => !p.visible)) return;
    const ctx = this.ctx;
    ctx.fillStyle = color;
    // 顶面 (4,5,6,7) 与朝相机的侧面简化填充
    const face = (idx: number[], alpha = 1): void => {
      if (idx.some((i) => !pts[i].visible)) return;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(pts[idx[0]].x, pts[idx[0]].y);
      for (let k = 1; k < idx.length; k++) ctx.lineTo(pts[idx[k]].x, pts[idx[k]].y);
      ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 1;
    };
    face([4, 5, 6, 7], 0.95); // 顶
    face([0, 1, 5, 4], 0.8); // -z
    face([1, 2, 6, 5], 0.7); // +x
    face([3, 2, 6, 7], 0.85); // +z
    face([0, 3, 2, 1], 0.6); // 底
  }
}
