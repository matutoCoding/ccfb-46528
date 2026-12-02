// 强制 Canvas2D 回退渲染的截图验证（--disable-features=WebGPU），确认回退网格修正
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';

const BASE = process.env.SMOKE_URL || 'http://127.0.0.1:4176/';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-features=WebGPU'],
});
const page = await browser.newContext({ viewport: { width: 1440, height: 900 } }).then((c) => c.newPage());
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text().slice(0, 260)}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${String(e).slice(0, 300)}`));
const out = {};
try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.__WAVEFORGE__), { timeout: 150000 });
  await page.waitForSelector('canvas', { timeout: 120000 });
  await page.waitForTimeout(10000);
  out.kind = await page.evaluate(() => document.querySelector('.page-actions .badge')?.textContent?.trim());
  out.hasGpu = await page.evaluate(() => Boolean(navigator.gpu));
  await page.evaluate(() => window.__WAVEFORGE__.seek(16));
  await page.waitForTimeout(1500);
  out.metrics = await page.evaluate(() => { const m = window.__WAVEFORGE__.getMetrics(); return m ? { h: +m.height.toFixed(3), err: +m.heightErrorPct.toFixed(1), breakX: m.breakX, edge: m.edgeHeights } : null; });
  await page.screenshot({ path: 'scripts/shots/final-canvas2d-orbit.png' });
  await page.click('button:has-text("冲浪者视角")');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: 'scripts/shots/final-canvas2d-surfer.png' });
  out.fps = await page.textContent('#hud-fps').catch(() => null);
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e);
  await page.screenshot({ path: 'scripts/shots/final-canvas2d-error.png' }).catch(() => {});
} finally {
  out.logs = logs.slice(-20);
  writeFileSync('scripts/shots/canvas2d-shot.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
}
