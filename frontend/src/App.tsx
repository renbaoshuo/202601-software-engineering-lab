import {
  ActionIcon,
  Alert,
  Button,
  Collapse,
  Drawer,
  Group,
  Loader,
  Menu,
  Modal,
  ScrollArea,
  Stack,
  Tabs,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCircleDashed,
  IconDatabase,
  IconDotsVertical,
  IconEdit,
  IconHistory,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconPlayerPlay,
  IconPlus,
  IconSettings,
  IconSparkles,
  IconTable,
  IconTerminal2,
  IconTrash,
} from '@tabler/icons-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { buildSample, inspectSample, runSql, type Cell, type RunResult, type TableInfo } from './api';
import { DiagnosisPanel, KnowledgeDetails, ToolDetails } from './DiagnosisPanel';
import {
  applyDiagnosisEvent,
  failDiagnosis,
  streamDiagnosis,
  type ChatMessage,
  type DiagnosisRun,
  type KnowledgeEntry,
} from './diagnosis';
import { readModelConfig, storeModelConfig, type ModelConfig } from './model';
import { QueryResult } from './QueryResult';
import { RunHistory } from './RunHistory';
import { SampleTablesView } from './SampleTablesView';
import { SqlDiffModal } from './SqlDiffView';
import { SqlEditor } from './SqlEditor';
import { useWorkspace, type Session, type StoredRun } from './workspace';

const ModelSettings = lazy(() => import('./ModelSettings').then(module => ({ default: module.ModelSettings })));

function executionPreview(details: Record<string, unknown>): RunResult | undefined {
  const { status, elapsed_ms, columns, preview, message, code } = details;
  if (typeof elapsed_ms !== 'number') return;
  if ((status === 'ok' || status === 'empty') && Array.isArray(columns) && Array.isArray(preview)) {
    return {
      status,
      elapsed_ms,
      columns: columns as string[],
      rows: preview as Cell[][],
      truncated: Boolean(details.truncated || details.preview_truncated),
      affected_rows: typeof details.affected_rows === 'number' ? details.affected_rows : undefined,
      tables: Array.isArray(details.tables) ? details.tables as TableInfo[] : undefined,
    };
  }
  if ((status === 'error' || status === 'timeout') && typeof message === 'string' && typeof code === 'string') {
    return { status, elapsed_ms, code, message };
  }
}

function titleFor(session: Session) {
  if (session.draft.title?.trim()) return session.draft.title.trim();
  return session.draft.problem.trim().split('\n', 1)[0]?.slice(0, 32) || '未命名题目';
}

function sessionPassed(session: Session) {
  return session.turns.some(t => t.status === 'complete' && t.result?.verification === 'passed');
}

type Inspector = { sessionId: string } & ({ turnId: string; toolId: string } | { entry: KnowledgeEntry });

export default function App() {
  const workspace = useWorkspace();
  const [model, setModel] = useState(readModelConfig);
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [problemExpanded, setProblemExpanded] = useState(true);
  const [problemTab, setProblemTab] = useState<string | null>('problem');
  const [bottomTab, setBottomTab] = useState<string | null>('result');
  const [problemError, setProblemError] = useState('');
  const [sampleErrors, setSampleErrors] = useState<Record<string, string | undefined>>({});
  const [parsingSessions, setParsingSessions] = useState<Record<string, boolean | undefined>>({});
  const [diagnosisIssue, setDiagnosisIssue] = useState('');
  const [detail, setDetail] = useState<Inspector>();
  const [diffState, setDiffState] = useState<{ originalSql: string; finalSql: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; value: string } | null>(null);
  const [runningRuns, setRunningRuns] = useState<Record<string, 'running' | 'failed' | undefined>>({});

  const diagnosisRequests = useRef(new Map<string, AbortController>());
  const debugLocks = useRef(new Set<string>());
  const runningRequests = useRef(new Set<string>());
  const parsingRequests = useRef(new Set<string>());
  const activeSessionRef = useRef('');
  const activeId = workspace.state?.activeId ?? '';
  useEffect(() => {
    activeSessionRef.current = activeId;
  }, [activeId]);
  const session = workspace.state?.sessions.find(item => item.draft.id === workspace.state?.activeId);

  if (!session || !workspace.state) {
    return (
      <Group justify="center" align="center" h="100vh" gap="xs">
        <Loader size="sm" />
        <Text size="sm" c="dimmed">正在恢复工作台…</Text>
      </Group>
    );
  }

  const { draft, turns, runs } = session;
  const { id: sessionId, problem, sample, expectedOutput, seedSql, sql } = draft;
  const tables = draft.tables ?? [];
  const sampleError = sampleErrors[sessionId] ?? '';
  const parsingSample = Boolean(parsingSessions[sessionId]);
  const fingerprintFor = (prob: string, samp: string) => (samp.trim() ? `S:${samp.trim()}` : `P:${prob.trim()}`);
  const currentFingerprint = fingerprintFor(problem, sample);
  const sampleOutdated = Boolean((problem.trim() || sample.trim()) && (!tables.length || draft.seedFingerprint !== currentFingerprint));
  const output = runs.filter(run => run.source === 'manual').at(-1);
  const running = runningRuns[sessionId] === 'running';
  const diagnosing = turns.some(turn => turn.status === 'running');
  const saveStatus = workspace.saveStates[sessionId];

  const selectedDetail = detail?.sessionId === sessionId ? detail : undefined;
  const tool = selectedDetail && 'toolId' in selectedDetail
    ? turns.find(turn => turn.id === selectedDetail.turnId)?.tools.find(item => item.id === selectedDetail.toolId)
    : undefined;
  const entry = selectedDetail && 'entry' in selectedDetail ? selectedDetail.entry : undefined;

  function setSessionSampleError(targetId: string, msg: string) {
    setSampleErrors(prev => ({ ...prev, [targetId]: msg || undefined }));
  }

  function switchSession(id?: string) {
    setProblemError('');
    setDiagnosisIssue('');
    setDetail(undefined);
    if (id) workspace.selectSession(id);
    else workspace.addSession();
  }

  async function ensureSampleReady(options?: {
    forceRebuild?: boolean;
    switchToSchema?: boolean;
    fillFromProblem?: boolean;
  }): Promise<{ ok: boolean; seedSql: string; sample: string; expectedOutput: string; fingerprint: string }> {
    const targetId = sessionId;
    const hasInput = Boolean(problem.trim() || sample.trim());
    if (!hasInput) {
      return {
        ok: true,
        seedSql: seedSql.trim(),
        sample: sample.trim(),
        expectedOutput: expectedOutput.trim(),
        fingerprint: currentFingerprint,
      };
    }

    if (
      !options?.forceRebuild
      && !options?.fillFromProblem
      && seedSql.trim()
      && tables.length > 0
      && draft.seedFingerprint === currentFingerprint
    ) {
      return {
        ok: true,
        seedSql: seedSql.trim(),
        sample: sample.trim(),
        expectedOutput: expectedOutput.trim(),
        fingerprint: currentFingerprint,
      };
    }

    if (parsingRequests.current.has(targetId)) {
      return {
        ok: false,
        seedSql: seedSql.trim(),
        sample: sample.trim(),
        expectedOutput: expectedOutput.trim(),
        fingerprint: currentFingerprint,
      };
    }

    parsingRequests.current.add(targetId);
    setParsingSessions(prev => ({ ...prev, [targetId]: true }));
    setSessionSampleError(targetId, '');
    try {
      const candidate = options?.fillFromProblem ? '' : sample.trim();
      if (candidate && /\bCREATE\s+TABLE\b/i.test(candidate)) {
        const direct = await inspectSample(candidate);
        if (direct.status === 'ok' && direct.tables.length > 0) {
          const nextFingerprint = fingerprintFor(problem, candidate);
          workspace.edit(targetId, {
            seedSql: candidate,
            seedFingerprint: nextFingerprint,
            tables: direct.tables,
          });
          if (options?.switchToSchema && activeSessionRef.current === targetId) setBottomTab('schema');
          return {
            ok: true,
            seedSql: candidate,
            sample: candidate,
            expectedOutput: expectedOutput.trim(),
            fingerprint: nextFingerprint,
          };
        }
      }

      if (!model) {
        setSessionSampleError(
          targetId,
          '当前样例不是可直接执行的 SQL 建表语句。请先配置模型由 AI 从题面解析并生成样例，或在样例区粘贴 CREATE TABLE / INSERT 语句。',
        );
        if (activeSessionRef.current === targetId) {
          setProblemExpanded(true);
          setProblemTab('sample');
        }
        return {
          ok: false,
          seedSql: '',
          sample: sample.trim(),
          expectedOutput: expectedOutput.trim(),
          fingerprint: currentFingerprint,
        };
      }

      const built = await buildSample(model, {
        problem: problem.trim(),
        sample: options?.fillFromProblem ? '' : sample.trim(),
        expectedOutput: options?.fillFromProblem ? '' : expectedOutput.trim(),
      });
      if (built.status === 'ok') {
        const shouldFillSample = Boolean(options?.fillFromProblem || !sample.trim());
        const nextSample = shouldFillSample ? built.seed_sql : sample;
        const shouldFillExpected = Boolean(
          (options?.fillFromProblem || !expectedOutput.trim()) && built.expected_output?.trim(),
        );
        const nextExpected = shouldFillExpected ? built.expected_output!.trim() : expectedOutput;
        const nextFingerprint = fingerprintFor(problem, nextSample);
        workspace.edit(targetId, {
          sample: nextSample,
          expectedOutput: nextExpected,
          seedSql: built.seed_sql,
          seedFingerprint: nextFingerprint,
          tables: built.tables,
        });
        if (options?.switchToSchema && activeSessionRef.current === targetId) setBottomTab('schema');
        return {
          ok: true,
          seedSql: built.seed_sql,
          sample: nextSample.trim(),
          expectedOutput: nextExpected.trim(),
          fingerprint: nextFingerprint,
        };
      }
      setSessionSampleError(targetId, built.message);
      if (activeSessionRef.current === targetId) {
        setProblemExpanded(true);
        setProblemTab('sample');
      }
      return {
        ok: false,
        seedSql: '',
        sample: sample.trim(),
        expectedOutput: expectedOutput.trim(),
        fingerprint: currentFingerprint,
      };
    } catch {
      setSessionSampleError(targetId, '生成或解析样例表结构失败，请检查模型配置与网络连接。');
      if (activeSessionRef.current === targetId) {
        setProblemExpanded(true);
        setProblemTab('sample');
      }
      return {
        ok: false,
        seedSql: '',
        sample: sample.trim(),
        expectedOutput: expectedOutput.trim(),
        fingerprint: currentFingerprint,
      };
    } finally {
      parsingRequests.current.delete(targetId);
      setParsingSessions(prev => ({ ...prev, [targetId]: false }));
    }
  }

  async function applyCustomSeedSql(nextSeedSql: string) {
    const targetId = sessionId;
    const trimmed = nextSeedSql.trim();
    if (!trimmed || parsingRequests.current.has(targetId)) return;
    parsingRequests.current.add(targetId);
    setParsingSessions(prev => ({ ...prev, [targetId]: true }));
    setSessionSampleError(targetId, '');
    try {
      const res = await inspectSample(trimmed);
      if (res.status === 'ok') {
        const shouldSyncSample = !sample.trim() || /\bCREATE\s+TABLE\b/i.test(sample);
        const nextSample = shouldSyncSample ? trimmed : sample;
        workspace.edit(targetId, {
          sample: nextSample,
          seedSql: trimmed,
          seedFingerprint: fingerprintFor(problem, nextSample),
          tables: res.tables,
        });
      } else {
        setSessionSampleError(targetId, res.message);
      }
    } catch {
      setSessionSampleError(targetId, '应用自定义样例 SQL 失败。');
    } finally {
      parsingRequests.current.delete(targetId);
      setParsingSessions(prev => ({ ...prev, [targetId]: false }));
    }
  }

  async function runQuery(overrideSql?: string) {
    const targetId = sessionId;
    const queryText = (overrideSql ?? sql).trim();
    if (!queryText || runningRequests.current.has(targetId) || parsingRequests.current.has(targetId)) return;
    runningRequests.current.add(targetId);
    setRunningRuns(previous => ({ ...previous, [targetId]: 'running' }));
    setBottomTab('result');
    try {
      const prepared = await ensureSampleReady({ forceRebuild: false, switchToSchema: false });
      if (!prepared.ok) {
        setRunningRuns(previous => ({ ...previous, [targetId]: undefined }));
        return;
      }
      const result = await runSql(prepared.seedSql, queryText);
      workspace.addRun({
        id: crypto.randomUUID(),
        sessionId: targetId,
        createdAt: new Date().getTime(),
        sql: queryText,
        source: 'manual',
        result,
      });
      setRunningRuns(previous => ({ ...previous, [targetId]: undefined }));
    } catch {
      setRunningRuns(previous => ({ ...previous, [targetId]: 'failed' }));
    } finally {
      runningRequests.current.delete(targetId);
    }
  }

  async function startDebug(followUp?: string) {
    const targetId = sessionId;
    if (debugLocks.current.has(targetId) || diagnosisRequests.current.has(targetId)) return;
    setDiagnosisIssue('');
    if (!problem.trim()) {
      setProblemError('开始调试前请先填写题面描述。');
      setProblemExpanded(true);
      setProblemTab('problem');
      return;
    }
    if (!model) {
      setModelSettingsOpen(true);
      return;
    }
    const identity = {
      id: model.model,
      baseUrl: model.base_url.replace(/\/$/, '').replace(/\/chat\/completions$/, ''),
    };
    if (draft.model && (draft.model.id !== identity.id || draft.model.baseUrl !== identity.baseUrl)) {
      setDiagnosisIssue(`此题目会话已绑定 ${draft.model.id}。请恢复原模型配置，或新建题目使用当前模型。`);
      return;
    }

    debugLocks.current.add(targetId);
    let activeSample = sample.trim();
    let activeExpected = expectedOutput.trim();
    let activeSeedSql = seedSql.trim();
    let activeFingerprint = currentFingerprint;

    try {
      if (!followUp && sampleOutdated) {
        const prepared = await ensureSampleReady({
          forceRebuild: false,
          fillFromProblem: !activeSample,
        });
        if (prepared.ok) {
          activeSample = prepared.sample;
          activeExpected = prepared.expectedOutput;
          activeSeedSql = prepared.seedSql;
          activeFingerprint = prepared.fingerprint;
        }
      }

      const snapshot = {
        problem: problem.trim(),
        sample: activeSample,
        expected_output: activeExpected,
        seed_sql: activeSeedSql,
        sql: sql.trim(),
      };
      const turn: DiagnosisRun = {
        id: crypto.randomUUID(),
        snapshot,
        followUp,
        status: 'running',
        tools: [],
      };
      const messages: ChatMessage[] = turns
        .filter(previous => previous.status === 'complete' && previous.result)
        .slice(-4)
        .flatMap(previous => [
          { role: 'user', content: (previous.followUp || previous.snapshot.problem).slice(0, 1800) },
          {
            role: 'assistant',
            content: `${previous.result!.summary}\n${previous.result!.final_sql ?? ''}`.trim().slice(0, 1800),
          },
        ]);

      const controller = new AbortController();
      const toolSql = new Map<string, string>();
      diagnosisRequests.current.set(targetId, controller);
      workspace.addTurn(targetId, turn, identity);

      try {
        await streamDiagnosis(model, snapshot, messages, followUp, controller.signal, event => {
          let execution: StoredRun | undefined;
          let resolvedSeed: string | undefined;
          let resolvedTables: TableInfo[] | undefined;

          if (event.type === 'tool_started' && event.sql) {
            toolSql.set(event.call_id, event.sql);
          }
          if (event.type === 'tool_result' && event.name === 'execute_sql') {
            const statement = toolSql.get(event.call_id);
            const result = executionPreview(event.details);
            if (statement && result) {
              execution = {
                id: `${turn.id}:${event.call_id}`,
                sessionId: targetId,
                createdAt: Date.now(),
                source: 'agent',
                turnId: turn.id,
                sql: statement,
                result,
              };
            }
          }
          if (event.type === 'tool_result' && event.name === 'setup_sample_db' && event.status === 'ok') {
            if (typeof event.details.seed_sql === 'string') resolvedSeed = event.details.seed_sql;
            if (Array.isArray(event.details.tables)) resolvedTables = event.details.tables as TableInfo[];
          }
          if (event.type === 'diagnosis' && event.result.resolved_seed_sql) {
            resolvedSeed = event.result.resolved_seed_sql;
          }

          workspace.updateTurn(
            targetId,
            turn.id,
            current => applyDiagnosisEvent(current, event),
            {
              run: execution,
              seedSql: resolvedSeed,
              seedFingerprint: resolvedSeed ? activeFingerprint : undefined,
              tables: resolvedTables,
            },
          );
        });
      } catch (error) {
        const aborted = controller.signal.aborted;
        const message = aborted
          ? '已停止本次调试。'
          : error instanceof TypeError
            ? '调试连接失败，请检查服务状态后重试。'
            : error instanceof Error && error.name === 'Error'
              ? error.message
              : '调试中断，可重新请求。';
        workspace.updateTurn(targetId, turn.id, current => failDiagnosis(current, message));
      } finally {
        diagnosisRequests.current.delete(targetId);
      }
    } finally {
      debugLocks.current.delete(targetId);
    }
  }

  function stopDebug() {
    diagnosisRequests.current.get(sessionId)?.abort();
  }

  function applySql(nextSql: string, andRun: boolean) {
    workspace.edit(sessionId, { sql: nextSql });
    if (andRun) void runQuery(nextSql);
  }

  function saveModel(config: ModelConfig | null) {
    storeModelConfig(config);
    setModel(config);
    setModelSettingsOpen(false);
    setDiagnosisIssue('');
  }

  return (
    <div className="qp-shell">
      <header className="qp-topbar">
        <Group gap="xs">
          <Tooltip label={sidebarOpen ? '收起侧栏' : '展开侧栏'} withArrow>
            <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setSidebarOpen(v => !v)} aria-label="切换侧边栏">
              {sidebarOpen ? <IconLayoutSidebarLeftCollapse size={17} /> : <IconLayoutSidebarLeftExpand size={17} />}
            </ActionIcon>
          </Tooltip>
          <Group gap={7}>
            <div
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                background: '#1971c2',
                color: '#fff',
                display: 'grid',
                placeItems: 'center',
                fontFamily: 'var(--qp-mono)',
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              ›_
            </div>
            <Text fw={700} size="sm" style={{ letterSpacing: '-0.02em' }}>QueryPilot</Text>
          </Group>

          {saveStatus === 'saving' && <Text size="xs" c="dimmed">保存中…</Text>}
          {saveStatus === 'failed' && (
            <Button size="compact-xs" variant="subtle" color="red" onClick={() => workspace.retry(sessionId)}>
              保存失败 · 重试
            </Button>
          )}
        </Group>

        <Button
          size="compact-sm"
          variant="subtle"
          color="dark"
          leftSection={
            <span
              className="qp-dot"
              style={{ background: model ? '#12b886' : '#fab005' }}
            />
          }
          rightSection={<IconSettings size={14} color="#64748b" />}
          onClick={() => setModelSettingsOpen(true)}
        >
          {model ? model.model : '配置模型'}
        </Button>
      </header>

      <div className="qp-body">
        {sidebarOpen && (
          <aside className="qp-sidebar" aria-label="题目列表">
            <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--qp-border)' }}>
              <Button
                fullWidth
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => switchSession()}
              >
                新建题目
              </Button>
            </div>
            <ScrollArea style={{ flex: 1 }} p={6} type="auto">
              <Stack gap={2}>
                {workspace.state.sessions
                  .slice()
                  .sort((a, b) => b.draft.updatedAt - a.draft.updatedAt)
                  .map(item => {
                    const active = item.draft.id === sessionId;
                    const passed = sessionPassed(item);
                    return (
                      <div
                        key={item.draft.id}
                        className="qp-session-row"
                        data-active={active}
                        onClick={() => switchSession(item.draft.id)}
                      >
                        <Group justify="space-between" wrap="nowrap" gap={4}>
                          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                            {passed ? (
                              <IconCheck size={13} color="#099268" style={{ flexShrink: 0 }} />
                            ) : (
                              <IconCircleDashed size={13} color="#94a3b8" style={{ flexShrink: 0 }} />
                            )}
                            <Text size="xs" fw={active ? 600 : 450} truncate>
                              {titleFor(item)}
                            </Text>
                          </Group>
                          <Menu position="bottom-end" withinPortal>
                            <Menu.Target>
                              <ActionIcon
                                size="xs"
                                variant="subtle"
                                color="gray"
                                onClick={e => e.stopPropagation()}
                                aria-label="题目操作"
                              >
                                <IconDotsVertical size={12} />
                              </ActionIcon>
                            </Menu.Target>
                            <Menu.Dropdown>
                              <Menu.Item
                                leftSection={<IconEdit size={13} />}
                                onClick={e => {
                                  e.stopPropagation();
                                  setRenameTarget({ id: item.draft.id, value: titleFor(item) });
                                }}
                              >
                                重命名
                              </Menu.Item>
                              <Menu.Item
                                color="red"
                                leftSection={<IconTrash size={13} />}
                                onClick={e => {
                                  e.stopPropagation();
                                  workspace.deleteSession(item.draft.id);
                                }}
                              >
                                删除
                              </Menu.Item>
                            </Menu.Dropdown>
                          </Menu>
                        </Group>
                      </div>
                    );
                  })}
              </Stack>
            </ScrollArea>
          </aside>
        )}

        <main className="qp-center">
          <ScrollArea style={{ flex: 1 }} type="auto">
            {workspace.loadError && (
              <Alert color="red" variant="light" radius={0} icon={<IconAlertCircle size={15} />}>
                <Text size="xs">本地历史读取失败，当前以临时会话运行。</Text>
              </Alert>
            )}

            <section className="qp-section">
              <div className="qp-pane-header">
                <Tabs value={problemTab} onChange={setProblemTab} variant="pills" radius="sm">
                  <Tabs.List>
                    <Tabs.Tab value="problem" py={4} px={10} fz="xs">题面</Tabs.Tab>
                    <Tabs.Tab value="sample" py={4} px={10} fz="xs">
                      <Group gap={5}>
                        <span>样例</span>
                        {tables.length > 0 && !sampleOutdated && (
                          <span className="qp-dot" style={{ background: '#12b886' }} />
                        )}
                        {sampleOutdated && (
                          <span className="qp-dot" style={{ background: '#fab005' }} />
                        )}
                      </Group>
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs>

                <Group gap={6}>
                  {problemTab === 'sample' && (
                    <>
                      <Button
                        size="compact-xs"
                        variant="light"
                        leftSection={<IconSparkles size={12} />}
                        loading={parsingSample}
                        disabled={!problem.trim()}
                        onClick={() => void ensureSampleReady({ forceRebuild: true, fillFromProblem: true, switchToSchema: true })}
                      >
                        从题面填充
                      </Button>
                      {sample.trim() && (
                        <Button
                          size="compact-xs"
                          variant="default"
                          leftSection={<IconDatabase size={12} />}
                          loading={parsingSample}
                          onClick={() => void ensureSampleReady({ forceRebuild: true, switchToSchema: true })}
                        >
                          解析
                        </Button>
                      )}
                    </>
                  )}
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="gray"
                    onClick={() => setProblemExpanded(v => !v)}
                    aria-label="展开或收起题目区"
                  >
                    {problemExpanded ? <IconChevronUp size={15} /> : <IconChevronDown size={15} />}
                  </ActionIcon>
                </Group>
              </div>

              <Collapse expanded={problemExpanded}>
                <div style={{ padding: '10px 14px' }}>
                  {problemTab === 'problem' ? (
                    <Textarea
                      size="xs"
                      styles={{ input: { height: 148, resize: 'none', overflowY: 'auto' } }}
                      placeholder="粘贴 SQL 题面…"
                      value={problem}
                      error={problemError || undefined}
                      onChange={event => {
                        workspace.edit(sessionId, { problem: event.currentTarget.value });
                        setProblemError('');
                      }}
                    />
                  ) : (
                    <div className="qp-sample-grid">
                      <Textarea
                        size="xs"
                        styles={{ input: { height: 148, resize: 'none', overflowY: 'auto', fontFamily: 'var(--qp-mono)', fontSize: 12 } }}
                        placeholder="建表 SQL 或样例表格…"
                        value={sample}
                        error={sampleError || undefined}
                        onChange={event => {
                          workspace.edit(sessionId, { sample: event.currentTarget.value });
                          setSessionSampleError(sessionId, '');
                        }}
                      />
                      <Textarea
                        size="xs"
                        styles={{ input: { height: 148, resize: 'none', overflowY: 'auto', fontFamily: 'var(--qp-mono)', fontSize: 12 } }}
                        placeholder="期望输出（可选）…"
                        value={expectedOutput}
                        onChange={event => workspace.edit(sessionId, { expectedOutput: event.currentTarget.value })}
                      />
                    </div>
                  )}
                </div>
              </Collapse>
            </section>

            <section className="qp-section">
              <div className="qp-pane-header">
                <Group gap="xs">
                  <Text fw={650} size="xs">SQL</Text>
                  <Text size="xs" c="dimmed" className="qp-mono">SQLite</Text>
                </Group>
                <Group gap={6}>
                  <Button
                    size="compact-xs"
                    variant="default"
                    leftSection={<IconPlayerPlay size={13} />}
                    loading={running || parsingSample}
                    disabled={!sql.trim()}
                    onClick={() => void runQuery()}
                  >
                    {parsingSample ? '解析样例…' : '运行'}
                  </Button>
                  <Button
                    size="compact-xs"
                    leftSection={<IconSparkles size={13} />}
                    loading={diagnosing || parsingSample}
                    onClick={() => void startDebug()}
                  >
                    {parsingSample && !running ? '解析样例…' : '调试求解'}
                  </Button>
                </Group>
              </div>

              {diagnosisIssue && (
                <Alert color="red" variant="light" radius={0} icon={<IconAlertCircle size={15} />}>
                  <Text size="xs">{diagnosisIssue}</Text>
                </Alert>
              )}

              <SqlEditor
                value={sql}
                onChange={value => workspace.edit(sessionId, { sql: value })}
                onRun={() => void runQuery()}
                tables={tables}
              />
            </section>

            <section>
              <Tabs value={bottomTab} onChange={setBottomTab}>
                <Tabs.List px={14} bg="gray.0">
                  <Tabs.Tab value="result" fz="xs" py={8} leftSection={<IconTerminal2 size={13} />}>
                    结果
                  </Tabs.Tab>
                  <Tabs.Tab value="schema" fz="xs" py={8} leftSection={<IconTable size={13} />}>
                    表结构{tables.length > 0 ? ` (${tables.length})` : ''}
                  </Tabs.Tab>
                  <Tabs.Tab value="history" fz="xs" py={8} leftSection={<IconHistory size={13} />}>
                    记录{runs.length > 0 ? ` (${runs.length})` : ''}
                  </Tabs.Tab>
                </Tabs.List>

                <Tabs.Panel value="result" p="sm">
                  <QueryResult
                    output={output}
                    expectedOutput={expectedOutput}
                    running={running}
                    failed={runningRuns[sessionId] === 'failed'}
                    diagnosing={diagnosing}
                    onDebugError={() => void startDebug('请排查当前 SQL 报错并给出正确写法。')}
                  />
                </Tabs.Panel>

                <Tabs.Panel value="schema" p="sm">
                  <SampleTablesView
                    tables={tables}
                    seedSql={seedSql}
                    error={sampleError}
                    canBuild={Boolean(problem.trim() || sample.trim())}
                    building={parsingSample}
                    onBuildSample={() => void ensureSampleReady({
                      forceRebuild: true,
                      fillFromProblem: !sample.trim(),
                      switchToSchema: true,
                    })}
                    onUpdateSeedSql={next => void applyCustomSeedSql(next)}
                    onInsertToken={token => {
                      const sep = sql && !/\s$/.test(sql) ? ' ' : '';
                      workspace.edit(sessionId, { sql: `${sql}${sep}${token}` });
                    }}
                  />
                </Tabs.Panel>

                <Tabs.Panel value="history" p="sm">
                  <RunHistory
                    runs={runs}
                    onLoadSql={statement => workspace.edit(sessionId, { sql: statement })}
                  />
                </Tabs.Panel>
              </Tabs>
            </section>
          </ScrollArea>
        </main>

        <DiagnosisPanel
          turns={turns}
          hasModel={Boolean(model)}
          diagnosing={diagnosing}
          canAsk={Boolean(problem.trim())}
          onOpenModelSettings={() => setModelSettingsOpen(true)}
          onAskFollowUp={question => void startDebug(question)}
          onStop={stopDebug}
          openTool={(turnId, toolId) => setDetail({ sessionId, turnId, toolId })}
          openKnowledge={item => setDetail({ sessionId, entry: item })}
          onOpenDiff={(originalSql, finalSql) => setDiffState({ originalSql, finalSql })}
          onApplySql={applySql}
        />
      </div>

      {modelSettingsOpen && (
        <Suspense fallback={null}>
          <ModelSettings config={model} close={() => setModelSettingsOpen(false)} save={saveModel} />
        </Suspense>
      )}

      {diffState && (
        <SqlDiffModal
          opened
          onClose={() => setDiffState(null)}
          originalSql={diffState.originalSql}
          finalSql={diffState.finalSql}
          onApply={applySql}
        />
      )}

      <Drawer
        opened={Boolean(entry || tool)}
        onClose={() => setDetail(undefined)}
        title={entry ? 'SQLite 知识点详情' : '调试步骤证据'}
        position="right"
        size="lg"
        padding="md"
      >
        {entry ? (
          <KnowledgeDetails entry={entry} />
        ) : tool ? (
          <ToolDetails tool={tool} openKnowledge={item => setDetail({ sessionId, entry: item })} />
        ) : null}
      </Drawer>

      <Modal
        opened={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
        title="重命名题目"
        centered
        size="sm"
      >
        <form
          onSubmit={event => {
            event.preventDefault();
            if (renameTarget) {
              workspace.edit(renameTarget.id, { title: renameTarget.value.trim() });
              setRenameTarget(null);
            }
          }}
        >
          <Stack gap="sm">
            <TextInput
              value={renameTarget?.value ?? ''}
              onChange={event =>
                setRenameTarget(prev => prev ? { ...prev, value: event.currentTarget.value } : null)
              }
              placeholder="输入题目标题"
              autoFocus
            />
            <Group justify="flex-end">
              <Button variant="default" size="xs" onClick={() => setRenameTarget(null)}>取消</Button>
              <Button type="submit" size="xs">保存</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </div>
  );
}
