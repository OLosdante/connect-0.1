CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT NOT NULL,
    description TEXT NOT NULL,
    work_type TEXT NOT NULL CHECK (work_type IN ('Remote', 'Hybrid', 'Onsite', 'Internship', 'Contract')),
    apply_url TEXT,
    published INTEGER NOT NULL CHECK (published IN (0, 1)),
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS jobs_published_created_at
ON jobs (published, created_at DESC);
