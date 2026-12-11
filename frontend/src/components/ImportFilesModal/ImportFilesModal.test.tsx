import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CourseDaysResponse, DayTask, TaskCodeResponse } from '@itp/types';
import { renderWithQueryClient } from '../../test/renderWithQueryClient';
import ImportFilesModal from './ImportFilesModal';

const mocks = vi.hoisted(() => ({
  getCourseDays: vi.fn(),
  getDayTasks: vi.fn(),
  getTaskCode: vi.fn(),
}));

vi.mock('../../api/courses', () => ({
  getCourseDays: mocks.getCourseDays,
}));
vi.mock('../../api/days', () => ({
  getDayTasks: mocks.getDayTasks,
}));
vi.mock('../../api/tasks', () => ({
  getTaskCode: mocks.getTaskCode,
}));

const days: CourseDaysResponse = [
  {
    id: 'day-1',
    courseId: 'html',
    dayNumber: 1,
    title: 'HTML basics',
    description: 'Learn HTML.',
    status: 'UNLOCKED',
  },
];

const tasks: DayTask[] = [
  {
    id: 'task-1',
    sequenceOrder: 1,
    title: 'First task',
    status: 'completed',
    isStretchGoal: false,
  },
  {
    id: 'task-2',
    sequenceOrder: 2,
    title: 'Second task',
    status: 'completed',
    isStretchGoal: false,
  },
];

const taskCode: Record<string, TaskCodeResponse> = {
  'task-1': { updatedAt: null, files: [{ path: 'first.js', content: 'first' }] },
  'task-2': { updatedAt: null, files: [{ path: 'second.js', content: 'second' }] },
};

describe('ImportFilesModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCourseDays.mockResolvedValue(days);
    mocks.getDayTasks.mockResolvedValue(tasks);
    mocks.getTaskCode.mockImplementation((taskId: string) => Promise.resolve(taskCode[taskId]));
  });

  it('imports selected files from more than one completed task', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onImport = vi.fn();
    renderWithQueryClient(
      <ImportFilesModal open currentTaskId="current-task" onClose={onClose} onImport={onImport} />
    );

    await user.click(await screen.findByRole('button', { name: 'Day 1: HTML basics' }));

    await user.click(await screen.findByRole('button', { name: 'Show files for First task' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select first.js' }));

    await user.click(await screen.findByRole('button', { name: 'Show files for Second task' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select second.js' }));

    expect(screen.getByText('2 files selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import selected' }));

    expect(onImport).toHaveBeenCalledWith([
      { path: 'first.js', content: 'first', label: 'html_day1_task1' },
      { path: 'second.js', content: 'second', label: 'html_day1_task2' },
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
