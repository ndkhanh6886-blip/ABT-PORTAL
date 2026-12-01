-- Add participant_names (supporting production staff assigned by team lead) on kit.production_order
ALTER TABLE kit.production_order
  ADD COLUMN IF NOT EXISTS participant_names jsonb NOT NULL DEFAULT '[]'::jsonb;
