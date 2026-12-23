import type {
  GQLDequeueManualReviewJobMutation,
  GQLManualReviewJobInfoQuery,
  GQLSubmitManualReviewDecisionMutation,
} from '@/graphql/generated';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ManualReviewJobReview from './ManualReviewJobReview';

type DequeueResponse = GQLDequeueManualReviewJobMutation;
type SubmitResponse = GQLSubmitManualReviewDecisionMutation;

type Harness = {
  route: {
    queueId: string;
    jobId: string | undefined;
    lockToken: string | undefined;
  };
  navigate: ReturnType<typeof vi.fn>;
  dequeue: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
  releasing: boolean;
  logSkip: ReturnType<typeof vi.fn>;
  toastError: ReturnType<typeof vi.fn>;
  toastInfo: ReturnType<typeof vi.fn>;
  submit: ReturnType<typeof vi.fn>;
  queryData: GQLManualReviewJobInfoQuery;
  dequeueData: DequeueResponse | undefined;
  dequeueError: Error | undefined;
  nextResult: DequeueResponse;
  onDequeue: ((data: DequeueResponse) => void) | undefined;
  onSubmit: ((data: SubmitResponse) => Promise<void>) | undefined;
};

const harness = vi.hoisted<Harness>(() => ({
  route: { queueId: 'queue-1', jobId: 'a', lockToken: 'reviewer-1' },
  navigate: vi.fn(),
  dequeue: vi.fn(),
  release: vi.fn(),
  releasing: false,
  logSkip: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  submit: vi.fn(),
  queryData: undefined as unknown as GQLManualReviewJobInfoQuery,
  dequeueData: undefined,
  dequeueError: undefined,
  nextResult: { __typename: 'Mutation', dequeueManualReviewJob: null },
  onDequeue: undefined,
  onSubmit: undefined,
}));

vi.mock('@/coop-ui/Toast', () => ({
  toast: {
    error: harness.toastError,
    success: vi.fn(),
    info: harness.toastInfo,
    warning: vi.fn(),
  },
}));

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useParams: () => harness.route,
  useNavigate: () => harness.navigate,
}));

// Keep the production screen and its mutation callbacks, but isolate rendering
// from the backing services and unrelated content widgets.
vi.mock('@/graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/graphql/generated')>()),
  useGQLManualReviewJobInfoQuery: () => ({
    loading: false,
    data: harness.queryData,
    refetch: vi.fn(),
  }),
  useGQLDequeueManualReviewJobMutation(options: {
    onCompleted: NonNullable<Harness['onDequeue']>;
  }) {
    harness.onDequeue = options.onCompleted;
    return [
      harness.dequeue,
      {
        data: harness.dequeueData,
        loading: false,
        error: harness.dequeueError,
      },
    ];
  },
  useGQLSubmitManualReviewDecisionMutation(options: {
    onCompleted: NonNullable<Harness['onSubmit']>;
  }) {
    harness.onSubmit = options.onCompleted;
    return [harness.submit, { loading: false }];
  },
  useGQLLogSkipMutation: () => [harness.logSkip],
  useGQLReleaseJobLockMutation: () => [
    harness.release,
    { loading: harness.releasing },
  ],
}));

vi.mock('./v2/useEnqueueActionGate', () => ({
  useEnqueueActionGate: () => ({}),
}));
vi.mock('./v2/ncmec/NCMECReviewUser', () => ({
  default: ({
    skipToNextJob,
    returnJob,
  }: {
    skipToNextJob: () => Promise<void>;
    returnJob?: () => Promise<void>;
  }) => (
    <div>
      Active review
      <button onClick={skipToNextJob}>Skip</button>
      {returnJob && <button onClick={returnJob}>Return Job</button>}
    </div>
  ),
}));
vi.mock('./v2/ManualReviewJobContentView', () => ({
  default: () => <div>Content review</div>,
}));
vi.mock('./ReportInfoComponent', () => ({ default: () => null }));
vi.mock('../../components/PolicyDropdown', () => ({ default: () => null }));
vi.mock('./v2/related_actions/ManualReviewJobEnqueuedRelatedActions', () => ({
  default: () => null,
}));
vi.mock('../../components/CoopModal', () => ({
  default: function MockModal({
    visible,
    children,
    footer,
  }: {
    visible: boolean;
    children: React.ReactNode;
    footer: { title: string; onClick: () => void }[];
  }) {
    return visible ? (
      <div>
        {children}
        {footer.map((button) => (
          <button key={button.title} onClick={button.onClick}>
            {button.title}
          </button>
        ))}
      </div>
    ) : null;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  harness.route = { queueId: 'queue-1', jobId: 'a', lockToken: 'reviewer-1' };
  harness.releasing = false;
  harness.dequeueData = undefined;
  harness.dequeueError = undefined;
  harness.queryData = makeNcmecQueryData();
  harness.nextResult = { __typename: 'Mutation', dequeueManualReviewJob: null };
  harness.onDequeue = undefined;
  harness.onSubmit = undefined;
  harness.dequeue.mockImplementation(async () => {
    harness.dequeueData = harness.nextResult;
    harness.onDequeue!(harness.nextResult);
    return { data: harness.nextResult };
  });
});
afterEach(cleanup);

const submitted = {
  __typename: 'Mutation',
  submitManualReviewDecision: {
    __typename: 'SubmitDecisionSuccessResponse',
    success: true,
    warnings: [],
  },
} satisfies SubmitResponse;

function makeNcmecQueryData() {
  return {
    myOrg: { id: 'org-1', actions: [], policies: [] },
    me: {
      id: 'reviewer-1',
      permissions: [],
      reviewableQueues: [
        {
          id: 'queue-1',
          pendingJobCount: 1,
          jobs: [
            {
              id: 'a',
              policyIds: [],
              payload: { __typename: 'NcmecManualReviewJobPayload' },
            },
          ],
        },
      ],
    },
  } as unknown as GQLManualReviewJobInfoQuery;
}

function makeContentQueryData(opts: { hasCreator: boolean }) {
  const creatorField = {
    name: 'creator',
    type: 'RELATED_ITEM',
    required: false,
    container: null,
  };
  const contentType = {
    __typename: 'ContentItemType',
    id: 'content-type',
    name: 'Post',
    description: null,
    version: '1',
    schemaVariant: 'original',
    baseFields: opts.hasCreator ? [creatorField] : [],
    schemaFieldRoles: opts.hasCreator ? { creatorId: 'creator' } : {},
  };
  const item = {
    __typename: 'ContentItem',
    id: 'content-1',
    submissionId: 'submission-1',
    submissionTime: '2026-09-30T00:00:00.000Z',
    type: contentType,
    data: opts.hasCreator
      ? { creator: { id: 'user-1', typeId: 'user-type' } }
      : {},
  };
  return {
    myOrg: {
      id: 'org-1',
      actions: [],
      policies: [],
      itemTypes: [contentType],
      mrtQueues: [],
      hasNCMECReportingEnabled: true,
      requiresPolicyForDecisionsInMrt: false,
      requiresDecisionReasonInMrt: false,
      requiresDecisionReasonOnIgnoreInMrt: false,
      allowMultiplePoliciesPerAction: false,
      hideSkipButtonForNonAdmins: false,
    },
    me: {
      id: 'reviewer-1',
      permissions: [],
      reviewableQueues: [
        {
          id: 'queue-1',
          name: 'Review queue',
          hiddenActionIds: [],
          pendingJobCount: 1,
          jobs: [
            {
              id: 'a',
              createdAt: '2026-09-30T00:00:00.000Z',
              policyIds: [],
              numTimesReported: 1,
              payload: {
                __typename: 'ContentManualReviewJobPayload',
                reportHistory: [],
                item,
                additionalContentItems: [],
                itemThreadContentItems: [],
                reportedForReasons: [],
                enqueueSourceInfo: {
                  __typename: 'ReportEnqueueSourceInfo',
                  kind: 'REPORT',
                },
              },
            },
          ],
        },
      ],
    },
  } as unknown as GQLManualReviewJobInfoQuery;
}

describe('review entry and advancement', () => {
  it('returns to queues with an explanation when initial entry finds no available job', async () => {
    harness.route = {
      queueId: 'queue-1',
      jobId: undefined,
      lockToken: undefined,
    };
    const { rerender } = render(<ManualReviewJobReview />);
    await act(async () => {});
    rerender(<ManualReviewJobReview />);

    expect(harness.dequeue).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(harness.toastInfo).toHaveBeenCalledTimes(1);
    expect(harness.toastInfo).toHaveBeenCalledWith(
      'No jobs are currently available for you in this queue.',
    );
  });

  it('returns to queues once with an explanation after skipping the last available job', async () => {
    render(<ManualReviewJobReview />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    });

    expect(harness.dequeue).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(harness.toastInfo).toHaveBeenCalledTimes(1);
    expect(harness.toastInfo).toHaveBeenCalledWith(
      'No jobs are currently available for you in this queue.',
    );
  });

  it('keeps a dequeue error distinct from an empty queue result', () => {
    harness.dequeueError = new Error('Request failed');
    render(<ManualReviewJobReview />);

    expect(screen.getByText('Error Dequeueing Next Job')).toBeTruthy();
    expect(harness.toastInfo).not.toHaveBeenCalled();
    expect(harness.navigate).not.toHaveBeenCalled();
  });

  it('leaves the last completed review rather than rendering the old query again', async () => {
    const { rerender } = render(<ManualReviewJobReview />);
    expect(screen.getByText('Active review')).toBeTruthy();

    await act(async () => {
      await harness.onSubmit!(submitted);
    });
    rerender(<ManualReviewJobReview />);

    expect(harness.dequeue).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(screen.queryByText('Active review')).toBeNull();
    expect(screen.getByText('No Jobs to Review')).toBeTruthy();
    expect(harness.toastInfo).toHaveBeenCalledTimes(1);
  });

  it('returns to queues when the already-submitted recovery finds no next job', async () => {
    const { rerender } = render(<ManualReviewJobReview />);
    await act(async () => {
      await harness.onSubmit!({
        __typename: 'Mutation',
        submitManualReviewDecision: {
          __typename: 'JobHasAlreadyBeenSubmittedError',
          title: 'Already submitted',
          status: 409,
          type: ['JobHasAlreadyBeenSubmittedError'],
        },
      });
    });
    expect(harness.dequeue).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    });
    rerender(<ManualReviewJobReview />);

    expect(harness.dequeue).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(screen.queryByText('Active review')).toBeNull();
  });

  it('navigates to the returned job and its new lock after a successful decision', async () => {
    // Navigation only requires the response identity; the selector tests cover
    // rendering the full next job while its refreshed query is in flight.
    harness.nextResult = {
      __typename: 'Mutation',
      dequeueManualReviewJob: {
        __typename: 'DequeueManualReviewJobSuccessResponse',
        lockToken: 'next-lock',
        numPendingJobs: 0,
        job: { id: 'b' },
      },
    } as DequeueResponse;
    render(<ManualReviewJobReview />);
    await act(async () => {
      await harness.onSubmit!(submitted);
    });

    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues/review/queue-1/b/next-lock',
      { replace: true },
    );
    expect(harness.navigate).not.toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      expect.anything(),
    );
    expect(harness.toastInfo).not.toHaveBeenCalled();
  });

  it('returns to queues when initial entry has a lock token but no available job', async () => {
    harness.route = {
      queueId: 'queue-1',
      jobId: undefined,
      lockToken: 'reviewer-1',
    };
    const { rerender } = render(<ManualReviewJobReview />);
    await act(async () => {
      await Promise.resolve();
    });
    rerender(<ManualReviewJobReview />);

    expect(harness.dequeue).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(screen.getByText('No Jobs to Review')).toBeTruthy();
    expect(harness.toastInfo).toHaveBeenCalledTimes(1);
  });
});

describe('NCMEC escalation eligibility', () => {
  it('shows a server eligibility error without advancing the review', async () => {
    render(<ManualReviewJobReview />);

    await act(async () => {
      await harness.onSubmit!({
        __typename: 'Mutation',
        submitManualReviewDecision: {
          __typename: 'NcmecEscalationUnavailableError',
          title: 'This item cannot be enqueued to NCMEC.',
          status: 400,
          type: ['/errors/invalid-user-input'],
          detail: 'Content items must have a creator.',
        },
      });
    });

    expect(screen.getByText('Content items must have a creator.')).toBeTruthy();
    expect(harness.dequeue).not.toHaveBeenCalled();
    expect(harness.navigate).not.toHaveBeenCalled();
  });

  it('returns a job without a decision, skip, or new claim', async () => {
    harness.queryData = makeContentQueryData({ hasCreator: false });
    harness.release.mockResolvedValueOnce({ data: { releaseJobLock: true } });
    render(<ManualReviewJobReview />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Return Job' }));
    });
    expect(harness.release).toHaveBeenCalledWith({
      variables: {
        input: { queueId: 'queue-1', jobId: 'a', lockToken: 'reviewer-1' },
      },
    });
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(harness.logSkip).not.toHaveBeenCalled();
    expect(harness.submit).not.toHaveBeenCalled();
    expect(harness.dequeue).not.toHaveBeenCalled();
  });

  it.each(['refused', 'offline'])(
    'keeps the review open when return is %s',
    async (failure) => {
      harness.queryData = makeContentQueryData({ hasCreator: false });
      if (failure === 'offline')
        harness.release.mockRejectedValueOnce(new Error('offline'));
      else
        harness.release.mockResolvedValueOnce({
          data: { releaseJobLock: false },
        });
      render(<ManualReviewJobReview />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Return Job' }));
      });
      expect(harness.toastError).toHaveBeenCalledOnce();
      expect(harness.navigate).not.toHaveBeenCalled();
      expect(harness.dequeue).not.toHaveBeenCalled();
    },
  );

  it('hides Return Job alongside restricted skipping', () => {
    const data = makeContentQueryData({ hasCreator: false });
    harness.queryData = {
      ...data,
      myOrg: { ...data.myOrg!, hideSkipButtonForNonAdmins: true },
    };
    render(<ManualReviewJobReview />);
    expect(screen.queryByRole('button', { name: 'Return Job' })).toBeNull();
  });

  it('blocks Return Job and repeat skips while a skip is in flight', async () => {
    harness.queryData = makeContentQueryData({ hasCreator: false });
    harness.logSkip.mockReturnValueOnce(new Promise(() => {}));
    render(<ManualReviewJobReview />);
    const skip = screen.getByRole('button', { name: /Skip/ });
    await act(async () => {
      fireEvent.click(skip);
    });
    expect(skip).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Return Job' })).toBeDisabled();
  });

  it('returns an NCMEC job', async () => {
    harness.release.mockResolvedValueOnce({ data: { releaseJobLock: true } });
    render(<ManualReviewJobReview />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Return Job' }));
    });
    expect(harness.release).toHaveBeenCalledOnce();
    expect(harness.navigate).toHaveBeenCalledWith(
      '/dashboard/manual_review/queues',
      { replace: true },
    );
    expect(harness.submit).not.toHaveBeenCalled();
  });

  it("withholds NCMEC return when the URL holds another reviewer's lock", () => {
    harness.route = { ...harness.route, lockToken: 'reviewer-2' };
    render(<ManualReviewJobReview />);
    expect(screen.queryByRole('button', { name: 'Return Job' })).toBeNull();
  });

  it('blocks Skip and repeat returns while a return is in flight', () => {
    harness.queryData = makeContentQueryData({ hasCreator: false });
    harness.releasing = true;
    render(<ManualReviewJobReview />);
    expect(screen.getByRole('button', { name: /Skip/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Return Job/ })).toBeDisabled();
  });

  it("hides Return Job when the URL holds another reviewer's lock", () => {
    harness.route = { ...harness.route, lockToken: 'reviewer-2' };
    harness.queryData = makeContentQueryData({ hasCreator: false });
    render(<ManualReviewJobReview />);
    expect(screen.getByRole('button', { name: /Skip/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Return Job' })).toBeNull();
  });

  it('disables NCMEC escalation when a Content item has no creator', async () => {
    harness.queryData = makeContentQueryData({ hasCreator: false });
    render(<ManualReviewJobReview />);

    const actionLabel = screen.getByText('Enqueue to NCMEC');
    fireEvent.mouseOver(actionLabel);
    expect(
      await screen.findByText(
        'This content item has no creator. NCMEC review jobs must be linked to a user.',
      ),
    ).toBeTruthy();

    fireEvent.click(actionLabel);
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(harness.submit).not.toHaveBeenCalled();
  });

  it('allows NCMEC escalation when a Content item has a creator', () => {
    harness.queryData = makeContentQueryData({ hasCreator: true });
    render(<ManualReviewJobReview />);

    fireEvent.click(screen.getByText('Enqueue to NCMEC'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

    expect(harness.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({
          input: expect.objectContaining({
            reportedItemDecisionComponents: [
              {
                transformJobAndRecreateInQueue: {
                  newJobKind: 'NCMEC',
                  policyIds: [],
                },
              },
            ],
          }),
        }),
      }),
    );
  });

  it('hides NCMEC escalation when the org has NCMEC reporting off', () => {
    const queryData = makeContentQueryData({ hasCreator: true });
    harness.queryData = {
      ...queryData,
      myOrg: { ...queryData.myOrg!, hasNCMECReportingEnabled: false },
    };
    render(<ManualReviewJobReview />);

    expect(screen.getByRole('button', { name: 'Submit' })).toBeTruthy();
    expect(screen.queryByText('Enqueue to NCMEC')).toBeNull();
  });
});
