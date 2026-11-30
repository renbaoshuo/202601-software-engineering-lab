import asyncio
import json
import re
import time
import uuid
from collections.abc import AsyncIterator
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from sqlglot import exp, parse
from sqlglot.errors import ParseError, TokenError

from .contracts import SeedSqlText, SqlText
from .knowledge import search_knowledge
from .models import MODEL_SLOTS, ModelConfig, ModelFailure, complete, function_tool, model_client
from .sandbox import execute_sql, inspect_sample

TURN_LIMIT = 8
TOOL_LIMIT = 12
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1800)]
LongText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]


class Workspace(BaseModel):
    model_config = ConfigDict(extra="forbid")

    problem: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6000)]
    sample: Annotated[str, StringConstraints(strip_whitespace=True, max_length=16_384)] = ""
    expected_output: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8000)] = ""
    seed_sql: SeedSqlText = ""
    sql: Annotated[str, StringConstraints(strip_whitespace=True, max_length=16_384)] = ""


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: ShortText


class AgentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: ModelConfig = Field(alias="model_config")
    workspace: Workspace
    messages: list[Message] = Field(default_factory=list, max_length=8)
    follow_up: ShortText | None = None


class Diagnosis(BaseModel):
    summary: ShortText
    user_sql_issues: list[ShortText] = Field(default_factory=list, max_length=8)
    final_sql: SqlText | None = None
    explanation: LongText
    edge_cases: list[ShortText] = Field(default_factory=list, max_length=6)
    evidence_ids: list[str] = Field(default_factory=list, max_length=12)
    knowledge_ids: list[str] = Field(default_factory=list, max_length=8)
    verification: Literal["passed", "partial", "still_has_issue"] = "partial"


SQL_ARGUMENT = {"sql": {"type": "string", "description": "SQLite query or DML/DDL statement(s) to inspect or run."}}
TOOLS = [
    function_tool(
        "setup_sample_db",
        "Build and validate the in-memory SQLite sample database from CREATE TABLE / INSERT statements. "
        "Call this first when sample data is provided as text/DDL so subsequent execute_sql calls run against it.",
        {"seed_sql": {"type": "string", "description": "SQLite DDL (CREATE TABLE) and DML (INSERT) statements."}},
    ),
    function_tool("analyze_sql", "Parse SQLite statement(s) statically and detect syntax issues or common pitfalls.", SQL_ARGUMENT),
    function_tool(
        "execute_sql",
        "Execute SQLite statement(s) (SELECT/WITH or INSERT/UPDATE/DELETE/CREATE/ALTER/DROP) in a fresh isolated in-memory copy of the sample database. "
        "For modification statements without result rows, returns affected_rows and post-modification table snapshots.",
        SQL_ARGUMENT,
    ),
    function_tool(
        "search_sql_knowledge", "Find referenced SQLite rules using relevant search terms.",
        {"query": {"type": "string", "description": "Specific rule or error keywords."}},
    ),
]
TOOL_NAMES = {tool["function"]["name"] for tool in TOOLS}

DOMAIN_PROMPT = """You are QueryPilot, an expert SQLite tutoring and debugging assistant. Respond in Simplified Chinese.
The user gives you a SQL problem statement (`problem`), optional sample schema/data (`sample`), optional expected output (`expected_output`), optional existing SQLite seed (`seed_sql`), and an optional draft SQL (`sql`, which may be buggy or empty), plus an optional `follow_up` question.

Follow this disciplined debugging workflow:
1. If `sample` is provided and `seed_sql` is empty (or needs updating), convert the sample tables and rows into clean SQLite CREATE TABLE + INSERT statements and call `setup_sample_db`. If `seed_sql` is already present, you may inspect or reuse it directly.
2. If the user provided `sql`, call `analyze_sql` and `execute_sql` on the user's SQL to reproduce actual errors or discrepancies against `expected_output` and `problem`.
3. Use `search_sql_knowledge` when relevant SQLite rules apply (e.g., NULL comparison, LEFT JOIN filtering, GROUP BY).
4. Write a clean, idiomatic SQLite solution (`final_sql`) and ALWAYS run `execute_sql` on your `final_sql` to verify it executes without errors and matches `expected_output` / `problem`. If it does not match, keep iterating until it passes.
5. After finishing tool calls, return ONE JSON object (no markdown outside JSON) with keys:
   - summary: concise 1-2 sentence conclusion
   - user_sql_issues: array of specific bugs/issues found in the user's draft SQL (empty array if no user SQL or no issues)
   - final_sql: the verified, complete SQLite query answering the problem (or null if impossible)
   - explanation: clear, structured step-by-step explanation of how the solution works and why the fixes matter
   - edge_cases: array of caveats, edge cases, or verification limitations
   - evidence_ids: array of call_id values from tool results you relied on
   - knowledge_ids: array of IDs from `search_sql_knowledge` matches only
   - verification: "passed" (final_sql executed cleanly and matches problem + expected_output), "partial" (no executable sample or incomplete verification), or "still_has_issue" (could not resolve).
Never claim a query was executed or passed without matching `execute_sql` evidence."""


def normalize_sql(sql: str) -> str:
    return re.sub(r"\s+", " ", sql.strip().rstrip(";")).strip().lower()


def analyze_sql(sql: str) -> dict:
    try:
        nodes = [node for node in parse(sql, read="sqlite") if node is not None]
    except ParseError as exc:
        issue = exc.errors[0]["description"] if exc.errors else "无法解析该 SQL"
        return {"parsed": False, "message": issue}
    except TokenError:
        return {"parsed": False, "message": "SQL 包含无法解析的标记。"}
    if not nodes:
        return {"parsed": False, "message": "未检测到有效 SQL 语句。"}
    hints = []
    tables = set()
    for node in nodes:
        if any(isinstance(side, exp.Null)
               for comparison in node.find_all(exp.EQ, exp.NEQ)
               for side in (comparison.this, comparison.expression)):
            hints.append("与 NULL 比较应使用 IS NULL 或 IS NOT NULL。")
        if node.args.get("where") and any(join.side == "LEFT" for join in node.find_all(exp.Join)):
            hints.append("核对 WHERE 条件是否意外过滤了 LEFT JOIN 保留的 NULL 行。")
        for item in node.find_all(exp.Table):
            if item.name:
                tables.add(item.name)
    return {
        "parsed": True,
        "kinds": [node.key for node in nodes],
        "tables": sorted(tables)[:20],
        "hints": list(dict.fromkeys(hints)),
    }


def tool_result(name: str, arguments: dict, state: dict) -> tuple[bool, dict]:
    if not isinstance(arguments, dict):
        return False, {"message": "工具参数必须是 JSON 对象。"}
    if name == "setup_sample_db" and set(arguments) == {"seed_sql"}:
        seed = arguments["seed_sql"]
        if isinstance(seed, str) and seed.strip() and len(seed) <= 32_768:
            output = inspect_sample(seed).model_dump()
            if output["status"] == "ok":
                state["seed_sql"] = seed.strip()
                output["seed_sql"] = state["seed_sql"]
                return True, output
            return False, output
    if name in {"analyze_sql", "execute_sql"} and set(arguments) == {"sql"}:
        sql = arguments["sql"]
        if isinstance(sql, str) and sql.strip() and len(sql) <= 16_384:
            if name == "analyze_sql":
                return True, analyze_sql(sql)
            output = execute_sql(state["seed_sql"], sql).model_dump()
            if "rows" in output:
                rows = output.pop("rows")
                preview = [[cell[:240] if isinstance(cell, str) else cell for cell in row[:40]] for row in rows[:12]]
                output["row_count"] = len(rows)
                output["preview"] = preview
                columns = output["columns"]
                output["columns"] = [col[:120] for col in columns[:40]]
                output["preview_truncated"] = preview != rows or output["columns"] != columns
            if "results" in output:
                compact_results = []
                for item in output["results"][:10]:
                    item_rows = item.get("rows") or []
                    item_preview = [[cell[:240] if isinstance(cell, str) else cell for cell in row[:40]] for row in item_rows[:8]]
                    compact_results.append({
                        "index": item["index"],
                        "sql": item["sql"],
                        "columns": [col[:120] for col in (item.get("columns") or [])[:40]],
                        "row_count": len(item_rows),
                        "preview": item_preview,
                        "truncated": bool(item.get("truncated") or item_preview != item_rows),
                        "affected_rows": item.get("affected_rows"),
                    })
                output["results"] = compact_results
            return output["status"] in {"ok", "empty"}, output
    if name == "search_sql_knowledge" and set(arguments) == {"query"}:
        query = arguments["query"]
        if isinstance(query, str) and query.strip() and len(query) <= 600:
            return True, {"matches": [entry.model_dump(exclude={"keywords"}) for entry in search_knowledge(query)]}
    return False, {"message": "工具名称或参数无效。"}


def redact(value, credential: str):
    if isinstance(value, str):
        return value.replace(credential, "[已隐藏]")
    if isinstance(value, list):
        return [redact(item, credential) for item in value]
    if isinstance(value, dict):
        return {key: redact(item, credential) for key, item in value.items()}
    return value


def load_diagnosis(content: str | None) -> Diagnosis:
    text = (content or "").strip()
    if text.startswith("```") and text.endswith("```"):
        text = text.partition("\n")[2][:-3].strip()
    try:
        return Diagnosis.model_validate_json(text)
    except ValidationError:
        raise ModelFailure("model_format", "模型没有返回可读取的结构化解析。已完成的调试步骤仍可查看。") from None


def call_parts(call, number: int) -> tuple[dict, str, dict | None]:
    if not isinstance(call, dict):
        raise ModelFailure("model_format", "模型返回的工具调用格式不兼容。")
    function = call.get("function")
    identifier = call.get("id")
    if (call.get("type") != "function" or not isinstance(function, dict)
            or not isinstance(identifier, str) or not 1 <= len(identifier) <= 160):
        raise ModelFailure("model_format", "模型返回的工具调用格式不兼容。")
    name = function.get("name")
    if not isinstance(name, str) or not 1 <= len(name) <= 64:
        name = "unknown_tool"
    raw = function.get("arguments")
    try:
        args = json.loads(raw) if isinstance(raw, str) and len(raw) <= 40_960 else None
    except ValueError:
        args = None
    normalized = {"type": "function", "id": identifier, "function": {
        "name": name, "arguments": raw if isinstance(raw, str) and len(raw) <= 40_960 else "{}",
    }}
    return normalized, f"t{number}", args


def prompt_tokens(value) -> int:
    raw = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
    return (len(raw) + 2) // 3


def workspace_context(request: AgentRequest, prompt: str, tools: list[dict]) -> list[dict]:
    workspace = request.workspace.model_dump()
    if request.follow_up:
        workspace["follow_up"] = request.follow_up
    system = {"role": "system", "content": prompt}
    history_as_context = request.model.is_deepseek and bool(tools)

    def build(history: list[dict]) -> list[dict]:
        context = workspace
        if history_as_context and history:
            context = {**workspace, "prior_messages": history}
        final = {"role": "user", "content": json.dumps(context, ensure_ascii=False)}
        return [system, *([] if history_as_context else history), final]

    available = request.model.context_length - request.model.max_output_tokens - 128
    prior = []
    messages = build(prior)
    for message in reversed(request.messages):
        candidate = [message.model_dump(), *prior]
        updated = build(candidate)
        if prompt_tokens([updated, tools]) > available:
            break
        prior, messages = candidate, updated
    return messages


async def diagnosis_events(
    request: AgentRequest, *, tools: list[dict] = TOOLS, prompt: str = DOMAIN_PROMPT,
) -> AsyncIterator[str]:
    request_id = uuid.uuid4().hex
    sequence = 0

    def send(event, **fields):
        nonlocal sequence
        sequence += 1
        data = json.dumps({"request_id": request_id, "sequence": sequence, **fields}, ensure_ascii=False)
        return f"event: {event}\ndata: {data}\n\n"

    yield send("start")
    if MODEL_SLOTS.locked():
        yield send("error", code="busy", message="调试请求较多，请稍后重试。")
        return

    credential = request.model.api_key.get_secret_value()
    messages = workspace_context(request, prompt, tools)
    input_budget = request.model.context_length - request.model.max_output_tokens - 128
    allowed_tools = TOOL_NAMES if tools is TOOLS else {tool["function"]["name"] for tool in tools}
    evidence = {}
    knowledge = {}
    executed_runs: dict[str, dict] = {}
    state = {"seed_sql": request.workspace.seed_sql}
    try:
        async with MODEL_SLOTS, model_client() as client, asyncio.timeout(request.model.diagnosis_seconds):
            for _ in range(TURN_LIMIT):
                if prompt_tokens([messages, tools]) > input_budget:
                    raise ModelFailure("context_budget", "当前上下文长度不足，请提高模型上下文长度或精简题面和样例。")
                answer = await complete(client, request.model, messages, tools=tools)
                calls = answer.get("tool_calls") or []
                if not calls:
                    diagnosis = load_diagnosis(answer.get("content"))
                    diagnosis.evidence_ids = list(dict.fromkeys(ref for ref in diagnosis.evidence_ids if ref in evidence))
                    if diagnosis.final_sql:
                        final_run = executed_runs.get(normalize_sql(diagnosis.final_sql))
                        if final_run and final_run.get("code") in {"sql_error", "disallowed"}:
                            diagnosis.verification = "still_has_issue"
                        elif diagnosis.verification == "passed" and (
                            not final_run
                            or final_run["status"] not in {"ok", "empty"}
                            or final_run.get("truncated")
                            or final_run.get("preview_truncated")
                        ):
                            diagnosis.verification = "partial"
                            diagnosis.edge_cases = [
                                *diagnosis.edge_cases[:5],
                                "最终 SQL 未在完整样例数据上完成实测验证，请结合实际数据复核。",
                            ]
                    elif diagnosis.verification == "passed":
                        diagnosis.verification = "partial"

                    result = diagnosis.model_dump(exclude={"knowledge_ids"})
                    result["knowledge_refs"] = [
                        knowledge[ref] for ref in dict.fromkeys(diagnosis.knowledge_ids) if ref in knowledge
                    ]
                    if state["seed_sql"]:
                        result["resolved_seed_sql"] = state["seed_sql"]
                    result = redact(result, credential)
                    result["verification"] = diagnosis.verification
                    yield send("diagnosis", result=result)
                    yield send("done")
                    return

                if not tools:
                    raise ModelFailure("tool_unavailable", "工具调用未启用。")
                if len(calls) + len(evidence) > TOOL_LIMIT:
                    raise ModelFailure("tool_limit", "调试达到工具调用上限，可补充更清晰的样例后重试。")
                parts = [call_parts(call, len(evidence) + n) for n, call in enumerate(calls, 1)]
                assistant = {"role": "assistant", "content": answer.get("content"), "tool_calls": [part[0] for part in parts]}
                if answer.get("reasoning_content") is not None:
                    assistant["reasoning_content"] = answer["reasoning_content"]
                messages.append(assistant)
                for normalized, call_id, args in parts:
                    name = normalized["function"]["name"]
                    public_name = name if name in allowed_tools else "unknown_tool"
                    source = None
                    if isinstance(args, dict):
                        if isinstance(args.get("sql"), str):
                            source = args["sql"]
                        elif isinstance(args.get("seed_sql"), str):
                            source = args["seed_sql"]
                    yield send("tool_started", call_id=call_id, name=public_name, sql=redact(source, credential))
                    started = time.monotonic()
                    try:
                        ok, outcome = await asyncio.to_thread(tool_result, public_name, args, state)
                    except Exception:
                        ok, outcome = False, {"message": "工具执行失败，可结合其他证据继续调试。"}
                    if public_name == "execute_sql" and source and "status" in outcome:
                        executed_runs[normalize_sql(source)] = outcome
                    if public_name == "search_sql_knowledge" and ok:
                        knowledge.update((entry["id"], entry) for entry in outcome["matches"])
                    public_outcome = redact(outcome, credential)
                    for fixed_field in ("status", "code"):
                        if fixed_field in outcome:
                            public_outcome[fixed_field] = outcome[fixed_field]
                    outcome = public_outcome
                    evidence[call_id] = outcome
                    yield send("tool_result", call_id=call_id, name=public_name,
                               status="ok" if ok else "error", elapsed_ms=round((time.monotonic() - started) * 1000, 2),
                               details=outcome)
                    messages.append({"role": "tool", "tool_call_id": normalized["id"],
                                     "content": json.dumps({"call_id": call_id, **outcome}, ensure_ascii=False)})
            raise ModelFailure("turn_limit", "调试达到模型轮数上限，可缩小问题后重试。")
    except ModelFailure as exc:
        yield send("error", code=exc.code, message=str(exc))
    except TimeoutError:
        yield send("error", code="timeout", message="调试耗时过长，请重试。")
