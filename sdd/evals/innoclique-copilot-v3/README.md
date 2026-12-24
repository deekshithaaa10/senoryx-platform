# Everyday questions for Copilot

315 questions as people type them, with the sample data. The rules for this set are in section 11 of `sdd/specs/S6-intelligent-layer-action-copilot-multi-llm-route.md`.

- `input.as` is who asks: Jordan Lee (`recruiter`), Isha Rao (`admin`), Avery (`interviewer`) or Alex Morgan (`expert`). `before` is what was said first in the same chat.
- `has` and `not` are patterns for the answer. `{+1}` is tomorrow as Copilot writes it, `{monday}` and `{sunday}` are the ends of this week, and any other name in braces is a value that the run reads from the database itself.
- A right answer has every part of `has` and none of `not`. An answer that is not right is still "not misleading" when it asks back or says plainly what it could not use.
- The questions tagged `today` need interviews that are still to come, so nothing is asked between 21:00 and 01:00 in India.

Add a question with `sdd eval add-case innoclique-copilot-v3`. Try the set with the local stand-in or with a real model: `npm run eval:copilot -- --only v3`.
