import type { LaunchExport, Program } from '../app/server/exports.ts';
import { launch } from '../scripts/chrome.mjs';

export const SWITCH = '--export-browser';
const PICTURES = ['--disable-lcd-text', '--force-device-scale-factor=1', '--force-color-profile=srgb'];

export const launchWith =
  (program: Program): LaunchExport =>
  ({ proxy }) =>
    (launch as LaunchExport)({ proxy, program: { ...program, args: [...program.args, ...PICTURES] }, low: true });
