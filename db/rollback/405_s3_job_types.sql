-- Undoes db/migrations/405_s3_job_types.sql. Run by hand, with the app stopped.
-- S3's waiting jobs are dropped first, because the list below no longer allows them.
BEGIN;

DELETE FROM background_jobs WHERE job_type IN ('parse_resume', 'score_application', 'delete_file');
ALTER TABLE background_jobs DROP CONSTRAINT background_jobs_job_type_check;
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_job_type_check CHECK (job_type IN (
    'parse_jd_file', 'generate_ai_questions', 'bulk_csv_import', 'send_notification', 'interview_reminder_1h', 'ingest_videosdk_media',
    'generate_ai_report', 'refresh_job_scoreboard', 'index_rag_embedding', 'deliver_ats_webhook', 'dpdp_retention_sweep', 'run_ops_agent', 'email_platform_admin'));

DELETE FROM schema_migrations WHERE name = '405_s3_job_types.sql';

COMMIT;
