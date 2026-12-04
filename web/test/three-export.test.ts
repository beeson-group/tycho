import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { REVISION } from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installDom } from './dom-shim';

describe('the three.js that a page gets from the bundle', () => {
  let bundle: string;
  let tycho: { THREE?: { REVISION?: string; WebGLRenderer?: unknown; Vector3?: new (x: number, y: number, z: number) => { length(): number } } };
  let uninstall: (() => void) | undefined;

  beforeAll(async () => {
    const built = await build({
      entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      write: false,
      logLevel: 'error',
    });
    bundle = built.outputFiles[0]!.text;
    ({ uninstall } = installDom());
    tycho = new Function(`${bundle}\nreturn tycho;`)();
  }, 90000);

  afterAll(() => uninstall?.());

  it('is the namespace of the bundled three, at the revision of the package', () => {
    expect(tycho.THREE?.REVISION).toBe(REVISION);
    expect(typeof tycho.THREE?.WebGLRenderer).toBe('function');
    expect(new tycho.THREE!.Vector3!(3, 4, 0).length()).toBe(5);
  });

  it('is the one copy of three in the bundle, which the viewer draws with', () => {
    expect(bundle.split('Multiple instances of Three.js being imported').length - 1).toBe(1);
  });
});
