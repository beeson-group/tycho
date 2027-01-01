import { expect, it } from 'vitest';
import { chromeArgs } from '../scripts/chrome.mjs';

it('chromeArgs replaces the keychain by a mock on macOS only', () => {
  expect(chromeArgs('p', 0, 'darwin')).toContain('--use-mock-keychain');
  expect(chromeArgs('p', 0, 'linux')).not.toContain('--use-mock-keychain');
});
