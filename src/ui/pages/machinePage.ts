import { appStore, saveMachine } from '../appState';
import { badge, card, clear, field, h, numInput } from '../dom';
import { paddleCenters, paddleWidth, restDepthAt } from '../../core/geometry';
import type { PaddleMachineConfig, PoolConfig } from '../../core/types';
import { pistonTransfer, strokeForWaveHeight, waveHeightFromStroke, wavelength } from '../../core/waveTheory';

/** 造浪机参数录入 + 理论能力曲线(由 main 的全局防抖订阅触发重渲染) */
export function renderMachinePage(root: HTMLElement) {
  renderMachineInner(root);
}

function renderMachineInner(root: HTMLElement) {
  const s = appStore.value;
  const m = s.machine;
  const pool = s.pool;
  clear(root);

  const canvas = h('canvas', { class: 'plan-canvas tall' }) as HTMLCanvasElement;
  const h0 = restDepthAt(pool, pool.length * 0.02);
  const centers = paddleCenters(m);
  const width = paddleWidth(m);

  const info = card(
    '造浪机参数',
    field('推板数量', numInput(m.count, (v) => saveMachine({ count: Math.max(1, Math.min(64, Math.round(v))) }), { min: 1, max: 64, step: 1 })),
    field('最大行程 峰-峰 (m)', numInput(m.strokeP2PMax, (v) => saveMachine({ strokeP2PMax: Math.max(0.05, v) }), { min: 0.05, step: 0.05 })),
    field('速度上限 (m/s)', numInput(m.speedMax, (v) => saveMachine({ speedMax: Math.max(0.05, v) }), { min: 0.05, step: 0.1 })),
    field('板厚 (m)', numInput(m.thickness, (v) => saveMachine({ thickness: Math.max(0.05, v) }), { step: 0.05 })),
    field('板顶高出静水面 (m)', numInput(m.topAboveWater, (v) => saveMachine({ topAboveWater: Math.max(0.1, v) }), { step: 0.1 })),
    h('div', { class: 'grid-2' },
      field('首板中心 y (m)', numInput(m.firstCenterY, (v) => saveMachine({ firstCenterY: clamp(v, 0, pool.width) }), { step: 0.1 })),
      field('末板中心 y (m)', numInput(m.lastCenterY, (v) => saveMachine({ lastCenterY: clamp(v, 0, pool.width) }), { step: 0.1 })),
    ),
    h('div', { class: 'kv' },
      kv('单块板宽', `${width.toFixed(3)} m`),
      kv('覆盖宽度', `${(m.lastCenterY - m.firstCenterY + width).toFixed(2)} m / 池宽 ${pool.width}m`),
      kv('造浪端水深', `${h0.toFixed(2)} m`),
    ),
  );

  const theory = card('造波能力理论速查(活塞式传递函数)', theoryBody(), h('canvas', { class: 'mini-chart', id: 'cap-chart' }) as HTMLCanvasElement);

  root.append(
    h('div', { class: 'page-head' }, h('h2', {}, '造浪机'), badge(`${m.count} 块推板`, 'ok')),
    h('div', { class: 'layout-grid' },
      h('div', { class: 'stack' }, info, theory),
      h('div', { class: 'stack' }, card('推板布置平面(造浪端正视)', canvas)),
    ),
  );

  drawPaddles(canvas, pool, m, centers, width);
  drawCapability();

  function theoryBody() {
    const periods = [3, 4, 5, 7, 9];
    return h('div', { class: 'table-wrap' },
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, '周期 s'), h('th', {}, '波长 m'), h('th', {}, '传递 H/S'), h('th', {}, '满行程浪高 m'), h('th', {}, '0.5m 浪需行程 m'))),
        h('tbody', {}, ...periods.map((T) => {
          const L = wavelength(T, h0);
          const tf = pistonTransfer(T, h0);
          const hMax = waveHeightFromStroke(m.strokeP2PMax, T, h0);
          const need = strokeForWaveHeight(0.5, T, h0);
          return h('tr', {},
            h('td', {}, String(T)),
            h('td', {}, L.toFixed(1)),
            h('td', {}, tf.toFixed(3)),
            h('td', {}, hMax.toFixed(2)),
            h('td', { class: need > m.strokeP2PMax ? 'cell-warn' : '' }, need.toFixed(2)),
          );
        })),
      ),
    );
  }
}

function kv(k: string, v: string) {
  return h('div', { class: 'kv-row' }, h('span', { class: 'kv-k' }, k), h('span', { class: 'kv-v' }, v));
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function drawPaddles(canvas: HTMLCanvasElement, pool: PoolConfig, m: PaddleMachineConfig, centers: number[], width: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth * dpr;
  const hgt = canvas.clientHeight * dpr;
  if (canvas.width !== w) {
    canvas.width = w;
    canvas.height = hgt;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  ctx.clearRect(0, 0, W, H);
  const pad = 40;
  const sy = (H - 2 * pad) / pool.width;
  const bw = 46;
  // 池轮廓
  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = 2;
  ctx.strokeRect(pad - 12, pad, bw + 24, pool.width * sy);
  centers.forEach((yc, i) => {
    const y = pad + yc * sy;
    const hpx = width * sy;
    ctx.fillStyle = i % 2 ? 'rgba(251,146,60,0.85)' : 'rgba(253,186,116,0.85)';
    ctx.fillRect(pad, y - hpx / 2, bw, hpx);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.strokeRect(pad, y - hpx / 2, bw, hpx);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '10px system-ui';
    if (m.count <= 40 || i % 2 === 0) ctx.fillText(String(i), pad + 4, y + 3);
  });
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '12px system-ui';
  ctx.save();
  ctx.translate(14, H / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('池宽方向 y (m)', -40, 0);
  ctx.restore();
}

function drawCapability() {
  const canvas = document.getElementById('cap-chart') as HTMLCanvasElement | null;
  if (!canvas) return;
  const { pool, machine } = appStore.value;
  const h0 = restDepthAt(pool, pool.length * 0.02);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  ctx.clearRect(0, 0, W, H);
  const pad = 26;
  const Ts: number[] = [];
  for (let T = 2; T <= 10; T += 0.25) Ts.push(T);
  const hs = Ts.map((T) => waveHeightFromStroke(machine.strokeP2PMax, T, h0));
  const yMax = Math.max(...hs) * 1.1;
  const px = (T: number) => pad + ((T - 2) / 8) * (W - 2 * pad);
  const py = (v: number) => H - pad - (v / yMax) * (H - 2 * pad);
  ctx.strokeStyle = 'rgba(255,255,255,0.15)';
  ctx.beginPath();
  ctx.moveTo(pad, py(0.5));
  ctx.lineTo(W - pad, py(0.5));
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font = '10px system-ui';
  ctx.fillText('0.5m', 2, py(0.5) + 3);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  hs.forEach((v, i) => (i === 0 ? ctx.moveTo(px(Ts[i]), py(v)) : ctx.lineTo(px(Ts[i]), py(v))));
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.fillText('满行程可造波高 vs 周期', pad, 14);
  ctx.fillText('T(s) →', W - 40, H - 8);
}
