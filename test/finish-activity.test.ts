import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../examples/web/finish-activity.js', import.meta.url), 'utf8').replace('export ', '');

test('activity fades before collapsing, removes after finishing and ignores duplicate cleanup', async () => {
  let removed = 0;
  let animations = 0;
  let complete!: () => void;
  const finished = new Promise<void>(resolve => { complete = resolve; });
  const activity = {
    isConnected: true, hidden: false, dataset: {}, style: {},
    setAttribute() {}, getBoundingClientRect: () => ({ height: 24 }),
    remove: () => removed++,
    animate: (frames: { opacity: number; height: string }[], options: { duration: number }) => {
      animations++;
      assert.equal(frames[1]!.opacity, 0);
      assert.equal(frames[1]!.height, '24px');
      assert.equal(frames[2]!.height, '0px');
      assert.equal(options.duration, 320);
      return { finished };
    },
  };
  runInNewContext(`${source}\nfinishActivity(activity); finishActivity(activity);`, {
    activity, matchMedia: () => ({ matches: false }),
  });
  assert.equal(removed, 0);
  assert.equal(animations, 1);
  complete(); await finished;
  assert.equal(removed, 1);
});

test('reduced motion removes activity without animation', () => {
  let removed = false;
  runInNewContext(`${source}\nfinishActivity(activity);`, {
    activity: { isConnected: true, hidden: false, remove() { removed = true; } },
    matchMedia: () => ({ matches: true }),
  });
  assert.ok(removed);
});
