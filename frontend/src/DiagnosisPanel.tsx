import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  Collapse,
  CopyButton,
  Divider,
  Group,
  Loader,
  Paper,
  ScrollArea,
  Stack,
  Text,
  Textarea,
  ThemeIcon,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconBook,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCode,
  IconCopy,
  IconGitCompare,
  IconPlayerPlay,
  IconPlayerStop,
  IconSend,
  IconSettings,
  IconSparkles,
  IconTerminal2,
} from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import type { Cell } from './api';
import type { DiagnosisRun, KnowledgeEntry, ToolCall, Verification } from './diagnosis';
import { ResultTable } from './QueryResult';

const verificationMeta: Record<Verification, { label: string; color: string }> = {
  passed: { label: '样例验证通过', color: 'teal' },
  partial: { label: '部分验证', color: 'yellow' },
  still_has_issue: { label: '仍有问题', color: 'red' },
};

const toolLabels: Record<string, string> = {
  setup_sample_db: '构建 SQLite 样例库',
  analyze_sql: '静态语法与陷阱分析',
  execute_sql: '在沙箱中执行 SQL',
  search_sql_knowledge: '检索 SQLite 规则库',
  unknown_tool: '工具调用',
};

export function KnowledgeDetails({ entry }: { entry: KnowledgeEntry }) {
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <Badge variant="light" color="blue">{entry.id}</Badge>
        <Text size="xs" c="dimmed">SQLite {entry.sqlite_version}</Text>
      </Group>
      <Text fw={650} size="md">{entry.title}</Text>
      <Text size="sm">{entry.rule}</Text>
      <Divider />
      <div>
        <Text size="xs" fw={600} c="dimmed" mb={4}>适用条件</Text>
        <Text size="sm">{entry.applicable}</Text>
      </div>
      <div>
        <Text size="xs" fw={600} c="red" mb={4}>常见错误写法</Text>
        <pre className="qp-code-block">{entry.wrong_sql}</pre>
      </div>
      <div>
        <Text size="xs" fw={600} c="teal" mb={4}>推荐修正写法</Text>
        <pre className="qp-code-block">{entry.example_sql}</pre>
      </div>
      {entry.source && (
        <Button
          component="a"
          href={entry.source}
          target="_blank"
          rel="noreferrer"
          variant="light"
          size="xs"
        >
          查看 SQLite 官方文档 ↗
        </Button>
      )}
    </Stack>
  );
}

export function ToolDetails({
  tool,
  openKnowledge,
}: {
  tool: ToolCall;
  openKnowledge: (entry: KnowledgeEntry) => void;
}) {
  const details = tool.details;
  const matches = tool.name === 'search_sql_knowledge' && Array.isArray(details?.matches)
    ? details.matches as KnowledgeEntry[]
    : undefined;
  const columns = Array.isArray(details?.columns) ? details.columns as string[] : undefined;
  const rows = Array.isArray(details?.preview) ? details.preview as Cell[][] : undefined;

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <div>
          <Text fw={650} size="md">{toolLabels[tool.name] ?? tool.name}</Text>
          <Code fz="xs">{tool.name}</Code>
        </div>
        <Badge
          variant="light"
          color={tool.status === 'ok' ? 'teal' : tool.status === 'running' ? 'yellow' : 'red'}
        >
          {tool.status === 'ok' ? '完成' : tool.status === 'running' ? '执行中' : '失败'}
          {tool.elapsed !== undefined ? ` · ${tool.elapsed} ms` : ''}
        </Badge>
      </Group>

      {tool.sql && (
        <div>
          <Text size="xs" fw={600} c="dimmed" mb={4}>执行的 SQL</Text>
          <pre className="qp-code-block">{tool.sql}</pre>
        </div>
      )}

      {!details && (
        <Text size="sm" c="dimmed">
          {tool.status === 'running' ? '正在等待沙箱返回结果…' : '未返回详细结果。'}
        </Text>
      )}

      {typeof details?.message === 'string' && (
        <Alert color={tool.status === 'ok' ? 'blue' : 'red'} variant="light">
          {details.message}
        </Alert>
      )}

      {columns && rows && (
        <Stack gap={4}>
          <Text size="xs" c="dimmed">
            实际返回 {String(details?.row_count ?? rows.length)} 行
            {details?.preview_truncated ? `（预览前 ${rows.length} 行）` : ''}
          </Text>
          <ResultTable columns={columns} rows={rows} />
        </Stack>
      )}

      {matches && (
        matches.length ? (
          <Stack gap={6}>
            <Text size="xs" fw={600} c="dimmed">命中的规则条目</Text>
            {matches.map(entry => (
              <Button
                key={entry.id}
                variant="light"
                size="xs"
                justify="flex-start"
                leftSection={<IconBook size={14} />}
                onClick={() => openKnowledge(entry)}
              >
                {entry.id} · {entry.title}
              </Button>
            ))}
          </Stack>
        ) : <Text size="sm" c="dimmed">未命中相关规则条目。</Text>
      )}

      {details && (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 12, color: '#64748b' }}>查看原始 JSON</summary>
          <pre className="qp-code-block" style={{ marginTop: 8 }}>{JSON.stringify(details, null, 2)}</pre>
        </details>
      )}
    </Stack>
  );
}

function ToolTimeline({
  turn,
  openTool,
}: {
  turn: DiagnosisRun;
  openTool: (turnId: string, toolId: string) => void;
}) {
  const [manualToggle, setManualToggle] = useState<{ status: DiagnosisRun['status']; open: boolean } | null>(null);
  const expanded = manualToggle?.status === turn.status ? manualToggle.open : turn.status === 'running';

  if (!turn.tools.length) return null;

  const okCount = turn.tools.filter(t => t.status === 'ok').length;
  const isRunning = turn.status === 'running';

  return (
    <Paper withBorder radius="md" p="xs" bg="gray.0">
      <Group
        justify="space-between"
        style={{ cursor: 'pointer' }}
        onClick={() => setManualToggle({ status: turn.status, open: !expanded })}
      >
        <Group gap={6}>
          {isRunning ? <Loader size={13} /> : <IconTerminal2 size={14} color="#475569" />}
          <Text size="xs" fw={600} c="dark.6">
            {isRunning
              ? `正在逐步调试（第 ${turn.tools.length} 步）…`
              : `已完成 ${turn.tools.length} 步调试核查（${okCount} 步成功）`}
          </Text>
        </Group>
        {expanded ? <IconChevronDown size={14} color="#64748b" /> : <IconChevronRight size={14} color="#64748b" />}
      </Group>

      <Collapse expanded={expanded}>
        <Stack gap={4} mt="xs">
          {turn.tools.map((tool, index) => (
            <Paper
              key={tool.id}
              withBorder
              p={6}
              radius="sm"
              bg="white"
              style={{ cursor: 'pointer' }}
              onClick={() => openTool(turn.id, tool.id)}
            >
              <Group justify="space-between" wrap="nowrap" gap="xs">
                <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                  <Text size="xs" c="dimmed" fw={600}>{index + 1}.</Text>
                  <Text size="xs" fw={500} truncate>{toolLabels[tool.name] ?? tool.name}</Text>
                </Group>
                <Badge
                  size="xs"
                  variant="light"
                  color={tool.status === 'ok' ? 'teal' : tool.status === 'running' ? 'yellow' : 'red'}
                >
                  {tool.status === 'running' ? '执行中' : tool.status === 'ok' ? `${tool.elapsed ?? 0}ms` : '失败'}
                </Badge>
              </Group>
            </Paper>
          ))}
        </Stack>
      </Collapse>
    </Paper>
  );
}

interface DiagnosisPanelProps {
  turns: DiagnosisRun[];
  hasModel: boolean;
  diagnosing: boolean;
  canAsk: boolean;
  onOpenModelSettings: () => void;
  onAskFollowUp: (question: string) => void;
  onStop: () => void;
  openTool: (turnId: string, toolId: string) => void;
  openKnowledge: (entry: KnowledgeEntry) => void;
  onOpenDiff: (originalSql: string, finalSql: string) => void;
  onApplySql: (sql: string, andRun: boolean) => void;
}

export function DiagnosisPanel({
  turns,
  hasModel,
  diagnosing,
  canAsk,
  onOpenModelSettings,
  onAskFollowUp,
  onStop,
  openTool,
  openKnowledge,
  onOpenDiff,
  onApplySql,
}: DiagnosisPanelProps) {
  const [followUpText, setFollowUpText] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastTurn = turns.at(-1);
  const lastToolCount = lastTurn?.tools.length ?? 0;
  const lastStatus = lastTurn?.status;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns.length, lastToolCount, lastStatus]);

  function submitFollowUp() {
    const trimmed = followUpText.trim();
    if (!trimmed || diagnosing || !canAsk) return;
    setFollowUpText('');
    onAskFollowUp(trimmed);
  }

  return (
    <aside className="qp-assistant" aria-label="AI 调试与解析">
      <div className="qp-pane-header">
        <Group gap={6}>
          <ThemeIcon size={20} variant="light" color="blue" radius="sm">
            <IconSparkles size={13} />
          </ThemeIcon>
          <Text fw={650} size="xs">AI 调试</Text>
        </Group>
        {diagnosing && (
          <Button
            size="compact-xs"
            color="red"
            variant="subtle"
            leftSection={<IconPlayerStop size={12} />}
            onClick={onStop}
          >
            停止
          </Button>
        )}
      </div>

      <ScrollArea style={{ flex: 1 }} p="md" type="auto">
        {!hasModel ? (
          <Stack gap="sm" align="center" justify="center" py={64}>
            <ThemeIcon size="lg" variant="light" color="gray" radius="xl">
              <IconSettings size={18} />
            </ThemeIcon>
            <Text size="xs" c="dimmed">尚未配置模型</Text>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconSettings size={14} />}
              onClick={onOpenModelSettings}
            >
              配置模型
            </Button>
          </Stack>
        ) : !turns.length ? (
          <Stack gap="xs" align="center" justify="center" py={64}>
            <ThemeIcon size="lg" variant="light" color="blue" radius="xl">
              <IconSparkles size={18} />
            </ThemeIcon>
            <Text size="xs" c="dimmed">填写题面后点击「调试求解」</Text>
          </Stack>
        ) : (
          <Stack gap="md">
            {turns.map(turn => {
              const result = turn.result;
              const meta = result ? verificationMeta[result.verification] ?? verificationMeta.partial : undefined;
              const citations = result?.knowledge_refs ?? [];
              return (
                <Stack key={turn.id} gap="xs">
                  {turn.followUp && (
                    <Paper p="xs" radius="md" bg="blue.0" style={{ alignSelf: 'flex-end', maxWidth: '90%' }}>
                      <Text size="xs" fw={500} c="blue.9" style={{ whiteSpace: 'pre-wrap' }}>
                        {turn.followUp}
                      </Text>
                    </Paper>
                  )}

                  <ToolTimeline turn={turn} openTool={openTool} />

                  {turn.status === 'running' && !turn.tools.length && (
                    <Group gap="xs" py={4}>
                      <Loader size="xs" />
                      <Text size="xs" c="dimmed">分析中…</Text>
                    </Group>
                  )}

                  {turn.error && (
                    <Alert color="red" variant="light" icon={<IconAlertCircle size={15} />}>
                      <Text size="xs">{turn.error}</Text>
                    </Alert>
                  )}

                  {result && (
                    <Stack gap="sm" py="xs" style={{ borderBottom: '1px solid var(--qp-border)' }}>
                      <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
                        <Text size="sm" fw={600} style={{ lineHeight: 1.5 }}>{result.summary}</Text>
                        {meta && (
                          <Badge size="xs" variant="light" color={meta.color} style={{ flexShrink: 0 }}>
                            {meta.label}
                          </Badge>
                        )}
                      </Group>

                      {result.user_sql_issues.length > 0 && (
                        <Stack gap={4}>
                          <Text size="xs" fw={650} c="red.7">问题</Text>
                          {result.user_sql_issues.map((issue, idx) => (
                            <Text key={idx} size="xs" style={{ lineHeight: 1.55 }}>• {issue}</Text>
                          ))}
                        </Stack>
                      )}

                      {result.final_sql && (
                        <div>
                          <Group justify="space-between" mb={6}>
                            <Group gap={4}>
                              <IconCode size={13} color="#0f766e" />
                              <Text size="xs" fw={650} c="teal.8">正确 SQL</Text>
                            </Group>
                            <Group gap={4}>
                              <Tooltip label="Diff 对比" withArrow>
                                <ActionIcon
                                  size="xs"
                                  variant="subtle"
                                  color="gray"
                                  onClick={() => onOpenDiff(turn.snapshot.sql, result.final_sql!)}
                                >
                                  <IconGitCompare size={13} />
                                </ActionIcon>
                              </Tooltip>
                              <CopyButton value={result.final_sql}>
                                {({ copied, copy }) => (
                                  <Tooltip label={copied ? '已复制' : '复制'} withArrow>
                                    <ActionIcon size="xs" variant="subtle" color={copied ? 'teal' : 'gray'} onClick={copy}>
                                      {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                                    </ActionIcon>
                                  </Tooltip>
                                )}
                              </CopyButton>
                            </Group>
                          </Group>
                          <pre className="qp-code-block">{result.final_sql}</pre>
                          <Group gap={6} mt={8}>
                            <Button
                              size="compact-xs"
                              variant="default"
                              leftSection={<IconGitCompare size={12} />}
                              onClick={() => onOpenDiff(turn.snapshot.sql, result.final_sql!)}
                            >
                              Diff
                            </Button>
                            <Button
                              size="compact-xs"
                              variant="light"
                              leftSection={<IconCheck size={12} />}
                              onClick={() => onApplySql(result.final_sql!, false)}
                            >
                              填入
                            </Button>
                            <Button
                              size="compact-xs"
                              leftSection={<IconPlayerPlay size={12} />}
                              onClick={() => onApplySql(result.final_sql!, true)}
                            >
                              填入并运行
                            </Button>
                          </Group>
                        </div>
                      )}

                      <Stack gap={4}>
                        <Text size="xs" fw={650} c="dimmed">解析</Text>
                        <Text size="xs" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.65 }}>
                          {result.explanation}
                        </Text>
                      </Stack>

                      {result.edge_cases.length > 0 && (
                        <Paper p="xs" radius="sm" bg="yellow.0" withBorder style={{ borderColor: '#fde68a' }}>
                          <Group gap={4} mb={4}>
                            <IconAlertTriangle size={12} color="#b45309" />
                            <Text size="xs" fw={650} c="yellow.9">边界注意</Text>
                          </Group>
                          <Stack gap={2}>
                            {result.edge_cases.map((item, idx) => (
                              <Text key={idx} size="xs" c="yellow.9">• {item}</Text>
                            ))}
                          </Stack>
                        </Paper>
                      )}

                      {citations.length > 0 && (
                        <Group gap={6} wrap="wrap">
                          {citations.map(entry => (
                            <Button
                              key={entry.id}
                              size="compact-xs"
                              variant="light"
                              color="indigo"
                              leftSection={<IconBook size={12} />}
                              onClick={() => openKnowledge(entry)}
                            >
                              {entry.id} · {entry.title}
                            </Button>
                          ))}
                        </Group>
                      )}
                    </Stack>
                  )}
                </Stack>
              );
            })}
            <div ref={bottomRef} />
          </Stack>
        )}
      </ScrollArea>

      <div style={{ padding: 10, borderTop: '1px solid var(--qp-border)', background: '#ffffff' }}>
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <Textarea
            style={{ flex: 1 }}
            size="xs"
            autosize
            minRows={1}
            maxRows={4}
            placeholder="继续追问…"
            disabled={!canAsk || diagnosing}
            value={followUpText}
            onChange={event => setFollowUpText(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitFollowUp();
              }
            }}
          />
          <ActionIcon
            size="md"
            variant="filled"
            disabled={!canAsk || diagnosing || !followUpText.trim()}
            onClick={submitFollowUp}
            aria-label="发送追问"
          >
            <IconSend size={14} />
          </ActionIcon>
        </Group>
      </div>
    </aside>
  );
}
