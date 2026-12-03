import { GAUGE_WGSL, REDUCE_WGSL, REDUCE_WORKGROUP, SIM_STEP_WGSL, SIM_WORKGROUP } from './shaders';
import type { CompiledProgram, GaugeSpec, PaddleMachineConfig, PoolConfig } from '../core/types';
import { buildBedField, cellSize, paddleCenters, worldToCell } from '../core/geometry';

export const SIM_DT = 1 / 240;
const SUBSTEPS = 4; // 每渲染步 4 子步 → 渲染 dt = 1/60
/** uniform 缓冲字节数:17 个标量 + 两个 32 元素 f32 数组(每个 128B) */
const UNIFORM_SIZE = 17 * 4 + 2 * 32 * 4;
const PADDLE_V_OFFSET = 17; // f32 槽
const PADDLE_X_OFFSET = 17 + 32;

/** 每次回读的浪峰/破碎信息 */
export interface CrestInfo {
  maxEta: number;
  crestX: number;
  crestY: number;
  breakX: number | null;
  breakY: number | null;
  breakEta: number | null;
}

export class SimError extends Error {}

function gridCount(nx: number, ny: number, workgroup: number) {
  return { x: Math.ceil(nx / workgroup), y: Math.ceil(ny / workgroup) };
}

export class WaveSimulator {
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly pool: PoolConfig;
  readonly machine: PaddleMachineConfig;
  readonly stride: number;
  readonly cells: number;

  private etaBuf: GPUBuffer[] = [];
  private huBuf: GPUBuffer[] = [];
  private hvBuf: GPUBuffer[] = [];
  private bedBuf!: GPUBuffer;
  private brkBuf!: GPUBuffer;
  private uniformBuf!: GPUBuffer;
  private stepPipeline!: GPUComputePipeline;
  private bindGroups: GPUBindGroup[] = [];
  private reducePipeline!: GPUComputePipeline;
  private reduceUniform!: GPUBuffer;
  private reduceOut!: GPUBuffer;
  private reduceReadback!: GPUBuffer;
  private gaugePipeline!: GPUComputePipeline;
  private gaugeUniform!: GPUBuffer;
  private gaugeCells!: GPUBuffer;
  private gaugeOut!: GPUBuffer;
  private gaugeReadback!: GPUBuffer;
  private paddleRowStart = 0;
  private paddleRowEnd = 0;
  private gaugeCount = 0;
  private time = 0;
  private program: CompiledProgram | null = null;
  private playhead = 0;
  private front = 0;

  constructor(device: GPUDevice, context: GPUCanvasContext, pool: PoolConfig, machine: PaddleMachineConfig) {
    this.device = device;
    this.context = context;
    this.pool = pool;
    this.machine = machine;
    this.stride = pool.grid.ny;
    this.cells = pool.grid.nx * pool.grid.ny;
    this.computePaddleRows();
  }

  private computePaddleRows() {
    const { dy } = cellSize(this.pool);
    const centers = paddleCenters(this.machine);
    const rows = centers.map((yc) => Math.floor((yc - dy / 2) / dy));
    this.paddleRowStart = Math.max(0, Math.min(...rows));
    this.paddleRowEnd = Math.min(this.stride - 1, Math.max(...rows));
  }

  /** 网格行 j 对应的推板编号(就近映射) */
  private rowPaddleIndex(j: number): number {
    const { dy } = cellSize(this.pool);
    const yc = (j + 0.5) * dy;
    const centers = paddleCenters(this.machine);
    let best = 0;
    let bestD = Infinity;
    for (let p = 0; p < centers.length; p++) {
      const d = Math.abs(centers[p] - yc);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  async init(): Promise<void> {
    const n = this.cells;
    const makeBuf = (): GPUBuffer =>
      this.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

    const bed = buildBedField(this.pool);
    const eta0 = new Float32Array(n); // 静水面 eta=0,水深 h = eta − bed
    const zero = new Float32Array(n);

    for (let k = 0; k < 2; k++) {
      const eta = makeBuf();
      const hu = makeBuf();
      const hv = makeBuf();
      this.device.queue.writeBuffer(eta, 0, eta0);
      this.device.queue.writeBuffer(hu, 0, zero);
      this.device.queue.writeBuffer(hv, 0, zero);
      this.etaBuf.push(eta);
      this.huBuf.push(hu);
      this.hvBuf.push(hv);
    }
    this.bedBuf = makeBuf();
    this.device.queue.writeBuffer(this.bedBuf, 0, bed);
    this.brkBuf = makeBuf();
    this.device.queue.writeBuffer(this.brkBuf, 0, zero);

    this.uniformBuf = this.device.createBuffer({
      size: UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const module = this.device.createShaderModule({ code: SIM_STEP_WGSL });
    this.stepPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'stepMain' },
    });

    // ping-pong:front 为输入,1-front 为输出
    const layout = this.stepPipeline.getBindGroupLayout(0);
    for (let k = 0; k < 2; k++) {
      const o = 1 - k;
      this.bindGroups[k] = this.device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuf } },
          { binding: 1, resource: { buffer: this.etaBuf[k] } },
          { binding: 2, resource: { buffer: this.huBuf[k] } },
          { binding: 3, resource: { buffer: this.hvBuf[k] } },
          { binding: 4, resource: { buffer: this.etaBuf[o] } },
          { binding: 5, resource: { buffer: this.huBuf[o] } },
          { binding: 6, resource: { buffer: this.hvBuf[o] } },
          { binding: 7, resource: { buffer: this.bedBuf } },
          { binding: 8, resource: { buffer: this.brkBuf } },
        ],
      });
    }

    this.initReduce();
  }

  private initReduce() {
    const n = this.cells;
    const groups = Math.ceil(n / REDUCE_WORKGROUP);
    this.reducePipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: this.device.createShaderModule({ code: REDUCE_WGSL }), entryPoint: 'reduceMain' },
    });
    this.reduceUniform = this.device.createBuffer({ size: 20, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.reduceOut = this.device.createBuffer({
      size: groups * 6 * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.reduceReadback = this.device.createBuffer({
      size: groups * 6 * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const { dx, dy } = cellSize(this.pool);
    const u32 = new Uint32Array(5);
    u32[0] = n;
    u32[1] = this.stride;
    const f = new Float32Array(u32.buffer);
    f[2] = dx;
    f[3] = dy;
    f[4] = 0.05; // crestThresh
    this.device.queue.writeBuffer(this.reduceUniform, 0, u32);
  }

  setupGauges(gauges: GaugeSpec[]) {
    const cellsArr = new Int32Array(gauges.length * 2);
    gauges.forEach((g, k) => {
      const c = worldToCell(this.pool, g.x, g.y);
      cellsArr[k * 2] = c.i;
      cellsArr[k * 2 + 1] = c.j;
    });
    this.gaugeCount = gauges.length;
    this.gaugeUniform = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const gu = new Uint32Array(4);
    gu[0] = gauges.length;
    gu[1] = this.stride;
    this.device.queue.writeBuffer(this.gaugeUniform, 0, gu);
    this.gaugeCells = this.device.createBuffer({
      size: Math.max(16, cellsArr.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.gaugeCells, 0, cellsArr);
    this.gaugeOut = this.device.createBuffer({
      size: Math.max(16, gauges.length * 2 * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.gaugeReadback = this.device.createBuffer({
      size: Math.max(16, gauges.length * 2 * 4),
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this.gaugePipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: this.device.createShaderModule({ code: GAUGE_WGSL }), entryPoint: 'gaugeMain' },
    });
  }

  loadProgram(prog: CompiledProgram) {
    this.program = prog;
    this.playhead = 0;
  }

  reset() {
    const zero = new Float32Array(this.cells);
    const eta0 = new Float32Array(this.cells); // 静水面 eta=0
    for (const b of this.etaBuf) this.device.queue.writeBuffer(b, 0, eta0);
    for (const b of this.huBuf) this.device.queue.writeBuffer(b, 0, zero);
    for (const b of this.hvBuf) this.device.queue.writeBuffer(b, 0, zero);
    this.device.queue.writeBuffer(this.brkBuf, 0, zero);
    this.time = 0;
    this.playhead = 0;
    this.front = 0;
  }

  get simTime() {
    return this.time;
  }
  get frontIndex() {
    return this.front;
  }

  private paddleState(): { x: Float32Array; v: Float32Array } {
    const x = new Float32Array(32);
    const v = new Float32Array(32);
    const prog = this.program;
    if (!prog) return { x, v };
    const s = Math.min((prog.positions[0]?.length ?? 1) - 1, Math.floor(this.playhead / prog.sampleDt));
    for (let p = 0; p < this.machine.count; p++) {
      const pa = prog.positions[p];
      const va = prog.velocities[p];
      x[p] = pa ? pa[Math.min(s, pa.length - 1)] : 0;
      v[p] = va ? va[Math.min(s, va.length - 1)] : 0;
    }
    return { x, v };
  }

  private writeUniform(paddleX: Float32Array, paddleV: Float32Array) {
    const { dx, dy } = cellSize(this.pool);
    const spongeStart = this.pool.spongeLength > 0 ? this.pool.length - this.pool.spongeLength : 1e9;
    const buf = new ArrayBuffer(UNIFORM_SIZE);
    const f32 = new Float32Array(buf);
    const u32 = new Uint32Array(buf);
    u32[0] = this.pool.grid.nx;
    u32[1] = this.pool.grid.ny;
    u32[2] = this.stride;
    f32[3] = dx;
    f32[4] = dy;
    f32[5] = SIM_DT;
    f32[6] = 9.81;
    f32[7] = 0.018; // 曼宁系数
    f32[8] = 0.0008; // 背景涡黏(CPU 标定:低值保证浪高保真)
    f32[9] = 0.25; // 破碎涡黏
    f32[10] = this.pool.spongeLength > 0 ? 2.0 : 0;
    f32[11] = spongeStart;
    f32[12] = 0.005; // 半干水深阈值
    u32[13] = this.machine.count;
    u32[14] = this.paddleRowStart;
    u32[15] = this.paddleRowEnd;
    f32[16] = 0;
    f32.set(paddleV, PADDLE_V_OFFSET);
    f32.set(paddleX, PADDLE_X_OFFSET);
    this.device.queue.writeBuffer(this.uniformBuf, 0, buf);
  }

  /** 推进一个渲染步(固定 1/60s,4 子步 ping-pong);返回新的 front 索引 */
  step(encoder?: GPUCommandEncoder): number {
    const { x, v } = this.paddleState();
    this.writeUniform(x, v);
    const enc = encoder ?? this.device.createCommandEncoder();
    const counts = gridCount(this.pool.grid.nx, this.pool.grid.ny, SIM_WORKGROUP);
    for (let s = 0; s < SUBSTEPS; s++) {
      const pass = enc.beginComputePass();
      pass.setPipeline(this.stepPipeline);
      pass.setBindGroup(0, this.bindGroups[this.front]);
      pass.dispatchWorkgroups(counts.x, counts.y);
      pass.end();
      this.front = 1 - this.front;
    }
    if (!encoder) this.device.queue.submit([enc.finish()]);
    this.time += SIM_DT * SUBSTEPS;
    this.playhead += SIM_DT * SUBSTEPS;
    return this.front;
  }

  /** 回读浪峰与破碎点(异步映射) */
  async readCrest(): Promise<CrestInfo> {
    const groups = Math.ceil(this.cells / REDUCE_WORKGROUP);
    const enc = this.device.createCommandEncoder();
    const bg = this.device.createBindGroup({
      layout: this.reducePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.reduceUniform } },
        { binding: 1, resource: { buffer: this.etaBuf[this.front] } },
        { binding: 2, resource: { buffer: this.brkBuf } },
        { binding: 3, resource: { buffer: this.reduceOut } },
      ],
    });
    const pass = enc.beginComputePass();
    pass.setPipeline(this.reducePipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(groups);
    pass.end();
    enc.copyBufferToBuffer(this.reduceOut, 0, this.reduceReadback, 0, groups * 24);
    this.device.queue.submit([enc.finish()]);
    await this.reduceReadback.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(this.reduceReadback.getMappedRange().slice(0));
    this.reduceReadback.unmap();
    let maxEta = -Infinity;
    let crestX = 0;
    let crestY = 0;
    let breakX: number | null = null;
    let breakY: number | null = null;
    let breakEta: number | null = null;
    for (let g = 0; g < groups; g++) {
      const b = g * 6;
      if (data[b] > maxEta) {
        maxEta = data[b];
        crestX = data[b + 1];
        crestY = data[b + 2];
      }
      if (data[b + 3] >= 0 && (breakX === null || data[b + 3] > breakX)) {
        breakX = data[b + 3];
        breakY = data[b + 4];
        breakEta = data[b + 5];
      }
    }
    return { maxEta, crestX, crestY, breakX, breakY, breakEta };
  }

  /** 回读浪高仪(eta + 破碎标记) */
  async readGauges(): Promise<{ eta: Float32Array; breaking: Float32Array }> {
    if (this.gaugeCount === 0) return { eta: new Float32Array(0), breaking: new Float32Array(0) };
    const enc = this.device.createCommandEncoder();
    const bg = this.device.createBindGroup({
      layout: this.gaugePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.gaugeUniform } },
        { binding: 1, resource: { buffer: this.gaugeCells } },
        { binding: 2, resource: { buffer: this.etaBuf[this.front] } },
        { binding: 3, resource: { buffer: this.brkBuf } },
        { binding: 4, resource: { buffer: this.gaugeOut } },
      ],
    });
    const pass = enc.beginComputePass();
    pass.setPipeline(this.gaugePipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(this.gaugeCount / 32));
    pass.end();
    enc.copyBufferToBuffer(this.gaugeOut, 0, this.gaugeReadback, 0, this.gaugeCount * 8);
    this.device.queue.submit([enc.finish()]);
    await this.gaugeReadback.mapAsync(GPUMapMode.READ);
    const raw = new Float32Array(this.gaugeReadback.getMappedRange().slice(0));
    this.gaugeReadback.unmap();
    const eta = new Float32Array(this.gaugeCount);
    const breaking = new Float32Array(this.gaugeCount);
    for (let k = 0; k < this.gaugeCount; k++) {
      eta[k] = raw[k * 2];
      breaking[k] = raw[k * 2 + 1];
    }
    return { eta, breaking };
  }

  get etaFront(): GPUBuffer {
    return this.etaBuf[this.front];
  }
  get bed(): GPUBuffer {
    return this.bedBuf;
  }
  get breakingBuffer(): GPUBuffer {
    return this.brkBuf;
  }
  get rowRange(): { start: number; end: number } {
    return { start: this.paddleRowStart, end: this.paddleRowEnd };
  }
  rowPaddle(j: number) {
    return this.rowPaddleIndex(j);
  }
}

/** WebGPU 可用性检测与设备初始化 */
export async function requestWaveDevice(canvas: HTMLCanvasElement): Promise<{ device: GPUDevice; context: GPUCanvasContext; format: GPUTextureFormat }> {
  if (!navigator.gpu) throw new SimError('当前浏览器不支持 WebGPU,请使用最新版 Chrome/Edge');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new SimError('未找到可用的 GPU 适配器');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (ev) => {
    const err = (ev as GPUUncapturedErrorEvent).error;
    // 暴露到全局便于 E2E 与现场诊断
    const w = window as unknown as { __wgpuErrors?: string[] };
    (w.__wgpuErrors ??= []).push(`${err.constructor.name}: ${err.message}`);
    console.error('[WebGPU uncaptured error]', err);
  });
  const context = canvas.getContext('webgpu');
  if (!context) throw new SimError('无法获取 WebGPU 画布上下文');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  return { device, context, format };
}
