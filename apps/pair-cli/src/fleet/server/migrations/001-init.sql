CREATE TABLE runners (
  runner_id text PRIMARY KEY,
  credential_hash text NOT NULL UNIQUE,
  revoked_at timestamptz,
  acked_seq bigint NOT NULL DEFAULT 0
);

CREATE TABLE events (
  source text NOT NULL,
  id text NOT NULL,
  runner_id text NOT NULL REFERENCES runners,
  seq bigint NOT NULL,
  repo text NOT NULL,
  run_id text NOT NULL,
  instance_id text NOT NULL,
  received_at timestamptz NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (source, id)
);
CREATE INDEX events_runner_seq ON events (runner_id, seq);
CREATE INDEX events_received_at ON events (received_at);

CREATE TABLE runs (
  runner_id text NOT NULL REFERENCES runners,
  repo text NOT NULL,
  run_id text NOT NULL,
  instance_id text NOT NULL,
  seq bigint NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (runner_id, repo, run_id)
);
CREATE INDEX runs_repo ON runs (repo);

CREATE TABLE steps (
  runner_id text NOT NULL,
  repo text NOT NULL,
  run_id text NOT NULL,
  step text NOT NULL,
  instance_id text NOT NULL,
  seq bigint NOT NULL,
  position integer NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (runner_id, repo, run_id, step),
  FOREIGN KEY (runner_id, repo, run_id) REFERENCES runs ON DELETE CASCADE
);

CREATE TABLE presence (
  runner_id text PRIMARY KEY REFERENCES runners,
  doc jsonb NOT NULL
);

-- One row per discarded event: a resend is counted once and its sequence still moves the cursor.
CREATE TABLE rejected_types (
  runner_id text NOT NULL REFERENCES runners,
  seq bigint NOT NULL,
  type text NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (runner_id, seq)
);
CREATE INDEX rejected_types_received_at ON rejected_types (received_at);
