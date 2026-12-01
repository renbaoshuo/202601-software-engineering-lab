import type { ModelConfig } from './model';

export interface TableColumn {
  name: string;
  type: string;
  nullable: boolean;
  primary_key: number;
}

export interface ForeignKey {
  column: string;
  table: string;
  target: string;
}

export type Cell = string | number | null;

export interface TableInfo {
  name: string;
  columns: TableColumn[];
  foreign_keys: ForeignKey[];
  row_count: number;
  preview_columns: string[];
  preview_rows: Cell[][];
}

export type InspectSampleResult =
  | { status: 'ok'; tables: TableInfo[]; elapsed_ms: number }
  | { status: 'error' | 'timeout'; code: string; message: string; elapsed_ms: number };

export type BuildSampleResult =
  | { status: 'ok'; seed_sql: string; expected_output?: string; tables: TableInfo[]; source: 'direct' | 'ai'; elapsed_ms: number }
  | { status: 'error' | 'timeout'; code: string; message: string; elapsed_ms: number };

export interface StatementResult {
  index: number;
  sql: string;
  columns: string[];
  rows: Cell[][];
  truncated: boolean;
  affected_rows?: number | null;
}

export type RunResult =
  | {
    status: 'ok' | 'empty';
    columns: string[];
    rows: Cell[][];
    truncated: boolean;
    affected_rows?: number | null;
    tables?: TableInfo[];
    results?: StatementResult[];
    elapsed_ms: number;
  }
  | { status: 'error' | 'timeout'; code: string; message: string; elapsed_ms: number };

export async function requestJson<T>(path: string, init?: RequestInit, timeoutMs = 12_000): Promise<T> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  const response = await fetch(path, { ...init, signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

export function inspectSample(seedSql: string) {
  return requestJson<InspectSampleResult>('/api/sample/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seed_sql: seedSql }),
  });
}

export function buildSample(
  modelConfig: ModelConfig,
  input: { problem: string; sample: string; expectedOutput: string },
) {
  return requestJson<BuildSampleResult>('/api/sample/build', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model_config: modelConfig,
      problem: input.problem,
      sample: input.sample,
      expected_output: input.expectedOutput,
    }),
  }, 95_000);
}

export function runSql(seedSql: string, sql: string) {
  return requestJson<RunResult>('/api/sql/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seed_sql: seedSql, sql }),
  });
}
