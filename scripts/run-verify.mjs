// 验证脚本入口：用 esbuild（随 vite 安装）把 TS 验证程序打包为 ESM 后用 Node 运行。
// 用法: npm run verify
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { rmSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = process.cwd();
const outDir = resolve(root, 'node_modules/.cache/waveverify');
mkdirSync(outDir, { recursive: true });
const outfile = resolve(outDir, 'verify.mjs');

await build({
  entryPoints: [resolve(root, 'scripts/verify-accuracy.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
});

try {
  await import(pathToFileURL(outfile).href);
} finally {
  // 保留产物以便排查；缓存目录在 node_modules 内
  rmSync(resolve(outDir, 'verify.mjs'), { force: true });
}
