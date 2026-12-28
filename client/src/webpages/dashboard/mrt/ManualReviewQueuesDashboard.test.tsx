import { TooltipProvider } from '@/coop-ui/Tooltip';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ManualReviewQueuesDashboard from './ManualReviewQueuesDashboard';

const deleteAllJobs = vi.fn();
let permissions: string[] = [];

afterEach(() => {
  permissions = [];
});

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
        permissions,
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
  useGQLDeleteAllJobsFromQueueMutation: () => [deleteAllJobs],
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

it('dismisses Delete All Jobs on Escape without retaining confirmation', async () => {
  permissions = ['MANAGE_ORG'];
  reviewableQueues = [reportsQueue(2)];
  renderDashboard();
  const open = screen.getByRole('button', { name: 'Delete All Jobs' });
  fireEvent.click(open);
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), {
    target: { value: 'Reports Queue' },
  });
  expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeEnabled();
  fireEvent.keyDown(dialog, { key: 'Escape', keyCode: 27 });
  // jsdom does not play the modal's exit animation.
  await waitFor(() => expect(dialog).toHaveClass('ant-zoom-leave-active'));
  fireEvent(dialog, new Event('webkitAnimationEnd'));
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  );
  expect(deleteAllJobs).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'Confirm',
    }),
  ).toBeDisabled();
});
