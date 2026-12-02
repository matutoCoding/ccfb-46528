// 预演控制器：rAF 循环 + 固定步长物理累加 + 相机 rig（轨道/俯瞰/冲浪者跟浪）
// + FPS 统计与自适应渲染分辨率 + 周期测量回调。WebGPU/Canvas2D 渲染器可互换。
import { WaveEngine, DT } from '../sim/waveEngine';
import { computeMetrics } from '../sim/analysis';
import type { MachineConfig, PoolConfig, SafetyConfig, WaveMetrics, WaveProgram } from '../core/types';
import { createRenderer, buildCameraVP, type Renderer } from './webgpuRenderer';
import type { Vec3 } from './math';

export type CameraMode = 'orbit' | 'top' | 'surfer';

export interface PreviewHooks {
  onMetrics?: (m: WaveMetrics, fps: number, simTime: number) => void;
  onRendererKind?: (kind: 'webgpu' | 'canvas2d') => void;
  onEnded?: () => void;
}

export class PreviewController {
  private canvas: HTMLCanvasElement;
  private pool: PoolConfig;
  private machine: MachineConfig;
  private safety: SafetyConfig;
  private program: WaveProgram;
  private hooks: PreviewHooks;

  private engine: WaveEngine;
  private renderer: Renderer | null = null;
  private raf = 0;
  private lastTs = 0;
  private acc = 0;
  private destroyed = false;
  private initStarted = false;

  playing = true;
  speed = 1;
  mode: CameraMode = 'orbit';
  showGauges = true;
  adaptiveQuality = true;

  private fpsEma = 60;
  private fpsLowSince = 0;
  private quality = 1;
  private metricTimer = 0;
  private uiTimer = 0;
  private latestMetrics: WaveMetrics | null = null;

  // 轨道相机状态
  private az = -0.75;
  private el = 0.42;
  private dist = 30;
  private dragging = false;
  private lastPointer = { x: 0, y: 0 };

  // 冲浪者跟随状态
  private ride = { x: 6, y: 0, z: 6, visible: false };
  private now = 0;

  constructor(
    canvas: HTMLCanvasElement,
    pool: PoolConfig,
    machine: MachineConfig,
    safety: SafetyConfig,
    program: WaveProgram,
    hooks: PreviewHooks = {},
  ) {
    this.canvas = canvas;
    this.pool = pool;
    this.machine = machine;
    this.safety = safety;
    this.program = program;
    this.hooks = hooks;
    this.engine = new WaveEngine(pool, machine, safety.edgeStrip);
    this.engine.loadProgram(program);
    this.dist = Math.max(pool.length, pool.width) * 0.95;
    this.attachPointer();
    void this.initRenderer();
  }

  private async initRenderer(): Promise<void> {
    if (this.initStarted) return;
    this.initStarted = true;
    const renderer = await createRenderer(this.canvas, this.pool, this.machine);
    if (this.destroyed) { renderer.destroy(); return; }
    this.renderer = renderer;
    renderer.quality = this.quality;
    renderer.resize();
    this.hooks.onRendererKind?.(renderer.kind);
    this.lastTs = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  getRendererKind(): string | null {
    return this.renderer?.kind ?? null;
  }
  getMetrics(): WaveMetrics | null {
    return this.latestMetrics;
  }
  getSimTime(): number {
    return this.engine.time;
  }
  getDuration(): number {
    return this.program.duration + 14;
  }

  setProgram(program: WaveProgram, autoplay = true): void {
    this.program = program;
    this.engine = new WaveEngine(this.pool, this.machine, this.safety.edgeStrip);
    this.engine.loadProgram(program);
    this.acc = 0;
    this.ride = { x: 6, y: 0, z: this.pool.width / 2, visible: false };
    this.latestMetrics = null;
    this.playing = autoplay;
    this.renderer?.resize();
  }

  setSafety(safety: SafetyConfig): void {
    this.safety = safety;
  }

  togglePlay(): boolean {
    this.playing = !this.playing;
    if (this.playing && this.engine.time >= this.getDuration() - 0.01) {
      this.seekTo(0);
    }
    return this.playing;
  }
  setPlaying(p: boolean): void {
    this.playing = p;
    if (p && this.engine.time >= this.getDuration() - 0.01) this.seekTo(0);
  }
  reset(): void {
    this.engine.resetState();
    this.acc = 0;
    this.ride.visible = false;
    this.latestMetrics = null;
  }
  seekTo(t: number): void {
    const target = Math.max(0, Math.min(this.getDuration(), t));
    this.engine.resetState();
    this.engine.runUntil(target);
    this.engine.updateRenderArrays();
    this.acc = 0;
    this.latestMetrics = computeMetrics(this.engine, this.program, this.safety);
    this.hooks.onMetrics?.(this.latestMetrics, this.fpsEma, this.engine.time);
  }
  setSpeed(s: number): void { this.speed = s; }
  setMode(m: CameraMode): void { this.mode = m; }
  setShowGauges(b: boolean): void { this.showGauges = b; }

  // ---------------------------------------------------------- 指针轨道
  private onPointerDown = (e: PointerEvent): void => {
    if (this.mode !== 'orbit') return;
    this.dragging = true;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    this.canvas.setPointerCapture?.(e.pointerId);
  };
  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging || this.mode !== 'orbit') return;
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    this.az -= dx * 0.006;
    this.el = Math.max(0.06, Math.min(1.45, this.el - dy * 0.005));
  };
  private onPointerUp = (e: PointerEvent): void => {
    this.dragging = false;
    try { this.canvas.releasePointerCapture?.(e.pointerId); } catch { /* noop */ }
  };
  private onWheel = (e: WheelEvent): void => {
    if (this.mode !== 'orbit') return;
    e.preventDefault();
    this.dist = Math.max(8, Math.min(95, this.dist * Math.exp(e.deltaY * 0.0011)));
  };
  private attachPointer(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
  }

  // ---------------------------------------------------------- 相机
  private computeCamera(dt: number): { eye: Vec3; target: Vec3; fov: number } {
    const L = this.pool.length;
    const W = this.pool.width;
    if (this.mode === 'top') {
      return { eye: [L / 2, 46, W / 2 + 0.01], target: [L / 2, 0, W / 2], fov: 42 };
    }
    if (this.mode === 'surfer') {
      // 沿中心线寻找当前最大波峰并平滑跟随
      const kC = Math.floor(this.engine.nz / 2);
      let bestI = this.engine.gateI + 2;
      let bestE = -Infinity;
      for (let i = this.engine.gateI + 2; i < this.engine.nx - 3; i++) {
        for (let k = kC - 3; k <= kC + 3; k++) {
          const e = this.engine.eta[i * this.engine.nz + k];
          if (e > bestE) { bestE = e; bestI = i; }
        }
      }
      const tx = (bestI + 0.5) * this.engine.dx;
      this.ride.x += (tx - this.ride.x) * Math.min(1, dt * 2.2);
      this.ride.z = W / 2 + Math.sin(this.now * 0.9) * 0.7;
      const ni = Math.max(0, Math.min(this.engine.nodeNx - 1, Math.round(this.ride.x / this.engine.dx)));
      const nk = Math.max(0, Math.min(this.engine.nodeNz - 1, Math.round(this.ride.z / this.engine.dz)));
      const waterY = this.engine.nodeHeight[ni * this.engine.nodeNz + nk];
      this.ride.y = waterY;
      this.ride.visible = bestE > 0.12;
      const eye: Vec3 = [this.ride.x - 2.4, waterY + 1.55, this.ride.z + Math.sin(this.now * 0.6) * 0.25];
      const aheadNi = Math.min(this.engine.nodeNx - 1, ni + 28);
      const aheadY = this.engine.nodeHeight[aheadNi * this.engine.nodeNz + nk];
      const target: Vec3 = [this.ride.x + 8.5, aheadY + 0.25, this.ride.z];
      return { eye, target, fov: 74 };
    }
    // orbit
    const target: Vec3 = [L * 0.52, 0.15, W * 0.5];
    const ce = Math.cos(this.el);
    const eye: Vec3 = [
      target[0] + this.dist * ce * Math.sin(this.az),
      target[1] + this.dist * Math.sin(this.el),
      target[2] + this.dist * ce * Math.cos(this.az),
    ];
    return { eye, target, fov: 50 };
  }

  private computeSurferMesh(): { x: number; y: number; z: number; visible: boolean } {
    if (this.mode === 'surfer') return { x: this.ride.x, y: this.ride.y, z: this.ride.z, visible: false };
    return { x: this.ride.x, y: this.ride.y, z: this.ride.z, visible: this.ride.visible };
  }

  // ---------------------------------------------------------- 主循环
  private loop = (ts: number): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.loop);
    let frameDt = (ts - this.lastTs) / 1000;
    this.lastTs = ts;
    if (!Number.isFinite(frameDt) || frameDt <= 0) frameDt = 1 / 60;
    frameDt = Math.min(0.1, frameDt);
    this.now += frameDt;

    // FPS EMA
    const instFps = 1 / Math.max(1e-4, frameDt);
    this.fpsEma = this.fpsEma * 0.94 + instFps * 0.06;

    // 固定步长物理
    if (this.playing) {
      this.acc += frameDt * this.speed;
      let steps = 0;
      while (this.acc >= DT && steps < 10) {
        this.engine.step(DT);
        this.acc -= DT;
        steps++;
      }
      if (steps >= 10) this.acc = 0; // 掉帧保护
      if (this.engine.time >= this.getDuration()) {
        this.playing = false;
        this.hooks.onEnded?.();
      }
    }
    this.engine.updateRenderArrays();

    // 自适应画质
    if (this.adaptiveQuality && this.renderer?.kind === 'webgpu') {
      if (this.fpsEma < 45) {
        this.fpsLowSince += frameDt;
        if (this.fpsLowSince > 2.5 && this.quality > 0.6) {
          this.quality = Math.max(0.6, this.quality - 0.15);
          this.renderer.quality = this.quality;
          this.renderer.resize();
          this.fpsLowSince = 0;
        }
      } else {
        this.fpsLowSince = 0;
        if (this.fpsEma > 57 && this.quality < 1) {
          this.quality = Math.min(1, this.quality + 0.05);
          this.renderer.quality = this.quality;
          this.renderer.resize();
        }
      }
    }

    // 相机 + 渲染
    const cam = this.computeCamera(frameDt);
    const aspect = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    const vp = buildCameraVP(cam.eye, cam.target, cam.fov, aspect || 1.78);
    this.renderer?.resize();
    this.renderer?.render({
      engine: this.engine,
      camera: { vp, eye: cam.eye, time: this.now },
      mode: this.mode,
      surfer: this.computeSurferMesh(),
      breakX: this.latestMetrics?.breakX ?? null,
      edgeAlarm: this.latestMetrics?.edgeAlarm ?? false,
      alarmPulse: this.now,
      showGauges: this.showGauges,
    });

    // 周期测量回调（约 4Hz）
    this.metricTimer += frameDt;
    if (this.metricTimer >= 0.25) {
      this.metricTimer = 0;
      this.latestMetrics = computeMetrics(this.engine, this.program, this.safety);
      this.hooks.onMetrics?.(this.latestMetrics, this.fpsEma, this.engine.time);
    }
    this.uiTimer += frameDt;
    if (this.uiTimer >= 0.5) {
      this.uiTimer = 0;
      this.hooks.onMetrics?.(this.latestMetrics ?? computeMetrics(this.engine, this.program, this.safety), this.fpsEma, this.engine.time);
    }
  };

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.renderer?.destroy();
  }
}
