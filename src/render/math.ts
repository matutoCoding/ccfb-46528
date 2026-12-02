// 极简 3D 数学（列主序 mat4，供 WebGPU uniform 与 Canvas2D 投影共用）
export type Vec3 = [number, number, number];
export type Mat4 = Float32Array; // 16，列主序

export function v3sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
export function v3add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
export function v3scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
export function v3dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
export function v3cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
export function v3len(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}
export function v3norm(a: Vec3): Vec3 {
  const l = v3len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** 透视投影（右手系，WebGPU 裁剪空间 z∈[0,1]） */
export function mat4Perspective(fovyRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovyRad / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = far / (near - far); // WebGPU: z in [0,1]
  m[11] = -1;
  m[14] = (far * near) / (near - far);
  return m;
}

/** 观察矩阵（右手系 lookAt，列主序） */
export function mat4LookAt(eye: Vec3, center: Vec3, up: Vec3): Mat4 {
  const z = v3norm(v3sub(eye, center));
  const x = v3norm(v3cross(up, z));
  const y = v3cross(z, x);
  const m = new Float32Array(16);
  m[0] = x[0]; m[1] = y[0]; m[2] = z[0]; m[3] = 0;
  m[4] = x[1]; m[5] = y[1]; m[6] = z[1]; m[7] = 0;
  m[8] = x[2]; m[9] = y[2]; m[10] = z[2]; m[11] = 0;
  m[12] = -v3dot(x, eye);
  m[13] = -v3dot(y, eye);
  m[14] = -v3dot(z, eye);
  m[15] = 1;
  return m;
}

/** m = a * b（列主序） */
export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** 变换点（返回裁剪/齐次坐标） */
export function mat4TransformPoint(m: Mat4, p: Vec3): [number, number, number, number] {
  const x = p[0]; const y = p[1]; const z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15],
  ];
}

/** 投影到画布像素坐标（Canvas2D 回退渲染用） */
export function projectToCanvas(
  vp: Mat4,
  p: Vec3,
  width: number,
  height: number,
): { x: number; y: number; depth: number; visible: boolean } {
  const [cx, cy, cz, cw] = mat4TransformPoint(vp, p);
  if (cw <= 0.001) return { x: 0, y: 0, depth: Infinity, visible: false };
  // WebGPU NDC: x,y ∈[-1,1], z ∈[0,1]；Canvas 用 y 向下
  const nx = cx / cw;
  const ny = cy / cw;
  const nz = cz / cw;
  return {
    x: (nx * 0.5 + 0.5) * width,
    y: (1 - (ny * 0.5 + 0.5)) * height,
    depth: nz,
    visible: nx >= -1.4 && nx <= 1.4 && ny >= -1.4 && ny <= 1.4 && nz >= -0.2 && nz <= 1.2,
  };
}

/** 球面轨道相机参数 -> eye/center */
export function orbitCamera(
  target: Vec3,
  distance: number,
  azimuth: number,
  elevation: number,
): { eye: Vec3; center: Vec3; up: Vec3 } {
  const ce = Math.cos(elevation);
  const eye: Vec3 = [
    target[0] + distance * ce * Math.sin(azimuth),
    target[1] + distance * Math.sin(elevation),
    target[2] + distance * ce * Math.cos(azimuth),
  ];
  return { eye, center: target, up: [0, 1, 0] };
}
