---
name: java-spring-boot
description: Java 17+ / Spring Boot 3.x (notes for 4.x) engineering guide for the sdd workflow — module layering, REST controllers, validation, one error contract (ProblemDetail), transactions, JPA/JDBC without N+1, Flyway, configuration properties, security filter chain, outbound HTTP with timeouts, logging, and testing with JUnit 5 + Spring Boot test slices + Testcontainers, AC-tagged. Use when planning, testing, building or reviewing Java/Spring code.
---

# Java + Spring Boot

Read the Spring Boot version in `pom.xml`/`build.gradle` first. Patterns target Boot 3.2+ on Java 17+
(records, sealed types, pattern matching, `RestClient`). Java 21+: virtual threads available
(`spring.threads.virtual.enabled=true`). Boot 4 (Spring 7, Jackson 3): same patterns; check renamed
packages before copying an import. Project conventions win (see `dev-stacks`).

## Layout (package by feature, layered inside)
```
com.acme.invoice/
  api/          InvoiceController, request/response records, InvoiceApiMapper
  application/  InvoiceService (use cases, @Transactional), commands/queries
  domain/       Invoice (entity/aggregate), InvoiceStatus, domain exceptions, invariants
  infra/        InvoiceRepository (JPA/JDBC), external clients, config
```
Dependencies point inward: api → application → domain; infra implements ports the application uses.
Enforce with an ArchUnit test when the project has ArchUnit. Never import `api` types in `domain`.

## Controller — thin, typed, validated
```java
@RestController
@RequestMapping("/api/v1/invoices")
class InvoiceController {
  private final InvoiceService service;
  InvoiceController(InvoiceService service) { this.service = service; }

  @PostMapping
  ResponseEntity<InvoiceResponse> create(@Valid @RequestBody CreateInvoiceRequest req,
                                         UriComponentsBuilder uri) {
    InvoiceResponse created = service.create(req.toCommand());
    return ResponseEntity.created(uri.path("/api/v1/invoices/{id}").build(created.id())).body(created);
  }

  @GetMapping
  PageResponse<InvoiceResponse> list(@RequestParam(defaultValue = "50") @Max(100) int size,
                                     @RequestParam(required = false) String cursor) {
    return service.list(size, cursor);
  }
}

record CreateInvoiceRequest(@NotBlank @Size(max = 40) String number,
                            @NotNull @Positive @Digits(integer = 12, fraction = 2) BigDecimal amount,
                            @NotNull @Size(min = 3, max = 3) String currency) {
  CreateInvoiceCommand toCommand() { return new CreateInvoiceCommand(number, amount, currency); }
}
```
- Constructor injection, `final` fields, package-private classes where possible.
- Records for DTOs; never return JPA entities (lazy-load leaks, over-exposure, accidental writes).
- `@Validated` on the class when validating `@RequestParam`/`@PathVariable` constraints.
- Reject unknown JSON fields on write APIs: `spring.jackson.deserialization.fail-on-unknown-properties=true`
  (Boot's default is false) — only if the project agrees; otherwise note it in review.
- Money: `BigDecimal` + currency, never `double`. Time: `Instant`/`OffsetDateTime` in UTC, inject `Clock`.

## One error contract — ProblemDetail in one place
```java
@RestControllerAdvice
class ApiExceptionHandler {
  private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

  @ExceptionHandler(DomainException.class)
  ProblemDetail domain(DomainException ex) {
    ProblemDetail pd = ProblemDetail.forStatusAndDetail(ex.status(), ex.getMessage());
    pd.setProperty("code", ex.code());                 // stable, e.g. INVOICE_DUPLICATE
    return pd;
  }

  @ExceptionHandler(MethodArgumentNotValidException.class)
  ProblemDetail invalid(MethodArgumentNotValidException ex) {
    ProblemDetail pd = ProblemDetail.forStatus(HttpStatus.BAD_REQUEST);
    pd.setProperty("code", "VALIDATION_FAILED");
    pd.setProperty("errors", ex.getFieldErrors().stream()
        .map(f -> Map.of("field", f.getField(), "message", f.getDefaultMessage())).toList());
    return pd;
  }

  @ExceptionHandler(Exception.class)
  ProblemDetail unexpected(Exception ex) {
    log.error("unhandled error", ex);                  // the one log for this failure
    ProblemDetail pd = ProblemDetail.forStatus(HttpStatus.INTERNAL_SERVER_ERROR);
    pd.setProperty("code", "INTERNAL_ERROR");          // no message/stack to the caller
    return pd;
  }
}
```
Domain exceptions carry `code` + status; services throw them, nothing catches-and-rethrows in between.
Enable `spring.mvc.problemdetails.enabled=true` so framework errors use the same shape.

## Service and transactions
```java
@Service
class InvoiceService {
  @Transactional
  InvoiceResponse create(CreateInvoiceCommand cmd) {
    try {
      Invoice saved = repo.saveAndFlush(Invoice.create(cmd, clock));   // unique (tenant, number) in DB
      events.publishEvent(new InvoiceCreated(saved.id()));              // handled AFTER_COMMIT
      return mapper.toResponse(saved);
    } catch (DataIntegrityViolationException e) {
      throw new DomainException("INVOICE_DUPLICATE", HttpStatus.CONFLICT, "Invoice number already used");
    }
  }
  @Transactional(readOnly = true) PageResponse<InvoiceResponse> list(int size, String cursor) { ... }
}
```
- `@Transactional` on public service methods only; it does not apply to self-invocation or private methods.
- Keep transactions short; no HTTP calls or message sends inside — use `@TransactionalEventListener(phase = AFTER_COMMIT)`
  or an outbox table for side effects that must not be lost.
- Uniqueness via DB constraint, not "exists then insert". Optimistic locking with `@Version` for edits.

## Persistence
- JPA: `spring.jpa.open-in-view=false` (always). Fetch associations `LAZY`; load what a use case needs
  with `@EntityGraph`, a fetch-join query or a DTO projection — that is the N+1 fix.
- Simple read models and bulk writes: `JdbcClient`/`JdbcTemplate` is fine and often clearer.
- Pagination: keyset (`WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?`) for
  large tables; `Pageable` only for small admin lists. Cap page size.
- Schema only through migrations (`data-migrations` skill); `spring.jpa.hibernate.ddl-auto=validate`.

## Configuration
```java
@ConfigurationProperties(prefix = "billing")
@Validated
record BillingProperties(@NotNull URI ledgerUrl, @NotNull Duration timeout, @Min(1) int maxRetries) {}
```
Enable with `@ConfigurationPropertiesScan`. No `@Value` sprinkled through classes. Secrets via env
(`BILLING_LEDGER_TOKEN`) — never in `application.yml` committed values.

## Security (Spring Security 6+)
```java
@Bean SecurityFilterChain api(HttpSecurity http) throws Exception {
  return http.csrf(c -> c.disable())                                  // stateless token API only
      .sessionManagement(s -> s.sessionCreationPolicy(STATELESS))
      .authorizeHttpRequests(a -> a.requestMatchers("/actuator/health/**", "/api/v1/auth/**").permitAll()
                                   .anyRequest().authenticated())
      .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))
      .build();
}
```
Ownership/tenant checks in the service (`invoice.tenantId().equals(currentTenant)` → 404, not 403, to avoid
leaking existence) or `@PreAuthorize` with a bean method. Keep CSRF on for cookie/session apps.
Expose only `health` and `info` actuator endpoints publicly.

## Outbound HTTP
```java
@Bean RestClient ledgerClient(RestClient.Builder b, BillingProperties p) {
  var rf = new SimpleClientHttpRequestFactory();          // or JdkClientHttpRequestFactory / pooled Apache client
  rf.setConnectTimeout(Duration.ofSeconds(2));
  rf.setReadTimeout(p.timeout());
  return b.baseUrl(p.ledgerUrl().toString()).requestFactory(rf).build();
}
```
Every client has timeouts (Boot 3.4+ can also set them via `spring.http.client.*` properties); map
4xx/5xx with `.onStatus(...)` to domain exceptions; retry only idempotent calls (Spring Retry/Resilience4j).

## Logging
SLF4J with parameters (`log.info("invoice created id={} tenant={}", id, tenant)`); request id in MDC via a
filter; JSON output in non-dev profiles (Boot 3.4+: `logging.structured.format.console=ecs`). No
`System.out`, no `e.printStackTrace()`, no logging of request bodies with personal data.

## Tests (JUnit 5 + AssertJ), tag `ITEM.AC-n` in `@DisplayName`
| AC level | Tool |
|---|---|
| unit (domain rules) | plain JUnit, no Spring context |
| web contract (status, body, validation) | `@WebMvcTest(InvoiceController.class)` + `MockMvc`/`MockMvcTester`, service mocked with `@MockitoBean` |
| persistence | `@DataJpaTest` + `@AutoConfigureTestDatabase(replace = NONE)` + Testcontainers Postgres |
| integration (API → DB) | `@SpringBootTest(webEnvironment = RANDOM_PORT)` + Testcontainers (`@ServiceConnection`) + `RestClient`/`TestRestTemplate` |
| architecture | ArchUnit |
```java
@Test @DisplayName("S3.AC-2 duplicate invoice number for the same tenant returns 409 INVOICE_DUPLICATE")
void duplicateNumber() {
  post(invoice("INV-1")).expectStatus(201);
  var res = post(invoice("INV-1"));
  assertThat(res.status()).isEqualTo(409);
  assertThat(res.json("$.code")).isEqualTo("INVOICE_DUPLICATE");
  assertThat(countInvoices("INV-1")).isEqualTo(1);        // the negative: no second row
}
```
Use H2 only if the project already does; prefer the real database engine. Freeze time with an injected
`Clock`. JUnit XML lands in `target/surefire-reports` / `build/test-results`.

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| `@Autowired` fields | hidden deps, untestable | constructor injection |
| Entities in responses | leaks fields, lazy-init errors | response records + mapper |
| `open-in-view` on | queries in the view layer, N+1 | `false`, fetch in the service |
| `@Transactional` on private/self-called methods | silently no transaction | public method on another bean |
| HTTP call inside a transaction | long locks, partial failure | after-commit listener / outbox |
| `catch (Exception e) { log; throw new RuntimeException(e) }` per layer | duplicate logs, lost codes | domain exception, one handler |
| `findAll()` then filter in Java | memory + slow | query with filter + limit |
| String-built JPQL/SQL | injection | parameters / Criteria |
| `double` for money, `LocalDateTime.now()` | rounding, untestable time | `BigDecimal`, injected `Clock` |
| `ddl-auto=update` | drift, no review | migrations + `validate` |

## Verify before `gate build`
`./mvnw -q verify` (or `./gradlew check`) — compiles with `-Werror` if configured, runs tests, static
checks (Spotless/Checkstyle/SpotBugs/Error Prone when present). Fix warnings in files you touched.
