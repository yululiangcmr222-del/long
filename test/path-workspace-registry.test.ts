import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PathWorkspaceRegistry } from '../packages/host/src/path-workspace-registry.ts';

test('missing registered workspace can be hidden and stays hidden after reload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'missing-workspace-'));
  try {
    const available = join(dir, 'available');
    await mkdir(available);
    await writeFile(join(dir, 'workspaces.json'), JSON.stringify([
      { path: available, ownerId: 'available' },
      { path: join(dir, 'missing'), ownerId: 'missing' },
    ]));
    const registry = new PathWorkspaceRegistry(dir);
    await registry.load([]);
    assert.equal(await registry.available('missing'), false);
    assert.equal(await registry.remove('missing'), 'removed');
    const restarted = new PathWorkspaceRegistry(dir);
    await restarted.load([]);
    assert.equal(restarted.list().some(w => w.id === 'missing'), false);
    assert.equal(restarted.isHidden('missing'), true);
    assert.ok(restarted.get('missing'), 'retain registration for history ownership');
    assert.equal(await restarted.available('available'), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const concurrent of [false, true]) {
  test(concurrent ? 'concurrent removals leave one usable workspace' : 'missing projects and same-project aliases do not count as a usable replacement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'last-workspace-'));
    try {
      const root = join(dir, 'root'), checkout = join(dir, 'checkout'), other = join(dir, 'other');
      await mkdir(root); await mkdir(checkout);
      if (concurrent) await mkdir(other);
      const index = join(dir, 'workspaces.json');
      await writeFile(index, JSON.stringify([
        {path: root, ownerId: 'root'}, {path: checkout, ownerId: 'checkout', projectRoot: root},
        {path: other, ownerId: 'other'},
      ]));
      const registry = new PathWorkspaceRegistry(dir);
      await registry.load([]);
      if (concurrent) {
        const results = await Promise.all([registry.remove('root'), registry.remove('other')]);
        assert.deepEqual(results.sort(), ['last', 'removed']);
      } else {
        const before = await readFile(index, 'utf8');
        assert.equal(await registry.remove('root'), 'last');
        assert.equal(await readFile(index, 'utf8'), before);
        await mkdir(other);
        assert.equal(await registry.remove('root'), 'removed');
      }
      const restarted = new PathWorkspaceRegistry(dir);
      await restarted.load([]);
      const usable = await Promise.all(restarted.list().map(w => restarted.available(w.id)));
      assert.ok(usable.some(Boolean));
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  });
}
