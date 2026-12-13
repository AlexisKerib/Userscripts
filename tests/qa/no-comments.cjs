'use strict';

const { execFileSync } = require('node:child_process');
const acorn = require('acorn');

function metadataRange(source, path) {
  if (!path.endsWith('.user.js')) return null;
  const match = /^(?:\uFEFF)?[ \t]*\/\/[ \t]*==UserScript==[ \t]*\r?\n[\s\S]*?^[ \t]*\/\/[ \t]*==\/UserScript==[ \t]*(?:\r?\n|$)/m.exec(source);
  return match?.index === 0 ? [0, match[0].length] : null;
}

function allowed(comment, source, range) {
  const { type, start, end, value } = comment;
  const raw = source.slice(start, end);
  const text = value.trim();
  if (start === 0 && raw.startsWith('#!')) return true;
  if (range && type === 'Line' && start >= range[0] && end <= range[1]) {
    return text === '' || text === '==UserScript==' || text === '==/UserScript==' ||
      /^@[a-z][\w:-]*(?:[ \t]+\S.*)?$/i.test(text);
  }
  if (type === 'Line' && /^#\s*(?:sourceURL|sourceMappingURL)=\S+$/.test(text)) return true;
  if (type === 'Block' && /^(?:#|@)__PURE__$/.test(text)) return true;
  const notice = text.replace(/^!\s*/, '').replace(/^\*\s*/, '');
  return /^(?:SPDX-License-Identifier:\s*\S|@license\b|Copyright(?:\s|\(c\)))/i.test(notice);
}

function prohibitedComments(source, path) {
  let comments = [];
  const options = { ecmaVersion: 'latest', allowHashBang: true, locations: true };
  try {
    acorn.parse(source, { ...options, sourceType: 'script', onComment: comments });
  } catch (error) {
    comments = [];
    acorn.parse(source, { ...options, sourceType: 'module', onComment: comments });
  }
  const range = metadataRange(source, path);
  return comments.filter(comment => !allowed(comment, source, range)).map(comment => ({
    raw: source.slice(comment.start, comment.end),
    line: comment.loc.start.line,
    column: comment.loc.start.column + 1,
  }));
}

function introducedComments(before, after, path) {
  const remaining = new Map();
  for (const { raw } of prohibitedComments(before, path)) {
    remaining.set(raw, (remaining.get(raw) || 0) + 1);
  }
  return prohibitedComments(after, path).filter(({ raw }) => {
    const count = remaining.get(raw) || 0;
    if (!count) return true;
    remaining.set(raw, count - 1);
    return false;
  });
}

function isSource(path) {
  return /\.(?:js|cjs|mjs)$/i.test(path) || path === '.githooks/pre-commit';
}

function checkChanges(base, head, cwd = process.cwd()) {
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  const tree = ref => git('rev-parse', '--verify', ref + '^{tree}').trim();
  base = tree(base);
  head = tree(head);
  const paths = git('diff', '--name-only', '--no-renames', '--diff-filter=AMT', '-z', base, head, '--')
    .split('\0').filter(isSource);
  const violations = [];
  for (const path of paths) {
    const entry = base + ':' + path;
    let before = '';
    try {
      execFileSync('git', ['cat-file', '-e', entry], { cwd, stdio: 'ignore' });
      before = git('show', entry);
    } catch (error) {
      if (error.status !== 1 && error.status !== 128) throw error;
    }
    const after = git('show', head + ':' + path);
    try {
      for (const comment of introducedComments(before, after, path)) violations.push({ path, ...comment });
    } catch (error) {
      throw Error(path + ': unable to parse JavaScript: ' + error.message);
    }
  }
  return violations;
}

if (require.main === module) {
  try {
    const [base, head = 'HEAD'] = process.argv.slice(2);
    if (!base) throw Error('Usage: node tests/qa/no-comments.cjs <base> [head]');
    const violations = checkChanges(base, head);
    for (const { path, line, column } of violations) {
      console.error(path + ':' + line + ':' + column + ': new or modified source comment; use clear code or an ADR.');
    }
    if (violations.length) process.exitCode = 1;
    else console.log('No new or modified prohibited source comments.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { introducedComments, checkChanges };
