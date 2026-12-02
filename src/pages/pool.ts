// 池体页面：池体平面与底坡按图纸建模、参数录入、示意图、保存
import { h, toast } from '../ui/dom';
import { store, bus } from '../state/store';
import { DEFAULT_POOL } from '../core/defaults';
import type { PoolConfig, ProfilePoint } from '../core/types';

function clonePool(p: PoolConfig): PoolConfig {
  return { ...p, profile: p.profile.map((q) => ({ ...q })) };
}

/** 底坡剖面分段线性插值水深 */
export function profileDepth(pool: PoolConfig, x: number): number {
  const p = pool.profile;
  if (p.length === 0) return 1.5;
  if (x <= p[0].x) return p[0].depth;
  const last = p[p.length - 1];
  if (x >= last.x) return last.depth;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i]; const b = p[i + 1];
    if (x >= a.x && x <= b.x) {
      const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
      return a.depth + (b.depth - a.depth) * t;
    }
  }
  return last.depth;
}

/** 池体平面示意图（俯视）SVG */
export function poolPlanSVG(pool: PoolConfig, boardCount: number): string {
  const W = 1000; const H = 540;
  const m = 70;
  const pw = W - m * 2; const ph = H - m * 2 - 30;
  const sx = pw / pool.length; const sz = ph / pool.width;
  const X = (x: number) => m + x * sx;
  const Z = (z: number) => 40 + z * sz;
  const bw = pool.width / boardCount;
  let boards = '';
  for (let b = 0; b < boardCount; b++) {
    const z0 = Z(b * bw); const z1 = Z((b + 1) * bw);
    boards += `<rect x="${X(0) - 14}" y="${z0 + 1}" width="14" height="${Math.max(2, z1 - z0 - 2)}" rx="2" fill="${b % 4 === 0 ? '#22d3ee' : '#7d93a8'}"/>`;
  }
  const [bz0, bz1] = [12, 22];
  return `
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="池体平面图">
    <defs>
      <linearGradient id="waterPlan" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#0b3b5c"/><stop offset="55%" stop-color="#0e5a7a"/><stop offset="100%" stop-color="#2a8fa8"/>
      </linearGradient>
    </defs>
    <rect x="${X(0)}" y="${Z(0)}" width="${pw}" height="${ph}" rx="6" fill="url(#waterPlan)" stroke="#3a557f" stroke-width="3"/>
    <rect x="${X(bz0)}" y="${Z(0)}" width="${X(bz1) - X(bz0)}" height="${ph}" fill="#fbbf24" opacity="0.10"/>
    <text x="${X((bz0 + bz1) / 2)}" y="${Z(0) + 22}" fill="#fcd34d" font-size="15" text-anchor="middle" font-weight="700">设计破碎/消浪区 ${bz0}–${bz1}m</text>
    <line x1="${X(pool.measureX)}" y1="${Z(0)}" x2="${X(pool.measureX)}" y2="${Z(pool.width)}" stroke="#22d3ee" stroke-width="2.5" stroke-dasharray="8 6"/>
    <text x="${X(pool.measureX) + 6}" y="${Z(0) + 16}" fill="#67e8f9" font-size="14" font-weight="700">测量门 x=${pool.measureX}m</text>
    ${boards}
    <text x="${X(0) - 14}" y="${Z(pool.width) + 26}" fill="#9db0cc" font-size="14" text-anchor="middle">32 板造浪机</text>
    <text x="${X(pool.length)}" y="${Z(pool.width) + 26}" fill="#9db0cc" font-size="14" text-anchor="middle">远端池壁/滩</text>
    <line x1="${X(0)}" y1="${H - 46}" x2="${X(pool.length)}" y2="${H - 46}" stroke="#6b7f9e" stroke-width="1.5"/>
    <line x1="${X(0)}" y1="${H - 52}" x2="${X(0)}" y2="${H - 40}" stroke="#6b7f9e" stroke-width="1.5"/>
    <line x1="${X(pool.length)}" y1="${H - 52}" x2="${X(pool.length)}" y2="${H - 40}" stroke="#6b7f9e" stroke-width="1.5"/>
    <text x="${X(pool.length / 2)}" y="${H - 24}" fill="#cdd9ec" font-size="16" text-anchor="middle" font-weight="700">池长 L = ${pool.length} m（波浪传播方向）</text>
    <line x1="${W - 40}" y1="${Z(0)}" x2="${W - 40}" y2="${Z(pool.width)}" stroke="#6b7f9e" stroke-width="1.5"/>
    <text x="${W - 26}" y="${Z(pool.width / 2)}" fill="#cdd9ec" font-size="16" text-anchor="middle" transform="rotate(90 ${W - 26} ${Z(pool.width / 2)})" font-weight="700">池宽 W = ${pool.width} m</text>
  </svg>`;
}

/** 底坡剖面图 SVG */
export function poolSectionSVG(pool: PoolConfig): string {
  const W = 1000; const H = 380;
  const mL = 70; const mR = 40; const mT = 30; const mB = 60;
  const pw = W - mL - mR; const ph = H - mT - mB;
  const maxD = Math.max(...pool.profile.map((p) => p.depth), 2);
  const yForDepth = (d: number) => mT + (d / (maxD + 0.5)) * ph; // 水深越大 y 越下
  const xForX = (x: number) => mL + (x / pool.length) * pw;
  const swlY = mT; // 静水面 y=0（图顶部基准）
  // 池底折线
  const bottomPts = pool.profile.map((p) => `${xForX(p.x)},${yForDepth(p.depth)}`).join(' ');
  const bottomPath = `M ${xForX(pool.profile[0].x)} ${yForDepth(pool.profile[0].depth)} ` +
    pool.profile.slice(1).map((p) => `L ${xForX(p.x)} ${yForDepth(p.depth)}`).join(' ');
  const areaPath = `${bottomPath} L ${xForX(pool.profile[pool.profile.length - 1].x)} ${H - mB + 10} L ${xForX(pool.profile[0].x)} ${H - mB + 10} Z`;
  // 水体区域（SWL 到池底）
  const waterPath = `M ${xForX(0)} ${swlY} L ${xForX(pool.length)} ${swlY} L ` +
    pool.profile.slice().reverse().map((p) => `${xForX(p.x)} ${yForDepth(p.depth)}`).join(' L ') + ' Z';
  const [bz0, bz1] = [12, 22];
  return `
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="底坡剖面图">
    <defs>
      <linearGradient id="waterSec" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#1d7fa8" stop-opacity="0.85"/><stop offset="100%" stop-color="#0b3b5c" stop-opacity="0.9"/>
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="${W}" height="${H}" fill="#0a1626"/>
    <path d="${areaPath}" fill="#8a7350" opacity="0.85"/>
    <path d="${waterPath}" fill="url(#waterSec)"/>
    <rect x="${xForX(bz0)}" y="${swlY}" width="${xForX(bz1) - xForX(bz0)}" height="${ph}" fill="#fbbf24" opacity="0.10"/>
    <line x1="${xForX(0)}" y1="${swlY}" x2="${xForX(pool.length)}" y2="${swlY}" stroke="#7dd3fc" stroke-width="2"/>
    <text x="${xForX(pool.length) - 8}" y="${swlY - 8}" fill="#7dd3fc" font-size="14" text-anchor="end">静水面 SWL (0m)</text>
    <path d="${bottomPath}" fill="none" stroke="#e7d3a8" stroke-width="3"/>
    <polyline points="${bottomPts}" fill="none" stroke="none"/>
    ${pool.profile.map((p) => `
      <circle cx="${xForX(p.x)}" cy="${yForDepth(p.depth)}" r="4.5" fill="#fbbf24" stroke="#111d31" stroke-width="2"/>
      <text x="${xForX(p.x)}" y="${yForDepth(p.depth) + 20}" fill="#e7d3a8" font-size="12.5" text-anchor="middle">${p.depth.toFixed(2)}m</text>
    `).join('')}
    <line x1="${xForX(pool.measureX)}" y1="${swlY - 6}" x2="${xForX(pool.measureX)}" y2="${yForDepth(profileDepth(pool, pool.measureX)) + 6}" stroke="#22d3ee" stroke-width="2" stroke-dasharray="7 5"/>
    <text x="${xForX(pool.measureX) + 6}" y="${swlY + 18}" fill="#67e8f9" font-size="13" font-weight="700">测量门</text>
    <text x="${xForX((bz0 + bz1) / 2)}" y="${swlY + 18}" fill="#fcd34d" font-size="13" text-anchor="middle" font-weight="700">破碎消浪坡</text>
    <line x1="${mfor()} " y1="${H - mB + 20}" x2="${W - mR}" y2="${H - mB + 20}" stroke="#6b7f9e"/>
    <text x="${W / 2}" y="${H - 22}" fill="#cdd9ec" font-size="15" text-anchor="middle" font-weight="700">底坡剖面（按图纸 A-01）：深水平台 → 缓坡 → 破碎滩 → 远端浅水</text>
  </svg>`;
  function mfor(): number { return mL; }
}

export function renderPoolPage(container: HTMLElement): () => void {
  let draft = clonePool(store.state.pool);
  const machine = store.state.machine;

  const planBox = h('div', { class: 'diagram' });
  const sectionBox = h('div', { class: 'diagram' });
  const profileTableHost = h('div');

  const renderDiagrams = (): void => {
    planBox.innerHTML = poolPlanSVG(draft, store.state.machine.boardCount);
    sectionBox.innerHTML = poolSectionSVG(draft);
  };

  const numField = (label: string, key: keyof PoolConfig, step: number, min: number, max: number, unit: string) => {
    const input = h('input', {
      type: 'number', step: String(step), min: String(min), max: String(max),
      value: String(draft[key] as number),
      events: {
        input: () => {
          const v = Number((input as HTMLInputElement).value);
          if (Number.isFinite(v)) (draft[key] as number) = v;
          renderDiagrams();
        },
      },
    }) as HTMLInputElement;
    return h('div', { class: 'field' }, h('label', null, label, h('span', { class: 'unit' }, unit)), input);
  };

  const nameInput = h('input', { type: 'text', value: draft.name, events: { input: () => { draft.name = (nameInput as HTMLInputElement).value; } } }) as HTMLInputElement;

  const ppmSelect = h('select', {
    events: { change: () => { draft.cellsPerMeter = Number((ppmSelect as HTMLSelectElement).value); renderDiagrams(); } },
  },
    [2, 3, 4, 5, 6].map((n) => h('option', { value: String(n), selected: draft.cellsPerMeter === n ? 'selected' : undefined }, `${n} 格/m（${(1 / n).toFixed(2)}m）`)),
  ) as HTMLSelectElement;

  const renderProfileTable = (): void => {
    profileTableHost.innerHTML = '';
    const rows = draft.profile.map((p, idx) => {
      const xIn = h('input', { type: 'number', step: '0.1', min: '0', max: String(draft.length), value: String(p.x),
        events: { input: () => { p.x = Number((xIn as HTMLInputElement).value) || 0; renderDiagrams(); } } }) as HTMLInputElement;
      const dIn = h('input', { type: 'number', step: '0.05', min: '0.05', max: '4', value: String(p.depth),
        events: { input: () => { p.depth = Number((dIn as HTMLInputElement).value) || 0.1; renderDiagrams(); } } }) as HTMLInputElement;
      const del = h('button', { class: 'btn tiny danger', events: { click: () => { draft.profile.splice(idx, 1); renderProfileTable(); renderDiagrams(); } } }, '删除');
      return h('tr', null,
        h('td', { class: 'num' }, String(idx + 1)),
        h('td', null, xIn),
        h('td', null, dIn),
        h('td', null, del),
      );
    });
    const table = h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
      h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, '距推板 x (m)'), h('th', null, '水深 (m)'), h('th', null, ''))),
      h('tbody', null, ...rows),
    ));
    const addBtn = h('button', { class: 'btn sm', events: { click: () => {
      const last = draft.profile[draft.profile.length - 1] ?? { x: 0, depth: 1 };
      draft.profile.push({ x: Math.min(draft.length, last.x + 2), depth: Math.max(0.1, last.depth - 0.2) });
      draft.profile.sort((a, b) => a.x - b.x);
      renderProfileTable(); renderDiagrams();
    } } }, '＋ 添加坡折点');
    profileTableHost.append(table, h('div', { style: { marginTop: '10px' } }, addBtn));
  };

  const save = async (): Promise<void> => {
    draft.profile.sort((a, b) => a.x - b.x);
    if (draft.profile.length < 2) { toast('底坡至少需要 2 个剖面点', 'error'); return; }
    for (let i = 1; i < draft.profile.length; i++) {
      if (draft.profile[i].x <= draft.profile[i - 1].x) { toast('剖面点 x 必须严格递增', 'error'); return; }
    }
    if (draft.measureX <= 0 || draft.measureX >= draft.length) { toast('测量门位置需在池长范围内', 'error'); return; }
    await store.savePool(clonePool(draft));
    toast('池体图纸已保存到 IndexedDB', 'ok');
    bus.emit('pool-saved');
  };

  const reset = (): void => {
    draft = clonePool(DEFAULT_POOL);
    nameInput.value = draft.name;
    ppmSelect.value = String(draft.cellsPerMeter);
    renderProfileTable(); renderDiagrams();
    toast('已恢复出厂图纸 P-32', 'info');
  };

  container.appendChild(
    h('div', { class: 'page' },
      h('div', { class: 'page-head' },
        h('div', { class: 'page-title' },
          h('h1', null, '🏊 池体建模'),
          h('p', null, '按图纸录入池体平面尺寸与底坡剖面；引擎据此生成变水深传播、浅化与破碎。测试池为 24×12m、32 块推板。'),
        ),
        h('div', { class: 'page-actions' },
          h('button', { class: 'btn ghost', events: { click: reset } }, '恢复出厂图纸'),
          h('button', { class: 'btn primary', events: { click: () => void save() } }, '💾 保存池体'),
        ),
      ),
      h('div', { class: 'grid grid-main-side' },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' } },
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '池体平面（俯视）'), h('span', { class: 'sub' }, `推板 ${machine.boardCount} 块 · 板宽 ${(draft.width / machine.boardCount).toFixed(3)}m`)),
            planBox,
            h('div', { class: 'diagram-caption' }, '青色虚线为浪高/周期自动测量门；琥珀色带为设计破碎消浪区；左侧刻度为 32 块推板位置。'),
          ),
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '底坡剖面（按图纸）')),
            sectionBox,
          ),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' } },
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '尺寸与网格')),
            h('div', { class: 'form-grid' },
              h('div', { class: 'field' }, h('label', null, '池体名称'), nameInput),
              numField('池长 L（传播方向）', 'length', 0.5, 10, 80, 'm'),
              numField('池宽 W（推板排列）', 'width', 0.5, 6, 40, 'm'),
              numField('测量门位置 x', 'measureX', 0.5, 0.5, 30, 'm'),
              h('div', { class: 'field' }, h('label', null, '仿真网格精度'), ppmSelect),
              h('div', { class: 'field' }, h('label', null, '单块推板宽度'),
                h('input', { type: 'text', value: `${(draft.width / store.state.machine.boardCount).toFixed(3)} m（=W/板数）`, disabled: true })),
            ),
            h('p', { class: 'hint' }, '网格越细精度越高、开销越大；默认 4 格/m（dx=dz=0.25m）在 32 板测试池上单帧物理 <1ms。'),
          ),
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '底坡折线点'), h('span', { class: 'sub' }, 'x 递增')),
            profileTableHost,
          ),
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '图纸要点')),
            h('dl', { class: 'kv-list' },
              h('dt', null, '深水平台'), h('dd', null, 'x 0–8m · 水深 1.70m'),
              h('dt', null, '缓坡段'), h('dd', null, 'x 8–17m · 1.70→0.62m'),
              h('dt', null, '破碎滩'), h('dd', null, 'x 17–20m · 0.62→0.30m'),
              h('dt', null, '远端浅水'), h('dd', null, 'x 20–24m · 0.30→0.12m'),
            ),
          ),
        ),
      ),
    ),
  );

  renderProfileTable();
  renderDiagrams();

  const offConfig = bus.on('config-changed', () => {
    // 机组板数变化时刷新板宽提示（简单重渲染页面由路由负责，这里仅更新示意图）
    renderDiagrams();
  });
  return () => offConfig();
}
