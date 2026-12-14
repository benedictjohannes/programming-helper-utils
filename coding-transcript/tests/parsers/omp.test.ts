import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ompParser } from '../../src/parsers/omp';
import type { TimelineItemType } from '../../src/types';

const fixturePath = resolve(import.meta.dir, '../../fixtures/audigma.omp.jsonl');
const fixtureRaw = readFileSync(fixturePath, 'utf8');

describe('OMP Parser (ompParser)', () => {
  const result = ompParser.parse(fixtureRaw);

  describe('Record & Turn Integrity', () => {
    it('parses records and produces a non-empty timeline', () => {
      expect(result.recordCount).toBe(637);
      expect(result.timeline.length).toBeGreaterThan(0);
      expect(result.platform.id).toBe('omp');
      expect(result.platform.name).toBe('OMP');
    });

    it('ensures each turn has valid id, known type, and ISO createdAt timestamp', () => {
      const validTypes: TimelineItemType[] = ['user_input', 'tool_call', 'model_response', 'system_message'];

      for (const item of result.timeline) {
        expect(typeof item.id).toBe('string');
        expect(item.id.length).toBeGreaterThan(0);
        expect(validTypes).toContain(item.type);
        expect(typeof item.createdAt).toBe('string');
        expect(Number.isNaN(Date.parse(item.createdAt))).toBe(false);
      }
    });

    it('generates normalized TimelineItem[] with contiguous stepIndex values', () => {
      result.timeline.forEach((item, index) => {
        expect(item.stepIndex).toBe(index);
      });
    });
  });

  describe('Tool Invocation & Result Pairing', () => {
    const toolTurns = result.timeline.filter((item) => item.type === 'tool_call');
    const allTools = toolTurns.flatMap((item) => item.tools || []);

    it('contains all 180 tool calls paired with results', () => {
      expect(toolTurns.length).toBeGreaterThan(0);
      expect(allTools.length).toBe(180);
    });

    it('populates status and error states accurately', () => {
      const errors = allTools.filter((t) => t.status === 'ERROR');
      const done = allTools.filter((t) => t.status === 'DONE');
      expect(errors.length).toBe(5);
      expect(done.length).toBe(175);

      for (const tool of allTools) {
        expect(typeof tool.name).toBe('string');
        expect(tool.name.length).toBeGreaterThan(0);
        expect(typeof tool.args).toBe('object');
        expect(tool.args).not.toBeNull();
        expect(typeof tool.outputContent).toBe('string');
      }
    });

    it('populates fileOperation for write and edit tool calls', () => {
      const writeTool = allTools.find((t) => t.name === 'write');
      expect(writeTool).toBeDefined();
      expect(writeTool?.fileOperation?.type).toBe('write');
      expect(writeTool?.fileOperation?.path).toContain('make_dop.py');
      expect(writeTool?.fileOperation?.content?.length).toBeGreaterThan(0);

      const editTool = allTools.find((t) => t.name === 'edit');
      expect(editTool).toBeDefined();
      expect(editTool?.fileOperation?.type).toBe('edit');
      expect(editTool?.fileOperation?.path).toContain('user-data.tmpl');
      expect(editTool?.fileOperation?.diffText?.length).toBeGreaterThan(0);
    });
  });

  describe('Model Metadata & Thinking', () => {
    it('extracts model info and thinking level variant on assistant turns', () => {
      const turnsWithModel = result.timeline.filter((t) => t.modelInfo);
      expect(turnsWithModel.length).toBeGreaterThan(0);

      const firstModelTurn = turnsWithModel[0]!;
      expect(firstModelTurn.modelInfo?.model).toBe('claude-sonnet-5-5');
      expect(firstModelTurn.modelInfo?.provider).toBe('anthropic');
      expect(firstModelTurn.modelInfo?.variant).toBe('thinking: medium');
    });

    it('captures thinking blocks', () => {
      const turnsWithThinking = result.timeline.filter((t) => t.thinking);
      expect(turnsWithThinking.length).toBeGreaterThan(0);
      for (const item of turnsWithThinking) {
        expect(typeof item.thinking).toBe('string');
        expect(item.thinking!.length).toBeGreaterThan(0);
      }
    });
  });

  describe('User Input, File Mentions & Async Results', () => {
    it('parses all 28 user prompts', () => {
      const userTurns = result.timeline.filter((t) => t.type === 'user_input');
      expect(userTurns.length).toBe(28);
    });

    it('surfaces fileMention and async-result as system_message items', () => {
      const sysTurns = result.timeline.filter((t) => t.type === 'system_message');
      expect(sysTurns.length).toBe(5);
      expect(sysTurns.some((s) => s.content?.includes('docs/hardware-references/fiio-k17.md'))).toBe(true);
      expect(sysTurns.some((s) => s.content?.includes('<system-notice>'))).toBe(true);
    });
  });

  describe('Token Accounting', () => {
    it('computes positive totalTokens and populates turn-level tokens', () => {
      expect(result.totalTokens).toBeGreaterThan(0);
      const turnsWithTokens = result.timeline.filter((t) => t.tokens);
      expect(turnsWithTokens.length).toBe(196);
    });
  });
});
