---
name: claude-api-agents
description: Implementation guide for Claude-powered features and agents in Python and TypeScript for the sdd workflow — official SDK clients, model/effort/thinking settings, the SDK tool runner and a correct manual tool loop (all stop reasons incl. pause_turn, max_tokens, refusal), parallel tool results, structured outputs, streaming, prompt caching, context editing/compaction for long runs, typed error handling and retries, batches, token counting, testing with recorded responses. Use when writing or reviewing code that calls the Claude API.
---

# Claude API — implementation

**API details change often.** Before writing code, load the built-in `claude-api` skill if it is available
(it carries the current model table, parameter shapes and per-language SDK docs) or check the live docs.
The patterns below are stable; exact parameter names and model ids must come from that reference, never
from memory. Design decisions come from `ai-agent-design`.

## 1. Client and config
- Use the official SDK (`anthropic` for Python, `@anthropic-ai/sdk` for TS). No raw HTTP, no
  OpenAI-compatible shims, no hand-written types for SDK objects (`MessageParam`, `ToolUseBlock` exist).
- One client per process, created at start-up; credentials resolved by the SDK from env/profile — never
  in code, logs or prompts.
- Model id, effort, max tokens, timeouts and retries live in typed config:
```python
class LlmSettings(BaseSettings):
    model: str = "claude-opus-5-5"        # take the current default from the claude-api reference
    effort: Literal["low", "medium", "high", "xhigh", "max"] = "high"
    max_tokens: int = 16000
    timeout_s: float = 120
    max_retries: int = 2
```
- Current models use adaptive thinking (`thinking={"type": "adaptive"}`) and `output_config={"effort": ...}`;
  fixed thinking budgets, `temperature`/`top_p` and assistant prefill are rejected on current models.
  Check the reference for the model you configure.

## 2. Prefer the tool runner
Python:
```python
from anthropic import Anthropic, beta_tool
client = Anthropic()

@beta_tool
def get_invoice(invoice_id: str) -> str:
    """Fetch one invoice by id. Returns JSON with number, amount, currency, status.

    Args:
        invoice_id: The invoice UUID, e.g. 3f2c...; never a number like INV-1.
    """
    return json.dumps(invoice_service.get(invoice_id))

runner = client.beta.messages.tool_runner(
    model=settings.model, max_tokens=settings.max_tokens,
    tools=[get_invoice], messages=[{"role": "user", "content": question}],
)
final = runner.until_done()
```
TypeScript:
```ts
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
const getInvoice = betaZodTool({
  name: "get_invoice",
  description: "Fetch one invoice by id. Returns JSON with number, amount, currency, status.",
  inputSchema: z.object({ invoiceId: z.string().uuid().describe("Invoice UUID, never a number like INV-1") }),
  run: async ({ invoiceId }) => JSON.stringify(await invoiceService.get(invoiceId)),
});
const final = await client.beta.messages.toolRunner({ model, max_tokens, tools: [getInvoice], messages });
```
Approval gates and error interception go inside the tool function (return "user declined" / an error
result) or in the runner's per-iteration hook — a manual loop is not needed for human-in-the-loop.

## 3. Manual loop — handle every stop reason
```python
for turn in range(settings.max_turns):
    resp = client.messages.create(model=..., max_tokens=..., tools=tools, messages=messages,
                                  thinking={"type": "adaptive"}, output_config={"effort": settings.effort})
    messages.append({"role": "assistant", "content": resp.content})   # full content, unchanged
    match resp.stop_reason:
        case "end_turn":   return final_text(resp)
        case "pause_turn": continue                                   # server tool paused: re-send
        case "max_tokens": raise AgentError("TRUNCATED", "response hit max_tokens")
        case "refusal":    raise AgentError("REFUSED", str(resp.stop_details))
        case "tool_use":
            calls = [b for b in resp.content if b.type == "tool_use"]
            results = run_concurrently(calls)          # each -> {"type":"tool_result","tool_use_id":id,"content":..., "is_error"?}
            messages.append({"role": "user", "content": results})       # ALL results in ONE message
raise AgentError("TURN_LIMIT", f"stopped after {settings.max_turns} turns")
```
Rules: append `resp.content` as returned (thinking and compaction blocks must survive); never drop a
failed tool — return `is_error: True` with a useful message; return parallel results together; parse tool
inputs as JSON objects (never string-match); validate inputs against the schema before executing.
Forced `tool_choice` (`any`/`tool`) is rejected on current models — use `auto`, name the tool in the
prompt, and `strict: true` on the tool definition (schema with `additionalProperties: false`).

## 4. Structured outputs
For "return JSON" use structured outputs, not prompt instructions or prefill:
```python
resp = client.messages.parse(model=..., max_tokens=..., messages=msgs, output_format=TicketTriage)  # Pydantic model
triage: TicketTriage = resp.parsed_output
```
TS: `client.messages.parse({ ..., output_config: { format: zodOutputFormat(Schema) } })` — `parsed_output`
can be null when parsing fails, so guard it. Still validate business rules after parsing.

## 5. Streaming and long outputs
Stream for chat UIs, long inputs/outputs or large `max_tokens` (non-streaming large requests hit HTTP
timeouts); use `stream.get_final_message()` / `finalMessage()` when you only need the result. With
client tools in a streaming request and eager input streaming on, validate each parsed tool input
before running it.

## 6. Cost and latency levers (in order)
1. **Prompt caching**: stable prefix first (tools → system → static docs), volatile data last; verify
   `usage.cache_read_input_tokens > 0` on repeat calls. Timestamps/ids in the system prompt silently kill it.
2. **Context hygiene**: clear old tool results (context editing), compact long sessions, return
   compact tool outputs.
3. **Effort**: lower effort for routine routes; measure with the eval before lowering defaults.
4. **Batches** for offline bulk work (async, cheaper); results arrive in any order — key by `custom_id`.
5. Smaller model for sub-tasks only after the eval shows parity.
Count tokens with the API's count-tokens endpoint, not a third-party tokenizer.

## 7. Errors and retries
Catch most-specific first: not-found/bad-request (do not retry; fix the request) → rate-limit
(retry after `retry-after`) → other status errors → connection errors. The SDK already retries
408/409/429/5xx (`max_retries`); do not wrap another retry loop around it. Map failures to the app's
error contract (`LLM_UNAVAILABLE`, `LLM_REFUSED`, `LLM_TRUNCATED`) and degrade gracefully (queue, fallback
message, human handoff). Use the provider's server-side refusal fallback option where the reference
recommends it.

## 8. Testing
| Level | How |
|---|---|
| unit | inject a fake `LlmClient` returning canned `Message` objects (incl. tool_use, refusal, max_tokens, pause_turn); test the loop, tool dispatch, approval gates, budget limits |
| contract | record real responses once (VCR-style cassettes, secrets scrubbed) and replay; assert request shape (model from config, tools, cache_control placement) |
| eval | the golden set via `agent-evals` — the only place real model quality is judged |
Tag deterministic tests `ITEM.AC-n`; eval ACs are covered by `/sdd:eval`. Never call the live API in unit tests.

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| Model id literals scattered in code | stale ids, risky upgrades | one config value |
| Appending only the text of a response | loses tool/thinking/compaction state | append `resp.content` |
| Ignoring `max_tokens`/`refusal`/`pause_turn` | silent truncation, loops | handle every stop reason |
| Tool results split across messages | degrades parallel tool use | one user message with all results |
| Dropping a failed tool call | model loops or hallucinates | `is_error` result |
| "Respond in JSON" + regex parse | brittle | structured outputs |
| `datetime.now()` in system prompt | cache never hits | put volatile data last |
| Own retry loop over the SDK's | retry storms | configure `max_retries` |
| Live API in unit tests | flaky, costly, leaks data | fakes + recorded cassettes |
