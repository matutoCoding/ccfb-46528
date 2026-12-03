/**
 * WebGPU 端到端冒烟测试(Playwright + 无头 Chromium/SwiftShader)
 * 验证:设备初始化、WGSL 编译、计算+渲染管线跑通、FPS、测量回读。
 */
import { chromium } from 'playwright';

const BASE = process.env.E2E_BASE ?? 'http://localhost:5247';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: [
      '--enable-unsafe-swiftshader',
      '--enable-webgpu-developer-features',
      '--use-angle=swiftshader',
      '--enable-dawn-features=allow_unsafe_apis',
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`${BASE}/#/preview`, { waitUntil: 'networkidle' });
  await sleep(1500);

  const webgpuAvailable = await page.evaluate(() => typeof navigator.gpu !== 'undefined');
  console.log('navigator.gpu:', webgpuAvailable);
  if (!webgpuAvailable) throw new Error('浏览器未暴露 WebGPU(检查启动参数)');

  // 等待初始化状态消失或显示错误
  await sleep(3000);
  const statusText = await page.locator('.gpu-status').count();
  if (statusText > 0) {
    const txt = await page.locator('.gpu-status').textContent().catch(() => '');
    throw new Error(`WebGPU 初始化未完成/失败: ${txt}`);
  }

  // 点击播放
  await page.getByRole('button', { name: /播放/ }).click();
  await sleep(6000);

  const fpsText = await page.locator('.badge').filter({ hasText: /FPS/ }).textContent().catch(() => '');
  const fps = parseFloat((fpsText.match(/[\d.]+/) || ['0'])[0]);
  console.log('FPS badge:', fpsText.trim(), '->', fps.toFixed(1));

  const timeText = await page.locator('.badge').filter({ hasText: /t=/ }).textContent().catch(() => '');
  console.log('time badge:', timeText.trim());

  // 切到冲浪者跟随视角,验证相机分支不报错
  await page.locator('select').last().selectOption({ index: 0 });
  const camSelect = page.locator('.stage-controls select').first();
  await camSelect.selectOption('surfer');
  await sleep(1500);
  await camSelect.selectOption('top');
  await sleep(1500);
  await camSelect.selectOption('orbit');
  await sleep(1000);

  const gpuErrors = await page.evaluate(() => window.__wgpuErrors ?? []);
  console.log('WebGPU uncaptured errors:', gpuErrors.length);

  // 测量面板是否产出数值
  const measureText = await page.locator('.measure-grid').first().textContent();
  const hasMeasure = /平均浪高/.test(measureText ?? '');
  console.log('测量面板渲染:', hasMeasure);

  await page.screenshot({ path: 'e2e-preview.png' });
  await browser.close();

  const fail = [];
  if (gpuErrors.length) fail.push(`WebGPU 错误 ${gpuErrors.length} 条: ${gpuErrors.slice(0, 3).join(' | ')}`);
  if (pageErrors.length) fail.push(`页面异常: ${pageErrors.slice(0, 3).join(' | ')}`);
  if (consoleErrors.some((t) => /WebGPU|WGSL|GPU|shader/i.test(t))) {
    fail.push(`控制台 GPU 相关错误: ${consoleErrors.filter((t) => /WebGPU|WGSL|GPU|shader/i.test(t)).slice(0, 3).join(' | ')}`);
  }
  if (!hasMeasure) fail.push('测量面板未产出');
  if (!(fps > 0)) fail.push(`FPS 读数异常: ${fpsText}`);

  if (fail.length) {
    console.error('\nE2E 失败:');
    for (const f of fail) console.error(' -', f);
    process.exit(1);
  }
  // 注意:SwiftShader 软件渲染的 FPS 不代表真机 GPU,这里只要求跑通;真机 45FPS 指标见 README
  console.log(`\nE2E 通过:管线跑通,测量正常,软件渲染 FPS=${fps.toFixed(1)}(真机以独立 GPU 为准)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
