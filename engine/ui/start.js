import { el } from '/flow/ui.js';
import { getTemplate } from './templates.js';

const templates = [
  ['simple', 'Simple', 'Two linked calls to the JSONPlaceholder API'],
  ['oauth', 'OAuth login', 'Opens the browser, then asks for the code'],
  ['user-input', 'Ask for input', 'Prompts for a value during the run']
];

function drawExample(container, steps) {
  for (const [index, step] of steps.entries()) {
    const row = el('div', { cls: 'request' });
    const reference = /\{\{\s*\.responses\.[\w-]+\.([\w-]+)\s*\}\}/.exec(step.url);
    if (!reference) {
      row.append(step.method + ' ' + step.url);
    } else {
      const colour = index === 1 ? 'amber' : 'teal';
      const token = el('span', { cls: 'token ' + colour }, reference[1]);
      container.append(el('div', { cls: 'connector ' + colour }, token));
      const [before, after] = step.url.split(reference[0]);
      row.append(step.method + ' ' + before, token.cloneNode(true), after);
    }
    container.append(row);
  }
}

async function readFlow(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a JSON file smaller than 10 MB.');
  const text = await file.text();
  let config;
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Invalid JSON. Check the file and try again.');
  }
  if (Array.isArray(config?.item)) throw new Error('Use “Import a Postman collection” for this file.');
  if (!Array.isArray(config?.nodes) || config.nodes.some(node => !node || typeof node !== 'object' || Array.isArray(node))) {
    throw new Error('Choose a flow config with a nodes array.');
  }
  if (config.nodes.length) {
    const response = await fetch('/api/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config })
    });
    if (!response.ok) throw new Error('Could not validate the flow. Check the file and try again.');
    const result = await response.json();
    if (!result.valid) throw new Error(result.errors[0].message);
  }
  return config;
}

export function mount(root, app) {
  const page = el('div', { cls: 'sc-start' });
  const message = el('p', { role: 'alert' });
  const picker = el('input', { id: 'config-file', type: 'file', accept: '.json,application/json', hidden: true });
  const diagram = el('div', { cls: 'diagram', 'aria-hidden': 'true' });
  const button = (label, onclick) => el('button', { type: 'button', onclick }, label);

  function open(config, name) {
    app.save(config, name);
    app.go('flow');
  }

  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    message.textContent = '';
    openButton.disabled = true;
    try {
      const config = await readFlow(file);
      if (page.isConnected) open(config, file.name);
    } catch (error) {
      message.textContent = file.name + ' — ' + error.message;
    } finally {
      openButton.disabled = false;
    }
  };

  const openButton = button('Open a config file', () => picker.click());
  const actions = el('div', { cls: 'actions' },
    app.config && button('Continue', () => app.go('flow')),
    openButton,
    button('Start empty', () => open(getTemplate('empty'), 'config.json'))
  );
  const choices = el('div', { cls: 'choices' },
    el('button', { type: 'button', cls: 'primary', onclick: () => app.go('import') },
      el('strong', {}, 'Import a Postman collection'),
      el('span', {}, 'Its scripts become steps you can read and edit.')),
    el('div', {}, actions, picker, message),
    el('div', { cls: 'templates' },
      el('h2', {}, 'Or start from a template'),
      templates.map(([key, name, description]) => button(
        [el('strong', {}, name), el('span', {}, description)],
        () => open(getTemplate(key), key + '.json')
      ))
    )
  );
  page.append(
    el('header', {}, app.brand(), app.themeButton()),
    el('main', {},
      el('div', { cls: 'intro' }, el('h1', {}, 'Chain API calls without writing scripts'), diagram),
      choices)
  );
  root.append(page);
  fetch('/preview.json').then(response => response.json())
    .then(steps => drawExample(diagram, steps))
    .catch(() => drawExample(diagram, getTemplate('simple').nodes));
}
