-- Account-wide daily counters; no child voice or text is retained here.
CREATE TABLE IF NOT EXISTS care_free_animal_usage (
  account_id text NOT NULL,
  usage_day date NOT NULL,
  action text NOT NULL CHECK (action IN ('evaluation', 'tts', 'upload', 'recording')),
  used integer NOT NULL CHECK (used > 0),
  PRIMARY KEY (account_id, usage_day, action)
);
