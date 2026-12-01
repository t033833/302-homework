import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  getFirestore, connectFirestoreEmulator, doc, runTransaction,
  writeBatch, getDocFromServer, onSnapshot, terminate
} from 'firebase/firestore';

// Safety boundary: this harness refuses to run without the exact local emulator.
// It never evaluates the teacher page's initializeApp/configuration block.
const PROJECT = 'demo-302-board';
const HOST = '127.0.0.1';
const PORT = 8787;
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, `${HOST}:${PORT}`);
assert.ok(PROJECT.startsWith('demo-'));
const SOURCE_DIR = resolve(process.env.BOARD_RELEASE_DIR || fileURLToPath(new URL('../../', import.meta.url)));
const SOURCE_PATH = join(SOURCE_DIR, '302-cloud-index.html');
const { prepareSubmission, canUndoSubmission } = await import(pathToFileURL(join(SOURCE_DIR, 'assets/today-board-core.mjs')));
const source = await readFile(SOURCE_PATH, 'utf8');
const saveStart = source.indexOf('async function save(');
const saveEnd = source.indexOf('let taskOrderState=', saveStart);
const adapterStart = source.indexOf('function todayBoardState()');
const adapterEnd = source.indexOf('todayBoard=createTodayBoard', adapterStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart);
assert.ok(adapterStart >= 0 && adapterEnd > adapterStart);
const extracted = source.slice(saveStart, saveEnd) + '\n' + source.slice(adapterStart, adapterEnd);
assert.equal(extracted.includes('initializeApp'), false);
assert.equal(extracted.includes('homework-48ae5'), false);
// Compile unchanged source in the host realm. Firebase validates plain-object
// prototypes; node:vm literals incorrectly look like custom class instances.
const loadAdapter = new Function('scope', `with (scope) {\n${extracted}\nreturn {save,todayBoardState,registerTodaySubmission,undoTodaySubmission};\n}`);

const apps = ['writer', 'independent-reader'].map(name => initializeApp({
  projectId: PROJECT, apiKey: 'emulator-only-fake-key', appId: 'emulator-only-app'
}, `board-emulator-${name}`));
const stores = apps.map(app => {
  const store = getFirestore(app);
  connectFirestoreEmulator(store, HOST, PORT, { mockUserToken: { sub: 'fictional-teacher-emulator-only' } });
  return store;
});
const [writer, reader] = stores;
const DAY = '2026-12-01';
let sequence = 0;
const results = [];
const watchers = new Set();
const clone = value => structuredClone(value);

function fixture() {
  const number = ++sequence;
  const code = index => (number * 100 + index).toString(16).padStart(64, '0');
  return {
    owner: `fictional-teacher-${number}`,
    data: {
      names: Array.from({ length: 25 }, (_, index) => `虛構學生${index + 1}`),
      tasks: [
        { id: 'today-math', date: DAY, subject: '數學', name: '隔離測試數習', records: {
          0: { s: '缺交', at: '2026/12/1 07:30:00', note: '虛構復原備註' },
          1: { s: '待訂正', at: '2026/12/1 07:31:00' },
          2: { s: '已完成', at: '2026/12/1 07:32:00' },
          3: { s: '未檢查', at: '2026/12/1 07:33:00' }
        } },
        { id: 'today-language', date: DAY, subject: '國語', name: '隔離測試國語習作', records: {
          0: { s: '已繳交', at: '2026/12/1 07:34:00' },
          24: { s: '待訂正', at: '2026/12/1 07:35:00' }
        } },
        { id: 'yesterday-art', date: '2026-11-30', subject: '其他', name: '隔離測試美勞', records: {
          0: { s: '已完成', at: '2026/11/30 15:00:00' }
        } }
      ],
      parentEmails: {
        0: [`case-${number}-family-01-a@example.test`, `case-${number}-family-01-b@example.test`],
        1: [`case-${number}-family-02@example.test`],
        4: [`case-${number}-family-05@example.test`]
      },
      queryCodes: { 0: code(0), 1: code(1), 4: code(4) }
    }
  };
}

function projectionRecords(data, index) {
  return data.tasks.flatMap(task => {
    const record = task.records[index];
    return record && record.s !== '未檢查'
      ? [{ date: task.date, subject: task.subject, name: task.name, status: record.s }]
      : [];
  });
}

function allPaths(item) {
  return [`teachers/${item.owner}`,
    ...Object.values(item.data.parentEmails).flat().map(email => `parentViews/${email}`),
    ...Object.values(item.data.queryCodes).map(code => `codeViews/${code}`)
  ];
}

async function seed(item, revision = 7) {
  const batch = writeBatch(writer);
  batch.set(doc(writer, 'teachers', item.owner), { data: clone(item.data), revision });
  for (const [index, emails] of Object.entries(item.data.parentEmails)) {
    for (const email of emails) batch.set(doc(writer, 'parentViews', email), {
      seat: Number(index) + 1, records: projectionRecords(item.data, index), updatedAt: 'seed'
    });
  }
  for (const [index, code] of Object.entries(item.data.queryCodes)) batch.set(doc(writer, 'codeViews', code), {
    seat: Number(index) + 1, records: projectionRecords(item.data, index), updatedAt: 'seed'
  });
  await batch.commit();
}

async function readPersisted(path) {
  // Independent SDK app and explicit server reads exclude a local optimistic cache result.
  const snapshot = await getDocFromServer(doc(reader, path));
  assert.equal(snapshot.metadata.fromCache, false);
  return snapshot.data();
}

async function readAll(item) {
  return Object.fromEntries(await Promise.all(allPaths(item).map(async path => [path, await readPersisted(path)])));
}

async function assertProjections(item, expected) {
  for (const [index, emails] of Object.entries(expected.parentEmails)) {
    for (const email of emails) {
      const value = await readPersisted(`parentViews/${email}`);
      assert.equal(value.seat, Number(index) + 1);
      assert.deepEqual(value.records, projectionRecords(expected, index));
      assert.match(value.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(Object.hasOwn(value, 'names'), false);
      assert.equal(Object.hasOwn(value, 'parentEmails'), false);
    }
  }
  for (const [index, code] of Object.entries(expected.queryCodes)) {
    const value = await readPersisted(`codeViews/${code}`);
    assert.equal(value.seat, Number(index) + 1);
    assert.deepEqual(value.records, projectionRecords(expected, index));
    assert.match(value.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  }
}

function contextFor(item, store = writer, revision = 7) {
  const nodes = new Map();
  const alerts = [];
  const renders = [];
  let reloads = 0, transactions = 0, context;
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { inert: false, textContent: '' });
    return nodes.get(id);
  };
  context = {
    structuredClone, Date, JSON, Set, console,
    db: clone(item.data), ref: doc(store, 'teachers', item.owner),
    ready: true, busy: false, cloudReady: true, revision,
    navigator: { onLine: true }, store, $: node,
    prepareSubmission, canUndoSubmission, doc,
    orderedTaskGroups: () => [{ tasks: context.db.tasks }],
    render: () => renders.push({ busy: context.busy, revision: context.revision }),
    alert: message => alerts.push(message),
    location: { reload: () => { reloads++; } },
    // The callback and transaction object are the actual Firebase SDK implementation.
    runTransaction: (...args) => { transactions++; return runTransaction(...args); }
  };
  Object.assign(context, loadAdapter(context));
  return { context, nodes, alerts, renders, get reloads() { return reloads; }, get transactions() { return transactions; } };
}

function watchRevision(owner, revision) {
  let unsubscribe;
  let timer;
  const cancel = () => { clearTimeout(timer); unsubscribe?.(); watchers.delete(cancel); };
  watchers.add(cancel);
  const promise = new Promise((resolve, reject) => {
    timer = setTimeout(() => { unsubscribe?.(); reject(new Error('Independent onSnapshot timed out')); }, 10000);
    unsubscribe = onSnapshot(doc(reader, 'teachers', owner), { includeMetadataChanges: true }, snapshot => {
      if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && snapshot.data()?.revision >= revision) {
        cancel(); resolve(snapshot.data());
      }
    }, error => { clearTimeout(timer); unsubscribe?.(); reject(error); });
  });
  // The originating check can fail before awaiting the observer; still clean up.
  promise.catch(() => {});
  return promise;
}

async function check(name, action) {
  const start = Date.now();
  try {
    await action();
    results.push({ name, ok: true, milliseconds: Date.now() - start });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, ok: false, milliseconds: Date.now() - start, error: String(error.stack || error) });
    console.error(`FAIL ${name}: ${error.stack || error}`);
  } finally { for (const cancel of watchers) cancel(); }
}

try {
  await check('actual board/save transaction persists teacher plus all parent/code projections; second client receives snapshot', async () => {
    const item = fixture(); await seed(item);
    const h = contextFor(item);
    const observed = watchRevision(item.owner, 8);
    const receipt = await h.context.registerTodaySubmission('today-math', 0, DAY);
    assert.equal(receipt.ok, true, JSON.stringify({ receipt, alerts: h.alerts }));
    assert.equal(receipt.committedRevision, 8);
    const expected = clone(item.data); expected.tasks[0].records[0] = clone(receipt.after);
    assert.deepEqual(await readPersisted(`teachers/${item.owner}`), { data: expected, revision: 8 });
    assert.deepEqual(await observed, { data: expected, revision: 8 });
    await assertProjections(item, expected);
    assert.equal(h.context.revision, 8);
    assert.equal(h.context.busy, false);
    assert.equal(h.nodes.get('workspace').inert, false);
    assert.equal(h.renders.at(-1).busy, false);
    assert.equal(h.transactions, 1);
  });

  await check('undo restores an absent record by deleting it and updates persisted parent/code projections', async () => {
    const item = fixture(); await seed(item);
    const h = contextFor(item);
    const receipt = await h.context.registerTodaySubmission('today-math', 4, DAY);
    assert.equal(receipt.ok, true); assert.equal(receipt.before, undefined);
    assert.equal((await readPersisted(`teachers/${item.owner}`)).data.tasks[0].records[4].s, '已繳交');
    const undone = await h.context.undoTodaySubmission(receipt);
    assert.equal(undone.ok, true);
    const persisted = await readPersisted(`teachers/${item.owner}`);
    assert.equal(persisted.revision, 9);
    assert.deepEqual(persisted.data, item.data);
    assert.equal(Object.hasOwn(persisted.data.tasks[0].records, '4'), false);
    await assertProjections(item, item.data);
    assert.equal(h.transactions, 2);
  });

  await check('undo restores the exact original missing record and timestamp instead of inventing an unchecked state', async () => {
    const item = fixture(); await seed(item);
    const h = contextFor(item);
    const receipt = await h.context.registerTodaySubmission('today-math', 0, DAY);
    assert.equal(receipt.ok, true);
    assert.deepEqual(receipt.before, item.data.tasks[0].records[0]);
    assert.equal((await h.context.undoTodaySubmission(receipt)).ok, true);
    assert.deepEqual(await readPersisted(`teachers/${item.owner}`), { data: item.data, revision: 9 });
    await assertProjections(item, item.data);
  });

  await check('protected/completed/already-submitted states and invalid requests perform no transaction or data write', async () => {
    const item = fixture(); await seed(item);
    const h = contextFor(item); const before = await readAll(item);
    for (const [args, reason] of [
      [['today-math', 1, DAY], 'protected'],
      [['today-math', 2, DAY], 'protected'],
      [['today-language', 0, DAY], 'already'],
      [['today-math', 25, DAY], 'seat'],
      [['today-math', 0, '2026-11-30'], 'task']
    ]) {
      const result = await h.context.registerTodaySubmission(...args);
      assert.equal(result.ok, false); assert.equal(result.reason, reason);
    }
    for (const [key, value] of [['busy', true], ['ready', false], ['cloudReady', false]]) {
      const old = h.context[key]; h.context[key] = value;
      assert.equal((await h.context.registerTodaySubmission('today-math', 0, DAY)).ok, false);
      h.context[key] = old;
    }
    h.context.navigator.onLine = false;
    assert.equal((await h.context.registerTodaySubmission('today-math', 0, DAY)).ok, false);
    assert.equal(h.transactions, 0);
    assert.deepEqual(h.context.db, item.data);
    assert.deepEqual(await readAll(item), before);
  });

  await check('a newer server revision rejects a stale board write without changing any persisted document', async () => {
    const item = fixture(); await seed(item, 8);
    const h = contextFor(item, writer, 7); const before = await readAll(item);
    const result = await h.context.registerTodaySubmission('today-math', 0, DAY);
    assert.equal(result.ok, false); assert.equal(result.reason, 'save');
    assert.match(h.alerts[0], /其他裝置已更新/);
    assert.equal(h.reloads, 1);
    assert.equal(h.context.busy, false);
    assert.deepEqual(await readAll(item), before);
  });

  await check('two actual SDK clients racing the same revision produce one accepted update and no lost overwrite', async () => {
    const item = fixture(); await seed(item);
    const a = contextFor(item, writer); const b = contextFor(item, reader);
    const receipts = await Promise.all([
      a.context.registerTodaySubmission('today-math', 0, DAY),
      b.context.registerTodaySubmission('today-math', 4, DAY)
    ]);
    assert.equal(receipts.filter(result => result.ok).length, 1);
    assert.equal(receipts.filter(result => result.reason === 'save').length, 1);
    const accepted = receipts.find(result => result.ok);
    const expected = clone(item.data); expected.tasks[0].records[accepted.index] = clone(accepted.after);
    assert.deepEqual(await readPersisted(`teachers/${item.owner}`), { data: expected, revision: 8 });
    await assertProjections(item, expected);
    assert.equal(a.reloads + b.reloads, 1);
  });

  await check('consecutive board checks use acknowledged real transaction revisions before an extra teacher snapshot', async () => {
    const item = fixture(); await seed(item);
    const h = contextFor(item);
    const first = await h.context.registerTodaySubmission('today-math', 0, DAY);
    const second = await h.context.registerTodaySubmission('today-math', 4, DAY);
    assert.equal(first.ok, true); assert.equal(second.ok, true);
    assert.equal(first.committedRevision, 8); assert.equal(second.baseRevision, 8);
    assert.equal(second.committedRevision, 9); assert.equal(h.context.revision, 9);
    const expected = clone(item.data);
    expected.tasks[0].records[0] = clone(first.after); expected.tasks[0].records[4] = clone(second.after);
    assert.deepEqual(await readPersisted(`teachers/${item.owner}`), { data: expected, revision: 9 });
    await assertProjections(item, expected);
    assert.equal((await h.context.undoTodaySubmission(first)).reason, 'stale');
    assert.equal(h.transactions, 2);
    assert.equal(h.reloads, 0);
  });
} finally {
  for (const cancel of watchers) cancel();
  await Promise.all(stores.map(store => terminate(store)));
  await Promise.all(apps.map(app => deleteApp(app)));
  const sourceAfter = await readFile(SOURCE_PATH, 'utf8');
  assert.equal(sourceAfter, source, 'Release source changed during emulator verification; rerun against final code');
  const report = {
    projectId: PROJECT, emulator: `${HOST}:${PORT}`, sdkVersion: '11.10.0',
    sourcePath: SOURCE_PATH,
    sourceSha256: createHash('sha256').update(source).digest('hex'),
    sourceUnchangedDuringRun: true,
    extractedCodeSha256: createHash('sha256').update(extracted).digest('hex'),
    checkedAt: new Date().toISOString(),
    scope: 'Actual release save()/board adapter code and real Firebase Web SDK transactions against isolated Firestore emulator. DOM is a minimal stub. No production initialization or writes.',
    rulesScope: 'Emulator default allow-all rules; production authentication/security rules were not tested or changed.',
    harnessNote: 'Initial node:vm evaluation rejected cross-realm plain objects in the real SDK. Diagnostic confirmed native objects accepted and VM objects rejected. Final harness evaluates unchanged application functions in the host realm; no application change or Firestore transaction fake.',
    tests: results,
    passed: results.filter(item => item.ok).length,
    failed: results.filter(item => !item.ok).length
  };
  await writeFile(new URL('./report.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  console.log(`RESULT ${report.passed} passed; ${report.failed} failed; ${report.sourceSha256}`);
  if (report.failed) process.exitCode = 1;
}
