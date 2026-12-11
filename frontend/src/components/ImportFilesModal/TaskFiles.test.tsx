import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TaskCodeResponse } from '@itp/types';
import { renderWithQueryClient } from '../../test/renderWithQueryClient';
import TaskFiles from './TaskFiles';
import type { ImportedFile } from './ImportFilesModal';

const mocks = vi.hoisted(() => ({
  getTaskCode: vi.fn(),
}));

vi.mock('../../api/tasks', () => ({
  getTaskCode: mocks.getTaskCode,
}));

const filesByTask: Record<string, TaskCodeResponse> = {
  task1: {
    updatedAt: null,
    files: [
      { path: 'src/one.js', content: 'one' },
      { path: 'src/nested/two.js', content: 'two' },
    ],
  },
  task2: {
    updatedAt: null,
    files: [{ path: 'src/one.js', content: 'other one' }],
  },
};

function SelectionHarness() {
  const [selection, setSelection] = useState<Record<string, ImportedFile>>({});

  return (
    <>
      <output data-testid="selected-files">{Object.keys(selection).join(',')}</output>
      <div data-testid="task1-tree">
        <TaskFiles
          taskId="task1"
          label="html_day1_task1"
          selection={selection}
          setSelection={setSelection}
        />
      </div>
      <div data-testid="task2-tree">
        <TaskFiles
          taskId="task2"
          label="html_day1_task2"
          selection={selection}
          setSelection={setSelection}
        />
      </div>
    </>
  );
}

describe('TaskFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTaskCode.mockImplementation((taskId: string) => Promise.resolve(filesByTask[taskId]));
  });

  it('selects folder contents, shows partial selection, and keeps tasks distinct', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<SelectionHarness />);
    const task1Tree = within(screen.getByTestId('task1-tree'));
    const task2Tree = within(screen.getByTestId('task2-tree'));

    const folderCheckbox = await task1Tree.findByRole('checkbox', { name: 'Select src' });
    await user.click(folderCheckbox);

    expect(task1Tree.getByRole('checkbox', { name: 'Select one.js' })).toBeChecked();
    expect(task1Tree.getByRole('checkbox', { name: 'Select nested' })).toBeChecked();
    expect(screen.getByTestId('selected-files')).toHaveTextContent(
      'task1:src/nested/two.js,task1:src/one.js'
    );

    await user.click(task1Tree.getByRole('checkbox', { name: 'Select one.js' }));
    expect(folderCheckbox).toBePartiallyChecked();
    expect(screen.getByTestId('selected-files')).toHaveTextContent('task1:src/nested/two.js');

    await user.click(await task2Tree.findByRole('checkbox', { name: 'Select one.js' }));
    expect(screen.getByTestId('selected-files')).toHaveTextContent(
      'task1:src/nested/two.js,task2:src/one.js'
    );
  });
});
