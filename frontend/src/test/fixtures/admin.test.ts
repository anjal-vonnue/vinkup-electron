import { describe, expect, it } from 'vitest';
import { catalogDays } from '../../api/mockTasks';
import { buildAdminTaskCode } from './admin';

// Sneha has finished every day, so every catalog task has a saved "progress" row.
const completedEverythingTrainee = '3f0c1a52-8d4e-4b7a-9a11-0c5d2e7b1004';

describe('buildAdminTaskCode saved-work marker', () => {
  it('keeps package.json valid JSON instead of appending a comment', () => {
    const result = buildAdminTaskCode(completedEverythingTrainee, 'ts-day-01-t-1');
    if (result.kind !== 'ok') throw new Error('expected a task code result');

    const packageJson = result.data.files.find((file) => file.path === 'package.json');
    expect(packageJson).toBeDefined();
    expect(() => {
      JSON.parse(packageJson!.content);
    }).not.toThrow();
    expect(packageJson!.content).not.toContain('mock: trainee work saved here');
  });

  it('still marks a source file so saved work differs from the starter', () => {
    const result = buildAdminTaskCode(completedEverythingTrainee, 'ts-day-01-t-1');
    if (result.kind !== 'ok') throw new Error('expected a task code result');

    expect(
      result.data.files.some((file) => file.content.includes('mock: trainee work saved here'))
    ).toBe(true);
  });

  it('keeps every JSON file valid for every saved task', () => {
    for (const day of catalogDays) {
      for (const task of day.tasks) {
        const result = buildAdminTaskCode(completedEverythingTrainee, task.id);
        if (result.kind !== 'ok') continue;

        for (const file of result.data.files) {
          if (!file.path.endsWith('.json')) continue;
          expect(() => {
            JSON.parse(file.content);
          }, `${task.id}: ${file.path}`).not.toThrow();
        }
      }
    }
  });

  it('uses a Prisma comment for schema.prisma, not SQL dashes', () => {
    const result = buildAdminTaskCode(completedEverythingTrainee, 'prisma-day-01-t-1');
    if (result.kind !== 'ok') throw new Error('expected a task code result');

    const schema = result.data.files.find((file) => file.path.endsWith('.prisma'));
    expect(schema).toBeDefined();
    if (schema && schema.content.includes('mock: trainee work saved here')) {
      expect(schema.content).toContain('// mock: trainee work saved here');
      expect(schema.content).not.toContain('-- mock: trainee work saved here');
    }
  });
});
