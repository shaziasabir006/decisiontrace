import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, useData } from './lib.js';
import { Field, Form } from './ui.jsx';
import { ComplaintDetail, Complaints, Dashboard, NewComplaint, Notifications } from './pages.jsx';
import { Audit, FollowUp, Reports, Settings, Users } from './admin.jsx';
import './style.css';

const Logo = () => <div className="logo"><img src="/icon.svg" alt="" /><div><b>DecisionTrace</b><span>Qarshi University</span></div></div>;

function SignIn({ onDone }) {
  const [demo, setDemo] = useState({ accounts: [] });
  useEffect(() => { api('/demo').then(setDemo, () => {}); }, []);
  const label = (a) => (a.supervisor ? `${a.department} (supervisor)` : a.department ?? a.role);
  return (
    <main className="signin">
      <section className="signin-about">
        <Logo />
        <h1>Closed is not the same as fixed.</h1>
        <p>Report a campus problem, follow what staff do about it, and have the final say on whether it was really solved.</p>
      </section>
      <section className="signin-form">
        <h2>Sign in</h2>
        <Form button="Sign in" onSubmit={(v) => api('/login', v)} onDone={onDone}>
          <Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field>
          <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
        </Form>
        {demo.accounts.length > 0 && <div className="demo"><h3>Demo accounts</h3><p className="muted">Choose one to sign in and explore.</p>
          {demo.accounts.map((a) => (
            <Form key={a.email} onSubmit={() => api('/login', { email: a.email, password: demo.password })} onDone={onDone}>
              <button className="demo-btn"><b>{a.name}</b><span>{label(a)}</span></button>
            </Form>))}
        </div>}
      </section>
    </main>
  );
}

function Shell({ user, onSignOut }) {
  const [open, setOpen] = useState(false);
  const { data: notes, reload } = useData('/notifications');
  const { pathname } = useLocation();
  const go = useNavigate();
  useEffect(() => { setOpen(false); reload(); window.scrollTo(0, 0); }, [pathname, reload]);
  const unread = notes?.filter((n) => !n.read_at).length ?? 0;
  const links = [['/', 'Dashboard'], ['/complaints', user.role === 'student' ? 'My complaints' : user.role === 'staff' ? 'Assigned complaints' : 'Complaints'],
    ...(user.role === 'student' ? [['/new', 'New complaint']] : []),
    ...(user.role === 'admin' ? [['/follow-up', 'Follow-up and escalations'], ['/reports', 'Accountability report'], ['/audit', 'Audit history'], ['/users', 'Users'], ['/settings', 'Time limits']] : []),
    ['/notifications', 'Notifications']];
  const admin = (el) => (user.role === 'admin' ? el : <Navigate to="/" replace />);
  return (
    <div className="shell">
      <aside className={open ? 'open' : ''}>
        <Logo />
        <nav aria-label="Main">{links.map(([to, name]) => (
          <NavLink key={to} to={to} end={to === '/'}>{name}{to === '/notifications' && unread > 0 && <em>{unread}</em>}</NavLink>))}</nav>
        <div className="who"><b>{user.name}</b><span>{user.department ? `${user.department}${user.supervisor ? ', supervisor' : ''}` : user.role}</span>
          <button onClick={async () => { await api('/logout', {}).catch(() => {}); go('/'); onSignOut(); }}>Sign out</button></div>
      </aside>
      {open && <button className="shade" aria-label="Close menu" onClick={() => setOpen(false)} />}
      <div className="content">
        <div className="topbar"><button onClick={() => setOpen(true)} aria-expanded={open}>Menu{unread > 0 && ` (${unread})`}</button><b>DecisionTrace</b></div>
        <main><Routes>
          <Route path="/" element={<Dashboard user={user} />} />
          <Route path="/complaints" element={<Complaints user={user} />} />
          <Route path="/complaints/:id" element={<ComplaintDetail user={user} />} />
          <Route path="/new" element={user.role === 'student' ? <NewComplaint /> : <Navigate to="/" replace />} />
          <Route path="/notifications" element={<Notifications onRead={reload} />} />
          <Route path="/follow-up" element={admin(<FollowUp />)} />
          <Route path="/reports" element={admin(<Reports />)} />
          <Route path="/audit" element={admin(<Audit />)} />
          <Route path="/users" element={admin(<Users me={user} />)} />
          <Route path="/settings" element={admin(<Settings />)} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes></main>
      </div>
    </div>
  );
}

function App() {
  const [user, setUser] = useState(undefined);
  const load = useCallback(() => api('/me').then(setUser, () => setUser(null)), []);
  useEffect(() => {
    load();
    const out = () => setUser(null);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, [load]);
  if (user === undefined) return <p className="boot" role="status">Loading DecisionTrace…</p>;
  return user ? <Shell key={user.id} user={user} onSignOut={() => setUser(null)} /> : <SignIn onDone={load} />;
}

createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
