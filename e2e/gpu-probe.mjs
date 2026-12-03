import { chromium } from 'playwright';

const combos = [
  { name: 'vulkan-backend', args: ['--ignore-gpu-blocklist', '--enable-features=Vulkan', '--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--enable-dawn-features=allow_unsafe_apis'] },
  { name: 'd3d12-backend', args: ['--ignore-gpu-blocklist', '--enable-features=WebGPU', '--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-dawn-features=allow_unsafe_apis,d3d12'] },
  { name: 'swiftshader-webgpu', args: ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--enable-unsafe-swiftshader', '--enable-features=Vulkan'] },
  { name: 'dawn-vulkan-ss', args: ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--enable-unsafe-swiftshader', '--use-angle=vulkan', '--enable-dawn-features=allow_unsafe_apis,use_vulkan'] },
];

for (const c of combos) {
  let browser;
  try {
    browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--no-sandbox', ...c.args] });
    const page = await browser.newPage();
    await page.goto('about:blank');
    const r = await page.evaluate(async () => {
      if (typeof navigator.gpu === 'undefined') return 'no-gpu-api';
      try {
        const a = await navigator.gpu.requestAdapter();
        if (!a) return 'no-adapter';
        await a.requestDevice();
        return 'device-ok ' + (a.info ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}` : '');
      } catch (e) { return 'err:' + e.message; }
    });
    console.log(c.name.padEnd(22), '=>', r);
  } catch (e) {
    console.log(c.name.padEnd(22), '=> LAUNCH-FAIL', e.message.split('\n')[0]);
  } finally {
    await browser?.close();
  }
}
