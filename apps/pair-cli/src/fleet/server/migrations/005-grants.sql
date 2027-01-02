ALTER TABLE users ADD COLUMN is_admin boolean NOT NULL DEFAULT false;
UPDATE users SET is_admin = true WHERE id = (SELECT min(id) FROM users);

CREATE TABLE grants (
  user_id bigint NOT NULL REFERENCES users,
  repo_key text NOT NULL,
  "grant" text NOT NULL CHECK ("grant" IN ('view', 'transcript', 'control', 'launch', 'approve')),
  PRIMARY KEY (user_id, repo_key, "grant")
);

CREATE TABLE grant_audit (
  actor bigint NOT NULL REFERENCES users,
  target bigint NOT NULL REFERENCES users,
  repo_key text,
  "grant" text NOT NULL CHECK ("grant" IN ('view', 'transcript', 'control', 'launch', 'approve', 'admin')),
  op text NOT NULL CHECK (op IN ('grant', 'revoke')),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (("grant" = 'admin') = (repo_key IS NULL))
);

CREATE FUNCTION prevent_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'grant_audit is append-only';
END;
$$;

CREATE TRIGGER grant_audit_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON grant_audit
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_change();
