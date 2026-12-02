import { useEffect, useRef } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { SQLite, sql as sqlLang } from '@codemirror/lang-sql';
import { bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder as cmPlaceholder } from '@codemirror/view';
import type { TableInfo } from './api';

const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: '#ffffff',
    color: '#0f172a',
    minHeight: '220px',
    maxHeight: '360px',
  },
  '.cm-scroller': {
    minHeight: '220px',
    alignItems: 'stretch',
    lineHeight: '1.65',
    overflow: 'auto',
    fontFamily: 'var(--qp-mono)',
  },
  '.cm-content': {
    minHeight: '220px',
    padding: '10px 0',
    caretColor: '#0f172a',
  },
  '.cm-line': {
    padding: '0 12px',
  },
  '.cm-gutters': {
    backgroundColor: '#f8fafc',
    color: '#94a3b8',
    borderRight: '1px solid #e5e7eb',
    minHeight: '220px',
    padding: '0',
    margin: '0',
    userSelect: 'none',
  },
  '.cm-gutter.cm-lineNumbers': {
    minWidth: '42px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    width: '100%',
    boxSizing: 'border-box',
    padding: '0 10px 0 12px',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-activeLine': {
    backgroundColor: '#f1f5f999',
  },
  '.cm-activeLineGutter': {
    backgroundColor: '#e2e8f080',
    color: '#334155',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-placeholder': {
    color: '#94a3b8',
  },
});

function buildSchema(tables?: TableInfo[]): Record<string, string[]> {
  if (!tables?.length) return {};
  const schema: Record<string, string[]> = {};
  for (const table of tables) {
    schema[table.name] = table.columns.map(col => col.name);
  }
  return schema;
}

interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRun?: () => void;
  tables?: TableInfo[];
  placeholder?: string;
  minHeight?: number;
}

export function SqlEditor({
  value,
  onChange,
  onRun,
  tables,
  placeholder = 'SELECT ...',
  minHeight = 220,
}: SqlEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const schemaCompartment = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const initialValueRef = useRef(value);
  const initialTablesRef = useRef(tables);
  const initialPlaceholderRef = useRef(placeholder);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onRunRef.current = onRun;
  }, [onRun]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        schemaCompartment.current.of(
          sqlLang({ dialect: SQLite, schema: buildSchema(initialTablesRef.current), upperCaseKeywords: true }),
        ),
        cmPlaceholder(initialPlaceholderRef.current),
        editorTheme,
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              onRunRef.current?.();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: schemaCompartment.current.reconfigure(
        sqlLang({ dialect: SQLite, schema: buildSchema(tables), upperCaseKeywords: true }),
      ),
    });
  }, [tables]);

  return (
    <div
      ref={hostRef}
      className="qp-cm-wrap"
      style={{ minHeight }}
      aria-label="SQL 编辑器"
    />
  );
}
