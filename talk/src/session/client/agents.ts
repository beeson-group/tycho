import type { AgentInfo } from '../protocol.ts';
import { make, style } from './dom.ts';

const HERE = typeof document === 'undefined' ? '' : ((document.currentScript as HTMLScriptElement | null)?.src ?? '');
const LOGOS = new Map([['claude', 'claude-color'], ['codex', 'openai'], ['cursor', 'cursor'], ['antigravity', 'antigravity-color']]);
const NEUTRAL = 'agent';

const urlOf = (file: string): string => (HERE ? new URL(`vendor/agent-icons/${file}.svg`, HERE).href : `theme/vendor/agent-icons/${file}.svg`);

const CSS = `
.beeson-agent-glyph { display: block; flex: none; background: center / contain no-repeat; }
${[...LOGOS.values(), NEUTRAL].map((file) => `.beeson-agent-glyph[data-logo="${file}"] { background-image: url("${urlOf(file)}"); }`).join('\n')}
.beeson-agent-logo { display: grid; place-items: center; flex: none; border-radius: 50%; background: #000; }
.beeson-agent-logo .beeson-agent-glyph:not([data-logo$="-color"]) { filter: invert(1); }
`;

export const logoFile = (harness: string): string => LOGOS.get(harness) ?? NEUTRAL;

export const agentText = (agent: AgentInfo): string => `${agent.model} · ${agent.harness} · ${agent.owner} · ${agent.phase}`;

export function shortModel(model: string): string {
  const name = model.replace(/^(claude|gpt|gemini)[\s-]+/i, '').replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '');
  return name.replace(/(\d)-(?=\d)/g, '$1.').replaceAll('-', ' ').replace(/(?<![\w.])[a-z](?=[a-z])/g, (c) => c.toUpperCase());
}

export function glyph(harness: string): HTMLElement {
  style('agents', CSS);
  const el = make('span', 'beeson-agent-glyph');
  el.dataset.logo = logoFile(harness);
  return el;
}

export function logo(harness: string): HTMLElement {
  const el = make('span', 'beeson-agent-logo');
  el.append(glyph(harness));
  return el;
}
