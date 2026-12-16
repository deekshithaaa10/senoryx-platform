-- ============================================================================
-- MIGRATION 201: S3 candidates and applications (Suhas)
--  1. Old emails and phones of merged candidates, so later matches find the kept one
--  2. Clean phones, lower-case ATS sources, and erased people never block a new profile
--  3. A resume's reading status, and one primary resume per candidate
--  4. Stage moves carry a version, and the match score says where it came from
--  5. Erasure keeps merge logs with an empty snapshot (redact_candidate, with Deekshitha)
--  6. Indexes for the candidate list and search
-- Undo with db/rollback/201_s3_candidates.sql
-- ============================================================================
BEGIN;

-- ---- 1. Aliases --------------------------------------------------------------------------------
CREATE TABLE candidate_aliases (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    candidate_id  UUID NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
    value         TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, kind, value)
);
CREATE INDEX idx_candidate_aliases_candidate ON candidate_aliases (candidate_id);
ALTER TABLE candidate_aliases ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_candidate_aliases ON candidate_aliases
    USING (app_is_superadmin() OR tenant_id = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON candidate_aliases TO senoryx_app;

-- ---- 2. Candidates -----------------------------------------------------------------------------
UPDATE candidates SET ats_source = lower(ats_source) WHERE ats_source <> lower(ats_source);
ALTER TABLE candidates
    ADD CONSTRAINT ck_candidates_phone CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
    ADD CONSTRAINT ck_candidates_ats_source CHECK (ats_source = lower(ats_source)),
    ADD CONSTRAINT ck_candidates_ats_ref CHECK (external_ats_ref IS NULL OR ats_source IS NOT NULL);

DROP INDEX uq_candidates_tenant_email;
DROP INDEX uq_candidates_tenant_phone;
DROP INDEX uq_candidates_tenant_ats_ref;
CREATE UNIQUE INDEX uq_candidates_tenant_email
    ON candidates (tenant_id, email) WHERE deleted_at IS NULL AND erased_at IS NULL;
CREATE UNIQUE INDEX uq_candidates_tenant_phone
    ON candidates (tenant_id, phone_e164) WHERE phone_e164 IS NOT NULL AND deleted_at IS NULL AND erased_at IS NULL;
CREATE UNIQUE INDEX uq_candidates_tenant_ats_ref
    ON candidates (tenant_id, ats_source, external_ats_ref)
    WHERE external_ats_ref IS NOT NULL AND deleted_at IS NULL AND erased_at IS NULL;

-- ---- 3. Resumes --------------------------------------------------------------------------------
ALTER TABLE candidate_documents ADD COLUMN parse_status TEXT NOT NULL DEFAULT 'pending'
    CONSTRAINT ck_candidate_documents_parse CHECK (parse_status IN ('pending', 'completed', 'failed'));
UPDATE candidate_documents SET parse_status = 'completed';
-- Earlier merges could leave two primary resumes; the newest stays primary.
UPDATE candidate_documents d SET is_primary = FALSE
 WHERE is_primary AND doc_type = 'resume'
   AND EXISTS (SELECT 1 FROM candidate_documents n WHERE n.candidate_id = d.candidate_id AND n.is_primary AND n.doc_type = 'resume'
                  AND (n.created_at, n.id) > (d.created_at, d.id));
CREATE UNIQUE INDEX uq_candidate_documents_primary ON candidate_documents (candidate_id) WHERE is_primary AND doc_type = 'resume';
CREATE INDEX idx_candidate_documents_expiry ON candidate_documents (expires_at);

-- ---- 4. Applications ---------------------------------------------------------------------------
ALTER TABLE applications ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CONSTRAINT ck_applications_version CHECK (version >= 1);
-- 'rules' as the default keeps rows that other code inserts without it readable: a rules score, or "Not scored".
ALTER TABLE applications ADD COLUMN ai_match_status TEXT NOT NULL DEFAULT 'rules'
    CONSTRAINT ck_applications_match_status CHECK (ai_match_status IN ('none', 'rules', 'pending', 'ai'));
UPDATE applications SET ai_match_status = 'none' WHERE ai_match_score IS NULL;
UPDATE applications SET ai_match_score = round(ai_match_score) WHERE ai_match_score <> round(ai_match_score);
ALTER TABLE applications ADD CONSTRAINT ck_applications_whole_score CHECK (ai_match_score = round(ai_match_score));

-- ---- 5. Erasure keeps merge logs ---------------------------------------------------------------
-- As in 003, with one change: merge logs that name the candidate keep their row and lose the snapshot (S3 BR-7).
CREATE OR REPLACE FUNCTION redact_candidate(p_candidate UUID, p_name TEXT, p_email TEXT, p_phone TEXT) RETURNS VOID AS $$
DECLARE t UUID := (SELECT tenant_id FROM candidates WHERE id = p_candidate);
        ids UUID[];
BEGIN
    IF t IS NULL OR NOT (app_is_superadmin() OR t = app_current_tenant_id()) THEN RAISE EXCEPTION 'not allowed'; END IF;
    SELECT array_agg(x) INTO ids FROM (SELECT p_candidate AS x UNION SELECT id FROM interviews WHERE candidate_id = p_candidate
        UNION SELECT id FROM scorecards WHERE candidate_id = p_candidate UNION SELECT id FROM work_queue_tasks WHERE candidate_id = p_candidate) s;
    PERFORM set_config('app.redacting', 'on', true);
    UPDATE entity_audit_logs SET summary_text = replace(replace(summary_text, p_name, 'Erased candidate'), p_email, '[erased]'),
        actor_name = replace(actor_name, p_name, 'Erased candidate'), before_json = NULL, after_json = NULL, diff_json = NULL, ip_address = NULL
        WHERE tenant_id = t AND entity_id = ANY(ids);
    UPDATE consent_records SET ip_address = NULL, user_agent = NULL WHERE tenant_id = t AND subject_id = p_candidate;
    PERFORM set_config('app.redacting', '', true);
    UPDATE work_queue_tasks SET title = replace(title, p_name, 'Erased candidate'), detail = replace(replace(detail, p_name, 'Erased candidate'), p_email, '[erased]') WHERE candidate_id = p_candidate;
    DELETE FROM alerts WHERE tenant_id = t AND (entity_id = ANY(ids) OR detail LIKE '%' || p_name || '%' OR title LIKE '%' || p_name || '%');
    DELETE FROM local_messages WHERE tenant_id = t AND (recipient IN (p_email, p_phone) OR body LIKE '%' || p_name || '%');
    DELETE FROM notification_deliveries WHERE tenant_id = t AND recipient_address IN (p_email, p_phone);
    DELETE FROM outbox_events WHERE tenant_id = t AND (aggregate_id = ANY(ids) OR payload_json::text LIKE '%' || p_email || '%' OR payload_json::text LIKE '%' || p_name || '%');
    DELETE FROM background_jobs WHERE tenant_id = t AND (payload_json::text LIKE '%' || p_email || '%' OR payload_json::text LIKE '%' || p_name || '%');
    DELETE FROM ats_webhook_deliveries WHERE tenant_id = t AND payload_json::text LIKE '%' || p_candidate || '%';
    UPDATE candidate_merge_logs SET merged_snapshot_json = '{}' WHERE tenant_id = t AND (primary_candidate_id = p_candidate OR merged_candidate_id = p_candidate);
    UPDATE candidate_import_rows SET raw_payload_json = '[]' WHERE candidate_id = p_candidate;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- ---- 6. Lists and search -----------------------------------------------------------------------
CREATE INDEX idx_candidates_tenant_newest ON candidates (tenant_id, created_at DESC, id) WHERE deleted_at IS NULL AND erased_at IS NULL;
CREATE INDEX idx_applications_candidate ON applications (candidate_id);
CREATE INDEX idx_applications_job ON applications (tenant_id, job_id);

-- The same company rule as 001, with the company read once per query instead of once per row.
-- A search reads every candidate of the company, and the rule's two current_setting() calls on each of 50,000 rows
-- took most of the 250 ms that NFR-1 allows. Who may see a row is unchanged.
DROP POLICY tenant_isolation_candidates ON candidates;
CREATE POLICY tenant_isolation_candidates ON candidates USING ((SELECT app_is_superadmin()) OR tenant_id = (SELECT app_current_tenant_id()));
DROP POLICY tenant_isolation_applications ON applications;
CREATE POLICY tenant_isolation_applications ON applications USING ((SELECT app_is_superadmin()) OR tenant_id = (SELECT app_current_tenant_id()));

COMMIT;
