import { TooltipProvider } from '@/coop-ui/Tooltip';
import {
  GQLGetResolvedJobsForUserDocument,
  GQLGetSkippedJobsForUserDocument,
  GQLJobSortType,
  GQLManualReviewQueueCountsDocument,
  GQLManualReviewQueuesDocument,
} from '@/graphql/generated';
import { MockedProvider, type MockedResponse } from '@apollo/client/testing';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraphQLError } from 'graphql';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ManualReviewQueuesDashboard from './ManualReviewQueuesDashboard';

const queuesMock: MockedResponse = {
  request: { query: GQLManualReviewQueuesDocument },
  maxUsageCount: Number.POSITIVE_INFINITY,
  result: {
    data: {
      myOrg: {
        __typename: 'Org',
        hasAppealsEnabled: false,
        previewJobsViewEnabled: false,
      },
      me: {
        __typename: 'User',
        id: 'user-1',
        permissions: [],
        favoriteMRTQueues: [],
        reviewableQueues: [
          {
            __typename: 'ManualReviewQueue',
            id: 'reports-queue',
            name: 'Reports Queue',
            description: null,
            isDefaultQueue: false,
            isAppealsQueue: false,
            jobSortType: GQLJobSortType.Fifo,
          },
        ],
      },
    },
  },
};

const userStatsMocks: MockedResponse[] = [
  {
    request: { query: GQLGetResolvedJobsForUserDocument },
    variableMatcher: () => true,
    result: { data: { getResolvedJobsForUser: 0 } },
  },
  {
    request: { query: GQLGetSkippedJobsForUserDocument },
    variableMatcher: () => true,
    result: { data: { getSkippedJobsForUser: 0 } },
  },
];

const countsResult = {
  data: {
    me: {
      __typename: 'User',
      id: 'user-1',
      reviewableQueues: [
        {
          __typename: 'ManualReviewQueue',
          id: 'reports-queue',
          pendingJobCount: 5,
          inReviewJobCount: 1,
          hasResumableJob: false,
          oldestJobCreatedAt: new Date().toISOString(),
        },
      ],
    },
  },
};
const countsFailure = { errors: [new GraphQLError('Redis unavailable')] };

function renderDashboard(...countsMocks: Partial<MockedResponse>[]) {
  render(
    <HelmetProvider>
      <TooltipProvider>
        <MockedProvider
          mocks={[
            queuesMock,
            ...userStatsMocks,
            ...countsMocks.map((countsMock) => ({
              request: { query: GQLManualReviewQueueCountsDocument },
              maxUsageCount: Number.POSITIVE_INFINITY,
              ...countsMock,
            })),
          ]}
        >
          <MemoryRouter>
            <ManualReviewQueuesDashboard />
          </MemoryRouter>
        </MockedProvider>
      </TooltipProvider>
    </HelmetProvider>,
  );
}

const startButton = () =>
  screen.getByRole('button', { name: 'Start Reviewing' });

describe('ManualReviewQueuesDashboard job counts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the queues with loading placeholders until counts arrive', async () => {
    renderDashboard({ delay: Number.POSITIVE_INFINITY, result: countsResult });

    expect(await screen.findByText('Reports Queue')).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Loading' })).toHaveLength(2);
    expect(startButton()).toBeDisabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the queues visible when counts fail, and recovers on retry', async () => {
    let failing = true;
    renderDashboard({ result: () => (failing ? countsFailure : countsResult) });

    expect(await screen.findByText('Reports Queue')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unable to load job counts.',
    );
    expect(
      screen.getByRole('img', { name: 'Counts unavailable' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Oldest task age unavailable' }),
    ).toBeInTheDocument();
    expect(startButton()).toBeDisabled();

    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('5 pending')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(startButton()).toBeEnabled();
  });

  it('disables Retry while a retry is in flight', async () => {
    renderDashboard(
      { maxUsageCount: 1, result: countsFailure },
      { delay: Number.POSITIVE_INFINITY },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('button', { name: 'Retrying…' }),
    ).toBeDisabled();
  });

  it('offers Retry again after a retry fails', async () => {
    renderDashboard({ delay: 50, result: countsFailure });
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('button', { name: 'Retrying…' }),
    ).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('keeps the last loaded counts while refreshes fail, then recovers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failing = false;
    const result = vi.fn(() => (failing ? countsFailure : countsResult));
    renderDashboard({ result });
    expect(await screen.findByText('5 pending')).toBeInTheDocument();

    failing = true;
    const callsBeforeFailures = result.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(90_000));
    expect(result.mock.calls.length).toBeGreaterThan(callsBeforeFailures + 1);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Unable to refresh job counts. Showing the last loaded values.',
    );
    expect(screen.getByText('5 pending')).toBeInTheDocument();
    expect(startButton()).toBeEnabled();

    failing = false;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('5 pending')).toBeInTheDocument();
  });
});
