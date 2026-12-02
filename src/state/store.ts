// 全局应用状态 + 数据服务（内存态与 IndexedDB 同步）+ 简易事件总线
import { DEFAULT_MACHINE, DEFAULT_POOL, DEFAULT_SAFETY, SEED_FLAG_KEY } from '../core/defaults';
import {
  clearAll,
  deleteProgram,
  getAllPrograms,
  kvGet,
  kvSet,
  putProgram,
} from '../core/db';
import type { MachineConfig, PoolConfig, SafetyConfig, WaveProgram } from '../core/types';

type Listener = () => void;
type BusListener = (payload?: unknown) => void;

class Bus {
  private map = new Map<string, Set<BusListener>>();
  on(ev: string, fn: BusListener): () => void {
    if (!this.map.has(ev)) this.map.set(ev, new Set());
    this.map.get(ev)!.add(fn);
    return () => this.map.get(ev)?.delete(fn);
  }
  emit(ev: string, payload?: unknown): void {
    this.map.get(ev)?.forEach((fn) => {
      try { fn(payload); } catch (e) { console.error(e); }
    });
  }
}

export const bus = new Bus();

export interface AppState {
  pool: PoolConfig;
  machine: MachineConfig;
  safety: SafetyConfig;
  programs: WaveProgram[];
  currentProgramId: string | null;
  booting: boolean;
  bootMessage: string;
  /** 预览页上报的渲染器类型与 FPS（供顶栏/全局 API） */
  rendererKind: 'webgpu' | 'canvas2d' | null;
  fps: number;
}

class Store {
  state: AppState = {
    pool: { ...DEFAULT_POOL, profile: DEFAULT_POOL.profile.map((p) => ({ ...p })) },
    machine: { ...DEFAULT_MACHINE },
    safety: { ...DEFAULT_SAFETY, breakZone: [...DEFAULT_SAFETY.breakZone] as [number, number] },
    programs: [],
    currentProgramId: null,
    booting: true,
    bootMessage: '正在初始化…',
    rendererKind: null,
    fps: 0,
  };
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }
  patch(p: Partial<AppState>): void {
    Object.assign(this.state, p);
    this.emit();
  }
  setBoot(message: string): void {
    this.state.bootMessage = message;
    this.emit();
  }

  async loadFromDB(): Promise<void> {
    const pool = await kvGet<PoolConfig>('pool');
    const machine = await kvGet<MachineConfig>('machine');
    const safety = await kvGet<SafetyConfig>('safety');
    if (pool) this.state.pool = { ...DEFAULT_POOL, ...pool };
    if (machine) this.state.machine = { ...DEFAULT_MACHINE, ...machine };
    if (safety) this.state.safety = { ...DEFAULT_SAFETY, ...safety, breakZone: safety.breakZone ?? DEFAULT_SAFETY.breakZone };
    this.state.programs = await getAllPrograms();
    if (this.state.programs.length > 0) {
      this.state.currentProgramId = this.state.programs[0].id;
    }
    this.emit();
  }

  async savePool(pool: PoolConfig): Promise<void> {
    this.state.pool = pool;
    await kvSet('pool', pool);
    this.emit();
    bus.emit('config-changed');
  }
  async saveMachine(machine: MachineConfig): Promise<void> {
    this.state.machine = machine;
    await kvSet('machine', machine);
    this.emit();
    bus.emit('config-changed');
  }
  async saveSafety(safety: SafetyConfig): Promise<void> {
    this.state.safety = safety;
    await kvSet('safety', safety);
    this.emit();
    bus.emit('safety-changed');
  }

  async upsertProgram(program: WaveProgram): Promise<void> {
    const idx = this.state.programs.findIndex((p) => p.id === program.id);
    if (idx >= 0) this.state.programs[idx] = program;
    else this.state.programs.push(program);
    this.state.programs.sort((a, b) => a.createdAt - b.createdAt);
    this.state.currentProgramId = program.id;
    await putProgram(program);
    this.emit();
    bus.emit('programs-changed');
  }

  async removeProgram(id: string): Promise<void> {
    this.state.programs = this.state.programs.filter((p) => p.id !== id);
    if (this.state.currentProgramId === id) {
      this.state.currentProgramId = this.state.programs[0]?.id ?? null;
    }
    await deleteProgram(id);
    this.emit();
    bus.emit('programs-changed');
  }

  getProgram(id?: string | null): WaveProgram | undefined {
    const pid = id ?? this.state.currentProgramId;
    return this.state.programs.find((p) => p.id === pid);
  }

  setCurrentProgram(id: string): void {
    this.state.currentProgramId = id;
    this.emit();
  }

  async reseed(seedPrograms: WaveProgram[]): Promise<void> {
    await clearAll();
    this.state.programs = [];
    this.state.pool = { ...DEFAULT_POOL, profile: DEFAULT_POOL.profile.map((p) => ({ ...p })) };
    this.state.machine = { ...DEFAULT_MACHINE };
    this.state.safety = { ...DEFAULT_SAFETY, breakZone: [...DEFAULT_SAFETY.breakZone] as [number, number] };
    await kvSet('pool', this.state.pool);
    await kvSet('machine', this.state.machine);
    await kvSet('safety', this.state.safety);
    for (const p of seedPrograms) await putProgram(p);
    this.state.programs = await getAllPrograms();
    this.state.currentProgramId = this.state.programs[0]?.id ?? null;
    try { localStorage.setItem(SEED_FLAG_KEY, '1'); } catch { /* ignore */ }
    this.emit();
    bus.emit('programs-changed');
    bus.emit('config-changed');
  }

  markSeededFlag(): void {
    try { localStorage.setItem(SEED_FLAG_KEY, '1'); } catch { /* ignore */ }
  }
  hasSeededFlag(): boolean {
    try { return localStorage.getItem(SEED_FLAG_KEY) === '1'; } catch { return false; }
  }
}

export const store = new Store();
