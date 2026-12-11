# csv-bulk-import-worker
- **Runtime:** Node.js 22
- **Trigger:** SQS (csv-import-queue + DLQ)
- **Responsibility:** Streams CSV from S3, enforces unique candidates per tenant, logs per-row outcomes.
