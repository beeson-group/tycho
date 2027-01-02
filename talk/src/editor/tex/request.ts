import type { FigureState } from '../../session/protocol.ts';

export type FigureLink = { state(): FigureState | null; token(): string; on(fn: (state: FigureState) => void): void };
let current: FigureLink | null = null;
export const figureLink = (): FigureLink | null => current;
export const setFigureLink = (link: FigureLink | null): void => void (current = link);

type Answer = { status: number; value: Record<string, unknown> | null };

export async function post(link: FigureLink, route: string, body: object): Promise<Answer> {
  const r = await fetch(new URL(`.session/figures/${route}`, location.href), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: link.token(), ...body }) });
  return { status: r.status, value: await r.json().catch(() => null) };
}

export const failure = (a: Answer): Error => {
  const text = typeof a.value?.error === 'string' ? a.value.error : `the edit command answered ${a.status}`;
  return new Error(text[0].toUpperCase() + text.slice(1));
};
