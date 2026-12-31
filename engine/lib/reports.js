const fs = require('node:fs');

function escapeText(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function writeReports(log, { junit, html }) {
  const rows = log.map(step => ({
    name: escapeText(step.name || step.id),
    status: step.status,
    time: step.duration || 0,
    detail: escapeText(step.error || step.skip_reason || '')
  }));
  const failed = rows.filter(row => row.status === 'failed').length;
  const skipped = rows.filter(row => row.status === 'skipped').length;
  const seconds = rows.reduce((sum, row) => sum + row.time, 0).toFixed(3);
  if (junit) {
    const cases = rows.map(row => {
      let content = '';
      if (row.status === 'failed') content = `<failure message="${row.detail}"/>`;
      if (row.status === 'skipped') content = `<skipped message="${row.detail}"/>`;
      return `  <testcase name="${row.name}" time="${row.time}">${content}</testcase>`;
    });
    fs.writeFileSync(junit, `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="API flow" tests="${rows.length}" failures="${failed}" errors="0" skipped="${skipped}" time="${seconds}">
${cases.join('\n')}
</testsuite>\n`);
  }
  if (html) {
    const table = rows.map(row =>
      `<tr><th scope="row">${row.name}</th><td class="${row.status}">${row.status}</td><td>${row.time}</td><td>${row.detail}</td></tr>`
    );
    fs.writeFileSync(html, `<!doctype html><html lang="en"><meta charset="utf-8"><title>API flow results</title>
<style>body{font:16px system-ui;margin:4vw;color:#182739}table{border-collapse:collapse;width:100%}
th,td{padding:12px;text-align:left;border-bottom:1px solid #ccd5dc}.failed{color:#a52028}.completed{color:#076947}</style>
<h1>API flow results</h1><p>${rows.length} steps · ${failed} failed · ${skipped} skipped · ${seconds} seconds</p>
<table><thead><tr><th>Step</th><th>Result</th><th>Seconds</th><th>Details</th></tr></thead>
<tbody>${table.join('\n')}</tbody></table></html>\n`);
  }
}

module.exports = { writeReports };
