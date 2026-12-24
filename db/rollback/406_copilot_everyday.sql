-- Undoes db/migrations/406_copilot_everyday.sql. Run by hand, with the app stopped.
-- Start the version of the app from before 406 afterwards. The newest Copilot prompt before this one that was meant for every company
-- becomes active again. If an older version had been chosen by hand, or a newer one was on trial with some companies, set that again:
--   SELECT version, rollout_percent, is_active FROM prompt_templates WHERE template_key = 'copilot' AND tenant_id IS NULL;
BEGIN;

DELETE FROM prompt_templates WHERE template_key = 'copilot_text';
DELETE FROM ai_circuits WHERE task_type = 'copilot_text';
DELETE FROM llm_routing_policies WHERE task_type = 'copilot_text';

DELETE FROM prompt_templates WHERE template_key = 'copilot' AND tenant_id IS NULL AND system_prompt LIKE '%"left_out": []%';
UPDATE prompt_templates SET is_active = TRUE WHERE template_key = 'copilot' AND tenant_id IS NULL
   AND version = (SELECT version FROM prompt_templates WHERE template_key = 'copilot' AND tenant_id IS NULL ORDER BY (rollout_percent = 100) DESC, version DESC LIMIT 1);

DELETE FROM schema_migrations WHERE name = '406_copilot_everyday.sql';

COMMIT;
