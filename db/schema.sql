-- 에이전트 운용 DB 스키마 v1 (SQLite)
-- 골격은 Evoroute(src/db/schema.ts), decisions·feedback은 신설.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS missions (
  id            TEXT PRIMARY KEY,
  title         TEXT,
  inputs_json   TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
                 ('queued','running','waiting_input','succeeded','failed','canceled')),
  end_reason    TEXT,
  source        TEXT NOT NULL DEFAULT 'chat',   -- chat / space / slack
  space_agenda_id INTEGER,                      -- 공간 안건 ID (표시 연동용)
  slack_channel TEXT, slack_thread_ts TEXT, requested_by TEXT,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS missions_by_status ON missions(status, created_at DESC);

CREATE TABLE IF NOT EXISTS step_runs (
  mission_id    TEXT NOT NULL REFERENCES missions(id),
  step_id       TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'work',
  depends_on    TEXT NOT NULL DEFAULT '[]',     -- JSON 배열
  depth         INTEGER NOT NULL DEFAULT 0,
  agent         TEXT,                            -- 담당 에이전트
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
                 ('pending','ready','running','verifying','waiting_input',
                  'succeeded','failed','skipped','upstream_failed')),
  attempts_used INTEGER NOT NULL DEFAULT 0,
  final_attempt_id TEXT,
  title         TEXT,
  criteria_passed INTEGER NOT NULL DEFAULT 0,
  criteria_total  INTEGER NOT NULL DEFAULT 0,
  result_path   TEXT,
  note          TEXT,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  output_summary TEXT,
  started_at INTEGER, finished_at INTEGER,
  PRIMARY KEY (mission_id, step_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  id            TEXT PRIMARY KEY,
  mission_id    TEXT NOT NULL,
  step_id       TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  agent         TEXT NOT NULL,
  model         TEXT,
  reason        TEXT NOT NULL DEFAULT 'initial',
  status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN
                 ('running','succeeded','failed','lost')),
  fail_class    TEXT,
  handoff_md    TEXT,
  started_at INTEGER, finished_at INTEGER,
  FOREIGN KEY (mission_id, step_id) REFERENCES step_runs(mission_id, step_id),
  UNIQUE (mission_id, step_id, seq)
);

CREATE TABLE IF NOT EXISTS artifacts (
  id            TEXT PRIMARY KEY,
  mission_id    TEXT NOT NULL REFERENCES missions(id),
  node_id       TEXT,
  author        TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'draft',   -- draft / final / report / prompt / data
  version       INTEGER NOT NULL DEFAULT 1,
  supersedes_id TEXT REFERENCES artifacts(id),
  location_type TEXT NOT NULL CHECK (location_type IN ('local','drive','git')),
  location      TEXT NOT NULL,
  sha256        TEXT,
  summary       TEXT,
  inline_text   TEXT,
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft','final','superseded')),
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS artifacts_by_mission ON artifacts(mission_id, created_at);

CREATE TABLE IF NOT EXISTS decisions (
  id            TEXT PRIMARY KEY,
  mission_id    TEXT REFERENCES missions(id),    -- NULL이면 전역 결정
  kind          TEXT NOT NULL CHECK (kind IN ('include','exclude','direction','approval')),
  statement     TEXT NOT NULL,
  rationale     TEXT,
  decided_by    TEXT NOT NULL,
  decided_by_type TEXT NOT NULL CHECK (decided_by_type IN ('human','agent')),
  status        TEXT NOT NULL DEFAULT 'proposed'
                CHECK (status IN ('proposed','active','superseded','rejected')),
  supersedes_id TEXT REFERENCES decisions(id),
  source        TEXT,                            -- slack:<ts> / space:<id> / chat
  created_at    INTEGER NOT NULL,
  decided_at    INTEGER
);
CREATE INDEX IF NOT EXISTS decisions_active ON decisions(status, mission_id);

CREATE TABLE IF NOT EXISTS feedback (
  id            TEXT PRIMARY KEY,
  target_type   TEXT NOT NULL CHECK (target_type IN ('artifact','mission','decision')),
  target_id     TEXT NOT NULL,
  author        TEXT NOT NULL,
  purpose       TEXT NOT NULL DEFAULT 'share'
                CHECK (purpose IN ('share','review','apply')),
  category      TEXT CHECK (category IN ('fact','format','tone','strategy','other')),
  body          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open','applied','rejected','acknowledged')),
  applied_artifact_id TEXT REFERENCES artifacts(id),
  decision_id   TEXT REFERENCES decisions(id),
  source        TEXT,
  created_at    INTEGER NOT NULL,
  resolved_at   INTEGER
);
CREATE INDEX IF NOT EXISTS feedback_by_target ON feedback(target_type, target_id, status);

CREATE TABLE IF NOT EXISTS verifications (
  attempt_id    TEXT NOT NULL REFERENCES attempts(id),
  idx           INTEGER NOT NULL,
  type          TEXT NOT NULL,
  verdict       TEXT NOT NULL CHECK (verdict IN ('pass','fail','error','skipped')),
  evidence      TEXT,
  judge_attempt_id TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (attempt_id, idx)
);

CREATE TABLE IF NOT EXISTS interactions (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('approve','choice','form')),
  status        TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open','answered','expired','canceled')),
  target_kind   TEXT NOT NULL,
  target_id     TEXT NOT NULL,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  answer_json   TEXT,
  slack_channel TEXT,
  slack_ts      TEXT,
  decided_by    TEXT,
  decided_at    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  at            INTEGER NOT NULL,
  mission_id    TEXT, step_id TEXT, attempt_id TEXT,
  type          TEXT NOT NULL,
  source        TEXT NOT NULL,
  data_json     TEXT
);
CREATE INDEX IF NOT EXISTS events_by_mission ON events(mission_id, seq);

CREATE TABLE IF NOT EXISTS ingress_dedupe (
  source      TEXT NOT NULL,                     -- slack / space
  source_id   TEXT NOT NULL,
  mission_id  TEXT,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (source, source_id)
);
