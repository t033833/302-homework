// Read-only view of the existing teacher records. No additional data store.
export function correctionRoster(data, { date = '', taskId = '' } = {}) {
  const seatCount = Array.isArray(data?.names) ? data.names.length : 0;
  const tasks = (Array.isArray(data?.tasks) ? data.tasks : []).filter(task =>
    task && typeof task.id === 'string' && (!date || task.date === date) && (!taskId || task.id === taskId)
  );
  const students = [];
  for (let index = 0; index < seatCount; index++) {
    const work = tasks.filter(task => task.records?.[index]?.s === '待訂正').map(task => ({
      id: task.id,
      date: String(task.date || ''),
      subject: String(task.subject || ''),
      name: String(task.name || '')
    }));
    if (work.length) students.push({ seat: index + 1, tasks: work });
  }
  return { students, recordCount: students.reduce((sum, student) => sum + student.tasks.length, 0) };
}
