const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../public/admin.html'), 'utf8');
const js = fs.readFileSync(path.join(__dirname, '../public/admin.js'), 'utf8');

test('Overview has a Storage card above Health, inside an overview-section stack', () => {
  const stack = html.indexOf('class="ov-stack span2" data-section="overview"');
  const storage = html.indexOf('id="panel-storage"');
  const health = html.indexOf('id="panel-health"');
  assert.ok(stack > -1, 'stack wrapper present');
  assert.ok(storage > stack && health > storage, 'Storage sits in the stack, above Health');
  assert.ok(html.includes('id="storage-body"'));
});

test('disk loading fills the Overview storage card from the same data as the hero', () => {
  assert.match(js, /renderOverviewStorage\(disks\)/);
  assert.match(js, /function renderOverviewStorage/);
});
