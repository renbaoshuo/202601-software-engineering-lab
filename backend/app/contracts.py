from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

SqlText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16_384)]
SeedSqlText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=32_768)]
Cell = str | int | float | None


class Column(BaseModel):
    name: str
    type: str
    nullable: bool
    primary_key: int


class ForeignKey(BaseModel):
    column: str
    table: str
    target: str


class Table(BaseModel):
    name: str
    columns: list[Column]
    foreign_keys: list[ForeignKey]
    row_count: int = 0
    preview_columns: list[str] = Field(default_factory=list)
    preview_rows: list[list[Cell]] = Field(default_factory=list)


class InspectSampleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    seed_sql: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32_768)]


class InspectSampleSuccess(BaseModel):
    status: Literal["ok"]
    tables: list[Table]
    elapsed_ms: float


class InspectSampleFailure(BaseModel):
    status: Literal["error", "timeout"]
    code: Literal["sql_error", "seed_disallowed", "timeout", "limit", "busy", "sandbox_error"]
    message: str
    elapsed_ms: float


InspectSampleResult = Annotated[InspectSampleSuccess | InspectSampleFailure, Field(discriminator="status")]


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    seed_sql: SeedSqlText = ""
    sql: SqlText


class StatementResult(BaseModel):
    index: int
    sql: str
    columns: list[str] = Field(default_factory=list)
    rows: list[list[Cell]] = Field(default_factory=list)
    truncated: bool = False
    affected_rows: int | None = None


class RunSuccess(BaseModel):
    status: Literal["ok", "empty"]
    columns: list[str]
    rows: list[list[Cell]]
    truncated: bool
    affected_rows: int | None = None
    tables: list[Table] = Field(default_factory=list)
    results: list[StatementResult] = Field(default_factory=list)
    elapsed_ms: float


class RunFailure(BaseModel):
    status: Literal["error", "timeout"]
    code: Literal["sql_error", "disallowed", "seed_disallowed", "timeout", "limit", "busy", "sandbox_error"]
    message: str
    elapsed_ms: float


RunResult = Annotated[RunSuccess | RunFailure, Field(discriminator="status")]
