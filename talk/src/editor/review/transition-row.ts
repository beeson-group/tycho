import type { App } from '../app.ts';
import { choice, type Control } from '../inspector/controls.ts';

const KINDS = ['none', 'fade', 'magic', 'push', 'push-up'].map((t) => `slide.transition.${t}`);

export const transitionRow = (app: App): Control => choice(app, 'Transition', KINDS.map((command) => ({ command })));
