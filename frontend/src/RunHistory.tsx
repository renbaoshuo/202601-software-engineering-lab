import { ActionIcon, Badge, Group, Stack, Text, Tooltip } from '@mantine/core';
import { IconArrowUpRight } from '@tabler/icons-react';
import type { StoredRun } from './workspace';

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

interface RunHistoryProps {
  runs: StoredRun[];
  onLoadSql?: (sql: string) => void;
}

export function RunHistory({ runs, onLoadSql }: RunHistoryProps) {
  if (!runs.length) {
    return (
      <Group justify="center" py="xl">
        <Text size="xs" c="dimmed">暂无运行记录</Text>
      </Group>
    );
  }

  return (
    <Stack gap={0}>
      {runs.slice().reverse().map(run => {
        const isOk = run.result.status === 'ok' || run.result.status === 'empty';
        const isTimeout = run.result.status === 'timeout';
        return (
          <Group
            key={run.id}
            justify="space-between"
            wrap="nowrap"
            gap="sm"
            py={7}
            px={6}
            style={{ borderBottom: '1px solid var(--qp-border)' }}
          >
            <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
              <span
                className="qp-dot"
                style={{ background: isOk ? '#12b886' : isTimeout ? '#fab005' : '#fa5252' }}
              />
              <Badge size="xs" variant="light" color={run.source === 'agent' ? 'violet' : 'gray'}>
                {run.source === 'agent' ? 'AI' : '手动'}
              </Badge>
              <Text size="xs" className="qp-mono" truncate style={{ flex: 1 }}>
                {run.sql.replace(/\s+/g, ' ')}
              </Text>
            </Group>

            <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
              <Text size="xs" c="dimmed" className="qp-mono">
                {run.result.status === 'ok' || run.result.status === 'empty'
                  ? (!run.result.columns.length && run.result.affected_rows !== undefined
                    ? `${run.result.affected_rows ?? 0} 行受影响`
                    : `${run.result.rows.length} 行`)
                  : isTimeout ? '超时' : '错误'}
                {' · '}{run.result.elapsed_ms}ms · {timeFormat.format(run.createdAt)}
              </Text>
              {onLoadSql && (
                <Tooltip label="载入编辑器" withArrow>
                  <ActionIcon size="xs" variant="subtle" color="gray" onClick={() => onLoadSql(run.sql)}>
                    <IconArrowUpRight size={14} />
                  </ActionIcon>
                </Tooltip>
              )}
            </Group>
          </Group>
        );
      })}
    </Stack>
  );
}
