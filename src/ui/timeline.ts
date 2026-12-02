// 时间轴浪型编排组件：32 条推板泳道 + 秒刻度；
// 在空白泳道拖拽创建动作块，拖动块移动，右缘手柄拉伸时长；点击选中。
import { h } from './dom';
import type { BoardAction, MachineConfig, WaveProgram } from '../core/types';

export const PX_PER_SEC = 30;
const LANE_H = 26;
const RULER_H = 30;
const SNAP = 0.25;

export interface TimelineCallbacks {
  onChange: (program: WaveProgram) => void;
  onSelect: (action: BoardAction | null) => void;
}

type DragMode =
  | { kind: 'create'; board: number; startT: number; ghost: HTMLElement }
  | { kind: 'move'; action: BoardAction; startX: number; origT: number; moved: boolean }
  | { kind: 'resize'; action: BoardAction; startX: number; origDur: number; moved: boolean };

function snap(t: number): number {
  return Math.round(t / SNAP) * SNAP;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
export function peakSpeed(a: BoardAction): number {
  return (Math.PI * a.stroke) / Math.max(0.2, a.dur);
}

export class TimelineEditor {
  private root: HTMLElement;
  private viewport: HTMLElement;
  private canvas: HTMLElement;
  private ruler: HTMLElement;
  private lanesEl: HTMLElement;
  private blocksLayer: HTMLElement;
  private labelsEl: HTMLElement;
  private getProgram: () => WaveProgram;
  private machine: MachineConfig;
  private cb: TimelineCallbacks;
  private selectedId: string | null = null;
  private drag: DragMode | null = null;
  private scrollSyncing = false;

  constructor(
    container: HTMLElement,
    getProgram: () => WaveProgram,
    machine: MachineConfig,
    cb: TimelineCallbacks,
  ) {
    this.getProgram = getProgram;
    this.machine = machine;
    this.cb = cb;

    this.root = h('div', { class: 'timeline' });
    // 左侧板号列
    this.labelsEl = h('div', { class: 'tl-labels' });
    for (let b = 0; b < machine.boardCount; b++) {
      this.labelsEl.appendChild(
        h('div', { class: 'tl-label-row', dataset: { board: String(b) } },
          h('span', { class: 'tl-board-dot' }),
          h('span', { class: 'tl-board-name' }, `${b + 1}`),
        ),
      );
    }
    const labelHead = h('div', { class: 'tl-label-head' }, '板号');
    this.labelsEl.prepend(labelHead);

    // 右侧滚动视口
    this.viewport = h('div', { class: 'tl-viewport' });
    this.canvas = h('div', { class: 'tl-canvas' });
    this.ruler = h('div', { class: 'tl-ruler' });
    this.lanesEl = h('div', { class: 'tl-lanes' });
    this.blocksLayer = h('div', { class: 'tl-blocks' });
    this.canvas.append(this.ruler, this.lanesEl, this.blocksLayer);
    this.viewport.appendChild(this.canvas);

    const body = h('div', { class: 'tl-body' }, this.labelsEl, this.viewport);
    this.root.appendChild(body);
    container.appendChild(this.root);

    // 纵向滚动同步板号列
    this.viewport.addEventListener('scroll', () => {
      if (this.scrollSyncing) return;
      this.scrollSyncing = true;
      this.labelsEl.scrollTop = this.viewport.scrollTop;
      requestAnimationFrame(() => { this.scrollSyncing = false; });
    });
    this.labelsEl.addEventListener('wheel', (e) => {
      this.viewport.scrollTop += (e as WheelEvent).deltaY;
    }, { passive: true });

    // 泳道空白拖拽创建
    this.lanesEl.addEventListener('pointerdown', (e) => this.onLanePointerDown(e));
    // 键盘删除
    this.root.tabIndex = 0;
    this.root.addEventListener('keydown', (e) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
        const p = this.getProgram();
        p.actions = p.actions.filter((a) => a.id !== this.selectedId);
        this.selectedId = null;
        this.cb.onSelect(null);
        this.cb.onChange(p);
        this.refresh();
        e.preventDefault();
      }
    });

    this.refresh();
  }

  setMachine(m: MachineConfig): void {
    this.machine = m;
    // 重建板号列
    this.labelsEl.querySelectorAll('.tl-label-row').forEach((n) => n.remove());
    for (let b = 0; b < m.boardCount; b++) {
      this.labelsEl.appendChild(
        h('div', { class: 'tl-label-row', dataset: { board: String(b) } },
          h('span', { class: 'tl-board-dot' }),
          h('span', { class: 'tl-board-name' }, `${b + 1}`),
        ),
      );
    }
    this.refresh();
  }

  select(id: string | null): void {
    this.selectedId = id;
    this.blocksLayer.querySelectorAll<HTMLElement>('.tl-block').forEach((el) => {
      el.classList.toggle('selected', el.dataset.id === id);
    });
  }

  getSelected(): BoardAction | null {
    const p = this.getProgram();
    return p.actions.find((a) => a.id === this.selectedId) ?? null;
  }

  /** 外部数据变化后重建刻度与块 */
  refresh(): void {
    const p = this.getProgram();
    const duration = Math.max(20, p.duration + 4);
    const width = duration * PX_PER_SEC;
    this.canvas.style.width = `${width}px`;
    this.ruler.style.width = `${width}px`;
    this.lanesEl.style.width = `${width}px`;
    this.blocksLayer.style.width = `${width}px`;
    const rowsH = this.machine.boardCount * LANE_H;
    this.lanesEl.style.height = `${rowsH}px`;
    this.blocksLayer.style.height = `${rowsH}px`;
    this.canvas.style.height = `${RULER_H + rowsH}px`;
    this.labelsEl.style.height = `${RULER_H + rowsH}px`;

    // 刻度
    this.ruler.innerHTML = '';
    for (let t = 0; t <= duration; t += 1) {
      const major = t % 5 === 0;
      const tick = h('div', {
        class: `tl-tick ${major ? 'major' : ''}`,
        style: { left: `${t * PX_PER_SEC}px` },
      });
      if (major) tick.appendChild(h('span', { class: 'tl-tick-label' }, `${t}s`));
      this.ruler.appendChild(tick);
    }

    // 泳道行（用于背景与创建命中）
    this.lanesEl.innerHTML = '';
    for (let b = 0; b < this.machine.boardCount; b++) {
      this.lanesEl.appendChild(h('div', {
        class: 'tl-lane',
        style: { top: `${b * LANE_H}px`, height: `${LANE_H}px` },
        dataset: { board: String(b) },
      }));
    }

    this.renderBlocks();
  }

  private renderBlocks(): void {
    const p = this.getProgram();
    this.blocksLayer.innerHTML = '';
    for (const a of p.actions) {
      const overSpeed = peakSpeed(a) > this.machine.speedMax + 1e-6;
      const overStroke = a.stroke > this.machine.strokeMax + 1e-6;
      const el = h('div', {
        class: `tl-block${this.selectedId === a.id ? ' selected' : ''}${overSpeed || overStroke ? ' over-limit' : ''}`,
        style: {
          left: `${a.t * PX_PER_SEC}px`,
          width: `${Math.max(20, a.dur * PX_PER_SEC)}px`,
          top: `${a.board * LANE_H + 2}px`,
          height: `${LANE_H - 4}px`,
        },
        dataset: { id: a.id },
        events: { pointerdown: (e) => this.onBlockPointerDown(e as PointerEvent, a) },
      },
        h('span', { class: 'tl-block-text' }, `${a.stroke.toFixed(2)}m · ${a.dur.toFixed(1)}s`),
        h('span', { class: 'tl-resize', events: { pointerdown: (e) => this.onResizePointerDown(e as PointerEvent, a) } }),
      );
      el.title = `板 ${a.board + 1}｜开始 ${a.t.toFixed(2)}s｜时长 ${a.dur.toFixed(2)}s｜行程 ${a.stroke.toFixed(2)}m｜峰值速度 ${peakSpeed(a).toFixed(2)}m/s`;
      this.blocksLayer.appendChild(el);
    }
  }

  private timeAtClientX(clientX: number): number {
    const rect = this.canvas.getBoundingClientRect();
    return clamp((clientX - rect.left) / PX_PER_SEC, 0, Math.max(20, this.getProgram().duration + 4));
  }

  private onLanePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const lane = (e.target as HTMLElement).closest<HTMLElement>('.tl-lane');
    if (!lane) return;
    const board = Number(lane.dataset.board);
    const startT = snap(this.timeAtClientX(e.clientX));
    const ghost = h('div', { class: 'tl-block ghost', style: {
      left: `${startT * PX_PER_SEC}px`, width: '20px', top: `${board * LANE_H + 2}px`, height: `${LANE_H - 4}px`,
    } });
    this.blocksLayer.appendChild(ghost);
    this.drag = { kind: 'create', board, startT, ghost };
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp, { once: true });
    e.preventDefault();
  }

  private onBlockPointerDown(e: PointerEvent, a: BoardAction): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    this.select(a.id);
    this.cb.onSelect(a);
    this.drag = { kind: 'move', action: a, startX: e.clientX, origT: a.t, moved: false };
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp, { once: true });
    e.preventDefault();
  }

  private onResizePointerDown(e: PointerEvent, a: BoardAction): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    this.select(a.id);
    this.cb.onSelect(a);
    this.drag = { kind: 'resize', action: a, startX: e.clientX, origDur: a.dur, moved: false };
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp, { once: true });
    e.preventDefault();
  }

  private onPointerMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d) return;
    const dtSec = (e.clientX - (d.kind === 'create' ? 0 : d.startX)) / PX_PER_SEC;
    if (d.kind === 'create') {
      const t = snap(this.timeAtClientX(e.clientX));
      const end = Math.max(d.startT + SNAP, t);
      const left = Math.min(d.startT, end);
      const width = (Math.abs(end - d.startT) || SNAP) * PX_PER_SEC;
      d.ghost.style.left = `${left * PX_PER_SEC}px`;
      d.ghost.style.width = `${Math.max(16, width)}px`;
      (d.ghost as HTMLElement).dataset.endT = String(end);
      (d.ghost as HTMLElement).dataset.startT = String(left);
    } else if (d.kind === 'move') {
      if (Math.abs(e.clientX - d.startX) > 3) d.moved = true;
      const p = this.getProgram();
      const maxT = Math.max(0, p.duration - d.action.dur + 2);
      const nt = clamp(snap(d.origT + dtSec), 0, maxT);
      d.action.t = Math.round(nt * 1000) / 1000;
      const el = this.blocksLayer.querySelector<HTMLElement>(`.tl-block[data-id="${d.action.id}"]`);
      if (el) el.style.left = `${d.action.t * PX_PER_SEC}px`;
    } else {
      if (Math.abs(e.clientX - d.startX) > 3) d.moved = true;
      const p = this.getProgram();
      const maxDur = Math.max(SNAP, p.duration + 2 - d.action.t);
      const nd = clamp(snap(d.origDur + dtSec), SNAP, maxDur);
      d.action.dur = Math.round(nd * 1000) / 1000;
      const el = this.blocksLayer.querySelector<HTMLElement>(`.tl-block[data-id="${d.action.id}"]`);
      if (el) el.style.width = `${Math.max(20, d.action.dur * PX_PER_SEC)}px`;
    }
  };

  private onPointerUp = (): void => {
    window.removeEventListener('pointermove', this.onPointerMove);
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const p = this.getProgram();

    if (d.kind === 'create') {
      const startT = Number(d.ghost.dataset.startT ?? d.startT);
      const endT = Number(d.ghost.dataset.endT ?? d.startT + 2);
      d.ghost.remove();
      const dur = Math.max(SNAP, Math.round((endT - startT) * 1000) / 1000);
      const stroke = clamp(p.targetHeight / Math.max(0.1, this.machine.calibGain), this.machine.strokeMin, this.machine.strokeMax);
      const action: BoardAction = {
        id: `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        board: d.board,
        t: Math.round(startT * 1000) / 1000,
        dur,
        stroke: Math.round(stroke * 10000) / 10000,
        label: '自定义',
      };
      p.actions.push(action);
      p.actions.sort((a, b) => (a.board - b.board) || (a.t - b.t));
      if (p.duration < action.t + action.dur + 1) p.duration = Math.ceil(action.t + action.dur + 1);
      this.selectedId = action.id;
      this.cb.onChange(p);
      this.cb.onSelect(action);
      this.refresh();
    } else {
      this.cb.onChange(p);
      this.cb.onSelect(d.action);
      this.refresh();
    }
  };

  destroy(): void {
    window.removeEventListener('pointermove', this.onPointerMove);
    this.root.remove();
  }
}
