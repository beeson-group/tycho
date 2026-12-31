import type { LaunchBrowser } from '../app/server/verify.ts';
import type { PageCall } from './protocol.ts';

type Evaluated = { result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } };

const POLL_MS = 50;
const LOAD_MS = 60_000;
const NAVIGATED = /navigated or closed|context was destroyed|Cannot find (default execution )?context/i;

export const launchPages =
  (ask: (call: PageCall) => Promise<unknown>): LaunchBrowser =>
  async ({ proxy }) => {
    const newPage = async ({ width = 1920, height = 1080 } = {}) => {
      const page = (await ask({ op: 'open', width, height, proxy })) as number;
      const send = (method: string, params?: Record<string, unknown>) => ask({ op: 'send', page, method, params });
      const evaluate = async (expression: string) => {
        const { result, exceptionDetails } = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as Evaluated;
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      };
      const waitFor = async (expression: string, limit = 15_000) => {
        const moving = (e: Error) => {
          if (!NAVIGATED.test(e.message)) throw e;
          return false;
        };
        for (const end = Date.now() + limit; !(await evaluate(expression).catch(moving)); await new Promise((done) => setTimeout(done, POLL_MS)))
          if (Date.now() > end) throw new Error(`timed out waiting for ${expression}`);
      };
      const goto = async (url: string) => {
        const { errorText } = (await send('Page.navigate', { url })) as { errorText?: string };
        if (errorText) throw new Error(`${url}: ${errorText}`);
        await waitFor(`location.href !== 'about:blank' && document.readyState === 'complete'`, LOAD_MS);
      };
      const screenshot = async (_clip?: unknown, format = 'png') => Buffer.from(((await send('Page.captureScreenshot', { format })) as { data: string }).data, 'base64');
      return { errors: [], send, evaluate, waitFor, goto, screenshot, close: () => ask({ op: 'close', page }) };
    };
    return { newPage, close: async () => {} } as unknown as Awaited<ReturnType<LaunchBrowser>>;
  };
