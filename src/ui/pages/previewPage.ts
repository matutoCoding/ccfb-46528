import { activeProgram, appStore } from '../appState';
import { badge, btn, card, clear, h, lineChart, selectInput, toast } from '../dom';
import { getEngine } from '../../engine/engineFactory';
import type { SimulationEngine } from '../../engine/appEngine';
import type { CameraMode } from '../../engine/renderer';
import { mccowanBreakingDepth } from '../../core/waveTheory';
import { restDepthAt } from '../../core/geometry';

/** 水面预演:WebGPU 三维场景 + 实时测量面板 */
export function renderPreviewPage(root: HTMLElement) {
  const s = appStore.value;
  const prog = activeProgram();
  clear(root);

  const canvas = h('canvas', { class: 'gpu-canvas' }) as HTMLCanvasElement;
  const fpsEl = h('span', { class: 'badge badge-info' }, 'FPS --');
  const timeEl = h('span', { class: 'badge' }, 't=0.0s');
  const measureEl = h('div', { class: 'measure-grid' });
  const breakEl = h('div', { class: 'measure-grid' });
  const chartCanvas = h('canvas', { class: 'measure-chart' }) as HTMLCanvasElement;
  const status = h('div', { class: 'gpu-status muted' }, '正在初始化 WebGPU…');

  const playBtn = btn('▶ 播放', () => void toggle(), 'primary');
  const resetBtn = btn('⟲ 复位', () => engine?.reset());
  const camSel = selectInput<CameraMode>('orbit', [['orbit', '环绕视角'], ['surfer', '冲浪者跟随'], ['top', '俯视全场']], (v) => engine?.setCameraMode(v));

  const gaugeSel = selectInput(
    String(0),
    s.gauges.map((g, i) => [String(i), `浪高仪 ${i + 1} (x=${g.x}m)`] as [string, string]),
    () => undefined,
  );

  root.append(
    h('div', { class: 'page-head' }, h('h2', {}, '水面预演'), h('div', { class: 'head-actions' }, timeEl, fpsEl, badge(prog ? prog.name : '未选择程序', 'info'))),
    h('div', { class: 'preview-grid' },
      h('div', { class: 'preview-stage' },
        canvas,
        status,
        h('div', { class: 'stage-controls' }, playBtn, resetBtn, h('span', { class: 'ctl-label' }, '视角'), camSel, h('span', { class: 'ctl-label' }, '监测'), gaugeSel),
        h('div', { class: 'drag-hint muted' }, '环绕模式下鼠标拖动旋转 · 滚轮缩放'),
      ),
      h('div', { class: 'stack side-panel' },
        card('实时浪参数(零点跨阈法)', measureEl),
        card('破碎探测', breakEl),
        card('浪高仪时序', chartCanvas),
      ),
    ),
  );

  let engine: SimulationEngine | null = null;
  let chartTimer = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging || !engine) return;
    engine.orbit((e.clientX - lastX) * 0.01, (e.clientY - lastY) * 0.01, 0);
    lastX = e.clientX;
    lastY = e.clientY;
  });
  canvas.addEventListener('pointerup', () => (dragging = false));
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    engine?.orbit(0, 0, e.deltaY * 0.05);
  }, { passive: false });

  async function toggle() {
    if (!engine) return;
    if (engine.isRunning) {
      engine.pause();
      playBtn.textContent = '▶ 播放';
    } else {
      engine.play();
      playBtn.textContent = '⏸ 暂停';
    }
  }

  async function boot() {
    try {
      engine = await getEngine(canvas, s.pool, s.machine);
      engine.setGauges(s.gauges);
      if (prog) engine.loadProgram(prog);
      engine.onStatsUpdate((st) => {
        fpsEl.textContent = `FPS ${st.fps.toFixed(0)}`;
        fpsEl.className = `badge ${st.fps >= 45 ? 'badge-ok' : 'badge-danger'}`;
        timeEl.textContent = `t=${engine?.simTime.toFixed(1) ?? 0}s`;
      });
      engine.renderer.render(engine.simulator, null, { showGauges: true, showBed: true });
      status.remove();
      chartTimer = window.setInterval(refreshMeasure, 700);
      toast('WebGPU 初始化完成,网格 ' + `${s.pool.grid.nx}×${s.pool.grid.ny}`);
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : String(err);
      status.className = 'gpu-status err';
    }
  }

  function refreshMeasure() {
    if (!engine) return;
    const metric = (k: string, v: string) =>
      h('div', { class: 'kv-row' }, h('span', { class: 'kv-k' }, k), h('span', { class: 'kv-v' }, v));
    const gi = Number(gaugeSel.value);
    const m = engine.measureGauge(gi, 30);
    const gauge = s.gauges[gi];
    const hLocal = gauge ? restDepthAt(s.pool, gauge.x) : 0;
    measureEl.replaceChildren(
      m ? metric('平均浪高', `${m.meanWaveHeight.toFixed(3)} m`) : metric('平均浪高', '采样中…'),
      m ? metric('显著波高 H1/3', `${m.significantWaveHeight.toFixed(3)} m`) : metric('显著波高 H1/3', '--'),
      m ? metric('最大浪高', `${m.maxWaveHeight.toFixed(3)} m`) : metric('最大浪高', '--'),
      m ? metric('平均周期', `${m.meanPeriod.toFixed(2)} s`) : metric('平均周期', '--'),
      m ? metric('波浪个数', String(m.waveCount)) : metric('波浪个数', '--'),
      metric('当地水深', `${hLocal.toFixed(2)} m`),
    );
    const bp = engine.breakPoint();
    breakEl.replaceChildren(
      bp.x === null ? metric('破碎位置', '未探测到') : metric('破碎位置 x', `${bp.x.toFixed(2)} m`),
      bp.y === null ? metric('横向位置 y', '--') : metric('横向位置 y', `${bp.y.toFixed(2)} m`),
      bp.waterDepth === null ? metric('破碎水深', '--') : metric('破碎水深 d', `${bp.waterDepth.toFixed(2)} m`),
      bp.waveHeight === null ? metric('破碎波高', '--') : metric('破碎波高 H', `${bp.waveHeight.toFixed(2)} m`),
      bp.waterDepth ? metric('McCowan 参考水深', `${mccowanBreakingDepth(bp.waveHeight ?? 0).toFixed(2)} m`) : metric('McCowan 参考水深', '--'),
      metric('浪峰位置', engine.crest ? `(${engine.crest.crestX.toFixed(1)}, ${engine.crest.crestY.toFixed(1)})` : '--'),
    );
    const rec = engine.getRecorder(gi);
    if (rec) lineChart(chartCanvas, [{ label: 'eta', color: '#38bdf8', data: rec.recent(30) }], rec.dt);
  }

  void boot();

  return () => {
    clearInterval(chartTimer);
    engine?.pause();
  };
}
