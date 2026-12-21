import { TooltipProvider } from '@/coop-ui/Tooltip';
import { render, screen, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import ManualReviewQueuesDashboard from './ManualReviewQueuesDashboard';

let reviewableQueues: {
  id: string;
  name: string;
  description: string | null;
  pendingJobCount: number;
  inReviewJobCount: number;
  hasResumableJob?: boolean;
  oldestJobCreatedAt: string | null;
  isDefaultQueue: boolean;
  isAppealsQueue: boolean;
}[] = [];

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
        permissions: [],
        favoriteMRTQueues: [],
        reviewableQueues: reviewableQueues.map(
          ({ id, name, description, isDefaultQueue, isAppealsQueue }) => ({
            id,
            name,
            description,
            isDefaultQueue,
            isAppealsQueue,
          }),
        ),
      },
    },
  }),
  useGQLManualReviewQueueCountsQuery: () => ({
    data: {
      me: {
        reviewableQueues: reviewableQueues.filter(
          (queue) => queue.id !== 'new-queue',
        ),
      },
    },
    refetch: vi.fn(),
  }),
  useGQLGetResolvedJobsForUserQuery: () => ({ data: undefined }),
  useGQLGetSkippedJobsForUserQuery: () => ({ data: undefined }),
  useGQLRoutingRulesQuery: () => ({ data: undefined }),
  useGQLAddFavoriteMrtQueueMutation: () => [vi.fn()],
  useGQLRemoveFavoriteMrtQueueMutation: () => [vi.fn()],
  useGQLDeleteManualReviewQueueMutation: () => [vi.fn()],
  useGQLDeleteAllJobsFromQueueMutation: () => [vi.fn()],
}));

function appealsQueue(pendingJobCount: number) {
  return {
    id: 'appeals-queue',
    name: 'Appeals Queue',
    description: null,
    pendingJobCount,
    inReviewJobCount: 0,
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

it('shows active jobs without making them available to another reviewer', () => {
  reviewableQueues = [{ ...reportsQueue(0), inReviewJobCount: 3 }];
  renderDashboard();
  expect(screen.getByText('0 pending')).toHaveTextContent(
    '0 pending · 3 in review',
  );
  expect(
    screen.getByRole('button', { name: 'Start Reviewing' }),
  ).toBeDisabled();
});

it('keeps pending jobs available when no jobs are in review', () => {
  reviewableQueues = [reportsQueue(2)];
  renderDashboard();
  expect(screen.getByText('2 pending')).toHaveTextContent(
    '2 pending · 0 in review',
  );
  expect(screen.getByRole('button', { name: 'Start Reviewing' })).toBeEnabled();
});

it('renders new queues without treating missing counts as zero', () => {
  reviewableQueues = [{ ...reportsQueue(5), id: 'new-queue' }];
  renderDashboard();
  expect(screen.getByText('Reports Queue')).toBeInTheDocument();
  expect(screen.getByLabelText('Counts unavailable')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Start Reviewing' }),
  ).toBeDisabled();
});

it('offers resume when the only active job belongs to the reviewer', () => {
  reviewableQueues = [
    { ...reportsQueue(0), inReviewJobCount: 1, hasResumableJob: true },
  ];
  renderDashboard();
  expect(screen.getByRole('button', { name: 'Resume Review' })).toBeEnabled();
});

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
