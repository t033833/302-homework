// The board uses the teacher application's existing task records.
// Only view choices are stored locally; this module never opens a database.
export const SUBMITTED_STATUSES = new Set(['已繳交', '待訂正', '已完成']);
export const PROTECTED_STATUSES = new Set(['待訂正', '已完成']);

export function taipeiDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

export function validDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return false;
  const parsed = new Date(day + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

export function dayLabel(day) {
  if (!validDay(day)) return '';
  const date = new Date(day + 'T00:00:00Z');
  return `${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日（星期${'日一二三四五六'[date.getUTCDay()]}）`;
}

export function tasksOnDay(tasks, day) {
  return (Array.isArray(tasks) ? tasks : []).filter(task => task && typeof task.id === 'string' && task.date === day);
}

export function boardSelection(tasks, day, previous = null) {
  const candidates = tasksOnDay(tasks, day);
  if (!Array.isArray(previous)) return Array.from({ length: 3 }, (_, i) => candidates[i]?.id || '');
  const available = new Set(candidates.map(task => task.id));
  const used = new Set();
  return Array.from({ length: 3 }, (_, i) => {
    const id = previous[i];
    if (typeof id !== 'string' || !available.has(id) || used.has(id)) return '';
    used.add(id);
    return id;
  });
}

export function taskSummary(task, seatCount) {
  const submitted = [], pending = [], correction = [], completed = [];
  for (let index = 0; index < seatCount; index++) {
    const status = task?.records?.[index]?.s || '未檢查';
    (SUBMITTED_STATUSES.has(status) ? submitted : pending).push(index + 1);
    if (status === '待訂正') correction.push(index + 1);
    if (status === '已完成') completed.push(index + 1);
  }
  return { submitted, pending, correction, completed };
}

function writable(state) {
  return !!(state?.ready && state.owner && !state.busy && state.online !== false && state.cloudReady !== false);
}

export function prepareSubmission(state, taskId, index, day, at = new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })) {
  if (!writable(state)) return { ok: false, reason: 'unavailable' };
  const count = state.data?.names?.length || 0;
  if (!Number.isInteger(index) || index < 0 || index >= count) return { ok: false, reason: 'seat' };
  const task = state.data?.tasks?.find(item => item.id === taskId);
  if (!task || task.date !== day || !task.records || typeof task.records !== 'object') return { ok: false, reason: 'task' };
  const before = task.records[index];
  const status = before?.s || '未檢查';
  if (PROTECTED_STATUSES.has(status)) return { ok: false, reason: 'protected', status };
  if (status === '已繳交') return { ok: false, reason: 'already' };
  if (!['未檢查', '缺交'].includes(status)) return { ok: false, reason: 'protected', status };
  return {
    ok: true, owner: state.owner, baseRevision: state.revision, taskId, index,
    before: before === undefined ? undefined : structuredClone(before),
    after: { s: '已繳交', at }
  };
}

function sameRecord(first, second) {
  if (!first || !second) return first === second;
  const firstKeys = Object.keys(first).sort();
  const secondKeys = Object.keys(second).sort();
  return JSON.stringify(firstKeys) === JSON.stringify(secondKeys)
    && firstKeys.every(key => first[key] === second[key]);
}

export function canUndoSubmission(state, receipt) {
  if (!writable(state) || !receipt?.ok || receipt.owner !== state.owner) return false;
  if (!Number.isInteger(receipt.committedRevision) || state.revision !== receipt.committedRevision) return false;
  const task = state.data?.tasks?.find(item => item.id === receipt.taskId);
  return !!task && sameRecord(task.records?.[receipt.index], receipt.after);
}
