-- migrate:up
-- entries are hidden rather than deleted, so what was logged can always be looked back at.
-- added_by is set on ones an admin added by hand, and merged_by on ones an admin made by merging others
ALTER TABLE status_entries
    ADD COLUMN added_by TEXT,
    ADD COLUMN merged_by TEXT,
    ADD COLUMN hidden_at TIMESTAMPTZ,
    ADD COLUMN hidden_by TEXT,
    -- the entry it was merged into, when that's why it's hidden
    ADD COLUMN merged_into BIGINT;

-- migrate:down
ALTER TABLE status_entries
    DROP COLUMN added_by,
    DROP COLUMN merged_by,
    DROP COLUMN hidden_at,
    DROP COLUMN hidden_by,
    DROP COLUMN merged_into;
