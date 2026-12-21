---
id: C4
title: Print in light colours when the dark theme is on
type: chore
parent: 
ai: false
status: draft
created: 2026-12-21
---

# C4 — Print in light colours when the dark theme is on

## 1. Context
The website's dark theme replaces the colour values in `apps/web/app/globals.css` (`[data-theme='dark']`), and nothing changes them back for paper. Browsers leave out background colours when printing unless asked, so a page printed in the dark theme comes out as near-white text (`#eef3ff`) on white paper, almost blank. This was review finding F-1 of C3, and Suhas's S12 printed Numbers page (AC-6) needs a readable PDF. Deekshitha asked for the fix on 21 December 2026.

## 2. Scope
### In scope
- The dark theme's colour values and its dark input boxes apply on screen only. On paper, every page uses the light colours, whichever theme is chosen.
### Out of scope
- The logo switch in `apps/web/components/theme.tsx`. The logo shows only in the app menu (hidden in print by C3), the sign-in page, the candidate pages and the interview room, none of which is meant for printing.
- Toasts that are showing while printing (C3 finding F-2).
- How each page prints. Pages keep their own `print:` classes.

## 3. Interfaces (inputs / outputs)
- The browser's print, or "Save as PDF", on any page, with the theme set to Dark, Light or "Same as this device".
- No API changes.

## 4. Data contracts
- None. No tables, APIs or events change.

## 5. Business rules
- **BR-1**: Paper always gets the light colours: dark text on a light page — ACs: AC-1
- **BR-2**: On screen, the dark theme looks exactly as before — ACs: AC-2

## 6. Requirements
- **REQ-1**: The dark theme's colour values and its dark input style apply to the screen only, so printing uses the light values from `:root` — ACs: AC-1

## 8. Error handling
- None. Printing has no failure the app can see.

## 9. Non-functional requirements
- **NFR-1** (maintainability): The light colours stay written once, in `:root`. The fix limits the dark rules to the screen instead of copying the light values into a print rule — ACs: AC-1

## 10. Acceptance criteria

### AC-1: Printing in the dark theme uses the light colours
- Covers: BR-1, REQ-1, NFR-1
- Given `apps/web/app/globals.css` with the dark theme chosen
- When the page is printed
- Then the `[data-theme='dark']` colour block and the dark `.input` rule are inside a screen-only media query (`@media not print`), and the light values are written once, in `:root`, with no print-only copy of them
- Test level: unit

### AC-2: The dark theme on screen is unchanged
- Covers: BR-2
- Given the same file
- When the dark theme is shown on screen
- Then every dark colour value and the dark `.input` background are the same as before
- Test level: unit

## 12. Open questions
None.

## 13. Change log
- 2026-12-21: created from C3 review finding F-1, at Deekshitha's request.
