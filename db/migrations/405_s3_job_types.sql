-- ============================================================================
-- MIGRATION 405: S3's background job types (Suhas, to be agreed with Akhil)
-- Migrations 400 and 404 set the list of job types, and they run after S3's 201, so S3's three types are added here:
-- reading a resume, scoring an application, and deleting a stored file (S3 spec, section 4).
-- Undo with db/rollback/405_s3_job_types.sql
-- ============================================================================
BEGIN;

ALTER TABLE background_jobs DROP CONSTRAINT background_jobs_job_type_check;
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_job_type_check CHECK (job_type IN (
    'parse_jd_file', 'generate_ai_questions', 'bulk_csv_import', 'send_notification', 'interview_reminder_1h', 'ingest_videosdk_media',
    'generate_ai_report', 'refresh_job_scoreboard', 'index_rag_embedding', 'deliver_ats_webhook', 'dpdp_retention_sweep', 'run_ops_agent', 'email_platform_admin',
    'parse_resume', 'score_application', 'delete_file'));

COMMIT;
