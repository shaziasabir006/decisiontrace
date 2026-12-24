import { Link } from 'react-router-dom';
import { useState } from 'react';
import { ADMIN_STATUS, VERIFICATION, date, deadline, fromNow } from './lib.js';

export const Badge = ({ of, value }) => <span className={`badge ${of[value][1]}`}>{of[value][0]}</span>;
export const Page = ({ title, sub, action, children }) => (
  <><header className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{action}</header>{children}</>
);
export const Loading = ({ error }) => (error ? <p className="alert error" role="alert">{error}</p> : <p className="muted" role="status">Loading…</p>);
export const Stat = ({ label, value, tone = '', note }) => (
  <div className={`stat ${tone}`}><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>
);

export function Deadline({ c }) {
  const d = deadline(c);
  if (!d) return <span className="muted">None</span>;
  return <span className={new Date(d) < new Date() ? 'late' : ''} title={date(d)}>{fromNow(d)}</span>;
}

// The main idea of the project: two separate answers, shown side by side.
export const TwoTracks = ({ c }) => (
  <div className="tracks">
    <div><span>Administration says</span><Badge of={ADMIN_STATUS} value={c.admin_status} /></div>
    <div><span>Student says</span><Badge of={VERIFICATION} value={c.verification} /></div>
  </div>
);

export function ComplaintTable({ rows, empty = 'No complaints here yet.' }) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Ticket</th><th>Complaint</th><th>Administration</th><th>Student</th><th>Deadline</th></tr></thead>
      <tbody>{rows.map((c) => (
        <tr key={c.id}>
          <td data-label="Ticket"><Link to={`/complaints/${c.id}`}>{c.ref}</Link></td>
          <td data-label="Complaint"><b>{c.title}</b><small>{c.location} · {c.department}{c.staff ? ` · ${c.staff}` : ''}</small></td>
          <td data-label="Administration"><Badge of={ADMIN_STATUS} value={c.admin_status} />{c.escalation && <span className="badge red">Escalated</span>}</td>
          <td data-label="Student"><Badge of={VERIFICATION} value={c.verification} /></td>
          <td data-label="Deadline"><Deadline c={c} /></td>
        </tr>))}
      </tbody>
    </table></div>
  );
}

// A form that shows errors, blocks double clicks and calls onDone after success.
export function Form({ onSubmit, onDone, button, tone = '', children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true); setError('');
    try {
      const r = await onSubmit(Object.fromEntries(new FormData(form, e.nativeEvent.submitter)));
      form.reset();
      await onDone?.(r);
    } catch (x) { setError(x.message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit}>{children}
      {error && <p className="alert error" role="alert">{error}</p>}
      {button && <button className={`btn ${tone}`} disabled={busy}>{busy ? 'Saving…' : button}</button>}
    </form>
  );
}
export const Field = ({ label, hint, children }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
