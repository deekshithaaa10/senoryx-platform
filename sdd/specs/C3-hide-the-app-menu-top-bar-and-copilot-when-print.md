---
id: C3
title: Hide the app menu, top bar and Copilot when printing
type: chore
parent: 
ai: false
status: draft
created: 2026-12-21
---

# C3 — Hide the app menu, top bar and Copilot when printing

## 1. Context
Suhas's S12 makes the Reports "Numbers" page printable, and its PDF is the browser's own "Save as PDF". Pages already hide their own buttons when printed (`print:hidden`), but the app layout in `apps/web/components/shell.tsx` (Deekshitha's) has no print rules. So the side menu, the top bar, an open Copilot panel and the phone menu's dark overlay are printed over the page, and the page keeps the 248 px gap left for the menu. Suhas asked Deekshitha for this on 21 December 2026 (S12 section 4).

## 2. Scope
### In scope
- Print rules in the app layout for every signed-in page: hide the side menu, the top bar, the Copilot panel and the phone menu overlay, and let the page content use the full paper width.
### Out of scope
- What each page prints. Pages keep their own `print:hidden` and print-only headings (for example S12's Numbers heading).
- Changes inside `apps/web/components/copilot.tsx` (Akhil's). Its panel is hidden from the layout, where it is placed.
- Pages outside the app layout: sign-in, the candidate pages and the interview room.

## 3. Interfaces (inputs / outputs)
- The browser's print, or "Save as PDF", on any page inside `apps/web/app/(app)`.
- No API changes.

## 4. Data contracts
- None. No tables, APIs or events change.

## 5. Business rules
- **BR-1**: On paper, a signed-in page shows only its own content: no menu, top bar, Copilot panel or overlay — ACs: AC-1
- **BR-2**: Printing changes nothing on screen — ACs: AC-2

## 6. Requirements
- **REQ-1**: The layout hides the side menu, the top bar, the Copilot panel and the phone menu overlay when printed — ACs: AC-1
- **REQ-2**: When printed, the page content starts at the left edge and uses the full width, without the menu's 248 px gap or the screen's maximum width — ACs: AC-1

## 8. Error handling
- None. Printing has no failure the app can see; the browser handles paper size and page breaks.

## 9. Non-functional requirements
- **NFR-1** (maintainability): The rules use the Tailwind `print:` variant already used by the pages, with no new library and no new CSS file — ACs: AC-1

## 10. Acceptance criteria

### AC-1: Printed pages show only the page
- Covers: BR-1, REQ-1, REQ-2, NFR-1
- Given the app layout in `apps/web/components/shell.tsx`
- When the layout is read and the page is printed
- Then the side menu, the top bar, the Copilot panel's wrapper and the phone menu overlay each carry `print:hidden`, the outer wrapper drops the menu gap in print (`print:pl-0`), and the page content drops its maximum width and outer padding in print (`print:max-w-none`, `print:p-0`)
- Test level: unit

### AC-2: The screen is unchanged
- Covers: BR-2
- Given the same layout
- When it is shown on screen at desktop and phone width
- Then every screen class it had before (the 248 px menu gap, the sticky top bar, the overlay and the Copilot panel) is still there, and only `print:` classes were added
- Test level: unit

## 12. Open questions
None.

## 13. Change log
- 2026-12-21: created at Suhas's request for S12's printed Numbers page.
