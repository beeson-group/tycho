const OWN = Symbol.for('beeson-own-event');

export const own = <T extends Event>(ev: T): T => Object.assign(ev, { [OWN]: true });

export function install(): void {
  const gate = (ev: Event) => {
    if (!ev.isTrusted && !(OWN in ev)) ev.stopImmediatePropagation();
  };
  window.addEventListener('keydown', gate, true);
  window.addEventListener('beforeinput', gate, true);
}
