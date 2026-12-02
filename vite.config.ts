import { defineConfig } from 'vite';

// 纯前端应用：TypeScript + 自研 WebGPU 水面渲染，无运行时框架依赖。
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
