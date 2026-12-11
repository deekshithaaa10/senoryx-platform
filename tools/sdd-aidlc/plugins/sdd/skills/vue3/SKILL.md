---
name: vue3
description: Vue 3 (Composition API, <script setup lang="ts">) frontend guide for the sdd workflow (Vite or Nuxt 3; any UI kit) — feature folders, typed props/emits/defineModel, reactivity rules (ref vs reactive, computed, watch), composables, Pinia stores, data fetching with TanStack Vue Query or a typed client, forms with schema validation, error/loading/empty states, accessibility, v-html safety, and testing with Vitest + Vue Test Utils/Testing Library + MSW + Playwright, AC-tagged. Use when planning, testing, building or reviewing Vue code.
---

# Vue 3 + TypeScript

Read `package.json` (vue version, Nuxt?, Pinia?, router, UI kit, test runner). Patterns target 3.4+
(`defineModel`, typed `defineProps`). On Vue 2 / Options API code follow the project's existing style
and do not mix styles within a component. Project conventions win (see `dev-stacks`).

## Layout
```
src/
  features/invoices/
    api.ts                 typed calls + schemas
    useInvoices.ts         composable (data + actions)
    InvoiceListView.vue    route view (container)
    InvoiceTable.vue       presentational
    InvoiceForm.vue
  stores/                  Pinia stores for cross-feature client state only
  components/ui/           shared presentational components
  composables/             shared composables (useDebounced, usePagination)
```

## Components
```vue
<script setup lang="ts">
const props = defineProps<{ invoices: readonly Invoice[]; selectedId?: string }>();
const emit = defineEmits<{ select: [id: string] }>();
const total = computed(() => props.invoices.reduce((s, i) => s.add(i.amount), Money.zero()));
</script>

<template>
  <EmptyState v-if="invoices.length === 0" title="No invoices yet" />
  <table v-else aria-label="Invoices">
    <tbody>
      <tr v-for="inv in invoices" :key="inv.id" :aria-selected="inv.id === selectedId">
        <td><button type="button" @click="emit('select', inv.id)">{{ inv.number }}</button></td>
        <td>{{ formatMoney(inv.amount, inv.currency) }}</td>
      </tr>
    </tbody>
  </table>
</template>
```
- `<script setup lang="ts">` with type-based `defineProps`/`defineEmits`; `defineModel()` for v-model.
- Never mutate props; emit events (or `defineModel`). Stable `:key` from ids; never `v-if` with `v-for` on
  the same element (filter in a `computed`).
- Multi-word component names; PascalCase files.

## Reactivity rules
- `ref` for everything by default (primitives and objects); `reactive` only for local grouped state you
  never reassign or destructure. Destructuring a reactive/props loses reactivity — use `toRefs` or
  access `props.x` (3.5+ keeps reactivity in destructured props).
- `computed` for derived values (pure, no side effects). `watch` only for side effects on change
  (fetch, storage) with explicit sources; `watchEffect` sparingly. Clean up in `onWatcherCleanup` /
  the `onCleanup` argument (abort fetches).
- Large immutable data (big lists from the API): `shallowRef` to avoid deep proxies.

## Composables
```ts
export function useInvoices(filter: MaybeRefOrGetter<Filter>) {
  return useQuery({
    queryKey: computed(() => ["invoices", toValue(filter)]),
    queryFn: ({ signal }) => http.get("/api/v1/invoices", { params: toValue(filter), signal }).then(InvoicePage.parse),
  });
}
```
Composables start with `use`, accept refs/getters (`MaybeRefOrGetter` + `toValue`), return refs, and
clean up listeners/timers in `onScopeDispose`. Without Vue Query: return `{ data, error, loading, refresh }`
and abort the previous request when inputs change.

## State
| Kind | Where |
|---|---|
| Server data | Vue Query / Nuxt `useFetch`/`useAsyncData` / a composable — not a Pinia copy |
| Shareable view state (filters, page) | route query |
| Local UI | `ref` in the component |
| Cross-feature client state (session, preferences) | Pinia setup store |
Pinia: setup-style stores, `storeToRefs` when destructuring, actions own async + error state.

## HTTP and errors
One client (`shared/http`) adding auth, request id, timeout (`AbortSignal.timeout`) and mapping the API
error contract to a typed `ApiError`. Parse responses with schemas. Every view renders loading / error
(with retry) / empty / data. `app.config.errorHandler` + route-level error component report unexpected
errors with request id.

## Forms
VeeValidate + zod (or the UI kit's form rules from the same schema); map server `details[]` onto field
errors; disable submit while pending; keep user input on error.

## Security
No `v-html` with untrusted data (sanitize with DOMPurify if HTML is required); validate URLs bound to
`:href`/`:src`; only `VITE_*`/`NUXT_PUBLIC_*` values reach the browser — no secrets; route guards are UX,
the API enforces authZ; tokens preferably in httpOnly cookies.

## Accessibility
Labels for all inputs, real buttons/links, focus management for dialogs (return focus on close),
`aria-live` for async results, visible focus, contrast ≥ 4.5:1, keyboard path for every action.

## Tests, tag `ITEM.AC-n` in the test title
| AC level | Tool |
|---|---|
| component | Vitest + @testing-library/vue (or Vue Test Utils `mount`) + user-event; query by role/label |
| composable/store | Vitest with `createPinia()`/`setActivePinia`, fake API or MSW |
| API interaction | MSW with real endpoint shapes incl. error contract |
| e2e | Playwright, `getByRole`, no fixed waits |
```ts
it("S5.AC-3 shows the server field error when the invoice number is already used", async () => {
  server.use(http.post("/api/v1/invoices", () => HttpResponse.json(
    { code: "INVOICE_DUPLICATE", message: "Invoice number already used", details: [{ field: "number", message: "Already used" }] },
    { status: 409 })));
  render(InvoiceForm, { global: { plugins: [createTestingPinia(), VueQueryPlugin] } });
  await userEvent.type(screen.getByLabelText("Invoice number"), "INV-1");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Already used")).toBeVisible();
});
```

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| Mutating props | breaks one-way flow, warnings | emit / `defineModel` |
| Destructuring `reactive`/store without `toRefs`/`storeToRefs` | lost reactivity | keep refs |
| `watch` to compute derived state | glitches, extra renders | `computed` |
| Fetch in `watch` without abort | races, stale data wins | abort on cleanup / Vue Query |
| `v-if` + `v-for` on one element | wrong precedence, waste | filtered `computed` |
| `v-html` with data | XSS | text interpolation / DOMPurify |
| Server data copied into Pinia | stale cache, double source | query cache |
| Options + Composition API mixed in one component | hard to follow | one style per component |
| Index as `:key` on dynamic lists | wrong DOM reuse | stable id |

## Verify before `gate build`
`npm run lint && npx vue-tsc --noEmit && npm test` (+ `npx playwright test` when e2e ACs exist).
