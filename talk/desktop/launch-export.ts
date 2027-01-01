import type { LaunchExport, Program } from '../app/server/exports.ts';
import { launch } from '../scripts/chrome.mjs';

export const SWITCH = '--export-browser';

export const launchWith =
  (program: Program): LaunchExport =>
  ({ proxy }) =>
    (launch as LaunchExport)({ proxy, program, low: true });
