import type { TimelineItem, ToolCallItem, ModelInfo, FileOperationInfo } from '../types';
import type { PlatformParser, ParseResult } from './types';

interface OmpToolResult {
  content: string;
  isError: boolean;
  diff?: string;
}

export const ompParser: PlatformParser = {
  id: 'omp',
  name: 'OMP',
  dotColor: 'bg-violet-500',
  badgeClass: 'border-violet-500/30 text-violet-400',

  detect(_rawText: string, sampleRecords: any[]): boolean {
    if (!sampleRecords || sampleRecords.length === 0) return false;
    for (const rec of sampleRecords) {
      if (!rec || typeof rec !== 'object') continue;

      if (
        rec.type === 'session' &&
        typeof rec.version === 'number' &&
        typeof rec.cwd === 'string' &&
        typeof rec.id === 'string'
      ) {
        return true;
      }

      if (rec.type === 'title' && typeof rec.title === 'string' && 'updatedAt' in rec) {
        return true;
      }

      if (rec.type === 'model_change' && 'model' in rec && 'runtime' in rec) {
        return true;
      }

      if (
        rec.type === 'message' &&
        rec.message &&
        typeof rec.message === 'object' &&
        ['user', 'assistant', 'toolResult', 'fileMention'].includes(rec.message.role) &&
        'runtime' in rec
      ) {
        return true;
      }
    }
    return false;
  },

  parse(rawText: string): ParseResult {
    const records = parseRecords(rawText);

    // Pass 1: Index tool results by toolCallId
    const toolResults = new Map<string, OmpToolResult>();
    for (const r of records) {
      if (!r || typeof r !== 'object' || r.type !== 'message') continue;
      const msg = r.message;
      if (!msg || msg.role !== 'toolResult' || !msg.toolCallId) continue;

      toolResults.set(msg.toolCallId, {
        content: extractContentText(msg.content),
        isError: msg.isError === true,
        diff: typeof msg.details?.diff === 'string' ? msg.details.diff : undefined,
      });
    }

    // Pass 2: Build normalized timeline
    const timeline: TimelineItem[] = [];
    let step = 0;
    let currentThinkingLevel: string | undefined;

    for (const r of records) {
      if (!r || typeof r !== 'object') continue;

      if (r.type === 'thinking_level_change' && typeof r.thinkingLevel === 'string') {
        currentThinkingLevel = r.thinkingLevel;
        continue;
      }

      if (r.type === 'custom_message' && r.customType === 'async-result') {
        const content = extractContentText(r.content).trim();
        if (content) {
          timeline.push({
            id: r.id ? `omp-sys-${r.id}` : `omp-sys-${step}`,
            type: 'system_message',
            stepIndex: step++,
            createdAt: formatTimestamp(r.timestamp),
            content,
          });
        }
        continue;
      }

      if (r.type !== 'message' || !r.message || typeof r.message !== 'object') continue;

      const msg = r.message;
      const createdAt = formatTimestamp(r.timestamp ?? msg.timestamp);

      if (msg.role === 'user') {
        const content = extractContentText(msg.content);
        if (content.trim()) {
          timeline.push({
            id: r.id ? `omp-user-${r.id}` : `omp-user-${step}`,
            type: 'user_input',
            stepIndex: step++,
            createdAt,
            content,
          });
        }
        continue;
      }

      if (msg.role === 'fileMention') {
        const files = Array.isArray(msg.files) ? msg.files : [];
        const paths = files.map((f: any) => f?.path).filter((p: any): p is string => typeof p === 'string' && p.length > 0);
        if (paths.length > 0) {
          timeline.push({
            id: r.id ? `omp-files-${r.id}` : `omp-files-${step}`,
            type: 'system_message',
            stepIndex: step++,
            createdAt,
            content: `Referenced files:\n${paths.map((p: string) => `- ${p}`).join('\n')}`,
          });
        }
        continue;
      }

      if (msg.role === 'assistant') {
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        const texts: string[] = [];
        const thinkingParts: string[] = [];
        const toolCallBlocks: any[] = [];

        for (const block of blocks) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            texts.push(block.text);
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
            thinkingParts.push(block.thinking.trim());
          } else if (block.type === 'toolCall') {
            toolCallBlocks.push(block);
          }
        }

        const thinkingText = thinkingParts.length > 0 ? thinkingParts.join('\n\n') : undefined;

        const modelInfo: ModelInfo | undefined = msg.model
          ? {
              model: msg.model,
              provider: msg.provider,
              variant: currentThinkingLevel ? `thinking: ${currentThinkingLevel}` : undefined,
            }
          : undefined;

        const itemTokens = msg.usage
          ? {
              input: msg.usage.input,
              output: msg.usage.output,
              cacheRead: msg.usage.cacheRead,
            }
          : undefined;

        if (texts.length > 0) {
          timeline.push({
            id: r.id ? `omp-model-${r.id}` : `omp-model-${step}`,
            type: 'model_response',
            stepIndex: step++,
            createdAt,
            content: texts.join('\n\n'),
            thinking: toolCallBlocks.length === 0 ? thinkingText : undefined,
            tokens: toolCallBlocks.length === 0 ? itemTokens : undefined,
            modelInfo,
          });
        }

        if (toolCallBlocks.length > 0) {
          const tools: ToolCallItem[] = toolCallBlocks.map((tc: any, idx: number) => {
            const toolId = tc.id || `omp-tool-${step}-${idx}`;
            const toolName = tc.name || 'tool';
            const args = tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {};
            const result = toolResults.get(toolId);

            return {
              id: toolId,
              name: toolName,
              args,
              summaryText: getToolSummary(toolName, args),
              outputContent: result ? result.content : '',
              status: result ? (result.isError ? 'ERROR' : 'DONE') : 'DONE',
              stepIndexCall: step,
              createdAt,
              fileOperation: buildFileOperation(toolName, args, result),
            };
          });

          timeline.push({
            id: r.id ? `omp-tools-${r.id}` : `omp-tools-${step}`,
            type: 'tool_call',
            stepIndex: step++,
            createdAt,
            tools,
            thinking: thinkingText,
            tokens: itemTokens,
            modelInfo,
          });
        }
      }
    }

    let totalTokens = 0;
    for (const item of timeline) {
      if (item.tokens) {
        totalTokens +=
          (item.tokens.input || 0) +
          (item.tokens.output || 0) +
          (item.tokens.cacheRead || 0);
      }
    }

    return {
      platform: {
        id: ompParser.id,
        name: ompParser.name,
        dotColor: ompParser.dotColor,
        badgeClass: ompParser.badgeClass,
      },
      timeline,
      recordCount: records.length,
      totalTokens,
    };
  },
};

function parseRecords(rawText: string): any[] {
  try {
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') return [parsed];
  } catch {}

  const records: any[] = [];
  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {}
  }
  return records;
}

function extractContentText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object' && typeof block.text === 'string') return block.text;
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }
  if (content && typeof content === 'object') {
    return JSON.stringify(content, null, 2);
  }
  return '';
}

function formatTimestamp(ts?: string | number): string {
  if (!ts) return new Date().toISOString();
  if (typeof ts === 'number') {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  const parsed = Date.parse(ts);
  if (Number.isNaN(parsed)) return new Date().toISOString();
  return new Date(parsed).toISOString();
}

function extractEditPatchPaths(input: string): string[] {
  const paths: string[] = [];
  const regex = /^\[([^\]#]+)(?:#[^\]]+)?\]/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    if (match[1]) paths.push(match[1]);
  }
  return paths;
}

function getToolSummary(name: string, args: Record<string, any>): string {
  if (!args) return name;
  const lower = name.toLowerCase();
  if (lower === 'bash') {
    return args.command || name;
  }
  if (lower === 'read' || lower === 'write') {
    const rawPath = String(args.path || args.file_path || '');
    const cleanPath = lower === 'read' ? rawPath.replace(/:\d+(-\d+)?$/, '') : rawPath;
    return cleanPath ? cleanPath.split('/').pop() || cleanPath : name;
  }
  if (lower === 'edit') {
    if (typeof args.path === 'string' && args.path) {
      return args.path.split('/').pop() || args.path;
    }
    if (typeof args.input === 'string') {
      const paths = extractEditPatchPaths(args.input);
      if (paths.length > 0) {
        return paths.map((p) => p.split('/').pop() || p).join(', ');
      }
    }
    return name;
  }
  if (lower === 'grep' && args.pattern) {
    return `grep: ${args.pattern}`;
  }
  if (lower === 'eval' && args.language) {
    return `eval (${args.language})`;
  }
  if (lower === 'todo' && args.op) {
    return `todo: ${args.op}`;
  }
  if (lower === 'task') {
    if (Array.isArray(args.tasks) && args.tasks.length > 0) {
      const ids = args.tasks.map((t: any) => t?.id).filter(Boolean);
      if (ids.length > 0) return `task: ${ids.join(', ')}`;
    }
    if (typeof args.agent === 'string' && args.agent) {
      return `task: ${args.agent}`;
    }
  }
  return name;
}

function buildFileOperation(
  toolName: string,
  args: Record<string, any>,
  result?: OmpToolResult
): FileOperationInfo | undefined {
  const lower = toolName.toLowerCase();
  if (lower === 'write') {
    return {
      type: 'write',
      path: args.path || args.file_path || '',
      content: args.content !== undefined ? String(args.content) : '',
    };
  }
  if (lower === 'edit') {
    if (typeof args.input === 'string') {
      const paths = extractEditPatchPaths(args.input);
      return {
        type: 'edit',
        path: paths[0] || args.path || '',
        diffText: result?.diff || args.input,
      };
    }
    return {
      type: 'edit',
      path: args.path || args.file_path || '',
      target: args.old_text ?? args.oldText ?? args.old_string,
      replacement: args.new_text ?? args.newText ?? args.new_string ?? '',
      diffText: result?.diff,
    };
  }
  return undefined;
}
