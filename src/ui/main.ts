import { bootstrap, appStore } from './appState';
import { parseHash, ROUTES, type Route } from './store';
import { h } from './dom';
import { renderPoolPage } from './pages/poolPage';
import { renderMachinePage } from './pages/machinePage';
import { renderTimelinePage } from './pages/timelinePage';
import { renderPreviewPage } from './pages/previewPage';
import { renderSafetyPage } from './pages/safetyPage';
import { renderCoursesPage } from './pages/coursesPage';
import { renderValidationPage } from './pages/validationPage';
import './styles.css';

const PAGE_TITLE: Record<Route, string> = {
  pool: '池体建模',
  machine: '造浪机',
  timeline: '浪型编排',
  preview: '水面预演',
  safety: '安全检查',
  courses: '课程程序',
};

let cleanup: (() => void) | undefined;
let rerenderTimer = 0;
let lastRoute = '';

function renderShell() {
  const route = parseHash();
  if (route === lastRoute && (route === 'preview' || route === 'safety' || route === ('validation' as Route))) {
    return; // 有独立运行生命周期的页面不随 store 整体重挂载
  }
  lastRoute = route;
  const app = document.getElementById('app')!;
  app.replaceChildren();
  const nav = h('nav', { class: 'side-nav' },
    h('div', { class: 'brand' }, h('div', { class: 'brand-mark' }, '∿'), h('div', {}, h('strong', {}, 'WaveForge'), h('div', { class: 'brand-sub' }, '造浪池编排预演'))),
    ...ROUTES.map((r) =>
      h('a', {
        class: `nav-item ${r.id === route ? 'active' : ''}`,
        href: `#/${r.id}`,
      }, h('span', { class: 'nav-icon' }, r.icon), r.label),
    ),
    h('a', {
      class: `nav-item nav-extra ${location.hash === '#/validation' ? 'active' : ''}`,
      href: '#/validation',
    }, h('span', { class: 'nav-icon' }, '✓'), '理论校核台'),
    h('div', { class: 'nav-foot' }, h('span', { class: 'dot' }), 'WebGPU 计算引擎'),
  );

  const main = h('main', { class: 'main-area' },
    h('header', { class: 'top-bar' }, h('h1', {}, PAGE_TITLE[route] ?? '理论校核台'), h('span', { class: 'muted small' }, appStore.value.pool.name)),
    h('div', { class: 'page-host', id: 'page-host' }),
  );
  app.append(nav, main);

  cleanup?.();
  cleanup = undefined;
  const host = document.getElementById('page-host')!;
  switch (route) {
    case 'pool': renderPoolPage(host); break;
    case 'machine': renderMachinePage(host); break;
    case 'timeline': renderTimelinePage(host); break;
    case 'preview': cleanup = renderPreviewPage(host) ?? undefined; break;
    case 'safety': renderSafetyPage(host); break;
    case 'courses': renderCoursesPage(host); break;
    default:
      if (location.hash === '#/validation') renderValidationPage(host);
      else renderPoolPage(host);
  }
}

async function main() {
  await bootstrap();
  if (!location.hash) location.hash = '#/pool';
  renderShell();
  window.addEventListener('hashchange', () => {
    lastRoute = ''; // 强制允许切换
    renderShell();
  });
  appStore.subscribe(() => {
    const route = parseHash();
    if (route === 'pool' || route === 'timeline' || route === 'courses' || route === 'machine') {
      // 合并连续保存(如拖动数字输入),避免高频重挂载
      window.clearTimeout(rerenderTimer);
      rerenderTimer = window.setTimeout(() => renderShell(), 120);
    }
  });
}

void main();
