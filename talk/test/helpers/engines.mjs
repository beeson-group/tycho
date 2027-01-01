import { spawnSync } from 'node:child_process';
import { launch as launchChrome } from '../../scripts/chrome.mjs';
import { launch as launchDriver } from '../../scripts/webdriver.mjs';

const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;

export const BROWSERS = [
  ['chrome', false],
  ['firefox', !geckodriver && 'geckodriver is not installed'],
  ['safari', process.platform !== 'darwin' && 'Safari runs on a Mac only'],
];

export async function pageIn(t, name, size = { width: 1280, height: 800 }) {
  if (name === 'chrome') {
    const browser = await launchChrome({ offline: false });
    t.after(() => browser.close());
    const page = await browser.newPage(size);
    return { page, grab: (clip) => page.screenshot({ ...clip, scale: 2 }) };
  }
  const driver = await launchDriver(name);
  t.after(() => driver.close());
  const page = driver.newPage();
  return { page, grab: () => page.screenshot() };
}
