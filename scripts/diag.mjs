// 最小路由/挂载诊断
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';

const BASE = process.env.SMOKE_URL || 'http://127.0.0.1:4176/';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const logs = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newContext({ viewport: { width: 1440, height: 900 } }).then((c) => c.newPage());
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${String(e).slice(0, 400)}`));

const out = {};
try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.__WAVEFORGE__), { timeout: 120000 });
  out.afterBootHash = await page.evaluate(() => location.hash);
  await page.waitForTimeout(4000);
  out.hashAfterWait = await page.evaluate(() => location.hash);
  out.canvasCount = await page.locator('canvas').count();
  out.svgCount = await page.locator('svg').count();
  out.pageHostText = (await page.locator('#page-host').innerText().catch(() => '')).slice(0, 300);
  out.navActive = await page.evaluate(() => document.querySelector('.nav-tab.active')?.textContent?.trim());

  // 手动点导航到池体
  await page.click('.nav-tab[data-route="pool"]');
  await page.waitForTimeout(1500);
  out.afterPoolClick = {
    hash: await page.evaluate(() => location.hash),
    svg: await page.locator('#page-host svg').count(),
    text: (await page.locator('#page-host').innerText().catch(() => '')).slice(0, 120),
  };
  // 回预览
  await page.click('.nav-tab[data-route="preview"]');
  await page.waitForTimeout(3000);
  out.afterPreviewClick = {
    hash: await page.evaluate(() => location.hash),
    canvas: await page.locator('canvas').count(),
    kindBadge: await page.textContent('.page-actions .badge').catch(() => null),
  };
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e);
} finally {
  out.logs = logs.slice(-40);
  writeFileSync('scripts/shots/diag.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
}
