import { activeProgram, appStore, saveProgram } from '../appState';
import { badge, btn, card, clear, field, h, numInput, selectInput, textInput, toast } from '../dom';
import { buildRegularWaveTracks, buildSolitaryPulseTracks, emptyProgram, validateProgram } from '../../core/timeline';
import { strokeForWaveHeight, pistonTransfer, wavelength } from '../../core/waveTheory';
import { restDepthAt } from '../../core/geometry';
import type { CourseLevel, Keyframe, WaveProgram } from '../../core/types';

const LEVEL_LABEL: Record<CourseLevel, string> = {
  beginner: '初级',
  intermediate: '中级',
  advanced: '高级',
};

/** 浪型编排:程序列表 + 时间轴编辑器 */
export function renderTimelinePage(root: HTMLElement) {
  const s = appStore.value;
  clear(root);
  const prog = activeProgram();

  const editor = h('div', { class: 'stack' });
  const list = card(
    '浪型程序库',
    h('div', { class: 'prog-list' },
      ...s.programs.map((p) =>
        h('button', {
          class: `prog-item ${p.id === s.activeProgramId ? 'active' : ''}`,
          onclick: () => { appStore.set({ activeProgramId: p.id }); },
        },
          h('span', { class: 'prog-name' }, p.name),
          badge(LEVEL_LABEL[p.level], p.level === 'beginner' ? 'ok' : p.level === 'intermediate' ? 'info' : 'warn'),
        ),
      ),
    ),
    btn('＋ 新建空白程序', () => {
      const np = emptyProgram('未命名程序', 'intermediate');
      void saveProgram(np);
    }, 'primary'),
  );

  root.append(
    h('div', { class: 'page-head' }, h('h2', {}, '浪型编排'), badge('时间轴关键帧', 'info')),
    h('div', { class: 'layout-grid timeline-grid' }, list, editor),
  );

  if (prog) renderEditor(editor, prog);
  else editor.append(card('提示', h('p', { class: 'muted' }, '请选择或新建一个程序')));
}

function renderEditor(host: HTMLElement, prog: WaveProgram) {
  const { pool, machine } = appStore.value;
  const h0 = restDepthAt(pool, pool.length * 0.02);
  clear(host);

  const issues = validateProgram(prog, machine, pool);
  const strokeNeed = prog.targetPeriod > 0 && prog.targetWaveHeight > 0
    ? strokeForWaveHeight(prog.targetWaveHeight, prog.targetPeriod, h0)
    : NaN;
  const tf = pistonTransfer(prog.targetPeriod, h0);

  const trackSel = h('select', { class: 'input' },
    ...Array.from({ length: machine.count }, (_, i) => h('option', { value: i, ...(i === selectedTrack(prog) ? { selected: true } : {}) }, `推板 #${i}`)),
  ) as HTMLSelectElement;

  const meta = card(
    '程序信息与目标工况',
    h('div', { class: 'grid-2' },
      field('名称', textInput(prog.name, (v) => patch({ name: v }))),
      field('课程级别', selectInput<CourseLevel>(prog.level, [['beginner', '初级'], ['intermediate', '中级'], ['advanced', '高级']], (v) => patch({ level: v }))),
    ),
    h('div', { class: 'grid-3' },
      field('编排时长 (s)', numInput(prog.duration, (v) => patch({ duration: Math.max(2, v) }), { min: 2 })),
      field('目标浪高 (m)', numInput(prog.targetWaveHeight, (v) => patch({ targetWaveHeight: Math.max(0.05, v) }), { min: 0.05, step: 0.05 })),
      field('目标周期 (s)', numInput(prog.targetPeriod, (v) => patch({ targetPeriod: Math.max(1, v) }), { min: 1, step: 0.5 })),
    ),
    h('div', { class: 'kv' },
      kv('活塞传递 H/S', tf.toFixed(3)),
      kv('理论所需行程(峰-峰)', `${strokeNeed.toFixed(3)} m`, strokeNeed > machine.strokeP2PMax),
      kv('理论波长', `${wavelength(prog.targetPeriod, h0).toFixed(1)} m`),
      kv('造浪端水深', `${h0.toFixed(2)} m`),
    ),
    field('备注', textInput(prog.notes, (v) => patch({ notes: v }))),
  );

  const generators = card(
    '批量生成(覆盖全部推板)',
    h('div', { class: 'grid-3' },
      btn('规则正弦浪(按目标 H/T)', () => {
        patch({
          tracks: buildRegularWaveTracks(pool, machine, {
            period: prog.targetPeriod,
            targetHeight: prog.targetWaveHeight,
            duration: prog.duration,
            rampCycles: 2,
          }),
        });
        toast('已按活塞理论反推行程并生成关键帧');
      }, 'primary'),
      btn('斜向卷剥浪(横向相位)', () => {
        patch({
          tracks: buildRegularWaveTracks(pool, machine, {
            period: prog.targetPeriod,
            targetHeight: prog.targetWaveHeight,
            duration: prog.duration,
            rampCycles: 1,
            transverseK: 0.18,
          }),
        });
      }),
      btn('高斯脉冲卷浪', () => {
        patch({
          tracks: buildSolitaryPulseTracks(pool, machine, {
            amplitude: strokeNeed / 2 || 0.3,
            duration: prog.duration,
            centerT: prog.duration * 0.3,
            widthT: prog.targetPeriod * 0.45,
            peelK: 0.12,
          }),
        });
      }),
    ),
    h('p', { class: 'muted small' }, '生成器用活塞造波传递函数由目标浪高反推行程;也可在下方逐板手工编辑关键帧'),
  );

  const checks = card(
    '静态校验',
    issues.length === 0
      ? h('div', { class: 'check-list' }, badge('通过:未发现超限项', 'ok'))
      : h('div', { class: 'check-list' }, ...issues.map((i) =>
          h('div', { class: `check-row check-${i.level}` }, badge(i.level === 'danger' ? '超限' : i.level === 'warn' ? '注意' : '信息', i.level === 'danger' ? 'danger' : i.level === 'warn' ? 'warn' : 'info'), h('span', {}, i.message)),
        )),
  );

  const trackCard = card(
    '推板轨道编辑',
    h('div', { class: 'track-head' }, field('选择推板', trackSel), btn('＋ 在末尾加关键帧', () => appendFrame(Number(trackSel.value)), 'primary')),
    h('div', { class: 'table-wrap' }, frameTable(prog, Number(trackSel.value))),
    h('canvas', { class: 'mini-chart', id: 'track-chart' }) as HTMLCanvasElement,
  );

  host.append(meta, generators, checks, trackCard);
  drawTrackChart(prog, Number(trackSel.value));
  trackSel.addEventListener('change', () => {
    const idx = Number(trackSel.value);
    const body = trackCard.querySelector('.table-wrap')!;
    body.replaceChildren(frameTable(prog, idx));
    drawTrackChart(prog, idx);
  });

  function patch(p: Partial<WaveProgram>) {
    void saveProgram({ ...prog, ...p });
  }
}

function selectedTrack(prog: WaveProgram): number {
  const keys = Object.keys(prog.tracks).map(Number).sort((a, b) => a - b);
  return keys[0] ?? 0;
}

function kv(k: string, v: string, warn = false) {
  return h('div', { class: 'kv-row' }, h('span', { class: 'kv-k' }, k), h('span', { class: `kv-v ${warn ? 'cell-warn' : ''}` }, v));
}

function frameTable(prog: WaveProgram, idx: number) {
  const frames: Keyframe[] = prog.tracks[idx] ?? [];
  const rows = frames.map((f, i) =>
    h('tr', {},
      h('td', {}, String(i)),
      h('td', {}, numInput(f.t, (v) => editFrame(idx, i, { t: Math.max(0, v) }), { min: 0, step: 0.1 })),
      h('td', {}, numInput(f.pos, (v) => editFrame(idx, i, { pos: v }), { step: 0.02 })),
      h('td', {}, selectInput(f.ease, [['linear', '线性'], ['smooth', '平滑'], ['hold', '保持']], (v) => editFrame(idx, i, { ease: v }))),
      h('td', {}, btn('删除', () => removeFrame(idx, i), 'danger')),
    ),
  );
  return h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 't (s)'), h('th', {}, '位移 (m)'), h('th', {}, '缓动'), h('th', {}, ''))),
    h('tbody', {}, ...rows),
  );
}

function appendFrame(idx: number) {
  const prog = activeProgram();
  if (!prog) return;
  const frames = [...(prog.tracks[idx] ?? [])];
  const lastT = frames.at(-1)?.t ?? 0;
  frames.push({ t: Math.min(prog.duration, lastT + 1), pos: 0, ease: 'smooth' });
  void saveProgram({ ...prog, tracks: { ...prog.tracks, [idx]: frames.sort((a, b) => a.t - b.t) } });
}

function editFrame(idx: number, i: number, patch: Partial<Keyframe>) {
  const prog = activeProgram();
  if (!prog) return;
  const frames = (prog.tracks[idx] ?? []).map((f, k) => (k === i ? { ...f, ...patch } : f)).sort((a, b) => a.t - b.t);
  void saveProgram({ ...prog, tracks: { ...prog.tracks, [idx]: frames } });
}

function removeFrame(idx: number, i: number) {
  const prog = activeProgram();
  if (!prog) return;
  const frames = (prog.tracks[idx] ?? []).filter((_, k) => k !== i);
  void saveProgram({ ...prog, tracks: { ...prog.tracks, [idx]: frames } });
}

function drawTrackChart(prog: WaveProgram, idx: number) {
  const canvas = document.getElementById('track-chart') as HTMLCanvasElement | null;
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  ctx.clearRect(0, 0, W, H);
  const frames = prog.tracks[idx] ?? [];
  if (frames.length < 2) {
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.font = '12px system-ui';
    ctx.fillText('该推板暂无关键帧', 16, H / 2);
    return;
  }
  const pad = 24;
  const pos = frames.map((f) => f.pos);
  const pMax = Math.max(...pos, 0.1);
  const pMin = Math.min(...pos, -0.1);
  const px = (t: number) => pad + (t / prog.duration) * (W - 2 * pad);
  const py = (p: number) => H - pad - ((p - pMin) / (pMax - pMin || 1)) * (H - 2 * pad);
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.beginPath();
  ctx.moveTo(pad, py(0));
  ctx.lineTo(W - pad, py(0));
  ctx.stroke();
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 2;
  ctx.beginPath();
  frames.forEach((f, i) => (i === 0 ? ctx.moveTo(px(f.t), py(f.pos)) : ctx.lineTo(px(f.t), py(f.pos))));
  ctx.stroke();
  ctx.fillStyle = '#fdba74';
  for (const f of frames) {
    ctx.beginPath();
    ctx.arc(px(f.t), py(f.pos), 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '10px system-ui';
  ctx.fillText(`推板 #${idx} 位移(m) vs 时间(s)`, pad, 14);
}
