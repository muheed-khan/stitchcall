'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const { createStudioApp } = require('../../engine/bin/stitchcall.js');
const messy = require('../fixtures/messy.postman_collection.json');
const environment = require('../fixtures/local.postman_environment.json');

test('Review real imports, edit a capture, preserve warnings and measure layout', async t => {
  const offline = process.env.STITCHCALL_OFFLINE === '1';
  let origin = 'http://studio.test';
  if (!offline) {
    const server = createStudioApp().listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  const browser = await chromium.launch({channel: 'msedge'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', async d => { errors.push(d.message()); await d.dismiss(); });
  await page.route('https://**', route => route.abort());
  if (offline) {
    const {convert} = require('../../converter');
    await page.route(origin+'/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/import/postman') {
        const {collection,environment} = route.request().postDataJSON();
        return route.fulfill({json:convert(collection,{environment})});
      }
      const [,prefix,...parts] = url.pathname.split('/');
      const dir = {flow:'../../converter/studio',import:'../import'}[prefix];
      const file = dir ? path.join(__dirname,dir,...parts) :
        path.join(__dirname,'../../engine/ui',prefix || 'index.html');
      return route.fulfill({path:file});
    });
  }
  await page.goto(origin);

  await page.getByText('Import a Postman collection',{exact:true}).click();
  await page.getByRole('heading',{name:'Import a Postman collection'}).waitFor();
  const toggle = page.getByRole('button',{name:/Switch between light and dark/});
  await toggle.click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  await toggle.click();
  for (const count of [10,100]) {
    const item = Array.from({length:count},(_,i)=>({...messy.item[i%2],name:'Request '+i}));
    const result = await page.evaluate(async data => {
      const response = await fetch('/api/import/postman',{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      if (!response.ok) throw Error('Import failed '+response.status);
      return response.json();
    },{collection:{...messy,item},environment});
    const ms = await page.evaluate(async result=>{
      const {renderConversion}=await import('/import/import.js');
      const host=document.createElement('div');
      host.className='postman';
      const panel=document.createElement('main');
      host.append(panel);
      document.body.append(host);
      const start=performance.now();
      renderConversion(panel,result,{});
      panel.getBoundingClientRect();
      const elapsed=performance.now()-start;
      host.remove();
      return elapsed;
    },result);
    t.diagnostic(count+' requests, review DOM and layout: '+ms.toFixed(1)+' ms');
  }
  const collection=structuredClone(messy);
  collection.item[0].event.push({
    listen: 'prerequest',
    script: {type: 'text/javascript', exec: ['pm.request.headers.upsert({key: "X-Demo", value: "yes"});']}
  });
  collection.item[0].event[0].script.exec.push('pm.environment.set("resultCode", pm.response.code);');
  collection.item[0].event[0].script.exec.push('console.log("<em>literal</em>");');
  for (const [label,data] of [['Collection',collection],['Environment (optional)',environment]]) {
    await page.getByLabel(label,{exact:true}).setInputFiles({name:label+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  }
  await page.getByRole('button',{name:'Review scripts'}).click();
  const panel=page.locator('.postman main');
  await panel.getByText('Your scripts, as steps').waitFor();
  assert.ok((await panel.innerText()).includes('<em>literal</em>'));
  assert.equal(await panel.locator('em').count(),0);
  for (const label of ['Save body', 'Save header', 'Save status', 'Set header X-Demo']) {
    assert.equal(await panel.getByText(label, {exact:true}).count(), 1, label);
  }
  await panel.getByLabel('header',{exact:true}).fill('x-trace');
  const submit=page.getByRole('button',{name:'Import 2 requests'});
  assert.ok(await submit.isDisabled());
  await panel.getByRole('button',{name:/Needs review/}).click();
  const boxes=panel.getByRole('checkbox');
  assert.equal(await boxes.count(),2);
  await boxes.first().check();
  assert.ok(await submit.isDisabled());
  await boxes.last().check();
  await submit.click();
  await page.getByRole('navigation',{name:'Flow views'}).waitFor();
  const nodes=await page.evaluate(()=>JSON.parse(localStorage.getItem('stitchcall-config')).nodes);
  assert.equal(nodes[0].captures[1].header,'x-trace');
  assert.equal(nodes[0].captures[0].name,'ticketId');
  assert.ok(nodes[1].url.includes('{{ .captures.ticketId }}'));
  assert.ok(nodes[0].importNotes.some(note=>note.source.includes('fastId')));
  assert.deepEqual(errors,[]);
});
