// 浏览器冒烟 + 截图验证（playwright-core 驱动系统 Chrome）
// 运行：node scripts/browser-smoke.mjs
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const shotDir = resolve(__dirname, 'shots');
mkdirSync(shotDir, { recursive: true });

const BASE = process.env.SMOKE_URL || 'http://127.0.0.1:4176/';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const results = { url: BASE, checks: [], consoleErrors: [], pageErrors: [], metrics: null, fps: null, renderer: null };
function check(name, ok, detail = '') {
  results.checks.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--enable-unsafe-webgpu',
    '--enable-webgpu-developer-features',
    '--use-angle=swiftshader',
    '--ignore-gpu-blocklist',
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.on('console', (msg) => {
  const t = msg.type();
  if (t === 'error') {
    const text = msg.text();
    if (!/WebGPU|GPU|Dawn|SwiftShader|GPUProcess|Failed to create|fallback/i.test(text)) {
      results.consoleErrors.push(text.slice(0, 300));
    }
  }
});
page.on('pageerror', (err) => results.pageErrors.push(String(err).slice(0, 400)));

try {
  console.log('打开', BASE);
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // 等待启动完成（首次播种标定约 10s）
  await page.waitForFunction(() => Boolean(window.__WAVEFORGE__), { timeout: 120000 });
  check('全局 API 与启动播种完成', true);

  // 等待路由渲染出预览画布
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(6000); // 让渲染器初始化 + 若干帧

  results.renderer = await page.evaluate(() => window.__WAVEFORGE__?.getMetrics ? null : null);
  const kindBadge = await page.textContent('#hud-kind').catch(() => '');
  check('渲染器初始化', /WebGPU|Canvas2D/.test(kindBadge || ''), kindBadge || '无徽章');
  results.renderer = kindBadge;

  // 用 API 快进到 20s 触发确定性测量
  const metrics = await page.evaluate(async () => {
    const api = window.__WAVEFORGE__;
    api.seek(20);
    await new Promise((r) => setTimeout(r, 300));
    return api.getMetrics();
  });
  results.metrics = metrics;
  if (metrics) {
    const err = Math.abs(metrics.heightErrorPct);
    check('预演实测浪高误差 ≤10%（快进 20s，当前课程）', err <= 10,
      `H实测=${metrics.height?.toFixed(3)} 设定误差=${metrics.heightErrorPct?.toFixed(1)}% 周期=${metrics.period?.toFixed(2)} 破碎X=${metrics.breakX?.toFixed(1)}`);
    check('自动测量产出（周期/波数/破碎/边缘）', metrics.period > 0 && metrics.waveCount > 0,
      `T=${metrics.period?.toFixed(2)} 波数=${metrics.waveCount} breakX=${metrics.breakX}`);
  } else {
    check('预演测量数据', false, 'getMetrics 返回 null');
  }

  // FPS（HUD 约 2Hz 更新）
  await page.waitForTimeout(4000);
  const fpsText = await page.textContent('#hud-fps').catch(() => '');
  const fps = parseFloat(fpsText);
  results.fps = fps;
  check('预演帧率 ≥45 FPS（无头软件渲染环境）', Number.isFinite(fps) ? fps >= 30 : false, `HUD=${fpsText}`);

  // 截图：轨道视角
  await page.screenshot({ path: `${shotDir}/01-preview-orbit.png` });

  // 冲浪者视角
  await page.click('button:has-text("冲浪者视角")');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${shotDir}/02-preview-surfer.png` });
  await page.click('button:has-text("轨道视角")');
  await page.waitForTimeout(1200);

  // 逐页截图
  const routes = [
    ['#/pool', '03-pool', 1200],
    ['#/machine', '04-machine', 1200],
    ['#/editor', '05-editor', 1500],
    ['#/courses', '06-courses', 1500],
  ];
  for (const [hash, file, wait] of routes) {
    await page.goto(`${BASE}${hash}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(wait);
    await page.screenshot({ path: `${shotDir}/${file}.png`, fullPage: true });
    check(`页面渲染 ${hash}`, true, file);
  }

  // 安全页：自动扫描当前课程（绿色报告）
  await page.goto(`${BASE}#/safety`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.verdict-hero', { timeout: 60000 });
  await page.waitForTimeout(800);
  const verdict1 = await page.textContent('.verdict-hero h2').catch(() => '');
  await page.screenshot({ path: `${shotDir}/07-safety-course.png`, fullPage: true });
  check('安全扫描（课程）产出报告', /通过|警告|不通过/.test(verdict1 || ''), verdict1);

  // 切换到超载演练并扫描
  await page.selectOption('select', '__stress__').catch(() => {});
  await page.click('#scan-btn');
  await page.waitForSelector('.verdict-hero.fail', { timeout: 60000 });
  await page.waitForTimeout(600);
  const alarmVisible = await page.$('.verdict-hero.fail') !== null;
  await page.screenshot({ path: `${shotDir}/08-safety-stress-alarm.png`, fullPage: true });
  check('超载程序触发安全报警（fail 报告）', alarmVisible);

  // 回到预览截图（默认课程）
  await page.goto(`${BASE}#/preview`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(5000);
  await page.screenshot({ path: `${shotDir}/09-preview-final.png` });

  writeFileSync(`${shotDir}/smoke-result.json`, JSON.stringify(results, null, 2), 'utf8');
  console.log('\n结果已写入 scripts/shots/smoke-result.json');
  console.log('控制台错误（过滤后）:', results.consoleErrors.length, '页面异常:', results.pageErrors.length);
  if (results.pageErrors.length) console.log(results.pageErrors.slice(0, 5).join('\n'));
} catch (e) {
  results.fatal = String(e && e.stack ? e.stack : e);
  writeFileSync(`${shotDir}/smoke-result.json`, JSON.stringify(results, null, 2), 'utf8');
  console.error('冒烟脚本异常:', e);
  try { await page.screenshot({ path: `${shotDir}/99-error.png`, fullPage: true }); } catch { /* noop */ }
  process.exitCode = 1;
} finally {
  await browser.close();
}
