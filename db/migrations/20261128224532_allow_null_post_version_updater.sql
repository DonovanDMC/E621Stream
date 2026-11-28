-- migrate:up
-- some old versions don't have an updater
ALTER TABLE post_version_index ALTER COLUMN updater_id DROP NOT NULL;

-- migrate:down
DELETE FROM post_version_index WHERE updater_id IS NULL;
ALTER TABLE post_version_index ALTER COLUMN updater_id SET NOT NULL;
