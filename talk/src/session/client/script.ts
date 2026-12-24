import { make } from './dom.ts';

export const SCRIPT = (document.currentScript as HTMLScriptElement | null)?.src ?? '';

export function loadScript(name: string): Promise<void> {
  return new Promise((done, fail) => {
    const s = make('script');
    s.src = SCRIPT ? new URL(name, SCRIPT).href : new URL(`theme/${name}`, document.baseURI).href;
    s.onload = () => done();
    s.onerror = () => {
      s.remove();
      fail(new Error(`theme/${name} is not found next to theme/session.js`));
    };
    document.head.append(s);
  });
}
