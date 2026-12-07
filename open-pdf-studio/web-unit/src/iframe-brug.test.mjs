import { test } from 'node:test';
import assert from 'node:assert/strict';
import { koppelIframeBrug } from './iframe-brug.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const replies = [];
  const element = new EventTarget();
  element.instellingen = { gastheerOrigins: ['https://host.example'] };
  element.load = async () => ({ pages: 1 });
  element.opslaan = async () => new Uint8Array([37, 80, 68, 70]);
  const win = new EventTarget();
  win.parent = { postMessage: (data, origin) => replies.push({ data, origin }) };
  const send = (type, options = {}) => {
    const event = new Event('message');
    Object.assign(event, { data: { opds: 1, id: type, type, bytes: new ArrayBuffer(4) }, origin: 'https://host.example', source: win.parent }, options);
    win.dispatchEvent(event);
  };
  return { element, win, send, replies };
}
test('only the configured parent can issue commands; binding is idempotent', async () => {
  const f = fixture();
  const dispose = koppelIframeBrug(f.element, f.win);
  assert.equal(koppelIframeBrug(f.element, f.win), dispose);
  f.send('laad', { source: {} });
  f.send('laad', { origin: 'https://other.example' });
  await tick();
  assert.equal(f.replies.length, 0);
  f.send('laad');
  await tick();
  assert.equal(f.replies.length, 1);
  assert.equal(f.replies[0].origin, 'https://host.example');
  dispose();
  f.send('laad');
  await tick();
  assert.equal(f.replies.length, 1);
});
test('export waits for loading, and failed load does not poison the queue', async () => {
  const f = fixture();
  let finish;
  f.element.load = () => new Promise(resolve => { finish = resolve; });
  koppelIframeBrug(f.element, f.win);
  f.send('laad');
  f.send('opslaan');
  await tick();
  assert.equal(f.replies.length, 0);
  finish({ pages: 2 });
  await tick();
  assert.deepEqual(f.replies.map(r => r.data.type), ['laad:klaar', 'opslaan:klaar']);
  f.element.load = async () => { throw new Error('invalid PDF'); };
  f.send('laad');
  f.send('opslaan');
  await tick();
  assert.deepEqual(f.replies.slice(2).map(r => r.data.type), ['laad:fout', 'opslaan:klaar']);
});
test('disposal prevents late publication and queued export', async () => {
  const f = fixture();
  let finish;
  f.element.load = () => new Promise(resolve => { finish = resolve; });
  f.element.opslaan = async () => assert.fail('queued export must not run');
  const dispose = koppelIframeBrug(f.element, f.win);
  f.send('laad'); f.send('opslaan');
  await tick();
  dispose(); finish({ pages: 1 });
  await tick();
  assert.deepEqual(f.replies, []);
});
