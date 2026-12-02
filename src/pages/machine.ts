// 造浪机页面：推板数量、行程、速度上限录入；32 板布局示意；基准浪高增益标定
import { h, toast } from '../ui/dom';
import { store } from '../state/store';
import { DEFAULT_MACHINE } from '../core/defaults';
import type { MachineConfig } from '../core/types';
import { calibrateProgram, buildProgramFromSpec, type ProgramSpec } from '../sim/programs';

function cloneMachine(m: MachineConfig): MachineConfig {
  return { ...m };
}

/** 32 板机组布局示意 SVG */
function machineSVG(machine: MachineConfig, poolWidth: number): string {
  const W = 1000; const H = 260;
  const n = machine.boardCount;
  const bw = poolWidth / n;
  const x0 = 60; const x1 = W - 60;
  const scale = (x1 - x0) / poolWidth;
  const plateW = Math.max(3, bw * scale * 0.72);
  let plates = '';
  for (let b = 0; b < n; b++) {
    const cx = x0 + (b + 0.5) * bw * scale;
    const hot = b % 4 === 0;
    const fill = hot ? '#22d3ee' : '#7d93a8';
    plates += `<rect x="${cx - plateW / 2}" y="70" width="${plateW}" height="120" rx="3" fill="${fill}"/>`;
    if (b % 4 === 0) plates += `<text x="${cx}" y="215" fill="#9db0cc" font-size="13" text-anchor="middle" font-family="monospace">${b + 1}</text>`;
  }
  return `
  <svg viewBox="0 0 ${W} ${H}">
    <rect x="0" y="0" width="${W}" height="${H}" fill="#0a1626"/>
    <rect x="${x0 - 26}" y="52" width="20" height="156" rx="4" fill="#3a4a61"/>
    <rect x="${x0 - 14}" y="40" width="${x1 - x0 + 28}" height="18" rx="6" fill="#2c3a52"/>
    ${plates}
    <line x1="${x0}" y1="235" x2="${x1}" y2="235" stroke="#3a557f" stroke-width="2"/>
    <text x="${W / 2}" y="252" fill="#cdd9ec" font-size="14" text-anchor="middle">${n} 块推板沿池宽排列 · 单板宽 ${bw.toFixed(3)} m · 伺服独立时序</text>
  </svg>`;
}

export function renderMachinePage(container: HTMLElement): () => void {
  let draft = cloneMachine(store.state.machine);
  const poolWidth = store.state.pool.width;
  const diagramBox = h('div', { class: 'diagram' });
  const calibResult = h('div', { class: 'scan-log', style: { marginTop: '10px', display: 'none' } });

  const refreshDiagram = (): void => { diagramBox.innerHTML = machineSVG(draft, poolWidth); };

  const numField = (label: string, key: keyof MachineConfig, step: number, min: number, max: number, unit: string, hint?: string) => {
    const input = h('input', {
      type: 'number', step: String(step), min: String(min), max: String(max), value: String(draft[key] as number),
      events: { input: () => { const v = Number((input as HTMLInputElement).value); if (Number.isFinite(v)) (draft[key] as number) = v; refreshDiagram(); } },
    }) as HTMLInputElement;
    return h('div', { class: 'field' },
      h('label', null, label, h('span', { class: 'unit' }, unit)),
      input,
      hint ? h('span', { class: 'faint', style: { fontSize: '11.5px' } }, hint) : null,
    );
  };

  const nameInput = h('input', { type: 'text', value: draft.name, events: { input: () => { draft.name = (nameInput as HTMLInputElement).value; } } }) as HTMLInputElement;
  const driveInput = h('input', { type: 'text', value: draft.driveType, events: { input: () => { draft.driveType = (driveInput as HTMLInputElement).value; } } }) as HTMLInputElement;
  const countInput = h('input', {
    type: 'number', step: '1', min: '8', max: '64', value: String(draft.boardCount),
    events: { input: () => {
      const v = Math.round(Number((countInput as HTMLInputElement).value));
      if (Number.isFinite(v) && v >= 8 && v <= 64) {
        draft.boardCount = v;
        draft.boardWidth = +(poolWidth / v).toFixed(4);
        refreshDiagram();
        widthReadout.textContent = `${draft.boardWidth.toFixed(3)} m（= ${poolWidth}m / ${v} 板）`;
      }
    } },
  }) as HTMLInputElement;
  const widthReadout = h('span', { class: 'unit' }, `${draft.boardWidth.toFixed(3)} m（= ${poolWidth}m / ${draft.boardCount} 板）`);

  const save = async (): Promise<void> => {
    if (draft.strokeMax <= draft.strokeMin) { toast('行程上限必须大于下限', 'error'); return; }
    draft.boardWidth = +(poolWidth / draft.boardCount).toFixed(4);
    await store.saveMachine(cloneMachine(draft));
    toast('造浪机参数已保存', 'ok');
  };

  const reset = (): void => {
    draft = cloneMachine(DEFAULT_MACHINE);
    nameInput.value = draft.name; driveInput.value = draft.driveType; countInput.value = String(draft.boardCount);
    widthReadout.textContent = `${draft.boardWidth.toFixed(3)} m（= ${poolWidth}m / ${draft.boardCount} 板）`;
    calibResult.style.display = 'none';
    refreshDiagram();
    toast('已恢复 M-32 出厂机组参数', 'info');
  };

  const runCalib = async (btn: HTMLButtonElement): Promise<void> => {
    btn.disabled = true;
    calibResult.style.display = 'block';
    calibResult.textContent = '正在运行基准标定（同步参考浪 H=0.8m / T=5s，无头复算）…\n';
    const spec: ProgramSpec = {
      key: 'calib-ref', name: '基准标定', level: 'intermediate',
      targetHeight: 0.8, targetPeriod: 5.0, waves: 4, pattern: 'sync', leadIn: 2, note: '',
    };
    // 用当前草稿机组（未保存也可用于标定）
    const ref = buildProgramFromSpec(spec, store.state.pool, draft);
    await new Promise((r) => setTimeout(r, 30));
    const cal = calibrateProgram(ref, store.state.pool, draft, store.state.safety, {
      iterations: 3, tail: 8,
      onLog: (msg) => { calibResult.textContent += msg + '\n'; },
    });
    const finalStroke = cal.program.actions[0].stroke;
    const gain = cal.measuredByIter[cal.measuredByIter.length - 1] / finalStroke;
    draft.calibGain = +gain.toFixed(3);
    calibResult.textContent += `\n标定完成：等效行程→浪高增益 G ≈ ${gain.toFixed(3)}（实测 H / 最终行程 ${finalStroke.toFixed(3)}m）。\n该增益用于新动作块的初始行程估算；课程程序仍会逐程序闭环标定到 ±10% 以内。`;
    toast(`基准增益标定完成 G≈${gain.toFixed(3)}`, 'ok');
    btn.disabled = false;
  };

  container.appendChild(
    h('div', { class: 'page' },
      h('div', { class: 'page-head' },
        h('div', { class: 'page-title' },
          h('h1', null, '⚙️ 造浪机'),
          h('p', null, '录入推板数量、单板行程范围与峰值速度上限；时间轴编排与安全检查均以此为机械约束。测试机组为 32 块伺服推板。'),
        ),
        h('div', { class: 'page-actions' },
          h('button', { class: 'btn ghost', events: { click: reset } }, '恢复出厂'),
          h('button', { class: 'btn primary', events: { click: () => void save() } }, '💾 保存机组参数'),
        ),
      ),
      h('div', { class: 'grid grid-main-side' },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' } },
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '32 板机组布局')),
            diagramBox,
            h('div', { class: 'diagram-caption' }, '每块推板由独立伺服时序驱动，时间轴上的每个动作块对应一块板的一次冲程；青色为每 4 块的编号标记。'),
          ),
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '浪高增益标定'), h('span', { class: 'sub' }, '用同一引擎无头复算')),
            h('p', { class: 'hint', style: { marginTop: 0 } }, '标定造浪机的「行程 → 实测浪高」转换增益，供编排时给新动作估算初始行程；三套课程程序在保存/播种时还会各自做闭环标定。'),
            h('div', { style: { marginTop: '12px' } },
              h('button', { class: 'btn warn', events: { click: (e) => void runCalib(e.currentTarget as HTMLButtonElement) } }, '🎯 运行基准浪高标定'),
            ),
            calibResult,
          ),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' } },
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '机械参数')),
            h('div', { class: 'form-grid' },
              h('div', { class: 'field', style: { gridColumn: '1 / -1' } }, h('label', null, '机组名称'), nameInput),
              h('div', { class: 'field' }, h('label', null, '推板数量', h('span', { class: 'unit' }, '块')), countInput),
              h('div', { class: 'field' }, h('label', null, '单板宽度'), widthReadout),
              numField('行程下限', 'strokeMin', 0.01, 0, 1, 'm'),
              numField('行程上限', 'strokeMax', 0.05, 0.1, 3, 'm', '动作块行程超过此值将在安全检查中判 fail'),
              numField('峰值速度上限', 'speedMax', 0.1, 0.1, 4, 'm/s', 'v_peak = π·行程 / 动作时长'),
              h('div', { class: 'field', style: { gridColumn: '1 / -1' } }, h('label', null, '驱动形式'), driveInput),
              h('div', { class: 'field' }, h('label', null, '标定增益 G（参考）'),
                h('input', { type: 'number', step: '0.01', value: String(draft.calibGain),
                  events: { input: () => { draft.calibGain = Number((document.activeElement as HTMLInputElement)?.value) || draft.calibGain; } } })),
            ),
          ),
          h('div', { class: 'card' },
            h('div', { class: 'card-title' }, h('h3', null, '约束说明')),
            h('dl', { class: 'kv-list' },
              h('dt', null, '速度校验'), h('dd', null, 'π·S/dur ≤ 上限'),
              h('dt', null, '行程校验'), h('dd', null, 'S ≤ 行程上限'),
              h('dt', null, '板位范围'), h('dd', null, `0 – ${draft.boardCount - 1}`),
              h('dt', null, '测试池'), h('dd', null, `P-32 · ${store.state.pool.length}×${store.state.pool.width}m`),
            ),
            h('div', { class: 'divider' }),
            h('button', { class: 'btn', events: { click: () => { location.hash = '#/safety'; } } }, '前往安全检查 →'),
          ),
        ),
      ),
    ),
  );

  refreshDiagram();
  return () => { /* 无订阅 */ };
}
