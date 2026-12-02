// WebGPU 专项验证：有头系统 Chrome（真实 GPU / WARP），探测 WebGPU 并截图自研渲染
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const shotDir = resolve(__dirname, 'shots');
mkdirSync(shotDir, { recursive: true });
const BASE = process.env.SMOKE_URL || 'http://127.0.0.1:4176/';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const headed = process.env.HEADLESS === '0' ? false : true; // 默认有头，便于真实 GPU

const logs = [];
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: headed,
  args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--ignore-gpu-blocklist', '--no-sandbox'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text().slice(0, 500)}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${String(e).slice(0, 500)}`));

const diag = {};
try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.__WAVEFORGE__), { timeout: 120000 });
  await page.waitForSelector('canvas', { timeout: 120000 });

  diag.webgpuInPage = await page.evaluate(async () => {
    const out = { hasGpu: Boolean(navigator.gpu) };
    if (navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        out.adapter = adapter ? {
          vendor: adapter.info?.vendor ?? 'unknown',
          architecture: adapter.info?.architecture ?? '',
          device: adapter.info?.device ?? '',
          description: (adapter.info?.description ?? '').slice(0, 120),
          isFallback: adapter.isFallbackAdapter,
        } : null;
      } catch (e) { out.adapterError = String(e); }
    }
    return out;
  });
  console.log('WebGPU 探测:', JSON.stringify(diag.webgpuInPage, null, 2));

  await page.waitForTimeout(12000);
  const kindText = await page.evaluate(() => {
    const b = document.querySelector('.page-actions .badge');
    return b ? b.textContent.trim() : null;
  });
  diag.kindBadge = kindText;
  const fpsText = await page.textContent('#hud-fps').catch(() => '');
  diag.fps = parseFloat(fpsText);

  const metrics = await page.evaluate(async () => {
    const api = window.__WAVEFORGE__;
    api.seek(18);
    await new Promise((r) => setTimeout(r, 400));
    return api.getMetrics();
  });
  diag.metrics = metrics ? { h: metrics.height, err: metrics.heightErrorPct, period: metrics.period, breakX: metrics.breakX, edge: metrics.edgeHeights } : null;

  await page.screenshot({ path: `${shotDir}/webgpu-preview.png` });
  await page.click('button:has-text("冲浪者视角")').catch(() => {});
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${shotDir}/webgpu-surfer.png` });

  writeFileSync(`${shotDir}/webgpu-result.json`, JSON.stringify(diag, null, 2), 'utf8');
  writeFileSync(`${shotDir}/webgpu-console.log`, logs.join('\n'), 'utf8');
  console.log('渲染徽章:', kindText, '| FPS:', fpsText);
  console.log('测量:', JSON.stringify(diag.metrics));
  const wgpuErrors = logs.filter((l) => /WGSL|WebGPU|GPU|Shader|validation|Dawn/i.test(l));
  console.log('GPU 相关日志条数:', wgpuErrors.length);
  wgpuErrors.slice(0, 25).forEach((l) => console.log('  ', l.slice(0, 220)));
} catch (e) {
  diag.fatal = String(e && e.stack ? e.stack : e);
  writeFileSync(`${shotDir}/webgpu-result.json`, JSON.stringify(diag, null, 2), 'utf8');
  writeFileSync(`${shotDir}/webgpu-console.log`, logs.join('\n'), 'utf8');
  console.error('WebGPU 检查异常:', e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
