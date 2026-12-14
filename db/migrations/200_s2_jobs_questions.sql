-- ============================================================================
-- MIGRATION 200: S2 jobs and questions (Suhas)
--  1. A draft can wait for its description; an open job can't
--  2. A question has no company exactly when it is a platform question
--  3. AI questions wait for a person's acceptance
--  4. The AI's suggested pass mark is kept apart from the real one
-- Undo with db/rollback/200_s2_jobs_questions.sql
-- ============================================================================
BEGIN;

ALTER TABLE jobs ALTER COLUMN jd_raw_text DROP NOT NULL;
ALTER TABLE jobs ADD CONSTRAINT ck_jobs_description
    CHECK (status IN ('draft', 'closed') OR COALESCE(jd_raw_text, '') <> '');

ALTER TABLE question_bank ADD CONSTRAINT ck_question_bank_scope
    CHECK ((scope = 'platform_standard') = (tenant_id IS NULL));

ALTER TABLE job_round_questions ADD COLUMN review_status TEXT NOT NULL DEFAULT 'accepted'
    CONSTRAINT ck_round_question_review CHECK (review_status IN ('suggested', 'accepted'));

ALTER TABLE job_rounds
    ADD COLUMN suggested_passing_score SMALLINT CONSTRAINT ck_round_suggested_score CHECK (suggested_passing_score BETWEEN 0 AND 100),
    ADD COLUMN suggested_passing_reason TEXT;

COMMIT;
