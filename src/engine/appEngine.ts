import { WaveSimulator, requestWaveDevice, type CrestInfo } from './simulator';
import { WaveRenderer, type CameraMode } from './renderer';
import { compileProgram, DEFAULT_SAMPLE_DT } from '../core/timeline';
import type { CompiledProgram } from '../core/types';
import { decomposeReflection, measureWaves } from '../core/waveTheory';
import { restDepthAt } from '../core/geometry';
import type {
  BreakPointResult,
  GaugeSpec,
  PaddleMachineConfig,
  PoolConfig,
  ReflectionResult,
  WaveMeasurement,
  WaveProgram,
} from '../core/types';

const GAUGE_DT = 1 / 15; // 浪高仪回读采样率
const CREST_DT = 1 / 10;

export interface FpsStats {
  fps: number;
  simSpeed: number;
  frameMs: number;
}

/** 单只浪高仪的滚动时序记录 */
export class GaugeRecorder {
  readonly maxSamples: number;
  readonly dt: number;
  private data: Float32Array;
  private head = 0;
  private filled = 0;

  constructor(dt = GAUGE_DT, windowSec = 90) {
    this.dt = dt;
    this.maxSamples = Math.ceil(windowSec / dt);
    this.data = new Float32Array(this.maxSamples);
  }

  push(eta: number) {
    this.data[this.head] = eta;
    this.head = (this.head + 1) % this.maxSamples;
    this.filled = Math.min(this.filled + 1, this.maxSamples);
  }

  /** 按时间顺序返回最近 n 秒样本 */
  recent(windowSec?: number): Float32Array {
    const want = windowSec ? Math.min(this.filled, Math.ceil(windowSec / this.dt)) : this.filled;
    const out = new Float32Array(want);
    for (let k = 0; k < want; k++) {
      out[k] = this.data[(this.head - want + k + this.maxSamples) % this.maxSamples];
    }
    return out;
  }

  get count() {
    return this.filled;
  }

  clear() {
    this.head = 0;
    this.filled = 0;
    this.data.fill(0);
  }
}

export class SimulationEngine {
  simulator!: WaveSimulator;
  renderer!: WaveRenderer;
  private canvas: HTMLCanvasElement;
  private pool: PoolConfig;
  private machine: PaddleMachineConfig;
  private gauges: GaugeSpec[] = [];
  private recorders: GaugeRecorder[] = [];
  private raf = 0;
  private running = false;
  private lastT = 0;
  private gaugeAcc = 0;
  private crestAcc = 0;
  private latestCrest: CrestInfo | null = null;
  private fpsWindow: number[] = [];
  private onStats?: (s: FpsStats) => void;
  private onCrest?: (c: CrestInfo) => void;
  private compiled: CompiledProgram | null = null;
  private paddleOffsets = new Float32Array(32);
  private lastReadback: Promise<void> = Promise.resolve();

  constructor(canvas: HTMLCanvasElement, pool: PoolConfig, machine: PaddleMachineConfig) {
    this.canvas = canvas;
    this.pool = pool;
    this.machine = machine;
  }

  async init(): Promise<void> {
    const { device, context, format } = await requestWaveDevice(this.canvas);
    this.simulator = new WaveSimulator(device, context, this.pool, this.machine);
    await this.simulator.init();
    this.renderer = new WaveRenderer(this.canvas, device, format, this.pool, this.machine);
    await this.renderer.init(this.simulator);
  }

  setGauges(gauges: GaugeSpec[]) {
    this.gauges = gauges;
    this.simulator.setupGauges(gauges);
    this.recorders = gauges.map(() => new GaugeRecorder());
    this.renderer.setGauges(gauges.map((g) => [g.x, g.y]));
  }

  loadProgram(prog: WaveProgram) {
    this.compiled = compileProgram(prog, DEFAULT_SAMPLE_DT);
    this.simulator.loadProgram(this.compiled);
    this.reset();
  }

  reset() {
    this.simulator.reset();
    this.recorders.forEach((r) => r.clear());
    this.latestCrest = null;
    this.gaugeAcc = 0;
    this.crestAcc = 0;
    this.paddleOffsets.fill(0);
    this.renderer.setPaddleOffsets(this.paddleOffsets);
  }

  play() {
    if (this.running) return;
    this.running = true;
    this.lastT = performance.now();
    const loop = (t: number) => {
      if (!this.running) return;
      this.frame(t);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  pause() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  get isRunning() {
    return this.running;
  }
  get simTime() {
    return this.simulator.simTime;
  }
  get crest() {
    return this.latestCrest;
  }

  onStatsUpdate(cb: (s: FpsStats) => void) {
    this.onStats = cb;
  }
  onCrestUpdate(cb: (c: CrestInfo) => void) {
    this.onCrest = cb;
  }

  setCameraMode(mode: CameraMode) {
    this.renderer.setCamera({ mode });
  }
  orbit(dAz: number, dEl: number, dDist: number) {
    const c = this.renderer.cameraState;
    this.renderer.setCamera({
      azimuth: c.azimuth + dAz,
      elevation: Math.min(1.45, Math.max(0.08, c.elevation + dEl)),
      distance: Math.min(160, Math.max(12, c.distance + dDist)),
    });
  }

  private frame(t: number) {
    const frameMs = t - this.lastT;
    this.lastT = t;
    // 固定步长:一帧推进 1/60s 模拟时间;掉帧时模拟时钟等比放慢(不跳步、保证稳定)
    this.simulator.step();

    // 推板视觉位置(从编译表采样,与着色器一致)
    const time = this.simulator.simTime;
    if (this.compiled) {
      const s = Math.min((this.compiled.positions[0]?.length ?? 1) - 1, Math.floor(time / DEFAULT_SAMPLE_DT));
      for (let p = 0; p < this.machine.count; p++) {
        const arr = this.compiled.positions[p];
        this.paddleOffsets[p] = arr ? arr[Math.min(s, arr.length - 1)] : 0;
      }
    }
    this.renderer.setPaddleOffsets(this.paddleOffsets);

    this.gaugeAcc += frameMs / 1000;
    this.crestAcc += frameMs / 1000;
    const follow = this.latestCrest ? { x: this.latestCrest.crestX, y: this.latestCrest.crestY } : null;
    this.renderer.render(this.simulator, follow, { showGauges: true, showBed: true });

    if (this.gaugeAcc >= GAUGE_DT) {
      this.gaugeAcc = 0;
      this.lastReadback = this.lastReadback.then(() => this.sampleGauges());
    }
    if (this.crestAcc >= CREST_DT) {
      this.crestAcc = 0;
      this.lastReadback = this.lastReadback.then(() => this.sampleCrest());
    }

    this.fpsWindow.push(frameMs);
    if (this.fpsWindow.length > 60) this.fpsWindow.shift();
    const avgMs = this.fpsWindow.reduce((a, b) => a + b, 0) / this.fpsWindow.length;
    this.onStats?.({
      fps: 1000 / Math.max(avgMs, 1e-6),
      frameMs: avgMs,
      simSpeed: (1 / 60) / Math.max(avgMs / 1000, 1e-6),
    });
  }

  private async sampleGauges() {
    const { eta } = await this.simulator.readGauges();
    for (let k = 0; k < this.recorders.length; k++) this.recorders[k].push(eta[k]);
  }

  private async sampleCrest() {
    this.latestCrest = await this.simulator.readCrest();
    this.onCrest?.(this.latestCrest);
  }

  /** 测量指定浪高仪最近窗口的波参数 */
  measureGauge(index: number, windowSec?: number): WaveMeasurement | null {
    const rec = this.recorders[index];
    if (!rec || rec.count < 8) return null;
    const series = rec.recent(windowSec);
    return measureWaves(series, rec.dt);
  }

  /** 合田二分点反射分解:gauges[a] 为上游,b 为下游 */
  measureReflection(a: number, b: number): ReflectionResult | null {
    const ra = this.recorders[a];
    const rb = this.recorders[b];
    if (!ra || !rb || ra.count < 32) return null;
    const sa = ra.recent(60);
    const sb = rb.recent(60);
    const ga = this.gauges[a];
    const gb = this.gauges[b];
    const dx = Math.abs(gb.x - ga.x);
    const h = restDepthAt(this.pool, (ga.x + gb.x) / 2);
    try {
      return decomposeReflection(sa, sb, dx, ra.dt, h);
    } catch {
      return null;
    }
  }

  /** 当前破碎点结果(结合网格水深) */
  breakPoint(): BreakPointResult {
    if (!this.latestCrest || this.latestCrest.breakX === null || this.latestCrest.breakY === null) {
      return { x: null, y: null, waterDepth: null, waveHeight: null };
    }
    const c = this.latestCrest;
    const h = restDepthAt(this.pool, c.breakX ?? 0);
    return {
      x: c.breakX,
      y: c.breakY,
      waterDepth: h,
      waveHeight: c.breakEta,
    };
  }

  getRecorder(index: number): GaugeRecorder | undefined {
    return this.recorders[index];
  }

  dispose() {
    this.pause();
  }
}
