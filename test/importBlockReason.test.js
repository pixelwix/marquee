const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyImportBlock } = require('../lib/importBlockReason');

test('TBA title', () => {
  const r = classifyImportBlock('Episode has a TBA title and recently aired');
  assert.equal(r.kind, 'tbaTitle');
  assert.equal(r.forceAllowed, true);
  assert.match(r.guidance, /Force import/);
});

test('executable blocks force import, even alongside other messages', () => {
  for (const t of ['Caution: Found executable file with extension: .exe',
    'Episode has a TBA title and recently aired; Caution: Found executable file with extension: \'.exe\'']) {
    const r = classifyImportBlock(t);
    assert.equal(r.kind, 'executable');
    assert.equal(r.forceAllowed, false);
    assert.match(r.guidance, /Do not force-import/);
  }
});

test('sample and unknown show the raw first message', () => {
  assert.equal(classifyImportBlock('Sample file detected').kind, 'sample');
  const r = classifyImportBlock('Not a Custom Format upgrade; other');
  assert.equal(r.kind, 'unknown');
  assert.equal(r.guidance, 'Not a Custom Format upgrade');
  assert.equal(r.forceAllowed, true);
});

test('empty detail is unknown and truncates long text', () => {
  assert.equal(classifyImportBlock(null).kind, 'unknown');
  assert.ok(classifyImportBlock('x'.repeat(500)).guidance.length <= 200);
});

test('a web address in the message is not mistaken for an executable', () => {
  const r = classifyImportBlock('Not a Custom Format upgrade; see https://wiki.example.com/help');
  assert.notEqual(r.kind, 'executable');
  assert.equal(r.forceAllowed, true);
});
