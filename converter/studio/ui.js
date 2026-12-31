// Shared kit: element helper, brand, theme and the small app store.
export const PRODUCT = 'Stitchcall Studio';
const SVG = 'http://www.w3.org/2000/svg';

/** Builds an element. Text is always set as text, never parsed as HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') continue;
    else node.setAttribute(key === 'cls' ? 'class' : key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
  if ('value' in props) node.value = props.value ?? ''; // after options exist
  return node;
}

export function svg(width, height, shapes) {
  const root = document.createElementNS(SVG, 'svg');
  const set = (node, attributes) => { for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v); };
  set(root, { width, height, viewBox: `0 0 ${width} ${height}`, fill: 'none', 'aria-hidden': 'true' });
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(SVG, tag);
    set(shape, attributes);
    root.append(shape);
  }
  return root;
}

const line = { stroke: 'currentColor', 'stroke-width': 2 };
const logo = () => svg(26, 26, [
  ['rect', { x: 1, y: 3, width: 13, height: 8, rx: 4, ...line }],
  ['rect', { x: 12, y: 15, width: 13, height: 8, rx: 4, fill: '#FFD98A', ...line }],
  ['path', { d: 'M7.5 11v4a4 4 0 0 0 4 4', ...line }]
]);

const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => {
  try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); return true; } catch { return false; }
};
const setTheme = theme => { document.documentElement.dataset.theme = theme; };

/** Starts the app. screens = { start, import, flow }, each a mount(root, app) function. */
export function start(screens, root = document.getElementById('app')) {
  let cleanup = null;
  setTheme(read('stitchcall-theme') || 'light');

  const app = {
    config: null,
    fileName: 'config.json',
    /** Returns false when the browser refused to store the flow. */
    save(config, fileName = app.fileName) {
      app.config = config;
      app.fileName = fileName;
      const stored = write('stitchcall-config', JSON.stringify(config));
      return write('stitchcall-file', fileName) && stored;
    },
    close() {
      app.config = null;
      app.fileName = 'config.json';
      write('stitchcall-config', null);
      write('stitchcall-file', null);
      app.go('start');
    },
    go(screen) {
      if (location.hash === '#' + screen) show();
      else location.hash = screen;
    },
    brand: () => el('button', { cls: 'brand', type: 'button', onclick: () => app.go('start') }, logo(), el('span', {}, PRODUCT)),
    themeButton: () => el('button', {
      cls: 'theme', type: 'button', 'aria-label': 'Switch between light and dark',
      onclick: () => {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        setTheme(theme);
        write('stitchcall-theme', theme);
      }
    }, svg(18, 18, [
      ['circle', { cx: 9, cy: 9, r: 7, stroke: 'currentColor', 'stroke-width': 1.8 }],
      ['path', { d: 'M9 2a7 7 0 0 1 0 14z', fill: 'currentColor' }]
    ]))
  };

  try {
    const saved = JSON.parse(read('stitchcall-config') || 'null');
    if (saved && Array.isArray(saved.nodes)) {
      app.config = saved;
      app.fileName = read('stitchcall-file') || 'config.json';
    }
  } catch { /* unreadable saved flow: begin at the start screen */ }

  function show() {
    let screen = location.hash.slice(1);
    if (!Object.hasOwn(screens, screen)) screen = app.config ? 'flow' : 'start';
    if (screen === 'flow' && !app.config) screen = 'start';
    if (typeof cleanup === 'function') cleanup();
    root.replaceChildren();
    window.scrollTo(0, 0);
    cleanup = screens[screen](root, app);
  }
  window.addEventListener('hashchange', show);
  show();
  return app;
}
