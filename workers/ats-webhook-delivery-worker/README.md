# ats-webhook-delivery-worker
- **Runtime:** Node.js 22
- **Trigger:** SQS (ats-webhook-queue + DLQ)
- **Responsibility:** Signs HMAC-SHA256 webhooks and delivers to external ATS endpoints with exponential backoff.
