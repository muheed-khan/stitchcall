import { el, svg } from './ui.js';
import * as m from './model.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const TAGS = {
  run: ['Running', 'var(--pick)', 'var(--ink)'], ok: ['Passed', 'var(--okb)', 'var(--ok)'],
  fail: ['Failed', 'var(--badb)', 'var(--bad)'], skip: ['Skipped', 'var(--soft)', 'var(--mute)']
};
const SHOWN_FIELDS = 12;
const cross = () => svg(12, 12, [['path', { d: 'M1 1l10 10M11 1L1 11', stroke: 'currentColor', 'stroke-width': 1.8 }]]);
const removeButton = (label, onclick) => el('button', { cls: 'x', type: 'button', 'aria-label': label, onclick }, cross());
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const options = list => list.map(([value, label]) => el('option', { value }, label));
const button = (label, onclick, props = {}) => el('button', { cls: 'btn', type: 'button', onclick, ...props }, label);

function download(name, content) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function mount(root, app) {
  const config = structuredClone(app.config);
  config.nodes ||= [];
  const ui = { view: 'Flow', part: 'Body', sel: config.nodes[0]?.id, rows: {}, asText: false, allFields: false, headers: false, more: '' };
  const got = {};       // last response for each step id
  let results = {};     // status of the current run for each step id
  let run = null;       // { abort, total } while the server is working
  let stepping = null;  // { next, responses, captures, input } between single steps
  let log = null;
  let message = null;   // { title, text, kind } overrides the footer
  let target = null;    // text field that receives inserted names
  let caret = null;

  const styles = el('link', { rel: 'stylesheet', href: '/flow/flow.css' });
  const head = el('header', { cls: 'fx-head' });
  const main = el('main', { style: 'flex:1;display:flex;flex-direction:column' });
  const foot = el('footer', { cls: 'fx-foot', 'aria-live': 'polite' });
  const dialog = el('dialog', { 'aria-label': 'Answer to continue' });
  const list = el('section', { cls: 'fx-list', 'aria-label': 'Steps in this flow' });
  const savedText = el('span', {}, 'Saved');
  root.append(el('div', { cls: 'fx screen' }, styles, head, main, foot, dialog));

  const at = () => config.nodes.findIndex(node => node.id === ui.sel);
  const current = () => config.nodes[at()];
  const friendly = value => m.friendly(value ?? '', config);
  const real = value => m.real(value, config);

  /* ---------- saving and drawing ---------- */

  function store() {
    savedText.textContent = app.save(config, app.fileName) ? 'Saved' : 'Not saved: browser storage is full or blocked';
  }
  /** After typing: save and refresh around the field, never the field itself. */
  function typed() {
    if (!run) { results = {}; stepping = null; message = null; }
    store();
    drawList();
    drawFoot();
  }
  /** After a change of structure: save and redraw, keeping keyboard focus. */
  function changed() { typed(); draw(); }
  function select(id) {
    Object.assign(ui, { sel: id, rows: {}, asText: false, allFields: false });
    target = caret = null;
    draw();
  }

  function draw() {
    const key = document.activeElement?.dataset?.key;
    const [from, to] = key ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : [];
    target = null;
    drawHead();
    main.replaceChildren(...({ Flow: flowView, Variables: variablesView, Defaults: defaultsView, JSON: jsonView }[ui.view])());
    drawFoot();
    const again = key && root.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (again) {
      again.focus();
      try { if (from !== null && from !== undefined) again.setSelectionRange(from, to); } catch { /* not a text field */ }
    }
  }

  function drawHead() {
    const open = head.querySelector('details')?.open;
    const nameField = el('input', { cls: 'mono', value: app.fileName, 'aria-label': 'File name', 'data-key': 'file-name', onchange: event => {
      const name = event.target.value.trim();
      if (!name || /[<>:"/\\|?*]/.test(name)) { event.target.setAttribute('aria-invalid', 'true'); return; }
      app.fileName = name.endsWith('.json') ? name : name + '.json';
      store();
      draw();
    } });
    const file = el('details', { cls: 'fx-file', open }, el('summary', { cls: 'mute' },
      el('span', { cls: 'mono', style: 'color:var(--ink)' }, app.fileName), savedText,
      svg(10, 6, [['path', { d: 'M1 1l4 4 4-4', stroke: 'currentColor', 'stroke-width': 1.6 }]])),
    el('div', { cls: 'fx-menu' }, el('label', { cls: 'field' }, 'File name', nameField),
      button('Download file', () => download(app.fileName, JSON.stringify(config, null, 2))),
      button('Check config', checkConfig),
      button('Download run log', () => download('run-log.json', JSON.stringify(log, null, 2)), { disabled: !log }),
      button('Close file', () => { if (confirm('Close this flow? Download it first if you want to keep it.')) app.close(); }, { style: 'color:var(--bad)' })));
    head.replaceChildren(app.brand(), file,
      el('nav', { 'aria-label': 'Flow views' }, ['Flow', 'Variables', 'Defaults', 'JSON'].map(view =>
        el('button', { type: 'button', 'aria-pressed': String(ui.view === view), 'data-key': 'view-' + view, onclick: () => { ui.view = view; ui.rows = {}; draw(); } }, view))),
      el('div', { style: 'display:flex;gap:8px;margin-left:auto' }, app.themeButton(),
        button('Import Postman', () => app.go('import')),
        run ? button('Stop', stop, { style: 'color:var(--bad)', 'data-key': 'stop' }) : null,
        el('button', { cls: 'go', type: 'button', disabled: Boolean(run) || !config.nodes.length, 'data-key': 'run', onclick: () => runFlow() },
          svg(12, 14, [['path', { d: 'M1 1l10 6-10 6z', fill: 'currentColor' }]]), el('span', {}, run ? 'Running' : 'Run flow'))));
  }

  function drawFoot() {
    const failed = config.nodes.find(node => results[node.id]?.st === 'fail');
    const values = Object.values(results);
    const passed = config.nodes.filter(node => results[node.id]?.st === 'ok');
    const skipped = values.filter(result => result.st === 'skip').length;
    let kind, title, text;
    if (message) ({ kind, title, text } = message);
    else if (failed) {
      kind = 'bad';
      title = `Stopped at "${failed.name || failed.id}"`;
      const result = results[failed.id];
      text = result.checks.some(check => !check.passed) ? 'A check failed, so later steps did not run.' : result.error;
    } else if (run) [kind, title, text] = ['pick', 'Running', `Step ${values.length} of ${run.total}`];
    else if (stepping) [kind, title, text] = ['pick', 'Paused', `${values.length} of ${config.nodes.length} steps done. Choose Next step to go on.`];
    else if (values.length) {
      const checks = passed.reduce((sum, node) => sum + results[node.id].checks.length, 0);
      kind = 'ok';
      title = `${passed.length} of ${config.nodes.length} steps passed`;
      text = `${plural(checks, 'check')} passed${skipped ? `, ${plural(skipped, 'step')} skipped` : ''}`;
    } else {
      title = config.nodes.length ? 'Ready to run' : 'No steps yet';
      text = config.nodes.length ? config.defaults?.baseUrl ? 'Requests go to ' + friendly(config.defaults.baseUrl) : 'No base URL is set in Defaults' : 'Add a step to begin.';
    }
    const colours = { bad: ['--badb', '--bad'], ok: ['--okb', '--ok'], pick: ['--pick', '--ink'] }[kind] || ['--card', '--mute'];
    foot.style.cssText = `background:var(${colours[0]});color:var(${colours[1]})`;
    foot.replaceChildren(el('strong', { style: 'font-weight:600' }, title), el('span', { style: 'overflow-wrap:anywhere;white-space:pre-line' }, text));
  }

  /* ---------- step list ---------- */

  function drawList() {
    const values = m.savedValues(config);
    const count = config.nodes.length;
    const key = list.contains(document.activeElement) && document.activeElement.dataset.key;
    list.replaceChildren(
      el('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding-bottom:14px' },
        el('h1', {}, 'Flow'), el('span', { cls: 'mute' }, `${plural(count, 'step')}, run in order`)),
      ...config.nodes.map((node, index) => {
        const tag = TAGS[results[node.id]?.st];
        const review = !tag && node.importNotes?.length;
        const outs = values.filter(value => value.step === index).map(value => {
          const later = config.nodes.flatMap((other, step) => (step > index && m.uses(other, value.name) ? [step + 1] : []));
          return el('span', { style: 'display:flex;align-items:center;gap:7px' }, el('span', { cls: 'v' + value.colour }, value.name),
            el('span', {}, later.length ? 'goes to step ' + later.join(' and ') : 'saved, not used yet'));
        });
        return el('div', { style: 'display:flex;flex-direction:column' },
          el('button', { cls: 'fx-step', type: 'button', 'aria-pressed': String(node.id === ui.sel), 'data-key': 'step-' + node.id, onclick: () => select(node.id) },
            el('span', { style: 'display:flex;align-items:center;gap:10px;width:100%' }, el('span', { cls: 'mono mute', style: 'font-weight:500' }, node.method),
              el('span', { style: 'font-weight:600;font-size:15px;flex:1;min-width:0;overflow-wrap:anywhere' }, node.name || node.id),
              tag ? el('span', { cls: 'tag', style: `background:${tag[1]};color:${tag[2]}` }, tag[0]) : null,
              review ? el('span', { cls: 'tag', style: 'background:var(--warnb);color:var(--warn)' }, 'Review') : null),
            el('span', { cls: 'mono', style: 'display:flex;flex-wrap:wrap;align-items:center;gap:1px;overflow-wrap:anywhere;min-width:0' },
              m.segments(node.url || '', config).map(part => el('span', { cls: part.colour === undefined ? null : 'v' + part.colour, style: 'min-width:0' }, part.text)))),
          el('div', { cls: 'fx-link' }, el('span', { 'aria-hidden': 'true', style: 'width:2px;background:var(--line)' }),
            el('span', { cls: 'mute', style: 'display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 0;font-size:13px' }, outs)));
      }),
      el('button', { cls: 'fx-add', type: 'button', 'data-key': 'add-step', onclick: () => addSteps([{ name: 'New step', method: 'GET', url: '/' }]) }, 'Add a step'),
      el('div', { cls: 'wrap', style: 'padding-top:12px' },
        button(stepping ? 'Next step' : 'Step through', nextStep, { disabled: Boolean(run) || !count, 'data-key': 'next-step' }),
        stepping ? button('End stepping', () => { stepping = null; results = {}; draw(); }) : null,
        button('Add from template', () => { ui.more = ui.more ? '' : 'templates'; showTemplates(); }, { 'aria-expanded': String(Boolean(ui.more)) }),
        button('Add steps from a file', pickSteps)),
      templates);
    if (key) list.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
  }

  function addSteps(nodes) {
    let first;
    const renamed = new Map();
    const added = nodes.map(source => {
      const node = structuredClone(source);
      const id = m.freshId(config, source.id || 'step' + (config.nodes.length + 1));
      if (source.id && id !== source.id) renamed.set(source.id, id);
      node.id = id;
      config.nodes.push(node);
      first ||= id;
      return node;
    });
    // References between the added steps follow their new ids.
    for (const node of added) {
      let copy = JSON.stringify(node);
      for (const [from, to] of renamed) copy = copy.replaceAll(`.responses.${from}.`, `.responses.${to}.`).replaceAll(`.responses.${from}[`, `.responses.${to}[`).replaceAll(`.responses.${from} `, `.responses.${to} `);
      const next = JSON.parse(copy);
      for (const rule of next.conditions || []) if (renamed.has(rule.node)) rule.node = renamed.get(rule.node);
      m.settleStatus(config, next);
      config.nodes[config.nodes.indexOf(node)] = next;
    }
    if (!first) return;
    typed();
    select(first);
  }

  const templates = el('div', { cls: 'col', style: 'padding-top:12px' });
  async function showTemplates() {
    if (!ui.more) return templates.replaceChildren();
    let groups = {};
    try { groups = await (await fetch('/api/templates/nodes')).json(); } catch { /* reported below */ }
    const all = Object.values(groups).filter(Array.isArray).flat();
    templates.replaceChildren(...(all.length ? all.map(item => el('button', { cls: 'btn', type: 'button', style: 'text-align:left;padding:10px 14px', onclick: () => {
      for (const name of item.requiredVariables || []) if (!Object.hasOwn(config.variables ||= {}, name)) config.variables[name] = '';
      ui.more = '';
      templates.replaceChildren();
      addSteps(item.nodes || []);
      if (item.requiredVariables?.length) { message = { title: 'Template added', text: 'Fill in these variables: ' + item.requiredVariables.join(', ') }; drawFoot(); }
    } }, item.templateName || item.id, el('span', { cls: 'mute', style: 'display:block;font-weight:400' }, item.description || '')))
      : [el('span', { cls: 'mute' }, 'No templates are available.')]));
  }

  function pickSteps() {
    const input = el('input', { type: 'file', accept: '.json,application/json', onchange: async () => {
      try {
        const data = JSON.parse(await input.files[0].text());
        const nodes = Array.isArray(data) ? data : data.nodes;
        if (!Array.isArray(nodes) || !nodes.length || !nodes.every(node => m.isObject(node) && node.method && node.url)) throw new Error();
        config.variables = { ...data.variables, ...config.variables };
        addSteps(nodes);
      } catch {
        message = { kind: 'bad', title: 'No steps added', text: 'That file is not a flow with steps.' };
        drawFoot();
      }
    } });
    input.click();
  }

  /* ---------- selected step ---------- */

  function flowView() {
    drawList();
    const node = current();
    return [el('div', { cls: 'fx-main' }, list, node ? detail(node) :
      el('section', { cls: 'fx-detail', style: 'padding:24px' }, el('p', { cls: 'mute', style: 'margin:0' }, 'Add a step to describe your first request.')))];
  }

  function detail(node) {
    const index = at();
    const move = by => { config.nodes.splice(index, 1); config.nodes.splice(index + by, 0, node); changed(); };
    const missing = m.missingNames(config, index);
    return el('section', { cls: 'fx-detail', 'aria-label': 'Selected step' },
      el('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:16px 20px;border-bottom:1px solid var(--line)' },
        el('label', { style: 'flex:1 1 240px' }, el('span', { cls: 'sr' }, 'Step name'),
          el('input', { cls: 'fx-name', 'data-key': 'name', value: node.name || node.id, oninput: event => { node.name = event.target.value; typed(); } })),
        button('Run to here', () => runFlow(index + 1), { disabled: Boolean(run) }),
        button('Move up', () => move(-1), { disabled: index === 0 }),
        button('Move down', () => move(1), { disabled: index === config.nodes.length - 1 }),
        button('Duplicate', () => {
          const copy = structuredClone(node);
          copy.id = m.freshId(config, node.id + 'Copy');
          copy.name = (node.name || node.id) + ' copy';
          delete copy.captures; // two steps saving one name would overwrite each other
          config.nodes.splice(index + 1, 0, copy);
          typed();
          select(copy.id);
        }),
        button('Delete', () => {
          config.nodes.splice(index, 1);
          delete got[node.id];
          typed();
          select(config.nodes[Math.max(0, index - 1)]?.id);
        }, { disabled: config.nodes.length < 2, style: 'color:var(--bad)' })),
      missing.length || node.importNotes?.length ? el('div', { cls: 'col', style: 'padding:16px 20px 0' },
        missing.length ? el('span', { cls: 'err' }, `No earlier step saves ${missing.join(', ')}. This step will fail until one does.`) : null,
        (node.importNotes || []).map((note, position) => el('div', { cls: 'warn', style: 'display:flex;align-items:center;gap:8px' },
          el('span', { style: 'flex:1;min-width:0' }, el('strong', {}, note.status === 'partial' ? 'Partly converted. ' : 'Not converted. '), note.reason,
            note.source ? el('code', { cls: 'mono', style: 'display:block;margin-top:4px;white-space:pre-wrap' }, note.source) : null),
          el('button', { cls: 'text', type: 'button', onclick: () => {
            node.importNotes.splice(position, 1);
            if (!node.importNotes.length) delete node.importNotes;
            changed();
          } }, 'Dismiss')))) : null,
      el('div', { style: 'display:flex;flex-wrap:wrap' }, sendPane(node, index), backPane(node)));
  }

  /** A text field that inserted names can go into. */
  function nameField(props, where) {
    const remember = event => {
      target = event.target;
      caret = event.target.selectionStart;
      root.querySelectorAll('.fx-where').forEach(label => { label.textContent = 'Insert in ' + where; });
    };
    return el('input', { cls: 'mono', ...props, onfocus: remember, onselect: remember, onkeyup: remember, onclick: remember });
  }
  function insert(name) {
    const field = target?.isConnected ? target : root.querySelector('[data-key=url]');
    const position = target?.isConnected && caret !== null ? caret : field.value.length;
    field.value = field.value.slice(0, position) + `{${name}}` + field.value.slice(position);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    caret = position + name.length + 2;
    field.focus();
    field.setSelectionRange(caret, caret);
  }

  function sendPane(node, index) {
    const seen = new Set();
    const available = m.savedValues(config).filter(value => value.step < index && !seen.has(value.name) && seen.add(value.name));
    const answers = [...new Set(config.nodes.slice(0, index + 1).flatMap(other => Object.keys(other.userPrompts || {})))];
    const chip = (name, cls) => el('button', { type: 'button', 'aria-label': `Insert ${name}`, onmousedown: event => event.preventDefault(), onclick: () => insert(name),
      style: 'min-height:44px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);display:flex;align-items:center;gap:8px' },
    el('span', { cls }, name), el('span', { cls: 'mute fx-where' }, 'Insert in path'));
    return el('div', { cls: 'fx-pane' }, el('h2', {}, 'Send'),
      el('div', { cls: 'row' },
        el('label', {}, el('span', { cls: 'sr' }, 'Method'), el('select', { cls: 'mono', style: 'width:104px', 'data-key': 'method', value: node.method, onchange: event => { node.method = event.target.value; changed(); } },
          [...new Set([...METHODS, node.method])].map(name => el('option', {}, name)))),
        el('label', { style: 'flex:1;min-width:0' }, el('span', { cls: 'sr' }, 'Path'),
          nameField({ style: 'width:100%', 'data-key': 'url', value: friendly(node.url), oninput: event => { node.url = real(event.target.value); typed(); } }, 'path'))),
      el('div', { cls: 'col' }, el('span', { style: 'font-weight:500' }, 'Values from earlier steps'),
        available.length || answers.length
          ? el('div', { cls: 'wrap' }, available.map(value => chip(value.name, 'v' + value.colour)), answers.map(name => chip('input.' + name, 'mono')))
          : el('span', { cls: 'mute' }, 'None yet. Save a value from a response and later steps can use it.')),
      el('div', { cls: 'fx-parts' }, ['Body', 'Headers', 'Options'].map(part =>
        el('button', { type: 'button', 'aria-pressed': String(ui.part === part), 'data-key': 'part-' + part, onclick: () => { ui.part = part; draw(); } }, part))),
      ui.part === 'Body' ? bodyPart(node) : ui.part === 'Headers' ? headersPart(node) : optionsPart(node, index));
  }

  /** Name and value rows. Blank rows stay on screen but are not stored. */
  function rowsEditor(key, read, save, { labels = ['Name', 'Value'], add = 'Add row', where = null } = {}) {
    const rows = (ui.rows[key] ||= read());
    const field = (row, index, side) => {
      const props = { 'aria-label': labels[side === 'k' ? 0 : 1], placeholder: labels[side === 'k' ? 0 : 1], value: row[side], 'data-key': `${key}-${index}-${side}`,
        style: `flex:${side === 'k' ? 2 : 3} 1 0`, oninput: event => { row[side] = event.target.value; save(rows); typed(); } };
      return side === 'v' && where ? nameField(props, where) : el('input', { cls: 'mono', ...props });
    };
    return [rows.map((row, index) => el('div', { cls: 'row' }, field(row, index, 'k'), field(row, index, 'v'),
      removeButton('Remove row', () => { rows.splice(index, 1); save(rows); changed(); }))),
    button(add, () => { rows.push({ k: '', v: '' }); draw(); root.querySelector(`[data-key="${CSS.escape(`${key}-${rows.length - 1}-k`)}"]`)?.focus(); }, { style: 'align-self:flex-start' })];
  }
  const setOrDelete = (object, key, value) => { if (Object.keys(value).length) object[key] = value; else delete object[key]; };

  function bodyPart(node) {
    if (node.method === 'GET' || node.method === 'DELETE') return el('span', { cls: 'mute' }, node.method + ' requests are sent without a body.');
    const fits = node.body === undefined || m.isObject(node.body);
    if (fits && !ui.asText) {
      return el('div', { cls: 'col' }, el('span', { cls: 'mute' }, 'Sent as JSON.'),
        rowsEditor('body', () => m.toRows(node.body, config), rows => setOrDelete(node, 'body', m.fromRows(rows, config)), { where: 'body' }),
        el('button', { cls: 'text', type: 'button', style: 'align-self:flex-start;padding:0', onclick: () => { ui.asText = true; draw(); } }, 'Edit as text'));
    }
    const note = el('span', { cls: 'mute' });
    const describe = () => { note.textContent = typeof node.body === 'string' ? 'Sent as plain text, exactly as written.' : 'Sent as JSON.'; };
    describe();
    return el('div', { cls: 'col' }, note,
      el('textarea', { cls: 'mono', 'aria-label': 'Body', 'data-key': 'raw', value: typeof node.body === 'string' ? node.body : node.body === undefined ? '' : JSON.stringify(node.body, null, 2), oninput: event => {
        const value = event.target.value;
        if (!value.trim()) delete node.body;
        else try { const parsed = JSON.parse(value); node.body = parsed !== null && typeof parsed === 'object' ? parsed : value; } catch { node.body = value; }
        describe();
        typed();
      } }),
      el('button', { cls: 'text', type: 'button', style: 'align-self:flex-start;padding:0', onclick: () => {
        if (node.body !== undefined && !m.isObject(node.body)) { note.textContent = 'Rows need a JSON object, such as {"title": "Test"}.'; return; }
        ui.asText = false;
        delete ui.rows.body;
        draw();
      } }, 'Edit as rows'));
  }

  function headersPart(node) {
    const inherited = Object.entries(config.defaults?.headers || {}).map(([key, value]) => `${key}: ${friendly(value)}`);
    return el('div', { cls: 'col' }, el('span', { cls: 'mute' }, inherited.length ? `${inherited.join(', ')} ${inherited.length > 1 ? 'are' : 'is'} added from Defaults.` : 'Defaults add no headers.'),
      rowsEditor('headers', () => Object.entries(node.headers || {}).map(([k, v]) => ({ k, v: friendly(v) })), rows => setOrDelete(node, 'headers', m.fromRows(rows, config, true)), { where: 'header' }));
  }

  const numberInput = (value, props, save) => el('input', { inputmode: 'numeric', value: value ?? '', ...props, oninput: event => {
    const input = event.target.value.trim();
    const good = !input || Number(input) > 0;
    event.target.setAttribute('aria-invalid', String(!good));
    if (good) { save(input ? Number(input) : undefined); typed(); }
  } });

  function optionsPart(node, index) {
    const prompts = Object.entries(node.userPrompts || {});
    const assign = (key, value) => { if (value === undefined || value === '') delete node[key]; else node[key] = value; };
    return el('div', { cls: 'col', style: 'gap:18px' },
      el('div', { cls: 'fx-grid' },
        el('label', { cls: 'field' }, 'Timeout, seconds', numberInput(node.timeout, { 'data-key': 'timeout', placeholder: `${config.defaults?.timeout || 30} (default)` }, value => assign('timeout', value))),
        prompts.length > 1 ? null : el('label', { cls: 'field' }, 'Ask me for a value first',
          el('input', { placeholder: 'Verification code', 'data-key': 'ask', value: prompts[0]?.[1], onchange: draw, oninput: event => {
            const question = event.target.value;
            setOrDelete(node, 'userPrompts', question ? { [Object.keys(node.userPrompts || {})[0] || prompts[0]?.[0] || 'answer']: question } : {});
            delete ui.rows.prompts;
            typed();
          } })),
        el('label', { cls: 'field' }, 'Open link from response', el('input', { cls: 'mono', placeholder: '.authorizationUrl', 'data-key': 'launch', value: node.launchBrowser, oninput: event => {
          const path = event.target.value.trim();
          const good = !path || path.startsWith('.');
          event.target.setAttribute('aria-invalid', String(!good));
          if (good) { assign('launchBrowser', path); typed(); }
        } }))),
      prompts.length ? el('div', { cls: 'col' }, el('h3', {}, 'Questions before this step'), el('span', { cls: 'mute' }, 'Each answer gets a name, so steps can use it.'),
        rowsEditor('prompts', () => prompts.map(([k, v]) => ({ k, v })), rows => setOrDelete(node, 'userPrompts', Object.fromEntries(rows.filter(row => /^\w+$/.test(row.k)).map(row => [row.k, row.v]))), { labels: ['Answer name', 'Question'], add: 'Add question' })) : null,
      conditionsPart(node, index),
      el('label', { style: 'display:flex;align-items:center;gap:10px;min-height:44px' }, el('input', { type: 'checkbox', checked: node.skipDefaultValidations === true, 'data-key': 'skip', style: 'width:20px;height:20px;accent-color:var(--act)', onchange: event => {
        if (event.target.checked) node.skipDefaultValidations = true; else delete node.skipDefaultValidations;
        changed();
      } }), 'Leave out the checks set in Defaults'));
  }

  function conditionsPart(node, index) {
    const sources = [
      ...config.nodes.slice(0, index).map(other => ['node:' + other.id, 'Response of ' + (other.name || other.id)]),
      ...Object.keys(config.variables || {}).map(name => ['variable:' + name, 'Variable ' + name]),
      ...[...new Set(config.nodes.slice(0, index + 1).flatMap(other => Object.keys(other.userPrompts || {})))].map(name => ['input:' + name, 'Answer ' + name])
    ];
    const ops = m.OPS.filter(([op]) => !['contains', 'type'].includes(op));
    const rules = node.conditions || [];
    const write = next => { if (next.length) node.conditions = next; else delete node.conditions; };
    return el('div', { cls: 'col' }, el('h3', {}, 'Run this step only when'),
      rules.length ? null : el('span', { cls: 'mute' }, 'Always runs.'),
      rules.map((rule, position) => {
        const kind = ['node', 'variable', 'input'].find(name => name in rule);
        const op = rule.exists === false ? 'missing' : ops.map(([name]) => name).find(name => name in rule);
        if (!kind || !op) return el('div', { cls: 'wrap' }, el('code', { cls: 'mono', style: 'flex:1' }, JSON.stringify(rule)), removeButton('Remove condition', () => { write(rules.filter(other => other !== rule)); changed(); }));
        const source = kind + ':' + rule[kind];
        const value = rule[op];
        const rebuild = (nextOp, input, nextSource = source) => {
          const split = nextSource.indexOf(':');
          const next = { [nextSource.slice(0, split)]: nextSource.slice(split + 1) };
          if (next.node) next.field = rule.field || '.id';
          if (nextOp === 'exists' || nextOp === 'missing') next.exists = nextOp === 'exists';
          else next[nextOp] = m.parseValue(input ?? '', config);
          rules[position] = next;
        };
        const shownValue = typeof value === 'boolean' && op === 'exists' ? '' : m.showValue(value ?? '', config);
        return el('div', { cls: 'wrap' },
          el('select', { 'aria-label': 'Where the value comes from', style: 'flex:2 1 160px', value: source, onchange: event => { rebuild(op, shownValue, event.target.value); changed(); } },
            options(sources.some(([key]) => key === source) ? sources : [[source, rule[kind] + ' (not available here)'], ...sources])),
          kind === 'node' ? el('input', { cls: 'mono', 'aria-label': 'Response field', style: 'flex:1 1 90px', 'data-key': `cond-f-${position}`, value: rule.field, oninput: event => {
            const good = event.target.value.startsWith('.');
            event.target.setAttribute('aria-invalid', String(!good));
            if (good) { rules[position].field = event.target.value; typed(); }
          } }) : null,
          el('select', { 'aria-label': 'Condition', style: 'width:148px', value: op, onchange: event => { rebuild(event.target.value, shownValue); changed(); } }, options(ops)),
          ['exists', 'missing'].includes(op) ? null : el('input', { cls: 'mono', 'aria-label': 'Expected value', style: 'flex:1 1 90px', 'data-key': `cond-v-${position}`, value: shownValue, oninput: event => { rules[position][op] = m.parseValue(event.target.value, config); typed(); } }),
          removeButton('Remove condition', () => { write(rules.filter(other => other !== rule)); changed(); }));
      }),
      button('Add condition', () => {
        const [first] = sources[0];
        const split = first.indexOf(':');
        const rule = { [first.slice(0, split)]: first.slice(split + 1), exists: true };
        if (rule.node) rule.field = '.id';
        write([...rules, rule]);
        changed();
      }, { disabled: !sources.length, style: 'align-self:flex-start' }));
  }

  /* ---------- response, saved values and checks ---------- */

  function backPane(node) {
    const response = got[node.id];
    const all = response ? ui.headers ? Object.entries(response.headers || {}).map(([header, value]) => ({ header, value })) : m.responseFields(response.body) : [];
    const fields = ui.allFields ? all : all.slice(0, SHOWN_FIELDS);
    const count = Array.isArray(response?.body) && response.body.length ? `, first of ${response.body.length} items` : '';
    return el('div', { cls: 'fx-pane', style: 'background:var(--soft);border-radius:0 0 14px 0' },
      el('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:12px' }, el('h2', {}, 'Get back'), el('span', { cls: 'mute' }, response ? `Status ${response.status}${count}` : '')),
      response ? el('div', { cls: 'col' },
        el('div', { style: 'background:var(--card);border:1px solid var(--line);border-radius:10px' }, fields.length ? fields.map((field, index) => fieldRow(node, field, index)) : el('p', { cls: 'mute', style: 'margin:0;padding:14px' }, 'The response was empty.')),
        el('div', { cls: 'wrap' },
          all.length > fields.length ? el('button', { cls: 'text', type: 'button', onclick: () => { ui.allFields = true; draw(); } }, `Show all ${all.length} values`) : null,
          el('button', { cls: 'text', type: 'button', onclick: () => { ui.headers = !ui.headers; ui.allFields = false; draw(); } }, ui.headers ? 'Show body' : 'Show headers'),
          linkButton(node, response)))
        : el('p', { cls: 'mute', style: 'margin:0;padding:24px;border:1.5px dashed var(--line);border-radius:10px' }, 'No response yet. Run the flow once, then pick the values you want to save or check.'),
      savedPart(node), checksPart(node));
  }

  function linkButton(node, response) {
    const link = node.launchBrowser && m.responseFields(response.body).find(field => field.path === node.launchBrowser)?.value;
    return /^https?:\/\//i.test(link) ? el('a', { href: link, target: '_blank', rel: 'noopener noreferrer', style: 'padding:0 10px' }, 'Open link') : null;
  }

  function fieldRow(node, field, index) {
    const same = rule => (field.header ? rule.from === 'header' && rule.header.toLowerCase() === field.header.toLowerCase() : rule.from === 'body' && rule.path === field.path);
    const rule = (node.captures || []).find(same);
    const colour = rule && m.savedValues(config).find(value => value.name === rule.name).colour;
    const act = () => (rule ? drop(node, rule) : keep(node, field));
    return el('div', { style: `display:flex;flex-wrap:wrap;align-items:center;gap:0 10px;padding:4px 6px 4px 14px;${index ? 'border-top:1px solid var(--line)' : ''}` },
      el('span', { cls: 'mono', style: 'flex:1 1 120px;min-width:0;overflow-wrap:anywhere;padding:4px 0' }, el('span', { cls: 'mute' }, field.header || m.fieldLabel(field.path)), el('br'),
        el('span', {}, m.shown(field.value).slice(0, 300))),
      rule ? el('button', { type: 'button', 'aria-label': 'Stop saving ' + rule.name, onclick: act, style: 'height:44px;padding:0 6px;border:0;background:none' }, el('span', { cls: 'v' + colour }, rule.name))
        : el('button', { cls: 'text', type: 'button', onclick: act }, 'Save'),
      el('button', { cls: 'text', type: 'button', onclick: () => {
        const value = field.value;
        const check = field.header ? { header: field.header, equals: m.shown(value) }
          : value !== null && typeof value === 'object' ? { jsonpath: field.path, exists: true }
            : value === null ? { jsonpath: field.path, type: 'null' }
              : { jsonpath: field.path, equals: value, ...(typeof value === 'string' ? {} : { type: typeof value }) };
        (node.validations ||= []).push(check);
        changed();
      } }, 'Check'));
  }

  function keep(node, field) {
    const name = m.freshName(config, field.header || m.lastPart(field.path));
    (node.captures ||= []).push(field.header ? { name, from: 'header', header: field.header } : { name, from: 'body', path: field.path });
    changed();
  }
  function drop(node, rule) {
    node.captures = node.captures.filter(other => other !== rule);
    if (!node.captures.length) delete node.captures;
    changed();
  }

  function savedPart(node) {
    if (!node.captures?.length) return null;
    return el('div', { cls: 'col', style: 'gap:10px' }, el('h3', {}, 'Saved values'), node.captures.map((rule, index) => {
      const error = el('span', { cls: 'err', hidden: true });
      const from = rule.from === 'status' ? 'status' : rule.header || rule.path;
      return el('div', { cls: 'col', style: 'gap:4px' }, el('div', { cls: 'wrap' },
        el('span', { cls: 'mono', style: 'flex:1 1 90px;min-width:0;overflow-wrap:anywhere' }, from, rule.whenStatus ? el('span', { cls: 'mute' }, ` when status is ${rule.whenStatus}`) : null),
        el('span', { cls: 'mute' }, 'as'),
        el('input', { cls: 'mono', 'aria-label': 'Saved name', 'data-key': 'saved-' + index, style: 'flex:1 1 90px;width:90px', value: rule.name, onchange: event => {
          const problem = m.renameSaved(config, rule.name, event.target.value.trim());
          error.textContent = problem;
          error.hidden = !problem;
          event.target.setAttribute('aria-invalid', String(Boolean(problem)));
          if (!problem) { ui.rows = {}; changed(); }
        } }),
        removeButton('Stop saving ' + rule.name, () => drop(node, rule))), error);
    }));
  }

  function checksPart(node) {
    const rules = node.validations || [];
    const result = results[node.id];
    const offset = m.inheritedCount(config, node);
    const own = result?.checks.slice(offset) || [];
    const write = next => { if (next.length) node.validations = next; else delete node.validations; };
    const add = rule => { write([...rules, rule]); m.settleStatus(config, node); changed(); };
    let last = -1;
    return el('div', { cls: 'col', style: 'gap:10px' }, el('h3', {}, 'Checks'),
      rules.length || offset ? null : el('span', { cls: 'mute' }, 'With no checks, this step expects status 200.'),
      (result?.checks || []).slice(0, offset).filter(check => !check.passed).map(check => el('span', { cls: 'err' }, 'Check from Defaults. ' + m.failureText(check, got[node.id]))),
      m.checkRows(rules).map((row, position) => {
        const failed = row.index !== last && own[row.index] && !own[row.index].passed;
        last = row.index;
        const fixed = row.kind === 'status' || row.kind === 'time';
        const value = ['exists', 'missing'].includes(row.op) ? '' : row.key === 'type' || row.key === 'contains' || row.kind === 'header' ? friendly(row.value)
          : 'type' in rules[row.index] && rules[row.index].type === 'string' ? m.showValue(row.value, config) : typeof row.value === 'string' ? friendly(row.value) : m.showValue(row.value, config);
        const update = (op, input, event) => {
          const next = m.setCheck(rules[row.index], row, op, input, config);
          event?.target.setAttribute('aria-invalid', String(!next));
          if (next) rules[row.index] = next;
          return next;
        };
        const allowed = row.kind === 'header' ? ['exists', 'missing', 'equals', 'notEquals', 'contains'] : m.OPS.map(([op]) => op);
        return el('div', { cls: 'col', style: 'gap:4px' }, el('div', { cls: 'wrap' },
          row.kind === 'header' ? el('input', { cls: 'mono', 'aria-label': 'Header name', 'data-key': `check-h-${position}`, style: 'flex:1 1 90px;width:90px', value: row.label, oninput: event => { if (event.target.value.trim()) { rules[row.index].header = event.target.value.trim(); typed(); } } })
            : el('span', { cls: 'mono', style: 'flex:1 1 90px;min-width:0;overflow-wrap:anywhere' }, row.label),
          fixed ? el('span', { style: 'flex:none;width:148px;box-sizing:border-box;padding-left:13px' }, row.kind === 'time' ? 'is less than' : 'equals')
            : el('select', { 'aria-label': 'Condition', 'data-key': `check-o-${position}`, style: 'width:148px', value: row.op, onchange: event => { update(event.target.value, event.target.value === 'type' ? 'string' : value); changed(); } },
              options(m.OPS.filter(([op]) => allowed.includes(op)))),
          ['exists', 'missing'].includes(row.op) ? null
            : row.op === 'type' ? el('select', { 'aria-label': 'Expected type', 'data-key': `check-v-${position}`, style: 'flex:1 1 90px', value: row.value, onchange: event => { update('type', event.target.value); changed(); } },
              ['string', 'number', 'boolean', 'object', 'array', 'null'].map(name => el('option', {}, name)))
              : el('input', { cls: 'mono', 'aria-label': 'Expected value', 'data-key': `check-v-${position}`, style: 'flex:1 1 90px;width:90px', value, oninput: event => {
                const next = update(row.op, event.target.value, event);
                if (next && row.kind === 'status') row.key = Object.keys(next)[0];
                if (next) typed();
              } }),
          removeButton('Remove check', () => {
            write(m.removeCheck(rules, row));
            changed();
          })), failed ? el('span', { cls: 'err' }, m.failureText(own[row.index], got[node.id])) : null);
      }),
      el('div', { cls: 'wrap' }, [['Check status', { httpStatusCode: 200 }], ['Check time', { responseTimeLessThan: 1000 }], ['Check header', { header: 'content-type', exists: true }]].map(([label, rule]) =>
        el('button', { cls: 'text', type: 'button', style: 'padding:0 6px', onclick: () => add(rule) }, label))));
  }

  /* ---------- other views ---------- */

  function variablesView() {
    config.variables ||= {};
    return [el('div', { cls: 'fx-page', style: 'gap:16px' }, el('h1', {}, 'Variables'),
      el('p', { cls: 'mute', style: 'margin:0' }, 'Values every step can use, such as a merchant ID. Type the name in braces, like {merchantId}, in a path or body.'),
      rowsEditor('variables', () => Object.entries(config.variables).map(([k, v]) => ({ k, v: String(v) })), rows => {
        const before = config.variables;
        config.variables = Object.fromEntries(rows.filter(row => /^[\w.-]+$/.test(row.k)).map(row =>
          [row.k, Object.hasOwn(before, row.k) && String(before[row.k]) === row.v ? before[row.k] : row.v]));
      }, { labels: ['Name', 'Value'], add: 'Add variable' }))];
  }

  function defaultsView() {
    const defaults = (config.defaults ||= {});
    return [el('div', { cls: 'fx-page' }, el('h1', {}, 'Defaults'), el('p', { cls: 'mute', style: 'margin:0' }, 'Used by every step unless the step sets its own.'),
      el('label', { cls: 'field', style: 'font-weight:500' }, 'Base URL', el('input', { cls: 'mono', 'data-key': 'base', value: friendly(defaults.baseUrl), oninput: event => {
        const value = real(event.target.value.trim());
        if (value) defaults.baseUrl = value; else delete defaults.baseUrl;
        typed();
      } })),
      el('div', { cls: 'fx-grid', style: 'gap:18px' },
        el('label', { cls: 'field', style: 'font-weight:500' }, 'Timeout, seconds', numberInput(defaults.timeout, { cls: 'mono', 'data-key': 'd-timeout', placeholder: '30' }, value => { if (value) defaults.timeout = value; else delete defaults.timeout; })),
        el('label', { cls: 'field', style: 'font-weight:500' }, 'Expected status', el('input', { cls: 'mono', inputmode: 'numeric', 'data-key': 'd-status', placeholder: '200', value: m.defaultStatus(config), oninput: event => {
          const good = m.setDefaultStatus(config, event.target.value);
          event.target.setAttribute('aria-invalid', String(!good));
          if (good) typed();
        } }))),
      el('div', { cls: 'col' }, el('h2', {}, 'Headers'),
        rowsEditor('d-headers', () => Object.entries(defaults.headers || {}).map(([k, v]) => ({ k, v: friendly(v) })), rows => setOrDelete(defaults, 'headers', m.fromRows(rows, config, true)))))];
  }

  function jsonView() {
    const json = JSON.stringify(config, null, 2);
    const copy = button('Copy JSON', async () => { try { await navigator.clipboard.writeText(json); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy was blocked'; } });
    return [el('div', { cls: 'fx-page', style: 'gap:16px;max-width:900px' },
      el('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px' }, el('h1', { style: 'overflow-wrap:anywhere' }, app.fileName), copy),
      el('pre', { cls: 'mono', style: 'margin:0;padding:20px;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow-x:auto;line-height:1.65' }, json))];
  }

  /* ---------- running ---------- */

  const post = (url, body, signal) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

  async function checkConfig() {
    try {
      const answer = await (await post('/api/validate', { config })).json();
      if (answer.error) throw new Error(answer.error);
      message = answer.valid ? { kind: 'ok', title: 'Config is valid', text: `${plural(config.nodes.length, 'step')} checked` }
        : { kind: 'bad', title: `${plural(answer.errors.length, 'problem')} found`, text: answer.errors.map(error => [error.nodeId, error.message].filter(Boolean).join(': ')).join('\n') };
    } catch (error) { message = { kind: 'bad', title: 'Could not check the config', text: error.message }; }
    drawFoot();
  }

  function record(step) {
    const status = { completed: 'ok', failed: 'fail', skipped: 'skip' }[step.status];
    results[step.id] = { st: status, checks: step.validations || [], error: step.error || '' };
    if (step.response) got[step.id] = step.response;
    if (status === 'fail') Object.assign(ui, { sel: step.id, rows: {} });
    if (step.launchBrowser && status === 'ok') {
      const link = m.responseFields(step.response.body).find(field => field.path === step.launchBrowser)?.value;
      // If the browser blocks this window, the "Open link" button is still there.
      if (/^https?:\/\//i.test(link)) window.open(link, '_blank', 'noopener');
    }
  }

  async function runFlow(limit = config.nodes.length) {
    if (run) return;
    const mine = run = { abort: new AbortController(), total: limit };
    Object.assign(ui, { view: 'Flow', rows: {} });
    results = {};
    stepping = message = log = null;
    draw();
    let ended = false;
    try {
      const response = await post('/api/execute-stream', { config: { ...config, nodes: config.nodes.slice(0, limit) } }, mine.abort.signal);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `The server answered ${response.status}`);
      const feed = m.eventReader((event, data) => {
        if (event === 'step_start') results[data.id] = { st: 'run', checks: [] };
        else if (event === 'step') record(data);
        else if (event === 'input_required') { ask(data).then(answers => answers && post('/api/provide-input', { executionId: data.executionId, stepIndex: data.stepIndex, userInput: answers })).catch(() => stop()); return; }
        else if (event === 'end') {
          ended = true;
          log = data.executionLog || null;
          if (data.error) message = { kind: 'bad', title: 'The flow could not run', text: data.error };
        } else return;
        draw();
      });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        feed(decoder.decode(value, { stream: true }));
      }
      if (!ended) throw new Error('The connection closed before the flow finished.');
    } catch (error) {
      for (const [id, result] of Object.entries(results)) if (result.st === 'run') delete results[id];
      message = mine.abort.signal.aborted ? { title: 'Stopped', text: 'Later steps did not run.' } : { kind: 'bad', title: 'The run did not finish', text: error.message };
    }
    if (run === mine) run = null;
    if (root.isConnected && main.isConnected) draw();
  }

  function stop() {
    if (dialog.open) dialog.close();
    run?.abort.abort();
  }

  async function nextStep() {
    if (run) return;
    if (!stepping) { results = {}; message = null; log = []; stepping = { next: 0, responses: [], captures: {}, input: {} }; }
    const session = stepping;
    const node = config.nodes[session.next];
    const mine = run = { abort: new AbortController(), total: config.nodes.length };
    results[node.id] = { st: 'run', checks: [] };
    Object.assign(ui, { view: 'Flow', sel: node.id, rows: {} });
    draw();
    try {
      if (Object.keys(node.userPrompts || {}).length) {
        const answers = await ask({ name: node.name || node.id, prompts: node.userPrompts });
        if (!answers) throw new Error('No answer was given.');
        Object.assign(session.input, answers);
      }
      const step = await (await post('/api/execute-step', { config, stepIndex: session.next, responses: session.responses, captures: session.captures, userInput: session.input }, mine.abort.signal)).json();
      if (!step.id) throw new Error(step.error || 'The server did not return a result.');
      record(step);
      log.push(step);
      session.captures = step.captures || session.captures;
      session.responses.push({ id: node.id, status: step.response?.status || 0, body: step.response?.body ?? {} });
      session.next++;
      if (step.status === 'failed' || session.next >= config.nodes.length) stepping = null;
    } catch (error) {
      delete results[node.id];
      stepping = null;
      message = mine.abort.signal.aborted ? { title: 'Stopped', text: 'Later steps did not run.' } : { kind: 'bad', title: 'The step did not run', text: error.message };
    }
    run = null;
    if (main.isConnected) draw();
  }

  /** Resolves with the answers, or null when the person stops the run. */
  function ask({ name, prompts }) {
    return new Promise(resolve => {
      let answers = null;
      const fields = Object.entries(prompts).map(([key, label]) => [key, el('input', { type: /pass|secret|pin\b/i.test(key) ? 'password' : 'text', autocomplete: 'off', required: true }), label]);
      dialog.replaceChildren(el('form', { cls: 'col', style: 'gap:16px', onsubmit: event => {
        event.preventDefault();
        answers = Object.fromEntries(fields.map(([key, input]) => [key, input.value]));
        dialog.close();
      } }, el('h2', {}, name), fields.map(([, input, label]) => el('label', { cls: 'field' }, String(label), input)),
      el('div', { cls: 'wrap', style: 'justify-content:flex-end' }, button('Stop', () => dialog.close()), el('button', { cls: 'go', type: 'submit' }, 'Continue'))));
      dialog.onclose = () => { resolve(answers); if (!answers) run?.abort.abort(); };
      dialog.showModal();
      fields[0]?.[1].focus();
    });
  }

  draw();
  return () => { stop(); };
}
