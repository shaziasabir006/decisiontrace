-- DecisionTrace database schema.
-- Run by the OWNER account. The web app connects as "dt_app", which has fewer rights.

-- ---------------------------------------------------------------- tables
CREATE TABLE departments (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  supervisor_id int
);

CREATE TABLE users (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('student', 'staff', 'admin')),
  department_id int REFERENCES departments(id),
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'staff') = (department_id IS NOT NULL))
);
ALTER TABLE departments ADD FOREIGN KEY (supervisor_id) REFERENCES users(id);

CREATE TABLE categories (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  department_id int NOT NULL REFERENCES departments(id),
  action_hours  int NOT NULL DEFAULT 72 CHECK (action_hours > 0)
);

-- One row only. Times are in minutes so the worker can be demonstrated quickly.
CREATE TABLE settings (
  id               int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  verify_minutes   int NOT NULL DEFAULT 2880 CHECK (verify_minutes BETWEEN 2 AND 43200),
  escalate_minutes int NOT NULL DEFAULT 1440 CHECK (escalate_minutes BETWEEN 1 AND 43200)
);
INSERT INTO settings DEFAULT VALUES;

CREATE TABLE complaints (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ref           text GENERATED ALWAYS AS
                  ('DT-' || lpad(id::text, greatest(4, length(id::text)), '0')) STORED UNIQUE,
  student_id    int NOT NULL REFERENCES users(id),
  category_id   int NOT NULL REFERENCES categories(id),
  department_id int NOT NULL REFERENCES departments(id),
  title         text NOT NULL CHECK (length(title) BETWEEN 5 AND 120),
  description   text NOT NULL CHECK (length(description) BETWEEN 10 AND 2000),
  location      text NOT NULL CHECK (length(location) BETWEEN 2 AND 120),
  assigned_to   int REFERENCES users(id),
  -- Two separate facts: what the administration says, and what the student says.
  admin_status  text NOT NULL DEFAULT 'submitted',
  verification  text NOT NULL DEFAULT 'not_requested',
  round         int NOT NULL DEFAULT 1,
  action_due_at timestamptz,
  verify_due_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  -- Only these combinations of the two statuses can ever exist.
  CONSTRAINT valid_status_pair CHECK (
    (admin_status = 'submitted'      AND verification = 'not_requested') OR
    (admin_status IN ('assigned', 'in_progress')
                                     AND verification IN ('not_requested', 'not_fixed', 'partially_fixed')) OR
    (admin_status = 'work_completed' AND verification IN ('pending', 'fixed', 'no_response')) OR
    (admin_status = 'follow_up'      AND verification IN ('not_fixed', 'partially_fixed')) OR
    (admin_status = 'closed'         AND verification IN ('fixed', 'no_response'))
  ),
  CONSTRAINT assigned_needs_staff CHECK (admin_status = 'submitted' OR assigned_to IS NOT NULL)
);
CREATE INDEX ON complaints (student_id);
CREATE INDEX ON complaints (assigned_to);
CREATE INDEX ON complaints (admin_status, action_due_at);
CREATE INDEX ON complaints (verification, verify_due_at);

CREATE TABLE complaint_photos (
  complaint_id int PRIMARY KEY REFERENCES complaints(id),
  mime         text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  data         bytea NOT NULL CHECK (octet_length(data) <= 2097152)
);

CREATE TABLE complaint_links (
  id           int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  complaint_id int NOT NULL REFERENCES complaints(id),
  related_id   int NOT NULL REFERENCES complaints(id),
  reason       text NOT NULL CHECK (length(trim(reason)) >= 3),
  linked_by    int NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (complaint_id <> related_id)
);
CREATE UNIQUE INDEX one_link_per_pair ON complaint_links
  (least(complaint_id, related_id), greatest(complaint_id, related_id));

-- UNIQUE stops the worker creating the same escalation twice.
CREATE TABLE escalations (
  id           int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  complaint_id int NOT NULL REFERENCES complaints(id),
  round        int NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('staff_action', 'student_verification')),
  level        int NOT NULL CHECK (level IN (1, 2)),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (complaint_id, round, kind, level)
);

CREATE TABLE notifications (
  id           int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      int NOT NULL REFERENCES users(id),
  complaint_id int REFERENCES complaints(id),
  message      text NOT NULL,
  read_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notifications (user_id, read_at);

-- ---------------------------------------------------------------- state machine
CREATE TABLE status_transitions (
  machine      text NOT NULL CHECK (machine IN ('admin', 'verification')),
  from_status  text NOT NULL,
  to_status    text NOT NULL,
  actor_role   text NOT NULL CHECK (actor_role IN ('student', 'staff', 'admin', 'system')),
  needs_reason boolean NOT NULL DEFAULT false,
  PRIMARY KEY (machine, from_status, to_status, actor_role)
);
INSERT INTO status_transitions VALUES
  ('admin', 'submitted',      'assigned',       'admin',   false),
  ('admin', 'assigned',       'in_progress',    'staff',   false),
  ('admin', 'in_progress',    'assigned',       'admin',   true),
  ('admin', 'in_progress',    'work_completed', 'staff',   true),
  ('admin', 'work_completed', 'follow_up',      'student', true),
  ('admin', 'work_completed', 'closed',         'admin',   true),
  ('admin', 'closed',         'follow_up',      'student', true),
  ('admin', 'follow_up',      'assigned',       'admin',   true),
  ('admin', 'follow_up',      'in_progress',    'staff',   false),
  ('verification', 'not_requested',   'pending',         'staff',   false),
  ('verification', 'not_fixed',       'pending',         'staff',   false),
  ('verification', 'partially_fixed', 'pending',         'staff',   false),
  ('verification', 'pending',         'fixed',           'student', false),
  ('verification', 'pending',         'partially_fixed', 'student', true),
  ('verification', 'pending',         'not_fixed',       'student', true),
  ('verification', 'pending',         'no_response',     'system',  false),
  ('verification', 'no_response',     'fixed',           'student', false),
  ('verification', 'no_response',     'partially_fixed', 'student', true),
  ('verification', 'no_response',     'not_fixed',       'student', true);

-- Who is acting? The backend sets these for each transaction after checking the login.
CREATE FUNCTION app_actor_id() RETURNS int LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.actor_id', true), '')::int $$;

-- The role is read from the users table, not trusted from the request.
CREATE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN app_actor_id() IS NULL AND current_setting('app.is_system', true) = 'yes' THEN 'system'
    ELSE (SELECT role FROM users WHERE id = app_actor_id() AND active)
  END
$$;

CREATE FUNCTION app_reason() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT nullif(trim(current_setting('app.reason', true)), '') $$;

CREATE FUNCTION rule_error(msg text) RETURNS void LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION '%', msg USING ERRCODE = 'DT001'; END $$;

CREATE FUNCTION check_transition(p_machine text, p_from text, p_to text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t status_transitions;
BEGIN
  SELECT * INTO t FROM status_transitions
   WHERE machine = p_machine AND from_status = p_from AND to_status = p_to AND actor_role = app_role();
  IF NOT FOUND THEN
    PERFORM rule_error(format('Not allowed: %s cannot change %s status from %s to %s',
      coalesce(app_role(), 'unknown user'), p_machine, p_from, p_to));
  END IF;
  IF t.needs_reason AND app_reason() IS NULL THEN
    PERFORM rule_error('A reason is required for this action');
  END IF;
END $$;

CREATE FUNCTION complaint_before_insert() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c categories;
BEGIN
  IF app_role() IS DISTINCT FROM 'student' OR NEW.student_id IS DISTINCT FROM app_actor_id() THEN
    PERFORM rule_error('Only a student can submit their own complaint');
  END IF;
  SELECT * INTO c FROM categories WHERE id = NEW.category_id;
  IF NOT FOUND THEN PERFORM rule_error('Unknown category'); END IF;
  NEW.department_id := c.department_id;
  NEW.assigned_to   := NULL;
  NEW.admin_status  := 'submitted';
  NEW.verification  := 'not_requested';
  NEW.round         := 1;
  NEW.created_at    := now();
  NEW.updated_at    := now();
  NEW.closed_at     := NULL;
  NEW.verify_due_at := NULL;
  NEW.action_due_at := now() + make_interval(hours => c.action_hours);
  RETURN NEW;
END $$;
CREATE TRIGGER complaint_before_insert BEFORE INSERT ON complaints
  FOR EACH ROW EXECUTE FUNCTION complaint_before_insert();

CREATE FUNCTION complaint_before_update() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role  text := app_role();
  v_hours int;
BEGIN
  IF (NEW.student_id, NEW.category_id, NEW.department_id, NEW.title, NEW.description, NEW.location, NEW.created_at)
     IS DISTINCT FROM
     (OLD.student_id, OLD.category_id, OLD.department_id, OLD.title, OLD.description, OLD.location, OLD.created_at) THEN
    PERFORM rule_error('The original complaint cannot be edited');
  END IF;
  IF (NEW.admin_status, NEW.verification, NEW.assigned_to)
     IS NOT DISTINCT FROM (OLD.admin_status, OLD.verification, OLD.assigned_to) THEN
    PERFORM rule_error('Nothing to change');
  END IF;

  -- Being a student or staff member is not enough: it must be YOUR complaint.
  IF v_role = 'student' AND OLD.student_id <> app_actor_id() THEN
    PERFORM rule_error('Only the student who submitted this complaint can do this');
  END IF;
  IF v_role = 'staff' AND OLD.assigned_to IS DISTINCT FROM app_actor_id() THEN
    PERFORM rule_error('Only the assigned staff member can do this');
  END IF;

  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
    IF v_role IS DISTINCT FROM 'admin' THEN PERFORM rule_error('Only an admin can assign staff'); END IF;
    IF NEW.admin_status <> 'assigned' THEN PERFORM rule_error('Staff cannot be changed at this stage'); END IF;
    IF OLD.assigned_to IS NOT NULL AND app_reason() IS NULL THEN
      PERFORM rule_error('A reason is required to reassign');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.assigned_to AND active AND role = 'staff'
                   AND department_id = OLD.department_id) THEN
      PERFORM rule_error('Choose an active staff member from the responsible department');
    END IF;
  END IF;

  IF NEW.admin_status <> OLD.admin_status THEN
    PERFORM check_transition('admin', OLD.admin_status, NEW.admin_status);
  END IF;
  IF NEW.verification <> OLD.verification THEN
    PERFORM check_transition('verification', OLD.verification, NEW.verification);
  END IF;

  -- The database works these out itself, so the app cannot set them wrongly.
  NEW.round         := OLD.round;
  NEW.action_due_at := OLD.action_due_at;
  NEW.verify_due_at := OLD.verify_due_at;
  NEW.closed_at     := OLD.closed_at;
  NEW.updated_at    := now();
  SELECT action_hours INTO v_hours FROM categories WHERE id = OLD.category_id;

  IF NEW.admin_status <> OLD.admin_status THEN
    CASE NEW.admin_status
      WHEN 'assigned' THEN
        NEW.action_due_at := now() + make_interval(hours => v_hours);
      WHEN 'work_completed' THEN
        NEW.action_due_at := NULL;
        NEW.verify_due_at := now() + make_interval(mins => (SELECT verify_minutes FROM settings));
      WHEN 'follow_up' THEN
        NEW.round         := OLD.round + 1;
        NEW.action_due_at := now() + make_interval(hours => v_hours);
        NEW.verify_due_at := NULL;
        NEW.closed_at     := NULL;
      WHEN 'closed' THEN
        NEW.closed_at     := now();
      ELSE NULL;
    END CASE;
  END IF;
  IF NEW.verification IN ('fixed', 'no_response') THEN NEW.verify_due_at := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER complaint_before_update BEFORE UPDATE ON complaints
  FOR EACH ROW EXECUTE FUNCTION complaint_before_update();

-- ---------------------------------------------------------------- audit log with hash chain
CREATE TABLE audit_log (
  seq          bigint PRIMARY KEY,
  complaint_id int REFERENCES complaints(id),
  actor_id     int REFERENCES users(id),
  actor_role   text NOT NULL,
  action       text NOT NULL,
  reason       text,
  old_values   jsonb,
  new_values   jsonb,
  created_at   timestamptz NOT NULL,
  prev_hash    text NOT NULL,
  hash         text NOT NULL
);
CREATE INDEX ON audit_log (complaint_id, seq);

CREATE FUNCTION audit_hash(a audit_log) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    a.seq, a.complaint_id, a.actor_id, a.actor_role, a.action, a.reason,
    a.old_values, a.new_values, (extract(epoch FROM a.created_at) * 1000000)::bigint, a.prev_hash
  )::text, 'UTF8')), 'hex')
$$;

CREATE FUNCTION write_audit(p_complaint int, p_action text, p_reason text, p_old jsonb, p_new jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r audit_log; last audit_log;
BEGIN
  -- One writer at a time, so entries always form a single unbroken chain.
  PERFORM pg_advisory_xact_lock(724001);
  SELECT * INTO last FROM audit_log ORDER BY seq DESC LIMIT 1;
  r.seq          := coalesce(last.seq, 0) + 1;
  r.complaint_id := p_complaint;
  r.actor_id     := app_actor_id();
  r.actor_role   := coalesce(app_role(), 'owner');
  r.action       := p_action;
  r.reason       := p_reason;
  r.old_values   := p_old;
  r.new_values   := p_new;
  r.created_at   := clock_timestamp();
  r.prev_hash    := coalesce(last.hash, repeat('0', 64));
  r.hash         := audit_hash(r);
  INSERT INTO audit_log SELECT r.*;
END $$;

CREATE FUNCTION complaint_audit() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_action text; v_old jsonb; v_new jsonb;
BEGIN
  v_new := jsonb_build_object('admin_status', NEW.admin_status, 'verification', NEW.verification,
                              'assigned_to', NEW.assigned_to, 'round', NEW.round);
  IF TG_OP = 'INSERT' THEN
    v_action := 'submitted';
    v_new := v_new || jsonb_build_object('title', NEW.title, 'description', NEW.description,
                                         'location', NEW.location, 'category_id', NEW.category_id);
  ELSE
    v_old := jsonb_build_object('admin_status', OLD.admin_status, 'verification', OLD.verification,
                                'assigned_to', OLD.assigned_to, 'round', OLD.round);
    v_action := CASE
      WHEN NEW.verification <> OLD.verification AND NEW.verification <> 'pending' THEN 'student_' || NEW.verification
      WHEN NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND OLD.assigned_to IS NOT NULL THEN 'reassigned'
      ELSE NEW.admin_status END;
    IF NEW.verification = 'no_response' AND OLD.verification = 'pending' THEN v_action := 'no_response'; END IF;
  END IF;
  PERFORM write_audit(NEW.id, v_action, app_reason(), v_old, v_new);
  RETURN NULL;
END $$;
CREATE TRIGGER complaint_audit AFTER INSERT OR UPDATE ON complaints
  FOR EACH ROW EXECUTE FUNCTION complaint_audit();

CREATE FUNCTION link_audit() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM write_audit(NEW.complaint_id, 'linked', NEW.reason, NULL,
    jsonb_build_object('related', (SELECT ref FROM complaints WHERE id = NEW.related_id)));
  RETURN NULL;
END $$;
CREATE TRIGGER link_audit AFTER INSERT ON complaint_links FOR EACH ROW EXECUTE FUNCTION link_audit();

CREATE FUNCTION escalation_audit() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM write_audit(NEW.complaint_id,
    CASE WHEN NEW.kind = 'student_verification' AND NEW.level = 1 THEN 'reminder_sent' ELSE 'escalated' END,
    NULL, NULL, jsonb_build_object('kind', NEW.kind, 'level', NEW.level, 'round', NEW.round));
  RETURN NULL;
END $$;
CREATE TRIGGER escalation_audit AFTER INSERT ON escalations FOR EACH ROW EXECUTE FUNCTION escalation_audit();

CREATE FUNCTION settings_audit() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'admin' THEN PERFORM rule_error('Only an admin can change settings'); END IF;
  PERFORM write_audit(NULL, 'settings_changed', app_reason(), to_jsonb(OLD), to_jsonb(NEW));
  RETURN NULL;
END $$;
CREATE TRIGGER settings_audit AFTER UPDATE ON settings FOR EACH ROW EXECUTE FUNCTION settings_audit();

-- Work note: adds to the history without changing any status.
CREATE FUNCTION add_note(p_complaint int, p_note text) RETURNS void LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c complaints;
BEGIN
  SELECT * INTO c FROM complaints WHERE id = p_complaint;
  IF NOT FOUND OR length(trim(coalesce(p_note, ''))) < 3 THEN PERFORM rule_error('Write a longer note'); END IF;
  IF NOT (app_role() = 'admin' OR (app_role() = 'staff' AND c.assigned_to = app_actor_id())) THEN
    PERFORM rule_error('Only the assigned staff member or an admin can add a note');
  END IF;
  IF c.admin_status = 'closed' THEN PERFORM rule_error('This complaint is closed'); END IF;
  PERFORM write_audit(p_complaint, 'note', trim(p_note), NULL, NULL);
END $$;

-- Append-only: refuses changes even from the table owner.
CREATE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'The audit log is append-only' USING ERRCODE = '42501'; END $$;
CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_is_append_only();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_is_append_only();

-- Recalculates every hash. Returns the first broken entry, or no rows if the chain is intact.
CREATE FUNCTION audit_first_broken() RETURNS TABLE (seq bigint, problem text) LANGUAGE sql STABLE
SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT x.seq, x.problem FROM (
    SELECT a.seq, CASE
      WHEN a.seq <> row_number() OVER w THEN 'An entry before this one is missing'
      WHEN a.prev_hash <> coalesce(lag(a.hash) OVER w, repeat('0', 64)) THEN 'Does not follow from the previous entry'
      WHEN a.hash <> audit_hash(a) THEN 'Entry was changed after it was written'
    END AS problem
    FROM audit_log a WINDOW w AS (ORDER BY a.seq)
  ) x WHERE x.problem IS NOT NULL ORDER BY x.seq LIMIT 1
$$;

-- The latest entry. Copies kept outside the database reveal a rewritten or shortened log.
CREATE FUNCTION audit_checkpoint() RETURNS TABLE (seq bigint, hash text) LANGUAGE sql STABLE
SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.seq, a.hash FROM audit_log a WHERE app_role() IN ('admin', 'system') ORDER BY a.seq DESC LIMIT 1
$$;

-- ---------------------------------------------------------------- rights of the web app
-- (role dt_app is created by migrate.js)
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, dt_app;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dt_app;
GRANT SELECT ON departments, users, categories, settings, status_transitions, complaints, complaint_photos,
                complaint_links, escalations, notifications, audit_log TO dt_app;
GRANT INSERT ON users, complaint_photos, complaint_links, escalations, notifications TO dt_app;
GRANT INSERT (student_id, category_id, title, description, location) ON complaints TO dt_app;
GRANT UPDATE (admin_status, verification, assigned_to) ON complaints TO dt_app;
GRANT UPDATE (active) ON users TO dt_app;
GRANT UPDATE (verify_minutes, escalate_minutes) ON settings TO dt_app;
GRANT UPDATE (read_at) ON notifications TO dt_app;
-- No UPDATE, DELETE, INSERT or TRUNCATE on audit_log, and write_audit cannot be called directly.
GRANT EXECUTE ON FUNCTION app_actor_id(), app_role(), app_reason(), rule_error(text),
  add_note(int, text), audit_first_broken(), audit_checkpoint() TO dt_app;

-- ---------------------------------------------------------------- row level security
CREATE FUNCTION app_department() RETURNS int LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$ SELECT id FROM departments WHERE supervisor_id = app_actor_id() $$;
REVOKE EXECUTE ON FUNCTION app_department() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_department() TO dt_app;

ALTER TABLE complaints       ENABLE ROW LEVEL SECURITY;
ALTER TABLE complaint_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE complaint_links  ENABLE ROW LEVEL SECURITY;
ALTER TABLE escalations      ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications    ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log        ENABLE ROW LEVEL SECURITY;

-- Students see their own, staff see assigned ones, supervisors see their department, admins see all.
CREATE POLICY see_complaints ON complaints FOR SELECT TO dt_app USING (
  CASE app_role()
    WHEN 'admin'   THEN true
    WHEN 'system'  THEN true
    WHEN 'student' THEN student_id = app_actor_id()
    WHEN 'staff'   THEN assigned_to = app_actor_id() OR department_id = app_department()
    ELSE false
  END);
CREATE POLICY add_complaints ON complaints FOR INSERT TO dt_app
  WITH CHECK (app_role() = 'student' AND student_id = app_actor_id());
CREATE POLICY change_complaints ON complaints FOR UPDATE TO dt_app USING (
  app_role() IN ('admin', 'system') OR student_id = app_actor_id() OR assigned_to = app_actor_id());

-- These follow the complaint: if you cannot see it, you cannot see its details.
CREATE POLICY see_photos ON complaint_photos FOR SELECT TO dt_app
  USING (EXISTS (SELECT 1 FROM complaints c WHERE c.id = complaint_id));
CREATE POLICY add_photos ON complaint_photos FOR INSERT TO dt_app
  WITH CHECK (EXISTS (SELECT 1 FROM complaints c WHERE c.id = complaint_id AND c.student_id = app_actor_id()));
CREATE POLICY see_links ON complaint_links FOR SELECT TO dt_app
  USING (EXISTS (SELECT 1 FROM complaints c WHERE c.id = complaint_id)
     AND EXISTS (SELECT 1 FROM complaints c WHERE c.id = related_id));
CREATE POLICY add_links ON complaint_links FOR INSERT TO dt_app
  WITH CHECK (linked_by = app_actor_id() AND app_role() IN ('admin', 'student')
     AND EXISTS (SELECT 1 FROM complaints c WHERE c.id = complaint_id)
     AND EXISTS (SELECT 1 FROM complaints c WHERE c.id = related_id));
CREATE POLICY see_escalations ON escalations FOR SELECT TO dt_app
  USING (EXISTS (SELECT 1 FROM complaints c WHERE c.id = complaint_id));
CREATE POLICY add_escalations ON escalations FOR INSERT TO dt_app WITH CHECK (app_role() = 'system');
CREATE POLICY see_notifications ON notifications FOR SELECT TO dt_app USING (user_id = app_actor_id());
CREATE POLICY add_notifications ON notifications FOR INSERT TO dt_app WITH CHECK (app_role() IS NOT NULL);
CREATE POLICY read_notifications ON notifications FOR UPDATE TO dt_app USING (user_id = app_actor_id());
CREATE POLICY see_audit ON audit_log FOR SELECT TO dt_app
  USING (app_role() = 'admin' OR EXISTS (SELECT 1 FROM complaints c WHERE c.id = complaint_id));
