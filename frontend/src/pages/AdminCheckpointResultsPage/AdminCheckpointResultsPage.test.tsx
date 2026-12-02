import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { AdminMentorCheckpointResults, AdminTraineeCheckpointAttemptDetail } from '@itp/types';

import AdminCheckpointResultsPage from './AdminCheckpointResultsPage';
import { getAdminCheckpointResults, getAdminTraineeCheckpointAttempt } from '../../api/admin';
import { mockAdmin } from '../../test/fixtures/admin';

vi.mock('../../context/Useauth', () => ({
  useAuth: () => ({
    user: mockAdmin,
    status: 'authenticated',
    isAuthenticated: true,
    login: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../../api/admin', () => ({
  getAdminCheckpointResults: vi.fn(),
  getAdminTraineeCheckpointAttempt: vi.fn(),
}));

const results: AdminMentorCheckpointResults = [
  {
    id: 'attempt-a',
    traineeId: 'trainee-a',
    traineeName: 'Asha K',
    traineeEmail: 'asha@vonnue.com',
    checkpointId: 'checkpoint-1',
    checkpointTitle: 'JavaScript checkpoint',
    checkpointTotalMarks: 10,
    checkpointPassingMarks: 5,
    attemptNumber: 1,
    status: 'SUBMITTED',
    startedAt: '2026-11-20T09:00:00.000Z',
    deadlineAt: '2026-11-20T10:00:00.000Z',
    submittedAt: '2026-11-20T09:45:00.000Z',
    submissionReason: 'MANUAL',
    totalScore: 8,
    percentage: 80,
    passed: true,
    gradedAt: '2026-11-21T10:00:00.000Z',
    resultVisible: true,
  },
  {
    id: 'attempt-b',
    traineeId: 'trainee-b',
    traineeName: 'Rahul S',
    traineeEmail: 'rahul@vonnue.com',
    checkpointId: 'checkpoint-1',
    checkpointTitle: 'JavaScript checkpoint',
    checkpointTotalMarks: 10,
    checkpointPassingMarks: 5,
    attemptNumber: 2,
    status: 'SUBMITTED',
    startedAt: '2026-11-20T09:00:00.000Z',
    deadlineAt: '2026-11-20T10:00:00.000Z',
    submittedAt: '2026-11-20T09:50:00.000Z',
    submissionReason: 'MANUAL',
    totalScore: 4,
    percentage: 40,
    passed: false,
    gradedAt: '2026-11-21T10:00:00.000Z',
    resultVisible: true,
  },
];

const detail: AdminTraineeCheckpointAttemptDetail = {
  ...results[1],
  feedback: 'Review the joins chapter.',
  gradedByName: 'Mentor Alice',
  questions: [
    {
      id: 'question-1',
      orderIndex: 1,
      title: 'Choose the clause',
      promptMarkdown: 'Which clause sorts a result set?',
      type: 'MULTIPLE_CHOICE',
      marks: 5,
      options: ['WHERE', 'ORDER BY', 'GROUP BY'],
      correctOption: 'ORDER BY',
      codeLanguage: null,
      runtime: null,
      runCommand: null,
      setupSql: null,
      starterFiles: null,
    },
  ],
  answers: [
    {
      questionId: 'question-1',
      answerText: null,
      selectedOption: 'WHERE',
      fileName: null,
      fileMimeType: null,
      fileSize: null,
      files: null,
      awardedMarks: 0,
      feedback: null,
      savedAt: '2026-11-20T09:30:00.000Z',
    },
  ],
  events: [],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/checkpoint-results']}>
      <AdminCheckpointResultsPage />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.mocked(getAdminCheckpointResults).mockResolvedValue(results);
  vi.mocked(getAdminTraineeCheckpointAttempt).mockResolvedValue(detail);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AdminCheckpointResultsPage', () => {
  it('lists every assigned trainee result in one table', async () => {
    renderPage();

    expect(await screen.findByText('Asha K')).toBeInTheDocument();
    expect(screen.getByText('asha@vonnue.com')).toBeInTheDocument();
    expect(screen.getByText('Rahul S')).toBeInTheDocument();
    expect(screen.getByText('rahul@vonnue.com')).toBeInTheDocument();
    expect(screen.getAllByText('JavaScript checkpoint')).toHaveLength(2);
    expect(screen.getByText('2 results · 2 trainees')).toBeInTheDocument();
    expect(getAdminCheckpointResults).toHaveBeenCalledTimes(1);
  });

  it("opens the selected trainee's result read-only", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Rahul S');
    const rows = screen.getAllByRole('row');
    const rahulRow = rows.find((row) => within(row).queryByText('Rahul S'));
    expect(rahulRow).toBeDefined();

    await user.click(within(rahulRow as HTMLElement).getByRole('button', { name: 'View result' }));

    expect(getAdminTraineeCheckpointAttempt).toHaveBeenCalledWith('trainee-b', 'attempt-b');
    const dialog = await screen.findByRole('dialog', { name: 'Checkpoint result' });
    expect(await within(dialog).findByText('Review the joins chapter.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Rahul S · Attempt #2/)).toBeInTheDocument();
    expect(within(dialog).getByText('WHERE')).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: /grade|publish/i })
    ).not.toBeInTheDocument();
  });

  it('shows the empty state when no assigned trainee has submitted a result', async () => {
    vi.mocked(getAdminCheckpointResults).mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('No checkpoint results yet')).toBeInTheDocument();
    expect(
      screen.getByText('Submitted results for your assigned trainees appear here.')
    ).toBeInTheDocument();
  });
});
