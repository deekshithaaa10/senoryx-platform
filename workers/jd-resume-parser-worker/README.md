# jd-resume-parser-worker
- **Runtime:** Python 3.12
- **Trigger:** S3 Upload Event -> SQS
- **Responsibility:** Parses PDF/DOCX JDs & resumes, extracts skills via Ontology, generates AI questions, indexes pgvector chunks.
