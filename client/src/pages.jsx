import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ACTIONS, ADMIN_STATUS, VERIFICATION, api, date, fromNow, isOpen, preparePhoto, useData } from './lib.js';
import { ComplaintTable, Field, Form, Loading, Page, Stat, TwoTracks } from './ui.jsx';

export function Dashboard({ user }) {
  const { data, error } = useData('/complaints');
  if (!data) return <Loading error={error} />;
  const n = (f) => data.filter(f).length;
  const waiting = data.filter((c) => c.verification === 'pending');
  const overdue = data.filter((c) => isOpen(c) && new Date(c.action_due_at) < new Date());

  if (user.role === 'student') return (
    <Page title="Student dashboard" sub="Follow your complaints and confirm the repairs." action={<Link className="btn" to="/new">New complaint</Link>}>
      {waiting.map((c) => (
        <div className="callout" key={c.id}><div><b>Is it really fixed? {c.ref}: {c.title}</b>
          <p>Staff recorded the work as completed. You have {fromNow(c.verify_due_at).replace(' left', '')} to answer.</p></div>
          <Link className="btn" to={`/complaints/${c.id}`}>Answer now</Link></div>))}
      <div className="stats"><Stat label="Submitted" value={data.length} /><Stat label="Still open" value={n(isOpen)} />
        <Stat label="Waiting for your answer" value={waiting.length} tone="amber" /><Stat label="You confirmed fixed" value={n((c) => c.verification === 'fixed')} tone="green" /></div>
      <h2>Recent complaints</h2><ComplaintTable rows={data.slice(0, 6)} empty="You have not submitted a complaint yet." />
    </Page>);

  if (user.role === 'staff') {
    const mine = data.filter((c) => c.assigned_to === user.id && isOpen(c));
    return (
      <Page title="Staff dashboard" sub={`${user.department} department`}>
        <div className="stats"><Stat label="Your open work" value={mine.length} /><Stat label="Follow-up needed" value={n((c) => c.assigned_to === user.id && c.admin_status === 'follow_up')} tone="red" />
          <Stat label="Past the deadline" value={overdue.length} tone={overdue.length ? 'red' : ''} /><Stat label="Waiting for student" value={waiting.length} tone="amber" /></div>
        <h2>Your open work</h2><ComplaintTable rows={mine} empty="Nothing is assigned to you right now." />
        {user.supervisor && <><h2>Whole department</h2><ComplaintTable rows={data} /></>}
      </Page>);
  }
  const unassigned = data.filter((c) => c.admin_status === 'submitted');
  return (
    <Page title="Accountability overview" sub="Campus complaints, and what students say about the results.">
      <div className="stats"><Stat label="Total complaints" value={data.length} /><Stat label="Open" value={n(isOpen)} />
        <Stat label="Confirmed by students" value={n((c) => c.verification === 'fixed')} tone="green" />
        <Stat label="No response" value={n((c) => c.verification === 'no_response')} note="Not counted as fixed" />
        <Stat label="Past the deadline" value={overdue.length} tone={overdue.length ? 'red' : ''} /></div>
      <h2>Waiting to be assigned</h2><ComplaintTable rows={unassigned} empty="Every complaint has been assigned." />
      <h2>Recently updated</h2><ComplaintTable rows={data.slice(0, 8)} />
    </Page>);
}

export function Complaints({ user }) {
  const { data, error } = useData('/complaints');
  const [params, setParams] = useSearchParams();
  const get = (k) => params.get(k) ?? '';
  const put = (k) => (e) => setParams((p) => { e.target.value ? p.set(k, e.target.value) : p.delete(k); return p; }, { replace: true });
  if (!data) return <Loading error={error} />;
  const words = get('q').toLowerCase();
  const rows = data.filter((c) => (!get('admin') || c.admin_status === get('admin')) && (!get('student') || c.verification === get('student'))
    && (!words || `${c.ref} ${c.title} ${c.location} ${c.staff ?? ''} ${c.category}`.toLowerCase().includes(words)));
  const options = (o) => Object.entries(o).map(([k, [name]]) => <option key={k} value={k}>{name}</option>);
  return (
    <Page title={user.role === 'student' ? 'My complaints' : 'Complaints'} sub={`${rows.length} of ${data.length} shown`}
      action={user.role === 'student' && <Link className="btn" to="/new">New complaint</Link>}>
      <div className="filters">
        <Field label="Search"><input type="search" value={get('q')} onChange={put('q')} placeholder="Ticket, title or place" /></Field>
        <Field label="Administration status"><select value={get('admin')} onChange={put('admin')}><option value="">All</option>{options(ADMIN_STATUS)}</select></Field>
        <Field label="Student answer"><select value={get('student')} onChange={put('student')}><option value="">All</option>{options(VERIFICATION)}</select></Field>
      </div>
      <ComplaintTable rows={rows} empty="No complaints match." />
    </Page>);
}

export function NewComplaint() {
  const go = useNavigate();
  const [params] = useSearchParams();
  const again = params.get('again');
  const { data: meta, error } = useData('/meta');
  const [old, setOld] = useState(null);
  const [photo, setPhoto] = useState('');
  const [photoError, setPhotoError] = useState('');
  useEffect(() => { if (again) api(`/complaints/${again}`).then(setOld, () => {}); }, [again]);
  if (!meta || (again && !old)) return <Loading error={error} />;
  const pick = async (e) => {
    setPhotoError(''); setPhoto('');
    const file = e.target.files[0];
    if (file) try { setPhoto(await preparePhoto(file)); } catch (x) { setPhotoError(x.message); e.target.value = ''; }
  };
  return (
    <Page title={old ? 'Report that it happened again' : 'New complaint'} sub={old ? `This will be linked to ${old.ref}. The earlier history stays unchanged.` : 'The clearer the details, the faster staff can help.'}>
      <div className="card narrow">
        <Form button="Submit complaint" onDone={(c) => go(`/complaints/${c.id}`)}
          onSubmit={(v) => api('/complaints', { title: v.title, categoryId: Number(v.categoryId), location: v.location, description: v.description,
            photo: photo ? photo.split(',')[1] : undefined, recurrenceOf: old?.id })}>
          <Field label="What is the problem?"><input name="title" minLength={5} maxLength={120} defaultValue={old?.title} required /></Field>
          <Field label="Category"><select name="categoryId" required defaultValue={meta.categories.find((c) => c.name === old?.category)?.id ?? ''}>
            <option value="" disabled>Choose a category</option>{meta.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Where is it?" hint="For example: Block A, Room 12"><input name="location" minLength={2} maxLength={120} defaultValue={old?.location} required /></Field>
          <Field label="Details"><textarea name="description" rows={5} minLength={10} maxLength={2000} required /></Field>
          <Field label="Photo (optional)"><input type="file" accept="image/jpeg,image/png,image/webp" onChange={pick} /></Field>
          {photoError && <p className="alert error" role="alert">{photoError}</p>}
          {photo && <img className="photo" src={photo} alt="Selected photo" />}
        </Form>
      </div>
    </Page>);
}

const Reason = ({ label, required = true }) => <Field label={label}><textarea name="reason" rows={3} maxLength={1000} required={required} /></Field>;

function Assign({ c, act }) {
  const { data: meta } = useData('/meta');
  const again = Boolean(c.assigned_to);
  return (
    <Form button={again ? 'Reassign' : 'Assign'} onSubmit={(v) => act('assign', { staffId: Number(v.staffId), reason: v.reason })}>
      <Field label={`${c.department} staff`}><select name="staffId" required defaultValue=""><option value="" disabled>Choose a person</option>
        {meta?.staff.filter((s) => s.department_id === c.department_id && (s.id !== c.assigned_to || c.admin_status !== 'assigned'))
          .map((s) => <option key={s.id} value={s.id}>{s.name} ({s.open} open)</option>)}</select></Field>
      <Reason label={again ? 'Reason for the change' : 'Instructions (optional)'} required={again} />
    </Form>);
}

function StudentAnswer({ act }) {
  const [result, setResult] = useState('');
  return (
    <Form button="Send my answer" onSubmit={(v) => act('verify', v)}>
      <fieldset className="choices"><legend>Is the problem really fixed?</legend>
        {[['fixed', 'Yes, it is fixed'], ['partially_fixed', 'Only partially'], ['not_fixed', 'No, not fixed']].map(([k, name]) => (
          <label key={k} className={result === k ? `on ${k}` : ''}><input type="radio" name="result" value={k} required onChange={() => setResult(k)} />{name}</label>))}
      </fieldset>
      <Reason label={result && result !== 'fixed' ? 'What is still wrong?' : 'Comment (optional)'} required={Boolean(result) && result !== 'fixed'} />
    </Form>);
}

function Actions({ c, user, act }) {
  const s = c.admin_status;
  const mine = user.role === 'staff' && c.assigned_to === user.id;
  const boxes = [];
  const box = (title, body) => boxes.push(<div className="card" key={title}><h2>{title}</h2>{body}</div>);

  if (user.role === 'student') {
    if (c.verification === 'pending') box('Your answer', <StudentAnswer act={act} />);
    if (c.verification === 'no_response') box('You can still answer', <StudentAnswer act={act} />);
    if (c.verification === 'fixed') box('Did it happen again?', <><p>Your earlier confirmation stays in the history. A new linked complaint will be made.</p><Link className="btn ghost" to={`/new?again=${c.id}`}>Report it again</Link></>);
  }
  if (mine) {
    if (s === 'assigned' || s === 'follow_up') box(s === 'follow_up' ? 'The student says it is not solved' : 'Start this work', <Form button="Start work" onSubmit={() => act('start', {})} />);
    if (s === 'in_progress') box('Finish this work', <><p>This does not close the complaint. The student will be asked to confirm.</p><Form button="Record as completed" onSubmit={(v) => act('complete', v)}><Reason label="What did you do?" /></Form></>);
  }
  if (user.role === 'admin') {
    if (['submitted', 'assigned', 'in_progress', 'follow_up'].includes(s)) box(c.assigned_to ? 'Reassign' : 'Assign to staff', <Assign key={c.updated_at} c={c} act={act} />);
    if (s === 'work_completed' && c.verification === 'pending') box('Close complaint', <p>You can close this after the student answers, or after the deadline passes without an answer.</p>);
    if (s === 'work_completed' && c.verification !== 'pending') box('Close complaint', <>
      {c.verification === 'no_response' && <p className="alert">The student never confirmed this repair. Closing it will not count it as fixed.</p>}
      <Form button="Close complaint" onSubmit={(v) => act('close', v)}><Reason label="Reason for closing" /></Form></>);
  }
  if ((mine || user.role === 'admin') && s !== 'closed') box('Add a note', <Form button="Add note" tone="ghost" onSubmit={(v) => act('note', v)}><Reason label="Note for the history" /></Form>);
  if (user.role === 'admin') box('Link a related complaint', <Form button="Link" tone="ghost" onSubmit={(v) => act('link', v)}>
    <Field label="Ticket number"><input name="ref" placeholder="DT-0001" required /></Field><Reason label="Why are they related?" /></Form>);
  return boxes;
}

export function ComplaintDetail({ user }) {
  const { id } = useParams();
  const { data: c, error, reload } = useData(`/complaints/${id}`);
  if (!c) return <Loading error={error} />;
  const act = async (name, body) => { await api(`/complaints/${id}/${name}`, body); await reload(); };
  const due = c.verification === 'pending' ? ['Student should answer by', c.verify_due_at] : isOpen(c) ? ['Work is due by', c.action_due_at] : null;
  return (
    <Page title={c.title} sub={`${c.ref} · ${c.location} · submitted ${date(c.created_at)}`}>
      <TwoTracks c={c} />
      <div className="detail">
        <div>
          <div className="card"><h2>Details</h2><p className="pre">{c.description}</p>
            {c.has_photo && <img className="photo" src={`/api/complaints/${c.id}/photo`} alt={`Photo of ${c.title}`} />}
            <dl><div><dt>Category</dt><dd>{c.category}</dd></div><div><dt>Department</dt><dd>{c.department}</dd></div>
              <div><dt>Student</dt><dd>{c.student}</dd></div><div><dt>Assigned to</dt><dd>{c.staff ?? 'Nobody yet'}</dd></div>
              <div><dt>Round</dt><dd>{c.round}</dd></div>{due && <div><dt>{due[0]}</dt><dd className={new Date(due[1]) < new Date() ? 'late' : ''}>{date(due[1])} ({fromNow(due[1])})</dd></div>}</dl></div>
          {c.links.length > 0 && <div className="card"><h2>Related complaints</h2><ul className="links">{c.links.map((l) => (
            <li key={l.id}><Link to={`/complaints/${l.id}`}>{l.ref}: {l.title}</Link><small>{l.reason}</small></li>))}</ul></div>}
          <div className="card"><h2>History</h2><p className="muted">Entries cannot be edited or deleted.</p>
            <ol className="timeline">{c.history.map((h) => (
              <li key={h.seq} className={h.action}><b>{ACTIONS[h.action] ?? h.action}{h.action.endsWith('assigned') && h.assigned_name ? `: ${h.assigned_name}` : ''}</b>
                {h.reason && <q>{h.reason}</q>}
                <small>{h.actor ?? 'Automatic system'} · {date(h.created_at)} · entry {h.seq} · <code>{h.hash}</code></small></li>))}</ol></div>
        </div>
        <aside className="actions"><Actions c={c} user={user} act={act} /></aside>
      </div>
    </Page>);
}

export function Notifications({ onRead }) {
  const { data, error, reload } = useData('/notifications');
  if (!data) return <Loading error={error} />;
  const unread = data.some((n) => !n.read_at);
  return (
    <Page title="Notifications" action={unread && <button className="btn ghost" onClick={() => api('/notifications/read', {}).then(() => { reload(); onRead(); })}>Mark all as read</button>}>
      {data.length === 0 ? <p className="empty">Nothing new.</p> : <ul className="notes">{data.map((n) => (
        <li key={n.id} className={n.read_at ? '' : 'new'}>{n.complaint_id ? <Link to={`/complaints/${n.complaint_id}`}>{n.message}</Link> : n.message}<small>{date(n.created_at)}</small></li>))}</ul>}
    </Page>);
}
