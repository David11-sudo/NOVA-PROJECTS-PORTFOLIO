CREATE TABLE IF NOT EXISTS assessment_sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','paid','failed','abandoned','reversed','amount_mismatch')),
  reference TEXT NOT NULL,
  authorization_url TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK (currency = 'NGN'),
  assessment_hash TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  verified_at TEXT
);

CREATE TABLE IF NOT EXISTS transaction_refs (
  reference TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES assessment_sessions(id)
);

CREATE INDEX IF NOT EXISTS idx_assessment_sessions_status ON assessment_sessions(status);
