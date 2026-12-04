-- ============================================================================
-- MIGRATION 003: what the running application needs on top of 001 and 002
--  1. An application role that row security applies to (the owner bypasses it)
--  2. Row security on the tenant tables 001 left out
--  3. Platform staff can receive login codes without belonging to a tenant
--  4. Delivery log links back to the job that sent it, and a local mailbox
-- ============================================================================
BEGIN;

ALTER TABLE otp_verifications ALTER COLUMN tenant_id DROP NOT NULL;
CREATE INDEX idx_otp_lookup ON otp_verifications (target_email, purpose, created_at DESC);

ALTER TABLE notification_deliveries ADD COLUMN subject TEXT;
ALTER TABLE notification_deliveries ADD COLUMN attempt_count SMALLINT NOT NULL DEFAULT 0;

-- Only the local stand-in for SES/Twilio writes here, so you can read what would have been sent.
CREATE TABLE local_messages (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    delivery_id   UUID REFERENCES notification_deliveries(id) ON DELETE CASCADE,
    channel       TEXT NOT NULL,
    recipient     TEXT NOT NULL,
    subject       TEXT,
    body          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_expert_payout_interview ON expert_payouts (interview_id) WHERE interview_id IS NOT NULL;
CREATE INDEX idx_bg_jobs_tenant ON background_jobs (tenant_id, created_at DESC);
CREATE INDEX idx_participants_token ON interview_participants (invite_token_hash);

DO $$
DECLARE tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'tenant_settings', 'consent_records', 'job_labels', 'job_label_links',
        'candidate_merge_logs', 'candidate_import_batches', 'candidate_import_rows',
        'interview_assignments', 'interview_reschedule_logs', 'interview_device_checks',
        'candidate_room_feedback', 'scorecard_criteria_ratings', 'job_scoreboard_configs',
        'subscriptions', 'credit_ledger', 'invoices_inr', 'ats_webhook_deliveries',
        'ai_provider_usage_logs', 'copilot_sessions', 'copilot_actions',
        'organization_memberships', 'outbox_events', 'local_messages'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format(
            'CREATE POLICY tenant_isolation_%I ON %I USING (app_is_superadmin() OR tenant_id = app_current_tenant_id());',
            tbl, tbl);
    END LOOP;

    -- Rows with no tenant are shared platform defaults: everyone reads them, only the platform writes them.
    FOREACH tbl IN ARRAY ARRAY['question_bank', 'notification_templates', 'availability_windows', 'prompt_templates']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format(
            'CREATE POLICY tenant_isolation_%I ON %I USING (app_is_superadmin() OR tenant_id IS NULL OR tenant_id = app_current_tenant_id()) WITH CHECK (app_is_superadmin() OR tenant_id = app_current_tenant_id());',
            tbl, tbl);
    END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_organizations ON organizations
    USING (app_is_superadmin() OR id = app_current_tenant_id());

-- The audit log and consent records can be added to, never changed.
CREATE OR REPLACE FUNCTION block_change() RETURNS TRIGGER AS $$
BEGIN
    IF current_setting('app.redacting', true) = 'on' THEN RETURN NEW; END IF;
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_audit_append_only   BEFORE UPDATE ON entity_audit_logs FOR EACH ROW EXECUTE FUNCTION block_change();
CREATE TRIGGER trg_consent_append_only BEFORE UPDATE ON consent_records   FOR EACH ROW EXECUTE FUNCTION block_change();

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'senoryx_app') THEN
        CREATE ROLE senoryx_app NOLOGIN;
    END IF;
    EXECUTE format('GRANT senoryx_app TO %I', current_user);
END $$;
GRANT USAGE ON SCHEMA public TO senoryx_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO senoryx_app;

-- Right to erasure. The app role cannot update the activity history at all; this is the single way to
-- take one candidate's name and details out of it, and it only works inside the current tenant.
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

REVOKE UPDATE, DELETE ON entity_audit_logs, consent_records, credit_ledger FROM senoryx_app;

COMMIT;
