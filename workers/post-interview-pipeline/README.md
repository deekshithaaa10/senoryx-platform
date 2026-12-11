# post-interview-pipeline
- **Runtime:** Python 3.12 + Node.js
- **Trigger:** AWS Step Functions (VideoSDK webhook)
- **Responsibility:** Ingests recording/transcript -> segments & pgvector index -> AI report via llm-router -> refreshes job_scoreboard_entries -> emits ATS webhook.
