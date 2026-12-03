import type { PaddleMachineConfig, PoolConfig } from '../core/types';
import { SimulationEngine } from './appEngine';

let engine: SimulationEngine | null = null;
let key = '';

/** 按池/机配置缓存引擎实例;配置变更时调用 dispose 重建 */
export async function getEngine(canvas: HTMLCanvasElement, pool: PoolConfig, machine: PaddleMachineConfig): Promise<SimulationEngine> {
  const bedSig = pool.bedProfile.map((p) => `${p.x.toFixed(2)}:${p.bed.toFixed(2)}`).join('|');
  const k = `${pool.id}:${pool.updatedAt}:${machine.updatedAt}:${pool.grid.nx}x${pool.grid.ny}:${pool.spongeLength}:${bedSig}`;
  if (engine && k === key) return engine;
  engine?.dispose();
  engine = new SimulationEngine(canvas, pool, machine);
  await engine.init();
  key = k;
  return engine;
}

export function currentEngine(): SimulationEngine | null {
  return engine;
}

export function disposeEngine() {
  engine?.dispose();
  engine = null;
  key = '';
}
