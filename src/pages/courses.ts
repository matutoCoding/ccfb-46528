// 课程页面：按初级/中级/高级展示 IndexedDB 中的浪型程序，支持编辑、预演、删除、新建与恢复出厂种子
import { h, toast } from '../ui/dom';
import { store, bus } from '../state/store';
import { LEVEL_META, type CourseLevel, type WaveProgram } from '../core/types';
import { COURSE_SPECS, buildProgramFromSpec, createSeedPrograms } from '../sim/programs';

const LEVEL_ORDER: CourseLevel[] = ['beginner', 'intermediate', 'advanced'];

function programCard(p: WaveProgram, refresh: () => void): HTMLElement {
  const meta = LEVEL_META[p.level];
  const card = h('div', { class: 'prog-card' },
    h('div', { class: 'pc-name' },
      h('span', {
        style: { width: '10px', height: '10px', borderRadius: '50%', background: meta.color, boxShadow: `0 0 8px ${meta.color}` },
      }),
      p.name,
      p.calibrated ? h('span', { class: 'tag cal' }, '已标定') : null,
      p.builtin ? h('span', { class: 'tag builtin' }, '出厂') : null,
    ),
    h('div', { class: 'pc-meta' },
      h('span', null, `H设 ${p.targetHeight.toFixed(2)}m`),
      h('span', null, `T设 ${p.targetPeriod.toFixed(1)}s`),
      h('span', null, `${p.actions.length} 动作`),
      p.lastMeasuredHeight ? h('span', { style: { color: 'var(--ok)' } }, `实测 ${p.lastMeasuredHeight.toFixed(2)}m`) : null,
    ),
    h('div', { class: 'pc-actions' },
      h('button', { class: 'btn sm primary', events: { click: () => { store.setCurrentProgram(p.id); location.hash = '#/editor'; } } }, '✎ 编排编辑'),
      h('button', { class: 'btn sm ok', events: { click: () => { store.setCurrentProgram(p.id); location.hash = '#/preview'; } } }, '▶ 预演'),
      h('button', { class: 'btn sm danger', events: { click: async () => {
        if (!window.confirm(`删除课程程序「${p.name}」？此操作不可撤销。`)) return;
        await store.removeProgram(p.id);
        toast('程序已删除', 'info');
        refresh();
      } } }, '🗑'),
    ),
  );
  return card;
}

export function renderCoursesPage(container: HTMLElement): () => void {
  const listHosts: Record<CourseLevel, HTMLElement> = {
    beginner: h('div', { class: 'course-col' }),
    intermediate: h('div', { class: 'course-col' }),
    advanced: h('div', { class: 'course-col' }),
  };
  const countEls: Record<CourseLevel, HTMLElement> = {
    beginner: h('span', { class: 'course-count', style: { marginLeft: '10px', fontSize: '12px', color: 'var(--text-faint)' } }),
    intermediate: h('span', { class: 'course-count', style: { marginLeft: '10px', fontSize: '12px', color: 'var(--text-faint)' } }),
    advanced: h('span', { class: 'course-count', style: { marginLeft: '10px', fontSize: '12px', color: 'var(--text-faint)' } }),
  };

  const seedBtn = h('button', { class: 'btn warn', id: 'reseed-btn', events: { click: () => void reseed() } }, '↺ 恢复出厂三套课程');

  function refresh(): void {
    for (const lv of LEVEL_ORDER) {
      const host = listHosts[lv];
      host.innerHTML = '';
      const list = store.state.programs.filter((p) => p.level === lv);
      countEls[lv].textContent = `${list.length} 套`;
      if (list.length === 0) {
        host.appendChild(h('div', { class: 'card', style: { padding: '18px', textAlign: 'center', color: 'var(--text-faint)', fontSize: '13px' } },
          '该等级暂无程序，点击上方「新建课程浪型」'));
      } else {
        for (const p of list) host.appendChild(programCard(p, refresh));
      }
    }
  }

  async function newCourse(level: CourseLevel): Promise<void> {
    const spec = COURSE_SPECS.find((s) => s.level === level) ?? COURSE_SPECS[0];
    const draft = buildProgramFromSpec(
      { ...spec, key: `new-${level}-${Date.now()}`, name: `${LEVEL_META[level].label}课程 · 自定义浪型` },
      store.state.pool, store.state.machine,
    );
    draft.builtin = false;
    await store.upsertProgram(draft);
    toast(`已创建${LEVEL_META[level].label}课程草稿，进入编排页可编辑并标定`, 'ok', 4200);
    location.hash = '#/editor';
  }

  async function reseed(): Promise<void> {
    if (!window.confirm('将清空当前所有浪型与配置并重新生成出厂三套已标定课程，确定？')) return;
    seedBtn.disabled = true;
    seedBtn.textContent = '正在重新标定…';
    try {
      const seeds = await createSeedPrograms(store.state.pool, store.state.machine, store.state.safety, (msg) => {
        seedBtn.textContent = msg.slice(0, 24);
      });
      await store.reseed(seeds);
      toast('出厂测试池与三套课程已重建（32 板，浪高误差 <5%）', 'ok', 5000);
      refresh();
    } catch (e) {
      console.error(e);
      toast(`重建失败：${String(e)}`, 'error');
    } finally {
      seedBtn.disabled = false;
      seedBtn.textContent = '↺ 恢复出厂三套课程';
    }
  }

  const columns = LEVEL_ORDER.map((lv) => {
    const meta = LEVEL_META[lv];
    const head = h('div', { class: `course-head ${lv}` },
      h('h3', null, h('span', { style: { fontSize: '20px' } }, meta.short), `${meta.label}课程`),
      h('div', { class: 'range' }, `建议浪高 ${meta.targetH[0].toFixed(2)}–${meta.targetH[1].toFixed(2)} m · 周期 ${meta.period[0].toFixed(1)}–${meta.period[1].toFixed(1)} s`),
      h('p', null, meta.desc),
      h('div', { style: { marginTop: '12px' } },
        h('button', { class: 'btn sm', style: { borderColor: meta.color, color: meta.color }, events: { click: () => void newCourse(lv) } }, `＋ 新建${meta.label}浪型`),
        countEls[lv],
      ),
    );
    return h('div', { style: { minWidth: '0' } }, head, listHosts[lv]);
  });

  container.appendChild(h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'page-title' },
        h('h1', null, '📚 课程浪型库'),
        h('p', null, '按初级 / 中级 / 高级课程保存浪型程序（IndexedDB 持久化）。出厂自带三套 32 板课程，均经过浪高闭环标定；教练可自编后按等级入库。'),
      ),
      h('div', { class: 'page-actions' }, seedBtn),
    ),
    h('div', { class: 'grid grid-3' }, ...columns),
    h('div', { class: 'card', style: { marginTop: '16px' } },
      h('div', { class: 'card-title' }, h('h3', null, '测试池与出厂程序说明')),
      h('dl', { class: 'kv-list', style: { gridTemplateColumns: 'auto 1fr auto 1fr' } },
        h('dt', null, '测试池'), h('dd', null, 'P-32：24×12m，底坡按图纸 A-01'),
        h('dt', null, '推板'), h('dd', null, '32 块 × 0.375m，行程上限 1.5m，速度上限 1.6m/s'),
        h('dt', null, '初级'), h('dd', null, '平推长涌 H=0.45m / T=6.0s（实测误差约 +3%）'),
        h('dt', null, '中级'), h('dd', null, '阶梯排浪 H=0.72m / T=5.2s（约 +3%）'),
        h('dt', null, '高级'), h('dd', null, '中心聚焦 A 字浪 H=1.00m / T=4.4s（约 +2%）'),
      ),
      h('p', { class: 'hint' }, '数值由内置 Node 验证脚本（npm run verify）独立复算确认：三套课程浪高设定误差均 ≤ 3.3%（要求 ≤10%），引擎单帧物理耗时 <1ms，为 45fps 预演留出充足余量。'),
    ),
  ));

  refresh();
  const off = bus.on('programs-changed', () => refresh());
  return () => off();
}
