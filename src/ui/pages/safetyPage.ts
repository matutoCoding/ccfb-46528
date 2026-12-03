import { activeProgram, appStore, saveSafety } from '../appState';
import { badge, btn, card, clear, field, h, numInput, toast } from '../dom';
import { getEngine } from '../../engine/engineFactory';
import { validateProgram } from '../../core/timeline';
import type { SafetyIssue } from '../../core/types';
import type { SimulationEngine } from '../../engine/appEngine';

/** 安全检查:静态规则 + 动态预演反射/越浪报警 */
export function renderSafetyPage(root: HTMLElement) {
  const s = appStore.value;
  const prog = activeProgram();
  clear(root);

  const rules = s.safety;
  const resultHost = h('div', { class: 'stack' });
  const runBtn = btn('▶ 开始动态检查(跑满 ' + rules.simDuration + 's)', runDynamic, 'primary');
  const progress = h('div', { class: 'progress' }, h('div', { class: 'progress-bar' }));

  root.append(
    h('div', { class: 'page-head' }, h('h2', {}, '安全检查'), badge(prog ? prog.name : '未选择程序', 'info')),
    h('div', { class: 'layout-grid' },
      h('div', { class: 'stack' },
        card(
          '报警阈值',
          field('池边反射波高限值 (m)', numInput(rules.reflectionWaveLimit, (v) => saveSafety({ ...rules, reflectionWaveLimit: Math.max(0.01, v) }), { min: 0.01, step: 0.01 })),
          field('反射系数 Kr 限值', numInput(rules.reflectionCoeffLimit, (v) => saveSafety({ ...rules, reflectionCoeffLimit: Math.max(0.05, v) }), { min: 0.05, step: 0.05 })),
          field('池壁安全余量 (m)', numInput(rules.freeboardMargin, (v) => saveSafety({ ...rules, freeboardMargin: Math.max(0.05, v) }), { min: 0.05, step: 0.05 })),
          field('动态检查时长 (s)', numInput(rules.simDuration, (v) => saveSafety({ ...rules, simDuration: Math.max(10, Math.round(v)) }), { min: 10, step: 5 })),
          h('p', { class: 'muted small' }, '反射分解采用合田二分点法:取前两只沿浪向布置的浪高仪'),
        ),
        card(
          '静态校核(行程/速度/时序)',
          h('div', { id: 'static-checks' }, staticList()),
        ),
        card('动态预演', runBtn, progress, h('p', { class: 'muted small' }, '检查将在独立循环中运行,完成后自动停止并汇总报警')),
      ),
      resultHost,
    ),
  );

  function staticList() {
    if (!prog) return h('p', { class: 'muted' }, '请先在课程或编排页选择程序');
    const issues = validateProgram(prog, s.machine, s.pool);
    if (issues.length === 0) return h('div', { class: 'check-list' }, row({ level: 'info', code: 'OK', message: '全部静态项通过' }));
    return h('div', { class: 'check-list' }, ...issues.map(row));
  }

  async function runDynamic() {
    if (!prog) return toast('请先选择浪型程序', 'err');
    const canvas = document.createElement('canvas');
    canvas.className = 'hidden-canvas';
    document.body.append(canvas);
    resultHost.replaceChildren(card('动态检查运行中', h('p', { class: 'muted' }, 'WebGPU 离屏推进中…'), progress));
    runBtn.setAttribute('disabled', 'true');
    let engine: SimulationEngine | null = null;
    try {
      engine = await getEngine(canvas, s.pool, s.machine);
      engine.setGauges(s.gauges);
      engine.loadProgram(prog);
      engine.play();
      const t0 = performance.now();
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const frac = Math.min(1, engine!.simTime / rules.simDuration);
          (progress.firstChild as HTMLElement).style.width = `${frac * 100}%`;
          if (frac >= 1) {
            clearInterval(timer);
            resolve();
          }
        }, 200);
      });
      engine.pause();
      const wallSec = (performance.now() - t0) / 1000;
      summarize(engine, wallSec);
    } catch (err) {
      resultHost.replaceChildren(card('检查失败', h('p', { class: 'cell-danger' }, err instanceof Error ? err.message : String(err))));
    } finally {
      runBtn.removeAttribute('disabled');
      canvas.remove();
    }
  }

  function summarize(engine: SimulationEngine, wallSec: number) {
    const issues: SafetyIssue[] = [];
    // 反射:前两只浪高仪(沿 x 向)
    const order = [...s.gauges].sort((a, b) => a.x - b.x);
    const ia = s.gauges.indexOf(order[0]);
    const ib = s.gauges.indexOf(order[1]);
    const refl = engine.measureReflection(Math.min(ia, ib), Math.max(ia, ib));
    if (refl) {
      if (refl.reflectedHeight > rules.reflectionWaveLimit) {
        issues.push({
          level: 'danger',
          code: 'REFLECT_H',
          message: `池边反射波高 ${refl.reflectedHeight.toFixed(3)}m 超过限值 ${rules.reflectionWaveLimit}m`,
          detail: `入射 Hi=${refl.incidentHeight.toFixed(3)}m,拟合残差 ${refl.residual.toFixed(3)}`,
        });
      }
      if (refl.reflectionCoefficient > rules.reflectionCoeffLimit) {
        issues.push({
          level: 'warn',
          code: 'REFLECT_KR',
          message: `反射系数 Kr=${refl.reflectionCoefficient.toFixed(2)} 超过限值 ${rules.reflectionCoeffLimit}`,
        });
      }
    }
    // 越浪:全部浪高仪峰值
    let maxCrest = -Infinity;
    let atGauge = -1;
    s.gauges.forEach((_, i) => {
      const m = engine.measureGauge(i, rules.simDuration);
      if (m && m.crestMax > maxCrest) {
        maxCrest = m.crestMax;
        atGauge = i;
      }
    });
    const allowable = s.pool.wallFreeboard - rules.freeboardMargin;
    if (maxCrest > allowable) {
      issues.push({
        level: 'danger',
        code: 'OVERTOP',
        message: `浪高仪 #${atGauge + 1} 峰值 ${maxCrest.toFixed(3)}m 超过安全水位 ${allowable.toFixed(3)}m(池壁超高 − 余量)`,
      });
    }
    const bp = engine.breakPoint();
    if (bp.x !== null && bp.x > s.pool.length - 1.5) {
      issues.push({ level: 'warn', code: 'BREAK_WALL', message: `破碎点距对岸仅 ${(s.pool.length - bp.x).toFixed(1)}m,能量直接冲击池壁` });
    }
    if (issues.length === 0) {
      issues.push({ level: 'info', code: 'OK', message: '动态检查未发现超限项' });
    }
    const hasDanger = issues.some((i) => i.level === 'danger');
    resultHost.replaceChildren(
      card(
        `检查结论 ${hasDanger ? '· 存在报警' : '· 通过'}`,
        badge(hasDanger ? '不通过' : '通过', hasDanger ? 'danger' : 'ok'),
        h('div', { class: 'check-list' }, ...issues.map(row)),
        refl
          ? h('div', { class: 'kv' },
              kv('入射波高 Hi', `${refl.incidentHeight.toFixed(3)} m`),
              kv('反射波高 Hr', `${refl.reflectedHeight.toFixed(3)} m`),
              kv('反射系数 Kr', refl.reflectionCoefficient.toFixed(3)),
              kv('主频', `${refl.frequency.toFixed(3)} Hz`),
            )
          : h('p', { class: 'muted' }, '反射分解样本不足'),
        h('p', { class: 'muted small' }, `模拟 ${rules.simDuration}s 用时 ${wallSec.toFixed(1)}s(实时率 ${(rules.simDuration / wallSec).toFixed(2)}×)`),
      ),
    );
  }
}

function row(i: SafetyIssue) {
  const tone = i.level === 'danger' ? 'danger' : i.level === 'warn' ? 'warn' : 'info';
  return h('div', { class: `check-row check-${i.level}` },
    badge(i.level === 'danger' ? '超限' : i.level === 'warn' ? '注意' : '信息', tone),
    h('div', {}, h('div', {}, i.message), i.detail ? h('div', { class: 'muted small' }, i.detail) : null),
  );
}

function kv(k: string, v: string) {
  return h('div', { class: 'kv-row' }, h('span', { class: 'kv-k' }, k), h('span', { class: 'kv-v' }, v));
}
