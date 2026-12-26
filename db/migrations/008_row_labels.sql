-- For each table row in a section: its offset in sections.text → the row written out with its group and
-- column names. The text itself is unchanged, so quotes and gold labels still match it. NULL = not done yet.
ALTER TABLE sections ADD COLUMN row_labels JSONB;
