// 应用外壳：顶部导航 + 哈希路由 + 启动（IndexedDB 读取 / 首次播种并标定）+ 全局 API
import './styles.css';
import { h } from './ui/dom';
import { store, bus } from './state/store';
import { APP_NAME, APP_VERSION, DEFAULT_MACHINE, DEFAULT_POOL, DEFAULT_SAFETY } from './core/defaults';
import { kvSet } from './core/db';
import { createSeedPrograms, calibrateProgram, buildStressProgram } from './sim/programs';
import { runSafetyScan } from './sim/analysis';
import type { WaveForgeAPI } from './core/types';
import { renderPoolPage } from './pages/pool';
import { renderMachinePage } from './pages/machine';
import { renderEditorPage } from './pages/editor';
import { renderPreviewPage, activePreview } from './pages/preview';
import { renderSafetyPage } from './pages/safety';
import { renderCoursesPage } from './pages/courses';

type RouteId = 'pool' | 'machine' | 'editor' | 'preview' | 'safety' | 'courses';

const NAV: { id: RouteId; label: string; ico: string; render: (c: HTMLElement) => () => void }[] = [
  { id: 'pool', label: '池体', ico: '🏊', render: renderPoolPage },
  { id: 'machine', label: '造浪机', ico: '⚙️', render: renderMachinePage },
  { id: 'editor', label: '浪型编排', ico: '🎛️', render: renderEditorPage },
  { id: 'preview', label: '水面预演', ico: '🌊', render: renderPreviewPage },
  { id: 'safety', label: '安全检查', ico: '🚨', render: renderSafetyPage },
  { id: 'courses', label: '课程', ico: '📚', render: renderCoursesPage },
];

function parseHash(): RouteId {
  const hsh = location.hash.replace(/^#\/?/, '').split('?')[0];
  return (NAV.some((n) => n.id === hsh) ? hsh : 'preview') as RouteId;
}

function showBoot(): { box: HTMLElement; msg: HTMLElement; bar: HTMLElement } {
  const app = document.getElementById('app')!;
  const msg = h('p', { id: 'boot-msg' }, '正在启动 WaveForge…');
  const bar = h('div', { class: 'boot-bar' }, h('i'));
  const box = h('div', { class: 'boot-screen' },
    h('div', { class: 'boot-box' },
      h('div', { class: 'boot-mark' }, '浪'),
      h('h1', null, APP_NAME),
      h('p', { style: { letterSpacing: '0.2em', fontSize: '12px', color: 'var(--text-faint)' } }, 'WAVE POOL CHOREOGRAPHY & PREVIEW'),
      msg, bar,
    ));
  app.appendChild(box);
  return { box, msg, bar };
}

async function bootstrap(): Promise<void> {
  const boot = showBoot();
  const setMsg = (m: string): void => { boot.msg.textContent = m; };

  try {
    await store.loadFromDB();

    if (store.state.programs.length === 0) {
      setMsg('首次启动：正在建立 32 板测试池 P-32…');
      await new Promise((r) => setTimeout(r, 80));
      // 持久化默认配置
      await kvSet('pool', store.state.pool);
      await kvSet('machine', store.state.machine);
      await kvSet('safety', store.state.safety);

      setMsg('正在生成三套课程浪型并逐套闭环标定浪高（约 10 秒）…');
      const seeds = await createSeedPrograms(
        store.state.pool, store.state.machine, store.state.safety,
        (m) => { setMsg(m.length > 60 ? m.slice(0, 60) + '…' : m); },
      );
      for (const p of seeds) {
        await store.upsertProgram(p);
      }
      store.markSeededFlag();
      setMsg('出厂课程已就绪，正在进入预演…');
      await new Promise((r) => setTimeout(r, 300));
    }

    boot.box.remove();
    renderShell();
    installGlobalAPI();

    // 确保有默认路由并立即渲染（hashchange 若随后触发，route 内部会先 cleanup 上一页，安全）
    if (!location.hash) location.hash = '#/preview';
    route();
  } catch (e) {
    console.error('启动失败', e);
    setMsg(`启动出错：${String(e)}（请刷新或检查 IndexedDB）`);
  }
}

let pageCleanup: (() => void) | null = null;
let pageHost: HTMLElement | null = null;

function renderShell(): void {
  const app = document.getElementById('app')!;
  app.innerHTML = '';

  const hudKind = h('span', { class: 'badge', id: 'hud-kind' }, h('span', { class: 'dot' }), '渲染待启动');
  const hudFps = h('span', { class: 'badge fps', id: 'hud-fps', style: { display: 'none' } }, '-- FPS');

  const nav = h('nav', { class: 'nav-tabs', attrs: { 'aria-label': '主导航' } });
  for (const n of NAV) {
    const tab = h('button', {
      class: 'nav-tab',
      dataset: { route: n.id },
      events: { click: () => { location.hash = `#/${n.id}`; } },
    }, h('span', { class: 'nav-ico' }, n.ico), n.label);
    nav.appendChild(tab);
  }

  const topbarMeta = h('div', { class: 'topbar-meta', id: 'topbar-meta' }, hudKind, hudFps);
  const topbar = h('header', { class: 'topbar' },
    h('div', { class: 'brand', events: { click: () => { location.hash = '#/preview'; } } },
      h('div', { class: 'brand-mark' }, '浪'),
      h('div', { class: 'brand-text' }, h('b', null, '浪谱 WaveForge'), h('span', null, 'WAVE POOL STUDIO')),
    ),
    nav,
    topbarMeta,
  );

  pageHost = h('main', { id: 'page-host' });
  app.append(topbar, pageHost);

  bus.on('preview-hud', (payload) => {
    const hud = payload as { fps?: number; kind?: string } | undefined;
    if (hud?.kind) {
      hudKind.className = `badge ${hud.kind}`;
      hudKind.innerHTML = hud.kind === 'webgpu'
        ? '<span class="dot"></span> WebGPU'
        : '<span class="dot"></span> Canvas2D';
    }
    if (typeof hud?.fps === 'number') {
      hudFps.style.display = '';
      hudFps.textContent = `${hud.fps.toFixed(0)} FPS`;
      hudFps.classList.toggle('low', hud.fps < 45);
    }
  });

  window.addEventListener('hashchange', route);
}

function route(): void {
  if (!pageHost) return;
  const id = parseHash();
  // 顶栏渲染/FPS 徽章仅在预演页显示（避免离开后残留旧值）
  const meta = document.getElementById('topbar-meta');
  if (meta) meta.style.display = id === 'preview' ? '' : 'none';
  // 更新导航高亮
  document.querySelectorAll<HTMLElement>('.nav-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.route === id);
  });
  // 清理上一页
  try { pageCleanup?.(); } catch (e) { console.error(e); }
  pageCleanup = null;
  pageHost.innerHTML = '';
  const navItem = NAV.find((n) => n.id === id)!;
  try {
    pageCleanup = navItem.render(pageHost);
  } catch (e) {
    console.error('页面渲染失败', e);
    pageHost.appendChild(h('div', { class: 'page' }, h('div', { class: 'card' }, `页面「${navItem.label}」渲染失败：${String(e)}`)));
  }
  window.scrollTo(0, 0);
}

function installGlobalAPI(): void {
  const api: WaveForgeAPI = {
    version: APP_VERSION,
    getState: () => ({
      pool: store.state.pool,
      machine: store.state.machine,
      safety: store.state.safety,
      programs: store.state.programs,
      currentProgramId: store.state.currentProgramId,
    }),
    listPrograms: () => store.state.programs,
    loadProgram: (id: string) => {
      store.setCurrentProgram(id);
      location.hash = '#/preview';
    },
    play: () => { activePreview?.setPlaying(true); },
    pause: () => { activePreview?.setPlaying(false); },
    seek: (t: number) => { activePreview?.seekTo(t); },
    getMetrics: () => activePreview?.getMetrics() ?? null,
    runSafety: async (programId?: string) => {
      const p = programId ? store.getProgram(programId) : store.getProgram();
      const program = p ?? buildStressProgram(store.state.pool, store.state.machine);
      return runSafetyScan(program, store.state.pool, store.state.machine, store.state.safety);
    },
    calibrate: async (programId?: string) => {
      const p = programId ? store.getProgram(programId) : store.getProgram();
      if (!p) throw new Error('未找到程序');
      const cal = calibrateProgram(p, store.state.pool, store.state.machine, store.state.safety, { iterations: 3, tail: 10 });
      await store.upsertProgram(cal.program);
      return cal.program;
    },
  };
  window.__WAVEFORGE__ = api;
  // 便于自动化断言
  (window as unknown as { __WAVEFORGE_BOOT__: boolean }).__WAVEFORGE_BOOT__ = true;
}

// 启动
void bootstrap();

// 供类型/调试引用默认值
export { DEFAULT_POOL, DEFAULT_MACHINE, DEFAULT_SAFETY };
