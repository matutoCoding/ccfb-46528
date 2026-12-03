/** 极简响应式状态容器 */
export class Store<T> {
  private state: T;
  private listeners = new Set<(s: T) => void>();

  constructor(initial: T) {
    this.state = initial;
  }

  get value(): T {
    return this.state;
  }

  set(patch: Partial<T> | ((s: T) => Partial<T>)) {
    const p = typeof patch === 'function' ? patch(this.state) : patch;
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l(this.state));
  }

  replace(next: T) {
    this.state = next;
    this.listeners.forEach((l) => l(this.state));
  }

  subscribe(l: (s: T) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export type Route = 'pool' | 'machine' | 'timeline' | 'preview' | 'safety' | 'courses';

export const ROUTES: { id: Route; label: string; icon: string }[] = [
  { id: 'pool', label: '池体', icon: '▭' },
  { id: 'machine', label: '造浪机', icon: '▥' },
  { id: 'timeline', label: '浪型编排', icon: '∿' },
  { id: 'preview', label: '水面预演', icon: '▶' },
  { id: 'safety', label: '安全检查', icon: '⚠' },
  { id: 'courses', label: '课程', icon: '🎓' },
];

export function parseHash(): Route {
  const h = location.hash.replace('#/', '') as Route;
  return ROUTES.some((r) => r.id === h) ? h : 'pool';
}
