/**
 * 全局共享类型定义
 *
 * 坐标约定:
 *  - x: 池长方向,推板端 x=0,对岸(消波/岸坡端)x=length
 *  - y: 池宽方向,推板沿 y 排列
 *  - z: 竖直方向,静水面 z=0,池底高程 z_b < 0
 *  - 水深 h = eta - z_b(eta 为水面相对静水面的抬升)
 */

/** 底坡剖面控制点:给定 x 处的池底高程 z_b(米,静水面为 0,负值表示水下) */
export interface BedProfilePoint {
  x: number;
  bed: number;
}

/** 池体配置 */
export interface PoolConfig {
  id: string;
  name: string;
  /** 池长 m(x 方向) */
  length: number;
  /** 池宽 m(y 方向) */
  width: number;
  /** 静水深 m(最深区,用于默认剖面) */
  nominalDepth: number;
  /** 池壁超高 m(水面允许超过静水面的安全上限) */
  wallFreeboard: number;
  /** 底坡剖面控制点(按 x 升序,线性插值) */
  bedProfile: BedProfilePoint[];
  /** 末端消波层长度 m,0 表示不启用(硬反射) */
  spongeLength: number;
  /** 计算网格分辨率 */
  grid: { nx: number; ny: number };
  updatedAt: number;
}

/** 造浪机(整排推板)配置 */
export interface PaddleMachineConfig {
  id: string;
  /** 推板数量 */
  count: number;
  /** 单块推板最大行程(峰-峰,m) */
  strokeP2PMax: number;
  /** 推板速度上限 m/s */
  speedMax: number;
  /** 推板厚度 m */
  thickness: number;
  /** 推板顶缘高出静水面 m */
  topAboveWater: number;
  /** 第一块推板中心的 y 坐标 m */
  firstCenterY: number;
  /** 最后一块推板中心的 y 坐标 m */
  lastCenterY: number;
  updatedAt: number;
}

/** 时间轴关键帧:t 秒时推板位移 pos(米,相对中位,正向为向池内推) */
export interface Keyframe {
  t: number;
  pos: number;
  /** 段间缓动:linear 线性 / smooth 三次平滑 / hold 阶跃保持 */
  ease: 'linear' | 'smooth' | 'hold';
}

export type CourseLevel = 'beginner' | 'intermediate' | 'advanced';

/** 浪型程序:每块推板一条关键帧轨道 */
export interface WaveProgram {
  id: string;
  name: string;
  level: CourseLevel;
  /** 编排时长 s */
  duration: number;
  /** 设计目标浪高 m(用于理论校核) */
  targetWaveHeight: number;
  /** 设计目标周期 s */
  targetPeriod: number;
  /** 推板编号(0 起)→ 关键帧序列(按 t 升序) */
  tracks: Record<number, Keyframe[]>;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

/** 虚拟浪高仪 */
export interface GaugeSpec {
  id: string;
  x: number;
  y: number;
}

/** 单只浪高仪的时序测量结果 */
export interface WaveMeasurement {
  /** 平均波高 m(零点跨阈法逐波均值) */
  meanWaveHeight: number;
  /** 显著波高 H1/3 m */
  significantWaveHeight: number;
  /** 最大波高 m */
  maxWaveHeight: number;
  /** 平均周期 s */
  meanPeriod: number;
  /** 参与统计的波浪个数 */
  waveCount: number;
  /** 时序峰值(相对静水面)m */
  crestMax: number;
  /** 时序谷值 m */
  troughMin: number;
}

/** 二分点法入射/反射分离结果 */
export interface ReflectionResult {
  /** 入射波高 m */
  incidentHeight: number;
  /** 反射波高 m */
  reflectedHeight: number;
  /** 反射系数 Kr = Hr/Hi */
  reflectionCoefficient: number;
  /** 拟合主频 Hz */
  frequency: number;
  /** 最小二乘拟合残差(越小越可信) */
  residual: number;
}

export type IssueLevel = 'info' | 'warn' | 'danger';

export interface SafetyIssue {
  level: IssueLevel;
  code: string;
  message: string;
  detail?: string;
}

/** 安全检查规则阈值 */
export interface SafetyRules {
  /** 池边反射波高限值 m */
  reflectionWaveLimit: number;
  /** 反射系数限值 */
  reflectionCoeffLimit: number;
  /** 水面超过池壁顶的最小安全余量 m */
  freeboardMargin: number;
  /** 预演时长 s(动态检查跑满该时长) */
  simDuration: number;
}

/** 时间轴编译产物:推板位移/速度采样表 */
export interface CompiledProgram {
  duration: number;
  sampleDt: number;
  /** [paddleIndex][sample] 位移 m */
  positions: Float32Array[];
  /** [paddleIndex][sample] 速度 m/s */
  velocities: Float32Array[];
}

/** 破碎点探测结果 */
export interface BreakPointResult {
  /** 破碎中心 x 坐标 m,无破碎为 null */
  x: number | null;
  y: number | null;
  /** 破碎时的当地水深 m */
  waterDepth: number | null;
  /** 破碎波高 m */
  waveHeight: number | null;
}
