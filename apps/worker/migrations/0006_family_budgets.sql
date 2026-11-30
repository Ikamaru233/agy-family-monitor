-- Keep revisions and invocation reservations separate from the append-only usage evidence.
CREATE TABLE budget_rules (
  revision INTEGER PRIMARY KEY AUTOINCREMENT, bucket TEXT NOT NULL,
  created_ms INTEGER NOT NULL, starts_ms INTEGER NOT NULL, actor TEXT NOT NULL REFERENCES members(id),
  rule TEXT NOT NULL, shares TEXT NOT NULL
);
CREATE INDEX budget_rules_active ON budget_rules(bucket,starts_ms DESC,revision DESC);
CREATE TABLE budget_calls (
  device_id TEXT NOT NULL REFERENCES devices(id), request_key TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id), family TEXT NOT NULL, session_key TEXT NOT NULL,
  first_step INTEGER NOT NULL, created_ms INTEGER NOT NULL, finished_ms INTEGER, settled INTEGER NOT NULL DEFAULT 0,
  short_hold INTEGER NOT NULL, week_hold INTEGER NOT NULL, warning INTEGER NOT NULL,
  PRIMARY KEY(device_id,request_key)
);
CREATE INDEX budget_calls_window ON budget_calls(member_id,family,created_ms);
CREATE INDEX budget_calls_session ON budget_calls(device_id,session_key,first_step);
CREATE INDEX usage_session_step ON usage_events(device_id,session_key,step_index);
ALTER TABLE devices ADD COLUMN hook_state TEXT;
ALTER TABLE devices ADD COLUMN hook_report_ms INTEGER;
ALTER TABLE devices ADD COLUMN last_hook_at_ms INTEGER;
