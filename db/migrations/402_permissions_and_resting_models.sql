-- ============================================================================
-- MIGRATION 402: fixes from the S5 and S6 readiness audit (owner: Akhil)
--  1. Who agreed to WhatsApp messages, and who asked us to stop
--  2. AI models rest one by one, so one organization's outage cannot stop another's calls
--  3. Refused Copilot requests follow a person into a merged profile, so erasing it clears them too
-- ============================================================================
BEGIN;

-- ---- 1. Phone messages ---------------------------------------------------------------
-- WhatsApp needs a clear yes from the person first. STOP on either channel stops both.
CREATE TABLE phone_permissions (
    tenant_id           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    phone_e164          TEXT NOT NULL,
    whatsapp_agreed_at  TIMESTAMPTZ,
    whatsapp_agreed_by  UUID REFERENCES users(id) ON DELETE SET NULL,  -- who recorded the yes
    stopped_at          TIMESTAMPTZ,
    PRIMARY KEY (tenant_id, phone_e164)
);
ALTER TABLE phone_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_phone_permissions ON phone_permissions
    USING (app_is_superadmin() OR tenant_id = app_current_tenant_id());

CREATE OR REPLACE FUNCTION forget_phone_permission() RETURNS TRIGGER AS $$
BEGIN
    DELETE FROM phone_permissions WHERE tenant_id = OLD.tenant_id AND phone_e164 = OLD.phone_e164;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_forget_phone_permission AFTER UPDATE OF erased_at ON candidates
    FOR EACH ROW WHEN (NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL) EXECUTE FUNCTION forget_phone_permission();

-- ---- 2. Resting models ------------------------------------------------------------------
-- A row means: this model failed this task in a call where nothing worked. It is left alone for a while, then tested once.
CREATE TABLE ai_circuits (
    task_type  TEXT NOT NULL,
    provider   TEXT NOT NULL,
    model      TEXT NOT NULL,
    opened_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (task_type, provider, model)
);
ALTER TABLE llm_routing_policies DROP COLUMN circuit_state, DROP COLUMN circuit_opened_at;

-- ---- 3. Merged profiles --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION move_refused_requests() RETURNS TRIGGER AS $$
BEGIN
    UPDATE copilot_actions SET candidate_id = NEW.primary_candidate_id WHERE tenant_id = NEW.tenant_id AND candidate_id = NEW.merged_candidate_id;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_move_refused_requests AFTER INSERT ON candidate_merge_logs
    FOR EACH ROW EXECUTE FUNCTION move_refused_requests();

GRANT SELECT, INSERT, UPDATE, DELETE ON phone_permissions, ai_circuits TO senoryx_app;

COMMIT;
