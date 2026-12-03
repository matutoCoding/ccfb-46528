import type { PaddleMachineConfig, PoolConfig } from '../core/types';
import { cellSize, paddleCenters, paddleWidth } from '../core/geometry';
import type { WaveSimulator } from './simulator';

/** 相机模式:自由环绕 / 冲浪者跟随 / 俯视 */
export type CameraMode = 'orbit' | 'surfer' | 'top';

export interface CameraState {
  mode: CameraMode;
  azimuth: number;
  elevation: number;
  distance: number;
  target: [number, number, number];
}

export interface RenderOptions {
  showGauges: boolean;
  showBed: boolean;
}

const RENDER_WGSL = /* wgsl */ `
struct Camera {
  viewProj: mat4x4<f32>,
  eye: vec3<f32>,
  pad: f32,
};
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> pool: vec4<f32>; // length, width, depth, freeboard

struct GridUniform {
  nx: u32,
  ny: u32,
  stride: u32,
  mode: f32, // 0 = 水面,1 = 池底
};
@group(1) @binding(0) var<uniform> gu: GridUniform;
@group(1) @binding(1) var<storage, read> eta: array<f32>;
@group(1) @binding(2) var<storage, read> bed: array<f32>;
@group(1) @binding(3) var<storage, read> brk: array<f32>;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) world: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) breakAmt: f32,
  @location(3) depth: f32,
};

@vertex
fn vsGrid(@builtin(vertex_index) vi: u32) -> VSOut {
  let nx = gu.nx;
  let ny = gu.ny;
  let q = vi / 6u;
  let corner = vi % 6u;
  let cellI = q / (ny - 1u);
  let cellJ = q % (ny - 1u);
  // 两个三角形的角点列/行偏移
  var dI = 0u;
  var dJ = 0u;
  if (corner == 1u || corner == 2u || corner == 4u) { dI = 1u; }
  if (corner == 2u || corner == 4u || corner == 5u) { dJ = 1u; }
  let ii = min(cellI + dI, nx - 1u);
  let j = min(cellJ + dJ, ny - 1u);
  let dx = pool.x / f32(nx);
  let dy = pool.y / f32(ny);
  let id = ii * gu.stride + j;
  let x = f32(ii) * dx;
  let y = f32(j) * dy;
  var z: f32;
  if (gu.mode < 0.5) {
    z = eta[id];
  } else {
    z = bed[id];
  }
  let world = vec3<f32>(x, y, z);

  // 中心差分法线
  let iw = max(0u, ii - 1u);
  let ie = min(nx - 1u, ii + 1u);
  let js = max(0u, j - 1u);
  let jn = min(ny - 1u, j + 1u);
  var zW: f32; var zE: f32; var zS: f32; var zN: f32;
  if (gu.mode < 0.5) {
    zW = eta[iw * gu.stride + j];
    zE = eta[ie * gu.stride + j];
    zS = eta[ii * gu.stride + js];
    zN = eta[ii * gu.stride + jn];
  } else {
    zW = bed[iw * gu.stride + j];
    zE = bed[ie * gu.stride + j];
    zS = bed[ii * gu.stride + js];
    zN = bed[ii * gu.stride + jn];
  }
  let nrm = normalize(vec3<f32>(-(zE - zW) / (2.0 * dx), -(zN - zS) / (2.0 * dy), 1.0));

  var out: VSOut;
  out.clip = cam.viewProj * vec4<f32>(world, 1.0);
  out.world = world;
  out.normal = nrm;
  out.breakAmt = brk[id];
  out.depth = -bed[id];
  return out;
}

fn light(n: vec3<f32>) -> f32 {
  let L = normalize(vec3<f32>(-0.4, -0.5, 0.8));
  let V = normalize(cam.eye - n);
  let diff = max(dot(n, L), 0.0);
  let spec = pow(max(dot(reflect(-L, n), V), 0.0), 48.0) * 0.6;
  return 0.35 + 0.65 * diff + spec;
}

@fragment
fn fsGrid(in: VSOut) -> @location(0) vec4<f32> {
  if (gu.mode < 0.5) {
    let base = mix(vec3<f32>(0.05, 0.35, 0.55), vec3<f32>(0.15, 0.6, 0.75), clamp(in.depth / pool.z, 0.0, 1.0));
    let foam = vec3<f32>(0.92, 0.95, 0.95);
    let col = mix(base, foam, clamp(in.breakAmt * 1.2, 0.0, 1.0));
    return vec4<f32>(col * light(in.normal), 0.92);
  }
  let t = clamp(in.depth / pool.z, 0.0, 1.0);
  let shallow = vec3<f32>(0.72, 0.62, 0.42);
  let deep = vec3<f32>(0.28, 0.3, 0.34);
  return vec4<f32>(mix(shallow, deep, t) * (0.55 + 0.45 * max(dot(in.normal, vec3<f32>(0,0,1)), 0.0)), 1.0);
}

struct WallV {
  @builtin(position) clip: vec4<f32>,
  @location(0) localY: f32,
};
@vertex
fn vsWall(@location(0) p: vec3<f32>) -> WallV {
  var o: WallV;
  o.clip = cam.viewProj * vec4<f32>(p, 1.0);
  o.localY = p.z;
  return o;
}
@fragment
fn fsWall(in: WallV) -> @location(0) vec4<f32> {
  let col = mix(vec3<f32>(0.42, 0.44, 0.48), vec3<f32>(0.62, 0.64, 0.68), clamp((in.localY + pool.z) / (pool.z + pool.w), 0.0, 1.0));
  return vec4<f32>(col, 1.0);
}

struct PaddleIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) center: vec3<f32>,
  @location(3) extent: vec2<f32>,
};
struct PaddleOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) nrm: vec3<f32>,
  @location(1) active: f32,
};
@vertex
fn vsPaddle(in: PaddleIn, @builtin(instance_index) ii: u32) -> PaddleOut {
  let local = in.pos * vec3<f32>(in.extent.x, in.extent.y, 1.0);
  let world = local + in.center;
  var o: PaddleOut;
  o.clip = cam.viewProj * vec4<f32>(world, 1.0);
  o.nrm = in.normal;
  o.active = f32(ii % 4u);
  return o;
}
@fragment
fn fsPaddle(in: PaddleOut) -> @location(0) vec4<f32> {
  let diff = 0.4 + 0.6 * max(dot(normalize(in.nrm), normalize(vec3<f32>(-0.4,-0.5,0.8))), 0.0);
  let base = mix(vec3<f32>(0.85, 0.45, 0.2), vec3<f32>(0.95, 0.7, 0.3), 0.4);
  return vec4<f32>(base * diff, 1.0);
}

struct GaugeIn {
  @location(0) pos: vec3<f32>,
};
struct GaugeOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) uv: f32,
};
@vertex
fn vsGauge(in: GaugeIn) -> GaugeOut {
  var o: GaugeOut;
  o.clip = cam.viewProj * vec4<f32>(in.pos, 1.0);
  o.uv = in.pos.z;
  return o;
}
@fragment
fn fsGauge(in: GaugeOut) -> @location(0) vec4<f32> {
  let odd = f32(i32(floor(in.uv * 4.0)) & 1);
  let stripe = select(0.85, 0.15, odd > 0.5);
  return vec4<f32>(vec3<f32>(stripe, 0.2, 0.2), 1.0);
}
`;

function perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function lookAt(eye: [number, number, number], tgt: [number, number, number], up: [number, number, number]): Float32Array {
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a: number[]) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const z = norm(sub(eye, tgt));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

function mul4(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

export class WaveRenderer {
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat;
  private pool: PoolConfig;
  private machine: PaddleMachineConfig;
  private waterBG: GPUBindGroup | null = null;
  private bedBG: GPUBindGroup | null = null;
  private lastFront = -1;
  private module!: GPUShaderModule;
  private gridPipe!: GPURenderPipeline;
  private bedPipe!: GPURenderPipeline;
  private wallPipe!: GPURenderPipeline;
  private paddlePipe!: GPURenderPipeline;
  private gaugePipe!: GPURenderPipeline;
  private cameraBuf!: GPUBuffer;
  private poolBuf!: GPUBuffer;
  private gridUniform!: GPUBuffer;
  private camBG!: GPUBindGroup;
  private camLayout!: GPUBindGroupLayout;
  private gridLayout!: GPUBindGroupLayout;
  private wallVerts!: GPUBuffer;
  private paddleVerts!: GPUBuffer;
  private paddleInstance!: GPUBuffer;
  private gaugeVerts!: GPUBuffer;
  private depthTex!: GPUTexture;
  private canvas: HTMLCanvasElement;
  private camera: CameraState = {
    mode: 'orbit',
    azimuth: -0.9,
    elevation: 0.55,
    distance: 62,
    target: [24, 10, 0],
  };
  private gaugePositions: [number, number][] = [];

  constructor(canvas: HTMLCanvasElement, device: GPUDevice, format: GPUTextureFormat, pool: PoolConfig, machine: PaddleMachineConfig) {
    this.canvas = canvas;
    this.device = device;
    this.context = canvas.getContext('webgpu')!;
    this.format = format;
    this.pool = pool;
    this.machine = machine;
  }

  get cameraState(): CameraState {
    return this.camera;
  }
  setCamera(patch: Partial<CameraState>) {
    this.camera = { ...this.camera, ...patch };
  }

  async init(_sim: WaveSimulator) {
    this.module = this.device.createShaderModule({ code: RENDER_WGSL });
    this.cameraBuf = this.device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.poolBuf = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(
      this.poolBuf,
      0,
      new Float32Array([this.pool.length, this.pool.width, this.pool.nominalDepth, this.pool.wallFreeboard]),
    );
    this.camLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.camBG = this.device.createBindGroup({
      layout: this.camLayout,
      entries: [
        { binding: 0, resource: { buffer: this.cameraBuf } },
        { binding: 1, resource: { buffer: this.poolBuf } },
      ],
    });

    this.gridUniform = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.gridLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });

    const depthLayout = this.device.createPipelineLayout({ bindGroupLayouts: [this.camLayout, this.gridLayout] });
    const camOnlyLayout = this.device.createPipelineLayout({ bindGroupLayouts: [this.camLayout] });

    const gridTarget: GPUColorTargetState = { format: this.format, blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    }};
    const solidTarget: GPUColorTargetState = { format: this.format };
    const depthState: GPUDepthStencilState = {
      format: 'depth24plus',
      depthWriteEnabled: true,
      depthCompare: 'less',
    };

    this.gridPipe = this.device.createRenderPipeline({
      layout: depthLayout,
      vertex: { module: this.module, entryPoint: 'vsGrid' },
      fragment: { module: this.module, entryPoint: 'fsGrid', targets: [gridTarget] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depthState,
    });
    this.bedPipe = this.device.createRenderPipeline({
      layout: depthLayout,
      vertex: { module: this.module, entryPoint: 'vsGrid' },
      fragment: { module: this.module, entryPoint: 'fsGrid', targets: [solidTarget] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depthState,
    });
    this.wallPipe = this.device.createRenderPipeline({
      layout: camOnlyLayout,
      vertex: { module: this.module, entryPoint: 'vsWall', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: this.module, entryPoint: 'fsWall', targets: [solidTarget] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depthState,
    });
    this.paddlePipe = this.device.createRenderPipeline({
      layout: camOnlyLayout,
      vertex: {
        module: this.module,
        entryPoint: 'vsPaddle',
        buffers: [
          {
            arrayStride: 36,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x3' },
            ],
          },
          {
            arrayStride: 20,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x3' },
              { shaderLocation: 3, offset: 12, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: { module: this.module, entryPoint: 'fsPaddle', targets: [solidTarget] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depthState,
    });
    this.gaugePipe = this.device.createRenderPipeline({
      layout: camOnlyLayout,
      vertex: { module: this.module, entryPoint: 'vsGauge', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: this.module, entryPoint: 'fsGauge', targets: [solidTarget] },
      primitive: { topology: 'line-list' },
      depthStencil: depthState,
    });

    this.buildWalls();
    this.buildPaddles();
    this.resize();
  }

  private buildWalls() {
    const L = this.pool.length;
    const W = this.pool.width;
    const d = this.pool.nominalDepth;
    const top = this.pool.wallFreeboard;
    // 四面墙,每面两个三角形
    const v: number[] = [];
    const quad = (a: number[], b: number[], c: number[], dd: number[]) => v.push(...a, ...b, ...c, ...a, ...c, ...dd);
    quad([0, 0, -d], [L, 0, -d], [L, 0, top], [0, 0, top]);
    quad([L, W, -d], [0, W, -d], [0, W, top], [L, W, top]);
    quad([0, W, -d], [0, 0, -d], [0, 0, top], [0, W, top]);
    quad([L, 0, -d], [L, W, -d], [L, W, top], [L, 0, top]);
    const data = new Float32Array(v);
    this.wallVerts = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.wallVerts, 0, data);
  }

  private buildPaddles() {
    // 一块板 12 个三角形(长方体 6 面 × 2)
    const t = this.machine.thickness;
    const w = paddleWidth(this.machine) * 0.96;
    const h = this.pool.nominalDepth + this.machine.topAboveWater;
    const x0 = -t / 2;
    const x1 = t / 2;
    const y0 = -w / 2;
    const y1 = w / 2;
    const z0 = -this.pool.nominalDepth;
    const z1 = this.machine.topAboveWater;
    const n = (p: number[], nrm: number[]) => [...p, ...nrm];
    const verts: number[] = [];
    const tri = (a: number[], b: number[], c: number[], nrm: number[]) =>
      verts.push(...n(a, nrm), ...n(b, nrm), ...n(c, nrm));
    // 六个面
    tri([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [0, -1, 0]);
    tri([x0, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
    tri([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [0, 1, 0]);
    tri([x0, y1, z0], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]);
    tri([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [-1, 0, 0]);
    tri([x0, y0, z0], [x0, y1, z1], [x0, y0, z1], [-1, 0, 0]);
    tri([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [1, 0, 0]);
    tri([x1, y0, z0], [x1, y1, z1], [x1, y1, z0], [1, 0, 0]);
    tri([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [0, 0, 1]);
    tri([x0, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
    tri([x0, y0, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1]);
    tri([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]);
    const data = new Float32Array(verts);
    this.paddleVerts = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.paddleVerts, 0, data);

    // 实例:中心(x=offset, y=center, z=0)+ extent(宽,高 占位)
    const centers = paddleCenters(this.machine);
    const inst = new Float32Array(this.machine.count * 5);
    centers.forEach((yc, p) => {
      inst[p * 5] = 0;
      inst[p * 5 + 1] = yc;
      inst[p * 5 + 2] = 0;
      inst[p * 5 + 3] = w;
      inst[p * 5 + 4] = h;
    });
    this.paddleInstance = this.device.createBuffer({ size: inst.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.paddleInstance, 0, inst);
  }

  setPaddleOffsets(offsets: Float32Array) {
    const centers = paddleCenters(this.machine);
    const inst = new Float32Array(this.machine.count * 5);
    centers.forEach((yc, p) => {
      inst[p * 5] = offsets[p] ?? 0;
      inst[p * 5 + 1] = yc;
      inst[p * 5 + 2] = 0;
      inst[p * 5 + 3] = paddleWidth(this.machine) * 0.96;
      inst[p * 5 + 4] = this.pool.nominalDepth + this.machine.topAboveWater;
    });
    this.device.queue.writeBuffer(this.paddleInstance, 0, inst);
  }

  setGauges(positions: [number, number][]) {
    this.gaugePositions = positions;
    const d = this.pool.nominalDepth;
    const top = this.pool.wallFreeboard;
    const verts: number[] = [];
    for (const [x, y] of positions) {
      verts.push(x, y, -d, x, y, top);
    }
    const data = new Float32Array(verts);
    if (this.gaugeVerts) this.gaugeVerts.destroy();
    this.gaugeVerts = this.device.createBuffer({ size: Math.max(16, data.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.gaugeVerts, 0, data);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(320, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(240, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.depthTex) this.depthTex.destroy();
    this.depthTex = this.device.createTexture({
      size: [this.canvas.width, this.canvas.height],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  private updateCamera(follow: { x: number; y: number } | null) {
    const cam = this.camera;
    let eye: [number, number, number];
    let tgt: [number, number, number];
    if (cam.mode === 'top') {
      tgt = [this.pool.length / 2, this.pool.width / 2, 0];
      eye = [tgt[0], tgt[1], 70];
    } else if (cam.mode === 'surfer' && follow) {
      tgt = [follow.x + 4, follow.y, 0.4];
      eye = [follow.x - 3.5, follow.y - 2.2, 1.6];
    } else {
      tgt = cam.target;
      const ce = Math.cos(cam.elevation);
      eye = [
        tgt[0] + cam.distance * ce * Math.cos(cam.azimuth),
        tgt[1] + cam.distance * ce * Math.sin(cam.azimuth),
        tgt[2] + cam.distance * Math.sin(cam.elevation),
      ];
    }
    const aspect = this.canvas.width / this.canvas.height;
    const proj = perspective((50 * Math.PI) / 180, aspect, 0.1, 400);
    const view = lookAt(eye, tgt, [0, 0, 1]);
    const vp = mul4(proj, view);
    const buf = new ArrayBuffer(80);
    new Float32Array(buf).set(vp, 0);
    new Float32Array(buf).set(eye, 16);
    this.device.queue.writeBuffer(this.cameraBuf, 0, buf);
  }

  /** 更新 grid uniform 并按 front 缓冲缓存绑定组 */
  private bindGrid(sim: WaveSimulator, mode: 0 | 1) {
    const u = new Uint32Array(4);
    u[0] = this.pool.grid.nx;
    u[1] = this.pool.grid.ny;
    u[2] = sim.stride;
    new Float32Array(u.buffer)[3] = mode;
    this.device.queue.writeBuffer(this.gridUniform, 0, u);
    const front = sim.frontIndex;
    if (front !== this.lastFront) {
      this.waterBG = null;
      this.bedBG = null;
      this.lastFront = front;
    }
    const cached = mode === 0 ? this.waterBG : this.bedBG;
    if (cached) return cached;
    const bg = this.device.createBindGroup({
      layout: this.gridLayout,
      entries: [
        { binding: 0, resource: { buffer: this.gridUniform } },
        { binding: 1, resource: { buffer: sim.etaFront } },
        { binding: 2, resource: { buffer: sim.bed } },
        { binding: 3, resource: { buffer: sim.breakingBuffer } },
      ],
    });
    if (mode === 0) this.waterBG = bg;
    else this.bedBG = bg;
    return bg;
  }

  render(sim: WaveSimulator, follow: { x: number; y: number } | null, opts: RenderOptions) {
    this.resize();
    this.updateCamera(follow);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0.07, g: 0.09, b: 0.12, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });

    pass.setBindGroup(0, this.camBG);
    // 池底
    if (opts.showBed) {
      const bgBed = this.bindGrid(sim, 1);
      pass.setPipeline(this.bedPipe);
      pass.setBindGroup(1, bgBed);
      const verts = (this.pool.grid.nx - 1) * (this.pool.grid.ny - 1) * 6;
      pass.draw(verts);
    }
    // 池壁
    pass.setPipeline(this.wallPipe);
    pass.setVertexBuffer(0, this.wallVerts);
    pass.draw(24);
    // 推板
    pass.setPipeline(this.paddlePipe);
    pass.setVertexBuffer(0, this.paddleVerts);
    pass.setVertexBuffer(1, this.paddleInstance);
    pass.draw(36, this.machine.count);
    // 浪高仪
    if (opts.showGauges && this.gaugeVerts) {
      pass.setPipeline(this.gaugePipe);
      pass.setVertexBuffer(0, this.gaugeVerts);
      pass.draw(this.gaugePositions.length * 2);
    }
    // 水面(半透明,最后画)
    const bgWater = this.bindGrid(sim, 0);
    pass.setPipeline(this.gridPipe);
    pass.setBindGroup(1, bgWater);
    const verts = (this.pool.grid.nx - 1) * (this.pool.grid.ny - 1) * 6;
    pass.draw(verts);

    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}

export function defaultCamera(pool: PoolConfig): CameraState {
  return {
    mode: 'orbit',
    azimuth: -0.9,
    elevation: 0.55,
    distance: Math.max(pool.length, pool.width) * 1.3,
    target: [pool.length / 2, pool.width / 2, 0],
  };
}

export { cellSize };
