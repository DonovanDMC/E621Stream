-- migrate:up
-- destroyed records are kept with when they were destroyed, instead of being deleted
ALTER TABLE snapshots ADD COLUMN destroyed_at timestamp with time zone;

-- migrate:down
DELETE FROM snapshots WHERE destroyed_at IS NOT NULL;
ALTER TABLE snapshots DROP COLUMN destroyed_at;
