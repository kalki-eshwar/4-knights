import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { CoreWorker, spareCore, startDatabases } from '../src/web/coreWorker';

/** What each worker made does when it is told something: load badly, say it failed, or answer. */
type Plan = 'unloaded' | 'failed' | 'silent' | 'good';
let plans: Plan[] = [];
let made: Pretend[] = [];
class Pretend {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  ended = false;
  readonly plan = plans.shift() ?? 'good';
  constructor() {
    made.push(this);
  }
  postMessage(m: { start?: unknown; id?: number }) {
    queueMicrotask(() => {
      if (this.plan === 'unloaded') this.onerror?.({});
      else if (this.plan === 'failed') this.onmessage?.({ data: { failed: 'No room.' } });
      else if ('start' in m) this.onmessage?.({ data: { ready: true } });
      else if (this.plan === 'good') this.onmessage?.({ data: { id: m.id, answer: { ok: 'yes' } } });
    });
  }
  terminate() {
    this.ended = true;
  }
}
const make = () => new CoreWorker(new Pretend() as unknown as Worker, {} as WebAssembly.Module, null);
beforeEach(() => {
  plans = [];
  made = [];
});

test('a core whose script did not load is started again', async () => {
  plans = ['unloaded', 'unloaded'];
  const core = await startDatabases(make, 1);
  assert.equal(await core.call('info', {}), 'yes');
  assert.deepEqual(made.map((w) => w.ended), [true, true, false]);
});

test('it gives up after three tries, and at once when the core itself said no', async () => {
  plans = ['unloaded', 'unloaded', 'unloaded'];
  await assert.rejects(startDatabases(make, 1), /could not start/);
  assert.equal(made.length, 3);
  plans = ['failed'];
  await assert.rejects(startDatabases(make, 1), /No room/);
  assert.equal(made.length, 4);
});

test('no request is left waiting for a core that never got going, and the next one starts anew', async () => {
  plans = ['unloaded'];
  const spare = spareCore(make);
  await assert.rejects(spare.call('bot_move', {}), /could not start/);
  assert.equal(await spare.call('bot_move', {}), 'yes');
  assert.equal(await spare.call('bot_move', {}), 'yes');
  assert.equal(made.length, 2);
});

test('an error in a core that runs ends what waits, and it goes on', async () => {
  plans = ['silent'];
  const core = make();
  await core.ready;
  const asked = core.call('tree', {});
  made[0].onerror?.({});
  await assert.rejects(asked, /ran into an error/);
  assert.equal(core.broken, null);
});
