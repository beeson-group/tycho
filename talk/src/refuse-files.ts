const refuse = (ev: DragEvent) => {
  if (ev.defaultPrevented || !ev.dataTransfer?.types.includes('Files') || ev.composedPath().some((at) => at instanceof HTMLElement && at.isContentEditable)) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'none';
};

export function refuseFiles(): void {
  for (const type of ['dragenter', 'dragover', 'drop'] as const) window.addEventListener(type, refuse);
}
