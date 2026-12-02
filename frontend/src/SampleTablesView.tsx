import { Accordion, Alert, Badge, Button, Code, Group, Stack, Text, Textarea, Tooltip } from '@mantine/core';
import { IconAlertCircle, IconCheck, IconCode, IconKey, IconRefresh, IconSparkles, IconTable } from '@tabler/icons-react';
import { useState } from 'react';
import type { TableInfo } from './api';
import { ResultTable } from './QueryResult';

interface SampleTablesViewProps {
  tables: TableInfo[];
  seedSql: string;
  error?: string;
  canBuild: boolean;
  building: boolean;
  onBuildSample: () => void;
  onUpdateSeedSql: (nextSeedSql: string) => void;
  onInsertToken?: (token: string) => void;
}

export function SampleTablesView({
  tables,
  seedSql,
  error,
  canBuild,
  building,
  onBuildSample,
  onUpdateSeedSql,
  onInsertToken,
}: SampleTablesViewProps) {
  const [editingSeed, setEditingSeed] = useState(false);
  const [seedDraft, setSeedDraft] = useState(seedSql);

  if (!tables.length) {
    return (
      <Stack gap="xs" align="center" py="lg">
        {error && (
          <Alert color="red" variant="light" icon={<IconAlertCircle size={15} />} w="100%">
            <Text size="xs">{error}</Text>
          </Alert>
        )}
        <Text size="xs" c="dimmed">暂无样例表结构</Text>
        <Button
          size="xs"
          variant="light"
          leftSection={<IconSparkles size={14} />}
          loading={building}
          disabled={!canBuild}
          onClick={onBuildSample}
        >
          生成 / 解析表结构
        </Button>
      </Stack>
    );
  }

  return (
    <Stack gap="xs">
      {error && (
        <Alert color="red" variant="light" icon={<IconAlertCircle size={15} />}>
          <Text size="xs">{error}</Text>
        </Alert>
      )}

      <Group justify="flex-end" gap={6}>
        {seedSql.trim() && (
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            leftSection={<IconCode size={13} />}
            onClick={() => {
              setSeedDraft(seedSql);
              setEditingSeed(v => !v);
            }}
          >
            {editingSeed ? '收起 DDL' : '编辑 DDL'}
          </Button>
        )}
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={<IconRefresh size={13} />}
          loading={building}
          disabled={!canBuild}
          onClick={onBuildSample}
        >
          重新解析
        </Button>
      </Group>

      {editingSeed && (
        <Stack gap="xs" mb="xs">
          <Textarea
            autosize
            minRows={4}
            maxRows={10}
            styles={{ input: { fontFamily: 'var(--qp-mono)', fontSize: 12 } }}
            value={seedDraft}
            onChange={e => setSeedDraft(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button
              size="compact-xs"
              leftSection={<IconCheck size={13} />}
              loading={building}
              onClick={() => {
                onUpdateSeedSql(seedDraft);
                setEditingSeed(false);
              }}
            >
              应用并刷新
            </Button>
          </Group>
        </Stack>
      )}

      <Accordion variant="separated" radius="sm" multiple defaultValue={tables.slice(0, 2).map(t => t.name)}>
        {tables.map(table => (
          <Accordion.Item key={table.name} value={table.name}>
            <Accordion.Control icon={<IconTable size={14} />}>
              <Group gap="xs">
                <Code fw={600} fz="xs">{table.name}</Code>
                <Text size="xs" c="dimmed" className="qp-mono">{table.columns.length} 列 · {table.row_count} 行</Text>
              </Group>
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="xs">
                <Group gap={5} wrap="wrap">
                  {table.columns.map(col => (
                    <Tooltip
                      key={col.name}
                      label={`${col.type}${col.nullable ? ' · NULL' : ' · NOT NULL'}`}
                      withArrow
                    >
                      <Badge
                        size="sm"
                        variant="light"
                        color={col.primary_key > 0 ? 'blue' : 'gray'}
                        leftSection={col.primary_key > 0 ? <IconKey size={10} /> : undefined}
                        style={{ cursor: onInsertToken ? 'pointer' : 'default', textTransform: 'none' }}
                        onClick={() => onInsertToken?.(col.name)}
                      >
                        {col.name} <Text span c="dimmed" fz="10px">{col.type}</Text>
                      </Badge>
                    </Tooltip>
                  ))}
                </Group>

                {table.foreign_keys.length > 0 && (
                  <Group gap={6}>
                    {table.foreign_keys.map(fk => (
                      <Code key={`${fk.column}-${fk.table}`} fz="xs">
                        {fk.column} → {fk.table}.{fk.target}
                      </Code>
                    ))}
                  </Group>
                )}

                {table.preview_rows.length > 0 && (
                  <ResultTable columns={table.preview_columns} rows={table.preview_rows} />
                )}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
    </Stack>
  );
}
