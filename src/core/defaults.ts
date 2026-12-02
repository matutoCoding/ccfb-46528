// ============================================================
// 出厂测试数据：自建的 32 板测试池 P-32 与机组、安全阈值
// 图纸坐标：x 0..24 m（推板墙 -> 远端），z 0..12 m（32 板排列）
// 底坡：深水平台 1.7m -> 缓坡 -> 破碎滩 -> 远端浅水 0.12m
// ============================================================

import type { MachineConfig, PoolConfig, SafetyConfig } from './types';

export const APP_NAME = '浪谱 WaveForge';
export const APP_VERSION = '1.0.0';
export const DB_NAME = 'waveforge-db';
export const DB_VERSION = 1;
export const STORE_PROGRAMS = 'programs';
export const STORE_KV = 'kv';

export const DEFAULT_POOL: PoolConfig = {
  id: 'pool-p32-a01',
  name: '示范测试池 P-32（图纸 A-01）',
  length: 24,
  width: 12,
  // 底坡剖面（按图纸）：推板端深水平台，随后 1:~12 缓坡抬升为破碎滩
  profile: [
    { x: 0, depth: 1.7 },
    { x: 8, depth: 1.7 },
    { x: 13, depth: 1.15 },
    { x: 17, depth: 0.62 },
    { x: 20, depth: 0.3 },
    { x: 24, depth: 0.12 },
  ],
  // 浪高/周期测量门：深水区、破碎前的标准断面
  measureX: 7,
  cellsPerMeter: 4,
};

export const DEFAULT_MACHINE: MachineConfig = {
  id: 'machine-m32',
  name: '32 块伺服活塞推板机组 M-32',
  boardCount: 32,
  boardWidth: +(DEFAULT_POOL.width / 32).toFixed(4), // 0.375 m
  strokeMin: 0.05,
  strokeMax: 1.5,
  speedMax: 1.6,
  driveType: '电动伺服活塞式（每板独立时序）',
  calibGain: 0.9,
  calibPeriod: 5.2,
};

export const DEFAULT_SAFETY: SafetyConfig = {
  edgeHeightLimit: 1.35, // 池边反射/边缘浪高报警阈值 m（课程安全工况 ≤~1.2，超载演练 >1.5）
  accuracyTolerance: 0.1, // 浪高设定误差 10%
  breakZone: [12, 22], // 设计消浪/破碎区 m
  edgeStrip: 1.2, // 边缘监测条带宽度 m
};

/**  localStorage 中标记已播种的 key（IndexedDB 之外的轻量标记） */
export const SEED_FLAG_KEY = 'waveforge.seeded.v1';
