import { TooltipProvider } from '@/coop-ui/Tooltip';
import { GQLUserPermission } from '@/graphql/generated';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ManualReviewQueuesDashboard from './ManualReviewQueuesDashboard';

let reviewableQueues: {
  id: string;
  name: string;
  description: string | null;
  pendingJobCount: number;
  oldestJobCreatedAt: string | null;
  isDefaultQueue: boolean;
  isAppealsQueue: boolean;
}[] = [];

let permissions: GQLUserPermission[] = [];
const deleteAllJobs = vi.fn();

beforeEach(() => {
  permissions = [];
  deleteAllJobs.mockClear();
});

vi.mock('../../../graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../graphql/generated')>()),
  useGQLManualReviewQueuesQuery: () => ({
    loading: false,
    error: undefined,
    refetch: vi.fn(),
    data: {
      myOrg: { hasAppealsEnabled: true, previewJobsViewEnabled: false },
      me: {
        id: 'user-1',
        permissions,
        favoriteMRTQueues: [],
        reviewableQueues,
      },
    },
  }),
  useGQLGetResolvedJobsForUserQuery: () => ({ data: undefined }),
  useGQLGetSkippedJobsForUserQuery: () => ({ data: undefined }),
  useGQLRoutingRulesQuery: () => ({ data: undefined }),
  useGQLAddFavoriteMrtQueueMutation: () => [vi.fn()],
  useGQLRemoveFavoriteMrtQueueMutation: () => [vi.fn()],
  useGQLDeleteManualReviewQueueMutation: () => [vi.fn()],
  useGQLDeleteAllJobsFromQueueMutation: () => [deleteAllJobs],
}));

function appealsQueue(pendingJobCount: number) {
  return {
    id: 'appeals-queue',
    name: 'Appeals Queue',
    description: null,
    pendingJobCount,
    oldestJobCreatedAt: null,
    isDefaultQueue: false,
    isAppealsQueue: true,
  };
}

function reportsQueue(pendingJobCount: number) {
  return {
    ...appealsQueue(pendingJobCount),
    id: 'reports-queue',
    name: 'Reports Queue',
    isAppealsQueue: false,
  };
}

function renderDashboard() {
  render(
    <HelmetProvider>
      <TooltipProvider>
        <MemoryRouter>
          <ManualReviewQueuesDashboard />
        </MemoryRouter>
      </TooltipProvider>
    </HelmetProvider>,
  );
}

describe('ManualReviewQueuesDashboard appeals tab indicator', () => {
  it('shows a dot on the Appeals tab when an appeals queue has pending jobs', () => {
    reviewableQueues = [appealsQueue(3)];
    renderDashboard();
    const appealsTab = screen.getByRole('tab', { name: /Appeals$/ });
    expect(
      within(appealsTab).getByRole('img', { name: 'Pending appeals' }),
    ).toBeInTheDocument();
  });

  it('hides the dot when only non-appeals queues have pending jobs', () => {
    reviewableQueues = [appealsQueue(0), reportsQueue(5)];
    renderDashboard();
    expect(screen.getByRole('tab', { name: 'Appeals' })).toBeInTheDocument();
    expect(
      screen.queryByRole('img', { name: 'Pending appeals' }),
    ).not.toBeInTheDocument();
  });
});

describe('Delete All Jobs', () => {
  it('dismisses the destructive confirmation with Escape and clears the queue name', async () => {
    permissions = [GQLUserPermission.ManageOrg];
    reviewableQueues = [reportsQueue(3)];
    renderDashboard();

    const deleteButton = screen.getByRole('button', {
      name: 'Delete All Jobs',
    });
    expect(deleteButton).toHaveClass('ant-btn-dangerous');
    fireEvent.click(deleteButton);

    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('textbox', { name: /queue name/ }),
      {
        target: { value: 'Reports Queue' },
      },
    );
    expect(
      within(dialog).getByRole('button', { name: 'Confirm' }),
    ).toBeEnabled();

    fireEvent.keyDown(dialog, { key: 'Escape', keyCode: 27 });
    // jsdom doesn't complete CSS transitions on the dialog.
    await waitFor(() => expect(dialog).toHaveClass('ant-zoom-leave-active'));
    fireEvent(dialog, new Event('webkitAnimationEnd', { bubbles: true }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(deleteAllJobs).not.toHaveBeenCalled();

    fireEvent.click(deleteButton);
    expect(screen.getByRole('textbox', { name: /queue name/ })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  });
});

it('gives the queue description space to wrap while keeping the description visible', () => {
  const description = 'Review reported content for a policy violation.';
  reviewableQueues = [{ ...reportsQueue(3), description }];
  renderDashboard();

  expect(screen.getByText(description)).toHaveClass('min-w-[320px]');
});
