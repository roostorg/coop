import { Skeleton } from '@/coop-ui/Skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/coop-ui/Tooltip';
import { gql } from '@apollo/client';
import Button from 'antd/lib/button';
import Checkbox from 'antd/lib/checkbox';
import Input from 'antd/lib/input';
import {
  ChevronsRight as AngleDoubleRight,
  LayoutGrid as GridAlt,
  Info,
  Star,
  Star as StarFilled,
  MousePointerClick as TapFilled,
} from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate } from 'react-router';

import FullScreenLoading from '../../../components/common/FullScreenLoading';
import CoopButton from '../components/CoopButton';
import CoopModal from '../components/CoopModal';
import DashboardHeader from '../components/DashboardHeader';
import RowMutations, { DeleteRowModalInfo } from '../components/RowMutations';
import TabBar from '../components/TabBar';
import { ColumnProps, DefaultColumnFilter } from '../components/table/filters';
import { dateSort, integerSort, stringSort } from '../components/table/sort';
import Table from '../components/table/Table';
import CopyTextComponent from '@/components/common/CopyTextComponent';

import {
  GQLUserPermission,
  namedOperations,
  useGQLAddFavoriteMrtQueueMutation,
  useGQLDeleteAllJobsFromQueueMutation,
  useGQLDeleteManualReviewQueueMutation,
  useGQLGetResolvedJobsForUserQuery,
  useGQLGetSkippedJobsForUserQuery,
  useGQLManualReviewQueueCountsQuery,
  useGQLManualReviewQueuesQuery,
  useGQLRemoveFavoriteMrtQueueMutation,
  useGQLRoutingRulesQuery,
} from '../../../graphql/generated';
import { userHasPermissions } from '../../../routing/permissions';
import { filterNullOrUndefined } from '../../../utils/collections';

gql`
  query ManualReviewQueues {
    myOrg {
      hasAppealsEnabled
      previewJobsViewEnabled
    }
    me {
      id
      permissions
      favoriteMRTQueues {
        id
      }
      reviewableQueues {
        id
        name
        description
        isDefaultQueue
        isAppealsQueue
        jobSortType
      }
    }
  }

  query ManualReviewQueueCounts {
    me {
      id
      reviewableQueues {
        id
        pendingJobCount
        inReviewJobCount
        hasResumableJob
        oldestJobCreatedAt
      }
    }
  }

  query RoutingRules {
    myOrg {
      id
      routingRules {
        id
        name
        destinationQueue {
          id
        }
      }
    }
  }

  mutation DeleteManualReviewQueue($id: ID!) {
    deleteManualReviewQueue(id: $id)
  }

  mutation DeleteAllJobsFromQueue($queueId: ID!) {
    deleteAllJobsFromQueue(queueId: $queueId) {
      ... on DeleteAllJobsFromQueueSuccessResponse {
        _
      }
      ... on Error {
        title
      }
    }
  }

  mutation AddFavoriteMRTQueue($queueId: ID!) {
    addFavoriteMRTQueue(queueId: $queueId) {
      ... on AddFavoriteMRTQueueSuccessResponse {
        _
      }
    }
  }

  mutation RemoveFavoriteMRTQueue($queueId: ID!) {
    removeFavoriteMRTQueue(queueId: $queueId) {
      ... on RemoveFavoriteMRTQueueSuccessResponse {
        _
      }
    }
  }

  query getResolvedJobsForUser($timeZone: String!) {
    getResolvedJobsForUser(timeZone: $timeZone)
  }

  query getSkippedJobsForUser($timeZone: String!) {
    getSkippedJobsForUser(timeZone: $timeZone)
  }
`;

type DeleteAllJobsModalInfo = {
  id: string;
  visible: boolean;
};

function getQueueName(
  queues: ReadonlyArray<{ id: string; name: string }> | null | undefined,
  id: string | undefined,
): string | null {
  if (queues == null || id == null) return null;
  return queues.find((it) => it.id === id)?.name ?? null;
}

const MRTQueuesDashboardTabs = ['DEFAULT', 'APPEALS'] as const;
type MRTQueuesDashboardTab = (typeof MRTQueuesDashboardTabs)[number];

// Utility function to format time ago
const formatTimeAgo = (date: string | Date | null | undefined): string => {
  if (!date) return 'N/A';

  const now = new Date().getTime();
  const then = new Date(date).getTime();
  const diffMs = now - then;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60)
    return `${diffMins} minute${diffMins !== 1 ? 's' : ''} ago`;
  if (diffHours < 24)
    return `${diffHours} hour${diffHours !== 1 ? 's' : ''} ago`;
  return `${diffDays} day${diffDays !== 1 ? 's' : ''} ago`;
};

// Get color class based on age
const getAgeColorClass = (date: string | Date | null | undefined): string => {
  if (!date) return 'text-gray-500';

  const now = new Date().getTime();
  const then = new Date(date).getTime();
  const diffHours = (now - then) / 3600000;

  if (diffHours > 24) return 'text-red-600 font-semibold'; // Over 1 day - red
  if (diffHours > 4) return 'text-orange-600'; // Over 4 hours - orange
  return 'text-green-600'; // Under 4 hours - green
};

function MissingCount(props: { loading: boolean; unavailableLabel: string }) {
  const { loading, unavailableLabel } = props;
  return loading ? (
    <Skeleton role="img" aria-label="Loading" className="w-24 h-4" />
  ) : (
    <span role="img" aria-label={unavailableLabel}>
      —
    </span>
  );
}

// Column visibility configuration
type ColumnId =
  | 'favoriteQueues'
  | 'id'
  | 'name'
  | 'description'
  | 'oldestTaskAge'
  | 'pendingJobCount'
  | 'jobSortType'
  | 'startReviewing'
  | 'mutations'
  | 'deleteJobs'
  | 'previewJobs';

const COLUMN_VISIBILITY_STORAGE_KEY = 'mrt-queues-column-visibility';

const defaultColumnVisibility: Record<ColumnId, boolean> = {
  favoriteQueues: true,
  id: true,
  name: true,
  description: true,
  oldestTaskAge: true,
  pendingJobCount: true,
  jobSortType: true,
  startReviewing: true,
  mutations: true,
  deleteJobs: true,
  previewJobs: true,
};

const columnLabels: Record<ColumnId, string> = {
  favoriteQueues: 'Favorite',
  id: 'ID',
  name: 'Name',
  description: 'Description',
  oldestTaskAge: 'Oldest Task Age',
  pendingJobCount: 'Pending Jobs',
  jobSortType: 'Sort Order',
  startReviewing: 'Start Reviewing',
  mutations: 'Actions',
  deleteJobs: 'Delete Jobs',
  previewJobs: 'Preview Jobs',
};

export default function ManualReviewQueuesDashboard() {
  const { loading, error, data, refetch } = useGQLManualReviewQueuesQuery({
    fetchPolicy: 'no-cache',
    pollInterval: 60_000,
  });
  const {
    loading: countsLoading,
    error: countsError,
    data: countsData,
    refetch: refetchCounts,
  } = useGQLManualReviewQueueCountsQuery({
    fetchPolicy: 'no-cache',
    pollInterval: 30_000,
  });
  const queueCounts = useMemo(
    () =>
      new Map(
        countsData?.me?.reviewableQueues.map((queue) => [queue.id, queue]),
      ),
    [countsData],
  );
  const refreshQueues = async () => {
    // Failures surface through each query's `error`.
    await Promise.allSettled([refetch(), refetchCounts()]);
  };
  const [retryingCounts, setRetryingCounts] = useState(false);
  const retryCounts = async () => {
    setRetryingCounts(true);
    try {
      await refetchCounts();
    } catch {
      // Failures surface through the query's `error`.
    } finally {
      setRetryingCounts(false);
    }
  };
  const [deleteError, setDeleteError] = useState<{
    message: string;
    ruleNames: string[];
  } | null>(null);
  const [deleteReviewQueue] = useGQLDeleteManualReviewQueueMutation({
    onError: (error) => {
      const gqlError = error.graphQLErrors[0];
      const message = gqlError?.message ?? 'Failed to delete queue.';
      const rawDetail = gqlError?.extensions?.['detail'];
      let ruleNames: string[] = [];
      if (typeof rawDetail === 'string') {
        try {
          const parsed: unknown = JSON.parse(rawDetail);
          if (
            Array.isArray(parsed) &&
            parsed.every((n): n is string => typeof n === 'string')
          ) {
            ruleNames = parsed;
          }
        } catch {}
      }
      setDeleteError({ message, ruleNames });
    },
    onCompleted: refreshQueues,
  });
  const [addFavoriteMRTQueue] = useGQLAddFavoriteMrtQueueMutation({
    onCompleted: async () => refetch(),
  });
  const [removeFavoriteMRTQueue] = useGQLRemoveFavoriteMrtQueueMutation({
    onCompleted: async () => refetch(),
  });

  // Column visibility state
  const [columnVisibility, setColumnVisibility] = useState<
    Record<ColumnId, boolean>
  >(() => {
    try {
      const stored = localStorage.getItem(COLUMN_VISIBILITY_STORAGE_KEY);
      if (stored) {
        return { ...defaultColumnVisibility, ...JSON.parse(stored) };
      }
    } catch (e) {
      // Failed to load from localStorage, use defaults
    }
    return defaultColumnVisibility;
  });

  // Save column visibility to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem(
        COLUMN_VISIBILITY_STORAGE_KEY,
        JSON.stringify(columnVisibility),
      );
    } catch (e) {
      // Failed to save to localStorage
    }
  }, [columnVisibility]);

  const toggleColumnVisibility = useCallback((columnId: ColumnId) => {
    setColumnVisibility((prev) => ({ ...prev, [columnId]: !prev[columnId] }));
  }, []);

  const [columnsMenuVisible, setColumnsMenuVisible] = useState(false);
  const columnsMenuRef = useRef<HTMLDivElement>(null);

  // Close columns menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        columnsMenuRef.current &&
        !columnsMenuRef.current.contains(event.target as Node)
      ) {
        setColumnsMenuVisible(false);
      }
    };

    if (columnsMenuVisible) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
      };
    }
  }, [columnsMenuVisible]);

  const { data: resolvedJobsCount } = useGQLGetResolvedJobsForUserQuery({
    variables: {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  });

  const { data: getSkippedJobsForUser } = useGQLGetSkippedJobsForUserQuery({
    variables: {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  });

  const { data: routingRulesData } = useGQLRoutingRulesQuery({
    fetchPolicy: 'no-cache',
    skip: !userHasPermissions(data?.me?.permissions, [
      GQLUserPermission.EditMrtQueues,
    ]),
  });

  const queues = data?.me?.reviewableQueues;
  const routingRules = routingRulesData?.myOrg?.routingRules;
  const favoriteQueues = data?.me?.favoriteMRTQueues?.map((it) => it.id);
  const previewJobsViewEnabled = data?.myOrg?.previewJobsViewEnabled ?? false;
  const navigate = useNavigate();
  const [modalInfo, setModalInfo] = useState<DeleteRowModalInfo | null>(null);
  const [deleteAllJobsModalInfo, setDeleteAllJobsModalInfo] =
    useState<DeleteAllJobsModalInfo | null>(null);
  const [deleteAllJobsConfirmText, setDeleteAllJobsConfirmText] = useState('');
  useEffect(() => {
    setDeleteAllJobsConfirmText('');
  }, [deleteAllJobsModalInfo?.id, deleteAllJobsModalInfo?.visible]);
  const [deleteAllJobsFromQueue] = useGQLDeleteAllJobsFromQueueMutation({
    onError: () => {},
    onCompleted: refreshQueues,
  });
  const [selectedTab, setSelectedTab] =
    useState<MRTQueuesDashboardTab>('DEFAULT');
  const startReviewing = useCallback(
    (id: string, pendingJobCount: number | undefined, resume = false) => {
      return (
        <Button
          className="flex items-center justify-center w-full p-4 text-sm text-gray-600 bg-white border border-gray-200 border-solid shadow-none cursor-pointer rounded-md drop-shadow-none hover:border-gray-200 focus:border-gray-200 hover:bg-gray-100 hover:text-gray-600 focus:text-gray-600"
          onClick={async () => navigate(`review/${id}`)}
          disabled={!pendingJobCount && !resume}
        >
          {resume ? 'Resume Review' : 'Start Reviewing'}
        </Button>
      );
    },
    [navigate],
  );
  const onCancel = () => setModalInfo(null);

  const labelForTab = (tab: MRTQueuesDashboardTab) => {
    switch (tab) {
      case 'DEFAULT':
        return 'Reports';
      case 'APPEALS':
        return 'Appeals';
    }
  };
  const hasAppealsEnabled = data?.myOrg?.hasAppealsEnabled ?? false;
  const hasPendingAppeals =
    queues?.some(
      (it) =>
        it.isAppealsQueue && (queueCounts.get(it.id)?.pendingJobCount ?? 0) > 0,
    ) ?? false;
  const tabs = MRTQueuesDashboardTabs.filter((x) => {
    if (hasAppealsEnabled) {
      return x;
    } else {
      return x !== 'APPEALS';
    }
  }).map((value) => ({
    label: labelForTab(value),
    value,
    icon:
      value === 'APPEALS' && hasPendingAppeals ? (
        <span
          role="img"
          aria-label="Pending appeals"
          className="w-2 h-2 rounded-full bg-destructive"
        />
      ) : undefined,
  }));
  const tabBar = (
    <TabBar
      tabs={tabs}
      initialSelectedTab={selectedTab ?? 'DEFAULT'}
      onTabClick={(val) => setSelectedTab(val)}
      currentSelectedTab={selectedTab}
    />
  );

  const deleteAllJobsTargetName = getQueueName(
    queues,
    deleteAllJobsModalInfo?.id,
  );
  // Trim both sides; the comparison is otherwise exact (case- and
  // whitespace-sensitive in the middle of the string).
  const deleteAllJobsConfirmEnabled =
    deleteAllJobsTargetName != null &&
    deleteAllJobsConfirmText.trim() === deleteAllJobsTargetName.trim();
  const deleteAllJobsModal = (
    <CoopModal
      title={
        deleteAllJobsTargetName == null
          ? 'Delete All Jobs From Queue'
          : `Delete All Jobs From '${deleteAllJobsTargetName}'`
      }
      visible={deleteAllJobsModalInfo?.visible ?? false}
      onClose={() => setDeleteAllJobsModalInfo(null)}
      footer={[
        {
          title: 'Cancel',
          onClick: () => setDeleteAllJobsModalInfo(null),
          type: 'secondary',
        },
        {
          title: 'Confirm',
          disabled: !deleteAllJobsConfirmEnabled,
          onClick: () => {
            if (!deleteAllJobsConfirmEnabled) return;
            deleteAllJobsFromQueue({
              variables: { queueId: deleteAllJobsModalInfo!.id },
            });
            setDeleteAllJobsModalInfo(null);
          },
        },
      ]}
    >
      <div className="space-y-3">
        <p>
          You are about to delete all jobs from{' '}
          <strong>{deleteAllJobsTargetName ?? 'this queue'}</strong>. This wipes
          the queue&apos;s pending items in Redis and{' '}
          <strong>cannot be undone from the UI</strong>. Recovery is only
          possible by re-running the items through{' '}
          <code>pnpm run recover-mrt-queue</code> on the server.
        </p>
        <p>
          To confirm, type the queue name{' '}
          <strong>{deleteAllJobsTargetName ?? ''}</strong> below:
        </p>
        <Input
          value={deleteAllJobsConfirmText}
          onChange={(event) => setDeleteAllJobsConfirmText(event.target.value)}
          placeholder={deleteAllJobsTargetName ?? 'queue name'}
          aria-label="Type the queue name to confirm deletion"
          autoFocus
        />
      </div>
    </CoopModal>
  );

  const deleteModal = (
    <CoopModal
      title={
        queues == null || modalInfo == null
          ? 'Delete Queue'
          : `Delete '${queues.find((it) => it.id === modalInfo.id)!.name}'`
      }
      visible={modalInfo?.visible ?? false}
      footer={[
        {
          title: 'Cancel',
          onClick: onCancel,
          type: 'secondary',
        },
        {
          title: 'Delete',
          onClick: () => {
            onDeleteReviewQueue(modalInfo!.id);
            setModalInfo(null);
          },
          type: 'primary',
        },
      ]}
      onClose={onCancel}
    >
      Are you sure you want to delete this queue? This will delete all jobs
      inside of this queue as well. You can't undo this action.
    </CoopModal>
  );

  const deleteErrorModal = (
    <CoopModal
      title="Could Not Delete Queue"
      visible={deleteError !== null}
      footer={[
        {
          title: 'OK',
          onClick: () => setDeleteError(null),
          type: 'primary',
        },
      ]}
      onClose={() => setDeleteError(null)}
    >
      {deleteError?.ruleNames && deleteError.ruleNames.length > 0 ? (
        <div className="space-y-2">
          <p>
            This queue cannot be deleted because it is used by the following
            routing rules:
          </p>
          <p className="pl-4">
            {deleteError.ruleNames.map((name, i) => (
              <Fragment key={i}>
                {i > 0 && ', '}
                <Link to="/dashboard/manual_review/routing">{name}</Link>
              </Fragment>
            ))}
          </p>
          <p>Update or delete those rules first.</p>
        </div>
      ) : (
        <p>{deleteError?.message}</p>
      )}
    </CoopModal>
  );

  const onDeleteReviewQueue = (id: string) => {
    deleteReviewQueue({
      variables: { id },
    });
  };
  const onAddFavoriteQueue = useCallback(
    (queueId: string) => {
      addFavoriteMRTQueue({
        variables: {
          queueId,
        },
        refetchQueries: [namedOperations.Query.ManualReviewQueues],
      });
    },
    [addFavoriteMRTQueue],
  );
  const onRemoveFavoriteQueue = useCallback(
    (queueId: string) => {
      removeFavoriteMRTQueue({
        variables: {
          queueId,
        },
        refetchQueries: [namedOperations.Query.ManualReviewQueues],
      });
    },
    [removeFavoriteMRTQueue],
  );

  const columns = useMemo(
    () =>
      filterNullOrUndefined([
        columnVisibility.favoriteQueues
          ? {
              header: '',
              accessorKey: 'favoriteQueues',
              enableSorting: false,
            }
          : undefined,
        columnVisibility.id
          ? {
              header: 'ID',
              accessorKey: 'id',
              meta: {
                filter: (props: ColumnProps) =>
                  DefaultColumnFilter({
                    columnProps: props,
                    accessor: 'id',
                    placeholder: 'Queue ID',
                  }),
              },
              filterFn: 'text' as const,
              sortFn: stringSort,
            }
          : undefined,
        columnVisibility.name
          ? {
              header: 'Name',
              accessorKey: 'name',
              meta: {
                filter: (props: ColumnProps) =>
                  DefaultColumnFilter({
                    columnProps: props,
                    accessor: 'name',
                    placeholder: 'My Queue',
                  }),
              },
              filterFn: 'text' as const,
              sortFn: stringSort,
            }
          : undefined,
        columnVisibility.description
          ? {
              header: 'Description',
              accessorKey: 'description',
              meta: {
                filter: (props: ColumnProps) =>
                  DefaultColumnFilter({
                    columnProps: props,
                    accessor: 'description',
                  }),
              },
              filterFn: 'text' as const,
              sortFn: stringSort,
            }
          : undefined,
        columnVisibility.oldestTaskAge
          ? {
              header: 'Oldest Task Age',
              accessorKey: 'oldestTaskAge',
              sortFn: dateSort('oldestJobCreatedAt'),
            }
          : undefined,
        columnVisibility.pendingJobCount
          ? {
              header: 'Pending Jobs',
              accessorKey: 'pendingJobCount',
              sortFn: integerSort,
            }
          : undefined,
        columnVisibility.jobSortType
          ? {
              header: 'Sort Order',
              accessorKey: 'jobSortType',
              enableSorting: false,
            }
          : undefined,
        columnVisibility.startReviewing
          ? {
              header: '',
              accessorKey: 'startReviewing',
              enableSorting: false,
            }
          : undefined,
        columnVisibility.mutations
          ? {
              header: '',
              accessorKey: 'mutations',
              enableSorting: false,
            }
          : undefined,
        userHasPermissions(data?.me?.permissions, [
          GQLUserPermission.ManageOrg,
        ]) && columnVisibility.deleteJobs
          ? {
              header: '',
              accessorKey: 'deleteJobs',
              enableSorting: false,
            }
          : undefined,
        previewJobsViewEnabled &&
        userHasPermissions(data?.me?.permissions, [
          GQLUserPermission.EditMrtQueues,
        ]) &&
        columnVisibility.previewJobs
          ? {
              header: '',
              accessorKey: 'previewJobs',
              enableSorting: false,
            }
          : undefined,
      ]),
    [data?.me?.permissions, columnVisibility, previewJobsViewEnabled],
  );
  const dataValues = useMemo(
    () =>
      queues
        ? filterNullOrUndefined(queues)
            .filter((it) => it.isAppealsQueue === (selectedTab === 'APPEALS'))
            .map((queue) => ({ ...queue, ...queueCounts.get(queue.id) }))
            .map(
              ({
                id,
                name,
                description,
                pendingJobCount,
                inReviewJobCount,
                hasResumableJob,
                isDefaultQueue,
                oldestJobCreatedAt,
                jobSortType,
              }) => {
                const rulesForQueue =
                  routingRules?.filter((it) => it.destinationQueue.id === id) ??
                  [];
                return {
                  id,
                  name,
                  description,
                  isFavorited: (favoriteQueues ?? []).includes(id),
                  startReviewing: startReviewing(
                    id,
                    pendingJobCount,
                    hasResumableJob,
                  ),
                  pendingJobCount,
                  inReviewJobCount,
                  oldestJobCreatedAt,
                  jobSortType:
                    jobSortType === 'NUM_REPORTS'
                      ? 'Most reported first'
                      : jobSortType === 'WEIGHTED'
                        ? 'Custom (weighted)'
                        : 'First in, first out',
                  // Jobs on a sorted queue live in BullMQ's prioritized set,
                  // which is ordered by priority rather than arrival, so
                  // there's no cheap way to find the oldest one. Flag it so
                  // the column can explain itself instead of showing a bare
                  // "N/A" that looks like the queue is empty.
                  oldestAgeUnavailable:
                    pendingJobCount != null &&
                    pendingJobCount > 0 &&
                    jobSortType !== 'FIFO' &&
                    oldestJobCreatedAt == null,
                  mutations: (
                    <RowMutations
                      canEdit={userHasPermissions(data.me?.permissions, [
                        GQLUserPermission.EditMrtQueues,
                      ])}
                      onEdit={(event) => {
                        // This ensures that the row's onClick isn't called because
                        // the row is the parent component
                        event.stopPropagation();
                        navigate(`form/${id}`);
                      }}
                      onDelete={(event) => {
                        // This ensures that the row's onClick isn't called because
                        // the row is the parent component
                        event.stopPropagation();
                        setModalInfo({
                          id,
                          visible: true,
                        });
                      }}
                      canDelete={
                        userHasPermissions(data.me?.permissions, [
                          GQLUserPermission.EditMrtQueues,
                        ]) &&
                        rulesForQueue.length === 0 &&
                        !isDefaultQueue
                      }
                      deleteDisabledTooltipTitle={
                        !userHasPermissions(data.me?.permissions, [
                          GQLUserPermission.EditMrtQueues,
                        ]) ? (
                          'You do not have permission to delete this queue. Please contact an administrator.'
                        ) : isDefaultQueue ? (
                          "This queue is your default queue, where all your jobs that don't match a Routing Rule go. You can not delete your default queue."
                        ) : rulesForQueue.length > 0 ? (
                          <div>
                            You cannot delete this queue because it is used in
                            the following routing rules:
                            <br />
                            <div className="py-1">
                              {rulesForQueue.map((rule) => (
                                <div key={rule.id} className="pl-1 font-bold">
                                  {rule.name}
                                  <br />
                                </div>
                              ))}
                            </div>
                            Click{' '}
                            <Link to="/dashboard/manual_review/routing">
                              here
                            </Link>{' '}
                            to edit your routing rules.
                          </div>
                        ) : null
                      }
                    />
                  ),
                  ...(userHasPermissions(data?.me?.permissions, [
                    GQLUserPermission.ManageOrg,
                  ])
                    ? {
                        deleteJobs: (
                          <Button
                            danger
                            className="flex items-center justify-center w-full p-4 text-sm bg-white border border-solid shadow-none cursor-pointer rounded-md drop-shadow-none"
                            onClick={(event) => {
                              event.stopPropagation();
                              setDeleteAllJobsModalInfo({
                                id,
                                visible: true,
                              });
                            }}
                            disabled={!pendingJobCount}
                          >
                            Delete All Jobs
                          </Button>
                        ),
                      }
                    : {}),
                  ...(userHasPermissions(data?.me?.permissions, [
                    GQLUserPermission.EditMrtQueues,
                  ]) && previewJobsViewEnabled
                    ? {
                        previewJobs: (
                          <Button
                            className="flex items-center justify-center w-full p-4 text-sm text-gray-600 bg-white border border-gray-200 border-solid shadow-none cursor-pointer rounded-md drop-shadow-none hover:border-gray-200 focus:border-gray-200 hover:bg-gray-100 hover:text-gray-600 focus:text-gray-600"
                            onClick={async () => navigate(`jobs/${id}`)}
                            disabled={!pendingJobCount}
                          >
                            Preview jobs
                          </Button>
                        ),
                      }
                    : {}),
                };
              },
            )
        : [],
    [
      data?.me?.permissions,
      favoriteQueues,
      navigate,
      queues,
      queueCounts,
      routingRules,
      selectedTab,
      startReviewing,
      previewJobsViewEnabled,
    ],
  );
  const tableData = useMemo(
    () =>
      dataValues
        ?.slice()
        ?.sort((a, b) => {
          if (a.isFavorited !== b.isFavorited) {
            return a.isFavorited ? -1 : 1;
          } else {
            return a.name.localeCompare(b.name);
          }
        })
        .map((values) => {
          return {
            favoriteQueues: (
              <div className="relative w-5 h-5">
                <div
                  onClick={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    onRemoveFavoriteQueue(values.id);
                  }}
                >
                  <StarFilled
                    fill="currentColor"
                    className={`cursor-pointer w-5 h-5 absolute top-0 left-0 text-coop-yellow ${
                      values.isFavorited ? '' : 'invisible'
                    }`}
                  />
                </div>
                <Star
                  className={`cursor-pointer w-5 h-5 absolute top-0 left-0 text-coop-yellow ${
                    values.isFavorited ? 'invisible' : ''
                  }`}
                  onClick={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    onAddFavoriteQueue(values.id);
                  }}
                />
              </div>
            ),
            id: (
              <CopyTextComponent
                value={values.id}
                displayValue={`${values.id.slice(0, 8)}…`}
              />
            ),
            name: (
              <div className="ContentTypesDashboard-type-name">
                {values.name}
              </div>
            ),
            description: (
              <div className="min-w-[min(320px,70vw)] [overflow-wrap:anywhere]">
                {values.description}
              </div>
            ),
            oldestTaskAge: values.oldestAgeUnavailable ? (
              <Tooltip delayDuration={0}>
                <TooltipTrigger
                  aria-label="Why is this unavailable?"
                  className="flex items-center justify-between w-full text-gray-500 cursor-help"
                >
                  —
                  <Info className="w-3.5 h-3.5 shrink-0" aria-hidden />
                </TooltipTrigger>
                <TooltipContent>
                  Not tracked for queues with a custom sort order.
                </TooltipContent>
              </Tooltip>
            ) : values.pendingJobCount == null ? (
              <MissingCount
                loading={countsLoading}
                unavailableLabel="Oldest task age unavailable"
              />
            ) : (
              <div className={getAgeColorClass(values.oldestJobCreatedAt)}>
                {formatTimeAgo(values.oldestJobCreatedAt)}
              </div>
            ),
            pendingJobCount:
              values.pendingJobCount == null ? (
                <MissingCount
                  loading={countsLoading}
                  unavailableLabel="Counts unavailable"
                />
              ) : (
                <div className="whitespace-nowrap">
                  {values.pendingJobCount.toLocaleString('en')} pending
                  <span className="text-slate-500">{` · ${values.inReviewJobCount?.toLocaleString('en')} in review`}</span>
                </div>
              ),
            jobSortType: <div>{values.jobSortType}</div>,
            startReviewing: (
              <div className="ContentTypesDashboard-type-name">
                {values.startReviewing}
              </div>
            ),
            mutations: values.mutations,
            deleteJobs: values.deleteJobs,
            previewJobs: values.previewJobs,
            values,
          };
        }),
    [dataValues, countsLoading, onAddFavoriteQueue, onRemoveFavoriteQueue],
  );
  if (error) {
    throw error;
  }
  if (loading) {
    return <FullScreenLoading />;
  }

  const visibleColumnsCount =
    Object.values(columnVisibility).filter(Boolean).length;

  // Columns button component
  const columnsButton = (
    <div ref={columnsMenuRef} className="relative inline-block text-start">
      <Button
        className={`font-semibold text-base rounded ${
          visibleColumnsCount === Object.keys(columnLabels).length
            ? 'bg-white text-gray-600 hover:bg-white hover:text-gray-600'
            : 'bg-gray-600 text-white border-none hover:bg-gray-500'
        }`}
        icon={<GridAlt className="inline-block w-4 h-4 mr-2" />}
        onClick={() => setColumnsMenuVisible(!columnsMenuVisible)}
      >
        Columns
      </Button>
      {columnsMenuVisible && (
        <div className="absolute left-0 z-20 flex flex-col mt-1 bg-white border border-solid border-gray-300 rounded shadow-md min-w-[240px]">
          <div className="px-4 py-4 text-base font-semibold">Show Columns</div>
          <div className="!p-0 !m-0 divider" />
          <div className="flex flex-col px-4 py-2">
            {(Object.keys(columnLabels) as ColumnId[])
              .filter((columnId) => {
                // deleteJobs is admin-only (irreversible); previewJobs uses
                // the regular queue-edit permission and requires the feature
                // flag — both must be true to show the toggle.
                if (columnId === 'deleteJobs') {
                  return userHasPermissions(data?.me?.permissions, [
                    GQLUserPermission.ManageOrg,
                  ]);
                }
                if (columnId === 'previewJobs') {
                  return (
                    previewJobsViewEnabled &&
                    userHasPermissions(data?.me?.permissions, [
                      GQLUserPermission.EditMrtQueues,
                    ])
                  );
                }
                return true;
              })
              .map((columnId) => (
                <div key={columnId} className="py-2">
                  <Checkbox
                    checked={columnVisibility[columnId]}
                    onChange={() => toggleColumnVisibility(columnId)}
                  >
                    {columnLabels[columnId]}
                  </Checkbox>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );

  const createButton = userHasPermissions(data?.me?.permissions, [
    GQLUserPermission.EditMrtQueues,
  ]) ? (
    <CoopButton title="Create Queue" destination="form" />
  ) : undefined;

  return (
    <div>
      <Helmet>
        <title>Manual Review Queues</title>
      </Helmet>
      <DashboardHeader
        title="Review Console"
        subtitle="Review queues allow you to manually review content and users one at a time"
        rightComponent={createButton}
      />
      {(resolvedJobsCount && resolvedJobsCount?.getResolvedJobsForUser > 0) ||
      (getSkippedJobsForUser &&
        getSkippedJobsForUser.getSkippedJobsForUser > 0) ? (
        <div className="flex flex-row">
          <div className="flex justify-between p-4 mb-4 mr-4 bg-white border border-solid rounded border-slate-200 w-96">
            <div className="flex flex-col text-start">
              <div className="pb-4 text-base font-semibold text-slate-900">
                Jobs You've Reviewed
              </div>
              <div className="flex flex-col pb-2 text-3xl font-semibold text-slate-900">
                {resolvedJobsCount?.getResolvedJobsForUser ?? 0}
              </div>
              <div className="text-sm font-medium text-slate-400">
                since yesterday
              </div>
            </div>
            <div className="pl-2 rounded">
              <TapFilled size={24} className={`text-sky-400`} />
            </div>
          </div>
          <div className="flex justify-between p-4 mb-4 bg-white border border-solid rounded border-slate-200 w-96">
            <div className="flex flex-col text-start">
              <div className="pb-4 text-base font-semibold text-slate-900">
                Jobs You've Skipped
              </div>
              <div className="flex flex-col pb-2 text-3xl font-semibold text-slate-900">
                {getSkippedJobsForUser?.getSkippedJobsForUser ?? 0}
              </div>
              <div className="text-sm font-medium text-slate-400">
                since yesterday
              </div>
            </div>
            <div className="pl-2 rounded">
              <AngleDoubleRight size={24} className={`text-amber-400`} />
            </div>
          </div>
        </div>
      ) : undefined}
      {tabs.length > 1 ? tabBar : null}
      {countsError ? (
        <div role="alert" className="flex items-center gap-2 mb-4">
          <span className="text-coop-alert-red">
            {countsData
              ? 'Unable to refresh job counts. Showing the last loaded values.'
              : 'Unable to load job counts.'}
          </span>
          <Button size="small" disabled={retryingCounts} onClick={retryCounts}>
            {retryingCounts ? 'Retrying…' : 'Retry'}
          </Button>
        </div>
      ) : null}
      {
        /* @ts-ignore */
        <Table
          columns={columns}
          data={tableData}
          topLeftComponent={columnsButton}
          containerClassName="w-full"
        />
      }
      {deleteModal}
      {deleteErrorModal}
      {deleteAllJobsModal}
    </div>
  );
}
