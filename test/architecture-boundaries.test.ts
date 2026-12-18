import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

function* sources(dir: string): Generator<string> {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, item.name);
    if (item.isDirectory()) {
      if (!['dist', 'node_modules', 'public', 'coverage'].includes(item.name)) yield* sources(path);
    } else if (/[.][cm]?[jt]sx?$/.test(item.name)) yield path;
  }
}

test('production imports respect workspace boundaries', () => {
  const violations: string[] = [];
  const roots = ['apps', 'packages'];
  const apps = readdirSync('apps', { withFileTypes: true }).filter(d => d.isDirectory()).map(d =>
    JSON.parse(readFileSync(resolve('apps', d.name, 'package.json'), 'utf8')).name as string);
  for (const root of roots) for (const file of sources(root)) {
    const name = relative('.', file).split(sep).join('/');
    const owner = name.split('/').slice(0, 2).join('/');
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    function check(spec: string) {
      if (spec.startsWith('.')) {
        const target = relative('.', resolve(dirname(file), spec)).split(sep).join('/');
        if (!target.startsWith(owner + '/')) violations.push(name + ' -> ' + spec);
      } else if (apps.some(app => app === spec || spec.startsWith(app + '/')) ||
          ['examples/', 'apps/', 'packages/'].some(prefix => spec.startsWith(prefix)) ||
          (spec.startsWith('@long/') && spec.split('/')[2] === 'src')) {
        violations.push(name + ' -> ' + spec);
      }
    }
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) check(node.moduleSpecifier.text);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteralLike(arg)) check(arg.text);
      } else if (owner === 'packages/shared' && ts.isIdentifier(node) &&
          ['document', 'HTMLElement', 'customElements'].includes(node.text)) {
        violations.push(name + ': DOM reference ' + node.text);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(violations, []);
});
