import { correctionRoster } from './correction-list-core.mjs';
import { dayLabel, validDay } from './today-board-core.mjs';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A seat-number list; the teacher application remains the sole record owner. */
export function createCorrectionList({ getState, trigger, onComplete, onUndo, canUndo }) {
  const dialog = element('dialog', 'cl-dialog');
  dialog.id = 'correctionList';
  dialog.setAttribute('aria-labelledby', 'cl-title');
  dialog.innerHTML = `
    <div class="cl-shell">
      <header class="cl-header">
        <div class="cl-brand"><small class="cl-eyebrow">302 CLASSROOM</small><h2 id="cl-title">待訂正座號清單</h2></div>
        <div class="cl-heading-actions"><button type="button" class="cl-project" aria-pressed="false">投影模式</button><button type="button" class="cl-fullscreen">全螢幕</button><button type="button" class="cl-close" aria-label="關閉待訂正清單" title="關閉待訂正清單">×</button></div>
      </header>
      <div class="cl-toolbar">
        <div class="cl-field"><label for="cl-date">作業日期</label><select id="cl-date"><option value="">全部日期</option></select></div>
        <div class="cl-field"><label for="cl-task">查看作業</label><select id="cl-task"><option value="">全部作業</option></select></div>
        <span class="cl-sync" role="status"></span>
      </div>
      <section class="cl-overview" aria-label="待訂正統計">
        <div class="cl-stat"><span class="cl-stat-prefix">目前待訂正：</span><strong>0</strong><span>位</span></div>
        <span class="cl-count-detail" role="status">共 0 項待訂正紀錄</span>
      </section>
      <div class="cl-edit-tools"><button type="button" class="cl-edit" aria-pressed="false">教師訂正登記</button><button type="button" class="cl-undo" disabled>復原上一筆</button><span class="cl-edit-note" role="status"></span></div><p class="cl-hint">找到自己的座號，完成下方作業的訂正，再交給老師確認。</p>
      <ol class="cl-roster" aria-label="待訂正學生座號"></ol>
      <div class="cl-empty" hidden><strong></strong><p></p></div>
      <footer class="cl-footer"><p>老師在作業登記系統確認完成後，清單會同步更新。</p><button type="button" class="cl-return">返回作業登記</button></footer>
      <p class="cl-feedback" role="status" hidden></p>
    </div>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const dateSelect = find('#cl-date'), taskSelect = find('#cl-task');
  const roster = find('.cl-roster'), empty = find('.cl-empty'), sync = find('.cl-sync');
  let owner = '', date = '', taskId = '', active = false, projecting = false;
  let editing = false, pending = false, receipt = null, session = 0;
  const editBtn = find('.cl-edit'), undoBtn = find('.cl-undo'), editNote = find('.cl-edit-note');
  function setEditing(value){ editing = value; editBtn.setAttribute('aria-pressed',String(value)); editBtn.textContent=value?'結束教師登記':'教師訂正登記'; }
  function writable(state){return readable(state)&&state.cloudReady===true&&state.online===true&&!state.busy&&!pending;}
  function editControls(state){editBtn.disabled=projecting||!writable(state)||!onComplete;undoBtn.disabled=projecting||!editing||!writable(state)||!canUndo?.(state,receipt);}
  let originalOverflow = '', openedFullscreen = false;
  const readable = state => !!(state?.ready && state.owner && state.data);

  function cleanup() {
    if (!active) return;
    active = false;
    session++; setEditing(false); receipt=null; pending=false; editNote.textContent='';
    document.body.style.overflow = originalOverflow;
    if (openedFullscreen && document.fullscreenElement === document.documentElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    openedFullscreen = false;
  }
  function close() {
    if (dialog.open) dialog.close();
    cleanup();
  }
  function reset() {
    close();
    owner = ''; date = ''; taskId = ''; session++; pending=false; receipt=null; setEditing(false); editNote.textContent='';
    roster.replaceChildren();
    projecting = false;
    dialog.classList.remove('cl-projecting');
    find('.cl-project').textContent = '投影模式';
    find('.cl-project').setAttribute('aria-pressed', 'false');
    dateSelect.replaceChildren(new Option('全部日期', ''));
    taskSelect.replaceChildren(new Option('全部作業', ''));
    find('.cl-stat strong').textContent = '0';
    find('.cl-count-detail').textContent = '共 0 項待訂正紀錄';
    find('.cl-feedback').hidden = true;
    sync.textContent = '';
  }
  function renderFilters(tasks) {
    const dates = [...new Set(tasks.map(task => task.date).filter(validDay))].sort().reverse();
    dateSelect.replaceChildren(new Option('全部日期', ''));
    for (const value of dates) dateSelect.add(new Option(`${value.slice(0, 4)} 年 ${dayLabel(value)}`, value));
    if (date && !dates.includes(date)) dateSelect.add(new Option(`${dayLabel(date)}（已無作業）`, date));
    dateSelect.value = date;
    const candidates = tasks.filter(task => !date || task.date === date);
    taskSelect.replaceChildren(new Option('全部作業', ''));
    for (const task of candidates) taskSelect.add(new Option(`${task.date || '未指定日期'} ${task.subject || ''}｜${task.name || ''}`, task.id));
    if (taskId && !candidates.some(task => task.id === taskId)) {
      const missing = new Option('原選作業已不在目前範圍，請重新選擇', taskId);
      missing.disabled = true;
      taskSelect.add(missing);
    }
    taskSelect.value = taskId;
    return candidates;
  }
  function renderStudent(student, names) {
    const row = element('li', 'cl-student');
    const rawName = names?.[student.seat - 1];
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    row.setAttribute('aria-label', `${student.seat} 號${name ? '，' + name : ''}，${student.tasks.length} 項作業待訂正`);
    const seat = element('div', 'cl-seat');
    seat.append(element('b', '', String(student.seat).padStart(2, '0')));
    const work = element('div', 'cl-student-work');
    work.append(element('strong', 'cl-student-name', name || '同學'), element('span', 'cl-student-status', '待訂正'));
    const detail = element('details', 'cl-details');
    const summary = element('summary', '', `查看 ${student.tasks.length} 項訂正作業`);
    const list = element('ul', 'cl-task-list');
    for (const task of student.tasks) {
      const item = element('li', 'cl-task');
      item.append(element('span', 'cl-task-date', validDay(task.date) ? `${task.date.slice(0, 4)} 年 ${dayLabel(task.date)}` : (task.date || '未指定日期')), element('span', 'cl-task-name', [task.subject, task.name].filter(Boolean).join('｜')));
      if(editing&&!projecting){
        const done=element('button','cl-done','確認完成');done.type='button';done.disabled=!writable(getState());
        done.addEventListener('click',async()=>{
          if(!editing||projecting||!writable(getState())||!dialog.open)return;
          if(!confirm(`確認 ${student.seat} 號的「${task.name}」已完成訂正？`))return;
          const token=session; pending=true; receipt=null; editNote.textContent='正在儲存…'; refresh();
          try{const result=await onComplete(task.id,student.seat-1);if(token!==session)return; if(result?.ok){receipt=result;editNote.textContent='已完成訂正，可復原上一筆。';}else editNote.textContent='未完成登記，請確認最新資料。';}catch{if(token===session)editNote.textContent='儲存失敗，請重新確認。';}finally{if(token===session){pending=false;refresh();}}
        });item.append(done);
      }
      list.append(item);
    }
    detail.open = editing && !projecting;
    detail.append(summary, list);
    work.append(detail);
    row.append(seat, work);
    return row;
  }
  function refresh() {
    const state = getState();
    if (trigger) trigger.disabled = !readable(state) || state.busy;
    if (!readable(state)) { if (dialog.open || owner) reset(); return; }
    if (owner && owner !== state.owner) { reset(); return; }
    if (!dialog.open) return;
    const tasks = (Array.isArray(state.data.tasks) ? state.data.tasks : []).filter(task => task && typeof task.id === 'string');
    editControls(state);
    if(state.busy||pending){sync.dataset.state='saving';sync.textContent='正在同步作業紀錄…';roster.querySelectorAll('.cl-done').forEach(b=>b.disabled=true);return;}
    const candidates = renderFilters(tasks);
    const result = correctionRoster(state.data, { date, taskId });
    const offline = state.cloudReady === false || state.online === false;
    sync.dataset.state = offline ? 'offline' : state.busy ? 'saving' : 'ready';
    sync.textContent = offline ? '離線中 · 顯示上次同步資料' : state.busy ? '正在同步作業紀錄…' : '已同步作業紀錄';
    find('.cl-stat strong').textContent = String(result.students.length);
    find('.cl-stat-prefix').textContent = taskId ? '此作業待訂正：' : date ? '所選日期待訂正：' : '目前待訂正：';
    find('.cl-count-detail').textContent = `共 ${result.recordCount} 項待訂正紀錄`;
    roster.replaceChildren(...result.students.map(student => renderStudent(student, state.data.names)));
    roster.hidden = result.students.length === 0;
    empty.hidden = result.students.length > 0;
    const missingTask = taskId && !candidates.some(task => task.id === taskId);
    const noTasks = candidates.length === 0;
    empty.querySelector('strong').textContent = missingTask ? '原選作業已不在目前範圍' : noTasks ? '目前沒有作業' : '目前沒有待訂正的同學';
    empty.querySelector('p').textContent = missingTask ? '請從上方重新選擇作業。' : noTasks ? '可以切換日期，或返回作業登記新增作業。' : '這個範圍沒有「待訂正」紀錄。';
  }
  function open() {
    const state = getState();
    if (!readable(state) || state.busy || dialog.open) return;
    if (owner !== state.owner) { date = ''; taskId = ''; }
    owner = state.owner;
    originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    active = true;
    find('.cl-feedback').hidden = true;
    dialog.showModal();
    refresh();
  }

  dateSelect.addEventListener('change', () => { date = dateSelect.value; taskId = ''; refresh(); });
  taskSelect.addEventListener('change', () => { taskId = taskSelect.value; refresh(); });
  editBtn.addEventListener('click',()=>{if(!writable(getState())||projecting)return;setEditing(!editing);refresh();});
  undoBtn.addEventListener('click',async()=>{if(!editing||projecting||!writable(getState())||!canUndo?.(getState(),receipt))return;if(!confirm('復原上一筆訂正完成登記？'))return;const token=session,previous=receipt;pending=true;refresh();try{const result=await onUndo(previous);if(token!==session)return;receipt=null;editNote.textContent=result?.ok?'已復原上一筆。':'無法復原，資料可能已更新。';}catch{if(token===session)editNote.textContent='復原失敗。';}finally{if(token===session){pending=false;refresh();}}});
  find('.cl-project').addEventListener('click', () => { if(pending||getState().busy)return;setEditing(false);projecting = !projecting; dialog.classList.toggle('cl-projecting', projecting); find('.cl-project').textContent = projecting ? '結束投影' : '投影模式'; find('.cl-project').setAttribute('aria-pressed', String(projecting)); refresh(); });
  find('.cl-close').addEventListener('click', close);
  find('.cl-return').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', cleanup);
  find('.cl-fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) { await document.documentElement.requestFullscreen(); openedFullscreen = true; }
      else throw new Error('fullscreen-unavailable');
    } catch {
      const feedback = find('.cl-feedback');
      feedback.textContent = '目前瀏覽器無法切換全螢幕，仍可使用清單。';
      feedback.hidden = false;
    }
  });
  document.addEventListener('fullscreenchange', () => { find('.cl-fullscreen').textContent = document.fullscreenElement ? '離開全螢幕' : '全螢幕'; });
  window.addEventListener('online', refresh);
  window.addEventListener('offline', refresh);
  trigger?.addEventListener('click', open);
  refresh();
  return { open, close, reset, refresh };
}
