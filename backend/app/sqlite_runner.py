"""Run SQL queries or DML/DDL statements in a fresh isolated in-memory SQLite DB. Executed out of process."""

import json
import math
import sqlite3
import sys
import time
from contextlib import closing

MAX_ROWS = 100
MAX_PREVIEW_ROWS = 8
MAX_TABLES = 16
MAX_RESULT_BYTES = 128 * 1024
MAX_SQL_SECONDS = 5
BLOCKED_FUNCTIONS = {"load_extension", "readfile", "writefile"}
SANDBOX_ACTIONS = {
    sqlite3.SQLITE_CREATE_TABLE,
    sqlite3.SQLITE_CREATE_INDEX,
    sqlite3.SQLITE_CREATE_VIEW,
    sqlite3.SQLITE_CREATE_TEMP_TABLE,
    sqlite3.SQLITE_CREATE_TEMP_INDEX,
    sqlite3.SQLITE_CREATE_TEMP_VIEW,
    sqlite3.SQLITE_DROP_TABLE,
    sqlite3.SQLITE_DROP_INDEX,
    sqlite3.SQLITE_DROP_VIEW,
    sqlite3.SQLITE_DROP_TEMP_TABLE,
    sqlite3.SQLITE_DROP_TEMP_INDEX,
    sqlite3.SQLITE_DROP_TEMP_VIEW,
    sqlite3.SQLITE_INSERT,
    sqlite3.SQLITE_UPDATE,
    sqlite3.SQLITE_DELETE,
    sqlite3.SQLITE_SELECT,
    sqlite3.SQLITE_READ,
    sqlite3.SQLITE_FUNCTION,
    sqlite3.SQLITE_TRANSACTION,
    sqlite3.SQLITE_RECURSIVE,
    sqlite3.SQLITE_ALTER_TABLE,
    sqlite3.SQLITE_REINDEX,
    sqlite3.SQLITE_ANALYZE,
}


def authorize_sandbox(action, name, column_or_function, database, _origin):
    if action == sqlite3.SQLITE_PRAGMA:
        return sqlite3.SQLITE_OK if (name or "").lower() in {"foreign_keys"} else sqlite3.SQLITE_DENY
    if action not in SANDBOX_ACTIONS:
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (column_or_function or "").lower() in BLOCKED_FUNCTIONS:
        return sqlite3.SQLITE_DENY
    if database not in {None, "", "main", "temp"}:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


def json_cell(value):
    if isinstance(value, bytes):
        return "0x" + value.hex()
    if isinstance(value, int) and abs(value) >= 2**53:
        return str(value)
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    return value


def failure(code, message):
    return {"status": "timeout" if code == "timeout" else "error", "code": code, "message": message}


def configure_connection(connection, deadline):
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA trusted_schema = OFF")
    connection.execute("PRAGMA temp_store = MEMORY")
    connection.execute("PRAGMA hard_heap_limit = 67108864")
    connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 64 * 1024)
    connection.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
    connection.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)


def load_seed(connection, statements):
    if not statements or not statements.strip():
        return
    connection.set_authorizer(authorize_sandbox)
    try:
        connection.executescript(statements)
    finally:
        connection.set_authorizer(None)


def map_sqlite_error(exc, *, in_seed=False):
    error_code = getattr(exc, "sqlite_errorcode", None)
    if error_code == sqlite3.SQLITE_INTERRUPT:
        return failure("timeout", "执行超过时限。")
    if error_code in {sqlite3.SQLITE_TOOBIG, sqlite3.SQLITE_NOMEM}:
        return failure("limit", "超出 SQLite 资源限制。")
    if error_code in {sqlite3.SQLITE_AUTH, sqlite3.SQLITE_READONLY} or "prohibited" in str(exc):
        if in_seed:
            return failure("seed_disallowed", "样例建表脚本包含不允许的操作（如 ATTACH 或危险函数）。")
        return failure("disallowed", "SQL 包含沙箱禁止的操作（如 ATTACH、外部文件读写或受限 PRAGMA）。")
    prefix = "样例初始化失败：" if in_seed else ""
    return failure("sql_error", f"{prefix}{str(exc)}"[:400])


def split_statements(sql: str) -> list[str]:
    statements: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(sql)
    in_single = False
    in_double = False
    in_line_comment = False
    in_block_comment = False
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        if in_line_comment:
            buf.append(ch)
            if ch == "\n":
                in_line_comment = False
            i += 1
        elif in_block_comment:
            buf.append(ch)
            if ch == "*" and nxt == "/":
                buf.append(nxt)
                in_block_comment = False
                i += 2
            else:
                i += 1
        elif in_single:
            buf.append(ch)
            if ch == "'" and nxt == "'":
                buf.append(nxt)
                i += 2
            else:
                if ch == "'":
                    in_single = False
                i += 1
        elif in_double:
            buf.append(ch)
            if ch == '"' and nxt == '"':
                buf.append(nxt)
                i += 2
            else:
                if ch == '"':
                    in_double = False
                i += 1
        else:
            if ch == "-" and nxt == "-":
                buf.append(ch)
                buf.append(nxt)
                in_line_comment = True
                i += 2
            elif ch == "/" and nxt == "*":
                buf.append(ch)
                buf.append(nxt)
                in_block_comment = True
                i += 2
            elif ch == "'":
                buf.append(ch)
                in_single = True
                i += 1
            elif ch == '"':
                buf.append(ch)
                in_double = True
                i += 1
            elif ch == ";":
                stmt = "".join(buf).strip()
                if stmt:
                    statements.append(stmt)
                buf = []
                i += 1
            else:
                buf.append(ch)
                i += 1
    tail = "".join(buf).strip()
    if tail:
        statements.append(tail)
    return statements


def collect_tables(connection) -> list[dict]:
    table_names = [
        name for (name,) in connection.execute(
            "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') "
            "AND name NOT GLOB 'sqlite_*' ORDER BY name"
        )
    ][:MAX_TABLES]
    tables = []
    for name in table_names:
        columns = connection.execute(
            'SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY cid',
            (name,),
        ).fetchall()
        foreign_keys = connection.execute(
            'SELECT "from", "table", "to" FROM pragma_foreign_key_list(?) ORDER BY id, seq',
            (name,),
        ).fetchall()
        quoted = '"' + name.replace('"', '""') + '"'
        row_count = connection.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0]
        cursor = connection.execute(f"SELECT * FROM {quoted} LIMIT {MAX_PREVIEW_ROWS}")
        preview_columns = [col[0] for col in (cursor.description or [])]
        preview_rows = [[json_cell(cell) for cell in row] for row in cursor.fetchall()]
        tables.append({
            "name": name,
            "columns": [
                {
                    "name": col,
                    "type": kind or "ANY",
                    "nullable": not required and not (key and (kind or "").upper() == "INTEGER"),
                    "primary_key": key,
                }
                for col, kind, required, key in columns
            ],
            "foreign_keys": [
                {"column": col, "table": target_table, "target": target_col}
                for col, target_table, target_col in foreign_keys
            ],
            "row_count": row_count,
            "preview_columns": preview_columns,
            "preview_rows": preview_rows,
        })
    return tables


def inspect_sample(seed):
    deadline = time.monotonic() + MAX_SQL_SECONDS
    with closing(sqlite3.connect(":memory:")) as connection:
        configure_connection(connection, deadline)
        try:
            load_seed(connection, seed)
        except sqlite3.Error as exc:
            return map_sqlite_error(exc, in_seed=True)
        return {"status": "ok", "tables": collect_tables(connection)}


def run_query(seed, sql):
    deadline = time.monotonic() + MAX_SQL_SECONDS
    with closing(sqlite3.connect(":memory:")) as connection:
        configure_connection(connection, deadline)
        try:
            load_seed(connection, seed)
        except sqlite3.Error as exc:
            return map_sqlite_error(exc, in_seed=True)

        changes_before = connection.total_changes
        statements = split_statements(sql)
        if not statements:
            return failure("sql_error", "请输入有效的 SQL 语句。")

        connection.set_authorizer(authorize_sandbox)
        statement_results = []
        last_columns = None
        last_rows = None
        last_truncated = False
        had_non_query = False
        total_bytes = 0
        try:
            for idx, stmt in enumerate(statements, 1):
                stmt_changes_before = connection.total_changes
                try:
                    cursor = connection.execute(stmt)
                except sqlite3.Error as exc:
                    err = map_sqlite_error(exc, in_seed=False)
                    if len(statements) > 1 and err["code"] == "sql_error":
                        err["message"] = f"第 {idx} 条语句执行失败：{err['message']}"[:400]
                    return err

                stmt_affected = connection.total_changes - stmt_changes_before
                if cursor.description is not None:
                    columns = [column[0] for column in cursor.description]
                    total_bytes += len(json.dumps(columns, ensure_ascii=True).encode())
                    if total_bytes > MAX_RESULT_BYTES:
                        return failure("limit", "结果超过大小限制。")
                    rows = []
                    truncated = False
                    for values in cursor:
                        row = [json_cell(value) for value in values]
                        total_bytes += len(json.dumps(row, ensure_ascii=True).encode()) + 2
                        if len(rows) >= MAX_ROWS or total_bytes > MAX_RESULT_BYTES:
                            truncated = True
                            break
                        rows.append(row)
                    last_columns = columns
                    last_rows = rows
                    last_truncated = truncated
                    statement_results.append({
                        "index": idx,
                        "sql": stmt[:300],
                        "columns": columns,
                        "rows": rows,
                        "truncated": truncated,
                        "affected_rows": stmt_affected if stmt_affected > 0 else None,
                    })
                else:
                    had_non_query = True
                    statement_results.append({
                        "index": idx,
                        "sql": stmt[:300],
                        "columns": [],
                        "rows": [],
                        "truncated": False,
                        "affected_rows": stmt_affected,
                    })
        finally:
            connection.set_authorizer(None)

        affected_rows = connection.total_changes - changes_before
        tables = collect_tables(connection) if had_non_query else []
        if last_columns is not None:
            return {
                "status": "ok" if last_rows or last_truncated or had_non_query or len(statement_results) > 1 else "empty",
                "columns": last_columns,
                "rows": last_rows or [],
                "truncated": last_truncated,
                "affected_rows": affected_rows if (affected_rows > 0 or had_non_query) else None,
                "tables": tables,
                "results": statement_results,
            }

        return {
            "status": "ok",
            "columns": [],
            "rows": [],
            "truncated": False,
            "affected_rows": affected_rows,
            "tables": tables,
            "results": statement_results,
        }


if __name__ == "__main__":
    data = json.load(sys.stdin)
    started = time.monotonic()
    mode = data.get("mode", "query")
    if mode == "inspect":
        result = inspect_sample(data.get("seed", ""))
    else:
        result = run_query(data.get("seed", ""), data["sql"])
    result["elapsed_ms"] = round((time.monotonic() - started) * 1000, 2)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
