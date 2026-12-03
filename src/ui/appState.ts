import { dbDelete, dbGetAll, dbPut, STORES } from '../core/storage';
import {
  buildSeedGauges,
  buildSeedMachine,
  buildSeedPool,
  buildSeedPrograms,
  DEFAULT_SAFETY_RULES,
  SEED_MACHINE_ID,
  SEED_POOL_ID,
} from '../core/seed';
import { Store } from './store';
import type { GaugeSpec, PaddleMachineConfig, PoolConfig, SafetyRules, WaveProgram } from '../core/types';

export interface AppState {
  ready: boolean;
  pool: PoolConfig;
  machine: PaddleMachineConfig;
  programs: WaveProgram[];
  gauges: GaugeSpec[];
  safety: SafetyRules;
  activeProgramId: string;
}

export const appStore = new Store<AppState>({
  ready: false,
  pool: buildSeedPool(),
  machine: buildSeedMachine(),
  programs: [],
  gauges: buildSeedGauges(),
  safety: { ...DEFAULT_SAFETY_RULES },
  activeProgramId: 'prog_course_beginner',
});

export async function bootstrap(): Promise<void> {
  let pools = await dbGetAll<PoolConfig>(STORES[0]);
  let machines = await dbGetAll<PaddleMachineConfig>(STORES[1]);
  let programs = await dbGetAll<WaveProgram>(STORES[2]);
  let gauges = await dbGetAll<GaugeSpec>(STORES[3]);

  if (pools.length === 0) {
    const pool = buildSeedPool();
    const machine = buildSeedMachine();
    const progs = buildSeedPrograms(pool, machine);
    const gs = buildSeedGauges();
    await dbPut(STORES[0], pool);
    await dbPut(STORES[1], machine);
    for (const p of progs) await dbPut(STORES[2], p);
    for (const g of gs) await dbPut(STORES[3], g);
    pools = [pool];
    machines = [machine];
    programs = progs;
    gauges = gs;
  }

  const safetyRaw = localStorage.getItem('waveforge-safety');
  const safety: SafetyRules = safetyRaw ? { ...DEFAULT_SAFETY_RULES, ...JSON.parse(safetyRaw) } : { ...DEFAULT_SAFETY_RULES };

  appStore.replace({
    ready: true,
    pool: pools.find((p) => p.id === SEED_POOL_ID) ?? pools[0],
    machine: machines.find((m) => m.id === SEED_MACHINE_ID) ?? machines[0],
    programs,
    gauges: gauges.length ? gauges : buildSeedGauges(),
    safety,
    activeProgramId: programs[0]?.id ?? '',
  });
}

export async function savePool(patch: Partial<PoolConfig>) {
  const pool = { ...appStore.value.pool, ...patch, updatedAt: Date.now() };
  await dbPut(STORES[0], pool);
  appStore.set({ pool });
}

export async function saveMachine(patch: Partial<PaddleMachineConfig>) {
  const machine = { ...appStore.value.machine, ...patch, updatedAt: Date.now() };
  await dbPut(STORES[1], machine);
  appStore.set({ machine });
}

export async function saveProgram(prog: WaveProgram) {
  const next = { ...prog, updatedAt: Date.now() };
  await dbPut(STORES[2], next);
  const programs = appStore.value.programs.map((p) => (p.id === next.id ? next : p));
  if (!programs.some((p) => p.id === next.id)) programs.push(next);
  appStore.set({ programs, activeProgramId: next.id });
}

export async function deleteProgram(id: string) {
  await dbDelete(STORES[2], id);
  const programs = appStore.value.programs.filter((p) => p.id !== id);
  appStore.set({
    programs,
    activeProgramId: appStore.value.activeProgramId === id ? programs[0]?.id ?? '' : appStore.value.activeProgramId,
  });
}

export async function saveGauges(gauges: GaugeSpec[]) {
  for (const g of gauges) await dbPut(STORES[3], g);
  appStore.set({ gauges });
}

export function saveSafety(safety: SafetyRules) {
  localStorage.setItem('waveforge-safety', JSON.stringify(safety));
  appStore.set({ safety });
}

export function activeProgram(): WaveProgram | undefined {
  return appStore.value.programs.find((p) => p.id === appStore.value.activeProgramId);
}
