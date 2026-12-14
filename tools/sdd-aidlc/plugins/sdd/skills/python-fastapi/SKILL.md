---
name: python-fastapi
description: Python 3.11+ / FastAPI + Pydantic v2 backend guide for the sdd workflow — routers/services/repositories layering, request/response models with strict validation, dependency injection with Depends/Annotated, one exception handler and error contract, async vs sync rules, SQLAlchemy 2.0 (async) sessions and transactions without N+1, Alembic, pydantic-settings config, auth dependencies, httpx with timeouts, structured logging, and testing with pytest + httpx AsyncClient + Testcontainers, AC-tagged. Use when planning, testing, building or reviewing Python/FastAPI code.
---

# Python + FastAPI

Read `pyproject.toml` (Python, FastAPI, Pydantic major version, SQLAlchemy, tooling: uv/poetry/pip,
ruff, mypy/pyright). Patterns target Pydantic v2 and SQLAlchemy 2.0. On Pydantic v1 use the v1 API the
project uses — do not mix. Project conventions win (see `dev-stacks`).

## Layout
```
app/
  main.py               create_app(): routers, handlers, middleware, lifespan
  config.py             Settings (pydantic-settings)
  db.py                 engine, session factory, get_session dependency
  errors.py             AppError + handlers
  invoices/
    router.py           HTTP only
    schemas.py          Pydantic request/response models
    service.py          use cases, transactions
    repository.py       queries
    models.py           SQLAlchemy ORM models
tests/
```
Type hints everywhere; `mypy --strict` or pyright on new modules; ruff for lint + format.

## Models and validation
```python
class CreateInvoice(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    number: Annotated[str, StringConstraints(min_length=1, max_length=40)]
    amount: Annotated[Decimal, Field(gt=0, max_digits=14, decimal_places=2)]
    currency: Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]

class InvoiceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    number: str
    amount: Decimal
    currency: str
    created_at: datetime
```
Separate in/out models; never return ORM objects directly without `response_model`. `extra="forbid"`
on write models. Money as `Decimal`, timestamps timezone-aware UTC.

## Router — thin, typed dependencies
```python
SessionDep = Annotated[AsyncSession, Depends(get_session)]
UserDep = Annotated[CurrentUser, Depends(current_user)]

@router.post("/api/v1/invoices", status_code=201, response_model=InvoiceOut)
async def create_invoice(body: CreateInvoice, session: SessionDep, user: UserDep, response: Response):
    invoice = await service.create(session, user.tenant_id, body)
    response.headers["Location"] = f"/api/v1/invoices/{invoice.id}"
    return invoice

@router.get("/api/v1/invoices", response_model=Page[InvoiceOut])
async def list_invoices(session: SessionDep, user: UserDep,
                        limit: Annotated[int, Query(ge=1, le=100)] = 50, cursor: str | None = None):
    return await service.list(session, user.tenant_id, limit, cursor)
```

## Async vs sync — the #1 FastAPI bug
- `async def` endpoints must only `await` non-blocking I/O (async DB driver, `httpx.AsyncClient`).
  A blocking call (`requests`, sync DB driver, `time.sleep`, heavy CPU) inside `async def` freezes every
  request on that worker.
- Blocking library you cannot replace → make the endpoint plain `def` (runs in the threadpool) or wrap
  with `await anyio.to_thread.run_sync(fn)`. CPU-heavy work → a job queue / process pool.

## One error contract
```python
class AppError(Exception):
    def __init__(self, code: str, status: int, message: str, details: list[dict] | None = None):
        self.code, self.status, self.message, self.details = code, status, message, details

def install_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def app_error(request: Request, exc: AppError):
        return JSONResponse(status_code=exc.status, content={"code": exc.code, "message": exc.message,
                            "details": exc.details, "requestId": request.state.request_id})

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        details = [{"field": ".".join(map(str, e["loc"][1:])), "message": e["msg"]} for e in exc.errors()]
        return JSONResponse(status_code=400, content={"code": "VALIDATION_FAILED", "message": "Invalid request",
                            "details": details, "requestId": request.state.request_id})

    @app.exception_handler(Exception)
    async def unexpected(request: Request, exc: Exception):
        log.exception("unhandled error")                       # the one log for this failure
        return JSONResponse(status_code=500, content={"code": "INTERNAL_ERROR", "message": "Internal error",
                            "requestId": request.state.request_id})
```
FastAPI's default validation status is 422; return 400 only if the spec says so — match the spec's ERR items.

## Database (SQLAlchemy 2.0 async)
```python
async def get_session() -> AsyncIterator[AsyncSession]:
    async with session_factory() as session:
        yield session

async def create(session: AsyncSession, tenant_id: UUID, data: CreateInvoice) -> Invoice:
    invoice = Invoice(tenant_id=tenant_id, **data.model_dump())
    session.add(invoice)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise AppError("INVOICE_DUPLICATE", 409, "Invoice number already used")
    return invoice
```
- `expire_on_commit=False` on the async session factory; no lazy loading in async code — use
  `selectinload`/`joinedload` explicitly (lazy load raises `MissingGreenlet` and hides N+1).
- `select()` 2.0 style with bound parameters; never f-string SQL. `text()` only with `:params`.
- Uniqueness via DB constraint; optimistic locking via `version_id_col` for edits.
- Schema via Alembic migrations only (`data-migrations` skill); never `create_all()` outside tests.

## Config
```python
class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="APP_", env_file=None)
    database_url: PostgresDsn
    ledger_url: HttpUrl
    ledger_timeout_s: float = 3.0
    cors_origins: list[str] = []
settings = Settings()   # fails at import with all missing/invalid values
```
Secrets from env/secret store only; `SecretStr` for tokens so they never print.

## Security
Auth as a dependency on the router (`APIRouter(dependencies=[Depends(current_user)])`), public routes
explicit; tenant/ownership checked in the service (return 404 for other tenants' records); CORS allow-list
from settings; passwords with `argon2-cffi`/`bcrypt`; `secrets.compare_digest` for token comparison; no
`pickle`/`yaml.load`/`eval` on input (`yaml.safe_load` only); disable `/docs` in production if the API is private.

## Outbound HTTP
One `httpx.AsyncClient` per app (created in `lifespan`, closed on shutdown) with
`timeout=httpx.Timeout(settings.ledger_timeout_s, connect=2.0)`; `raise_for_status` mapped to `AppError`;
retries (tenacity/stamina) only for idempotent calls with backoff + jitter.

## Logging
`structlog` or stdlib `logging` with a JSON formatter; request-id middleware binds `request_id` into the
log context; `log.info("invoice_created", invoice_id=..., tenant_id=...)`; never log secrets or bodies
with personal data; `log.exception` once at the handler.

## Tests (pytest), tag `ITEM.AC-n` in the docstring or a comment above
| AC level | Tool |
|---|---|
| unit | pytest on services/pure functions |
| API/contract | `httpx.AsyncClient(transport=ASGITransport(app=app))` + `pytest-asyncio`/anyio; `app.dependency_overrides` for auth |
| integration with DB | Testcontainers Postgres, Alembic upgrade once per session, transaction-per-test rollback or truncate |
| outbound | `respx` for httpx |
```python
async def test_duplicate_invoice_returns_409(client, tenant_a):
    """S3.AC-2: duplicate invoice number for the same tenant returns 409 INVOICE_DUPLICATE"""
    assert (await client.post("/api/v1/invoices", json=body("INV-1"), headers=tenant_a)).status_code == 201
    res = await client.post("/api/v1/invoices", json=body("INV-1"), headers=tenant_a)
    assert res.status_code == 409
    assert res.json()["code"] == "INVOICE_DUPLICATE"
    assert await count_invoices(tenant_a, "INV-1") == 1
```
Freeze time (`time-machine`/injected clock); `pytest -q --junitxml=reports/junit.xml`.

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| Blocking call in `async def` | stalls the event loop | async lib / `def` endpoint / `to_thread` |
| Lazy relationship access in async | `MissingGreenlet`, N+1 | `selectinload` |
| ORM object returned without `response_model` | leaks columns | Out model |
| `extra` allowed on write models | mass assignment | `extra="forbid"` |
| f-string SQL | injection | bound params |
| `except Exception: pass` / bare `except:` | hidden failures | specific exceptions, AppError |
| `os.environ[...]` scattered | late, untyped failures | `Settings` |
| New `httpx.Client` per request, no timeout | socket exhaustion, hangs | shared client in lifespan |
| Mutable default args / module-level session | shared state bugs | dependencies |
| `float` for money | rounding | `Decimal` |

## Verify before `gate build`
`ruff check . && ruff format --check . && mypy app && pytest -q` (use the project's runner: `uv run …` /
`poetry run …`).
