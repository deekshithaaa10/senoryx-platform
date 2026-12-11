# outbox-relay-worker
- **Runtime:** Node.js 22
- **Trigger:** EventBridge (10s) / DB Poller
- **Responsibility:** Relays unpublished outbox_events to SQS/EventBridge with W3C traceparent.
