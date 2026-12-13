'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const { introducedComments, checkChanges } = require('./no-comments.cjs');

const violations = (before, after, path = 'demo.user.js') => introducedComments(before, after, path);

test('rejects new line, block and trailing comments', () => {
  const source = '// explanation\nconst x = 1; /* why */\nconst y = 2; // note';
  assert.deepEqual(violations('', source).map(c => c.line), [1, 2, 3]);
});

test('does not mistake URLs, strings, templates, CSS or regexes for comments', () => {
  const source = [
    'const url = "https://example.com";',
    "const text = '/* no comment */';",
    'const css = ' + String.fromCharCode(96) + '/* CSS text */' + String.fromCharCode(96) + ';',
    'const pattern = /https?:\\/\\//;',
  ].join('\n');
  assert.equal(violations('', source).length, 0);
});

test('allows unchanged legacy comments, but rejects additions, duplicates and edits', () => {
  const before = '// old\nconst x = 1;';
  assert.equal(violations(before, '// old\nconst x = 2;').length, 0);
  assert.equal(violations(before, 'const x = 2;').length, 0);
  assert.equal(violations(before, '// old\n// old\nconst x = 2;').length, 1);
  assert.equal(violations(before, '// edited\nconst x = 2;').length, 1);
  assert.equal(violations('/* old\ntext */', '/* old */').length, 1);
});

test('allows userscript metadata only in a leading metadata block', () => {
  const header = '// ==UserScript==\n// @name Demo\n// @version 1.0.0\n//\n// ==/UserScript==\n';
  assert.equal(violations('', header + 'void 0;').length, 0);
  assert.equal(violations(header, header.replace('1.0.0', '1.0.1')).length, 0);
  assert.equal(violations('', header.replace('//\n', '// explanatory prose\n')).length, 1);
  assert.equal(violations('', 'void 0;\n' + header).length, 5);
  assert.equal(violations('', header, 'test.cjs').length, 5);
  assert.equal(violations('', header + '// @name outside').length, 1);
});

test('allows narrow directive and legal notice exceptions', () => {
  const source = '#!/usr/bin/env node\n// SPDX-License-Identifier: MIT\n/*! @license MIT */\n/*#__PURE__*/ f();\n//# sourceURL=demo.js';
  assert.equal(violations('', source, 'tool.cjs').length, 0);
  assert.equal(violations('', '/*! ordinary explanation */').length, 1);
});

test('supports module syntax and reports invalid syntax rather than silently passing', () => {
  assert.equal(violations('', 'export const x = 1; // explanation', 'tool.mjs').length, 1);
  assert.throws(() => violations('', 'const ='));
});

test('compares committed JavaScript changes without reading the worktree', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'userscripts-qa-'));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  try {
    git('init', '-q');
    git('config', 'user.email', 'qa@example.invalid');
    git('config', 'user.name', 'QA');
    writeFileSync(join(cwd, 'demo.user.js'), '// legacy\nconst x = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    writeFileSync(join(cwd, 'demo.user.js'), '// legacy\nconst x = 2; // new\n');
    writeFileSync(join(cwd, 'new.cjs'), '/* new */\n');
    writeFileSync(join(cwd, 'notes.md'), '// not JavaScript\n');
    git('add', '.');
    git('commit', '-qm', 'head');
    writeFileSync(join(cwd, 'demo.user.js'), 'const x = 3;\n');
    assert.deepEqual(checkChanges('HEAD^', 'HEAD', cwd).map(v => [v.path, v.line]), [
      ['demo.user.js', 2], ['new.cjs', 1],
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
