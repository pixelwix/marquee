const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// A missing closing brace silently swallows every rule after it (it shipped once in v1.92.0
// after a merge), so every top-level comment-delimited section must start at depth 0.
test('public/style.css braces are balanced', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.strictEqual(depth, 0, 'unclosed block in style.css');
});
