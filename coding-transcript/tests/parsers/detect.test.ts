import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectAndParse } from '../../src/parsers';
import { antigravityParser } from '../../src/parsers/antigravity';
import { openCodeParser } from '../../src/parsers/opencode';
import { claudeCodeParser } from '../../src/parsers/claude-code';
import { ompParser } from '../../src/parsers/omp';
import { standardChatParser } from '../../src/parsers/standard-chat';

const antigravityFixturePath = resolve(import.meta.dir, '../../fixtures/audigma.antigravity.jsonl');
const opencodeFixturePath = resolve(import.meta.dir, '../../fixtures/audigma.opencode.json');
const claudeCodeFixturePath = resolve(import.meta.dir, '../../fixtures/audigma.claude-code.jsonl');
const ompFixturePath = resolve(import.meta.dir, '../../fixtures/audigma.omp.jsonl');

const antigravityRaw = readFileSync(antigravityFixturePath, 'utf8');
const opencodeRaw = readFileSync(opencodeFixturePath, 'utf8');
const claudeCodeRaw = readFileSync(claudeCodeFixturePath, 'utf8');
const ompRaw = readFileSync(ompFixturePath, 'utf8');

function extractSampleRecords(rawText: string, maxSamples = 5): any[] {
  const records: any[] = [];
  try {
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed)) return parsed.slice(0, maxSamples);
    if (parsed && typeof parsed === 'object') return [parsed];
  } catch {}

  const lines = rawText.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
      if (records.length >= maxSamples) break;
    } catch {}
  }
  return records;
}

describe('Platform Auto-Detection (detectAndParse)', () => {
  describe('Positive Detection', () => {
    it('correctly auto-detects audigma.antigravity.jsonl as antigravity', () => {
      const result = detectAndParse(antigravityRaw);
      expect(result.platform.id).toBe('antigravity');
      expect(result.platform.name).toBe('Antigravity');
    });

    it('correctly auto-detects audigma.opencode.json as opencode', () => {
      const result = detectAndParse(opencodeRaw);
      expect(result.platform.id).toBe('opencode');
      expect(result.platform.name).toBe('OpenCode');
    });

    it('correctly auto-detects audigma.claude-code.jsonl as claude_code', () => {
      const result = detectAndParse(claudeCodeRaw);
      expect(result.platform.id).toBe('claude_code');
      expect(result.platform.name).toBe('Claude Code');
    });

    it('correctly auto-detects audigma.omp.jsonl as omp', () => {
      const result = detectAndParse(ompRaw);
      expect(result.platform.id).toBe('omp');
      expect(result.platform.name).toBe('OMP');
    });
  });

  describe('False-Positive / Collision Resistance', () => {
    it('audigma.antigravity.jsonl does not falsely trigger other parsers', () => {
      const samples = extractSampleRecords(antigravityRaw);
      expect(openCodeParser.detect(antigravityRaw, samples)).toBe(false);
      expect(claudeCodeParser.detect(antigravityRaw, samples)).toBe(false);
      expect(standardChatParser.detect(antigravityRaw, samples)).toBe(false);
    });

    it('audigma.opencode.json does not falsely trigger other parsers', () => {
      const samples = extractSampleRecords(opencodeRaw);
      expect(antigravityParser.detect(opencodeRaw, samples)).toBe(false);
      expect(claudeCodeParser.detect(opencodeRaw, samples)).toBe(false);
      expect(standardChatParser.detect(opencodeRaw, samples)).toBe(false);
    });

    it('audigma.claude-code.jsonl does not falsely trigger other parsers', () => {
      const samples = extractSampleRecords(claudeCodeRaw);
      expect(antigravityParser.detect(claudeCodeRaw, samples)).toBe(false);
      expect(openCodeParser.detect(claudeCodeRaw, samples)).toBe(false);
      expect(ompParser.detect(claudeCodeRaw, samples)).toBe(false);
      expect(standardChatParser.detect(claudeCodeRaw, samples)).toBe(false);
    });

    it('audigma.omp.jsonl does not falsely trigger other parsers', () => {
      const samples = extractSampleRecords(ompRaw);
      expect(antigravityParser.detect(ompRaw, samples)).toBe(false);
      expect(openCodeParser.detect(ompRaw, samples)).toBe(false);
      expect(claudeCodeParser.detect(ompRaw, samples)).toBe(false);
      expect(standardChatParser.detect(ompRaw, samples)).toBe(false);
    });
  });

  describe('Forced Platform Override', () => {
    it('forces openCodeParser when forcedPlatformId is opencode', () => {
      const result = detectAndParse(antigravityRaw, 'opencode');
      expect(result.platform.id).toBe('opencode');
    });

    it('forces antigravityParser when forcedPlatformId is antigravity', () => {
      const result = detectAndParse(opencodeRaw, 'antigravity');
      expect(result.platform.id).toBe('antigravity');
    });

    it('forces claudeCodeParser when forcedPlatformId is claude_code', () => {
      const result = detectAndParse(opencodeRaw, 'claude_code');
      expect(result.platform.id).toBe('claude_code');
    });

    it('forces ompParser when forcedPlatformId is omp', () => {
      const result = detectAndParse(opencodeRaw, 'omp');
      expect(result.platform.id).toBe('omp');
    });
  });

  describe('Edge Cases & Fallbacks', () => {
    it('returns unknown platform and empty timeline for empty string', () => {
      const result = detectAndParse('');
      expect(result.platform.id).toBe('unknown');
      expect(result.timeline).toEqual([]);
      expect(result.totalTokens).toBe(0);
      expect(result.recordCount).toBe(0);
    });

    it('returns unknown platform and empty timeline for whitespace-only input', () => {
      const result = detectAndParse('   \n\t  \n  ');
      expect(result.platform.id).toBe('unknown');
      expect(result.timeline).toEqual([]);
      expect(result.totalTokens).toBe(0);
      expect(result.recordCount).toBe(0);
    });

    it('safely falls back to default fallback without throwing on malformed JSON', () => {
      expect(() => {
        const result = detectAndParse('{"broken json: true, ');
        expect(result.platform.id).toBe('antigravity');
        expect(Array.isArray(result.timeline)).toBe(true);
      }).not.toThrow();
    });

    it('safely falls back to default fallback without throwing on arbitrary unstructured text', () => {
      expect(() => {
        const result = detectAndParse('2026-10-31 12:00:00 [INFO] System booted\nRandom unstructured log lines\n');
        expect(result.platform.id).toBe('antigravity');
        expect(Array.isArray(result.timeline)).toBe(true);
      }).not.toThrow();
    });
  });
});
