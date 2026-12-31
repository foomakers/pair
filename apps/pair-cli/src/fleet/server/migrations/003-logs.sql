CREATE TABLE log_cache (
  runner_id text NOT NULL,
  repo text NOT NULL,
  run_id text NOT NULL,
  instance_id text NOT NULL,
  step text NOT NULL,
  attempt bigint NOT NULL,
  round bigint NOT NULL,
  capture_id text NOT NULL,
  next_offset bigint NOT NULL,
  seq bigint NOT NULL,
  complete boolean NOT NULL,
  acquired_at timestamptz NOT NULL,
  text text NOT NULL,
  PRIMARY KEY (runner_id, repo, run_id, instance_id, step, attempt, round),
  FOREIGN KEY (runner_id, repo, run_id) REFERENCES runs ON DELETE CASCADE
);
CREATE INDEX log_cache_acquired_at ON log_cache (acquired_at);

CREATE TABLE log_requests (
  id uuid PRIMARY KEY,
  runner_id text NOT NULL,
  repo text NOT NULL,
  run_id text NOT NULL,
  instance_id text NOT NULL,
  step text NOT NULL,
  attempt bigint NOT NULL,
  round bigint NOT NULL,
  claimed boolean NOT NULL DEFAULT false,
  unavailable text,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '9 seconds'),
  UNIQUE (runner_id, repo, run_id, instance_id, step, attempt, round),
  FOREIGN KEY (runner_id, repo, run_id) REFERENCES runs ON DELETE CASCADE
);
CREATE INDEX log_requests_expiry ON log_requests (expires_at);
