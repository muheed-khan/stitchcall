import { el } from '/flow/ui.js';

const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const line = (...children) => el('div', {cls:'inline'}, children);
const button = (text, onclick) => el('button', {type:'button', onclick}, text);

function field(object, key, label = key) {
  const original = object[key];
  const string = typeof original === 'string';
  const input = el('input', {cls:'mono', 'aria-label':label,
    value:string ? original : JSON.stringify(original)});
  input.oninput = () => {
    try {
      const value = string ? input.value : JSON.parse(input.value);
      if (typeof value !== typeof original || Array.isArray(value) !== Array.isArray(original)
          || (value === null) !== (original === null)) throw Error();
      object[key] = value;
      input.setCustomValidity('');
    } catch {
      input.setCustomValidity('Use the same value type as ' + JSON.stringify(original));
    }
  };
  return input;
}

function edit(node, target, colors) {
  const match = /^(captures|validations)\[(\d+)\]$/.exec(target);
  const key = target.slice('headers.'.length);
  if (target.startsWith('headers.') && node?.headers && Object.hasOwn(node.headers,key))
    return line(el('span', {}, 'Set header ' + key), field(node.headers,key));
  const step = match && node?.[match[1]]?.[match[2]];
  if (!step) return null;
  if (match[1] === 'captures') {
    if (!colors.has(step.name)) colors.set(step.name, colors.size % 2);
    return line(el('span', {}, 'Save ' + step.from), ['path','header'].filter(k => Object.hasOwn(step,k)).map(k => field(step,k)),
      el('span', {}, 'as'), el('span',{cls:'v'+colors.get(step.name)},step.name));
  }
  if (Object.hasOwn(step,'httpStatusCode'))
    return line('Check Status equals',field(step,'httpStatusCode','Expected value'));
  return line('Check',Object.keys(step).map(k => line(k,field(step,k,k === 'equals' ? 'Expected value' : k))));
}

export function renderConversion(panel, result, app) {
  const {config,report,source} = result;
  const nodes = new Map(config.nodes.map(n => [n.id,n]));
  const groups = new Map(), colors = new Map();
  const tabs = line(), summary = el('div'), note = el('span',{'aria-live':'polite'});
  const submit = button('Import '+count(config.nodes.length,'request'), () => {
    app.save(config, source.collectionName+'.json');
    app.go('flow');
  });
  submit.className = 'primary';
  panel.replaceChildren(summary,tabs);
  summary.append(el('h1',{},'Your scripts, as steps'), el('p',{},
    source.collectionName+'. '+count(config.nodes.length,'request')+', '+count(report.items.length,'script line')+'.'));
  const notice = text => panel.append(el('div',{cls:'notice'},text));
  for (const v of report.variables || []) if (v.resolution === 'unresolved') notice('Missing variable: '+v.name);
  for (const n of report.notices || []) notice([n.requestName || n.nodeId,n.source,n.reason].filter(Boolean).join(' / '));
  const rows = [];
  for (const item of report.items) {
    const node = nodes.get(item.nodeId);
    const id = node || JSON.stringify([item.scope,item.scopeName]);
    if (!groups.has(id)) {
      const section = el('section',{},line(el('span',{cls:'mono'},node?.method),
        el('h2',{},node?.name || item.requestName || item.scopeName || item.scope),el('span',{cls:'mono'},node?.url)));
      groups.set(id,section);
      panel.append(section);
    }
    const warn = ['partial','notConverted'].includes(item.status);
    const right = el('div',{cls:warn ? 'notice' : ''});
    const when = item.scriptType === 'test' ? 'After response' : 'Before request';
    const row = el('article',{},el('div',{},el('small',{},when+' · line '+item.line),
      el('code',{cls:'mono'},item.source)),right);
    groups.get(id).append(row);
    const ack = warn && el('input',{type:'checkbox'});
    if (warn) right.append(el('strong',{},item.status === 'partial' ? 'Partly converted' : 'Not converted'));
    const edits = item.appliesTo?.length ? [] : (item.target?.split(', ') || []).map(t => edit(node,t,colors)).filter(Boolean);
    if (warn || !edits.length) right.append(el('span',{},item.reason));
    if (item.appliesTo?.length) right.append(el('small',{},'Applies to '+item.appliesTo.join(', ')));
    right.append(...edits);
    if (ack) right.append(el('label',{cls:'inline'},ack,item.status === 'partial' ?
      'Import without the unsupported part' : 'Import without this script'));
    rows.push({row,ack,status:item.status});
  }
  if (!rows.length) panel.append('No script statements to review.');
  const filters = [['All',()=>true],['Needs review',r=>!!r.ack],['Converted',r=>r.status==='converted']];
  if (rows.some(r=>r.status==='ignored')) filters.push(['Ignored',r=>r.status==='ignored']);
  for (const [name,keep] of filters) {
    const tab = button(name+' '+rows.filter(keep).length, () => {
      for (const b of tabs.children) b.setAttribute('aria-pressed',String(b===tab));
      for (const r of rows) r.row.hidden = !keep(r);
      for (const group of groups.values()) group.hidden = !group.querySelector('article:not([hidden])');
    });
    tabs.append(tab);
  }
  tabs.firstChild.click();
  const update = () => {
    const warnings = rows.filter(r=>r.ack);
    const left = warnings.filter(r=>!r.ack.checked).length;
    const invalid = panel.querySelector('input:invalid');
    submit.disabled = !!(left || invalid || !config.nodes.length);
    note.style.color = submit.disabled ? 'var(--warn)' : 'var(--ink)';
    note.textContent = !config.nodes.length ? 'No requests to import.' : invalid ? 'Correct invalid values in All before import.' :
      left ? count(left,'script')+(left===1?' needs':' need')+' your decision before import.' :
      'Ready to import.'+(warnings.length ? ' '+count(warnings.length,'script')+' will be left out in whole or in part.' : '');
  };
  panel.oninput = update;
  update();
  panel.after(el('footer',{},line(note,button('Cancel',()=>app.go('start')),submit)));
}

export function mount(root, app) {
  const collection = el('input',{type:'file',accept:'.json',required:true});
  const environment = el('input',{type:'file',accept:'.json'});
  const error = el('div',{role:'alert'});
  const review = el('button',{cls:'primary'},'Review scripts');
  const form = el('form',{},el('h1',{},'Import a Postman collection'),
    el('label',{},'Collection',collection),el('label',{},'Environment (optional)',environment),
    error,line(button('Cancel',()=>app.go('start')),review));
  const panel = el('main',{},form);
  const screen = el('div',{cls:'postman'},el('header',{},app.brand(),app.themeButton()),panel);
  root.append(el('link',{rel:'stylesheet',href:'/import/import.css'}),screen);
  const controller = new AbortController();
  form.onsubmit = async event => {
    event.preventDefault();
    review.disabled = true;
    error.textContent = '';
    try {
      const read = async file => {
        if (!file) return undefined;
        try { return JSON.parse(await file.text()); }
        catch { throw Error('Could not read '+file.name+' as JSON.'); }
      };
      const [data,env] = await Promise.all([collection,environment].map(input=>read(input.files[0])));
      const response = await fetch('/api/import/postman',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({collection:data,environment:env})});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || result.message || 'Could not import collection.');
      renderConversion(panel,result,app);
    } catch (e) { error.textContent = e.message; }
    finally { review.disabled = false; }
  };
  return () => controller.abort();
}
