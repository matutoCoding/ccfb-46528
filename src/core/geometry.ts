import type { PaddleMachineConfig, PoolConfig } from './types';

/** 按底坡剖面控制点线性插值求 x 处池底高程 z_b */
export function bedAt(pool: PoolConfig, x: number): number {
  const p = pool.bedProfile;
  if (p.length === 0) return -pool.nominalDepth;
  if (x <= p[0].x) return p[0].bed;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    if (x <= b.x) {
      const f = (x - a.x) / Math.max(b.x - a.x, 1e-12);
      return a.bed + f * (b.bed - a.bed);
    }
  }
  return p[p.length - 1].bed;
}

/** 静水深 h(x) = -z_b */
export function restDepthAt(pool: PoolConfig, x: number): number {
  return Math.max(0, -bedAt(pool, x));
}

/** 推板中心 y 坐标数组 */
export function paddleCenters(machine: PaddleMachineConfig): number[] {
  const out: number[] = [];
  if (machine.count <= 0) return out;
  if (machine.count === 1) {
    out.push((machine.firstCenterY + machine.lastCenterY) / 2);
    return out;
  }
  for (let i = 0; i < machine.count; i++) {
    const f = i / (machine.count - 1);
    out.push(machine.firstCenterY + f * (machine.lastCenterY - machine.firstCenterY));
  }
  return out;
}

/** 单块推板板宽(相邻中心间距,末端板同样宽度) */
export function paddleWidth(machine: PaddleMachineConfig): number {
  if (machine.count <= 1) return machine.lastCenterY - machine.firstCenterY;
  return (machine.lastCenterY - machine.firstCenterY) / (machine.count - 1);
}

/** 网格单元物理尺寸 */
export function cellSize(pool: PoolConfig): { dx: number; dy: number } {
  return {
    dx: pool.length / pool.grid.nx,
    dy: pool.width / pool.grid.ny,
  };
}

/** 世界坐标 (x,y) → 网格列行 */
export function worldToCell(pool: PoolConfig, x: number, y: number): { i: number; j: number } {
  const { dx, dy } = cellSize(pool);
  return {
    i: Math.min(pool.grid.nx - 1, Math.max(0, Math.floor(x / dx))),
    j: Math.min(pool.grid.ny - 1, Math.max(0, Math.floor(y / dy))),
  };
}

/** x 网格列中心坐标 */
export function cellCenterX(pool: PoolConfig, i: number): number {
  const { dx } = cellSize(pool);
  return (i + 0.5) * dx;
}

/** 生成均匀采样的池底高程数组(网格列中心) */
export function buildBedField(pool: PoolConfig): Float32Array {
  const { nx, ny } = pool.grid;
  const bed = new Float32Array(nx * ny);
  const { dx } = cellSize(pool);
  for (let i = 0; i < nx; i++) {
    const z = bedAt(pool, (i + 0.5) * dx);
    for (let j = 0; j < ny; j++) bed[i * ny + j] = z;
  }
  return bed;
}
