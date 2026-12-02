// 浪型编排页面：程序选择/新建、目标浪高周期、模式与厂家程序生成、
// 32 板时间轴编辑、动作属性检查器、浪高闭环标定、保存到 IndexedDB、发送预演
import { h, toast } from '../ui/dom';
import { store, bus } from '../state/store';
import { TimelineEditor, peakSpeed } from '../ui/timeline';
import { PATTERNS, type BoardAction, type WaveProgram } from '../core/types';
import { uid } from '../core/types';
import {
  FACTORY_SPECS,
  buildProgramFromSpec,
  buildFactoryProgram,
  calibrateProgram,
  type ProgramSpec,
} from '../sim/programs';

function deepCloneProgram(p: WaveProgram): WaveProgram {
  return { ...p, actions: p.actions.map((a) => ({ ...a })) };
}

export function renderEditorPage(container: HTMLElement): () => void {
  const { pool, machine, safety } = store.state;

  // 初始草稿：当前选中程序或第一个
  let draft: WaveProgram = store.getProgram() ? deepCloneProgram(store.getProgram()!) : newBlankProgram();
  let dirty = false;
  let selected: BoardAction | null = null;
  let calibrating = false;

  const programSelect = h('select', {
    class: 'prog-select',
    events: { change: () => onSelectProgram((programSelect as HTMLSelectElement).value) },
  }) as HTMLSelectElement;

  const nameInput = h('input', { type: 'text', value: draft.name, events: { input: () => { draft.name = (nameInput as HTMLInputElement).value; markDirty(); } } }) as HTMLInputElement;
  const levelSelect = h('select', { events: { change: () => { draft.level = (levelSelect as HTMLSelectElement).value as WaveProgram['level']; markDirty(); } } },
    [['beginner', '初级'], ['intermediate', '中级'], ['advanced', '高级']].map(([v, label]) =>
      h('option', { value: v, selected: draft.level === v ? 'selected' : undefined }, label)),
  ) as HTMLSelectElement;
  const targetHInput = h('input', { type: 'number', step: '0.05', min: '0.1', max: '2', value: String(draft.targetHeight),
    events: { input: () => { draft.targetHeight = Number((targetHInput as HTMLInputElement).value) || draft.targetHeight; markDirty(); } } }) as HTMLInputElement;
  const targetTInput = h('input', { type: 'number', step: '0.1', min: '2', max: '10', value: String(draft.targetPeriod),
    events: { input: () => { draft.targetPeriod = Number((targetTInput as HTMLInputElement).value) || draft.targetPeriod; markDirty(); } } }) as HTMLInputElement;

  const actionCountLabel = h('span', { class: 'sub' }, `${draft.actions.length} 个动作块`);
  const calibStatus = h('div', { class: 'scan-log', style: { display: 'none', marginTop: '10px' } });
  const inspectorHost = h('div');

  const timelineHost = h('div');
  const timeline = new TimelineEditor(timelineHost, () => draft, machine, {
    onChange: () => { markDirty(); updateCount(); },
    onSelect: (a) => { selected = a; renderInspector(); },
  });

  function newBlankProgram(): WaveProgram {
    const now = Date.now();
    return {
      id: uid('prog'), name: '未命名浪型', level: 'beginner',
      targetHeight: 0.5, targetPeriod: 6.0, duration: 30, actions: [],
      pattern: 'sync', calibrated: false, createdAt: now, updatedAt: now,
      note: '在时间轴空白泳道拖拽创建推板动作，或使用上方模式一键生成。',
    };
  }

  function markDirty(): void {
    dirty = true;
    updateSaveBtn();
  }
  function updateCount(): void {
    actionCountLabel.textContent = `${draft.actions.length} 个动作块 · ${store.state.machine.boardCount} 板`;
  }
  function updateSaveBtn(): void {
    saveBtn.disabled = calibrating;
    saveBtn.textContent = dirty ? '💾 保存（有未保存修改）' : '💾 已保存';
  }

  function refreshProgramOptions(): void {
    const sel = programSelect;
    sel.innerHTML = '';
    const placeholder = h('option', { value: '__draft__' }, `当前编辑：${draft.name}（${dirty ? '未保存' : '已保存'}）`);
    sel.appendChild(placeholder);
    for (const p of store.state.programs) {
      sel.appendChild(h('option', { value: p.id, selected: p.id === draft.id && !dirty ? 'selected' : undefined },
        `[${p.level === 'beginner' ? '初' : p.level === 'intermediate' ? '中' : '高'}] ${p.name}`));
    }
    sel.value = '__draft__';
  }

  function loadDraft(p: WaveProgram): void {
    draft = deepCloneProgram(p);
    selected = null;
    dirty = false;
    nameInput.value = draft.name;
    levelSelect.value = draft.level;
    targetHInput.value = String(draft.targetHeight);
    targetTInput.value = String(draft.targetPeriod);
    calibStatus.style.display = 'none';
    timeline.refresh();
    renderInspector();
    updateCount();
    refreshProgramOptions();
    updateSaveBtn();
  }

  function onSelectProgram(id: string): void {
    if (id === '__draft__') return;
    const p = store.getProgram(id);
    if (!p) return;
    if (dirty && !window.confirm('当前编排有未保存的修改，切换将丢弃。确定切换？')) {
      programSelect.value = '__draft__';
      return;
    }
    store.setCurrentProgram(id);
    loadDraft(p);
    toast(`已载入「${p.name}」`, 'info');
  }

  function renderInspector(): void {
    inspectorHost.innerHTML = '';
    if (!selected) {
      inspectorHost.appendChild(h('p', { class: 'hint', style: { marginTop: 0 } }, '点击时间轴上的动作块查看/编辑参数；在空白泳道按住拖拽可新建动作。'));
      return;
    }
    const a = selected;
    const speed = peakSpeed(a);
    const overSpeed = speed > machine.speedMax;
    const overStroke = a.stroke > machine.strokeMax;

    const boardSel = h('select', { events: { change: () => { a.board = Number((boardSel as HTMLSelectElement).value); timeline.refresh(); } } },
      Array.from({ length: machine.boardCount }, (_, b) => h('option', { value: String(b), selected: a.board === b ? 'selected' : undefined }, `${b + 1} 号板`)));
    const tIn = h('input', { type: 'number', step: '0.25', min: '0', value: String(a.t),
      events: { input: () => { a.t = Number((tIn as HTMLInputElement).value) || 0; timeline.refresh(); markDirty(); } } }) as HTMLInputElement;
    const durIn = h('input', { type: 'number', step: '0.25', min: '0.5', value: String(a.dur),
      events: { input: () => { a.dur = Math.max(0.5, Number((durIn as HTMLInputElement).value) || 0.5); timeline.refresh(); renderSpeed(); markDirty(); } } }) as HTMLInputElement;
    const strokeIn = h('input', { type: 'number', step: '0.01', min: String(machine.strokeMin), max: String(machine.strokeMax), value: String(a.stroke),
      events: { input: () => { a.stroke = Number((strokeIn as HTMLInputElement).value) || 0; timeline.refresh(); renderSpeed(); markDirty(); } } }) as HTMLInputElement;
    const speedOut = h('div', { class: `metric ${overSpeed || overStroke ? 'bad' : 'good'}`, style: { padding: '10px 12px' } },
      h('div', { class: 'm-label' }, '峰值速度 v = π·S/dur'),
      h('div', { class: 'm-value', style: { fontSize: '20px' }, id: 'inspector-speed' }, `${speed.toFixed(2)} m/s`),
      h('div', { class: 'm-sub' }, `机组上限 ${machine.speedMax.toFixed(2)} m/s${overStroke ? `；行程 ${a.stroke.toFixed(2)} 超上限 ${machine.strokeMax}` : ''}${overSpeed ? '；速度超限' : ''}`));
    function renderSpeed(): void {
      const s = peakSpeed(a);
      const bad = s > machine.speedMax || a.stroke > machine.strokeMax;
      speedOut.className = `metric ${bad ? 'bad' : 'good'}`;
      const v = speedOut.querySelector('#inspector-speed');
      if (v) v.textContent = `${s.toFixed(2)} m/s`;
      const sub = speedOut.querySelector('.m-sub') as HTMLElement;
      if (sub) sub.textContent = `机组上限 ${machine.speedMax.toFixed(2)} m/s${a.stroke > machine.strokeMax ? `；行程超上限 ${machine.strokeMax}` : ''}${s > machine.speedMax ? '；速度超限' : ''}`;
    }

    const delBtn = h('button', { class: 'btn danger sm', events: { click: () => {
      draft.actions = draft.actions.filter((x) => x.id !== a.id);
      selected = null; timeline.select(null); timeline.refresh(); renderInspector(); markDirty(); updateCount();
      toast('动作块已删除', 'info');
    } } }, '🗑 删除该动作');

    inspectorHost.appendChild(h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('label', null, '所属推板'), boardSel),
      h('div', { class: 'field' }, h('label', null, '开始时间 t'), tIn, h('span', { class: 'unit' }, '秒（相对程序起点）')),
      h('div', { class: 'field' }, h('label', null, '动作时长 dur'), durIn, h('span', { class: 'unit' }, '秒（≈该波周期）')),
      h('div', { class: 'field' }, h('label', null, '行程 S'), strokeIn, h('span', { class: 'unit' }, `m（上限 ${machine.strokeMax}）`)),
    ));
    inspectorHost.appendChild(h('div', { style: { marginTop: '12px' } }, speedOut));
    inspectorHost.appendChild(h('div', { style: { marginTop: '12px', display: 'flex', gap: '8px' } }, delBtn));
  }

  async function doSave(): Promise<void> {
    draft.updatedAt = Date.now();
    if (!draft.name.trim()) draft.name = '未命名浪型';
    await store.upsertProgram({ ...draft, actions: draft.actions.map((a) => ({ ...a })) });
    dirty = false;
    refreshProgramOptions();
    updateSaveBtn();
    toast(`「${draft.name}」已存入 IndexedDB（${draft.actions.length} 个动作）`, 'ok');
  }
  const saveBtn = h('button', { class: 'btn primary', events: { click: () => void doSave() } }, '💾 保存');

  async function doCalibrate(btn: HTMLButtonElement): Promise<void> {
    if (calibrating) return;
    if (draft.actions.length === 0) { toast('请先在时间轴添加动作或生成模式', 'warn'); return; }
    calibrating = true; btn.disabled = true; updateSaveBtn();
    calibStatus.style.display = 'block';
    calibStatus.textContent = '浪高闭环标定中：无头运行引擎 → 测量门实测 → 按比例修正全部行程（约数秒）…\n';
    await new Promise((r) => setTimeout(r, 60));
    try {
      const cal = calibrateProgram(draft, pool, machine, safety, {
        iterations: 3, tail: 10,
        onLog: (msg) => { calibStatus.textContent += msg + '\n'; },
      });
      const finalErr = cal.errorByIterPct[cal.errorByIterPct.length - 1] ?? 0;
      draft = cal.program;
      selected = null;
      timeline.refresh();
      renderInspector();
      updateCount();
      calibStatus.textContent += `\n标定完成：最终浪高误差 ${finalErr >= 0 ? '+' : ''}${finalErr.toFixed(1)}%（目标 ±10%）。记得点击「保存」写入课程库。`;
      toast(`标定完成，浪高误差 ${finalErr.toFixed(1)}%`, Math.abs(finalErr) <= 10 ? 'ok' : 'warn', 5000);
    } catch (e) {
      console.error(e);
      calibStatus.textContent += `标定失败：${String(e)}\n`;
      toast('标定失败，见日志', 'error');
    } finally {
      calibrating = false; btn.disabled = false; updateSaveBtn();
    }
  }

  function applyPattern(pattern: WaveProgram['pattern']): void {
    const meta = PATTERNS.find((p) => p.id === pattern);
    const spec: ProgramSpec = {
      key: `editor-${pattern}`,
      name: draft.name,
      level: draft.level,
      targetHeight: draft.targetHeight,
      targetPeriod: draft.targetPeriod,
      waves: pattern === 'focus' ? 6 : 5,
      pattern,
      leadIn: 2,
      note: meta?.desc ?? '',
    };
    const built = buildProgramFromSpec(spec, pool, machine, { id: draft.id, builtin: false });
    built.name = draft.name;
    built.level = draft.level;
    draft = built;
    selected = null;
    timeline.refresh();
    renderInspector();
    updateCount();
    dirty = true; updateSaveBtn(); refreshProgramOptions();
    toast(`已生成「${meta?.name ?? pattern}」：${draft.actions.length} 个动作，可拖拽微调或直接标定`, 'ok');
  }

  function loadFactory(idx: number): void {
    const spec = FACTORY_SPECS[idx];
    const p = buildFactoryProgram(spec, pool, machine);
    if (dirty && !window.confirm('载入厂家程序将替换当前草稿，未保存修改会丢失。继续？')) return;
    loadDraft(p);
    toast(`已载入厂家程序「${spec.name}」，可编辑后保存为自己的课程`, 'info', 4200);
  }

  const patternBtns = PATTERNS.slice(0, 4).map((p) =>
    h('button', { class: 'btn sm', title: p.desc, events: { click: () => applyPattern(p.id) } }, p.name));
  const factorySelect = h('select', {}, FACTORY_SPECS.map((f, i) => h('option', { value: String(i) }, f.name))) as HTMLSelectElement;

  const calibrateBtn = h('button', { class: 'btn warn', events: { click: (e) => void doCalibrate(e.currentTarget as HTMLButtonElement) } }, '🎯 浪高闭环标定');
  const previewBtn = h('button', { class: 'btn ok', events: { click: async () => {
    if (dirty) await doSave();
    store.setCurrentProgram(draft.id);
    location.hash = '#/preview';
  } } }, '▶ 发送到预演');
  const newBtn = h('button', { class: 'btn ghost sm', events: { click: () => {
    if (dirty && !window.confirm('新建将丢弃当前未保存草稿，继续？')) return;
    loadDraft(newBlankProgram());
    toast('已新建空白浪型，在时间轴拖拽开始编排', 'info');
  } } }, '＋ 新建');

  // 组装
  container.appendChild(h('div', { class: 'page editor-page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'page-title' },
        h('h1', null, '🎛️ 浪型编排'),
        h('p', null, '在 32 块推板的时间轴上编排每块板的冲程、时长与行程；模式一键生成、闭环标定保证浪高误差 ≤10%，保存后按课程等级入库。'),
      ),
      h('div', { class: 'page-actions' }, newBtn, saveBtn, calibrateBtn, previewBtn),
    ),

    h('div', { class: 'card', style: { marginBottom: '16px' } },
      h('div', { class: 'form-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' } },
        h('div', { class: 'field', style: { gridColumn: 'span 2', minWidth: '220px' } }, h('label', null, '程序库（IndexedDB）'), programSelect),
        h('div', { class: 'field' }, h('label', null, '程序名称'), nameInput),
        h('div', { class: 'field' }, h('label', null, '课程等级'), levelSelect),
        h('div', { class: 'field' }, h('label', null, '设定浪高 H', h('span', { class: 'unit' }, 'm')), targetHInput),
        h('div', { class: 'field' }, h('label', null, '设定周期 T', h('span', { class: 'unit' }, 's')), targetTInput),
      ),
      h('div', { class: 'divider' }),
      h('div', { class: 'row' },
        h('span', { class: 'faint', style: { fontSize: '12.5px', fontWeight: '700' } }, '相位模式：'),
        h('div', { class: 'btn-group' }, ...patternBtns),
        h('span', { style: { width: '1px', height: '22px', background: 'var(--border)' } }),
        h('span', { class: 'faint', style: { fontSize: '12.5px', fontWeight: '700' } }, '厂家固定程序：'),
        factorySelect,
        h('button', { class: 'btn sm', events: { click: () => loadFactory(Number(factorySelect.value)) } }, '载入'),
      ),
      calibStatus,
    ),

    h('div', { class: 'grid grid-main-side' },
      h('div', { class: 'card', style: { padding: '14px' } },
        h('div', { class: 'card-title' },
          h('h3', null, '时间轴编排', actionCountLabel),
          h('span', { class: 'sub' }, '拖拽创建 / 拖动移动 / 右缘拉伸 / Delete 删除'),
        ),
        timelineHost,
        h('p', { class: 'hint' }, '时间刻度单位为秒；每块板一行，块的横向位置=开始时间、宽度=动作时长、颜色变红表示超出机组行程/速度上限。'),
      ),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' } },
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '动作属性')),
          inspectorHost,
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '程序信息')),
          h('dl', { class: 'kv-list' },
            h('dt', null, '动作总数'), h('dd', null, String(draft.actions.length)),
            h('dt', null, '时间跨度'), h('dd', null, `${draft.duration.toFixed(1)} s`),
            h('dt', null, '模式'), h('dd', null, PATTERNS.find((p) => p.id === draft.pattern)?.name ?? draft.pattern),
            h('dt', null, '标定状态'), h('dd', null, draft.calibrated ? `已标定（实测 ${draft.lastMeasuredHeight?.toFixed(2) ?? '?'}m）` : '未标定'),
          ),
          h('p', { class: 'hint' }, draft.note ?? ''),
        ),
      ),
    ),
  ));

  refreshProgramOptions();
  renderInspector();
  updateCount();
  updateSaveBtn();

  const offPrograms = bus.on('programs-changed', () => refreshProgramOptions());
  return () => { timeline.destroy(); offPrograms(); };
}
