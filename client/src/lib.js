import { useCallback, useEffect, useState } from 'react';

export async function api(url, body) {
  const res = await fetch(`/api${url}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && url !== '/login' && url !== '/me') window.dispatchEvent(new Event('signed-out'));
    throw new Error(data.error || 'Could not reach the server. Try again.');
  }
  return data;
}

// Loads data, and reloads it every 20 seconds so changes by other people appear.
export function useData(url) {
  const [state, set] = useState({ data: null, error: '' });
  const reload = useCallback(() => api(url).then((data) => set({ data, error: '' }), (e) => set((s) => ({ ...s, error: e.message }))), [url]);
  useEffect(() => {
    set({ data: null, error: '' });
    reload();
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 20_000);
    return () => clearInterval(timer);
  }, [reload]);
  return { ...state, reload };
}

export const ADMIN_STATUS = {
  submitted: ['Submitted', 'grey'], assigned: ['Assigned', 'blue'], in_progress: ['In progress', 'blue'],
  work_completed: ['Work completed', 'amber'], follow_up: ['Follow-up needed', 'red'], closed: ['Closed', 'dark'],
};
export const VERIFICATION = {
  not_requested: ['Not asked yet', 'grey'], pending: ['Waiting for student', 'amber'], fixed: ['Confirmed fixed', 'green'],
  partially_fixed: ['Partially fixed', 'red'], not_fixed: ['Not fixed', 'red'], no_response: ['No response', 'dark'],
};
export const ACTIONS = {
  submitted: 'Complaint submitted', assigned: 'Assigned to staff', reassigned: 'Reassigned', in_progress: 'Work started',
  work_completed: 'Staff recorded the work as completed', closed: 'Closed by administration', note: 'Work note',
  student_fixed: 'Student confirmed: fixed', student_partially_fixed: 'Student answered: partially fixed', student_not_fixed: 'Student answered: not fixed',
  no_response: 'No response from student before the deadline', reminder_sent: 'Reminder sent to student', escalated: 'Escalated automatically',
  linked: 'Linked to a related complaint', settings_changed: 'Time limits changed',
};

export const date = (d) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export function fromNow(d) {
  const mins = Math.round((new Date(d) - Date.now()) / 60000);
  const abs = Math.abs(mins);
  const unit = (n, name) => `${n} ${name}${n === 1 ? '' : 's'}`;
  const s = abs < 60 ? `${abs} min` : abs < 2820 ? unit(Math.round(abs / 60), 'hour') : unit(Math.round(abs / 1440), 'day');
  return mins >= 0 ? `${s} left` : `${s} overdue`;
}
export const isOpen = (c) => ['submitted', 'assigned', 'in_progress', 'follow_up'].includes(c.admin_status);
export const deadline = (c) => (c.verification === 'pending' ? c.verify_due_at : isOpen(c) ? c.action_due_at : null);

// Shrinks phone photos so they upload quickly.
export async function preparePhoto(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('This file is not an image'); });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}
