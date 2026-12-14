-- Undoes db/migrations/200_s2_jobs_questions.sql. Run by hand, with the app stopped.
-- It can't live in db/migrations: the app runs every .sql file there.
BEGIN;

-- Without review_status a suggestion would look like a question a person had accepted.
DELETE FROM job_round_questions WHERE review_status = 'suggested';
ALTER TABLE job_round_questions DROP COLUMN review_status;
ALTER TABLE job_rounds DROP COLUMN suggested_passing_score, DROP COLUMN suggested_passing_reason;
ALTER TABLE question_bank DROP CONSTRAINT ck_question_bank_scope;

ALTER TABLE jobs DROP CONSTRAINT ck_jobs_description;
UPDATE jobs SET jd_raw_text = 'No description' WHERE jd_raw_text IS NULL;
ALTER TABLE jobs ALTER COLUMN jd_raw_text SET NOT NULL;

DELETE FROM schema_migrations WHERE name = '200_s2_jobs_questions.sql';

COMMIT;
