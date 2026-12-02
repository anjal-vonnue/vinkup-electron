import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { LeaveRequest } from '@itp/types';

import StaffLeaveRequestsPage from './StaffLeaveRequestsPage';
import { getLeaveRequestsForReviewer, reviewLeaveRequest } from '../../api/leave';
import { ApiError } from '../../api/errors';
import { ToastProvider } from '../../components/Toast';
import { createTestQueryClient } from '../../test/renderWithQueryClient';

vi.mock('../../api/leave', () => ({
  getLeaveRequestsForReviewer: vi.fn(),
  reviewLeaveRequest: vi.fn(),
}));

const headerProps = vi.hoisted(() => ({
  navItems: [] as { to: string; label: string }[],
}));

vi.mock('../../components/AdminHeader', () => ({
  default: ({ navItems = [] }: { navItems?: { to: string; label: string }[] }) => {
    headerProps.navItems = navItems;
    return (
      <header>
        <nav aria-label="Staff navigation">
          {navItems.map((item) => (
            <a key={item.to} href={item.to}>
              {item.label}
            </a>
          ))}
        </nav>
      </header>
    );
  },
}));

const submittedAt = '2026-11-21T10:00:00.000Z';
const pending: LeaveRequest = {
  id: 'request-1',
  traineeId: 'trainee-1',
  traineeName: 'Assigned Trainee',
  assignedMentor: { id: 'mentor-1', name: 'Mock Mentor' },
  subject: 'Medical appointment',
  reason: 'A hospital appointment during lab hours.',
  status: 'PENDING',
  submittedAt,
  reviewerId: null,
  reviewerName: null,
  reviewerRole: null,
  feedback: null,
  reviewedAt: null,
  reviews: [],
  createdAt: submittedAt,
  updatedAt: submittedAt,
};
const otherMentorPending: LeaveRequest = {
  ...pending,
  id: 'request-2',
  traineeId: 'trainee-2',
  traineeName: 'Other Trainee',
  assignedMentor: { id: 'mentor-2', name: 'Other Mentor' },
  subject: 'Conference',
  reason: 'Industry conference.',
};
const decided: LeaveRequest = {
  ...pending,
  id: 'request-3',
  traineeId: 'trainee-3',
  traineeName: 'Reviewed Trainee',
  subject: 'Moving house',
  reason: 'Changing address.',
  status: 'APPROVED',
  reviewerId: 'mentor-1',
  reviewerName: 'Mock Mentor',
  reviewerRole: 'MENTOR',
  feedback: 'All the best with the move.',
  reviewedAt: '2026-11-21T12:00:00.000Z',
  reviews: [
    {
      id: 'review-1',
      reviewerId: 'mentor-1',
      reviewerName: 'Mock Mentor',
      reviewerRole: 'MENTOR',
      decision: 'APPROVED',
      feedback: 'All the best with the move.',
      reviewedAt: '2026-11-21T12:00:00.000Z',
    },
  ],
};

const mentorRejected: LeaveRequest = {
  ...pending,
  id: 'request-4',
  traineeId: 'trainee-4',
  traineeName: 'Rejected Trainee',
  subject: 'Conference',
  reason: 'Industry conference.',
  status: 'REJECTED',
  reviewerId: 'mentor-1',
  reviewerName: 'Mock Mentor',
  reviewerRole: 'MENTOR',
  feedback: 'Please choose another date.',
  reviewedAt: '2026-11-21T12:30:00.000Z',
  reviews: [
    {
      id: 'review-1',
      reviewerId: 'mentor-1',
      reviewerName: 'Mock Mentor',
      reviewerRole: 'MENTOR',
      decision: 'REJECTED',
      feedback: 'Please choose another date.',
      reviewedAt: '2026-11-21T12:30:00.000Z',
    },
  ],
};

function renderPage(area: 'admin' | 'manager' = 'admin') {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ToastProvider>
        <StaffLeaveRequestsPage area={area} />
      </ToastProvider>
    </QueryClientProvider>
  );
}

describe('StaffLeaveRequestsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The server returns only the rows in scope for the signed-in reviewer.
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([pending, decided]);
    vi.mocked(reviewLeaveRequest).mockResolvedValue({
      ...pending,
      status: 'REJECTED',
      reviewerName: 'Mock Mentor',
      reviewerRole: 'MENTOR',
      feedback: 'Please choose another date.',
      reviewedAt: '2026-11-21T13:00:00.000Z',
    });
  });

  it('keeps the checkpoints tab in the manager navigation', async () => {
    renderPage('manager');

    await screen.findByText('Assigned Trainee');
    expect(headerProps.navItems.map((item) => item.label)).toEqual([
      'Users & assignments',
      'Checkpoints',
      'Leave requests',
      'Verify certificate',
    ]);
  });

  it.each([
    ['admin', '/admin/verify-certificate'],
    ['manager', '/manager/verify-certificate'],
  ] as const)('shows the certificate verification link for %s reviewers', async (area, path) => {
    renderPage(area);

    expect(await screen.findByRole('link', { name: 'Verify certificate' })).toHaveAttribute(
      'href',
      path
    );
  });

  it('lists scoped requests with status filters', async () => {
    renderPage();

    expect(await screen.findByText('Assigned Trainee')).toBeTruthy();
    expect(screen.getByText('Reviewed Trainee')).toBeTruthy();
    expect(screen.queryByText('Other Trainee')).toBeNull();
    expect(screen.getByRole('button', { name: /Pending 1/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Approved 1/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Approved 1/ }));
    expect(screen.queryByText('Assigned Trainee')).toBeNull();
    expect(screen.getByText('Reviewed Trainee')).toBeTruthy();
  });

  it('shows the full request and recorded reviewer in the detail dialog', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    expect(screen.getByText('Changing address.')).toBeTruthy();
    expect(screen.getByText(/Mock Mentor \(mentor\)/)).toBeTruthy();
    expect(screen.getByText(/All the best with the move./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('requires feedback when rejecting a pending request', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(await screen.findByText('Add feedback before rejecting the request.')).toBeTruthy();
    expect(reviewLeaveRequest).not.toHaveBeenCalled();
  });

  it('rejects a request with feedback and shows a confirmation', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    fireEvent.change(screen.getByLabelText('Feedback / note'), {
      target: { value: 'Please choose another date.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(reviewLeaveRequest).toHaveBeenCalledWith('admin', 'request-1', {
        decision: 'REJECTED',
        feedback: 'Please choose another date.',
      })
    );
    expect(await screen.findByText('Leave request rejected.')).toBeTruthy();
  });

  it('approves a request without feedback', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(reviewLeaveRequest).toHaveBeenCalledWith('admin', 'request-1', {
        decision: 'APPROVED',
      })
    );
    expect(await screen.findByText('Leave request approved.')).toBeTruthy();
  });

  it('explains a conflicting review and refreshes the list', async () => {
    vi.mocked(reviewLeaveRequest).mockRejectedValue(
      new ApiError(409, 'ALREADY_REVIEWED', 'Another reviewer already decided this request.')
    );
    const refreshed: LeaveRequest = {
      ...pending,
      status: 'APPROVED',
      reviewerName: 'Manager',
      reviews: [
        {
          id: 'review-3',
          reviewerId: 'manager-2',
          reviewerName: 'Manager',
          reviewerRole: 'MANAGER',
          decision: 'APPROVED',
          feedback: null,
          reviewedAt: '2026-11-21T13:00:00.000Z',
        },
      ],
    };
    vi.mocked(getLeaveRequestsForReviewer)
      .mockResolvedValueOnce([pending, decided])
      .mockResolvedValueOnce([refreshed, decided]);

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(await screen.findByText('Another reviewer already decided this request.')).toBeTruthy();
    await waitFor(() => expect(getLeaveRequestsForReviewer).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText(/Manager \(manager\)/)).toBeTruthy());
  });

  it('shows the assigned Mentor column in the manager area', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([pending, otherMentorPending]);
    renderPage('manager');

    expect(await screen.findByText('Mock Mentor')).toBeTruthy();
    expect(screen.getByText('Other Mentor')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Review' })).toHaveLength(2);
  });

  it('lets a Manager reject a Mentor-approved request and shows both reviews', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([decided]);
    vi.mocked(reviewLeaveRequest).mockResolvedValue({
      ...decided,
      status: 'REJECTED',
      reviewerId: 'manager-1',
      reviewerName: 'Mock Manager',
      reviewerRole: 'MANAGER',
      feedback: 'The dates changed.',
      reviewedAt: '2026-11-21T14:00:00.000Z',
      reviews: [
        ...(decided.reviews ?? []),
        {
          id: 'review-2',
          reviewerId: 'manager-1',
          reviewerName: 'Mock Manager',
          reviewerRole: 'MANAGER',
          decision: 'REJECTED',
          feedback: 'The dates changed.',
          reviewedAt: '2026-11-21T14:00:00.000Z',
        },
      ],
    });
    renderPage('manager');

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(screen.getByText(/Mock Mentor \(mentor\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Add feedback before rejecting the request.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Feedback / note'), {
      target: { value: 'The dates changed.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(reviewLeaveRequest).toHaveBeenCalledWith('manager', 'request-3', {
        decision: 'REJECTED',
        feedback: 'The dates changed.',
      })
    );
    expect(await screen.findByText('Leave request rejected.')).toBeTruthy();
  });

  it('lets a Manager approve a Mentor-rejected request', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([mentorRejected]);
    vi.mocked(reviewLeaveRequest).mockResolvedValue({
      ...mentorRejected,
      status: 'APPROVED',
      reviewerId: 'manager-1',
      reviewerName: 'Mock Manager',
      reviewerRole: 'MANAGER',
      feedback: 'Reconsidered — approved.',
      reviewedAt: '2026-11-21T15:00:00.000Z',
      reviews: [
        ...(mentorRejected.reviews ?? []),
        {
          id: 'review-2',
          reviewerId: 'manager-1',
          reviewerName: 'Mock Manager',
          reviewerRole: 'MANAGER',
          decision: 'APPROVED',
          feedback: 'Reconsidered — approved.',
          reviewedAt: '2026-11-21T15:00:00.000Z',
        },
      ],
    });
    renderPage('manager');

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(screen.getByText(/Mock Mentor \(mentor\)/)).toBeTruthy();
    expect(
      screen.getByText(
        /A Mentor rejected this request\. You can approve it or record your own rejection\./
      )
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(reviewLeaveRequest).toHaveBeenCalledWith('manager', 'request-4', {
        decision: 'APPROVED',
      })
    );
    expect(await screen.findByText('Leave request approved.')).toBeTruthy();
  });

  it('lets a Manager re-reject a Mentor-rejected request with feedback', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([mentorRejected]);
    vi.mocked(reviewLeaveRequest).mockResolvedValue({
      ...mentorRejected,
      reviewerId: 'manager-1',
      reviewerName: 'Mock Manager',
      reviewerRole: 'MANAGER',
      feedback: 'Manager confirms the rejection.',
      reviewedAt: '2026-11-21T15:00:00.000Z',
      reviews: [
        ...(mentorRejected.reviews ?? []),
        {
          id: 'review-2',
          reviewerId: 'manager-1',
          reviewerName: 'Mock Manager',
          reviewerRole: 'MANAGER',
          decision: 'REJECTED',
          feedback: 'Manager confirms the rejection.',
          reviewedAt: '2026-11-21T15:00:00.000Z',
        },
      ],
    });
    renderPage('manager');

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Add feedback before rejecting the request.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Feedback / note'), {
      target: { value: 'Manager confirms the rejection.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(reviewLeaveRequest).toHaveBeenCalledWith('manager', 'request-4', {
        decision: 'REJECTED',
        feedback: 'Manager confirms the rejection.',
      })
    );
    expect(await screen.findByText('Leave request rejected.')).toBeTruthy();
  });

  it('does not offer a Mentor any action on a Mentor-rejected request', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([mentorRejected]);
    renderPage('admin');

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    expect(screen.getByText(/Mock Mentor \(mentor\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('does not offer a Mentor any action on a decided request', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockResolvedValue([decided]);
    renderPage('admin');

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    expect(screen.getByText(/Mock Mentor \(mentor\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('shows a load error with a retry action', async () => {
    vi.mocked(getLeaveRequestsForReviewer).mockRejectedValue(new Error('Could not load requests.'));
    renderPage();

    expect(await screen.findByText('Could not load requests.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
