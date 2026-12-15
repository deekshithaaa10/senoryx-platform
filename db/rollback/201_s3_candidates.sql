-- Undoes db/migrations/201_s3_candidates.sql. Run by hand, with the app stopped.
-- It can't live in db/migrations: the app runs every .sql file there.
-- Rounded scores, lower-cased ATS sources and unset extra primary flags stay as they are.
BEGIN;

DROP INDEX idx_candidates_tenant_newest;
DROP INDEX idx_applications_candidate;
DROP INDEX idx_applications_job;

-- The company rules as 001 wrote them.
DROP POLICY tenant_isolation_candidates ON candidates;
CREATE POLICY tenant_isolation_candidates ON candidates USING (app_is_superadmin() OR tenant_id = app_current_tenant_id());
DROP POLICY tenant_isolation_applications ON applications;
CREATE POLICY tenant_isolation_applications ON applications USING (app_is_superadmin() OR tenant_id = app_current_tenant_id());

-- redact_candidate as 003 left it: merge logs that name the kept candidate are deleted.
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
    DELETE FROM candidate_merge_logs WHERE primary_candidate_id = p_candidate;
    UPDATE candidate_import_rows SET raw_payload_json = '[]' WHERE candidate_id = p_candidate;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

ALTER TABLE applications DROP CONSTRAINT ck_applications_whole_score;
ALTER TABLE applications DROP COLUMN ai_match_status, DROP COLUMN version;

DROP INDEX idx_candidate_documents_expiry;
DROP INDEX uq_candidate_documents_primary;
ALTER TABLE candidate_documents DROP COLUMN parse_status;

DROP INDEX uq_candidates_tenant_email;
DROP INDEX uq_candidates_tenant_phone;
DROP INDEX uq_candidates_tenant_ats_ref;
CREATE UNIQUE INDEX uq_candidates_tenant_email ON candidates (tenant_id, email) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX uq_candidates_tenant_phone ON candidates (tenant_id, phone_e164) WHERE phone_e164 IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX uq_candidates_tenant_ats_ref ON candidates (tenant_id, ats_source, external_ats_ref)
    WHERE external_ats_ref IS NOT NULL AND deleted_at IS NULL;
ALTER TABLE candidates DROP CONSTRAINT ck_candidates_phone, DROP CONSTRAINT ck_candidates_ats_source, DROP CONSTRAINT ck_candidates_ats_ref;

-- The aliases go: later matches on a merged candidate's old email or phone no longer find the kept one.
DROP TABLE candidate_aliases;

DELETE FROM schema_migrations WHERE name = '201_s3_candidates.sql';

COMMIT;
