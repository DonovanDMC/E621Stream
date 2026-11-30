-- migrate:up
-- things worth knowing about, like feeds failing or falling behind. ended_at is null while it's still going on,
-- and completed_at is when it was dealt with
CREATE TYPE status_level AS ENUM ('info', 'warning', 'error');
CREATE TABLE status_entries (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    source TEXT,
    level status_level NOT NULL,
    message TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}',
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    completed_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX status_entries_started_at ON status_entries (started_at DESC);
CREATE INDEX status_entries_incomplete ON status_entries (started_at DESC) WHERE completed_at IS NULL;
-- finding a source's open one
CREATE INDEX status_entries_open ON status_entries (kind, source) WHERE ended_at IS NULL;

-- migrate:down
DROP TABLE status_entries;
DROP TYPE status_level;
