/**
 * WGSL 着色器集合
 *
 * 计算:守恒型浅水方程(SWE),Kurganov-Petrova 平衡格式 + Rusanov 通量,
 *      活塞推板边界、曼宁底摩擦、显式破碎涡黏、可选海绵层。
 * 渲染:水面/池底网格、池壁与推板实例化。
 */

export const SIM_WORKGROUP = 8;
export const REDUCE_WORKGROUP = 64;

const simUniform = /* wgsl */ `
struct SimUniform {
  nx: u32,
  ny: u32,
  stride: u32,
  dx: f32,
  dy: f32,
  dt: f32,
  g: f32,
  manning: f32,
  viscBg: f32,
  viscBreak: f32,
  sponge: f32,
  spongeStart: f32,
  hDry: f32,
  paddleCount: u32,
  paddleStartRow: i32,
  paddleEndRow: i32,
  pad0: f32,
  paddleV: array<f32, 32>,
  paddleX: array<f32, 32>,
};
@group(0) @binding(0) var<uniform> U: SimUniform;
@group(0) @binding(1) var<storage, read_write> etaIn: array<f32>;
@group(0) @binding(2) var<storage, read_write> huIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> hvIn: array<f32>;
@group(0) @binding(4) var<storage, read_write> etaOut: array<f32>;
@group(0) @binding(5) var<storage, read_write> huOut: array<f32>;
@group(0) @binding(6) var<storage, read_write> hvOut: array<f32>;
@group(0) @binding(7) var<storage, read> bed: array<f32>;
@group(0) @binding(8) var<storage, read_write> brk: array<f32>;

fn idx(i: u32, j: u32) -> u32 {
  return i * U.stride + j;
}
fn vel(q: f32, h: f32, hDry: f32) -> f32 {
  if (h <= hDry) { return 0.0; }
  return q / h;
}
fn hydroDepth(eta: f32, zb: f32, hDry: f32) -> f32 {
  return max(0.0, eta - zb);
}
`;

/** 单个子步:整网格更新 */
export const SIM_STEP_WGSL = /* wgsl */ `
${simUniform}

struct FaceFlux { m: f32, q: f32 };

/** x 方向 Rusanov 通量( hydrostatic reconstruction,保证静水平衡) */
fn xFlux(iL: u32, jL: u32, iR: u32, jR: u32) -> FaceFlux {
  let idL = idx(iL, jL);
  let idR = idx(iR, jR);
  let etaL = etaIn[idL];
  let etaR = etaIn[idR];
  let zbL = bed[idL];
  let zbR = bed[idR];
  let hL0 = hydroDepth(etaL, zbL, U.hDry);
  let hR0 = hydroDepth(etaR, zbR, U.hDry);
  let zMax = max(zbL, zbR);
  let hL = max(0.0, etaL - zMax);
  let hR = max(0.0, etaR - zMax);
  let uL = vel(huIn[idL], hL0, U.hDry);
  let uR = vel(huIn[idR], hR0, U.hDry);

  let cL = sqrt(U.g * max(hL, U.hDry));
  let cR = sqrt(U.g * max(hR, U.hDry));
  let aL = uL + cL;
  let aR = uR - cR;
  let aPlus = max(max(aL, aR), 0.0);
  let aMinus = min(min(aL, aR), 0.0);
  let den = aPlus - aMinus;

  let fML = hL * uL;
  let fMR = hR * uR;
  let fQL = hL * uL * uL + 0.5 * U.g * hL * hL;
  let fQR = hR * uR * uR + 0.5 * U.g * hR * hR;

  var Fm: f32;
  var Fq: f32;
  if (den < 1e-7) {
    Fm = 0.5 * (fML + fMR);
    Fq = 0.5 * (fQL + fQR);
  } else {
    Fm = (aPlus * fML - aMinus * fMR + aPlus * aMinus * (hR - hL)) / den;
    Fq = (aPlus * fQL - aMinus * fQR + aPlus * aMinus * (huIn[idR] - huIn[idL])) / den;
  }
  // Audusse 双侧 HR 源项:静水时净通量严格等于 0.5 g hL0²(well-balanced 且守恒)
  let src = 0.5 * U.g * (hL0 * hL0 - hR0 * hR0) - 0.5 * U.g * (hL * hL - hR * hR);
  return FaceFlux(Fm, Fq + src);
}

/** y 方向 Rusanov 通量 */
fn yFlux(iB: u32, jB: u32, iT: u32, jT: u32) -> FaceFlux {
  let idB = idx(iB, jB);
  let idT = idx(iT, jT);
  let etaB = etaIn[idB];
  let etaT = etaIn[idT];
  let zbB = bed[idB];
  let zbT = bed[idT];
  let hB0 = hydroDepth(etaB, zbB, U.hDry);
  let hT0 = hydroDepth(etaT, zbT, U.hDry);
  let zMax = max(zbB, zbT);
  let hB = max(0.0, etaB - zMax);
  let hT = max(0.0, etaT - zMax);
  let vB = vel(hvIn[idB], hB0, U.hDry);
  let vT = vel(hvIn[idT], hT0, U.hDry);

  let cB = sqrt(U.g * max(hB, U.hDry));
  let cT = sqrt(U.g * max(hT, U.hDry));
  let aB = vB + cB;
  let aT = vT - cT;
  let aPlus = max(max(aB, aT), 0.0);
  let aMinus = min(min(aB, aT), 0.0);
  let den = aPlus - aMinus;

  let fMB = hB * vB;
  let fMT = hT * vT;
  let fQB = hB * vB * vB + 0.5 * U.g * hB * hB;
  let fQT = hT * vT * vT + 0.5 * U.g * hT * hT;

  var Fm: f32;
  var Fq: f32;
  if (den < 1e-7) {
    Fm = 0.5 * (fMB + fMT);
    Fq = 0.5 * (fQB + fQT);
  } else {
    Fm = (aPlus * fMB - aMinus * fMT + aPlus * aMinus * (hT - hB)) / den;
    Fq = (aPlus * fQB - aMinus * fQT + aPlus * aMinus * (hvIn[idT] - hvIn[idB])) / den;
  }
  let src = 0.5 * U.g * (hB0 * hB0 - hT0 * hT0) - 0.5 * U.g * (hB * hB - hT * hT);
  return FaceFlux(Fm, Fq + src);
}

@compute @workgroup_size(${SIM_WORKGROUP}, ${SIM_WORKGROUP})
fn stepMain(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let j = gid.y;
  if (i >= U.nx || j >= U.ny) { return; }
  let id = idx(i, j);

  let h0 = hydroDepth(etaIn[id], bed[id], U.hDry); // 真实水深,不强制最小值

  // ---- 邻格索引(出界回退到自身,配合反射壁通量) ----
  let iW = if (i > 0u) { i - 1u } else { i };
  let iE = if (i + 1u < U.nx) { i + 1u } else { i };
  let jS = if (j > 0u) { j - 1u } else { j };
  let jN = if (j + 1u < U.ny) { j + 1u } else { j };

  // 东/南/北:反射固壁,零质量通量 + 静水压力(与 CPU 参考实现一致)
  var FxE: FaceFlux;
  if (i == U.nx - 1u) {
    FxE = FaceFlux(0.0, 0.5 * U.g * h0 * h0);
  } else {
    FxE = xFlux(i, j, iE, j);
  }
  var FyS: FaceFlux;
  var FyN: FaceFlux;
  if (j == 0u) {
    FyS = FaceFlux(0.0, 0.5 * U.g * h0 * h0);
  } else {
    FyS = yFlux(i, jS, i, j);
  }
  if (j == U.ny - 1u) {
    FyN = FaceFlux(0.0, 0.5 * U.g * h0 * h0);
  } else {
    FyN = yFlux(i, j, i, jN);
  }

  // ---- 西界面:推板活塞通量(直接规定,不经幽灵黎曼解);非推板行为反射壁 ----
  var FxW: FaceFlux;
  if (i == 0u) {
    let ji = i32(j);
    if (ji >= U.paddleStartRow && ji <= U.paddleEndRow) {
      let p = clamp(ji - U.paddleStartRow, 0i, i32(U.paddleCount) - 1);
      // 质量通量 h·up;动量取板参考系静水压力
      FxW = FaceFlux(h0 * U.paddleV[p], 0.5 * U.g * h0 * h0);
    } else {
      FxW = FaceFlux(0.0, 0.5 * U.g * h0 * h0);
    }
  } else {
    FxW = xFlux(iW, j, i, j);
  }

  var hNew = h0 - U.dt * (FxE.m - FxW.m + FyN.m - FyS.m) / U.dx;
  var huNew = huIn[id] - U.dt * (FxE.q - FxW.q) / U.dx
                       - U.dt * (FyN.q - FyS.q) / U.dy;
  // 横向 v 动量:平直浪 v≈0,仅保留 y 方向动量通量(斜向耦合经 yFlux 体现)
  var hvNew = hvIn[id] - U.dt * (FyN.q - FyS.q) / U.dy;

  // ---- 曼宁底摩擦(隐式一步) ----
  let u0 = vel(huNew, hNew, U.hDry);
  let v0 = vel(hvNew, hNew, U.hDry);
  let speed = max(length(vec2<f32>(u0, v0)), 1e-6);
  let cF = U.g * U.manning * U.manning * speed / pow(max(hNew, U.hDry), 4.0 / 3.0);
  let damp = 1.0 / (1.0 + U.dt * cF);
  huNew = huNew * damp;
  hvNew = hvNew * damp;

  // ---- 涡黏:背景小值保稳定,破碎区大幅增强 ----
  let idE = idx(iE, j);
  let idW = idx(iW, j);
  let idN = idx(i, jN);
  let idS = idx(i, jS);
  let br = brk[id];
  let nu = U.viscBg + U.viscBreak * br;
  let lapHu = (huIn[idE] - 2.0 * huIn[id] + huIn[idW]) / (U.dx * U.dx)
            + (huIn[idN] - 2.0 * huIn[id] + huIn[idS]) / (U.dy * U.dy);
  let lapHv = (hvIn[idE] - 2.0 * hvIn[id] + hvIn[idW]) / (U.dx * U.dx)
            + (hvIn[idN] - 2.0 * hvIn[id] + hvIn[idS]) / (U.dy * U.dy);
  huNew = huNew + U.dt * nu * lapHu;
  hvNew = hvNew + U.dt * nu * lapHv;

  // ---- 海绵消波层 ----
  let xc = (f32(i) + 0.5) * U.dx;
  if (U.sponge > 0.0 && xc >= U.spongeStart) {
    let s = U.sponge * (xc - U.spongeStart) / max(U.dx, 1e-6);
    let kd = min(0.5, U.dt * s);
    hNew = hNew * (1.0 - kd);
    huNew = huNew * (1.0 - kd);
    hvNew = hvNew * (1.0 - kd);
  }

  // 干格处理:不做最小水深截断(避免凭空造/削质量),干格动量清零
  if (hNew < U.hDry) {
    hNew = max(0.0, hNew);
    huNew = 0.0;
    hvNew = 0.0;
  }
  var etaNew = hNew + bed[id];

  // ---- 破碎判据:Fr 超阈 或 前坡过陡;带迟滞衰减 ----
  let uu = vel(huNew, hNew, U.hDry);
  let vv = vel(hvNew, hNew, U.hDry);
  let c = sqrt(U.g * max(hNew, U.hDry));
  let fr = length(vec2<f32>(uu, vv)) / max(c, 1e-6);
  let slopeX = (etaIn[idE] - etaIn[idW]) / (2.0 * U.dx);
  let steep = max(0.0, -slopeX);
  var brNew = max(0.0, br - U.dt * 0.8);
  if (fr > 0.78 || steep > 0.55) {
    brNew = 1.0;
  }

  // 西边界完全由活塞通量驱动,不强制覆盖首列水深(避免板/第二列界面振幅突变)
  etaOut[id] = etaNew;
  huOut[id] = huNew;
  hvOut[id] = hvNew;
  brk[id] = brNew;
}
`;

/** 浪峰归约:找最高水面及最靠前(x 最大)的破碎点 */
export const REDUCE_WGSL = /* wgsl */ `
struct ReduceUniform {
  n: u32,
  stride: u32,
  dx: f32,
  dy: f32,
  crestThresh: f32,
};
@group(0) @binding(0) var<uniform> U: ReduceUniform;
@group(0) @binding(1) var<storage, read> eta: array<f32>;
@group(0) @binding(2) var<storage, read> brk: array<f32>;
@group(0) @binding(3) var<storage, read_write> out: array<f32>;

var<workgroup> wMax: f32;
var<workgroup> wX: f32;
var<workgroup> wY: f32;
var<workgroup> wBrX: f32;
var<workgroup> wBrY: f32;
var<workgroup> wBrH: f32;

@compute @workgroup_size(${REDUCE_WORKGROUP})
fn reduceMain(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>,
              @builtin(workgroup_id) wid: vec3<u32>) {
  if (lid.x == 0u) {
    wMax = -1e9;
    wX = 0.0;
    wY = 0.0;
    wBrX = -1.0;
    wBrY = -1.0;
    wBrH = 0.0;
  }
  workgroupBarrier();

  let g = gid.x;
  if (g < U.n) {
    let i = g / U.stride;
    let j = g % U.stride;
    let e = eta[g];
    let x = (f32(i) + 0.5) * U.dx;
    let y = (f32(j) + 0.5) * U.dy;
    if (e > wMax) {
      wMax = e;
      wX = x;
      wY = y;
    }
    if (brk[g] > 0.5 && x > wBrX && e > U.crestThresh) {
      wBrX = x;
      wBrY = y;
      wBrH = e;
    }
  }
  workgroupBarrier();

  if (lid.x == 0u) {
    let b = wid.x * 6u;
    out[b] = wMax;
    out[b + 1u] = wX;
    out[b + 2u] = wY;
    out[b + 3u] = wBrX;
    out[b + 4u] = wBrY;
    out[b + 5u] = wBrH;
  }
}
`;

/** 浪高仪采样:将指定单元 eta 写入紧凑缓冲 */
export const GAUGE_WGSL = /* wgsl */ `
struct GaugeUniform { count: u32, stride: u32, pad0: u32, pad1: u32 };
@group(0) @binding(0) var<uniform> U: GaugeUniform;
@group(0) @binding(1) var<storage, read> cells: array<vec2<i32>>;
@group(0) @binding(2) var<storage, read> eta: array<f32>;
@group(0) @binding(3) var<storage, read> brk: array<f32>;
@group(0) @binding(4) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(32)
fn gaugeMain(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= U.count) { return; }
  let c = cells[k];
  let id = c.x * i32(U.stride) + c.y;
  out[k * 2] = eta[id];
  out[k * 2 + 1] = brk[id];
}
`;
