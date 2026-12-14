import { SUBMITTED_STATUSES, PROTECTED_STATUSES, taipeiDay, validDay, dayLabel, tasksOnDay, boardSelection, taskSummary, canUndoSubmission } from './today-board-core.mjs';

const icons = {
  book: '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M7 5h18v23H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z" stroke="currentColor" stroke-width="2"/><path d="M9 5v23M14 11h7M14 16h7M14 21h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12 4 4L19 6" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const failureText = {
  unavailable: '目前無法同步，請待連線恢復後再登記。',
  seat: '座號資料已變更，請重新確認。',
  task: '這項作業已變更，請重新選擇。',
  protected: '這筆已有訂正或完成紀錄，請到「快速登記」調整。',
  already: '已登記繳交，不會重複登記。',
  stale: '其他紀錄已更新，無法復原上一筆；請回快速登記確認。',
  save: '尚未完成雲端同步，請重新確認紀錄。'
};

/** UI adapter. All reads and writes remain owned by 302-cloud-index.html. */
export function createTodayBoard({ getState, onSubmit, onUndo, onCreate, trigger }) {
  const dialog = element('dialog', 'tb-dialog');
  dialog.id = 'todayBoard';
  dialog.setAttribute('aria-labelledby', 'tb-title');
  dialog.innerHTML = `
    <div class="tb-shell">
      <header class="tb-topbar">
        <div class="tb-brand"><div class="tb-brand-icon">${icons.book}</div><div><p class="tb-eyebrow">302 CLASSROOM</p><h2 id="tb-title">今日作業繳交</h2></div></div>
        <div class="tb-clock"><time></time><small></small></div>
        <button class="tb-close" type="button" aria-label="返回作業登記系統" title="返回作業登記系統">${icons.close}</button>
      </header>
      <div class="tb-toolbar">
        <div class="tb-date-control"><label for="tb-date">作業日期</label><input id="tb-date" type="date"><button type="button" class="tb-today">今天</button></div>
        <span class="tb-sync" role="status"></span>
        <div class="tb-actions"><button type="button" class="tb-lock" aria-pressed="false">鎖定看板</button><button type="button" class="tb-fullscreen">全螢幕</button></div>
      </div>
      <div class="tb-intro"><p>先點選要繳交的作業，再點自己的座號打勾！</p><span>只登記已繳交，完成與訂正由老師確認。</span></div><div class="tb-task-picks" role="group" aria-label="直接選擇作業"></div>
      <div class="tb-empty-all" hidden><p>這一天還沒有作業。</p><button type="button" class="tb-create">回教師端新增作業</button></div>
      <div class="tb-grid"></div>
      <footer class="tb-footer">
        <div class="tb-legend"><span><i class="tb-dot" data-tone="pending"></i>尚未登記繳交</span><span><i class="tb-dot" data-tone="submitted"></i>已繳交</span><span><i class="tb-dot" data-tone="correction"></i>待訂正</span><span><i class="tb-dot" data-tone="completed"></i>已完成</span></div>
        <button type="button" class="tb-undo" disabled>復原上一筆</button>
        <p class="tb-footer-note">「待訂正」與「已完成」會保留原狀態；未勾選不會自動登記為缺交。</p>
      </footer>
      <div class="tb-toast" role="status" aria-live="polite" hidden></div>
    </div>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const shell = find('.tb-shell'), grid = find('.tb-grid'), dateInput = find('#tb-date');
  const sync = find('.tb-sync'), undoButton = find('.tb-undo'), lockButton = find('.tb-lock');
  let day = taipeiDay(), owner = '', selection = null, receipt = null, pending = false, focusedTask = '';
  let locked = false, clock = null, toastTimer = null, originalOverflow = '', openedFullscreen = false;

  function selectionKey() { return `302-today-board-v1:${owner}:${day}`; }
  function loadChoices(state) {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(selectionKey()) || 'null'); } catch {}
    selection = boardSelection(state.data.tasks, day, stored);
  }
  function persistChoices() {
    if (!owner) return;
    try { localStorage.setItem(selectionKey(), JSON.stringify(selection)); } catch {}
  }
  function toast(message) {
    if (!dialog.open) return;
    clearTimeout(toastTimer);
    const node = find('.tb-toast');
    node.textContent = message;
    node.hidden = false;
    toastTimer = setTimeout(() => { node.hidden = true; }, 3400);
  }
  function renderClock() {
    find('.tb-clock time').textContent = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
    find('.tb-clock small').textContent = dayLabel(day);
  }
  function readable(state) { return !!(state?.ready && state.owner && state.data); }
  function writable(state) { return readable(state) && !state.busy && state.cloudReady !== false && state.online !== false && !pending && !locked; }

  function close() {
    if (dialog.open) dialog.close();
    clearInterval(clock); clock = null;
    clearTimeout(toastTimer);
    find('.tb-toast').hidden = true;
    document.body.style.overflow = originalOverflow;
    if (openedFullscreen && document.fullscreenElement === document.documentElement) document.exitFullscreen?.().catch(() => {});
    openedFullscreen = false;
  }
  function reset() {
    close();
    selection = null; receipt = null; owner = ''; locked = false; focusedTask = ''; find('.tb-task-picks').replaceChildren();
    grid.replaceChildren();
    sync.textContent = '';
  }
  function changeDay(next) {
    if (!validDay(next)) { dateInput.value = day; return; }
    if (next !== day) { receipt = null; focusedTask = ''; }
    day = next;
    loadChoices(getState());
    persistChoices();
    refresh();
  }

  async function register(taskId, index) {
    const state = getState();
    if (!writable(state)) return;
    const task = state.data.tasks.find(item => item.id === taskId);
    const status = task?.records?.[index]?.s || '未檢查';
    if (SUBMITTED_STATUSES.has(status)) {
      toast(PROTECTED_STATUSES.has(status) ? `${index + 1} 號：${status}，已保留原本紀錄。` : '這個座號已勾選；點錯可用「復原上一筆」。');
      return;
    }
    pending = true;
    refresh();
    try {
      const result = await onSubmit(taskId, index, day);
      if (result?.ok) {
        const current = getState();
        if (current.owner === result.owner) receipt = result;
        toast(`${index + 1} 號已登記繳交，雲端同步完成。`);
      } else toast(failureText[result?.reason] || failureText.save);
    } catch { toast(failureText.save); }
    finally { pending = false; refresh(); }
  }

  function renderCard(slot, candidates, state, focusTargets, explicitTask = '') {
    const card = element('section', 'tb-card');
    card.dataset.tone = ['rose', 'mint', 'sky'][slot];
    card.setAttribute('aria-label', ['第一項作業', '第二項作業', '第三項作業'][slot]);
    const task = candidates.find(item => item.id === (explicitTask || selection[slot]));
    const top = element('div', 'tb-card-top');
    const label = element('label', 'tb-card-label', ['第一項作業', '第二項作業', '第三項作業'][slot]);
    label.htmlFor = `tb-task-${slot}`;
    top.append(label, element('span', 'tb-subject', task?.subject || '選擇作業'));
    const select = element('select', 'tb-task-select');
    select.id = `tb-task-${slot}`;
    select.dataset.tbFocus = `choice-${slot}`;
    select.setAttribute('aria-label', `${['第一', '第二', '第三'][slot]}項作業`);
    select.add(new Option(candidates.length ? '選擇一項作業' : '這一天沒有作業', ''));
    for (const item of candidates) {
      const option = new Option(`${item.subject}｜${item.name}`, item.id);
      option.disabled = selection.some((id, position) => position !== slot && id === item.id);
      select.add(option);
    }
    select.value = task?.id || '';
    select.disabled = !writable(state) || !candidates.length;
    select.addEventListener('change', () => {
      if (!writable(getState())) return;
      selection[slot] = select.value;
      selection = boardSelection(getState().data.tasks, day, selection);
      persistChoices(); refresh();
    });
    focusTargets.set(select.dataset.tbFocus, select);
    if(explicitTask&&task){ card.setAttribute('aria-label',task.subject+' '+task.name); card.append(element('h3','tb-task-title',task.subject+'｜'+task.name)); }else card.append(top, select);
    if (!task) {
      const empty = element('div', 'tb-empty-card');
      const icon = element('div', 'tb-empty-icon'); icon.innerHTML = icons.book;
      empty.append(icon, element('strong', '', candidates.length ? '選好作業，就能一起登記' : '等待今天的作業'), element('p', '', candidates.length ? '直接選用登記系統裡的作業' : '新增後會自動出現在選單裡'));
      card.append(empty);
      return card;
    }
    const count = state.data.names.length;
    const summary = taskSummary(task, count);
    const progressLabel = element('div', 'tb-progress-label');
    progressLabel.append(element('span', 'tb-total', '已繳交'), element('strong', 'tb-fraction', `${summary.submitted.length} / ${count}`));
    const progress = element('progress', 'tb-progress');
    progress.max = count || 1; progress.value = summary.submitted.length;
    progress.setAttribute('aria-label', `${task.name}已繳交 ${summary.submitted.length} 人，共 ${count} 人`);
    const seats = element('div', 'tb-seats');
    seats.setAttribute('role', 'group');
    seats.setAttribute('aria-label', `${task.subject} ${task.name} 繳交座號`);
    for (let index = 0; index < count; index++) {
      const status = task.records[index]?.s || '未檢查';
      const submitted = SUBMITTED_STATUSES.has(status);
      const button = element('button', 'tb-seat');
      button.type = 'button';
      button.dataset.status = status;
      button.dataset.submitted = String(submitted);
      button.dataset.protected = String(PROTECTED_STATUSES.has(status));
      button.dataset.tbFocus = `${slot}:${task.id}:${index}`;
      button.setAttribute('aria-pressed', String(submitted));
      button.setAttribute('aria-label', `${index + 1} 號，${status}${!submitted ? '，點選登記繳交' : ''}`);
      button.title = `${index + 1} 號：${status}`;
      button.disabled = !writable(state);
      const number = element('span', 'tb-seat-number', String(index + 1));
      const check = element('span', 'tb-seat-check'); check.innerHTML = icons.check; check.hidden = !submitted;
      button.append(number, check);
      if (PROTECTED_STATUSES.has(status)) button.append(element('span', 'tb-seat-note', status === '待訂正' ? '訂正' : '完成'));
      button.addEventListener('click', () => register(task.id, index));
      focusTargets.set(button.dataset.tbFocus, button);
      seats.append(button);
    }
    const pendingLine = element('div', 'tb-pending');
    pendingLine.append(element('span', '', '尚未登記繳交：'), element('span', 'tb-pending-numbers', summary.pending.length ? summary.pending.join('、') : '全班已繳交！'));
    const detail = element('div', 'tb-status-detail', `待訂正 ${summary.correction.length} 人 · 已完成 ${summary.completed.length} 人`);
    card.append(progressLabel, progress, seats, pendingLine, detail);
    return card;
  }

  function refresh() {
    const state = getState();
    if (trigger) trigger.disabled = !readable(state) || state.busy;
    if (!readable(state)) { if (dialog.open || owner) reset(); return; }
    if (!dialog.open) return;
    if (owner !== state.owner) { reset(); return; }
    if (receipt && (receipt.owner !== state.owner || state.revision > receipt.committedRevision)) receipt = null;
    const active = document.activeElement?.dataset?.tbFocus;
    const focusTargets = new Map();
    selection = boardSelection(state.data.tasks, day, selection);
    const candidates = tasksOnDay(state.data.tasks, day);
    if (focusedTask && !candidates.some(t=>t.id===focusedTask)) focusedTask='';
    if (receipt && !(focusedTask ? receipt.taskId===focusedTask : selection.includes(receipt.taskId))) receipt = null;
    const unavailable = state.cloudReady === false || state.online === false;
    const saving = state.busy || pending;
    sync.dataset.state = unavailable ? 'offline' : saving ? 'saving' : 'ready';
    sync.textContent = unavailable ? '連線中斷，暫停登記' : saving ? '雲端同步中…' : '已連結作業登記系統';
    shell.classList.toggle('tb-view-only', locked);
    shell.classList.toggle('tb-busy', saving);
    grid.setAttribute('aria-busy', String(saving));
    dateInput.value = day;
    dateInput.disabled = !writable(state);
    find('.tb-today').disabled = !writable(state);
    lockButton.disabled = saving;
    lockButton.textContent = locked ? '解除鎖定' : '鎖定看板';
    lockButton.setAttribute('aria-pressed', String(locked));
    undoButton.disabled = locked || pending || !canUndoSubmission(state, receipt);
    undoButton.title = receipt ? `復原 ${receipt.index + 1} 號「${state.data.tasks.find(task => task.id === receipt.taskId)?.name || '作業'}」繳交登記` : '完成一筆登記後可使用';
    find('.tb-empty-all').hidden = !!candidates.length;
    find('.tb-create').disabled = !writable(state);
    const picks=find('.tb-task-picks');
    const buttons=[];
    const addPick=(id,label)=>{
      const button=element('button','tb-task-pick',label);button.type='button';
      button.dataset.tbFocus='pick:'+id;button.setAttribute('aria-pressed',String(focusedTask===id));button.disabled=!writable(state);
      button.addEventListener('click',()=>{if(!writable(getState()))return;focusedTask=id;refresh()});
      focusTargets.set(button.dataset.tbFocus,button);buttons.push(button);
    };
    addPick('','三欄看板');
    for(const task of candidates)addPick(task.id,[task.subject,task.name].filter(Boolean).join('｜'));
    picks.replaceChildren(...buttons);
    picks.hidden=!candidates.length;
    grid.classList.toggle('tb-single',!!focusedTask);
    grid.replaceChildren(...(focusedTask?[renderCard(0,candidates,state,focusTargets,focusedTask)]:[0,1,2].map(slot=>renderCard(slot,candidates,state,focusTargets))));
    renderClock();
    const focusTarget = active && focusTargets.get(active);
    if (focusTarget && !focusTarget.disabled) focusTarget.focus({ preventScroll: true });
  }

  function openBoard(taskId='') {
    const state = getState();
    if (!readable(state) || state.busy) return;
    if (dialog.open) return;
    owner = state.owner;
    if (day !== taipeiDay()) receipt = null;
    day = taipeiDay();
    if(taskId&&!tasksOnDay(state.data.tasks,day).some(t=>t.id===taskId))return;
    focusedTask=taskId;
    loadChoices(state);
    originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    refresh();
    clock = setInterval(renderClock, 1000);
  }

  function open(){openBoard()}
  function openTask(taskId){if(typeof taskId==='string'&&taskId)openBoard(taskId)}

  find('.tb-close').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', () => { clearInterval(clock); clock = null; document.body.style.overflow = originalOverflow; });
  dateInput.addEventListener('change', () => changeDay(dateInput.value));
  find('.tb-today').addEventListener('click', () => changeDay(taipeiDay()));
  lockButton.addEventListener('click', () => { if (pending || getState().busy) return; locked = !locked; refresh(); });
  find('.tb-create').addEventListener('click', () => { const selectedDay = day; close(); onCreate?.(selectedDay); });
  undoButton.addEventListener('click', async () => {
    if (pending || locked || !canUndoSubmission(getState(), receipt)) return;
    const previous = receipt; receipt = null; pending = true; refresh();
    try {
      const result = await onUndo(previous);
      toast(result?.ok ? `已復原 ${previous.index + 1} 號上一筆登記。` : failureText[result?.reason] || failureText.save);
    } catch { toast(failureText.save); }
    finally { pending = false; refresh(); }
  });
  find('.tb-fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) { await document.documentElement.requestFullscreen(); openedFullscreen = true; }
      else toast('此瀏覽器不支援全螢幕，可將裝置橫放觀看。');
    } catch { toast('無法切換全螢幕，您仍可使用目前的看板。'); }
  });
  document.addEventListener('fullscreenchange', () => { find('.tb-fullscreen').textContent = document.fullscreenElement ? '離開全螢幕' : '全螢幕'; });
  window.addEventListener('online', refresh);
  window.addEventListener('offline', refresh);
  trigger?.addEventListener('click', open);
  refresh();
  return { open, openTask, close, reset, refresh };
}
