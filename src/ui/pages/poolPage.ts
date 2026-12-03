import { appStore, savePool } from '../appState';
import { badge, btn, card, clear, field, h, numInput, toast } from '../dom';
import { bedAt } from '../../core/geometry';
import type { BedProfilePoint, PoolConfig } from '../../core/types';

/** 池体平面 + 底坡剖面编辑 */
export function renderPoolPage(root: HTMLElement) {
  const s = appStore.value;
  clear(root);
  const pool = s.pool;

  const planCanvas = h('canvas', { class: 'plan-canvas' }) as HTMLCanvasElement;
  const sectionCanvas = h('canvas', { class: 'plan-canvas' }) as HTMLCanvasElement;

  const draw = () => {
    drawPlan(planCanvas, appStore.value.pool);
    drawSection(sectionCanvas, appStore.value.pool);
  };
  draw();

  const dims = card(
    '池体尺寸',
    field('池长 L (m)', numInput(pool.length, (v) => update({ length: Math.max(5, v) }), { min: 5, step: 0.5 })),
    field('池宽 W (m)', numInput(pool.width, (v) => update({ width: Math.max(2, v) }), { min: 2, step: 0.5 })),
    field('标称水深 (m)', numInput(pool.nominalDepth, (v) => update({ nominalDepth: Math.max(0.2, v) }), { min: 0.2, step: 0.1 })),
    field('池壁超高 (m)', numInput(pool.wallFreeboard, (v) => update({ wallFreeboard: Math.max(0.1, v) }), { min: 0.1, step: 0.05 })),
    field('末端消波层 (m,0=硬反射)', numInput(pool.spongeLength, (v) => update({ spongeLength: Math.max(0, Math.min(v, pool.length * 0.4)) }), { min: 0, step: 0.5 })),
    h('div', { class: 'grid-2' },
      field('网格 nx', numInput(pool.grid.nx, (v) => updateGrid({ nx: Math.round(v) }), { min: 60, max: 400, step: 8 })),
      field('网格 ny', numInput(pool.grid.ny, (v) => updateGrid({ ny: Math.round(v) }), { min: 30, max: 200, step: 4 })),
    ),
    h('p', { class: 'muted small' }, `单元尺寸 dx=${(pool.length / pool.grid.nx).toFixed(3)}m,dy=${(pool.width / pool.grid.ny).toFixed(3)}m;网格 ${pool.grid.nx}×${pool.grid.ny} = ${(pool.grid.nx * pool.grid.ny / 1000).toFixed(1)}k 单元`),
  );

  const profile = card(
    '底坡剖面控制点',
    h('div', { class: 'table-wrap' }, table(pool)),
    btn('＋ 添加控制点', () => {
      const last = pool.bedProfile[pool.bedProfile.length - 1];
      const pts = [...pool.bedProfile, { x: Math.min(pool.length, last.x + 2), bed: last.bed }];
      update({ bedProfile: pts.sort((a, b) => a.x - b.x) });
    }),
    h('p', { class: 'muted small' }, 'bed 为池底高程(静水面=0,负值水下),相邻点线性插值'),
  );

  root.append(
    h('div', { class: 'page-head' }, h('h2', {}, '池体建模'), badge('按图纸录入', 'info')),
    h('div', { class: 'layout-grid' },
      h('div', { class: 'stack' }, dims, profile),
      h('div', { class: 'stack' },
        card('池体平面', planCanvas),
        card('纵剖面与底坡', sectionCanvas),
      ),
    ),
  );

  function update(patch: Partial<PoolConfig>) {
    void savePool(patch).then(() => {
      draw();
      dims.querySelector('.muted')?.replaceWith(h('p', { class: 'muted small' }, gridText()));
    });
  }
  function updateGrid(patch: Partial<PoolConfig['grid']>) {
    void savePool({ grid: { ...pool.grid, ...patch } }).then(draw);
  }
  function gridText() {
    const p = appStore.value.pool;
    return `单元尺寸 dx=${(p.length / p.grid.nx).toFixed(3)}m,dy=${(p.width / p.grid.ny).toFixed(3)}m;网格 ${p.grid.nx}×${p.grid.ny} = ${(p.grid.nx * p.grid.ny / 1000).toFixed(1)}k 单元`;
  }
  function table(p: PoolConfig) {
    const rows = p.bedProfile.map((pt, i) =>
      h('tr', {},
        h('td', {}, String(i)),
        h('td', {}, numInput(pt.x, (v) => editPoint(i, { x: clamp(v, 0, p.length) }), { min: 0, max: p.length, step: 0.5 })),
        h('td', {}, numInput(pt.bed, (v) => editPoint(i, { bed: clamp(v, -p.nominalDepth - 1, 0.5) }), { step: 0.05 })),
        h('td', {}, btn('删除', () => {
          if (p.bedProfile.length <= 2) return toast('至少保留 2 个控制点', 'err');
          update({ bedProfile: p.bedProfile.filter((_, k) => k !== i) });
        }, 'danger')),
      ),
    );
    return h('table', { class: 'table' }, h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'x (m)'), h('th', {}, 'bed (m)'), h('th', {}, ''))), h('tbody', {}, ...rows));
  }
  function editPoint(i: number, patch: Partial<BedProfilePoint>) {
    const pts = p0().bedProfile.map((pt, k) => (k === i ? { ...pt, ...patch } : pt)).sort((a, b) => a.x - b.x);
    update({ bedProfile: pts });
  }
  function p0() {
    return appStore.value.pool;
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function drawPlan(canvas: HTMLCanvasElement, pool: PoolConfig) {
  const ctx = prep(canvas);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const pad = 28;
  const sx = (W - 2 * pad) / pool.length;
  const sy = (H - 2 * pad) / pool.width;
  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = 2;
  ctx.strokeRect(pad, pad, pool.length * sx, pool.width * sy);
  // 网格刻度
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= pool.length; x += 4) {
    ctx.beginPath();
    ctx.moveTo(pad + x * sx, pad);
    ctx.lineTo(pad + x * sx, H - pad);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = '11px system-ui';
  ctx.fillText(`L=${pool.length}m  W=${pool.width}m`, pad, pad - 10);
  // 造浪端标记
  ctx.fillStyle = 'rgba(251,146,60,0.5)';
  ctx.fillRect(pad - 4, pad, 5, pool.width * sy);
  ctx.fillStyle = '#fdba74';
  ctx.fillText('造浪端', pad + 4, pad + 14);
}

function drawSection(canvas: HTMLCanvasElement, pool: PoolConfig) {
  const ctx = prep(canvas);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const pad = 30;
  const zMin = Math.min(...pool.bedProfile.map((p) => p.bed)) - 0.2;
  const zMax = pool.wallFreeboard;
  const sx = (W - 2 * pad) / pool.length;
  const sz = (H - 2 * pad) / (zMax - zMin);
  const z2y = (z: number) => pad + (zMax - z) * sz;
  // 静水面
  ctx.strokeStyle = 'rgba(125,211,252,0.7)';
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pad, z2y(0));
  ctx.lineTo(W - pad, z2y(0));
  ctx.stroke();
  ctx.setLineDash([]);
  // 底坡
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  pool.bedProfile.forEach((p, i) => {
    const x = pad + p.x * sx;
    const y = z2y(p.bed);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  // 填充底床
  ctx.lineTo(pad + pool.length * sx, H - pad);
  ctx.lineTo(pad, H - pad);
  ctx.closePath();
  ctx.fillStyle = 'rgba(245,158,11,0.18)';
  ctx.fill();
  // 控制点
  ctx.fillStyle = '#fbbf24';
  for (const p of pool.bedProfile) {
    ctx.beginPath();
    ctx.arc(pad + p.x * sx, z2y(p.bed), 4, 0, Math.PI * 2);
    ctx.fill();
  }
  // 末端水深标注
  const endH = -bedAt(pool, pool.length);
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '11px system-ui';
  ctx.fillText(`末端水深 ${endH.toFixed(2)}m`, W - 130, H - 10);
  ctx.fillText('静水面 z=0', W - 80, z2y(0) - 6);
}

function prep(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth * dpr;
  const h = canvas.clientHeight * dpr;
  if (canvas.width !== w) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  return ctx;
}
