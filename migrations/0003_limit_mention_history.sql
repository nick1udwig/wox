ALTER TABLE app_settings
ADD COLUMN limit_mention_history_to_one_month INTEGER NOT NULL DEFAULT 1
CHECK (limit_mention_history_to_one_month IN (0, 1));
