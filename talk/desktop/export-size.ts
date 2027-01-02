import type { ServerConfig } from '../app/server/config.ts';
import { FULL_SIZE } from '../scripts/record.mjs';

const SMALL_MEMORY = 8 * 2 ** 30;

export const exportSizeFor = (memory: number): ServerConfig['exportSize'] => (memory <= SMALL_MEMORY ? { ...FULL_SIZE, scale: 1 } : FULL_SIZE);
