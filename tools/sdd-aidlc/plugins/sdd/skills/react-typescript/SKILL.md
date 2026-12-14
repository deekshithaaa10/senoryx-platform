---
name: react-typescript
description: React 18/19 + TypeScript frontend guide for the sdd workflow (Vite or Next.js; any UI kit such as Ant Design, MUI, shadcn) — feature folders, typed props, state placement (local, URL, server cache, store), data fetching with TanStack Query or framework loaders, forms with schema validation, error boundaries and loading/empty/error states, accessibility, performance without premature memo, XSS-safe rendering, and testing with Vitest + Testing Library + MSW + Playwright, AC-tagged. Use when planning, testing, building or reviewing React code.
---

# React + TypeScript

Read `package.json` first: React version, build tool (Vite / Next.js app or pages router), UI kit,
state/data libraries, test runner. Use what is there; do not add a second router, store, fetch layer or
UI kit. Project conventions win (see `dev-stacks`).

## Layout (feature folders)
```
src/
  app/            providers, router, layout, error boundary
  features/invoices/
    api.ts            typed client calls + query keys
    InvoiceList.tsx   page/container (data + state)
    InvoiceTable.tsx  presentational (props in, events out)
    InvoiceForm.tsx
    schema.ts         zod schemas shared by form + api parsing
    *.test.tsx
  shared/ui/      design-system wrappers, no feature logic
  shared/lib/     http client, formatting, hooks used by 2+ features
```
One component per file, PascalCase file = component name. A feature never imports another feature's
internals — move shared pieces to `shared/`.

## Components
```tsx
type InvoiceTableProps = {
  invoices: readonly Invoice[];
  selectedId?: string;
  onSelect: (id: string) => void;
};

export function InvoiceTable({ invoices, selectedId, onSelect }: InvoiceTableProps) {
  if (invoices.length === 0) return <EmptyState title="No invoices yet" />;
  return (
    <table aria-label="Invoices">
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id} aria-selected={inv.id === selectedId}>
            <td><button type="button" onClick={() => onSelect(inv.id)}>{inv.number}</button></td>
            <td>{formatMoney(inv.amount, inv.currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```
- Function components; typed props object (no `React.FC` needed); no `any`.
- Stable `key` from data ids — never the array index for lists that reorder/filter.
- Derive values during render; do not mirror props into state; `useEffect` only to sync with something
  outside React (subscriptions, DOM APIs) — not to compute data or chain state updates.
- Interactive elements are real `<button>`/`<a>`/inputs (keyboard + screen reader for free).

## State — put it in the right place
| Kind | Where |
|---|---|
| Server data (lists, records) | TanStack Query / SWR / framework loader — not `useState` + `useEffect` |
| Shareable view state (filters, page, tab, selected id) | URL search params |
| Local UI (open, hover, draft) | `useState`/`useReducer` in the component |
| Truly global client state (session, theme) | context or the project's store (Zustand/Redux Toolkit) |

## Data fetching
```ts
export const invoiceKeys = { all: ["invoices"] as const, list: (f: Filter) => ["invoices", "list", f] as const };

export function useInvoices(filter: Filter) {
  return useQuery({
    queryKey: invoiceKeys.list(filter),
    queryFn: ({ signal }) => http.get("/api/v1/invoices", { params: filter, signal }).then(InvoicePage.parse),
  });
}
export function useCreateInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInvoice) => http.post("/api/v1/invoices", input).then(Invoice.parse),
    onSuccess: () => qc.invalidateQueries({ queryKey: invoiceKeys.all }),
  });
}
```
- Parse responses with the schema at the edge — the UI never trusts untyped JSON.
- One HTTP client (`shared/lib/http`) that adds auth, request id, timeout, and maps the API error
  contract (`code`, `message`, `details[]`) to a typed `ApiError`.
- Every data view handles all four states: loading (skeleton), error (message + retry), empty, data.
- Next.js app router: fetch in server components / route handlers; keep secrets server-side; mark
  client components with `"use client"` only where interactivity is needed.

## Forms
react-hook-form + zod resolver (or the UI kit's form with the same schema). Show server field errors
from `details[]` next to the field; disable submit while pending; prevent double submit; keep the
user's input on error.

## Errors
An error boundary per route/feature (`react-error-boundary`) with a reset; log to the project's error
reporter with request id; never show raw error text from the server unless it is the contract `message`.

## Security
- Never `dangerouslySetInnerHTML` with untrusted data; if HTML is required, sanitize with DOMPurify.
- Validate `href`/`src` from data (block `javascript:`); `rel="noopener noreferrer"` on `target="_blank"`.
- Tokens: prefer httpOnly cookies set by the server; do not put tokens in `localStorage` for new apps.
- Only `VITE_*`/`NEXT_PUBLIC_*` values reach the browser — never put secrets there. Authorization is the
  server's job; hiding a button is UX, not security.

## Accessibility (part of done)
Labels for every input (`<label htmlFor>` or `aria-label`), visible focus, focus moved to dialogs and
returned on close, `aria-live` for async status, colour contrast ≥ 4.5:1, no information by colour only,
keyboard path for every action. Use the UI kit's accessible components rather than div-buttons.

## Performance
Measure first (React Profiler, Lighthouse). Then: route-level code splitting (`lazy`), virtualise long
lists (> ~200 rows), avoid creating new objects/handlers in hot lists only when profiling shows it.
React 19 compiler (if enabled) handles most memoisation — do not hand-add `useMemo`/`useCallback` by default.

## Tests, tag `ITEM.AC-n` in the test title
| AC level | Tool |
|---|---|
| unit/component | Vitest + @testing-library/react + user-event; query by role/label/text, not class/test-id first |
| API interaction | MSW handlers for the real endpoint shapes (incl. error contract cases) |
| e2e / journey | Playwright against the running app (+ backend or MSW), `getByRole` locators, no fixed waits |
| a11y | `@axe-core/playwright` or `vitest-axe` on key screens |
```tsx
it("S5.AC-3 shows the server's field error when the invoice number is already used", async () => {
  server.use(http.post("/api/v1/invoices", () =>
    HttpResponse.json({ code: "INVOICE_DUPLICATE", message: "Invoice number already used",
                        details: [{ field: "number", message: "Already used" }] }, { status: 409 })));
  render(<InvoiceForm />, { wrapper: Providers });
  await userEvent.type(screen.getByLabelText("Invoice number"), "INV-1");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Already used")).toBeVisible();
  expect(screen.getByLabelText("Invoice number")).toHaveValue("INV-1");   // input kept
});
```

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| `useEffect` + `fetch` + `useState` for server data | races, no cache, no cancel | query library / loader |
| Copy props into state | stale UI | derive during render |
| Index as `key` on dynamic lists | wrong rows updated | stable id |
| `any` / unchecked `as` casts on API data | runtime crashes | schema parse at the edge |
| Only the happy state rendered | blank/frozen UI on error | loading/error/empty/data |
| `dangerouslySetInnerHTML` with data | XSS | text rendering / DOMPurify |
| `<div onClick>` | not keyboard/screen-reader accessible | `<button>` |
| Secrets in `VITE_`/`NEXT_PUBLIC_` env | shipped to every browser | server-side only |
| Tests selecting by CSS class | brittle, not user-facing | role/label queries |

## Verify before `gate build`
`npm run lint && npx tsc --noEmit && npm test` (+ `npx playwright test` when e2e ACs exist).
