'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore, createSegments, KEYS } = require('../public/record-store');
const KEY = KEYS.docs;
function memory() { const map = new Map(); return { getItem: key => map.get(key) || null, setItem: (key, val) => map.set(key, val) }; }
const record = id => ({ id, transcript: `原文 ${id}`, name: id, card: null });
const start = Date.UTC(2026, 11, 9);

test('four hours make sixteen ordered 15-minute documents and no empty seventeenth document', () => {
  const output = [], clock = createSegments(start, s => output.push(s));
  for (let minute = 0; minute < 240; minute++) { clock.append(`第${minute}分钟。`, start + minute * 60000); clock.advance(start + (minute + 1) * 60000); }
  assert.equal(clock.advance(start + 14400000), true);
  clock.finish(start + 14400000);
  assert.equal(output.length, 16);
  output.forEach((r, i) => { assert.equal(r.index, i + 1); assert.equal(r.durationSeconds, 900); assert.ok(r.transcript.includes(`第${i * 15}分钟`)); assert.ok(!r.transcript.includes(`第${(i + 1) * 15}分钟`)); });
  assert.equal(output.map(r => r.transcript).join(''), Array.from({ length: 240 }, (_, i) => `第${i}分钟。`).join(''));
});
test('partial final segment and final interim hypothesis are retained once', () => {
  const output = [], clock = createSegments(start, s => output.push(s));
  clock.append('第一段', start + 1000); clock.advance(start + 900000);
  clock.append('第二段', start + 901000); clock.finish(start + 1000000, '最后一句'); clock.finish(start + 1000000, '最后一句');
  assert.equal(output.length, 2); assert.equal(output[1].durationSeconds, 100); assert.equal(output[1].transcript, '第二段最后一句');
});
test('a late interim result after the four-hour boundary cannot create a zero-duration seventeenth document', () => {
  const output = [], clock = createSegments(start, s => output.push(s));
  for (let i = 0; i < 16; i++) {
    clock.append(`第${i + 1}段`, start + i * 900000 + 1000);
    clock.advance(start + (i + 1) * 900000);
  }
  clock.finish(start + 14401000, '迟到的临时识别结果');
  assert.equal(output.length, 16);
  assert.ok(output.every(record => record.durationSeconds === 900));
});
test('empty time windows do not create records and late results beyond four hours are ignored', () => {
  const output = [], clock = createSegments(start, s => output.push(s));
  clock.advance(start + 900000); clock.append('有内容', start + 901000); clock.advance(start + 14400000); clock.append('超时结果', start + 14401000); clock.finish(start + 14402000);
  assert.equal(output.length, 1); assert.equal(output[0].index, 2); assert.equal(output[0].transcript, '有内容');
});
test('character guard splits without losing finalized text', () => {
  const output = [], clock = createSegments(start, s => output.push(s));
  clock.append('字'.repeat(60001), start + 10000); clock.finish(start + 20000);
  assert.deepEqual(output.map(r => r.transcript.length), [30000, 30000, 1]);
});
test('document storage keeps twenty records, updates in place and rejects the twenty-first without changing data', () => {
  const storage = memory(), store = createStore(storage); store.load();
  for (let i = 1; i <= 20; i++) assert.equal(store.put(record(String(i))), true);
  const before = storage.getItem(KEY); assert.equal(store.put(record('21')), false); assert.equal(storage.getItem(KEY), before);
  store.put({ ...record('3'), transcript: '修订', card: { title: '修订卡片' } });
  const reopened = createStore(storage); reopened.load(); assert.equal(reopened.list().length, 20); assert.equal(reopened.list()[2].transcript, '修订');
  reopened.clear(); assert.equal(createStore(storage).load().length, 0);
});
test('failed writes retain original records and a second tab cannot overwrite a changed revision', () => {
  const storage = memory(), one = createStore(storage), two = createStore(storage); one.load(); two.load();
  one.put(record('1')); assert.throws(() => two.put(record('2')), /另一个/);
  const old = storage.setItem; storage.setItem = () => { throw new Error('quota'); };
  assert.throws(() => one.clear(), /quota/); assert.equal(one.list().length, 1);
  storage.setItem = old; assert.equal(createStore(storage).load().length, 1);
});
test('corrupt storage is rejected without deleting its original bytes', () => {
  const storage = memory(); storage.setItem(KEY, 'broken'); assert.throws(() => createStore(storage).load()); assert.equal(storage.getItem(KEY), 'broken');
});
