DELETE FROM activity_events
WHERE post_id IS NOT NULL
  AND rowid NOT IN (
    SELECT min(rowid)
    FROM activity_events
    WHERE post_id IS NOT NULL
    GROUP BY post_id
  );

CREATE UNIQUE INDEX IF NOT EXISTS activity_events_post_id_idx
  ON activity_events (post_id)
  WHERE post_id IS NOT NULL;
