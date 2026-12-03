import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NumberInput,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { IconAlertCircle, IconCheck, IconPlugConnected, IconTrash } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { MAX_OUTPUT_TOKENS, testModel, type Compatibility, type ModelConfig } from './model';

const defaultConfig: ModelConfig = {
  base_url: 'https://api.deepseek.com/v1',
  api_key: '',
  model: 'deepseek-chat',
  context_length: 128_000,
  max_output_tokens: 4096,
};

const checks = [
  ['connection', '服务连通'],
  ['authentication', 'API Key 认证'],
  ['model', '模型可用'],
  ['tools', '函数工具调用'],
] as const;

const checkText = { pass: '通过', fail: '失败', unchecked: '未检查' };
const checkColor = { pass: 'teal', fail: 'red', unchecked: 'gray' };

interface Props {
  config: ModelConfig | null;
  close: () => void;
  save: (config: ModelConfig | null) => void;
}

export function ModelSettings({ config, close, save }: Props) {
  const [draft, setDraft] = useState<ModelConfig>(config ?? defaultConfig);
  const [result, setResult] = useState<Compatibility>();
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  function change<K extends keyof ModelConfig>(key: K, value: ModelConfig[K]) {
    setDraft(current => ({ ...current, [key]: value }));
    setError('');
    setResult(undefined);
  }

  function validateDraft(): ModelConfig | undefined {
    const value: ModelConfig = {
      ...draft,
      base_url: draft.base_url.trim(),
      model: draft.model.trim(),
      api_key: draft.api_key.trim(),
    };
    if (!value.base_url || !/^https?:\/\/.+/.test(value.base_url)) {
      setError('请输入有效的 API Endpoint（如 https://api.openai.com/v1）。');
      return;
    }
    if (!value.model || !value.api_key || /[^\x21-\x7e]/.test(value.api_key)) {
      setError('请填写 Model ID 和有效的 API Key。');
      return;
    }
    if (!Number.isInteger(value.context_length) || value.context_length < 1024) {
      setError('上下文长度需为不小于 1024 的整数。');
      return;
    }
    if (!Number.isInteger(value.max_output_tokens) || value.max_output_tokens < 128) {
      setError('最大输出 Token 需为不小于 128 的整数。');
      return;
    }
    if (value.max_output_tokens >= value.context_length) {
      setError('最大输出 Token 必须小于上下文长度。');
      return;
    }
    return value;
  }

  async function handleTest() {
    const value = validateDraft();
    if (!value || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setTesting(true);
    setError('');
    setResult(undefined);
    try {
      const response = await testModel(value, controller.signal);
      if (!controller.signal.aborted) setResult(response);
    } catch {
      if (!controller.signal.aborted) setError('兼容性检查请求失败，可稍后重试。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setTesting(false);
    }
  }

  function persist(value: ModelConfig | null) {
    try {
      save(value);
    } catch {
      setError('浏览器无法写入模型配置，请检查站点存储权限。');
    }
  }

  return (
    <Modal
      opened
      onClose={close}
      title="模型配置"
      centered
      size="md"
      closeButtonProps={{ 'aria-label': '关闭模型配置' }}
    >
      <form
        onSubmit={event => {
          event.preventDefault();
          const value = validateDraft();
          if (value) persist(value);
        }}
      >
        <Stack gap="sm">
          <TextInput
            label="Endpoint"
            placeholder="https://api.openai.com/v1"
            required
            disabled={testing}
            value={draft.base_url}
            onChange={event => change('base_url', event.currentTarget.value)}
          />

          <PasswordInput
            label="API Key"
            placeholder="sk-..."
            autoComplete="new-password"
            required
            disabled={testing}
            value={draft.api_key}
            onChange={event => change('api_key', event.currentTarget.value)}
          />

          <TextInput
            label="Model"
            placeholder="gpt-4o / deepseek-chat"
            required
            disabled={testing}
            value={draft.model}
            onChange={event => change('model', event.currentTarget.value)}
          />

          <Group grow>
            <NumberInput
              label="上下文"
              min={1024}
              max={1048576}
              disabled={testing}
              value={draft.context_length}
              onChange={value => change('context_length', typeof value === 'number' ? Math.trunc(value) : 0)}
            />
            <NumberInput
              label="最大输出"
              min={128}
              max={MAX_OUTPUT_TOKENS}
              disabled={testing}
              value={draft.max_output_tokens}
              onChange={value => change('max_output_tokens', typeof value === 'number' ? Math.trunc(value) : 0)}
            />
          </Group>

          {error && (
            <Alert color="red" variant="light" icon={<IconAlertCircle size={16} />}>
              {error}
            </Alert>
          )}

          {result && (
            <Paper withBorder p="sm" radius="md" bg="gray.0">
              <Stack gap={6}>
                {checks.map(([key, label]) => (
                  <Group key={key} justify="space-between">
                    <Text size="xs">{label}</Text>
                    <Badge size="sm" variant="light" color={checkColor[result[key]]}>
                      {checkText[result[key]]}
                    </Badge>
                  </Group>
                ))}
                <Text size="xs" c="dimmed" mt={4}>{result.message}</Text>
              </Stack>
            </Paper>
          )}

          <Group justify="space-between" mt="xs">
            <div>
              {config && (
                <Button
                  variant="subtle"
                  color="red"
                  size="sm"
                  leftSection={<IconTrash size={14} />}
                  disabled={testing}
                  onClick={() => persist(null)}
                >
                  清除配置
                </Button>
              )}
            </div>
            <Group gap="xs">
              <Button
                variant="default"
                size="sm"
                leftSection={<IconPlugConnected size={14} />}
                loading={testing}
                onClick={handleTest}
              >
                测试连接
              </Button>
              <Button
                type="submit"
                size="sm"
                leftSection={<IconCheck size={14} />}
                disabled={testing}
              >
                保存配置
              </Button>
            </Group>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
