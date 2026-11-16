// 工具安全策略域：删除类操作识别、命令预览截断、安全确认问句构建与答复判定。
// 自 coworkRunner.ts 原样外提（依赖会话状态的 requestSafetyApproval/
// enforceToolSafetyPolicy 留在 CoworkRunner 类内）。
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { sanitizeToolPayload } from './coworkStreamSanitize';

const DELETE_TOOL_NAMES = new Set(['delete', 'remove', 'unlink', 'rmdir']);
const SAFETY_APPROVAL_ALLOW_OPTION = '允许本次操作';
const SAFETY_APPROVAL_DENY_OPTION = '拒绝本次操作';
const DELETE_COMMAND_RE = /\b(rm|rmdir|unlink|del|erase|remove-item)\b/i;
const FIND_DELETE_COMMAND_RE = /\bfind\b[\s\S]*\s-delete\b/i;
const GIT_CLEAN_COMMAND_RE = /\bgit\s+clean\b/i;

export { SAFETY_APPROVAL_ALLOW_OPTION, SAFETY_APPROVAL_DENY_OPTION };

export function extractToolCommand(toolInput: Record<string, unknown>): string {
  const commandLike = toolInput.command ?? toolInput.cmd ?? toolInput.script;
  return typeof commandLike === 'string' ? commandLike : '';
}

export function isDeleteOperation(toolName: string, toolInput: Record<string, unknown>): boolean {
  const normalizedToolName = toolName.toLowerCase();
  if (DELETE_TOOL_NAMES.has(normalizedToolName)) {
    return true;
  }

  if (normalizedToolName !== 'bash') {
    return false;
  }

  const command = extractToolCommand(toolInput);
  if (!command.trim()) {
    return false;
  }
  return DELETE_COMMAND_RE.test(command)
    || FIND_DELETE_COMMAND_RE.test(command)
    || GIT_CLEAN_COMMAND_RE.test(command);
}

export function truncateCommandPreview(command: string, maxLength = 120): string {
  const compact = command.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength)}...`;
}

export function buildSafetyQuestionInput(
  question: string,
  requestedToolName: string,
  requestedToolInput: Record<string, unknown>
): Record<string, unknown> {
  return {
    questions: [
      {
        header: '安全确认',
        question,
        options: [
          {
            label: SAFETY_APPROVAL_ALLOW_OPTION,
            description: '仅允许当前这一次操作继续执行。',
          },
          {
            label: SAFETY_APPROVAL_DENY_OPTION,
            description: '拒绝当前操作，保持文件安全边界。',
          },
        ],
      },
    ],
    answers: {},
    context: {
      requestedToolName,
      requestedToolInput: sanitizeToolPayload(requestedToolInput),
    },
  };
}

export function isSafetyApproval(result: PermissionResult, question: string): boolean {
  if (result.behavior === 'deny') {
    return false;
  }

  const updatedInput = result.updatedInput;
  if (!updatedInput || typeof updatedInput !== 'object') {
    return false;
  }

  const answers = (updatedInput as Record<string, unknown>).answers;
  if (!answers || typeof answers !== 'object') {
    return false;
  }

  const rawAnswer = (answers as Record<string, unknown>)[question];
  if (typeof rawAnswer !== 'string') {
    return false;
  }

  return rawAnswer
    .split('|||')
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(SAFETY_APPROVAL_ALLOW_OPTION);
}
