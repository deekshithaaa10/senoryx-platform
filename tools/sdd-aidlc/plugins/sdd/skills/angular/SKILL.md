---
name: angular
description: Angular 17+ (standalone, signals, built-in control flow) frontend guide for the sdd workflow — feature folders, standalone components with OnPush, signals and computed state, inject(), typed reactive forms, HttpClient with interceptors and a typed error contract, functional guards/resolvers, RxJS without leaks, lazy routes, accessibility, sanitisation, and testing with Jest/Vitest/Karma + TestBed + HttpTestingController + Playwright, AC-tagged. Use when planning, testing, building or reviewing Angular code.
---

# Angular

Read `package.json` (`@angular/core` version) and `angular.json`. Patterns target 17+: standalone
components, `@if/@for/@switch`, signals, `inject()`. On 16 or older use NgModules and `*ngIf/*ngFor`
the way the project does. Newer versions add signal inputs/outputs (`input()`, `output()`, `model()`),
`resource()`/`httpResource()` and zoneless change detection — use them only if the project's version has
them stable. Project conventions win (see `dev-stacks`).

## Layout
```
src/app/
  core/           interceptors, auth, error handler, app-wide providers (no UI)
  shared/ui/      dumb reusable components, pipes, directives
  features/invoices/
    invoices.routes.ts        lazy route config
    data/invoice.api.ts       HttpClient calls + DTO types
    data/invoice.store.ts     signal-based state for the feature
    invoice-list.component.ts (container)
    invoice-table.component.ts (presentational)
```
Containers inject services/stores; presentational components only take inputs and emit outputs.

## Components
```ts
@Component({
  selector: "app-invoice-table",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (invoices().length === 0) { <app-empty-state title="No invoices yet" /> }
    @else {
      <table aria-label="Invoices"><tbody>
        @for (inv of invoices(); track inv.id) {
          <tr [attr.aria-selected]="inv.id === selectedId()">
            <td><button type="button" (click)="select.emit(inv.id)">{{ inv.number }}</button></td>
            <td>{{ inv.amount | currency: inv.currency }}</td>
          </tr>
        }
      </tbody></table>
    }`,
})
export class InvoiceTableComponent {
  invoices = input.required<readonly Invoice[]>();
  selectedId = input<string | undefined>();
  select = output<string>();
}
```
- `OnPush` everywhere; state as signals; `computed()` for derived values; `effect()` only for side effects
  outside Angular (storage, third-party widgets) — never to set other signals.
- `track` by id in `@for`. No function calls in templates except signals/pure pipes.
- `inject()` over constructor params in new code; `providedIn: 'root'` for app-wide services.

## State
```ts
@Injectable({ providedIn: "root" })
export class InvoiceStore {
  private api = inject(InvoiceApi);
  private state = signal<{ items: Invoice[]; loading: boolean; error?: ApiError }>({ items: [], loading: false });
  readonly items = computed(() => this.state().items);
  readonly loading = computed(() => this.state().loading);
  readonly error = computed(() => this.state().error);

  load(filter: Filter) {
    this.state.update(s => ({ ...s, loading: true, error: undefined }));
    this.api.list(filter).subscribe({
      next: page => this.state.set({ items: page.items, loading: false }),
      error: (e: ApiError) => this.state.update(s => ({ ...s, loading: false, error: e })),
    });
  }
}
```
Use NgRx/SignalStore only if the project already has it. URL holds shareable view state (filters, page).

## HTTP and errors
- One `HttpClient` setup with functional interceptors: auth header, request id, timeout
  (`timeout()` operator), and mapping the API error contract to a typed `ApiError` (`code`, `message`,
  `details[]`). Components never parse `HttpErrorResponse` themselves.
- Validate/narrow response DTOs at the API service (zod or explicit guards) — do not trust casts.
- A global `ErrorHandler` reports unexpected errors with request id; user sees a friendly message.
- Every data view handles loading / error (with retry) / empty / data.

## RxJS discipline
`takeUntilDestroyed()` (or `toSignal`) for every subscription in components; prefer `async` pipe /
`toSignal` over manual subscribe. `switchMap` for search/typeahead (cancels stale), `exhaustMap` for
submit (ignores double clicks), `concatMap` when order matters. No nested subscribes.

## Forms
Typed reactive forms (`FormGroup<{ number: FormControl<string> }>`, `nonNullable`), validators mirroring
the server rules; show server `details[]` errors on the matching control (`setErrors({ server: msg })`);
disable submit while pending; keep input on error.

## Routing and security
Lazy `loadComponent`/`loadChildren` per feature; functional `canMatch`/`canActivate` guards for UX only —
the API enforces authorization. Never `bypassSecurityTrust*` with untrusted data; never `innerHTML`
binding with raw HTML (Angular sanitises, but do not disable it). Only non-secret values in
`environment.ts`. Tokens preferably in httpOnly cookies.

## Accessibility
Labels on every control, `cdk` a11y tools (FocusTrap, LiveAnnouncer) for dialogs/async status, visible
focus, keyboard path for every action; Angular Material/CDK components over custom div widgets.

## Tests, tag `ITEM.AC-n` in the `it(...)` title
| AC level | Tool |
|---|---|
| component | TestBed (standalone `imports: [Cmp]`) or @testing-library/angular; query by role/label |
| service/http | `provideHttpClient()` + `provideHttpClientTesting()` + `HttpTestingController` — assert URL, method, body; flush error contract cases |
| store | plain unit tests with a fake API |
| e2e | Playwright, `getByRole`, no fixed waits |
```ts
it("S5.AC-3 shows the server field error when the invoice number is already used", async () => {
  await render(InvoiceFormComponent, { providers: [provideHttpClient(), provideHttpClientTesting()] });
  await userEvent.type(screen.getByLabelText("Invoice number"), "INV-1");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  TestBed.inject(HttpTestingController).expectOne("/api/v1/invoices").flush(
    { code: "INVOICE_DUPLICATE", message: "Invoice number already used", details: [{ field: "number", message: "Already used" }] },
    { status: 409, statusText: "Conflict" });
  expect(await screen.findByText("Already used")).toBeVisible();
});
```
Call `httpMock.verify()` in `afterEach` so unexpected requests fail the test.

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| Default change detection + mutable inputs | slow, stale UI | OnPush + signals/immutable updates |
| Subscribe without teardown | memory leaks, duplicate calls | `takeUntilDestroyed` / async pipe / `toSignal` |
| Nested subscribes | races, lost errors | flattening operators |
| Methods called in templates | run every CD cycle | `computed()` / pure pipe |
| `effect()` writing signals | loops, glitches | `computed()` |
| `bypassSecurityTrustHtml(userData)` | XSS | sanitised text |
| `any` on HTTP responses | runtime crashes | typed + validated DTOs |
| Guards as the only access control | bypassable | server-side authZ |
| Giant shared module | slow builds, tight coupling | standalone + lazy features |

## Verify before `gate build`
`npx ng lint && npx ng build && npx ng test --watch=false` (use the project's scripts; add the test
runner's JUnit reporter for the gates).
