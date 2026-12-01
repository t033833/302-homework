import test from 'node:test';
import assert from 'node:assert/strict';
import {
  taipeiDay,
  validDay,
  dayLabel,
  tasksOnDay,
  boardSelection,
  taskSummary,
  prepareSubmission,
  canUndoSubmission
} from '../assets/today-board-core.mjs';

const DAY = '2026-12-01';
const AT = '2026/12/1 08:00:00';
const task = (id, date = DAY, records = {}) => ({
  id, date, subject: '測試科目', name: `虛構作業 ${id}`, records
});
const classroom = (records = {}) => ({
  owner: 'fictional-teacher-a', ready: true, busy: false,
  online: true, cloudReady: true, revision: 7,
  data: {
    names: Array.from({ length: 25 }, (_, index) => `虛構學生${index + 1}`),
    tasks: [task('a', DAY, records), task('b'), task('c')]
  }
});

function committedSubmission(records = {}, index = 0) {
  const state = classroom(records);
  const plan = prepareSubmission(state, 'a', index, DAY, AT);
  assert.equal(plan.ok, true);
  state.data.tasks[0].records[index] = structuredClone(plan.after);
  state.revision += 1;
  return { state, receipt: { ...plan, committedRevision: state.revision } };
}

test('Taipei midnight selects the correct school day independently of the host timezone', () => {
  assert.equal(taipeiDay(new Date('2026-11-30T15:59:59.999Z')), '2026-11-30');
  assert.equal(taipeiDay(new Date('2026-11-30T16:00:00.000Z')), DAY);
  assert.equal(taipeiDay(new Date('2026-12-31T16:00:00.000Z')), '2027-01-01');
  assert.equal(dayLabel(DAY), '12 月 1 日（星期二）');
});

test('date inputs cannot silently roll an impossible date into a different homework day', () => {
  assert.equal(validDay('2026-02-29'), false);
  assert.equal(validDay('2028-02-29'), true);
  assert.equal(validDay('2026-04-31'), false);
  assert.equal(validDay('2026-12-01T00:00:00Z'), false);
  assert.equal(dayLabel('2026-02-29'), '');
});

test('initial board has exactly three slots and selects only existing assignments on its chosen day', () => {
  const tasks = [task('yesterday', '2026-11-30'), task('a'), task('b'), task('c'), task('d'), task('tomorrow', '2026-12-02')];
  const before = structuredClone(tasks);
  assert.deepEqual(tasksOnDay(tasks, DAY).map(item => item.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(boardSelection(tasks, DAY), ['a', 'b', 'c']);
  assert.deepEqual(boardSelection([task('a')], DAY), ['a', '', '']);
  assert.deepEqual(boardSelection(tasks, '2026-12-03'), ['', '', '']);
  assert.deepEqual(tasks, before);
});

test('new assignments and sorting cannot silently replace pinned cards during classroom use', () => {
  const selected = ['c', 'a', 'b'];
  const updated = [task('new'), task('b'), task('c'), task('a')];
  assert.deepEqual(boardSelection(updated, DAY, selected), selected);
  assert.deepEqual(boardSelection(updated, DAY, ['c', '', 'b']), ['c', '', 'b']);
});

test('deleted, moved, and duplicate card selections become empty without choosing another assignment', () => {
  const updated = [task('new'), task('c'), task('a', '2026-12-02')];
  assert.deepEqual(boardSelection(updated, DAY, ['a', 'b', 'c']), ['', '', 'c']);
  assert.deepEqual(boardSelection([task('a'), task('b')], DAY, ['a', 'a', 'b']), ['a', '', 'b']);
  assert.deepEqual(boardSelection([task('a')], DAY, ['a', 1, null, 'a']), ['a', '', '']);
});

test('submitted counts include corrections and completed work while preserving those separate states', () => {
  const item = task('a', DAY, {
    0: { s: '已繳交', at: AT },
    1: { s: '待訂正', at: AT },
    2: { s: '已完成', at: AT },
    3: { s: '缺交', at: AT },
    4: { s: '未檢查', at: AT }
  });
  const before = structuredClone(item);
  const summary = taskSummary(item, 25);
  assert.deepEqual(summary.submitted, [1, 2, 3]);
  assert.deepEqual(summary.correction, [2]);
  assert.deepEqual(summary.completed, [3]);
  assert.deepEqual(summary.pending, Array.from({ length: 22 }, (_, index) => index + 4));
  assert.deepEqual(item, before);
});

test('checking an unrecorded seat plans a single submission without creating or altering source records', () => {
  const state = classroom();
  const before = structuredClone(state);
  const plan = prepareSubmission(state, 'a', 24, DAY, AT);
  assert.equal(plan.ok, true);
  assert.equal(plan.index, 24);
  assert.equal(plan.taskId, 'a');
  assert.equal(plan.owner, state.owner);
  assert.equal(plan.baseRevision, 7);
  assert.equal(plan.before, undefined);
  assert.deepEqual(plan.after, { s: '已繳交', at: AT });
  assert.equal(Object.hasOwn(state.data.tasks[0].records, '24'), false);
  assert.deepEqual(state, before);
});

test('checking a missing or unchecked record retains the exact prior record for a precise undo', () => {
  for (const status of ['缺交', '未檢查']) {
    const original = { s: status, at: '2026/11/30 15:45:00', note: '虛構測試備註' };
    const state = classroom({ 6: original });
    const before = structuredClone(state);
    const plan = prepareSubmission(state, 'a', 6, DAY, AT);
    assert.equal(plan.ok, true);
    assert.deepEqual(plan.before, original);
    assert.notEqual(plan.before, original);
    assert.deepEqual(plan.after, { s: '已繳交', at: AT });
    plan.before.note = '僅修改復原快照';
    assert.deepEqual(state, before);
  }
});

test('completed, correction, already submitted, and unknown statuses cannot be overwritten by a checkbox', () => {
  for (const [status, reason] of [['待訂正', 'protected'], ['已完成', 'protected'], ['已繳交', 'already'], ['未支援的狀態', 'protected']]) {
    const state = classroom({ 8: { s: status, at: AT } });
    const before = structuredClone(state);
    const result = prepareSubmission(state, 'a', 8, DAY, AT);
    assert.equal(result.ok, false, status);
    assert.equal(result.reason, reason, status);
    assert.deepEqual(state, before);
  }
});

test('a write plan is refused before mutation when the teacher session or cloud connection is not writable', () => {
  const unavailable = [
    { ready: false }, { busy: true }, { online: false },
    { cloudReady: false }, { owner: '' }, { owner: null }
  ];
  for (const changed of unavailable) {
    const state = { ...classroom(), ...changed };
    const before = structuredClone(state);
    assert.deepEqual(prepareSubmission(state, 'a', 0, DAY, AT), { ok: false, reason: 'unavailable' });
    assert.deepEqual(state, before);
  }
});

test('invalid seats, stale dates, deleted assignments, and missing record maps cannot produce write plans', () => {
  for (const index of [-1, 25, 1.5, '0', NaN, Infinity]) {
    assert.deepEqual(prepareSubmission(classroom(), 'a', index, DAY, AT), { ok: false, reason: 'seat' });
  }
  const state = classroom();
  assert.deepEqual(prepareSubmission(state, 'deleted', 0, DAY, AT), { ok: false, reason: 'task' });
  assert.deepEqual(prepareSubmission(state, 'a', 0, '2026-11-30', AT), { ok: false, reason: 'task' });
  delete state.data.tasks[0].records;
  assert.deepEqual(prepareSubmission(state, 'a', 0, DAY, AT), { ok: false, reason: 'task' });
});

test('a just-committed write can be undone only after its acknowledged revision is available', () => {
  const { state, receipt } = committedSubmission({ 0: { s: '缺交', at: 'old-test-timestamp' } });
  assert.equal(canUndoSubmission(state, receipt), true);
  assert.deepEqual(receipt.before, { s: '缺交', at: 'old-test-timestamp' });
  state.revision = receipt.baseRevision;
  assert.equal(canUndoSubmission(state, receipt), false);
  state.revision = receipt.committedRevision;
  state.data.tasks[0].records[0] = { at: receipt.after.at, s: receipt.after.s };
  assert.equal(canUndoSubmission(state, receipt), true, 'Firestore field ordering must not invalidate an otherwise exact record');
});

test('a second device update, teacher switch, failed receipt, or deleted task invalidates undo', () => {
  const changes = [
    ({ state }) => { state.revision += 1; },
    ({ state }) => { state.owner = 'fictional-teacher-b'; },
    ({ state }) => { state.data.tasks = state.data.tasks.filter(item => item.id !== 'a'); },
    ({ receipt }) => { receipt.ok = false; },
    ({ receipt }) => { delete receipt.committedRevision; },
    ({ state }) => { state.busy = true; },
    ({ state }) => { state.ready = false; },
    ({ state }) => { state.online = false; },
    ({ state }) => { state.cloudReady = false; }
  ];
  for (const mutate of changes) {
    const scenario = committedSubmission();
    mutate(scenario);
    assert.equal(canUndoSubmission(scenario.state, scenario.receipt), false);
  }
});

test('undo cannot erase a later correction, timestamp change, or extra record data even at the same revision', () => {
  for (const replacement of [
    { s: '待訂正', at: AT },
    { s: '已完成', at: AT },
    { s: '已繳交', at: '2026/12/1 08:01:00' },
    { s: '已繳交', at: AT, note: '另一筆測試更新' },
    undefined
  ]) {
    const { state, receipt } = committedSubmission();
    if (replacement === undefined) delete state.data.tasks[0].records[0];
    else state.data.tasks[0].records[0] = replacement;
    assert.equal(canUndoSubmission(state, receipt), false);
  }
});
