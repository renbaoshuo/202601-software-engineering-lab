import asyncio
import json
import re
import time
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .contracts import Table
from .models import MODEL_SLOTS, ModelConfig, ModelFailure, complete, model_client
from .sandbox import inspect_sample


class BuildSampleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: ModelConfig = Field(alias="model_config")
    problem: Annotated[str, StringConstraints(strip_whitespace=True, max_length=6000)] = ""
    sample: Annotated[str, StringConstraints(strip_whitespace=True, max_length=16_384)] = ""
    expected_output: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8000)] = ""

    @model_validator(mode="after")
    def require_content(self):
        if not self.problem and not self.sample:
            raise ValueError("请至少提供题面描述或样例数据。")
        return self


class BuildSampleSuccess(BaseModel):
    status: Literal["ok"]
    seed_sql: str
    expected_output: str = ""
    tables: list[Table]
    source: Literal["direct", "ai"]
    elapsed_ms: float


class BuildSampleFailure(BaseModel):
    status: Literal["error", "timeout"]
    code: str
    message: str
    elapsed_ms: float


BuildSampleResult = BuildSampleSuccess | BuildSampleFailure

SAMPLE_BUILDER_PROMPT = """You are a SQLite schema & sample data extractor/generator.
Given a SQL problem description (`problem`), optional sample tables/data (`sample`), and optional `expected_output`, return ONE JSON object (no markdown outside JSON) with keys:
- "seed_sql": valid, self-contained SQLite DDL (CREATE TABLE) and DML (INSERT INTO) statements to build the exact in-memory test database.
- "expected_output": the expected query result table/output extracted from `problem` (or kept from `expected_output` if already given; empty string if none is mentioned).

Rules for `seed_sql`:
1. Preserve exact table names, column names, types, primary/foreign keys, and sample rows described in `sample` or `problem`.
2. If `problem` describes tables without explicit sample rows, synthesize 4-6 realistic, edge-case-covering sample rows per table.
3. Use standard SQLite syntax only (no MySQL ENGINE/CHARSET/AUTO_INCREMENT; use INTEGER PRIMARY KEY; no SELECT queries, no ATTACH or PRAGMA).
4. Ensure every SQL statement ends with a semicolon."""


def extract_builder_output(content: str | None) -> tuple[str, str]:
    text = (content or "").strip()
    if text.startswith("```") and text.endswith("```"):
        text = text.partition("\n")[2][:-3].strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict) and isinstance(parsed.get("seed_sql"), str):
            expected = parsed.get("expected_output")
            return parsed["seed_sql"].strip(), expected.strip() if isinstance(expected, str) else ""
    except ValueError:
        pass
    fence = re.search(r"```(?:sql|sqlite)?\s*\n([\s\S]*?)```", content or "", re.I)
    if fence:
        return fence.group(1).strip(), ""
    return text.strip(), ""


async def build_sample_db(request: BuildSampleRequest) -> BuildSampleResult:
    started = time.monotonic()

    # Fast path: if sample already looks like SQL DDL/DML and passes sandbox inspection, use it directly.
    if request.sample and re.search(r"\bCREATE\s+TABLE\b", request.sample, re.I):
        direct = await asyncio.to_thread(inspect_sample, request.sample)
        if direct.status == "ok" and direct.tables:
            return BuildSampleSuccess(
                status="ok",
                seed_sql=request.sample,
                expected_output=request.expected_output,
                tables=direct.tables,
                source="direct",
                elapsed_ms=round((time.monotonic() - started) * 1000, 2),
            )

    if MODEL_SLOTS.locked():
        return BuildSampleFailure(
            status="error",
            code="busy",
            message="模型请求较多，请稍后重试。",
            elapsed_ms=round((time.monotonic() - started) * 1000, 2),
        )

    payload = {
        "problem": request.problem,
        "sample": request.sample,
        "expected_output": request.expected_output,
    }
    messages = [
        {"role": "system", "content": SAMPLE_BUILDER_PROMPT},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
    ]

    try:
        async with MODEL_SLOTS, model_client() as client, asyncio.timeout(min(request.model.diagnosis_seconds, 90)):
            last_error = "未能生成可执行的 SQLite 样例库。"
            for _attempt in range(2):
                answer = await complete(client, request.model, messages, probe_tokens=min(request.model.max_output_tokens, 4096))
                candidate, extracted_expected = extract_builder_output(answer.get("content"))
                if not candidate or len(candidate) > 32_768:
                    last_error = "模型未返回有效的 SQLite 建表语句。"
                    messages.append({"role": "assistant", "content": answer.get("content") or ""})
                    messages.append({
                        "role": "user",
                        "content": '请只返回一个 JSON 对象：{"seed_sql": "...", "expected_output": "..."}，其中 seed_sql 为合法 SQLite CREATE TABLE / INSERT 语句。',
                    })
                    continue

                inspected = await asyncio.to_thread(inspect_sample, candidate)
                if inspected.status == "ok" and inspected.tables:
                    return BuildSampleSuccess(
                        status="ok",
                        seed_sql=candidate,
                        expected_output=request.expected_output or extracted_expected,
                        tables=inspected.tables,
                        source="ai",
                        elapsed_ms=round((time.monotonic() - started) * 1000, 2),
                    )
                last_error = inspected.message if inspected.status != "ok" else "生成的脚本未创建任何数据表。"
                messages.append({"role": "assistant", "content": json.dumps({"seed_sql": candidate, "expected_output": extracted_expected}, ensure_ascii=False)})
                messages.append({
                    "role": "user",
                    "content": f"上述 SQLite 建表脚本在沙箱校验失败：{last_error}\n请修正并重新返回 JSON 对象。",
                })

            return BuildSampleFailure(
                status="error",
                code="sample_build_failed",
                message=last_error,
                elapsed_ms=round((time.monotonic() - started) * 1000, 2),
            )
    except ModelFailure as exc:
        return BuildSampleFailure(
            status="error",
            code=exc.code,
            message=str(exc),
            elapsed_ms=round((time.monotonic() - started) * 1000, 2),
        )
    except TimeoutError:
        return BuildSampleFailure(
            status="timeout",
            code="timeout",
            message="生成样例表结构超时，请重试。",
            elapsed_ms=round((time.monotonic() - started) * 1000, 2),
        )
