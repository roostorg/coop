import { Checkbox } from '@/coop-ui/Checkbox';
import { Label } from '@/coop-ui/Label';
import { gql } from '@apollo/client';
import { Select } from 'antd';
import difference from 'lodash/difference';
import orderBy from 'lodash/orderBy';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate, useParams } from 'react-router';

import FullScreenLoading from '../../../components/common/FullScreenLoading';
import { selectFilterByLabelOption } from '../components/antDesignUtils';
import CoopButton from '../components/CoopButton';
import CoopModal from '../components/CoopModal';
import FormHeader from '../components/FormHeader';
import NameDescriptionInput from '../components/NameDescriptionInput';

import {
  GQLJobSortType,
  GQLMrtClearReportsDisposition,
  GQLMrtClearReportsScope,
  GQLUserPermission,
  namedOperations,
  useGQLCreateManualReviewQueueMutation,
  useGQLManualReviewQueueQuery,
  useGQLQueueFormDataQuery,
  useGQLUpdateManualReviewQueueMutation,
} from '../../../graphql/generated';
import { titleCaseEnumStringWithArticle } from '../../../utils/string';
import { optionWithTooltip } from './queue_routing/ManualReviewQueueRuleFormCondition';

const { Option, OptGroup } = Select;

// The single "Manage Access" selector holds both roles and individual
// reviewers. Values are prefixed so onChange can split them back into role
// IDs and user IDs for the mutation.
const ACCESS_ROLE_PREFIX = 'role:';
const ACCESS_USER_PREFIX = 'user:';

const CLEAR_REPORTS_DISPOSITION_LABELS: Record<
  GQLMrtClearReportsDisposition,
  string
> = {
  [GQLMrtClearReportsDisposition.AutomaticClose]:
    'Close them automatically (no action taken)',
  [GQLMrtClearReportsDisposition.Ignore]: 'Mark them as ignored',
  [GQLMrtClearReportsDisposition.SameAction]: 'Apply the same action',
};

const CLEAR_REPORTS_SCOPE_LABELS: Record<GQLMrtClearReportsScope, string> = {
  [GQLMrtClearReportsScope.CurrentQueue]: 'Only this queue',
  [GQLMrtClearReportsScope.AllQueues]: 'All queues (except appeals)',
};

gql`
  query QueueFormData {
    rolesForOrg {
      id
      displayName
      permissions
    }
    myOrg {
      hasAppealsEnabled
      hasPartialItemsEndpoint
      users {
        id
        firstName
        lastName
        role
      }
      actions {
        ... on ActionBase {
          id
          name
        }
      }
      usersWhoCanReviewEveryQueue {
        id
      }
    }
  }

  query ManualReviewQueue($id: ID!) {
    manualReviewQueue(id: $id) {
      ... on ManualReviewQueue {
        id
        name
        description
        explicitlyAssignedReviewers {
          id
        }
        assignedRoleIds
        hiddenActionIds
        isAppealsQueue
        autoCloseJobs
        jobSortType
        clearReportsDisposition
        clearReportsScope
        clearReportsTriggerActionIds
      }
    }
  }

  mutation CreateManualReviewQueue($input: CreateManualReviewQueueInput!) {
    createManualReviewQueue(input: $input) {
      ... on MutateManualReviewQueueSuccessResponse {
        data {
          ... on ManualReviewQueue {
            id
            name
            description
          }
        }
      }
      ... on ManualReviewQueueNameExistsError {
        title
        status
        type
      }
    }
  }

  mutation UpdateManualReviewQueue($input: UpdateManualReviewQueueInput!) {
    updateManualReviewQueue(input: $input) {
      ... on MutateManualReviewQueueSuccessResponse {
        data {
          ... on ManualReviewQueue {
            id
            name
            description
          }
        }
      }
      ... on ManualReviewQueueNameExistsError {
        title
        status
        type
      }
      ... on NotFoundError {
        title
        status
        type
      }
    }
  }
`;

export default function ManualReviewQueueForm() {
  // NB: it's stupid that antd can't track this for us, like other libraries do.
  // But alas: https://github.com/ant-design/ant-design/issues/27667
  const [modalInfo, setModalInfo] = useState<
    | {
        title: string;
        body: string;
        buttonText: string;
        onClickDone?: () => void;
      }
    | undefined
  >(undefined);
  const [queueName, setQueueName] = useState<string | undefined>(undefined);
  const [queueDescription, setQueueDescription] = useState<string | undefined>(
    undefined,
  );
  const [moderatorsWithAccess, setModeratorsWithAccess] = useState<string[]>(
    [],
  );
  const [rolesWithAccess, setRolesWithAccess] = useState<string[]>([]);
  const [hiddenActionIds, setHiddenActionIds] = useState<string[]>([]);
  const [autoCloseJobs, setAutoCloseJobs] = useState<boolean>(false);
  const [jobSortType, setJobSortType] = useState<GQLJobSortType>('FIFO');
  const [isAppealsQueue, setIsAppealsQueue] = useState<boolean>(false);
  const [clearReportsDisposition, setClearReportsDisposition] =
    useState<GQLMrtClearReportsDisposition | null>(null);
  const [clearReportsScope, setClearReportsScope] =
    useState<GQLMrtClearReportsScope>(GQLMrtClearReportsScope.CurrentQueue);
  const [clearReportsTriggerActionIds, setClearReportsTriggerActionIds] =
    useState<string[]>([]);
  const navigate = useNavigate();

  const [
    createManualReviewQueue,
    { data: createMutationResponse, loading: createMutationLoading },
  ] = useGQLCreateManualReviewQueueMutation({
    onError: () =>
      setModalInfo({
        title: 'Error Creating Queue',
        body: 'We encountered an error trying to create your Queue. Please try again.',
        buttonText: 'OK',
      }),
    onCompleted: (response) => {
      switch (response.createManualReviewQueue.__typename) {
        case 'MutateManualReviewQueueSuccessResponse':
          setModalInfo({
            title: 'Queue Created',
            body: 'Your Queue was successfully created!',
            buttonText: 'Done',
            onClickDone: async () => navigate(-1),
          });

          break;
        case 'ManualReviewQueueNameExistsError':
          setModalInfo({
            title: 'Error Creating Queue',
            body: 'Your organization already has a queue with this name.',
            buttonText: 'OK',
          });
          break;
      }
    },
    refetchQueries: [
      namedOperations.Query.ManualReviewQueues,
      namedOperations.Query.ManualReviewQueue,
    ],
  });

  const [
    updateManualReviewQueue,
    { data: updateMutationResponse, loading: updateMutationLoading },
  ] = useGQLUpdateManualReviewQueueMutation({
    onError: () =>
      setModalInfo({
        title: 'Error Saving Changes',
        body: 'We encountered an error trying to save your changes. Please try again.',
        buttonText: 'OK',
      }),
    onCompleted: (response) => {
      switch (response.updateManualReviewQueue.__typename) {
        case 'ManualReviewQueueNameExistsError':
          setModalInfo({
            title: 'Error Saving Changes',
            body: 'Your organization already has a queue with this name.',
            buttonText: 'OK',
          });
          break;
        case 'MutateManualReviewQueueSuccessResponse':
          setModalInfo({
            title: 'Changes Saved',
            body: 'Your Queue was successfully updated!',
            buttonText: 'Done',
          });
          break;
        case 'NotFoundError':
          setModalInfo({
            title: 'Error Saving Changes',
            body: 'We encountered an error trying to save your changes. Please try again.',
            buttonText: 'OK',
          });
          break;
      }
    },
    refetchQueries: [
      namedOperations.Query.ManualReviewQueues,
      namedOperations.Query.ManualReviewQueue,
    ],
  });

  const { id } = useParams<{ id: string | undefined }>();

  const { data, loading, error } = useGQLQueueFormDataQuery();

  const queueQueryParams = useGQLManualReviewQueueQuery({
    variables: { id: id! },
    skip: id == null,
  });

  const orgUsers = useMemo(
    () => data?.myOrg?.users ?? [],
    [data?.myOrg?.users],
  );
  const orgActions = data?.myOrg?.actions ?? [];
  const orgRoles = data?.rolesForOrg ?? [];

  const userIdsWhoCanReviewEveryQueue = useMemo(
    () => (data?.myOrg?.usersWhoCanReviewEveryQueue ?? []).map((it) => it.id),
    [data?.myOrg?.usersWhoCanReviewEveryQueue],
  );

  const queue = queueQueryParams.data?.manualReviewQueue;
  const initiallyHiddenActionIds = useMemo(
    () => queueQueryParams.data?.manualReviewQueue?.hiddenActionIds ?? [],
    [queueQueryParams.data?.manualReviewQueue?.hiddenActionIds],
  );
  const queueQueryLoading = queueQueryParams.loading;
  const queueQueryError = queueQueryParams.error;

  // Only the queue's explicit assignments: global reviewers can see every queue
  // without a grant, so including them would save them as direct grants.
  const initialUsers = useMemo(
    () => queue?.explicitlyAssignedReviewers.map((user) => user.id) ?? [],
    [queue],
  );
  const initialRoles = queue?.assignedRoleIds;
  const accessChanges = useMemo(
    () => ({
      addAccess: {
        userIds: difference(moderatorsWithAccess, initialUsers),
        roleIds: difference(rolesWithAccess, initialRoles ?? []),
      },
      removeAccess: {
        userIds: difference(initialUsers, moderatorsWithAccess),
        roleIds: difference(initialRoles ?? [], rolesWithAccess),
      },
    }),
    [initialUsers, initialRoles, moderatorsWithAccess, rolesWithAccess],
  );

  const accessValue = useMemo(
    () => [
      ...rolesWithAccess.map((role) => `${ACCESS_ROLE_PREFIX}${role}`),
      ...moderatorsWithAccess.map((id) => `${ACCESS_USER_PREFIX}${id}`),
    ],
    [rolesWithAccess, moderatorsWithAccess],
  );

  const onChangeAccess = useCallback((values: string[]) => {
    const roleIds: string[] = [];
    const userIds: string[] = [];
    for (const value of values) {
      if (value.startsWith(ACCESS_ROLE_PREFIX)) {
        roleIds.push(value.slice(ACCESS_ROLE_PREFIX.length));
      } else if (value.startsWith(ACCESS_USER_PREFIX)) {
        userIds.push(value.slice(ACCESS_USER_PREFIX.length));
      }
    }
    setRolesWithAccess(roleIds);
    setModeratorsWithAccess(userIds);
  }, []);

  useEffect(() => {
    if (!queue) {
      return;
    }

    setQueueName(queue.name);
    setQueueDescription(queue.description ?? undefined);
    setRolesWithAccess([...queue.assignedRoleIds]);
    setHiddenActionIds([...queue.hiddenActionIds]);
    setAutoCloseJobs(queue.autoCloseJobs);
    setJobSortType(queue.jobSortType);
    setIsAppealsQueue(queue.isAppealsQueue);
    setClearReportsDisposition(queue.clearReportsDisposition ?? null);
    setClearReportsScope(
      queue.clearReportsScope ?? GQLMrtClearReportsScope.CurrentQueue,
    );
    setClearReportsTriggerActionIds([
      ...(queue.clearReportsTriggerActionIds ?? []),
    ]);
  }, [queue, queue?.autoCloseJobs]);

  useEffect(() => {
    if (!queue) {
      return;
    }
    // Sort only the initial list. Later additions must stay last, since
    // Backspace removes the last one.
    const nameById = new Map(
      orgUsers.map((it) => [it.id, `${it.firstName} ${it.lastName}`]),
    );
    setModeratorsWithAccess(
      [...initialUsers].sort(
        (a, b) =>
          (nameById.get(a) ?? '').localeCompare(nameById.get(b) ?? '') ||
          a.localeCompare(b),
      ),
    );
  }, [queue, initialUsers, orgUsers]);

  if (queueQueryError || error) {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw queueQueryError ?? error;
  }

  const onCreateQueue = useCallback(
    async () =>
      createManualReviewQueue({
        variables: {
          input: {
            name: queueName!,
            // We're intentionally casting the empty string to null for the backend.
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            description: queueDescription || null,
            userIds: moderatorsWithAccess,
            roleIds: rolesWithAccess,
            hiddenActionIds,
            isAppealsQueue,
            autoCloseJobs,
            jobSortType,
            clearReportsDisposition,
            clearReportsScope,
            clearReportsTriggerActionIds:
              clearReportsDisposition == null
                ? []
                : clearReportsTriggerActionIds,
          },
        },
      }),
    [
      autoCloseJobs,
      jobSortType,
      clearReportsDisposition,
      clearReportsScope,
      clearReportsTriggerActionIds,
      createManualReviewQueue,
      hiddenActionIds,
      isAppealsQueue,
      moderatorsWithAccess,
      queueDescription,
      queueName,
      rolesWithAccess,
    ],
  );

  const onUpdateQueue = useCallback(
    async () =>
      updateManualReviewQueue({
        variables: {
          input: {
            id: id!,
            name: queueName!,
            // We're intentionally casting the empty string to null for the backend.
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            description: queueDescription || null,
            ...accessChanges,
            actionIdsToHide: difference(
              hiddenActionIds,
              initiallyHiddenActionIds,
            ),
            actionIdsToUnhide: difference(
              initiallyHiddenActionIds,
              hiddenActionIds,
            ),
            autoCloseJobs,
            jobSortType,
            clearReportsDisposition,
            clearReportsScope,
            clearReportsTriggerActionIds:
              clearReportsDisposition == null
                ? []
                : clearReportsTriggerActionIds,
          },
        },
      }),
    [
      autoCloseJobs,
      jobSortType,
      clearReportsDisposition,
      clearReportsScope,
      clearReportsTriggerActionIds,
      hiddenActionIds,
      id,
      initiallyHiddenActionIds,
      accessChanges,
      queueDescription,
      queueName,
      updateManualReviewQueue,
    ],
  );

  const saveChanges = async () => {
    const { userIds, roleIds } = accessChanges.removeAccess;
    if (!userIds.length && !roleIds.length) return onUpdateQueue();
    const removals = [
      userIds.length
        ? `${userIds.length} direct reviewer${userIds.length === 1 ? '' : 's'}`
        : null,
      roleIds.length
        ? `${roleIds.length} role${roleIds.length === 1 ? '' : 's'}`
        : null,
    ]
      .filter(Boolean)
      .join(' and ');
    setModalInfo({
      title: 'Remove queue access?',
      body: `Remove ${removals} from this queue? Reviewers may still have access through other roles or direct assignments.`,
      buttonText: 'Remove and Save',
      onClickDone: onUpdateQueue,
    });
  };

  const hideModal = useCallback(() => setModalInfo(undefined), []);
  const onClickModalFooter = useCallback(() => {
    setModalInfo(undefined);
    if (modalInfo?.onClickDone) {
      modalInfo.onClickDone();
    }
  }, [modalInfo]);
  const footer = useMemo(
    () => [
      {
        title: modalInfo?.buttonText ?? '',
        onClick: onClickModalFooter,
        type: 'primary' as const,
      },
    ],
    [modalInfo?.buttonText, onClickModalFooter],
  );

  if (queueQueryLoading || loading) {
    return <FullScreenLoading />;
  }

  const isCreateForm = id == null;

  // The sweep never runs without at least one trigger action, so block this
  // state to avoid a queue that looks enabled but does nothing.
  const clearReportsConfigInvalid =
    !isAppealsQueue &&
    clearReportsDisposition != null &&
    clearReportsTriggerActionIds.length === 0;

  const divider = () => <div className="mt-5 divider mb-9" />;
  return (
    <div className="flex flex-col text-start">
      <Helmet>
        <title>{id == null ? 'Create Queue' : 'Update Queue'}</title>
      </Helmet>
      <FormHeader
        title={
          id == null
            ? 'Create Manual Review Queue'
            : 'Update Manual Review Queue'
        }
      />
      <NameDescriptionInput
        nameInitialValue={queueName}
        descriptionInitialValue={queueDescription}
        error={
          createMutationResponse?.createManualReviewQueue.__typename ===
            'ManualReviewQueueNameExistsError' ||
          updateMutationResponse?.updateManualReviewQueue.__typename ===
            'ManualReviewQueueNameExistsError'
            ? 'Your organization already has a queue with this name.'
            : undefined
        }
        onChangeName={setQueueName}
        onChangeDescription={setQueueDescription}
      />
      <div className="flex flex-col items-start mt-6">
        <div className="font-semibold">Manage Access</div>
        <div className="mb-2 text-slate-500">
          Grant access to individual reviewers or by role. Everyone with a
          selected role can review this queue; Admins and Moderator Managers
          already see every queue. You can view each user's role on the{' '}
          <Link to="/dashboard/settings/users">Users</Link> page.
        </div>
        <Select<string[]>
          className="self-start !min-w-[240px]"
          mode="multiple"
          placeholder="Add roles or reviewers"
          dropdownMatchSelectWidth={false}
          allowClear
          showSearch
          filterOption={selectFilterByLabelOption}
          value={accessValue}
          onChange={onChangeAccess}
        >
          <OptGroup label="Roles">
            {orgRoles.map((role, index) => {
              const roleCanReviewEveryQueue = role.permissions.includes(
                GQLUserPermission.EditMrtQueues,
              );
              return optionWithTooltip({
                title: role.displayName,
                value: `${ACCESS_ROLE_PREFIX}${role.id}`,
                disabled: roleCanReviewEveryQueue,
                description: roleCanReviewEveryQueue
                  ? 'This role already has access to every queue, so it does not need to be assigned to individual queues.'
                  : undefined,
                key: `${ACCESS_ROLE_PREFIX}${role.id}`,
                index,
                isInOptionGroup: true,
              });
            })}
          </OptGroup>
          <OptGroup label="Reviewers">
            {orgUsers.map((user, index) => {
              const userIsAdmin = userIdsWhoCanReviewEveryQueue.includes(
                user.id,
              );
              return optionWithTooltip({
                title: `${user.firstName} ${user.lastName}`,
                value: `${ACCESS_USER_PREFIX}${user.id}`,
                disabled: userIsAdmin,
                description: userIsAdmin
                  ? `This user is ${titleCaseEnumStringWithArticle(
                      user.role!,
                    )} and can therefore see every queue, so they don't need to be assigned to individual queues`
                  : undefined,
                key: user.id,
                index,
                isInOptionGroup: true,
              });
            })}
          </OptGroup>
        </Select>
        {orgActions.length > 0 && (
          <div className="mt-8">
            <div className="font-semibold">Hidden Actions</div>
            <div className="mb-2 text-slate-500">
              Select which actions should be hidden from this queue. Hidden
              actions will not be shown to moderators who review jobs in this
              queue. If you don't select any actions, all actions will be
              available.
            </div>
            <Select<string[]>
              className="self-start !min-w-[160px]"
              mode="multiple"
              placeholder="Add Hidden Actions"
              dropdownMatchSelectWidth={false}
              allowClear
              showSearch
              filterOption={selectFilterByLabelOption}
              value={hiddenActionIds}
              onChange={setHiddenActionIds}
            >
              {orderBy(orgActions, ['name']).map((action) => (
                <Option key={action.id} value={action.id} label={action.name}>
                  {action.name}
                </Option>
              ))}
            </Select>
          </div>
        )}
      </div>
      {data?.myOrg?.hasPartialItemsEndpoint && (
        <div className="mt-8">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="auto-close-jobs"
              onCheckedChange={setAutoCloseJobs}
              checked={autoCloseJobs}
            />
            <Label htmlFor="auto-close-jobs">
              Automatically close jobs in this queue if a reported item has
              already been deleted
            </Label>
          </div>
        </div>
      )}
      {!isAppealsQueue && (
        <div className="mt-8">
          <div className="font-semibold">Clear Other Reports for a User</div>
          <div className="mb-2 text-slate-500">
            When a moderator takes one of the selected actions on a user, Coop
            can also clear that user's other pending reports. CSAM reports are
            never cleared.
          </div>
          <Select<GQLMrtClearReportsDisposition | 'DISABLED'>
            className="self-start !min-w-[160px]"
            dropdownMatchSelectWidth={false}
            value={clearReportsDisposition ?? 'DISABLED'}
            onChange={(value) =>
              setClearReportsDisposition(value === 'DISABLED' ? null : value)
            }
          >
            <Option value="DISABLED" label="Disabled">
              Disabled
            </Option>
            {Object.values(GQLMrtClearReportsDisposition).map((disposition) => (
              <Option
                key={disposition}
                value={disposition}
                label={CLEAR_REPORTS_DISPOSITION_LABELS[disposition]}
              >
                {CLEAR_REPORTS_DISPOSITION_LABELS[disposition]}
              </Option>
            ))}
          </Select>
          {clearReportsDisposition != null && (
            <div className="flex flex-col gap-4 mt-4">
              <div>
                <div className="mb-2 font-semibold">Trigger Actions</div>
                <div className="mb-2 text-slate-500">
                  Taking any of these actions on a user triggers clearing their
                  other reports.
                </div>
                <Select<string[]>
                  className="self-start !min-w-[160px]"
                  mode="multiple"
                  placeholder="Add Trigger Actions"
                  dropdownMatchSelectWidth={false}
                  allowClear
                  showSearch
                  filterOption={selectFilterByLabelOption}
                  value={clearReportsTriggerActionIds}
                  onChange={setClearReportsTriggerActionIds}
                >
                  {orderBy(orgActions, ['name']).map((action) => (
                    <Option
                      key={action.id}
                      value={action.id}
                      label={action.name}
                    >
                      {action.name}
                    </Option>
                  ))}
                </Select>
              </div>
              <div>
                <div className="mb-2 font-semibold">Scope</div>
                <Select<GQLMrtClearReportsScope>
                  className="self-start !min-w-[160px]"
                  dropdownMatchSelectWidth={false}
                  value={clearReportsScope}
                  onChange={setClearReportsScope}
                >
                  {Object.values(GQLMrtClearReportsScope).map((scope) => (
                    <Option
                      key={scope}
                      value={scope}
                      label={CLEAR_REPORTS_SCOPE_LABELS[scope]}
                    >
                      {CLEAR_REPORTS_SCOPE_LABELS[scope]}
                    </Option>
                  ))}
                </Select>
              </div>
            </div>
          )}
        </div>
      )}
      {isCreateForm && data?.myOrg?.hasAppealsEnabled ? (
        <div className="mt-8">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="is-appeals-queue"
              onCheckedChange={setIsAppealsQueue}
              checked={isAppealsQueue}
            />
            <Label htmlFor="is-appeals-queue">This is an Appeals Queue</Label>
          </div>
        </div>
      ) : null}
      {/* Appeals queues are always FIFO: appeal jobs aren't enqueued with a
       * priority, so offering a sort mode here would save a setting that has
       * no effect. */}
      {isAppealsQueue ? null : (
        <div className="mt-8">
          <div className="font-semibold">Job Sort Order</div>
          <div className="mb-2 text-slate-500">
            Controls how jobs in this queue are ordered for reviewers.
          </div>
          <Select
            className="self-start !min-w-[160px]"
            value={jobSortType}
            onChange={setJobSortType}
          >
            <Option value="FIFO">First in, first out</Option>
            <Option value="NUM_REPORTS">Most reported first</Option>
            <Option value="WEIGHTED">Custom (weighted)</Option>
          </Select>
          <div className="mt-2 text-sm text-slate-400">
            {jobSortType === 'FIFO' &&
              'Jobs are reviewed in the order they were received.'}
            {jobSortType === 'NUM_REPORTS' &&
              'Jobs with more user reports are surfaced to reviewers first.'}
            {jobSortType === 'WEIGHTED' && (
              <>
                Jobs are scored using the weights configured in{' '}
                <Link to="/dashboard/settings?tab=review-console">
                  Job Priority Weights
                </Link>{' '}
                and reviewed in priority order.
              </>
            )}
          </div>
        </div>
      )}
      {divider()}
      <div className="self-start">
        <CoopButton
          title={id == null ? 'Create Queue' : 'Save Changes'}
          loading={createMutationLoading || updateMutationLoading}
          disabled={
            queueName == null ||
            clearReportsConfigInvalid ||
            (!isCreateForm && !queue)
          }
          disabledTooltipTitle={
            queueName == null
              ? 'Please provide a name for the queue.'
              : clearReportsConfigInvalid
                ? 'Select at least one Trigger Action, or set Clear Other Reports to Disabled.'
                : undefined
          }
          disabledTooltipPlacement="bottom"
          onClick={id == null ? onCreateQueue : saveChanges}
        />
      </div>
      <CoopModal
        title={modalInfo?.title}
        visible={modalInfo != null}
        onClose={hideModal}
        footer={footer}
      >
        {modalInfo?.body}
      </CoopModal>
    </div>
  );
}
