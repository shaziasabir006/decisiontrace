import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ACTIONS, ADMIN_STATUS, VERIFICATION, api, date, useData } from './lib.js';
import { Badge, ComplaintTable, Field, Form, Loading, Page, Stat } from './ui.jsx';

export function FollowUp() {
  const { data: all, error } = useData('/complaints');
  const { data: esc } = useData('/admin/escalations');
  if (!all || !esc) return <Loading error={error} />;
  return (
    <Page title="Follow-up and escalations" sub="The background worker finds overdue complaints and adds them here. Nobody has to refresh a page.">
      <h2>Students say these are not solved</h2>
      <ComplaintTable rows={all.filter((c) => ['not_fixed', 'partially_fixed'].includes(c.verification))} empty="No unresolved answers." />
      <h2>No response from the student</h2>
      <ComplaintTable rows={all.filter((c) => c.verification === 'no_response' && c.admin_status !== 'closed')} empty="No unanswered repairs." />
      <h2>Automatic escalations</h2>
      {esc.length === 0 ? <p className="empty">Nothing has been escalated.</p> : <div className="table-wrap"><table>
        <thead><tr><th>Ticket</th><th>Why</th><th>Alerted</th><th>Status now</th><th>When</th></tr></thead>
        <tbody>{esc.map((e) => <tr key={e.id}>
          <td data-label="Ticket"><Link to={`/complaints/${e.complaint_id}`}>{e.ref}</Link></td>
          <td data-label="Why"><b>{e.kind === 'staff_action' ? 'Work not completed in time' : 'Repair not confirmed in time'}</b><small>{e.title}</small></td>
          <td data-label="Alerted">{e.level === 1 ? `${e.supervisor ?? 'Supervisor'} (${e.department})` : 'Administration'}</td>
          <td data-label="Status now"><Badge of={ADMIN_STATUS} value={e.admin_status} /> <Badge of={VERIFICATION} value={e.verification} /></td>
          <td data-label="When">{date(e.created_at)}</td></tr>)}</tbody></table></div>}
    </Page>);
}

export function Reports() {
  const { data, error } = useData('/admin/report');
  if (!data) return <Loading error={error} />;
  const t = data.totals;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  return (
    <Page title="Accountability report" sub={`Created ${date(new Date())}`} action={<button className="btn ghost no-print" onClick={() => window.print()}>Print or save as PDF</button>}>
      <div className="stats"><Stat label="Closed by administration" value={t.closed} /><Stat label="Confirmed fixed by students" value={t.confirmed} tone="green" />
        <Stat label="Closed without confirmation" value={t.closed_unconfirmed} tone={t.closed_unconfirmed ? 'red' : ''} /><Stat label="No response" value={t.no_response} note="Not counted as fixed" />
        <Stat label="Still disputed" value={t.disputed} tone={t.disputed ? 'red' : ''} /></div>
      <h2>By department</h2>
      <div className="table-wrap"><table>
        <thead><tr><th>Department</th><th>Complaints</th><th>Confirmed fixed</th><th>No response</th><th>Came back</th><th>Escalations</th><th>Average time to first repair</th></tr></thead>
        <tbody>{data.departments.map((d) => <tr key={d.name}><td data-label="Department"><b>{d.name}</b></td><td data-label="Complaints">{d.total}</td>
          <td data-label="Confirmed fixed"><div className="bar" aria-hidden="true"><i style={{ width: `${pct(d.confirmed, d.total)}%` }} /></div>{d.confirmed} ({pct(d.confirmed, d.total)}%)</td>
          <td data-label="No response">{d.no_response}</td><td data-label="Came back">{d.came_back}</td><td data-label="Escalations">{d.escalations}</td>
          <td data-label="Average time">{d.avg_hours === null ? 'No repairs yet' : d.avg_hours < 1 ? 'Under 1 hour' : `${d.avg_hours} hours`}</td></tr>)}</tbody></table></div>
      <p className="muted">"Came back" counts complaints where the student said the first repair did not fully work.</p>
    </Page>);
}

export function Audit() {
  const { data, error } = useData('/admin/audit');
  const [r, setR] = useState(null);
  if (!data) return <Loading error={error} />;
  return (
    <Page title="Audit history" sub="Each entry contains the fingerprint of the one before it, so a changed entry breaks the chain.">
      <div className="card"><h2>Check the history</h2>
        <Form button="Check now" onSubmit={(v) => api('/admin/audit/verify', v.hash ? { seq: Number(v.seq), hash: v.hash } : {})} onDone={setR}>
          <details><summary>Compare with a saved checkpoint</summary><div className="row">
            <Field label="Entry number"><input name="seq" inputMode="numeric" /></Field><Field label="Fingerprint"><input name="hash" /></Field></div></details>
        </Form>
        {r && <div className={`alert ${r.intact && r.checkpoint?.matches !== false ? 'good' : 'error'}`} role="status">
          <b>{r.intact ? 'The chain is unbroken.' : `Problem at entry ${r.broken.seq}: ${r.broken.problem}.`}</b>
          {r.checkpoint && <p>{r.checkpoint.matches ? 'It matches your saved checkpoint.' : 'It does not match your saved checkpoint. The history was changed or shortened.'}</p>}
          {r.latest && <p>Checkpoint to save outside the system: entry {r.latest.seq}, <code>{r.latest.hash}</code></p>}</div>}
      </div>
      <h2>Latest 100 entries</h2>
      <div className="table-wrap"><table><thead><tr><th>Entry</th><th>Ticket</th><th>Action</th><th>Person</th><th>When</th><th>Fingerprint</th></tr></thead>
        <tbody>{data.map((a) => <tr key={a.seq}><td data-label="Entry">{a.seq}</td><td data-label="Ticket">{a.ref ? <Link to={`/complaints/${a.complaint_id}`}>{a.ref}</Link> : 'System'}</td>
          <td data-label="Action"><b>{ACTIONS[a.action] ?? a.action}</b>{a.reason && <small>{a.reason}</small>}</td><td data-label="Person">{a.actor ?? 'Automatic system'}</td>
          <td data-label="When">{date(a.created_at)}</td><td data-label="Fingerprint"><code>{a.hash}</code></td></tr>)}</tbody></table></div>
    </Page>);
}

export function Users({ me }) {
  const { data, error, reload } = useData('/admin/users');
  const { data: meta } = useData('/meta');
  const [role, setRole] = useState('student');
  const [problem, setProblem] = useState('');
  if (!data || !meta) return <Loading error={error} />;
  const toggle = (u) => api(`/admin/users/${u.id}/active`, { active: !u.active }).then(() => { setProblem(''); return reload(); }).catch((e) => setProblem(e.message));
  return (
    <Page title="Users">
      {problem && <p className="alert error" role="alert">{problem}</p>}
      <div className="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Department</th><th>Account</th></tr></thead>
        <tbody>{data.map((u) => <tr key={u.id}><td data-label="Name"><b>{u.name}</b><small>{u.email}</small></td><td data-label="Role">{u.role}</td><td data-label="Department">{u.department ?? 'None'}</td>
          <td data-label="Account">{u.active ? 'Active' : 'Disabled'} {u.id !== me.id && <button className="link" onClick={() => toggle(u)} aria-label={`${u.active ? 'Disable' : 'Enable'} ${u.name}`}>{u.active ? 'Disable' : 'Enable'}</button>}</td></tr>)}</tbody></table></div>
      <div className="card narrow"><h2>Add a user</h2>
        <Form button="Add user" onDone={() => { setRole('student'); return reload(); }} onSubmit={(v) => api('/admin/users', { ...v, departmentId: Number(v.departmentId) })}>
          <Field label="Name"><input name="name" minLength={2} maxLength={80} required /></Field>
          <Field label="Email"><input name="email" type="email" required /></Field>
          <Field label="First password" hint="At least 8 characters"><input name="password" type="password" minLength={8} maxLength={72} autoComplete="new-password" required /></Field>
          <Field label="Role"><select name="role" value={role} onChange={(e) => setRole(e.target.value)}><option value="student">Student</option><option value="staff">Staff</option><option value="admin">Admin</option></select></Field>
          {role === 'staff' && <Field label="Department"><select name="departmentId">{meta.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>}
        </Form></div>
    </Page>);
}

export function Settings() {
  const { data, error, reload } = useData('/admin/settings');
  const [saved, setSaved] = useState(false);
  if (!data) return <Loading error={error} />;
  return (
    <Page title="Time limits" sub="Changes apply to work completed from now on, and are recorded in the audit history.">
      <div className="card narrow">
        <Form key={`${data.verify_minutes}-${data.escalate_minutes}`} button="Save" onDone={async () => { setSaved(true); await reload(); }}
          onSubmit={(v) => { setSaved(false); return api('/admin/settings', { verifyMinutes: Number(v.verify), escalateMinutes: Number(v.escalate) }); }}>
          <Field label="Minutes a student has to confirm a repair" hint="2880 minutes is 48 hours. Use 2 minutes to show the worker live."><input name="verify" type="number" min={2} max={43200} defaultValue={data.verify_minutes} required /></Field>
          <Field label="Extra minutes before overdue work reaches the administration" hint="1440 minutes is 24 hours."><input name="escalate" type="number" min={1} max={43200} defaultValue={data.escalate_minutes} required /></Field>
        </Form>
        {saved && <p className="alert good" role="status">Saved.</p>}
      </div>
    </Page>);
}
