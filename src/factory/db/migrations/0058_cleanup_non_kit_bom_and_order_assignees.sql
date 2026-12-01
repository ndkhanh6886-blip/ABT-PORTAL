-- Clean up legacy non-Kit / non-QA staff assignments imported from historical Excel BOMs
-- (e.g. SX15 / NV-ABT-014 Sơn Minh Tình [Kinh Doanh], SX14 / NV-ABT-081 Sơn Minh Nghĩa [Kho],
--  SX03 / NV-ABT-051 Mai Hoàng Khánh Chi [R&D]).
-- Only clears BOM defaults and uncompleted orders / pending steps so completed EBR audit records remain intact.

UPDATE kit.bom
   SET responsible_person_name = NULL,
       updated_at = now()
 WHERE responsible_person_name IS NOT NULL
   AND (
     responsible_person_name ~* '(Sơn\s+Minh\s+Tình|Son\s+Minh\s+Tinh|NV-ABT-014|\mSX15\M)'
     OR responsible_person_name ~* '(Sơn\s+Minh\s+Nghĩa|Son\s+Minh\s+Nghia|NV-ABT-081|\mSX14\M)'
     OR responsible_person_name ~* '(Mai\s+Hoàng\s+Khánh\s+Chi|Mai\s+Hoang\s+Khanh\s+Chi|NV-ABT-051|\mSX03\M)'
   );

UPDATE kit.bom
   SET qc_assignee_name = NULL,
       updated_at = now()
 WHERE qc_assignee_name IS NOT NULL
   AND (
     qc_assignee_name ~* '(Sơn\s+Minh\s+Tình|Son\s+Minh\s+Tinh|NV-ABT-014|\mSX15\M)'
     OR qc_assignee_name ~* '(Sơn\s+Minh\s+Nghĩa|Son\s+Minh\s+Nghia|NV-ABT-081|\mSX14\M)'
     OR qc_assignee_name ~* '(Mai\s+Hoàng\s+Khánh\s+Chi|Mai\s+Hoang\s+Khanh\s+Chi|NV-ABT-051|\mSX03\M)'
   );

UPDATE kit.production_order
   SET team_lead_name = NULL,
       updated_at = now()
 WHERE status NOT IN ('COMPLETED')
   AND team_lead_name IS NOT NULL
   AND (
     team_lead_name ~* '(Sơn\s+Minh\s+Tình|Son\s+Minh\s+Tinh|NV-ABT-014|\mSX15\M)'
     OR team_lead_name ~* '(Sơn\s+Minh\s+Nghĩa|Son\s+Minh\s+Nghia|NV-ABT-081|\mSX14\M)'
     OR team_lead_name ~* '(Mai\s+Hoàng\s+Khánh\s+Chi|Mai\s+Hoang\s+Khanh\s+Chi|NV-ABT-051|\mSX03\M)'
   );

UPDATE kit.production_order
   SET qa_assignee_name = NULL,
       qa_assigned_at = NULL,
       updated_at = now()
 WHERE status NOT IN ('COMPLETED')
   AND qa_assignee_name IS NOT NULL
   AND (
     qa_assignee_name ~* '(Sơn\s+Minh\s+Tình|Son\s+Minh\s+Tinh|NV-ABT-014|\mSX15\M)'
     OR qa_assignee_name ~* '(Sơn\s+Minh\s+Nghĩa|Son\s+Minh\s+Nghia|NV-ABT-081|\mSX14\M)'
     OR qa_assignee_name ~* '(Mai\s+Hoàng\s+Khánh\s+Chi|Mai\s+Hoang\s+Khanh\s+Chi|NV-ABT-051|\mSX03\M)'
   );

UPDATE kit.production_step s
   SET assigned_to_name = NULL,
       updated_at = now()
  FROM kit.production_order o
 WHERE s.order_id = o.id
   AND o.status NOT IN ('COMPLETED')
   AND s.status = 'PENDING'
   AND s.assigned_to_name IS NOT NULL
   AND (
     s.assigned_to_name ~* '(Sơn\s+Minh\s+Tình|Son\s+Minh\s+Tinh|NV-ABT-014|\mSX15\M)'
     OR s.assigned_to_name ~* '(Sơn\s+Minh\s+Nghĩa|Son\s+Minh\s+Nghia|NV-ABT-081|\mSX14\M)'
     OR s.assigned_to_name ~* '(Mai\s+Hoàng\s+Khánh\s+Chi|Mai\s+Hoang\s+Khanh\s+Chi|NV-ABT-051|\mSX03\M)'
   );

UPDATE kit.production_step s
   SET qa_assignee_name = NULL,
       updated_at = now()
  FROM kit.production_order o
 WHERE s.order_id = o.id
   AND o.status NOT IN ('COMPLETED')
   AND s.status = 'PENDING'
   AND s.qa_assignee_name IS NOT NULL
   AND (
     s.qa_assignee_name ~* '(Sơn\s+Minh\s+Tình|Son\s+Minh\s+Tinh|NV-ABT-014|\mSX15\M)'
     OR s.qa_assignee_name ~* '(Sơn\s+Minh\s+Nghĩa|Son\s+Minh\s+Nghia|NV-ABT-081|\mSX14\M)'
     OR s.qa_assignee_name ~* '(Mai\s+Hoàng\s+Khánh\s+Chi|Mai\s+Hoang\s+Khanh\s+Chi|NV-ABT-051|\mSX03\M)'
   );
