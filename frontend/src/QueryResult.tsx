import { Alert, Badge, Button, Group, Loader, Paper, ScrollArea, Stack, Table, Text } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconClock, IconSparkles } from '@tabler/icons-react';
import type { Cell, RunResult } from './api';

export interface QueryOutput {
  sql: string;
  result: RunResult;
}

const failureLabels: Record<string, string> = {
  timeout: '执行超时',
  sql_error: 'SQL 错误',
  disallowed: '操作受限',
  seed_disallowed: '样例脚本受限',
  limit: '超出限制',
  busy: '队列繁忙',
  sandbox_error: '沙箱不可用',
};

interface QueryResultProps {
  output?: QueryOutput;
  expectedOutput?: string;
  running: boolean;
  failed: boolean;
  onDebugError?: () => void;
  diagnosing?: boolean;
}

export function QueryResult({
  output,
  expectedOutput,
  running,
  failed,
  onDebugError,
  diagnosing,
}: QueryResultProps) {
  const result = output?.result;
  const success = result?.status === 'ok' || result?.status === 'empty' ? result : undefined;

  if (running) {
    return (
      <Group gap="xs" py="lg" justify="center">
        <Loader size="xs" />
        <Text size="xs" c="dimmed">执行中…</Text>
      </Group>
    );
  }

  if (failed) {
    return (
      <Alert color="red" variant="light" icon={<IconAlertTriangle size={15} />} title="连接失败">
        <Text size="xs">服务暂时不可达，请稍后重试。</Text>
      </Alert>
    );
  }

  if (!result) {
    return (
      <Group justify="center" py="xl">
        <Text size="xs" c="dimmed">
          按 <span className="qp-kbd">⌘↵</span> 运行 SQL
        </Text>
      </Group>
    );
  }

  if ('message' in result) {
    return (
      <Alert
        color={result.status === 'timeout' ? 'yellow' : 'red'}
        variant="light"
        icon={result.status === 'timeout' ? <IconClock size={15} /> : <IconAlertTriangle size={15} />}
        title={
          <Group justify="space-between" wrap="nowrap">
            <span>{failureLabels[result.code] ?? '执行失败'}</span>
            <Text size="xs" c="dimmed" fw={400} className="qp-mono">{result.elapsed_ms} ms</Text>
          </Group>
        }
      >
        <Stack gap="xs">
          <Text size="xs" className="qp-mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {result.message}
          </Text>
          {onDebugError && (
            <div>
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<IconSparkles size={13} />}
                disabled={diagnosing}
                onClick={onDebugError}
              >
                AI 调试
              </Button>
            </div>
          )}
        </Stack>
      </Alert>
    );
  }

  const statements = success?.results ?? [];
  const isMulti = statements.length > 1;
  const isModification = Boolean(success && !isMulti && !success.columns.length && success.affected_rows !== undefined);

  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Badge
          size="xs"
          variant="light"
          color={success?.status === 'empty' ? 'gray' : 'teal'}
          leftSection={success?.status === 'ok' ? <IconCheck size={11} /> : undefined}
        >
          {isMulti
            ? `共 ${statements.length} 条语句`
            : isModification ? '已修改' : success?.status === 'empty' ? '空结果' : '成功'}
        </Badge>
        <Text size="xs" c="dimmed" className="qp-mono">
          {!isMulti && (isModification
            ? `${success?.affected_rows ?? 0} 行受影响`
            : `${success?.rows.length ?? 0} 行${success?.truncated ? '（截断）' : ''}`)}
          {!isMulti && !isModification && success?.affected_rows ? ` · ${success.affected_rows} 行受影响` : ''}
          {isMulti && success?.affected_rows ? `${success.affected_rows} 行受影响 · ` : !isMulti ? ' · ' : ''}
          {result.elapsed_ms} ms
        </Text>
      </Group>

      {isMulti ? (
        <Stack gap="sm">
          {statements.map(stmt => {
            const hasRows = stmt.columns.length > 0;
            return (
              <Paper key={stmt.index} withBorder p="xs" radius="sm">
                <Group justify="space-between" mb={hasRows ? 6 : 0} gap="xs" wrap="nowrap">
                  <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                    <Badge size="xs" variant="light" color="gray">#{stmt.index}</Badge>
                    <Text size="xs" className="qp-mono" truncate>{stmt.sql.replace(/\s+/g, ' ')}</Text>
                  </Group>
                  <Text size="xs" c="dimmed" className="qp-mono" style={{ flexShrink: 0 }}>
                    {hasRows
                      ? `${stmt.rows.length} 行${stmt.truncated ? '（截断）' : ''}`
                      : `${stmt.affected_rows ?? 0} 行受影响`}
                  </Text>
                </Group>
                {hasRows && <ResultTable columns={stmt.columns} rows={stmt.rows} />}
              </Paper>
            );
          })}
        </Stack>
      ) : (
        success && success.columns.length > 0 && <ResultTable columns={success.columns} rows={success.rows} />
      )}

      {success?.tables && success.tables.length > 0 && (
        <Stack gap="xs">
          {success.tables.map(table => (
            <Paper key={table.name} withBorder p="xs" radius="sm">
              <Group justify="space-between" mb={6}>
                <Text size="xs" fw={650} className="qp-mono">{table.name}</Text>
                <Text size="xs" c="dimmed" className="qp-mono">{table.row_count} 行</Text>
              </Group>
              {table.preview_rows.length > 0 ? (
                <ResultTable columns={table.preview_columns} rows={table.preview_rows} />
              ) : (
                <Text size="xs" c="dimmed">空表</Text>
              )}
            </Paper>
          ))}
        </Stack>
      )}

      {expectedOutput?.trim() && (
        <Paper withBorder p="xs" radius="sm" bg="gray.0">
          <Text size="xs" fw={600} c="dimmed" mb={4}>期望输出</Text>
          <pre className="qp-mono" style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', overflowX: 'auto' }}>
            {expectedOutput.trim()}
          </pre>
        </Paper>
      )}
    </Stack>
  );
}

export function ResultTable({ columns, rows }: { columns: string[]; rows: Cell[][] }) {
  if (!columns.length) return null;
  return (
    <ScrollArea.Autosize mah={240} type="auto" style={{ border: '1px solid var(--qp-border)', borderRadius: 6 }}>
      <Table striped highlightOnHover stickyHeader fz="xs" className="qp-mono">
        <Table.Thead bg="gray.0">
          <Table.Tr>
            {columns.map((column, index) => (
              <Table.Th key={index} style={{ whiteSpace: 'nowrap', padding: '6px 10px' }}>{column}</Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((row, rowIndex) => (
            <Table.Tr key={rowIndex}>
              {row.map((value, columnIndex) => (
                <Table.Td key={columnIndex} style={{ whiteSpace: 'nowrap', padding: '5px 10px' }}>
                  {value === null ? (
                    <Text span c="dimmed" fs="italic" fz="xs">NULL</Text>
                  ) : value === 'NULL' ? '"NULL"' : String(value)}
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </ScrollArea.Autosize>
  );
}
