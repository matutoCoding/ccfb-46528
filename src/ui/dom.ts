/** 极简 DOM 构建辅助:h 标签 + 样式集中在 styles.css */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | EventListener | undefined> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (k === 'html') {
      el.innerHTML = String(v);
    } else {
      el.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el: HTMLElement) {
  el.replaceChildren();
}

export function field(label: string, input: HTMLElement, hint?: string) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, hint ? h('em', { class: 'field-hint' }, hint) : null);
}

export function numInput(value: number, onInput: (v: number) => void, opts: { min?: number; max?: number; step?: number; disabled?: boolean } = {}) {
  const el = h('input', {
    type: 'number',
    class: 'input',
    value: String(value),
    step: opts.step ?? 0.01,
    ...(opts.min !== undefined ? { min: opts.min } : {}),
    ...(opts.max !== undefined ? { max: opts.max } : {}),
    ...(opts.disabled ? { disabled: true } : {}),
  }) as HTMLInputElement;
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    if (Number.isFinite(v)) onInput(v);
  });
  return el;
}

export function textInput(value: string, onInput: (v: string) => void) {
  const el = h('input', { type: 'text', class: 'input', value }) as HTMLInputElement;
  el.addEventListener('input', () => onInput(el.value));
  return el;
}

export function selectInput<T extends string>(value: T, options: [T, string][], onInput: (v: T) => void) {
  const el = h('select', { class: 'input' }, ...options.map(([v, label]) => h('option', { value: v, ...(v === value ? { selected: true } : {}) }, label))) as HTMLSelectElement;
  el.addEventListener('change', () => onInput(el.value as T));
  return el;
}

export function btn(label: string, onClick: () => void, kind: 'primary' | 'ghost' | 'danger' = 'ghost') {
  return h('button', { class: `btn btn-${kind}`, onclick: onClick }, label);
}

export function badge(text: string, tone: 'ok' | 'warn' | 'danger' | 'info' = 'info') {
  return h('span', { class: `badge badge-${tone}` }, text);
}

export function card(title: string, ...children: (Node | string | false | null | undefined)[]) {
  return h('section', { class: 'card' }, h('header', { class: 'card-title' }, title), h('div', { class: 'card-body' }, ...children));
}

export function toast(msg: string, tone: 'ok' | 'err' = 'ok') {
  const t = h('div', { class: `toast toast-${tone}` }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, 2600);
}

/** 2D 折线图(canvas) */
export function lineChart(canvas: HTMLCanvasElement, series: { label: string; color: string; data: Float32Array }[], dt: number) {
  const ctx = canvas.getContext('2d')!;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth * dpr;
  const hgt = canvas.clientHeight * dpr;
  if (canvas.width !== w) {
    canvas.width = w;
    canvas.height = hgt;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  ctx.clearRect(0, 0, W, H);
  let min = Infinity;
  let max = -Infinity;
  for (const s of series) for (let i = 0; i < s.data.length; i++) {
    min = Math.min(min, s.data[i]);
    max = Math.max(max, s.data[i]);
  }
  if (!Number.isFinite(min)) {
    min = -1;
    max = 1;
  }
  if (max - min < 1e-6) max = min + 1;
  const pad = 8;
  // 零线
  const zY = pad + (max / (max - min)) * (H - 2 * pad);
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(pad, zY);
  ctx.lineTo(W - pad, zY);
  ctx.stroke();
  ctx.setLineDash([]);
  for (const s of series) {
    if (s.data.length < 2) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < s.data.length; i++) {
      const x = pad + (i / (s.data.length - 1)) * (W - 2 * pad);
      const y = pad + ((max - s.data[i]) / (max - min)) * (H - 2 * pad);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = '11px system-ui';
  ctx.fillText(`${max.toFixed(2)}m`, pad, pad + 8);
  ctx.fillText(`${min.toFixed(2)}m`, pad, H - pad);
  ctx.fillText(`窗口 ${(series[0]?.data.length ?? 0) * dt}s`, W - 90, H - pad);
}
