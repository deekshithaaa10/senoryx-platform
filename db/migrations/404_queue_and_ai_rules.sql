-- ============================================================================
-- MIGRATION 404: what the approved specs S5 and S6 ask for (owner: Akhil)
--  1. A STOP stays when the number is taken off a person and added again
--  2. How to find a person in text that somebody typed
--  3. Erasing a candidate clears messages, tasks, notes and jobs about them
--  4. Erasing a candidate clears what Copilot knew about them
--  5. An amount for AI spending in a month, the hourly limit, and actions that were interrupted
--  6. Finding old rows quickly, so that they can be deleted on time
-- ============================================================================
BEGIN;

-- ---- 1. STOP ------------------------------------------------------------------------------
-- Who had the number last. Set when it is taken off their profile, so that erasing them still finds it.
ALTER TABLE phone_permissions ADD COLUMN candidate_id UUID REFERENCES candidates(id) ON DELETE SET NULL;

CREATE FUNCTION keep_phone_permission() RETURNS TRIGGER AS $$
BEGIN
    UPDATE phone_permissions SET candidate_id = OLD.id WHERE tenant_id = OLD.tenant_id AND phone_e164 = OLD.phone_e164;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_keep_phone_permission AFTER UPDATE OF phone_e164 ON candidates
    FOR EACH ROW WHEN (NEW.erased_at IS NULL AND OLD.phone_e164 IS DISTINCT FROM NEW.phone_e164) EXECUTE FUNCTION keep_phone_permission();

CREATE OR REPLACE FUNCTION forget_phone_permission() RETURNS TRIGGER AS $$
BEGIN
    -- A number that someone else has by now is theirs, and so is the STOP.
    DELETE FROM phone_permissions p WHERE p.tenant_id = OLD.tenant_id AND (p.phone_e164 = OLD.phone_e164 OR p.candidate_id = OLD.id)
        AND NOT EXISTS (SELECT 1 FROM candidates c WHERE c.tenant_id = p.tenant_id AND c.phone_e164 = p.phone_e164 AND c.id <> OLD.id AND c.deleted_at IS NULL);
    UPDATE phone_permissions SET candidate_id = NULL WHERE tenant_id = OLD.tenant_id AND candidate_id = OLD.id;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The same as in 402, with the phone numbers of the merged profile added.
CREATE OR REPLACE FUNCTION move_refused_requests() RETURNS TRIGGER AS $$
BEGIN
    UPDATE copilot_actions SET candidate_id = NEW.primary_candidate_id WHERE tenant_id = NEW.tenant_id AND candidate_id = NEW.merged_candidate_id;
    UPDATE phone_permissions SET candidate_id = NEW.primary_candidate_id WHERE tenant_id = NEW.tenant_id
        AND (candidate_id = NEW.merged_candidate_id OR phone_e164 = (SELECT phone_e164 FROM candidates WHERE id = NEW.merged_candidate_id));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---- 2. Finding a person in text --------------------------------------------------------------
-- Each of these returns a pattern for the operator ~. The pattern itself says whether capital letters matter.
CREATE FUNCTION plain_text_pattern(t TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT regexp_replace(t, '([][\\.^$*+?(){}|-])', '\\\1', 'g')
$$;

/*
 * An email address, or a phone number however it was written: "+91 98111 88888", "098111-88888", "9811188888".
 * Only the last 8 digits must be there, because people leave out the country code, and its length differs by country.
 */
CREATE FUNCTION contact_pattern(email TEXT, phone_e164 TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT '(?i)' || concat_ws('|',
        '(?<![\w.+-])' || plain_text_pattern(NULLIF(email, '')) || '(?![\w-]|\.\w)',
        '(?<!\d)(?:\+|00?)?' || regexp_replace(left(d, -8), '(\d)', '(?:(?:0[\\s().-]*)?\1[\\s().-]*)?', 'g')
            || regexp_replace(NULLIF(right(d, 8), ''), '(\d)(?=\d)', '\1[\\s().-]*', 'g') || '(?!\d)')
      FROM (SELECT regexp_replace(COALESCE(phone_e164, ''), '\D', '', 'g') AS d) x
$$;

/*
 * The whole name. A name of one word, like "Will", counts only as it is written, because it can also be an ordinary
 * word. With any_part, each part of the name counts by itself: for text that is known to be about this person.
 */
CREATE FUNCTION name_pattern(full_name TEXT, any_part BOOLEAN DEFAULT FALSE) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN COUNT(*) > 1 OR any_part THEN '(?i)' ELSE '(?c)' END || '(?<!\w)(?:' || string_agg(plain_text_pattern(w), '\s+' ORDER BY n)
           || CASE WHEN any_part THEN COALESCE('|' || string_agg(plain_text_pattern(w), '|') FILTER (WHERE length(w) > 2), '') ELSE '' END || ')(?!\w)'
      FROM regexp_split_to_table(full_name, '\s+') WITH ORDINALITY AS parts(w, n) WHERE w <> ''
$$;

/* The words in a piece of JSON, without its quotes and escapes, so that a name at the start of a line is found as well. */
CREATE FUNCTION json_words(j JSONB) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT string_agg(v #>> '{}', ' ') FROM jsonb_path_query(j, 'strict $.**') AS v WHERE jsonb_typeof(v) IN ('string', 'number')
$$;

CREATE FUNCTION without_person(t TEXT, who TEXT, contact TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(regexp_replace(regexp_replace(t, contact, '[erased]', 'g'), who, 'Erased candidate', 'g'), t)
$$;

-- ---- 3. Messages, tasks and jobs ----------------------------------------------------------------
-- Runs in the same transaction as the erasure. A task and its history stay, without the person in them. The rest is deleted.
CREATE FUNCTION forget_candidate_in_messages() RETURNS TRIGGER AS $$
DECLARE
    contact TEXT := contact_pattern(OLD.email::text, OLD.phone_e164);
    whole   TEXT := name_pattern(OLD.full_name);
    part    TEXT := name_pattern(OLD.full_name, TRUE);
    theirs  UUID[];
BEGIN
    SELECT array_agg(id) INTO theirs FROM (
        SELECT OLD.id UNION SELECT i.id FROM interviews i WHERE i.candidate_id = OLD.id UNION SELECT s.id FROM scorecards s WHERE s.candidate_id = OLD.id
        UNION SELECT t.id FROM work_queue_tasks t WHERE t.candidate_id = OLD.id OR t.interview_id IN (SELECT i.id FROM interviews i WHERE i.candidate_id = OLD.id)) x;

    -- A row that belongs to them, or that names them in full, is about them, so every part of the name goes.
    UPDATE work_queue_tasks SET title = without_person(title, part, contact), detail = without_person(detail, part, contact)
     WHERE tenant_id = OLD.tenant_id AND (concat_ws(' ', title, detail) ~ contact OR concat_ws(' ', title, detail) ~ CASE WHEN id = ANY(theirs) THEN part ELSE whole END);
    UPDATE work_queue_events SET note = without_person(note, part, contact)
     WHERE tenant_id = OLD.tenant_id AND (note ~ contact OR note ~ CASE WHEN task_id = ANY(theirs) THEN part ELSE whole END);

    DELETE FROM alerts WHERE tenant_id = OLD.tenant_id
        AND (entity_id = ANY(theirs) OR concat_ws(' ', title, detail) ~ contact OR concat_ws(' ', title, detail) ~ whole);
    DELETE FROM notification_deliveries WHERE tenant_id = OLD.tenant_id
        AND (entity_id = ANY(theirs) OR concat_ws(' ', recipient_address, subject, error_detail) ~ contact OR concat_ws(' ', recipient_address, subject, error_detail) ~ whole);
    DELETE FROM outbox_events WHERE tenant_id = OLD.tenant_id
        AND (aggregate_id = ANY(theirs) OR json_words(payload_json) ~ contact OR json_words(payload_json) ~ whole);
    DELETE FROM background_jobs WHERE tenant_id = OLD.tenant_id
        AND (payload_json->>'entity_id' = ANY(theirs::text[]) OR concat_ws(' ', json_words(payload_json), last_error) ~ contact OR concat_ws(' ', json_words(payload_json), last_error) ~ whole);
    DELETE FROM job_dead_letters WHERE tenant_id = OLD.tenant_id
        AND (payload_json->>'entity_id' = ANY(theirs::text[]) OR concat_ws(' ', json_words(payload_json), error_stack) ~ contact OR concat_ws(' ', json_words(payload_json), error_stack) ~ whole);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_forget_candidate_in_messages AFTER UPDATE OF erased_at ON candidates
    FOR EACH ROW WHEN (NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL) EXECUTE FUNCTION forget_candidate_in_messages();

-- ---- 4. Copilot ------------------------------------------------------------------------------------
-- People type only a first name here, so any part of the name counts. Clearing a line too many is the safe side.
CREATE OR REPLACE FUNCTION forget_candidate_in_ai() RETURNS TRIGGER AS $$
DECLARE
    contact TEXT := contact_pattern(OLD.email::text, OLD.phone_e164);
    part    TEXT := name_pattern(OLD.full_name, TRUE);
BEGIN
    DELETE FROM document_embeddings WHERE tenant_id = OLD.tenant_id AND source_type = 'resume' AND source_id = OLD.id;
    DELETE FROM entity_skill_links  WHERE tenant_id = OLD.tenant_id AND entity_type = 'candidate' AND entity_id = OLD.id;
    IF NEW.erased_at IS NULL THEN RETURN NEW; END IF;
    UPDATE copilot_actions a SET prompt_text = '[erased]', response_summary = '[erased]', request_json = NULL, context_json = NULL, target_entity_id = NULLIF(a.target_entity_id, OLD.id)
      FROM (SELECT id, concat_ws(' ', prompt_text, response_summary, json_words(request_json), json_words(context_json)) AS words FROM copilot_actions WHERE tenant_id = OLD.tenant_id) x
     WHERE x.id = a.id AND (a.target_entity_id = OLD.id OR position(OLD.id::text IN x.words) > 0 OR x.words ~ contact OR x.words ~ part OR position(lower(OLD.full_name) IN lower(x.words)) > 0);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---- 5. Limits ---------------------------------------------------------------------------------------
-- monthly_inr: the amount a platform admin expects. warned_*: the last warning, so that each one is sent once a month.
ALTER TABLE ai_tenant_policies ADD COLUMN monthly_inr NUMERIC(12,2) CHECK (monthly_inr > 0);
ALTER TABLE ai_tenant_policies ADD COLUMN warned_month DATE;
ALTER TABLE ai_tenant_policies ADD COLUMN warned_percent SMALLINT;
ALTER TABLE background_jobs DROP CONSTRAINT background_jobs_job_type_check;
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_job_type_check CHECK (job_type IN (
    'parse_jd_file', 'generate_ai_questions', 'bulk_csv_import', 'send_notification', 'interview_reminder_1h', 'ingest_videosdk_media',
    'generate_ai_report', 'refresh_job_scoreboard', 'index_rag_embedding', 'deliver_ats_webhook', 'dpdp_retention_sweep', 'run_ops_agent', 'email_platform_admin'));
CREATE INDEX idx_ai_usage_tenant_month ON ai_provider_usage_logs (tenant_id, recorded_at);

-- When each request of the last hour came in. One person may have several chats, and the limit is for all of them.
ALTER TABLE copilot_sessions ADD COLUMN asked_at TIMESTAMPTZ[] NOT NULL DEFAULT '{}';
ALTER TABLE copilot_actions ADD COLUMN running_since TIMESTAMPTZ;
CREATE INDEX idx_copilot_sessions_person ON copilot_sessions (user_id, last_active_at);
CREATE INDEX idx_copilot_actions_running ON copilot_actions (user_id) WHERE execution_status = 'running';

-- ---- 6. Old rows ---------------------------------------------------------------------------------------
CREATE INDEX idx_alerts_tenant_created ON alerts (tenant_id, created_at);
CREATE INDEX idx_outbox_tenant_created ON outbox_events (tenant_id, created_at);
CREATE INDEX idx_dead_letters_tenant_failed ON job_dead_letters (tenant_id, failed_at);

COMMIT;
