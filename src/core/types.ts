// ============================================================
// 浪谱 WaveForge —— 领域模型 / 类型定义
// 所有坐标单位：米(m)，时间：秒(s)，速度：m/s
// 坐标系：x 沿波浪传播方向（x=0 造浪机推板墙，x=L 远端池壁/滩）
//         z 沿推板排列方向（z=0 左岸，z=W 右岸，共 boardCount 块推板）
//         y 竖直向上，静水面 SWL = 0，池底 y = -depthAt(x)
// ============================================================

/** 课程等级 */
export type CourseLevel = 'beginner' | 'intermediate' | 'advanced';

export const LEVEL_META: Record<
  CourseLevel,
  { label: string; short: string; targetH: [number, number]; period: [number, number]; color: string; desc: string }
> = {
  beginner: {
    label: '初级',
    short: '初',
    targetH: [0.3, 0.6],
    period: [5.5, 7.0],
    color: '#34d399',
    desc: '小浪、长周期、同步平推，适合新手站板与起乘练习',
  },
  intermediate: {
    label: '中级',
    short: '中',
    targetH: [0.6, 0.95],
    period: [4.5, 6.0],
    color: '#38bdf8',
    desc: '中等浪高、阶梯相位，练习转向与沿浪滑行',
  },
  advanced: {
    label: '高级',
    short: '高',
    targetH: [0.95, 1.4],
    period: [3.8, 5.0],
    color: '#fb923c',
    desc: '大浪、短周期、聚焦相位，模拟 A 字卷浪与扣浪',
  },
};

/** 池底坡折点：沿 x 的水深剖面（按图纸），depth 为静水深(m) */
export interface ProfilePoint {
  x: number; // 距推板墙的距离 m
  depth: number; // 该处静水深 m（池底到静水面）
}

/** 池体配置（池体页面录入，持久化 IndexedDB） */
export interface PoolConfig {
  id: string;
  name: string;
  length: number; // L 池长 m（传播方向）
  width: number; // W 池宽 m（推板排列方向）
  /** 底坡剖面折线点，按 x 升序；引擎按分段线性插值取水深 */
  profile: ProfilePoint[];
  /** 自动测量门位置（距推板墙 m），浪高/周期在此断面测量 */
  measureX: number;
  /** 网格分辨率（每米格数），影响精度与性能；默认 4 格/m (dx=dz=0.25) */
  cellsPerMeter: number;
}

/** 造浪机配置（造浪机页面录入） */
export interface MachineConfig {
  id: string;
  name: string;
  /** 推板数量（测试池为 32） */
  boardCount: number;
  /** 单块推板宽度 m（= 池宽 / 推板数，由池体推导，仍记录） */
  boardWidth: number;
  /** 行程下限 m（推板峰值位移） */
  strokeMin: number;
  /** 行程上限 m */
  strokeMax: number;
  /** 推板峰值速度上限 m/s */
  speedMax: number;
  /** 推板类型说明 */
  driveType: string;
  /** 标定得到的 行程->浪高 增益 H_meas / stroke（参考值，运行时会重新标定） */
  calibGain: number;
  /** 标定参考周期 s */
  calibPeriod: number;
}

/** 安全阈值配置（安全检查页面可改） */
export interface SafetyConfig {
  /** 池边反射浪高报警阈值 m（边缘断面实测最大浪高） */
  edgeHeightLimit: number;
  /** 浪高设定误差允许比例（0.10 = 10%） */
  accuracyTolerance: number;
  /** 允许破碎位置区间 [xMin, xMax]（距推板墙 m） */
  breakZone: [number, number];
  /** 边缘条带宽度 m */
  edgeStrip: number;
}

/**
 * 单块推板的一个动作块（时间轴上的一个块 = 一次推板冲程）。
 * 运动学轮廓：p(τ) = stroke * 0.5 * (1 - cos(2π τ/dur))，τ∈[0,dur]
 * 峰值速度 vPeak = π * stroke / dur。
 */
export interface BoardAction {
  id: string;
  /** 推板序号 0..boardCount-1 */
  board: number;
  /** 动作开始时间 s（程序时间轴） */
  t: number;
  /** 动作持续时长 s（推出去再回位） */
  dur: number;
  /** 行程（峰值位移）m */
  stroke: number;
  /** 备注 / 波形标签 */
  label?: string;
}

/** 浪型程序（时间轴编排结果，按课程等级存入 IndexedDB） */
export interface WaveProgram {
  id: string;
  name: string;
  level: CourseLevel;
  /** 设定浪高 H_set m（教练目标，测量误差以此为基准） */
  targetHeight: number;
  /** 设定周期 T_set s */
  targetPeriod: number;
  /** 编排总时长 s */
  duration: number;
  /** 时间轴动作块 */
  actions: BoardAction[];
  /** 生成所用相位模式 */
  pattern: PatternId;
  /** 是否经过浪高闭环标定（行程已按实测修正） */
  calibrated: boolean;
  /** 最近一次标定/验证的实测浪高 m */
  lastMeasuredHeight?: number;
  createdAt: number;
  updatedAt: number;
  builtin?: boolean;
  note?: string;
}

/** 相位/浪型模式 */
export type PatternId = 'sync' | 'stagger' | 'focus' | 'diagonal' | 'factory1' | 'factory2' | 'factory3';

export interface PatternMeta {
  id: PatternId;
  name: string;
  desc: string;
}

export const PATTERNS: PatternMeta[] = [
  { id: 'sync', name: '同步平推', desc: '32 板同相动作，笔直平面浪，最稳的标定基准' },
  { id: 'stagger', name: '阶梯排浪', desc: '推板沿宽度依次延迟，形成整齐斜向排浪' },
  { id: 'focus', name: '中心聚焦(A字)', desc: '中间板领先、两侧滞后，浪峰汇聚成 A 字卷浪' },
  { id: 'diagonal', name: '对角斜浪', desc: '线性相位坡，波峰相对池轴倾斜' },
  { id: 'factory1', name: '厂家 F1 · 长涌', desc: '厂家固定程序：低幅长周期持续涌浪' },
  { id: 'factory2', name: '厂家 F2 · 节拍排浪', desc: '厂家固定程序：中等周期、逐板接力' },
  { id: 'factory3', name: '厂家 F3 · 强卷浪', desc: '厂家固定程序：大行程短周期聚焦冲击' },
];

/** 自动测量结果（预览与安全扫描共用） */
export interface WaveMetrics {
  /** 实测代表浪高 m（稳态波列峰谷差均值） */
  height: number;
  /** 最大浪高 m */
  maxHeight: number;
  /** 实测周期 s（相邻上跨零点/波峰间隔均值） */
  period: number;
  /** 检测到的波数 */
  waveCount: number;
  /** 自动测量破碎位置 x m（沿池中心线） */
  breakX: number | null;
  /** 破碎处水深 m */
  breakDepth: number | null;
  /** 测量门位置 */
  measureX: number;
  /** 各边缘条带实测最大浪高 m：远岸/左岸/右岸/推板端 */
  edgeHeights: { far: number; left: number; right: number; generator: number };
  /** 全池最大水面升高 m */
  maxEta: number;
  /** 浪高设定相对误差（带符号） */
  heightErrorPct: number;
  /** 周期设定相对误差（带符号） */
  periodErrorPct: number;
  /** 边缘反射是否超限 */
  edgeAlarm: boolean;
  /** 采样时间窗 */
  simTime: number;
}

/** 安全检查单项结果 */
export interface SafetyCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  value?: string;
  limit?: string;
}

export interface SafetyReport {
  programId: string;
  programName: string;
  ranAt: number;
  duration: number;
  metrics: WaveMetrics;
  items: SafetyCheckItem[];
  /** 总体结论 */
  verdict: 'pass' | 'warn' | 'fail';
  /** 边缘反射时序（用于趋势图），每点 {t, h} 边缘最大波高代理 */
  edgeSeries: { t: number; far: number; left: number; right: number }[];
}

/** 暴露给自动化/调试的全局 API */
export interface WaveForgeAPI {
  version: string;
  getState: () => unknown;
  listPrograms: () => WaveProgram[];
  loadProgram: (id: string) => void;
  play: () => void;
  pause: () => void;
  seek: (t: number) => void;
  getMetrics: () => WaveMetrics | null;
  runSafety: (programId?: string) => Promise<SafetyReport>;
  calibrate: (programId?: string) => Promise<WaveProgram>;
}

declare global {
  interface Window {
    __WAVEFORGE__?: WaveForgeAPI;
  }
}

export const uid = (prefix = 'id'): string =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
