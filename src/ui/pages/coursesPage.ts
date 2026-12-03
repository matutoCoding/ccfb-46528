import { activeProgram, appStore, deleteProgram, saveProgram } from '../appState';
import { badge, btn, card, clear, h, toast } from '../dom';
import { emptyProgram } from '../../core/timeline';
import { waveHeightFromStroke } from '../../core/waveTheory';
import { restDepthAt } from '../../core/geometry';
import type { CourseLevel, WaveProgram } from '../../core/types';

const LEVEL_META: Record<CourseLevel, { label: string; tone: 'ok' | 'info' | 'warn'; desc: string }> = {
  beginner: { label: '初级', tone: 'ok', desc: '平直小浪,起板与恢复' },
  intermediate: { label: '中级', tone: 'info', desc: '斜向卷剥,转向切浪' },
  advanced: { label: '高级', tone: 'warn', desc: '脉冲卷浪,管浪动作' },
};

/** 课程:按级别管理浪型程序,支持导入导出 */
export function renderCoursesPage(root: HTMLElement) {
  const s = appStore.value;
  clear(root);

  const levels: CourseLevel[] = ['beginner', 'intermediate', 'advanced'];
  root.append(
    h('div', { class: 'page-head' },
      h('h2', {}, '课程程序库'),
      h('div', { class: 'head-actions' },
        btn('＋ 新建程序', () => void saveProgram(emptyProgram('未命名程序', 'beginner')), 'primary'),
        btn('⬆ 导入 JSON', importJson),
        btn('⬇ 导出全部', exportAll),
      ),
    ),
    h('div', { class: 'course-grid' }, ...levels.map((lv) => levelColumn(lv, s.programs.filter((p) => p.level === lv)))),
  );
}

function levelColumn(level: CourseLevel, programs: WaveProgram[]) {
  const meta = LEVEL_META[level];
  const { pool } = appStore.value;
  const h0 = restDepthAt(pool, pool.length * 0.02);
  return card(
    `${meta.label}课程`,
    h('p', { class: 'muted small' }, meta.desc),
    ...programs.map((p) => {
      const trackCount = Object.keys(p.tracks).length;
      const theoryH = waveHeightFromStroke(peakStroke(p), p.targetPeriod, h0);
      const active = activeProgram()?.id === p.id;
      return h('div', { class: `course-card ${active ? 'active' : ''}` },
        h('div', { class: 'course-card-head' }, h('strong', {}, p.name), badge(meta.label, meta.tone)),
        h('div', { class: 'course-meta' },
          h('span', {}, `目标 H=${p.targetWaveHeight.toFixed(2)}m`),
          h('span', {}, `T=${p.targetPeriod.toFixed(1)}s`),
          h('span', {}, `${p.duration}s`),
          h('span', {}, `${trackCount} 板轨道`),
        ),
        h('div', { class: 'course-meta muted small' }, `理论满幅浪高 ≈ ${theoryH.toFixed(2)}m`),
        p.notes ? h('p', { class: 'muted small course-notes' }, p.notes) : null,
        h('div', { class: 'course-actions' },
          btn(active ? '✓ 当前选用' : '选用', () => appStore.set({ activeProgramId: p.id }), active ? 'ghost' : 'primary'),
          btn('复制', () => {
            const copy: WaveProgram = structuredClone({ ...p, id: `prog_${Date.now().toString(36)}`, name: p.name + ' 副本' });
            void saveProgram(copy);
          }),
          btn('导出', () => exportOne(p)),
          btn('删除', () => {
            if (confirm(`确认删除「${p.name}」?`)) void deleteProgram(p.id);
          }, 'danger'),
        ),
      );
    }),
  );
}

function peakStroke(p: WaveProgram): number {
  let min = Infinity;
  let max = -Infinity;
  for (const frames of Object.values(p.tracks)) {
    for (const f of frames) {
      min = Math.min(min, f.pos);
      max = Math.max(max, f.pos);
    }
  }
  return Number.isFinite(min) ? max - min : 0;
}

function exportOne(p: WaveProgram) {
  download(`waveforge-${p.id}.json`, JSON.stringify(p, null, 2));
  toast('已导出 ' + p.name);
}

function exportAll() {
  download('waveforge-programs.json', JSON.stringify(appStore.value.programs, null, 2));
  toast('已导出全部程序');
}

function importJson() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        const arr: WaveProgram[] = Array.isArray(data) ? data : [data];
        for (const p of arr) {
          if (!p.id || !p.tracks) throw new Error('文件格式不符');
          void saveProgram({ ...p, id: `prog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` });
        }
        toast(`已导入 ${arr.length} 个程序`);
      } catch (err) {
        toast('导入失败:' + (err instanceof Error ? err.message : ''), 'err');
      }
    };
    reader.readAsText(file);
  });
  input.click();
}

function download(name: string, text: string) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
