# dpdp-retention-sweep-worker
- **Runtime:** Node.js 22
- **Trigger:** EventBridge Cron (daily 02:00 IST)
- **Responsibility:** Deletes expired S3 recordings/resumes per retention_until and anonymizes DPDP-erased candidates.
