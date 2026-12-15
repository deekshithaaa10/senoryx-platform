-- Undoes db/migrations/404_queue_and_ai_rules.sql. Run by hand, with the app stopped.
-- It can't live in db/migrations: the app runs every .sql file there.
-- Start the version of the app from before 404 afterwards: this one needs the columns that go away here.
-- What was erased stays erased, and amounts for AI spending are lost.
BEGIN;

DROP TRIGGER trg_forget_candidate_in_messages ON candidates;
DROP TRIGGER trg_keep_phone_permission ON candidates;
DROP FUNCTION forget_candidate_in_messages();
DROP FUNCTION keep_phone_permission();

-- As they were in 402 and 403.
CREATE OR REPLACE FUNCTION forget_phone_permission() RETURNS TRIGGER AS $$
BEGIN
    DELETE FROM phone_permissions WHERE tenant_id = OLD.tenant_id AND phone_e164 = OLD.phone_e164;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION move_refused_requests() RETURNS TRIGGER AS $$
BEGIN
    UPDATE copilot_actions SET candidate_id = NEW.primary_candidate_id WHERE tenant_id = NEW.tenant_id AND candidate_id = NEW.merged_candidate_id;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION forget_candidate_in_ai() RETURNS TRIGGER AS $$
DECLARE any_name TEXT;
BEGIN
    DELETE FROM document_embeddings WHERE tenant_id = OLD.tenant_id AND source_type = 'resume' AND source_id = OLD.id;
    DELETE FROM entity_skill_links  WHERE tenant_id = OLD.tenant_id AND entity_type = 'candidate' AND entity_id = OLD.id;
    IF NEW.erased_at IS NULL THEN RETURN NEW; END IF;
    -- People type only a first name, so any part of the name counts. Clearing a line too many is the safe side.
    SELECT '\m(' || string_agg(regexp_replace(w, '([^[:alnum:]])', '\\\1', 'g'), '|') || ')\M' INTO any_name
      FROM regexp_split_to_table(OLD.full_name, '\s+') w WHERE length(w) > 2;
    UPDATE copilot_actions SET prompt_text = '[erased]', response_summary = '[erased]', request_json = NULL, context_json = NULL
     WHERE tenant_id = OLD.tenant_id AND (
         target_entity_id = OLD.id
         OR position(OLD.id::text IN context_json::text) > 0
         OR concat_ws(' ', prompt_text, response_summary, request_json::text, context_json::text) ~* any_name
         OR position(lower(OLD.full_name) IN lower(concat_ws(' ', prompt_text, response_summary, request_json::text, context_json::text))) > 0
         OR position(lower(OLD.email::text) IN lower(concat_ws(' ', prompt_text, response_summary, request_json::text, context_json::text))) > 0);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP FUNCTION without_person(TEXT, TEXT, TEXT);
DROP FUNCTION json_words(JSONB);
DROP FUNCTION name_pattern(TEXT, BOOLEAN);
DROP FUNCTION contact_pattern(TEXT, TEXT);
DROP FUNCTION plain_text_pattern(TEXT);

DROP INDEX idx_alerts_tenant_created, idx_outbox_tenant_created, idx_dead_letters_tenant_failed, idx_ai_usage_tenant_month, idx_copilot_sessions_person, idx_copilot_actions_running;
ALTER TABLE copilot_actions DROP COLUMN running_since;
ALTER TABLE copilot_sessions DROP COLUMN asked_at;
ALTER TABLE ai_tenant_policies DROP COLUMN monthly_inr, DROP COLUMN warned_month, DROP COLUMN warned_percent;
ALTER TABLE phone_permissions DROP COLUMN candidate_id;

DELETE FROM background_jobs WHERE job_type = 'email_platform_admin';
ALTER TABLE background_jobs DROP CONSTRAINT background_jobs_job_type_check;
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_job_type_check CHECK (job_type IN (
    'parse_jd_file', 'generate_ai_questions', 'bulk_csv_import', 'send_notification', 'interview_reminder_1h', 'ingest_videosdk_media',
    'generate_ai_report', 'refresh_job_scoreboard', 'index_rag_embedding', 'deliver_ats_webhook', 'dpdp_retention_sweep', 'run_ops_agent'));

DELETE FROM schema_migrations WHERE name = '404_queue_and_ai_rules.sql';

COMMIT;
