-- ============================================================
-- Knite — Team Board (internal Jira-style task board)
-- Loaded on empty DBs; long-running instances get the same via
-- the idempotent startup migration in server.js.
-- ============================================================

CREATE SEQUENCE IF NOT EXISTS board_task_seq;

CREATE TABLE IF NOT EXISTS board_tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key         TEXT UNIQUE NOT NULL,              -- TASK-1, TASK-2 …
  title       TEXT NOT NULL,
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'todo',      -- todo | in_progress | review | done
  priority    TEXT NOT NULL DEFAULT 'medium',    -- low | medium | high | urgent
  assignee    TEXT,                              -- Anmol | Sanchit | null
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS board_comments (
  id         BIGSERIAL PRIMARY KEY,
  task_id    UUID NOT NULL REFERENCES board_tasks(id) ON DELETE CASCADE,
  author     TEXT,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_board_tasks_status  ON board_tasks(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_board_comments_task ON board_comments(task_id, created_at);
