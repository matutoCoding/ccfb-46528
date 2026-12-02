// 安全检查页面：对选定浪型运行无头安全扫描（与预演同引擎同口径），
// 展示总评、九项检查清单、边缘反射时序图；支持池边反射超限报警与超载演练。
import { h, toast, fmt } from '../ui/dom';
import { store } from '../state/store';
import { runSafetyScan } from '../sim/analysis';
import { buildStressProgram } from '../sim/programs';
import type { SafetyConfig, SafetyReport, WaveProgram } from '../core/types';

const STRESS_VALUE = '__stress__';

function edgeChartSVG(report: SafetyReport, limit: number): string {
  const W = 760; const H = 230; const mL = 46; const mR = 16; const mT = 18; const mB = 34;
  const pw = W - mL - mR; const ph = H - mT - mB;
  const series = report.edgeSeries;
  const tMax = Math.max(1, ...series.map((p) => p.t));
  const vMax = Math.max(limit * 1.25, ...series.map((p) => Math.max(p.far, p.left, p.right)), 0.6);
  const X = (t: number) => mL + (t / tMax) * pw;
  const Y = (v: number) => mT + ph - (v / vMax) * ph;
  const line = (key: 'far' | 'left' | 'right', color: string, name: string) => {
    const d = series.map((p, i) => `${i === 0 ? 'M' : 'L'} ${X(p.t).toFixed(1)} ${Y(p[key]).toFixed(1)}`).join(' ');
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.2"/>` +
      `<text x="${W - mR}" y="${Y(series[series.length - 1]?.[key] ?? 0) - 4}" fill="${color}" font-size="11" text-anchor="end">${name}</text>`;
  };
  const yLimit = Y(limit);
  return `
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="池边反射时序图">
    <rect x="0" y="0" width="${W}" height="${H}" fill="#0a1626" rx="8"/>
    ${[0, 0.25, 0.5, 0.75, 1].map((q) => {
      const y = mT + ph * q; const v = vMax * (1 - q);
      return `<line x1="${mL}" y1="${y}" x2="${W - mR}" y2="${y}" stroke="#1b2a44" stroke-width="1"/>` +
        `<text x="${mL - 8}" y="${y + 4}" fill="#6b7f9e" font-size="11" text-anchor="end" font-family="monospace">${v.toFixed(2)}</text>`;
    }).join('')}
    <line x1="${mL}" y1="${yLimit}" x2="${W - mR}" y2="${yLimit}" stroke="#f87171" stroke-width="1.8" stroke-dasharray="7 5"/>
    <text x="${mL + 6}" y="${yLimit - 6}" fill="#fca5a5" font-size="12" font-weight="700">报警阈值 ${limit.toFixed(2)} m</text>
    ${line('far', '#34d399', '远端')}
    ${line('left', '#38bdf8', '左岸')}
    ${line('right', '#fb923c', '右岸')}
    <text x="${mL}" y="${H - 12}" fill="#6b7f9e" font-size="11" font-family="monospace">0s</text>
    <text x="${W - mR}" y="${H - 12}" fill="#6b7f9e" font-size="11" text-anchor="end" font-family="monospace">${tMax.toFixed(0)}s</text>
  </svg>`;
}

function reportView(report: SafetyReport, limit: number, onPreview: () => void): HTMLElement {
  const verdictMap = {
    pass: { cls: 'pass', icon: '✓', title: '安全检查通过', desc: '全部检查项满足约束，浪型可用于对应课程。' },
    warn: { cls: 'warn', icon: '⚠', title: '存在警告项', desc: '可开课但建议调整相关参数后复检。' },
    fail: { cls: 'fail', icon: '✕', title: '安全检查不通过 · 触发报警', desc: '存在超限项（尤其是池边反射），禁止按此程序开课。' },
  } as const;
  const v = verdictMap[report.verdict];
  const m = report.metrics;

  const itemIcon = (s: string) => (s === 'pass' ? '✓' : s === 'warn' ? '!' : '✕');

  const host = h('div');
  host.appendChild(h('div', { class: `verdict-hero ${v.cls}` },
    h('div', { class: 'verdict-icon' }, v.icon),
    h('div', { style: { flex: '1', minWidth: '0' } },
      h('h2', null, v.title),
      h('p', null, `${report.programName} · 模拟时长 ${report.duration.toFixed(1)}s · ${report.items.length} 项检查 · ${v.desc}`),
    ),
    h('button', { class: report.verdict === 'fail' ? 'btn danger' : 'btn ok', events: { click: onPreview } }, '▶ 在预演中打开'),
  ));

  const metricCards = h('div', { class: 'metric-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', marginBottom: '16px' } },
    h('div', { class: `metric ${Math.abs(m.heightErrorPct) <= 10 ? 'good' : 'bad'}` }, h('div', { class: 'm-label' }, '浪高误差'), h('div', { class: 'm-value' }, `${m.heightErrorPct >= 0 ? '+' : ''}${m.heightErrorPct.toFixed(1)}%`), h('div', { class: 'm-sub' }, `设定 ${report.items.find((i) => i.id === 'height-accuracy')?.value ?? ''}`)),
    h('div', { class: 'metric accent' }, h('div', { class: 'm-label' }, '实测浪高'), h('div', { class: 'm-value' }, m.height.toFixed(2)), h('div', { class: 'm-sub' }, `最大单波 ${m.maxHeight.toFixed(2)} m`)),
    h('div', { class: 'metric' }, h('div', { class: 'm-label' }, '实测周期'), h('div', { class: 'm-value' }, m.period > 0 ? `${m.period.toFixed(2)}s` : '—'), h('div', { class: 'm-sub' }, `波数 ${m.waveCount}`)),
    h('div', { class: 'metric warn' }, h('div', { class: 'm-label' }, '破碎位置'), h('div', { class: 'm-value' }, m.breakX !== null ? `${m.breakX.toFixed(1)}m` : '—'), h('div', { class: 'm-sub' }, m.breakDepth !== null ? `水深 ${m.breakDepth.toFixed(2)}m` : '未检出')),
    h('div', { class: `metric ${m.edgeAlarm ? 'bad' : 'good'}` }, h('div', { class: 'm-label' }, '池边最大浪高'), h('div', { class: 'm-value' }, Math.max(m.edgeHeights.far, m.edgeHeights.left, m.edgeHeights.right).toFixed(2)), h('div', { class: 'm-sub' }, `阈值 ${limit.toFixed(2)} m`)),
  );
  host.appendChild(metricCards);

  const chartCard = h('div', { class: 'card', style: { marginBottom: '16px' } },
    h('div', { class: 'card-title' }, h('h3', null, '池边反射浪高时序'), h('span', { class: 'sub' }, '边缘条带空间最大水面高程（降采样）')),
    h('div', { class: 'chart-wrap', html: edgeChartSVG(report, limit) }),
    h('div', { class: 'chart-legend' },
      h('span', null, h('i', { style: { background: '#34d399' } }), '远端池壁'),
      h('span', null, h('i', { style: { background: '#38bdf8' } }), '左岸'),
      h('span', null, h('i', { style: { background: '#fb923c' } }), '右岸'),
      h('span', null, h('i', { style: { background: '#f87171' } }), '报警阈值'),
    ),
  );
  host.appendChild(chartCard);

  const list = h('div', { class: 'check-list' },
    ...report.items.map((it) => h('div', { class: `check-item ${it.status}` },
      h('div', { class: 'check-icon' }, itemIcon(it.status)),
      h('div', { class: 'check-body' },
        h('div', { class: 'ci-title' }, h('span', null, it.label), h('span', { class: 'ci-val' }, it.value ?? '')),
        h('div', { class: 'ci-detail' }, it.detail),
      ),
    )),
  );
  host.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-title' }, h('h3', null, '检查清单')), list));
  return host;
}

export function renderSafetyPage(container: HTMLElement): () => void {
  const safetyDraft: SafetyConfig = { ...store.state.safety, breakZone: [...store.state.safety.breakZone] as [number, number] };
  let scanning = false;

  const progSelect = h('select', {
    events: { change: () => { /* 扫描时读取 */ } },
  }, [
    ...store.state.programs.map((p) => h('option', { value: p.id, selected: p.id === store.state.currentProgramId ? 'selected' : undefined },
      `[${p.level === 'beginner' ? '初级' : p.level === 'intermediate' ? '中级' : '高级'}] ${p.name}`)),
    h('option', { value: STRESS_VALUE }, '🧪 内置超载演练程序（安全报警演示）'),
  ]) as HTMLSelectElement;
  if (!store.state.currentProgramId) progSelect.value = STRESS_VALUE;

  const limitIn = h('input', { type: 'number', step: '0.05', min: '0.1', max: '5', value: String(safetyDraft.edgeHeightLimit),
    events: { input: () => { safetyDraft.edgeHeightLimit = Number((limitIn as HTMLInputElement).value) || safetyDraft.edgeHeightLimit; } } }) as HTMLInputElement;
  const tolIn = h('input', { type: 'number', step: '1', min: '1', max: '30', value: String(Math.round(safetyDraft.accuracyTolerance * 100)),
    events: { input: () => { safetyDraft.accuracyTolerance = (Number((tolIn as HTMLInputElement).value) || 10) / 100; } } }) as HTMLInputElement;
  const bz0In = h('input', { type: 'number', step: '1', value: String(safetyDraft.breakZone[0]),
    events: { input: () => { safetyDraft.breakZone[0] = Number((bz0In as HTMLInputElement).value) || 12; } } }) as HTMLInputElement;
  const bz1In = h('input', { type: 'number', step: '1', value: String(safetyDraft.breakZone[1]),
    events: { input: () => { safetyDraft.breakZone[1] = Number((bz1In as HTMLInputElement).value) || 22; } } }) as HTMLInputElement;

  const saveSafetyBtn = h('button', { class: 'btn sm', events: { click: async () => {
    await store.saveSafety({ ...safetyDraft, breakZone: [safetyDraft.breakZone[0], safetyDraft.breakZone[1]] as [number, number] });
    toast('安全阈值已保存', 'ok');
  } } }, '保存阈值');

  const scanBtn = h('button', { class: 'btn danger', id: 'scan-btn', events: { click: () => void runScan() } }, '🛡 运行安全扫描');
  const logBox = h('div', { class: 'scan-log', style: { display: 'none' } });
  const reportHost = h('div');
  const emptyHint = h('div', { class: 'card', style: { textAlign: 'center', padding: '48px 20px' } },
    h('div', { style: { fontSize: '40px', marginBottom: '10px' } }, '🛡️'),
    h('h3', null, '选择浪型并运行安全扫描'),
    h('p', { class: 'hint', style: { maxWidth: '560px', margin: '8px auto 0' } }, '扫描将用与预演相同的自研波浪引擎完整跑一遍程序（含传播、破碎、反射），自动核对机械约束、浪高设定误差、破碎位置与池边反射阈值。'),
  );
  reportHost.appendChild(emptyHint);

  function resolveProgram(): { program: WaveProgram; isStress: boolean } {
    const v = progSelect.value;
    if (v === STRESS_VALUE) return { program: buildStressProgram(store.state.pool, store.state.machine), isStress: true };
    const p = store.getProgram(v) ?? store.state.programs[0];
    return { program: p ?? buildStressProgram(store.state.pool, store.state.machine), isStress: !p };
  }

  async function runScan(): Promise<void> {
    if (scanning) return;
    scanning = true;
    scanBtn.disabled = true; scanBtn.textContent = '扫描中…';
    logBox.style.display = 'block';
    logBox.textContent = '';
    reportHost.innerHTML = '';
    reportHost.appendChild(h('div', { class: 'card', style: { padding: '26px', textAlign: 'center' } },
      h('div', { class: 'progress-line', style: { maxWidth: '420px', margin: '0 auto 14px' } }, h('i', { style: { width: '30%' } })),
      h('p', { class: 'muted' }, '正在无头求解波浪场并采集测量…')));
    const { program } = resolveProgram();
    await new Promise((r) => setTimeout(r, 60));
    try {
      const report = runSafetyScan(program, store.state.pool, store.state.machine, safetyDraft, (t) => {
        logBox.textContent += `  求解至 t=${t.toFixed(0)}s …\n`;
      });
      logBox.textContent += `扫描完成：结论 ${report.verdict.toUpperCase()}，浪高误差 ${report.metrics.heightErrorPct.toFixed(1)}%，边缘最大 ${Math.max(report.metrics.edgeHeights.far, report.metrics.edgeHeights.left, report.metrics.edgeHeights.right).toFixed(2)}m。\n`;
      reportHost.innerHTML = '';
      reportHost.appendChild(reportView(report, safetyDraft.edgeHeightLimit, () => {
        if (progSelect.value === STRESS_VALUE) {
          void store.upsertProgram(program).then(() => { store.setCurrentProgram(program.id); location.hash = '#/preview'; });
        } else {
          store.setCurrentProgram(program.id);
          location.hash = '#/preview';
        }
      }));
      if (report.verdict === 'fail') toast('安全扫描发现超限项，已生成报警报告', 'error', 5000);
      else if (report.verdict === 'warn') toast('扫描完成，存在警告项', 'warn');
      else toast('安全扫描全部通过', 'ok');
    } catch (e) {
      console.error(e);
      reportHost.innerHTML = '';
      reportHost.appendChild(h('div', { class: 'card' }, `扫描失败：${String(e)}`));
      logBox.textContent += `错误：${String(e)}\n`;
    } finally {
      scanning = false;
      scanBtn.disabled = false; scanBtn.textContent = '🛡 重新运行扫描';
    }
  }

  container.appendChild(h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'page-title' },
        h('h1', null, '🚨 安全检查'),
        h('p', null, '开课之前对浪型做完整数字孪生安检：机械参数、浪高精度、破碎位置、池边反射超限逐项判定；超限即报警并禁止开课。'),
      ),
    ),
    h('div', { class: 'grid grid-main-side' },
      h('div', { style: { minWidth: '0' } }, reportHost, logBox),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' } },
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '扫描对象')),
          h('div', { class: 'field' }, h('label', null, '浪型程序'), progSelect),
          h('div', { style: { marginTop: '14px' } }, scanBtn),
          h('p', { class: 'hint' }, '选择「内置超载演练程序」可复现池边反射超限报警；三套课程程序应全部通过。'),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '安全阈值'), saveSafetyBtn),
          h('div', { class: 'form-grid', style: { gridTemplateColumns: '1fr 1fr' } },
            h('div', { class: 'field' }, h('label', null, '池边反射阈值'), limitIn, h('span', { class: 'unit' }, 'm')),
            h('div', { class: 'field' }, h('label', null, '浪高误差容限'), tolIn, h('span', { class: 'unit' }, '%')),
            h('div', { class: 'field' }, h('label', null, '破碎区下限'), bz0In, h('span', { class: 'unit' }, 'm')),
            h('div', { class: 'field' }, h('label', null, '破碎区上限'), bz1In, h('span', { class: 'unit' }, 'm')),
          ),
          h('p', { class: 'hint' }, '阈值保存在 IndexedDB；修改后点击「保存阈值」并重新扫描生效。'),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, h('h3', null, '报警联动')),
          h('p', { class: 'hint', style: { marginTop: 0 } }, '预演页在播放过程中以约 4Hz 复算测量值，一旦池边浪高超过阈值，舞台顶部与侧栏立即显示红色报警；全局 API 亦可触发扫描。'),
        ),
      ),
    ),
  ));

  // 进入页面自动扫描当前程序，给出即时报告
  const auto = window.setTimeout(() => { void runScan(); }, 350);
  return () => window.clearTimeout(auto);
}
