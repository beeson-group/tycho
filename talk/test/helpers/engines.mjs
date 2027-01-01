import { spawnSync } from 'node:child_process';
import { launch as launchChrome } from '../../scripts/chrome.mjs';
import { launch as launchDriver } from '../../scripts/webdriver.mjs';

const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;

export const BROWSERS = [
  ['chrome', false],
  ['firefox', !geckodriver && 'geckodriver is not installed'],
  ['safari', !process.env.SAFARI && 'Safari opens a window, hence it is tested only with SAFARI=1'],
];

export async function pageIn(t, name, size = { width: 1280, height: 800 }) {
  if (name === 'chrome') {
    const browser = await launchChrome({ offline: false, wholeFrames: true });
    t.after(() => browser.close());
    const page = await browser.newPage(size);
    return { page, grab: (clip) => page.screenshot({ ...clip, scale: 2 }) };
  }
  const driver = await launchDriver(name);
  t.after(() => driver.close());
  const page = driver.newPage();
  return { page, grab: () => page.screenshot() };
}
