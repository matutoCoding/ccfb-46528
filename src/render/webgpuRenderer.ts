// ============================================================
// 自研 WebGPU 水面/场景渲染器（WGSL 手写，无 three.js）
// 水面：每帧由 CPU 从引擎节点场打包交错顶点（位置[干床钳制]+法线+泡沫+水深），
//       写入动态顶点缓冲；顶点着色器仅做 VP 变换，片元做深度基色/光照/高光/
//       Fresnel/程序化泡沫/雾。不依赖 vertex_index 索引 storage，确定性最强。
// 场景：池底/墙壁/甲板（静态顶点缓冲）+ 32 推板/冲浪者/测量标记（每帧动态缓冲）。
// 深度测试保证遮挡；关闭背面剔除。不可用 WebGPU 时返回 null，由 Canvas2D 接管。
// ============================================================

import type { PoolConfig, MachineConfig } from '../core/types';
import type { WaveEngine } from '../sim/waveEngine';
import { mat4Perspective, mat4LookAt, mat4Multiply, type Mat4, type Vec3 } from './math';
import { buildDynamicScene, buildStaticScene } from './sceneGeometry';

export interface CameraFrame {
  vp: Mat4;
  eye: Vec3;
  time: number;
}

export interface RenderFrame {
  engine: WaveEngine;
  camera: CameraFrame;
  mode: 'orbit' | 'top' | 'surfer';
  surfer: { x: number; y: number; z: number; visible: boolean };
  breakX: number | null;
  edgeAlarm: boolean;
  alarmPulse: number;
  showGauges: boolean;
}

export interface Renderer {
  readonly kind: 'webgpu' | 'canvas2d';
  quality: number;
  render(f: RenderFrame): void;
  resize(): void;
  destroy(): void;
}

const UNIFORM_BYTES = 256;
/** 水面交错顶点步长（floats）：pos3 + normal3 + foam1 + depth1 */
const WATER_STRIDE_FLOATS = 8;

const WGSL_COMMON = /* wgsl */ `
struct Uniforms {
  vp: mat4x4<f32>,
  eye: vec4<f32>,
  grid: vec4<f32>,
  light: vec4<f32>,
  misc: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
`;

const WATER_WGSL = /* wgsl */ `
${WGSL_COMMON}
struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) world: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) foam: f32,
  @location(3) depth: f32,
};
@vertex
fn vs_water(@location(0) p: vec3<f32>, @location(1) n: vec3<f32>,
            @location(2) foam: f32, @location(3) depth: f32) -> VOut {
  var out: VOut;
  out.world = p;
  out.normal = n;
  out.foam = foam;
  out.depth = depth;
  out.pos = u.vp * vec4<f32>(p, 1.0);
  return out;
}
@fragment
fn fs_water(in: VOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let V = normalize(u.eye.xyz - in.world);
  let L = normalize(u.light.xyz);
  let diff = max(dot(N, L), 0.0);
  let Hv = normalize(L + V);
  let spec = pow(max(dot(N, Hv), 0.0), 110.0);
  let fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  let shallow = vec3<f32>(0.10, 0.52, 0.60);
  let deep = vec3<f32>(0.012, 0.14, 0.28);
  let d = clamp(in.depth / 2.0, 0.0, 1.0);
  var col = mix(shallow, deep, d);
  col *= 0.50 + 0.60 * diff;

  let shimmer = 0.5 + 0.5 * sin(in.world.x * 7.0 + u.eye.w * 2.3) * sin(in.world.z * 6.0 - u.eye.w * 1.9);
  col += vec3<f32>(0.05, 0.09, 0.12) * shimmer * max(dot(N, L), 0.0);

  let sky = vec3<f32>(0.55, 0.72, 0.90);
  col = mix(col, sky, fres * 0.62);
  col += vec3<f32>(1.0, 0.96, 0.86) * spec * 1.25;

  var f = smoothstep(0.25, 0.75, in.foam);
  let speck = 0.72 + 0.28 * sin(in.world.x * 22.0 + u.eye.w * 2.1) * sin(in.world.z * 19.0 - u.eye.w * 1.6);
  f *= clamp(speck, 0.35, 1.0);
  col = mix(col, vec3<f32>(0.94, 0.97, 1.0), f * 0.9);

  let dist = length(u.eye.xyz - in.world);
  let fog = smoothstep(28.0, 78.0, dist);
  col = mix(col, vec3<f32>(0.70, 0.81, 0.92), fog * 0.55);
  return vec4<f32>(col, 1.0);
}
`;

const SCENE_WGSL = /* wgsl */ `
${WGSL_COMMON}
struct SOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) world: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
};
@vertex
fn vs_scene(@location(0) p: vec3<f32>, @location(1) n: vec3<f32>, @location(2) c: vec3<f32>) -> SOut {
  var out: SOut;
  out.world = p;
  out.normal = n;
  out.color = c;
  out.pos = u.vp * vec4<f32>(p, 1.0);
  return out;
}
@fragment
fn fs_scene(in: SOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let V = normalize(u.eye.xyz - in.world);
  let L = normalize(u.light.xyz);
  let diff = max(dot(N, L), 0.0);
  let Hv = normalize(L + V);
  let spec = pow(max(dot(N, Hv), 0.0), 48.0) * 0.25;
  var col = in.color * (0.42 + 0.62 * diff);
  col += vec3<f32>(1.0) * spec;
  let dist = length(u.eye.xyz - in.world);
  let fog = smoothstep(30.0, 90.0, dist);
  col = mix(col, vec3<f32>(0.70, 0.81, 0.92), fog * 0.5);
  return vec4<f32>(col, 1.0);
}
`;

class WebGPURenderer implements Renderer {
  readonly kind = 'webgpu' as const;
  quality = 1;
  private canvas: HTMLCanvasElement;
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat;
  private pool: PoolConfig;

  private uniformBuf: GPUBuffer;
  private uniformData = new Float32Array(32);
  private uniformBG: GPUBindGroup;

  private nodeNx: number;
  private nodeNz: number;
  private dx: number;
  private dz: number;
  private nodeCount: number;
  private nodeDepth: Float32Array;
  private waterData: Float32Array;
  private waterVB: GPUBuffer;
  private waterIB: GPUBuffer;
  private waterIndexCount: number;
  private waterPipeline: GPURenderPipeline;
  private scenePipeline: GPURenderPipeline;

  private staticVB: GPUBuffer;
  private staticVertexCount: number;
  private dynVB: GPUBuffer;
  private readonly dynMaxVertices = 24000;
  private depthTex: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private destroyed = false;

  private constructor(
    canvas: HTMLCanvasElement,
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    pool: PoolConfig,
    machine: MachineConfig,
  ) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.format = format;
    this.pool = pool;

    const ppm = Math.max(2, Math.round(pool.cellsPerMeter || 4));
    const nx = Math.max(24, Math.round(pool.length * ppm));
    const nz = Math.max(12, Math.round(pool.width * ppm));
    this.nodeNx = nx + 1;
    this.nodeNz = nz + 1;
    this.dx = pool.length / nx;
    this.dz = pool.width / nz;
    this.nodeCount = this.nodeNx * this.nodeNz;

    const depthAt = (x: number): number => {
      const p = pool.profile;
      if (p.length === 0) return 1.5;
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
    this.nodeDepth = new Float32Array(this.nodeCount);
    for (let ni = 0; ni < this.nodeNx; ni++) {
      for (let nk = 0; nk < this.nodeNz; nk++) {
        this.nodeDepth[ni * this.nodeNz + nk] = depthAt(ni * this.dx);
      }
    }
    this.waterData = new Float32Array(this.nodeCount * WATER_STRIDE_FLOATS);

    // ---- uniform + 共享绑定组 ----
    this.uniformBuf = device.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const uniformBGL = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.uniformBG = device.createBindGroup({ layout: uniformBGL, entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }] });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [uniformBGL] });

    // ---- 水面动态交错顶点缓冲 + 索引 ----
    this.waterVB = device.createBuffer({
      size: this.waterData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const indices = new Uint32Array(nx * nz * 6);
    let ii = 0;
    for (let ni = 0; ni < nx; ni++) {
      for (let nk = 0; nk < nz; nk++) {
        const a = ni * this.nodeNz + nk;
        const b = (ni + 1) * this.nodeNz + nk;
        const c = (ni + 1) * this.nodeNz + nk + 1;
        const d = ni * this.nodeNz + nk + 1;
        indices[ii++] = a; indices[ii++] = b; indices[ii++] = d;
        indices[ii++] = b; indices[ii++] = c; indices[ii++] = d;
      }
    }
    this.waterIndexCount = indices.length;
    this.waterIB = device.createBuffer({ size: indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.waterIB, 0, indices);

    const depthFormat: GPUTextureFormat = 'depth24plus';
    const waterModule = device.createShaderModule({ code: WATER_WGSL });
    const sceneModule = device.createShaderModule({ code: SCENE_WGSL });

    this.waterPipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: waterModule,
        entryPoint: 'vs_water',
        buffers: [{
          arrayStride: WATER_STRIDE_FLOATS * 4,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32' },
            { shaderLocation: 3, offset: 28, format: 'float32' },
          ],
        }],
      },
      fragment: { module: waterModule, entryPoint: 'fs_water', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.scenePipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: sceneModule,
        entryPoint: 'vs_scene',
        buffers: [{
          arrayStride: 36,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x3' },
          ],
        }],
      },
      fragment: { module: sceneModule, entryPoint: 'fs_scene', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });

    // ---- 静态场景 ----
    const staticData = buildStaticScene(pool, machine);
    this.staticVertexCount = staticData.length / 9;
    this.staticVB = device.createBuffer({ size: staticData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.staticVB, 0, staticData);

    // ---- 动态场景 ----
    this.dynVB = device.createBuffer({ size: this.dynMaxVertices * 9 * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });

    this.resize();
  }

  static async create(canvas: HTMLCanvasElement, pool: PoolConfig, machine: MachineConfig): Promise<WebGPURenderer | null> {
    try {
      if (!navigator.gpu) return null;
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const context = canvas.getContext('webgpu');
      if (!context) return null;
      const format = navigator.gpu.getPreferredCanvasFormat();
      const renderer = new WebGPURenderer(canvas, device, context, format, pool, machine);
      device.lost.then(() => { /* 设备丢失时预览页可刷新/回退 */ });
      return renderer;
    } catch (e) {
      console.warn('WebGPU 初始化失败，回退 Canvas2D:', e);
      return null;
    }
  }

  resize(): void {
    if (this.destroyed) return;
    const cw = this.canvas.clientWidth || 900;
    const ch = this.canvas.clientHeight || 560;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75) * this.quality;
    const w = Math.max(2, Math.floor(cw * dpr));
    const h = Math.max(2, Math.floor(ch * dpr));
    if (w === this.canvas.width && h === this.canvas.height && this.depthTex) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    this.depthTex?.destroy();
    this.depthTex = this.device.createTexture({
      size: [w, h],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTex.createView();
  }

  /** 由引擎节点场打包水面交错顶点（位置钳制干床 + CPU 法线） */
  private packWaterVertices(engine: WaveEngine): void {
    const { nodeNx, nodeNz, dx, dz, nodeCount, waterData, nodeDepth } = this;
    const nh = engine.nodeHeight;
    const nf = engine.nodeFoam;
    const yAt = (ni: number, nk: number): number => {
      const id = ni * nodeNz + nk;
      return Math.max(nh[id], -nodeDepth[id] + 0.03);
    };
    for (let ni = 0; ni < nodeNx; ni++) {
      const niL = Math.max(0, ni - 1);
      const niR = Math.min(nodeNx - 1, ni + 1);
      for (let nk = 0; nk < nodeNz; nk++) {
        const id = ni * nodeNz + nk;
        const o = id * WATER_STRIDE_FLOATS;
        const y = yAt(ni, nk);
        const nkD = Math.max(0, nk - 1);
        const nkU = Math.min(nodeNz - 1, nk + 1);
        const dhdx = (yAt(niR, nk) - yAt(niL, nk)) / ((niR - niL) * dx || dx);
        const dhdz = (yAt(ni, nkU) - yAt(ni, nkD)) / ((nkU - nkD) * dz || dz);
        let nx = -dhdx; let ny = 1; let nz = -dhdz;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        waterData[o + 0] = ni * dx;
        waterData[o + 1] = y;
        waterData[o + 2] = nk * dz;
        waterData[o + 3] = nx;
        waterData[o + 4] = ny;
        waterData[o + 5] = nz;
        waterData[o + 6] = nf[id];
        waterData[o + 7] = nodeDepth[id];
      }
    }
    void nodeCount;
    this.device.queue.writeBuffer(this.waterVB, 0, waterData);
  }

  render(f: RenderFrame): void {
    if (this.destroyed || !this.depthView) return;
    const { engine, camera } = f;

    const u = this.uniformData;
    u.set(camera.vp as unknown as ArrayLike<number>, 0);
    u[16] = camera.eye[0]; u[17] = camera.eye[1]; u[18] = camera.eye[2]; u[19] = camera.time;
    u[20] = this.nodeNx; u[21] = this.nodeNz; u[22] = this.dx; u[23] = this.dz;
    const lx = 0.45; const ly = 0.82; const lz = 0.35;
    const ll = Math.hypot(lx, ly, lz);
    u[24] = lx / ll; u[25] = ly / ll; u[26] = lz / ll; u[27] = 0;
    u[28] = this.quality; u[29] = 1; u[30] = 0; u[31] = 0;
    this.device.queue.writeBuffer(this.uniformBuf, 0, u);

    this.packWaterVertices(engine);

    const dyn = buildDynamicScene(engine, {
      mode: f.mode,
      surfer: f.surfer,
      breakX: f.breakX,
      edgeAlarm: f.edgeAlarm,
      alarmPulse: f.alarmPulse,
      showGauges: f.showGauges,
    });
    const dynVerts = dyn.length / 9;
    if (dynVerts <= this.dynMaxVertices) {
      this.device.queue.writeBuffer(this.dynVB, 0, dyn);
    }

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.030, g: 0.060, b: 0.115, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // 水面
    pass.setPipeline(this.waterPipeline);
    pass.setBindGroup(0, this.uniformBG);
    pass.setVertexBuffer(0, this.waterVB);
    pass.setIndexBuffer(this.waterIB, 'uint32');
    pass.drawIndexed(this.waterIndexCount);

    // 静态场景
    pass.setPipeline(this.scenePipeline);
    pass.setBindGroup(0, this.uniformBG);
    pass.setVertexBuffer(0, this.staticVB);
    pass.draw(this.staticVertexCount);

    // 动态场景
    if (dynVerts > 0 && dynVerts <= this.dynMaxVertices) {
      pass.setVertexBuffer(0, this.dynVB);
      pass.draw(dynVerts);
    }

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.destroyed = true;
    try {
      this.depthTex?.destroy();
      this.device.destroy();
    } catch { /* noop */ }
  }
}

/** 构造相机 VP 矩阵的便捷函数（预览控制器使用） */
export function buildCameraVP(eye: Vec3, target: Vec3, fovDeg: number, aspect: number): Mat4 {
  const proj = mat4Perspective((fovDeg * Math.PI) / 180, aspect, 0.1, 200);
  const view = mat4LookAt(eye, target, [0, 1, 0]);
  return mat4Multiply(proj, view);
}

export async function createRenderer(
  canvas: HTMLCanvasElement,
  pool: PoolConfig,
  machine: MachineConfig,
): Promise<Renderer> {
  const wgpu = await WebGPURenderer.create(canvas, pool, machine);
  if (wgpu) return wgpu;
  const { Canvas2DRenderer } = await import('./canvas2dRenderer');
  return new Canvas2DRenderer(canvas, pool, machine);
}
