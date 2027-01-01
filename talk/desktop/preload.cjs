const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

const HOME = /^http:\/\/app\.tycho\.localhost:\d+$/;
const DECK = /^http:\/\/[^/]+-deck\.tycho\.localhost:\d+$/;
const PRESENTER = 'dialog.beeson-edit-presenter';
const EDITOR_ROWS = `.beeson-edit-titlebar, ${PRESENTER} .bar.top`;
const EDITOR_PADDING = { start: 6, end: 8, presenter: 14 };
const SHOWN = { attributeFilter: ['aria-expanded', 'class', 'hidden', 'style'], childList: true, subtree: true };
const FREE_PART = 'tycho:free-part';
const SETTLED_MS = 50;
const MENU_BAR_MS = 100;

const argument = process.argv.find((given) => given.startsWith('--tycho-row='));
const { start, end, height } = JSON.parse(argument?.slice('--tycho-row='.length) ?? '{}');

const listenTo = (channel, asked) => (run) => {
  const listen = (_event, value) => run(value);
  ipcRenderer.on(channel, listen);
  ipcRenderer.send(asked);
  return () => ipcRenderer.off(channel, listen);
};

function exposeApp() {
  contextBridge.exposeInMainWorld('tychoDesktop', {
    platform: process.platform,
    chooseFolder: (from) => ipcRenderer.invoke('choose-folder', from),
    chooseFile: (name, from) => ipcRenderer.invoke('choose-file', { name, from }),
    showInFinder: (folder) => ipcRenderer.invoke('show-in-finder', folder),
    openAtLogin: () => ipcRenderer.invoke('open-at-login'),
    setOpenAtLogin: (on) => ipcRenderer.invoke('set-open-at-login', on),
    cacheTalk: (id) => ipcRenderer.send('cache-talk', id),
    openTalk: (id, part) => ipcRenderer.send('open-talk', id, part),
    talkDrawn: (id) => ipcRenderer.send('talk-drawn', id),
    showHome: () => ipcRenderer.send('show-home'),
    run: (entry) => ipcRenderer.send('run', entry),
    onUpdate: listenTo('update', 'updates'),
    downloadUpdate: () => ipcRenderer.send('download-update'),
    installUpdate: () => ipcRenderer.send('install-update'),
    onCommand: listenTo('command', 'listening'),
  });
}

function placeRow() {
  webFrame.insertCSS(`
    :root { --row-start: ${start}px; --row-end: ${end}px; }
    html::before, body::before { content: ''; position: fixed; top: 0; height: ${height}px; app-region: drag; pointer-events: none; }
    html::before { left: 0; width: var(--row-start); }
    html:has(.tool)::before { width: 100%; }
    html:has(.menu)::before, html:has(.menu) body::before { app-region: no-drag; }
    body::before { left: var(--free-left, 0); width: var(--free-width, 0); }
    .browser .tool, .workspace .titlebar { ${start ? 'padding-left: var(--row-start)' : 'padding-right: var(--row-end)'}; }
    .workspace .titlebar { app-region: drag; }
    .tool > *, .titlebar button, .dialog, .menu, .toast { app-region: no-drag; }
  `);
  addEventListener('message', ({ data, origin }) => {
    if (!DECK.test(origin) || data?.type !== FREE_PART) return;
    for (const side of ['left', 'width']) if (Number.isFinite(data[side])) document.documentElement.style.setProperty(`--free-${side}`, `${data[side]}px`);
  });
}

function openDroppedFolders() {
  const holdsFiles = ({ dataTransfer }) => dataTransfer?.types.includes('Files');
  addEventListener(
    'dragover',
    (event) => {
      if (!holdsFiles(event)) return;
      event.preventDefault();
      const [item, other] = event.dataTransfer.items;
      event.dataTransfer.dropEffect = item && !other && item.type === '' ? 'copy' : 'none';
    },
    true,
  );
  addEventListener(
    'drop',
    (event) => {
      if (!holdsFiles(event)) return;
      event.preventDefault();
      const [item, other] = event.dataTransfer.items;
      if (item && !other && item.webkitGetAsEntry()?.isDirectory) ipcRenderer.send('open-folder', webUtils.getPathForFile(item.getAsFile()));
    },
    true,
  );
}

function placeEditorRow() {
  const [first, last] = [Math.max(0, start - EDITOR_PADDING.start), Math.max(0, end - EDITOR_PADDING.end)];
  webFrame.insertCSS(`
    .beeson-edit-titlebar .lead:has(.beeson-session-back) { padding-left: ${first}px; }
    .beeson-edit-titlebar:not(.narrow):has(.beeson-session-back) .right, .beeson-edit-titlebar.narrow .lead:has(.beeson-session-back) { padding-right: ${last}px; }
    ${PRESENTER} .bar.top > :first-child { margin-left: ${Math.max(0, start - EDITOR_PADDING.presenter)}px; }
    ${PRESENTER} .bar.top > :last-child { margin-right: ${Math.max(0, end - EDITOR_PADDING.presenter)}px; }
  `);
  const freePart = () => {
    const none = { left: 0, width: 0 };
    const row = document.querySelector('.beeson-session-back') && [...document.querySelectorAll(EDITOR_ROWS)].findLast((e) => e.getClientRects().length);
    if (!row || row.querySelector('[aria-expanded=true]')) return none;
    const parts = [...row.querySelectorAll('button, input, select, a')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.top < height);
    const edges = [...parts.sort((a, b) => a.left - b.left), { left: innerWidth - end }];
    let widest = none;
    let from = start;
    for (const { left, right } of edges) {
      if (left - from > widest.width) widest = { left: from, width: left - from };
      from = Math.max(from, right ?? from);
    }
    return row.contains(document.elementFromPoint(widest.left + widest.width / 2, height / 2)) ? widest : none;
  };
  let told = '';
  let waiting = 0;
  const tell = () => {
    waiting ||= setTimeout(() => {
      waiting = 0;
      const part = freePart();
      if (told === (told = JSON.stringify(part))) return;
      parent.postMessage({ type: FREE_PART, ...part }, '*');
    }, SETTLED_MS);
  };
  const changed = new MutationObserver(tell);
  const resized = new ResizeObserver(tell);
  const watched = new WeakSet();
  const watch = () => {
    for (const row of document.querySelectorAll(EDITOR_ROWS)) {
      if (watched.has(row)) continue;
      watched.add(row);
      resized.observe(row);
      for (const part of row.querySelectorAll('.lead, .right, .bar.top > *')) changed.observe(part, SHOWN);
    }
    tell();
  };
  addEventListener('DOMContentLoaded', () => {
    new MutationObserver(watch).observe(document.body, { childList: true });
    watch();
  });
  addEventListener('toggle', watch, true);
}

function passMenuBar() {
  contextBridge.exposeInMainWorld('BeesonEditorHost', { menuBar: true });
  let last = -Infinity;
  document.addEventListener('beeson:menu-bar', ({ detail }) => {
    const now = performance.now();
    if (now - last < MENU_BAR_MS) return;
    last = now;
    ipcRenderer.send('menu-bar', JSON.stringify(detail));
  });
}

if (process.isMainFrame && HOME.test(location.origin)) {
  exposeApp();
  placeRow();
  if (location.pathname === '/') openDroppedFolders();
} else if (!process.isMainFrame && parent === top && DECK.test(location.origin)) {
  placeEditorRow();
  if (process.platform === 'darwin') passMenuBar();
}
