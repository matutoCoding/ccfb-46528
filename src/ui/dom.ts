// 极简 hyperscript DOM 辅助（无框架）
export type Child = Node | string | number | null | undefined | false | Child[];

export interface ElProps {
  class?: string;
  className?: string;
  style?: string | Record<string, string | number>;
  dataset?: Record<string, string | number>;
  html?: string;
  text?: string;
  events?: Record<string, EventListenerOrEventListenerObject>;
  attrs?: Record<string, string | number | boolean>;
  /** 常见属性直接透传 */
  [key: string]: unknown;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElProps | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  applyProps(el, props ?? {});
  for (const c of children) appendChild(el, c);
  return el as HTMLElementTagNameMap[K];
}

/** 创建 SVG 元素（用于图表/示意图） */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: (SVGElement | string)[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) {
    if (typeof c === 'string') el.appendChild(document.createTextNode(c));
    else el.appendChild(c);
  }
  return el as SVGElementTagNameMap[K];
}

function applyProps(el: HTMLElement, props: ElProps): void {
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class' || key === 'className') {
      el.className = String(value);
    } else if (key === 'style') {
      if (typeof value === 'string') el.setAttribute('style', value);
      else {
        const rec = value as Record<string, string | number>;
        for (const [sk, sv] of Object.entries(rec)) {
          (el.style as unknown as Record<string, string>)[sk] = String(sv);
        }
      }
    } else if (key === 'dataset') {
      for (const [dk, dv] of Object.entries(value as Record<string, string | number>)) {
        el.dataset[dk] = String(dv);
      }
    } else if (key === 'html') {
      el.innerHTML = String(value);
    } else if (key === 'text') {
      el.textContent = String(value);
    } else if (key === 'events') {
      for (const [ev, handler] of Object.entries(value as Record<string, EventListener>)) {
        el.addEventListener(ev, handler);
      }
    } else if (key === 'attrs') {
      for (const [ak, av] of Object.entries(value as Record<string, string | number | boolean>)) {
        el.setAttribute(ak, String(av));
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key === 'value') {
      (el as HTMLInputElement).value = String(value);
    } else if (key === 'checked') {
      (el as HTMLInputElement).checked = Boolean(value);
    } else if (key === 'disabled') {
      (el as HTMLButtonElement).disabled = Boolean(value);
    } else if (key === 'selected') {
      (el as HTMLOptionElement).selected = Boolean(value);
    } else if (key === 'href' || key === 'src' || key === 'placeholder' || key === 'title' ||
      key === 'alt' || key === 'for' || key === 'name' || key === 'type' || key === 'min' ||
      key === 'max' || key === 'step' || key === 'accept' || key === 'rows' || key === 'cols' ||
      key === 'role' || key === 'ariaLabel' || key === 'id' || key === 'colspan' || key === 'rowspan') {
      if (key === 'ariaLabel') el.setAttribute('aria-label', String(value));
      else el.setAttribute(key === 'for' ? 'for' : key, String(value));
    } else {
      // 兜底：作为属性设置
      try {
        (el as unknown as Record<string, unknown>)[key] = value;
      } catch {
        el.setAttribute(key, String(value));
      }
    }
  }
}

export function appendChild(el: HTMLElement, c: Child): void {
  if (Array.isArray(c)) {
    for (const cc of c) appendChild(el, cc);
    return;
  }
  if (c === null || c === undefined || c === false) return;
  if (typeof c === 'string' || typeof c === 'number') {
    el.appendChild(document.createTextNode(String(c)));
  } else {
    el.appendChild(c);
  }
}

/** 清空元素 */
export function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** 简单 toast */
let toastContainer: HTMLDivElement | null = null;
export function toast(message: string, type: 'info' | 'ok' | 'warn' | 'error' = 'info', ms = 3200): void {
  if (!toastContainer) {
    toastContainer = h('div', { class: 'toast-container', attrs: { 'aria-live': 'polite' } });
    document.body.appendChild(toastContainer);
  }
  const t = h('div', { class: `toast toast-${type}` }, message);
  toastContainer.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  window.setTimeout(() => {
    t.classList.remove('show');
    window.setTimeout(() => t.remove(), 300);
  }, ms);
}

/** 带数字格式化 */
export function fmt(n: number | null | undefined, d = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toFixed(d);
}

export function pct(n: number | null | undefined, d = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(d)}%`;
}
