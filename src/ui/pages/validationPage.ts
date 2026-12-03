import { appStore } from '../appState';
import { badge, btn, card, clear, h } from '../dom';
import { getEngine } from '../../engine/engineFactory';
import { buildRegularWaveTracks } from '../../core/timeline';
import { pistonTransfer, wavelength } from '../../core/waveTheory';
import { restDepthAt } from '../../core/geometry';
import type { PoolConfig, WaveProgram } from '../../core/types';

interface ValidationCase {
  name: string;
  H: number;
  T: number;
}

const CASES: ValidationCase[] = [
  { name: '小浪 H=0.3m', H: 0.3, T: 4 },
  { name: '中浪 H=0.4m', H: 0.4, T: 4 },
  { name: '长周期 H=0.5m', H: 0.5, T: 6 },
  { name: '大浪 H=0.6m', H: 0.6, T: 5 },
];

/**
 * 理论校核台:
 * 用活塞传递函数设计纯规则波,跑到稳态后用零点跨阈法实测,
 * 逐工况给出 实测/理论 偏差,验证 10% 误差指标。
 */
export function renderValidationPage(root: HTMLElement) {
  const s = appStore.value;
  clear(root);
  const host = h('div', { class: 'stack' });
  root.append(
    h('div', { class: 'page-head' }, h('h2', {}, '理论校核台'), badge('浪高测量误差 ≤10% 验证', 'ok')),
    h('p', { class: 'muted' }, `网格 ${s.pool.grid.nx}×${s.pool.grid.ny},测波点取深水平直区 x=8m、x=10m 两只浪高仪;每工况跑 45s,取后 25s 稳态窗口统计`),
    btn('▶ 运行全部工况(约 1 分钟)', runAll, 'primary'),
    host,
  );

  async function runAll() {
    const canvas = document.createElement('canvas');
    canvas.className = 'hidden-canvas';
    document.body.append(canvas);
    const { pool: userPool, machine } = appStore.value;
    // 理论校核在深水平底区进行(活塞传递函数的适用前提);
    // 复用当前池尺寸与网格,但底床统一为造浪端等深平底,排除岸坡反射干扰
    const h0 = restDepthAt(userPool, 2);
    const pool: PoolConfig = {
      ...userPool,
      bedProfile: [
        { x: 0, bed: -h0 },
        { x: userPool.length, bed: -h0 },
      ],
      spongeLength: 0,
    };
    const engine = await getEngine(canvas, pool, machine);
    engine.setGauges([
      { id: 'v1', x: 8, y: pool.width / 2 },
      { id: 'v2', x: 10, y: pool.width / 2 },
    ]);
    const rows: (ValidationCase & { measured: number; period: number; err: number; stroke: number; lambda: number })[] = [];

    for (const c of CASES) {
      host.replaceChildren(card('运行中…', h('p', {}, c.name)));
      const prog: WaveProgram = {
        id: `val_${c.H}_${c.T}`,
        name: c.name,
        level: 'intermediate',
        duration: 45,
        targetWaveHeight: c.H,
        targetPeriod: c.T,
        tracks: buildRegularWaveTracks(pool, machine, { period: c.T, targetHeight: c.H, duration: 45, rampCycles: 2 }),
        notes: '',
        createdAt: 0,
        updatedAt: 0,
      };
      engine.loadProgram(prog);
      engine.play();
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (engine.simTime >= 45) {
            clearInterval(timer);
            resolve();
          }
        }, 200);
      });
      engine.pause();
      const m = engine.measureGauge(0, 25);
      const measured = m?.meanWaveHeight ?? 0;
      rows.push({
        ...c,
        measured,
        period: m?.meanPeriod ?? 0,
        err: Math.abs(measured - c.H) / c.H,
        stroke: c.H / pistonTransfer(c.T, h0),
        lambda: wavelength(c.T, h0),
      });
      renderTable(rows, h0);
    }
    canvas.remove();
    const pass = rows.every((r) => r.err <= 0.1);
    host.prepend(card('总结论', badge(pass ? '全部工况误差 ≤10%,指标达成' : '存在工况超差,请检查网格/参数', pass ? 'ok' : 'danger')));
  }

  function renderTable(rows: ValidationCase[], h0: number) {
    const detail = rows as (ValidationCase & { measured: number; period: number; err: number; stroke: number; lambda: number })[];
    host.replaceChildren(
      card(
        '校核结果',
        h('div', { class: 'table-wrap' },
          h('table', { class: 'table' },
            h('thead', {}, h('tr', {},
              h('th', {}, '工况'), h('th', {}, '理论 H (m)'), h('th', {}, '实测 H (m)'),
              h('th', {}, '浪高误差'), h('th', {}, '理论 T (s)'), h('th', {}, '实测 T (s)'),
              h('th', {}, '行程 (m)'), h('th', {}, '波长 (m)'), h('th', {}, '判定'),
            )),
            h('tbody', {}, ...detail.map((r) =>
              h('tr', { class: r.err <= 0.1 ? '' : 'row-danger' },
                h('td', {}, r.name),
                h('td', {}, r.H.toFixed(3)),
                h('td', {}, r.measured.toFixed(3)),
                h('td', { class: r.err <= 0.1 ? 'cell-ok' : 'cell-danger' }, `${(r.err * 100).toFixed(1)}%`),
                h('td', {}, r.T.toFixed(2)),
                h('td', {}, r.period.toFixed(2)),
                h('td', {}, r.stroke.toFixed(3)),
                h('td', {}, r.lambda.toFixed(1)),
                h('td', {}, badge(r.err <= 0.1 ? '合格' : '超差', r.err <= 0.1 ? 'ok' : 'danger')),
              ),
            )),
          ),
        ),
        h('p', { class: 'muted small' }, `造浪端水深 ${h0.toFixed(2)}m;实测为稳态窗口内零点上跨逐波均值`),
      ),
    );
  }
}
