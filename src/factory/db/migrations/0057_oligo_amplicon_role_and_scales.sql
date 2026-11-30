-- Allow AMPLICON_LINEAR and AMPLICON_PLASMID in oligo.oligo_sequence.oligo_role check constraint,
-- allow PCR_GEL and PLASMID_DESALT in purification check constraints,
-- and ensure 250NMOL and 1000NMOL synthesis scales exist in oligo.scale.

INSERT INTO oligo.scale (code, label, synth_nmol, od_min, od_max, sort_order) VALUES
  ('25NMOL', '25 nmol', 25, NULL, NULL, 5),
  ('50NMOL', '50 nmol', 50, NULL, NULL, 8),
  ('100NMOL', '100 nmol', 100, NULL, NULL, 10),
  ('200NMOL', '200 nmol', 200, NULL, NULL, 20),
  ('250NMOL', '250 nmol', 250, NULL, NULL, 25),
  ('500NMOL', '500 nmol', 500, NULL, NULL, 30),
  ('1000NMOL', '1000 nmol', 1000, NULL, NULL, 38),
  ('1UMOL', '1 µmol', 1000, NULL, NULL, 40)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE oligo.oligo_sequence DROP CONSTRAINT IF EXISTS oligo_sequence_oligo_role_check;
ALTER TABLE oligo.oligo_sequence ADD CONSTRAINT oligo_sequence_oligo_role_check
  CHECK (oligo_role IN ('PRIMER', 'PROBE', 'POSITIVE_CONTROL', 'TEMPLATE', 'AMPLICON_LINEAR', 'AMPLICON_PLASMID', 'BLOCKER', 'OTHER'));

ALTER TABLE oligo.oligo_sequence DROP CONSTRAINT IF EXISTS oligo_sequence_purification_check;
ALTER TABLE oligo.oligo_sequence ADD CONSTRAINT oligo_sequence_purification_check
  CHECK (purification IN ('DESALT', 'OPC', 'HPLC', 'PAGE', 'PCR_GEL', 'PLASMID_DESALT'));

ALTER TABLE oligo.post_process DROP CONSTRAINT IF EXISTS post_process_purification_check;
ALTER TABLE oligo.post_process ADD CONSTRAINT post_process_purification_check
  CHECK (purification IN ('DESALT', 'OPC', 'HPLC', 'PAGE', 'PCR_GEL', 'PLASMID_DESALT'));
