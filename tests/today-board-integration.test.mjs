import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { prepareSubmission, canUndoSubmission } from '../assets/today-board-core.mjs';

// These tests execute the actual teacher-page adapter and save() implementation.
// The only database is a transaction fake in this process. No Firebase SDK,
// network requests, browser, credentials, or real student information are used.
const teacherSource = await readFile(new URL('../302-cloud-index.html', import.meta.url), 'utf8');
const saveStart = teacherSource.indexOf('async function save(');
const saveEnd = teacherSource.indexOf('let taskOrderState=', saveStart);
const adapterStart = teacherSource.indexOf('function todayBoardState()');
const adapterEnd = teacherSource.indexOf('todayBoard=createTodayBoard', adapterStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart, 'teacher save() extraction anchors must exist');
assert.ok(adapterStart >= 0 && adapterEnd > adapterStart, 'teacher board adapter extraction anchors must exist');
const integrationScript = new vm.Script(
  teacherSource.slice(saveStart, saveEnd) + '\n' + teacherSource.slice(adapterStart, adapterEnd),
  { filename: 'actual-teacher-board-adapter.js' }
);

const DAY = '2026-12-01';
const OWNER = 'fictional-teacher-a';
const TEACHER_PATH = `teachers/${OWNER}`;
const CODE_1 = 'a'.repeat(64);
const CODE_2 = 'b'.repeat(64);
const CODE_5 = 'e'.repeat(64);
const clone = value => structuredClone(value);

function fixture() {
  return {
    names: Array.from({ length: 25 }, (_, index) => `虛構學生${index + 1}`),
    tasks: [
      {
        id: 'today-math', date: DAY, subject: '數學', name: '測試數習 p.24–25',
        records: {
          0: { s: '缺交', at: '2026/12/1 07:30:00', note: '保留測試備註' },
          1: { s: '待訂正', at: '2026/12/1 07:31:00' },
          2: { s: '已完成', at: '2026/12/1 07:32:00' },
          3: { s: '未檢查', at: '2026/12/1 07:33:00' }
        }
      },
      {
        id: 'today-language', date: DAY, subject: '國語', name: '測試國語習作第八課',
        records: { 0: { s: '已繳交', at: '2026/12/1 07:34:00' }, 24: { s: '待訂正', at: '2026/12/1 07:35:00' } }
      },
      {
        id: 'previous-art', date: '2026-11-30', subject: '其他', name: '測試美勞作業',
        records: { 0: { s: '已完成', at: '2026/11/30 15:00:00' } }
      }
    ],
    parentEmails: {
      0: ['family-01-a@example.test', 'family-01-b@example.test'],
      1: ['family-02@example.test'],
      4: ['family-05@example.test']
    },
    queryCodes: { 0: CODE_1, 1: CODE_2, 4: CODE_5 }
  };
}

function seedProjection(data, index) {
  return {
    seat: index + 1,
    records: data.tasks.flatMap(task => {
      const record = task.records[index];
      return record && record.s !== '未檢查'
        ? [{ date: task.date, subject: task.subject, name: task.name, status: record.s }]
        : [];
    }),
    updatedAt: '2026-12-01T00:00:00.000Z'
  };
}

function harness(options = {}) {
  const original = clone(options.data || fixture());
  const initialRevision = options.revision ?? 7;
  let persisted = new Map([[TEACHER_PATH, { data: clone(original), revision: options.serverRevision ?? initialRevision }]]);
  for (const [index, emails] of Object.entries(original.parentEmails || {})) {
    for (const email of emails) persisted.set(`parentViews/${email}`, seedProjection(original, Number(index)));
  }
  for (const [index, code] of Object.entries(original.queryCodes || {})) {
    persisted.set(`codeViews/${code}`, seedProjection(original, Number(index)));
  }
  for (const path of options.omitProjectionPaths || []) persisted.delete(path);
  const initialPersisted = clone(persisted);
  const nodes = new Map();
  const renders = [];
  const alerts = [];
  const attempts = [];
  const commits = [];
  let reloads = 0;
  let context;
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { inert: false, textContent: '' });
    return nodes.get(id);
  };
  const sandbox = {
    structuredClone, Date, JSON, Set, console,
    db: clone(original), ref: { id: OWNER, path: TEACHER_PATH },
    ready: true, busy: false, cloudReady: true, revision: initialRevision,
    navigator: { onLine: true }, store: {}, $: node,
    prepareSubmission, canUndoSubmission,
    orderedTaskGroups: () => [{ week: 'fixture', tasks: context.db.tasks }],
    render: () => renders.push({ busy: context.busy, revision: context.revision, owner: context.ref?.id }),
    alert: message => alerts.push(message),
    location: { reload: () => { reloads++; } },
    doc: (_store, collection, id) => ({ id, path: `${collection}/${id}` }),
    runTransaction: async (_store, callback) => {
      const staged = [];
      attempts.push(staged);
      const tx = {
        get: async target => {
          assert.equal(staged.length, 0, 'transaction must read before staging projection writes');
          const snapshot = clone(persisted.get(target.path));
          return { data: () => snapshot };
        },
        set: (target, value) => staged.push({ kind: 'set', path: target.path, value: clone(value) }),
        delete: target => staged.push({ kind: 'delete', path: target.path })
      };
      await callback(tx);
      if (options.beforeCommit) await options.beforeCommit(context, staged);
      if (options.failCommit) throw new Error('fictional transaction failure');
      const next = clone(persisted);
      for (const operation of staged) {
        if (operation.kind === 'delete') next.delete(operation.path);
        else next.set(operation.path, clone(operation.value));
      }
      persisted = next;
      commits.push(clone(staged));
      if (options.afterCommit) await options.afterCommit(context, staged);
    }
  };
  context = vm.createContext(sandbox);
  integrationScript.runInContext(context);
  return {
    context, original, initialPersisted, renders, alerts, attempts, commits, nodes,
    node, get reloads() { return reloads; },
    persisted: () => clone(persisted),
    teacher: () => clone(persisted.get(TEACHER_PATH)),
    document: path => clone(persisted.get(path))
  };
}

test('board state exposes the existing teacher records and current synchronization flags', () => {
  const h = harness();
  h.context.orderedTaskGroups = () => [{ tasks: [h.context.db.tasks[1], h.context.db.tasks[0], h.context.db.tasks[2]] }];
  const state = h.context.todayBoardState();
  assert.equal(state.owner, OWNER);
  assert.equal(state.revision, 7);
  assert.equal(state.data.names, h.context.db.names, 'the board must share the original roster');
  assert.equal(state.data.tasks[0], h.context.db.tasks[1], 'view ordering must preserve task identities');
  assert.equal(state.data.tasks[1], h.context.db.tasks[0]);
  assert.equal(state.ready, true);
  assert.equal(state.cloudReady, true);
  assert.equal(state.online, true);
  h.context.navigator.onLine = false;
  h.context.cloudReady = false;
  h.context.busy = true;
  const offline = h.context.todayBoardState();
  assert.equal(offline.online, false);
  assert.equal(offline.cloudReady, false);
  assert.equal(offline.busy, true);
});

test('one board check atomically changes the same teacher record while preserving the released full projection synchronization', async () => {
  const h = harness();
  const receipt = await h.context.registerTodaySubmission('today-math', 0, DAY);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.owner, OWNER);
  assert.equal(receipt.baseRevision, 7);
  assert.equal(receipt.committedRevision, 8);
  assert.equal(receipt.after.s, '已繳交');
  assert.deepEqual(receipt.before, h.original.tasks[0].records[0]);
  assert.equal(h.commits.length, 1);
  assert.deepEqual(h.commits[0].map(operation => operation.path).sort(), [
    TEACHER_PATH,
    `codeViews/${CODE_1}`,
    `codeViews/${CODE_2}`,
    `codeViews/${CODE_5}`,
    'parentViews/family-01-a@example.test',
    'parentViews/family-01-b@example.test',
    'parentViews/family-02@example.test',
    'parentViews/family-05@example.test'
  ].sort());
  const expected = clone(h.original);
  expected.tasks[0].records[0] = clone(receipt.after);
  assert.deepEqual(h.teacher(), { data: expected, revision: 8 });
  assert.deepEqual(clone(h.context.db), expected);
  const expectedRecords = [
    { date: DAY, subject: '數學', name: '測試數習 p.24–25', status: '已繳交' },
    { date: DAY, subject: '國語', name: '測試國語習作第八課', status: '已繳交' },
    { date: '2026-11-30', subject: '其他', name: '測試美勞作業', status: '已完成' }
  ];
  for (const path of [`codeViews/${CODE_1}`, 'parentViews/family-01-a@example.test', 'parentViews/family-01-b@example.test']) {
    const projection = h.document(path);
    assert.equal(projection.seat, 1);
    assert.deepEqual(projection.records, expectedRecords);
    assert.match(projection.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(Object.hasOwn(projection, 'names'), false);
    assert.equal(Object.hasOwn(projection, 'parentEmails'), false);
  }
  for (const path of [`codeViews/${CODE_2}`, `codeViews/${CODE_5}`, 'parentViews/family-02@example.test', 'parentViews/family-05@example.test']) {
    const projection = h.document(path);
    const previous = h.initialPersisted.get(path);
    assert.equal(projection.seat, previous.seat, `another child’s seat changed: ${path}`);
    assert.deepEqual(projection.records, previous.records, `another child’s records changed: ${path}`);
    assert.match(projection.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  }
  assert.equal(h.context.revision, 8, 'transaction acknowledgement must advance revision before snapshot delivery');
  assert.equal(h.context.busy, false);
  assert.equal(h.node('workspace').inert, false);
  assert.equal(h.renders[0].busy, true);
  assert.equal(h.renders.at(-1).busy, false, 'the board must render again after unlocking');
});

test('an unrecorded seat is written once without manufacturing missing records for the rest of the class', async () => {
  const h = harness();
  const receipt = await h.context.registerTodaySubmission('today-math', 4, DAY);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.before, undefined);
  assert.equal(receipt.committedRevision, 8);
  assert.equal(h.teacher().data.tasks[0].records[4].s, '已繳交');
  assert.equal(Object.hasOwn(h.teacher().data.tasks[0].records, '5'), false);
  assert.equal(Object.hasOwn(h.teacher().data.tasks[0].records, '24'), false);
  assert.deepEqual(h.document(`codeViews/${CODE_5}`).records, [
    { date: DAY, subject: '數學', name: '測試數習 p.24–25', status: '已繳交' }
  ]);
  const second = await h.context.registerTodaySubmission('today-math', 4, DAY);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'already');
  assert.equal(h.commits.length, 1);
});

test('an ordinary board save still recreates a missing unchanged projection as the released teacher system does', async () => {
  const missingPaths = [`codeViews/${CODE_2}`, 'parentViews/family-02@example.test'];
  const h = harness({ omitProjectionPaths: missingPaths });
  for (const path of missingPaths) assert.equal(h.document(path), undefined);
  // Seat 1 changes; seat 2 has an unchanged correction record whose projection
  // documents were absent. The existing full-sync behavior must recreate them.
  const result = await h.context.registerTodaySubmission('today-math', 0, DAY);
  assert.equal(result.ok, true);
  for (const path of missingPaths) {
    const projection = h.document(path);
    assert.equal(projection.seat, 2);
    assert.deepEqual(projection.records, [
      { date: DAY, subject: '數學', name: '測試數習 p.24–25', status: '待訂正' }
    ]);
  }
  assert.deepEqual(h.teacher().data.tasks[0].records[1], h.original.tasks[0].records[1]);
});

test('protected and already-submitted records cannot be overwritten through the teacher adapter', async () => {
  for (const [taskId, index, expectedReason] of [
    ['today-math', 1, 'protected'], ['today-math', 2, 'protected'], ['today-language', 0, 'already']
  ]) {
    const h = harness();
    const result = await h.context.registerTodaySubmission(taskId, index, DAY);
    assert.equal(result.ok, false);
    assert.equal(result.reason, expectedReason);
    assert.deepEqual(clone(h.context.db), h.original);
    assert.deepEqual(h.persisted(), h.initialPersisted);
    assert.equal(h.attempts.length, 0);
  }
});

test('unavailable sessions are rejected before touching local records or starting a transaction', async () => {
  for (const mutate of [
    context => { context.busy = true; },
    context => { context.ready = false; },
    context => { context.ref = null; },
    context => { context.cloudReady = false; },
    context => { context.navigator.onLine = false; }
  ]) {
    const h = harness();
    mutate(h.context);
    const result = await h.context.registerTodaySubmission('today-math', 0, DAY);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'unavailable');
    assert.deepEqual(clone(h.context.db), h.original);
    assert.equal(h.attempts.length, 0);
  }
});

test('stale task/date and invalid seat requests cause no local or remote write', async () => {
  for (const args of [
    ['today-math', -1, DAY], ['today-math', 25, DAY], ['today-math', '0', DAY],
    ['today-math', 0, '2026-11-30'], ['deleted-task', 0, DAY]
  ]) {
    const h = harness();
    const result = await h.context.registerTodaySubmission(...args);
    assert.equal(result.ok, false);
    assert.deepEqual(clone(h.context.db), h.original);
    assert.equal(h.attempts.length, 0);
    assert.deepEqual(h.persisted(), h.initialPersisted);
  }
});

test('concurrent server revision rejects the whole operation without writing any teacher or parent document', async () => {
  const h = harness({ serverRevision: 8 });
  const result = await h.context.registerTodaySubmission('today-math', 0, DAY);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'save');
  assert.equal(h.attempts.length, 1);
  assert.equal(h.attempts[0].length, 0, 'revision must be checked before staging writes');
  assert.equal(h.commits.length, 0);
  assert.deepEqual(h.persisted(), h.initialPersisted);
  assert.equal(h.context.revision, 7);
  assert.equal(h.context.busy, false);
  assert.equal(h.node('workspace').inert, false);
  assert.equal(h.reloads, 1, 'failed local optimistic state must be reloaded from the server');
  assert.match(h.alerts[0], /其他裝置已更新/);
});

test('a transaction failure after projection writes are staged commits no partial parent or teacher update', async () => {
  const h = harness({ failCommit: true });
  const result = await h.context.registerTodaySubmission('today-math', 0, DAY);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'save');
  assert.ok(h.attempts[0].some(operation => operation.path === TEACHER_PATH));
  assert.ok(h.attempts[0].some(operation => operation.path.startsWith('codeViews/')));
  assert.equal(h.commits.length, 0);
  assert.deepEqual(h.persisted(), h.initialPersisted);
  assert.equal(h.reloads, 1);
});

test('undo restores an originally absent record and retains the released full projection synchronization', async () => {
  const h = harness();
  const receipt = await h.context.registerTodaySubmission('today-math', 4, DAY);
  const result = await h.context.undoTodaySubmission(receipt);
  assert.equal(result.ok, true);
  assert.equal(result.committedRevision, 9);
  assert.equal(h.context.revision, 9);
  assert.equal(Object.hasOwn(h.teacher().data.tasks[0].records, '4'), false);
  assert.deepEqual(h.teacher().data, h.original);
  assert.deepEqual(h.document(`codeViews/${CODE_5}`).records, []);
  assert.deepEqual(h.document('parentViews/family-05@example.test').records, []);
  assert.deepEqual(h.commits[1].map(operation => operation.path).sort(), [
    TEACHER_PATH,
    `codeViews/${CODE_1}`, `codeViews/${CODE_2}`, `codeViews/${CODE_5}`,
    'parentViews/family-01-a@example.test', 'parentViews/family-01-b@example.test',
    'parentViews/family-02@example.test', 'parentViews/family-05@example.test'
  ].sort());
});

test('undo restores the full original missing record, including its timestamp and extra fields', async () => {
  const h = harness();
  const receipt = await h.context.registerTodaySubmission('today-math', 0, DAY);
  const result = await h.context.undoTodaySubmission(receipt);
  assert.equal(result.ok, true);
  assert.deepEqual(h.teacher().data, h.original);
  assert.deepEqual(clone(h.context.db), h.original);
  assert.deepEqual(h.teacher().data.tasks[0].records[0], {
    s: '缺交', at: '2026/12/1 07:30:00', note: '保留測試備註'
  });
  assert.equal(h.document(`codeViews/${CODE_1}`).records[0].status, '缺交');
  assert.equal(h.teacher().revision, 9);
});

test('undo refuses a receipt after another revision or a same-revision status change', async () => {
  for (const mutate of [
    context => { context.revision++; },
    context => { context.db.tasks[0].records[0] = { s: '待訂正', at: 'external-test-change' }; },
    context => { context.ref = { id: 'fictional-teacher-b', path: 'teachers/fictional-teacher-b' }; }
  ]) {
    const h = harness();
    const receipt = await h.context.registerTodaySubmission('today-math', 0, DAY);
    mutate(h.context);
    const before = clone(h.context.db);
    const persistedBefore = h.persisted();
    const result = await h.context.undoTodaySubmission(receipt);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'stale');
    assert.equal(h.attempts.length, 1);
    assert.deepEqual(clone(h.context.db), before);
    assert.deepEqual(h.persisted(), persistedBefore);
  }
});

test('an account switch during a transaction never reports success or unlocks the new account’s interface', async () => {
  const newAccountData = { names: Array(25).fill(''), tasks: [], parentEmails: {}, queryCodes: {} };
  const h = harness({
    beforeCommit: context => {
      context.ref = { id: 'fictional-teacher-b', path: 'teachers/fictional-teacher-b' };
      context.db = clone(newAccountData);
      context.revision = 41;
      context.ready = false;
      context.busy = false;
      context.$('sync').textContent = '讀取新帳號測試資料';
      context.$('workspace').inert = true;
    }
  });
  const result = await h.context.registerTodaySubmission('today-math', 0, DAY);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unavailable');
  assert.equal(h.context.ref.id, 'fictional-teacher-b');
  assert.equal(h.context.revision, 41);
  assert.deepEqual(clone(h.context.db), newAccountData);
  assert.equal(h.node('sync').textContent, '讀取新帳號測試資料');
  assert.equal(h.node('workspace').inert, true);
  assert.equal(h.renders.length, 1, 'old transaction must not render over the new account');
  assert.equal(h.reloads, 0);
  assert.equal(h.commits.length, 1, 'an already dispatched transaction may finish for its original owner');
  assert.equal(h.commits[0].filter(operation => operation.path.startsWith('teachers/'))[0].path, TEACHER_PATH);
});

test('late transaction acknowledgement cannot decrease a newer server revision', async () => {
  const h = harness({
    afterCommit: context => {
      context.revision = 10;
      context.db.tasks[1].records[7] = { s: '已完成', at: 'newer-server-snapshot' };
    }
  });
  const receipt = await h.context.registerTodaySubmission('today-math', 0, DAY);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.committedRevision, 8);
  assert.equal(h.context.revision, 10);
  assert.equal(h.context.db.tasks[1].records[7].s, '已完成');
  assert.equal(canUndoSubmission(h.context.todayBoardState(), receipt), false);
});

test('two consecutive submitted seats use acknowledged revisions without waiting for an extra snapshot', async () => {
  const h = harness();
  const first = await h.context.registerTodaySubmission('today-math', 0, DAY);
  const second = await h.context.registerTodaySubmission('today-math', 4, DAY);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.committedRevision, 8);
  assert.equal(second.baseRevision, 8);
  assert.equal(second.committedRevision, 9);
  assert.equal(h.teacher().revision, 9);
  assert.equal(h.teacher().data.tasks[0].records[0].s, '已繳交');
  assert.equal(h.teacher().data.tasks[0].records[4].s, '已繳交');
  assert.equal(h.teacher().data.tasks[0].records[1].s, '待訂正');
  assert.equal(h.teacher().data.tasks[0].records[2].s, '已完成');
  assert.equal(h.alerts.length, 0);
  assert.equal(h.reloads, 0);
  assert.equal(h.commits.length, 2);
});
