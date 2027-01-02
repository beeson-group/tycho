import { launch as launchChrome } from '../../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip } from '../../scripts/webdriver.mjs';
import { firefoxSkip } from './firefox.mjs';

export const BROWSERS = [
  ['chrome', false],
  ['firefox', firefoxSkip()],
  ['safari', safariSkip()],
];

export async function pageIn(t, name, size = { width: 1280, height: 800 }) {
  const browser = await (name === 'chrome' ? launchChrome({ offline: false }) : launchDriver(name));
  t.after(() => browser.close());
  return browser.newPage(size);
}
