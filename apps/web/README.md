# apps/web (Next.js 15 Frontend)
- **Hosting:** AWS Amplify Hosting (or S3 + CloudFront) in `ap-south-1`.
- **Key Modules:**
  - `src/app/(workspace)/` — Overview, Jobs (JD top, Schedules middle, Questions + Timeline bottom), Candidates, Interviews, Work Queue, Reports, Alerts & Comms, Settings.
  - `src/components/interview-room/` — Google Meet–inspired VideoSDK lobby (OTP + DPDP consent) & cinema stage (CC, Anti-Spoof shield, Whiteboard presentation mode, ★ Bookmarks, Post-Interview AI Feedback).
  - `src/components/copilot/` — Voice & Chat Action Copilot drawer (`⌘K`).
  - `src/lib/api-client.ts` — Injects W3C `traceparent` + Cognito JWT and maps `INC_*` error codes to user-friendly toasts.
