// 水面预演页面：WebGPU/Canvas2D 舞台 + 传输/相机控制 + 实时自动测量面板 + 边缘报警
import { h, pct, fmt, toast } from '../ui/dom';
import { store, bus } from '../state/store';
import { PreviewController, type CameraMode } from '../render/previewController';
import type { WaveMetrics, WaveProgram } from '../core/types';

export let activePreview: PreviewController | null = null;

export function renderPreviewPage(container: HTMLElement): () => void {
  const initial: WaveProgram | undefined = store.getProgram() ?? store.state.programs[0];
  if (!initial) {
    container.appendChild(h('div', { class: 'page' }, h('div', { class: 'card' }, '暂无浪型程序，请先在「浪型编排」创建或等待出厂数据播种。')));
    return () => {};
  }
  let currentProgram = initial;

  // ---------- HUD / 面板节点 ----------
  const fpsBadge = h('span', { class: 'badge fps' }, '-- FPS');
  const kindBadge = h('span', { class: 'badge' }, h('span', { class: 'dot' }), '渲染初始化…');
  const timeLabel = h('span', { class: 'time-readout' }, '0.0s');
  const stageAlarm = h('div', { class: 'stage-alarm' }, '⚠ 池边反射浪超限');
  const loading = h('div', { class: 'stage-loading' }, '正在初始化 WebGPU 水面…');
  const canvas = h('canvas', { attrs: { 'aria-label': '造浪池水面预演画布' } }) as HTMLCanvasElement;

  const timeSlider = h('input', { class: 'time-slider', type: 'range', min: '0', max: String(currentProgram.duration + 14), step: '0.1', value: '0' }) as HTMLInputElement;
  let scrubbing = false;

  const playBtn = h('button', { class: 'btn primary', id: 'play-btn' }, '⏸ 暂停');
  const resetBtn = h('button', { class: 'btn', events: { click: () => { ctrl?.reset(); syncPlayBtn(true); } } }, '↺ 复位');
  const speedSelect = h('select', { events: { change: () => ctrl?.setSpeed(Number((speedSelect as HTMLSelectElement).value)) } },
    [0.5, 1, 1.5, 2].map((s) => h('option', { value: String(s), selected: s === 1 ? 'selected' : undefined }, `${s}× 速度`)));
  const gaugeChk = h('input', { type: 'checkbox', checked: true, events: { change: () => ctrl?.setShowGauges((gaugeChk as HTMLInputElement).checked) } }) as HTMLInputElement;

  const camButtons: Record<CameraMode, HTMLButtonElement> = {} as Record<CameraMode, HTMLButtonElement>;
  const camDefs: [CameraMode, string][] = [['orbit', '🎥 轨道视角'], ['top', '🗺 俯瞰'], ['surfer', '🏄 冲浪者视角']];

  // 测量面板
  const hMeasured = h('div', { class: 'm-value', id: 'm-h' }, '—');
  const hSet = h('span', { class: 'mono', id: 'm-hset' }, currentProgram.targetHeight.toFixed(2));
  const errSpan = h('span', { id: 'm-err', style: { fontWeight: '700' } }, '—');
  const hCard = h('div', { class: 'metric accent', id: 'm-h-card' },
    h('div', { class: 'm-label' }, '浪高实测（测量门中心线）'), hMeasured,
    h('div', { class: 'm-sub' }, '设定 ', hSet, ' m · 误差 ', errSpan));
  const periodVal = h('div', { class: 'm-value' }, '—');
  const periodSub = h('div', { class: 'm-sub' }, `设定 ${currentProgram.targetPeriod.toFixed(1)} s`);
  const waveVal = h('div', { class: 'm-value' }, '—');
  const breakVal = h('div', { class: 'm-value' }, '—');
  const breakSub = h('div', { class: 'm-sub' }, '自动识别破碎起始位置');
  const edgeFar = h('div', { class: 'm-value', style: { fontSize: '19px' } }, '—');
  const edgeLeft = h('div', { class: 'm-value', style: { fontSize: '19px' } }, '—');
  const edgeRight = h('div', { class: 'm-value', style: { fontSize: '19px' } }, '—');
  const alarmBanner = h('div', { class: 'alarm-banner ok', id: 'alarm-banner' }, '✓ 池边浪高在安全阈值内');

  const progSelect = h('select', { events: { change: () => onPickProgram((progSelect as HTMLSelectElement).value) } },
    store.state.programs.map((p) => h('option', { value: p.id, selected: p.id === currentProgram.id ? 'selected' : undefined },
      `[${p.level === 'beginner' ? '初级' : p.level === 'intermediate' ? '中级' : '高级'}] ${p.name}`))) as HTMLSelectElement;

  let ctrl: PreviewController | null = null;

  function syncPlayBtn(playing: boolean): void {
    playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
  }

  function updateMetrics(m: WaveMetrics, fps: number, t: number): void {
    fpsBadge.textContent = `${fps.toFixed(0)} FPS`;
    fpsBadge.classList.toggle('low', fps < 45);
    timeLabel.textContent = `${t.toFixed(1)}s / ${ctrl?.getDuration().toFixed(0) ?? currentProgram.duration + 14}s`;
    if (!scrubbing) timeSlider.value = String(Math.min(t, Number(timeSlider.max)));

    hMeasured.textContent = m.height > 0 ? m.height.toFixed(2) : '—';
    errSpan.textContent = pct(m.heightErrorPct);
    errSpan.style.color = Math.abs(m.heightErrorPct) <= store.state.safety.accuracyTolerance * 100 ? 'var(--ok)' : 'var(--fail)';
    hCard.classList.toggle('good', m.height > 0 && Math.abs(m.heightErrorPct) <= store.state.safety.accuracyTolerance * 100);
    hCard.classList.toggle('bad', m.height > 0 && Math.abs(m.heightErrorPct) > store.state.safety.accuracyTolerance * 100);

    periodVal.textContent = m.period > 0 ? `${m.period.toFixed(2)} s` : '—';
    waveVal.textContent = String(m.waveCount);
    breakVal.textContent = m.breakX !== null ? `${m.breakX.toFixed(1)} m` : '未检出';
    breakSub.textContent = m.breakDepth !== null ? `破碎处水深约 ${m.breakDepth.toFixed(2)} m` : '波列经过坡滩后自动标记';
    edgeFar.textContent = m.edgeHeights.far.toFixed(2);
    edgeLeft.textContent = m.edgeHeights.left.toFixed(2);
    edgeRight.textContent = m.edgeHeights.right.toFixed(2);

    const edgeMax = Math.max(m.edgeHeights.far, m.edgeHeights.left, m.edgeHeights.right);
    const limit = store.state.safety.edgeHeightLimit;
    const alarm = m.edgeAlarm || edgeMax > limit;
    stageAlarm.classList.toggle('show', alarm && m.waveCount > 0);
    alarmBanner.className = `alarm-banner ${alarm ? 'fail show' : 'ok show'}`;
    alarmBanner.textContent = alarm
      ? `⚠ 池边反射/边缘浪高 ${edgeMax.toFixed(2)}m 超过阈值 ${limit.toFixed(2)}m，安全检查不通过，禁止开课`
      : `✓ 池边浪高 ${edgeMax.toFixed(2)}m ≤ 阈值 ${limit.toFixed(2)}m，反射在安全范围`;

    bus.emit('preview-hud', { fps, kind: ctrl?.getRendererKind() ?? null });
  }

  function onPickProgram(id: string): void {
    const p = store.getProgram(id);
    if (!p || !ctrl) return;
    currentProgram = p;
    store.setCurrentProgram(id);
    timeSlider.max = String(p.duration + 14);
    timeSlider.value = '0';
    ctrl.setProgram(p, true);
    hSet.textContent = p.targetHeight.toFixed(2);
    periodSub.textContent = `设定 ${p.targetPeriod.toFixed(1)} s`;
    syncPlayBtn(true);
    toast(`预演程序切换为「${p.name}」`, 'info');
  }

  // ---------- 组装 DOM ----------
  const camGroup = h('div', { class: 'btn-group' });
  for (const [mode, label] of camDefs) {
    const btn = h('button', {
      class: `btn sm${mode === 'orbit' ? ' active' : ''}`,
      events: { click: () => {
        ctrl?.setMode(mode);
        for (const k of Object.keys(camButtons) as CameraMode[]) camButtons[k].classList.toggle('active', k === mode);
      } },
    }, label) as HTMLButtonElement;
    camButtons[mode] = btn;
    camGroup.appendChild(btn);
  }

  container.appendChild(h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'page-title' },
        h('h1', null, '🌊 水面预演'),
        h('p', null, '自研二维波动引擎实时求解传播、浅化、破碎与壁面反射；WebGPU 自研水面渲染。可切到冲浪者视角跟着浪走，右侧为自动测量与安全监视。'),
      ),
      h('div', { class: 'page-actions' },
        kindBadge, fpsBadge,
      ),
    ),

    h('div', { class: 'preview-layout' },
      h('div', { class: 'card stage-card' },
        h('div', { class: 'stage-toolbar' },
          progSelect,
          h('span', { style: { width: '1px', height: '22px', background: 'var(--border)' } }),
          playBtn, resetBtn, speedSelect,
          h('label', { class: 'row', style: { gap: '6px', fontSize: '12.5px', color: 'var(--text-dim)' } },
            gaugeChk, '测量标记'),
        ),
        h('div', { class: 'stage' },
          canvas, loading, stageAlarm,
          h('div', { class: 'stage-hud' },
            h('span', { class: 'badge', id: 'hud-program' }, currentProgram.name.slice(0, 22)),
          ),
        ),
        h('div', { class: 'transport' },
          timeLabel,
          timeSlider,
          h('span', { class: 'faint', style: { fontSize: '12px' } }, '拖动跳转'),
        ),
        h('div', { class: 'stage-toolbar', style: { borderTop: '1px solid var(--border-soft)', borderBottom: 'none' } },
          h('span', { class: 'faint', style: { fontSize: '12.5px', fontWeight: '700' } }, '相机：'),
          camGroup,
          h('span', { class: 'spacer' }),
          h('span', { class: 'faint', style: { fontSize: '12px' } }, '轨道视角下拖拽旋转 · 滚轮缩放'),
        ),
      ),

      h('div', { class: 'side-panel' },
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '📏 自动测量')),
          h('div', { class: 'metric-grid' }, hCard,
            h('div', { class: 'metric accent' }, h('div', { class: 'm-label' }, '实测周期'), periodVal, periodSub),
            h('div', { class: 'metric' }, h('div', { class: 'm-label' }, '检测波数'), waveVal, h('div', { class: 'm-sub' }, '测量门中心线分波')),
            h('div', { class: 'metric warn' }, h('div', { class: 'm-label' }, '破碎位置'), breakVal, breakSub),
          ),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '🛡 池边反射监视')),
          h('div', { class: 'metric-grid' },
            h('div', { class: 'metric' }, h('div', { class: 'm-label' }, '远端池壁'), edgeFar, h('div', { class: 'm-sub' }, `阈值 ${store.state.safety.edgeHeightLimit.toFixed(2)}m`)),
            h('div', { class: 'metric' }, h('div', { class: 'm-label' }, '左岸'), edgeLeft, h('div', { class: 'm-sub' }, '最不利测点')),
            h('div', { class: 'metric' }, h('div', { class: 'm-label' }, '右岸'), edgeRight, h('div', { class: 'm-sub' }, '最不利测点')),
            h('div', { class: 'metric' }, h('div', { class: 'm-label' }, '安全阈值'), h('div', { class: 'm-value', style: { fontSize: '19px', color: 'var(--warn)' } }, store.state.safety.edgeHeightLimit.toFixed(2)), h('div', { class: 'm-sub' }, '可在安全检查页修改')),
          ),
          h('div', { style: { marginTop: '12px' } }, alarmBanner),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '💡 使用提示')),
          h('p', { class: 'hint', style: { marginTop: 0 } }, '• 浪高在 x=测量门 的中心断面上按上跨零点分波、取峰谷差中位数；'),
          h('p', { class: 'hint' }, '• 三套出厂课程均经闭环标定，设定/实测误差 ≤ 约 3%；'),
          h('p', { class: 'hint' }, '• 切到「冲浪者视角」相机会跟随主波峰沿浪滑行；'),
          h('p', { class: 'hint' }, '• 安全扫描与本预演共用同一求解器与测量口径。'),
        ),
      ),
    ),
  ));

  // 滑块交互
  timeSlider.addEventListener('pointerdown', () => { scrubbing = true; });
  timeSlider.addEventListener('input', () => {
    timeLabel.textContent = `${Number(timeSlider.value).toFixed(1)}s`;
  });
  timeSlider.addEventListener('change', () => {
    scrubbing = false;
    ctrl?.seekTo(Number(timeSlider.value));
  });

  playBtn.addEventListener('click', () => {
    if (!ctrl) return;
    syncPlayBtn(ctrl.togglePlay());
  });

  // 创建控制器（渲染器异步初始化）
  ctrl = new PreviewController(canvas, store.state.pool, store.state.machine, store.state.safety, currentProgram, {
    onRendererKind: (kind) => {
      kindBadge.className = `badge ${kind}`;
      kindBadge.innerHTML = kind === 'webgpu'
        ? '<span class="dot"></span> WebGPU 自研渲染'
        : '<span class="dot"></span> Canvas2D 兼容渲染';
      loading.classList.add('hidden');
      store.patch({ rendererKind: kind });
    },
    onMetrics: (m, fps, t) => updateMetrics(m, fps, t),
    onEnded: () => syncPlayBtn(false),
  });
  activePreview = ctrl;

  const offHud = bus.on('preview-hud', () => { /* 顶栏如需可监听 */ });

  return () => {
    offHud();
    activePreview = null;
    ctrl?.destroy();
    ctrl = null;
  };
}
