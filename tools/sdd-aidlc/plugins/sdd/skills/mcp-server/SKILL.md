---
name: mcp-server
description: Guide for building Model Context Protocol (MCP) servers and integrating MCP clients in the sdd workflow — when to expose a capability as MCP, server structure in TypeScript or Python SDKs, tools vs resources vs prompts, stdio vs Streamable HTTP transport, authentication and per-user authorization, input validation, output shaping, errors, versioning, packaging, and testing with an MCP client and the inspector. Use when a plan adds or changes an MCP server or connects an agent to one.
---

# MCP servers

MCP lets any compatible client (desktop assistants, coding agents, your own agent) use the same tools.
Build one when a capability should be reusable across clients or teams; for a tool only your own agent
uses, a plain in-process tool is simpler. Tool design rules come from `llm-tool-design`; safety from
`agent-safety`. Use the official SDK for the language (`@modelcontextprotocol/sdk` for TS, `mcp` for
Python) and read its current README for exact APIs — the spec evolves.

## 1. What to expose
| MCP primitive | Use for | Controlled by |
|---|---|---|
| Tools | actions and queries the model decides to call | model |
| Resources | read-only context addressed by URI (files, records, schemas) the client/user attaches | application/user |
| Prompts | reusable prompt templates the user picks (slash-command style) | user |
Most servers are tools-first. Keep the tool count small and non-overlapping.

## 2. Structure
```
src/
  server.ts|py        create server, register capabilities, choose transport
  tools/<name>.ts|py  one file per tool: schema + handler (pure, testable without transport)
  domain/             business logic and API clients (no MCP types here)
  auth/               token validation, identity → permissions
tests/
```
TypeScript sketch:
```ts
const server = new McpServer({ name: "billing", version: "1.2.0" });
server.registerTool("search_invoices", {
  description: "Find invoices for the signed-in user's tenant by customer or status. Returns up to 20 summaries + next_cursor. Read-only.",
  inputSchema: { customer: z.string().max(100).optional(), status: z.enum(["open", "paid", "overdue"]).optional(),
                 cursor: z.string().optional() },
  annotations: { readOnlyHint: true },
}, async (args, extra) => {
  const user = requireUser(extra);                       // identity from the transport/auth layer
  const page = await invoices.search(user.tenantId, args);
  return { content: [{ type: "text", text: JSON.stringify(page) }] };
});
```
Python (FastMCP-style, in the `mcp` package):
```python
mcp = FastMCP("billing")

@mcp.tool()
async def search_invoices(customer: str | None = None, status: Literal["open", "paid", "overdue"] | None = None,
                          cursor: str | None = None, ctx: Context = None) -> dict:
    """Find invoices for the signed-in user's tenant by customer or status. Returns up to 20 summaries + next_cursor. Read-only."""
    user = require_user(ctx)
    return await invoices.search(user.tenant_id, customer=customer, status=status, cursor=cursor)
```
(Registration method names differ between SDK versions — check the installed version.)

## 3. Transport
| Transport | Use when | Notes |
|---|---|---|
| stdio | local server launched by the client on the user's machine | logs go to **stderr** only — stdout is the protocol channel; one user per process |
| Streamable HTTP | remote/shared server | authenticate every request; stateless handlers where possible; set request timeouts and body limits; TLS |
Do not build new servers on the older SSE-only transport.

## 4. Auth and authorization (remote servers)
- Use OAuth 2.1 per the MCP authorization spec (the server is a resource server; validate tokens: issuer,
  audience = this server, expiry, scopes). Never accept a token issued for another audience and never
  pass the client's token through to downstream APIs ("token passthrough") — exchange or use the server's
  own credentials scoped to the user.
- Authorize per tool and per record (tenant/ownership) inside the handler; scopes map to tool sets.
- Local stdio servers read credentials from env/OS keychain, never from tool arguments.

## 5. Handlers
- Validate input (schema + business rules); bound sizes; cursor pagination; truncate with hints.
- Return compact JSON text (or structured content where the SDK/clients support it); large blobs as
  resources/links.
- Errors: tool-level failures return a result marked as an error with an actionable message (the model can
  recover); protocol errors only for malformed requests. No stack traces.
- Side effects: annotate (`readOnlyHint`, `destructiveHint`, `idempotentHint`) so clients can ask for
  confirmation — but enforce safety server-side too (idempotency keys, rate limits, audit log).
- Content fetched from outside (web pages, emails, tickets) is untrusted: label it as data in the output.

## 6. Versioning and packaging
Semantic version in server info; additive changes are minor; renaming/removing a tool or a required
parameter is major — keep the old name as an alias for one release. Ship as an npm/PyPI package or
container with a pinned SDK version; document config (env var names only) and required scopes in the README.

## 7. Testing
| Level | How |
|---|---|
| unit | call tool handler functions directly: valid input, each error class, tenant scoping, pagination |
| protocol | in-memory/stdio client from the SDK: `list_tools` matches the snapshot (names, schemas, descriptions), `call_tool` round-trips |
| auth (HTTP) | missing/expired/wrong-audience token → 401; scope missing → 403; other tenant's record → not found |
| manual | MCP Inspector against the running server |
| eval | agent + server on golden tasks (`agent-evals`) for tool choice and argument quality |
Tag deterministic tests `ITEM.AC-n`.

## Review checklist
- [ ] MCP justified (multiple clients) vs an in-process tool.
- [ ] Tools follow `llm-tool-design`; annotations set; schema snapshot test exists.
- [ ] stdio servers never write to stdout except protocol; HTTP servers authenticate every request.
- [ ] Token audience validated; no token passthrough; per-record authorization.
- [ ] Untrusted fetched content labelled; destructive tools idempotent + audited.
- [ ] Version bumped correctly; README lists env var names and scopes.
