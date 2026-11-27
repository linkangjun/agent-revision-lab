// Record a real local workbench session for the README.
// Prerequisite: `npm run demo` is already listening on ARL_E2E_URL (default http://127.0.0.1:4317).
// Then: ffmpeg -y -i test-results/capture/workbench.webm \
//   -vf "fps=10,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=80:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4" \
//   docs/workbench.gif
import { mkdir, rename } from 'node:fs/promises';
import { chromium } from 'playwright';

const url = new URL(process.env.ARL_E2E_URL ?? 'http://127.0.0.1:4317');
if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)) {
  throw new Error('Capture only targets a disposable local demo.');
}

const outDir = 'test-results/capture';
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.ARL_BROWSER_CHANNEL ?? 'chrome',
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: outDir, size: { width: 1280, height: 800 } },
  reducedMotion: 'reduce',
});
const page = await context.newPage();
page.setDefaultTimeout(30_000);
const pause = ms => page.waitForTimeout(ms);
const status = text => page.locator('.run-facts').getByText(text, { exact: true }).waitFor();

try {
  await page.goto(url.href);
  await page.getByRole('button', { name: 'Start run' }).waitFor();
  await pause(700);
  await page.getByRole('button', { name: 'Start run' }).click();
  await status('Needs approval');
  await page.getByText('Scripted model', { exact: true }).waitFor();
  await page.getByText('publish_report', { exact: true }).waitFor();
  await pause(900);

  await page.getByRole('button', { name: 'Revise goal' }).click();
  await page.getByLabel('Revised goal').fill(
    'Compare stable v1 and v2, exclude beta, and check pagination before publishing a cited report.',
  );
  await pause(500);
  await page.getByRole('button', { name: 'Save revision' }).click();
  await page.locator('.run-facts').getByText('REV 2', { exact: true }).waitFor();
  await status('Needs approval');
  await page.getByText('Abandoned', { exact: true }).waitFor();
  await pause(1400);
  await page.screenshot({ path: 'docs/workbench.png', animations: 'disabled' });

  await page.getByRole('button', { name: 'Approve write' }).click();
  await status('Succeeded');
  await pause(1200);
  console.log('Capture frames saved.');
} finally {
  const video = page.video();
  await context.close();
  await browser.close();
  if (video) {
    const saved = await video.path();
    await rename(saved, `${outDir}/workbench.webm`);
    console.log(`${outDir}/workbench.webm`);
  }
}
