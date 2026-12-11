-- ============================================================================
-- INNOCLIQUE — MIGRATION 002: INTELLIGENT LAYER & REPORTING EXTENSIONS
-- Adds: prompt_templates, llm_routing_policies, ops_agent_runs, saved_reports
-- ============================================================================

BEGIN;

CREATE TABLE prompt_templates (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID REFERENCES organizations(id) ON DELETE CASCADE,
  template_key        CITEXT NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  system_prompt       TEXT NOT NULL,
  user_prompt_tpl     TEXT NOT NULL,
  variables_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
  output_schema_json  JSONB,
  model_tier          TEXT NOT NULL DEFAULT 'standard' CHECK (model_tier IN ('fast_low_cost', 'standard', 'frontier')),
  temperature         NUMERIC(3,2) NOT NULL DEFAULT 0.20,
  rollout_percent     SMALLINT NOT NULL DEFAULT 100 CHECK (rollout_percent BETWEEN 0 AND 100),
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_by          UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, template_key, version)
);

CREATE TABLE llm_routing_policies (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_type             CITEXT NOT NULL UNIQUE,
  primary_provider      TEXT NOT NULL CHECK (primary_provider IN ('gemini', 'openai', 'anthropic', 'bedrock')),
  primary_model         TEXT NOT NULL,
  fallback_chain_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_latency_ms        INTEGER NOT NULL DEFAULT 12000,
  max_cost_inr_per_call NUMERIC(10,4) NOT NULL DEFAULT 5.0000,
  circuit_state         TEXT NOT NULL DEFAULT 'closed' CHECK (circuit_state IN ('closed', 'open', 'half_open')),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ops_agent_runs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID REFERENCES organizations(id) ON DELETE CASCADE,
  agent_name          TEXT NOT NULL CHECK (agent_name IN ('delivery_recovery', 'scheduling_sla', 'pipeline_watchdog', 'compliance_integrity')),
  trigger_event       TEXT NOT NULL,
  issue_detected      TEXT NOT NULL,
  severity            TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
  action_taken        TEXT NOT NULL,
  outcome             TEXT NOT NULL CHECK (outcome IN ('auto_fixed', 'escalated_to_queue', 'skipped_policy', 'failed')),
  target_entity_type  TEXT,
  target_entity_id    UUID,
  work_queue_task_id  UUID REFERENCES work_queue_tasks(id) ON DELETE SET NULL,
  trace_id            TEXT,
  started_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at        TIMESTAMPTZ
);

CREATE TABLE saved_reports (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  report_type         TEXT NOT NULL CHECK (report_type IN ('hiring_funnel', 'job_scoreboard', 'interviewer_sla', 'usage_inr', 'compliance_audit')),
  filters_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
  schedule_cron       TEXT,
  last_export_s3_key  TEXT,
  created_by          UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_prompt_tpl_active ON prompt_templates (template_key, is_active);
CREATE INDEX idx_ops_agent_tenant_time ON ops_agent_runs (tenant_id, agent_name, started_at DESC);
CREATE INDEX idx_saved_reports_tenant ON saved_reports (tenant_id, report_type);

ALTER TABLE ops_agent_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_ops_agent_runs ON ops_agent_runs
  USING (app_is_superadmin() OR tenant_id IS NULL OR tenant_id = app_current_tenant_id());

ALTER TABLE saved_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_saved_reports ON saved_reports
  USING (app_is_superadmin() OR tenant_id = app_current_tenant_id());

COMMIT;
