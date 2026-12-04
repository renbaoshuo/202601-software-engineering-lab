import { useEffect, useRef } from 'react';
import { SQLite, sql as sqlLang } from '@codemirror/lang-sql';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { MergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { IconCheck, IconPlayerPlay } from '@tabler/icons-react';

const diffTheme = EditorView.theme({
  '&': {
    backgroundColor: '#ffffff',
    color: '#0f172a',
  },
  '.cm-scroller': {
    alignItems: 'stretch',
    lineHeight: '1.65',
    fontFamily: 'var(--qp-mono)',
  },
  '.cm-gutters': {
    backgroundColor: '#f8fafc',
    color: '#94a3b8',
    borderRight: '1px solid #e5e7eb',
    padding: '0',
    margin: '0',
    userSelect: 'none',
  },
  '.cm-gutter.cm-lineNumbers': {
    minWidth: '40px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    width: '100%',
    boxSizing: 'border-box',
    padding: '0 10px 0 12px',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-content': {
    padding: '8px 0',
  },
  '.cm-line': {
    padding: '0 10px',
  },
});

interface SqlDiffModalProps {
  opened: boolean;
  onClose: () => void;
  originalSql: string;
  finalSql: string;
  onApply: (sql: string, andRun: boolean) => void;
}

export function SqlDiffModal({ opened, onClose, originalSql, finalSql, onApply }: SqlDiffModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!opened) return;
    let merge: MergeView | null = null;
    const frame = requestAnimationFrame(() => {
      const parent = containerRef.current;
      if (!parent) return;
      parent.innerHTML = '';
      const sharedExtensions = [
        lineNumbers(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        sqlLang({ dialect: SQLite }),
        diffTheme,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
      ];
      merge = new MergeView({
        parent,
        a: {
          doc: originalSql.trim() || '-- （未提供原始 SQL）',
          extensions: sharedExtensions,
        },
        b: {
          doc: finalSql,
          extensions: sharedExtensions,
        },
        highlightChanges: true,
        gutter: true,
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      merge?.destroy();
    };
  }, [opened, originalSql, finalSql]);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="SQL 修改对比（Diff）"
      size="xl"
      centered
      padding="md"
    >
      <Stack gap="sm">
        <Group grow>
          <Text size="xs" fw={600} c="dimmed">原 SQL</Text>
          <Text size="xs" fw={600} c="teal">最终 SQL</Text>
        </Group>
        <div ref={containerRef} className="qp-diff-wrap" />
        <Group justify="flex-end" mt="xs">
          <Button variant="default" onClick={onClose}>关闭</Button>
          <Button
            variant="light"
            leftSection={<IconCheck size={15} />}
            onClick={() => {
              onApply(finalSql, false);
              onClose();
            }}
          >
            采纳到编辑器
          </Button>
          <Button
            leftSection={<IconPlayerPlay size={15} />}
            onClick={() => {
              onApply(finalSql, true);
              onClose();
            }}
          >
            采纳并运行
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
