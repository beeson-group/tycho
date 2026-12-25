const EDGE = 8;
const GAP = 4;

export function placePopup(popup: HTMLElement, anchor: HTMLElement, atRight?: boolean): void {
  const width = document.documentElement.clientWidth;
  popup.style.width = '';
  popup.style.maxHeight = '';
  popup.style.maxWidth = `${width - 2 * EDGE}px`;
  const b = anchor.getBoundingClientRect();
  const tall = popup.getBoundingClientRect().height;
  const below = b.bottom + GAP;
  const roomBelow = window.innerHeight - EDGE - below;
  const roomAbove = b.top - GAP - EDGE;
  const up = tall > roomBelow && roomAbove > roomBelow;
  const height = Math.min(tall, up ? roomAbove : roomBelow);
  popup.style.maxHeight = `${Math.floor(height)}px`;
  const m = popup.getBoundingClientRect();
  const right = atRight ?? b.left + b.width / 2 > width / 2;
  const left = Math.max(EDGE, Math.min(width - EDGE - m.width, right ? b.right - m.width : b.left));
  popup.style.left = `${Math.round(left)}px`;
  popup.style.top = `${Math.round(up ? b.top - GAP - height : below)}px`;
}
