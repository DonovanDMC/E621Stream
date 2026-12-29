-- migrate:up
-- every request made to e621, kept for a month
CREATE TABLE e621_requests (
    id BIGSERIAL PRIMARY KEY,
    -- when it finished
    at TIMESTAMPTZ NOT NULL,
    service TEXT NOT NULL,
    route TEXT NOT NULL,
    method TEXT NOT NULL,
    -- without ids or the query
    endpoint TEXT NOT NULL,
    -- 408 when it took too long, 0 when we couldn't connect
    status SMALLINT NOT NULL,
    -- e621 said it's in maintenance, always a 503
    maintenance BOOLEAN NOT NULL DEFAULT FALSE,
    -- whether it says anything about e621 as a whole, rather than the request or our account
    counted BOOLEAN NOT NULL,
    ms INTEGER NOT NULL
);
CREATE INDEX e621_requests_at ON e621_requests (at);

-- kept forever, endpoint is null for all of them together
CREATE TABLE e621_request_hours (
    hour TIMESTAMPTZ NOT NULL,
    endpoint TEXT,
    requests INTEGER NOT NULL,
    failed INTEGER NOT NULL,
    p50 INTEGER NOT NULL,
    p90 INTEGER NOT NULL,
    p99 INTEGER NOT NULL,
    max INTEGER NOT NULL,
    UNIQUE NULLS NOT DISTINCT (hour, endpoint)
);

-- counted requests in a row with the same status, kept forever. the last one is still going
CREATE TABLE e621_status_runs (
    id BIGSERIAL PRIMARY KEY,
    status SMALLINT NOT NULL,
    maintenance BOOLEAN NOT NULL,
    -- what the first request was for
    endpoint TEXT NOT NULL,
    checks INTEGER NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    last_request_id BIGINT NOT NULL
);

-- migrate:down
DROP TABLE e621_status_runs;
DROP TABLE e621_request_hours;
DROP TABLE e621_requests;
