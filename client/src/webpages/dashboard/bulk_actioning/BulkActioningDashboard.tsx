import { gql } from '@apollo/client';
import { Input, Select } from 'antd';
import orderBy from 'lodash/orderBy';
import { Upload } from 'lucide-react';
import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate } from 'react-router';
import { type JsonObject } from 'type-fest';

import ActionParameterInputs, {
  findMissingRequiredParameters,
  type ActionParameterValues,
} from '../../../components/ActionParameterInputs';
import FullScreenLoading from '../../../components/common/FullScreenLoading';
import { selectFilterByLabelOption } from '../components/antDesignUtils';
import CoopButton from '../components/CoopButton';
import CoopModal from '../components/CoopModal';
import DashboardHeader from '../components/DashboardHeader';
import FormSectionHeader from '../components/FormSectionHeader';
import PolicyDropdown from '../components/PolicyDropdown';

import {
  GQLExecuteActionResponse,
  GQLUserPermission,
  useGQLBulkActionExecutionMutation,
  useGQLBulkActionsFormDataQuery,
} from '../../../graphql/generated';
import { stripTypename } from '../../../graphql/inputHelpers';
import { userHasPermissions } from '../../../routing/permissions';
import { parseCsvValues } from '../../../utils/csv';
import { splitByWhitespaceAndCommas } from '../../../utils/string';

const { TextArea } = Input;
const { Option } = Select;

const MAX_ITEM_IDS = 1000;

// 1000 IDs fit in far less than this; the cap keeps a wrong file choice from
// freezing the page.
const MAX_ID_FILE_BYTES = 1024 * 1024;

gql`
  query BulkActionsFormData {
    myOrg {
      id
      itemTypes {
        ... on ItemTypeBase {
          id
          name
        }
      }
      actions {
        ... on ActionBase {
          id
          name
          parameters {
            name
            displayName
            description
            type
            required
            options {
              value
              label
            }
            min
            max
            maxLength
            defaultValue
          }
        }
        ... on CustomAction {
          itemTypes {
            ... on ItemTypeBase {
              id
            }
          }
        }
        ... on EnqueueToMrtAction {
          itemTypes {
            ... on ItemTypeBase {
              id
            }
          }
        }
        ... on EnqueueToNcmecAction {
          itemTypes {
            ... on ItemTypeBase {
              id
            }
          }
        }
        ... on EnqueueAuthorToMrtAction {
          itemTypes {
            ... on ItemTypeBase {
              id
            }
          }
        }
      }
      policies {
        id
        name
        parentId
      }
      allowMultiplePoliciesPerAction
    }
    me {
      permissions
    }
  }

  mutation BulkActionExecution($input: ExecuteBulkActionInput!) {
    bulkExecuteActions(input: $input) {
      results {
        itemId
        actionId
        success
      }
    }
  }
`;

export default function BulkActioningDashboard() {
  const requiredPermissions = [GQLUserPermission.ManuallyActionContent];

  const [selectedItemTypeId, setSelectedItemTypeId] = useState<
    string | undefined
  >(undefined);
  const [inputIdsText, setInputIdsText] = useState('');
  const [idFileMessage, setIdFileMessage] = useState<
    { kind: 'error' | 'status'; text: string } | undefined
  >();
  const idFileInputRef = useRef<HTMLInputElement>(null);
  const [selectedActionIds, setSelectedActionIds] = useState<string[]>([]);
  const [selectedPolicyIds, setSelectedPolicyIds] = useState<string[]>([]);
  const [showSubmissionModal, setShowSubmissionModal] = useState(false);
  const [parametersByActionId, setParametersByActionId] = useState<
    Record<string, ActionParameterValues>
  >({});
  const [moderatorNote, setModeratorNote] = useState<string>('');

  const { data: queryData, loading: queryLoading } =
    useGQLBulkActionsFormDataQuery();

  const [
    bulkAction,
    {
      loading: bulkActionLoading,
      error: bulkActionError,
      data: bulkActionData,
      reset: bulkActionMutationReset,
    },
  ] = useGQLBulkActionExecutionMutation({
    onCompleted: () => setShowSubmissionModal(true),
    onError: () => setShowSubmissionModal(true),
  });

  const resetPage = () => {
    setSelectedItemTypeId(undefined);
    setInputIdsText('');
    setIdFileMessage(undefined);
    setSelectedActionIds([]);
    setSelectedPolicyIds([]);
    setParametersByActionId({});
    setModeratorNote('');
    bulkActionMutationReset();
  };

  const inputIds = useMemo(
    () => splitByWhitespaceAndCommas(inputIdsText),
    [inputIdsText],
  );

  const onIdFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Clear the input so selecting the same file again still fires onChange.
    event.target.value = '';
    if (!file) {
      return;
    }
    if (file.size > MAX_ID_FILE_BYTES) {
      setIdFileMessage({
        kind: 'error',
        text: `${file.name} is larger than 1 MB.`,
      });
      return;
    }
    let ids: string[];
    try {
      ids = parseCsvValues(await file.text());
    } catch {
      setIdFileMessage({ kind: 'error', text: `Could not read ${file.name}.` });
      return;
    }
    // The ID box splits on commas and whitespace, so loading such a value
    // would run actions on the wrong Items.
    const unusableId = ids.find((id) => /[\s,]/.test(id));
    if (unusableId !== undefined) {
      setIdFileMessage({
        kind: 'error',
        text: `${file.name} contains "${unusableId}". Item IDs can't contain commas or spaces.`,
      });
      return;
    }
    setInputIdsText(ids.join('\n'));
    const loaded = `Loaded ${ids.length} ${ids.length === 1 ? 'ID' : 'IDs'} from ${file.name}.`;
    setIdFileMessage(
      ids.length > MAX_ITEM_IDS
        ? {
            kind: 'error',
            text: `${loaded} You can submit up to ${MAX_ITEM_IDS} at a time.`,
          }
        : { kind: 'status', text: loaded },
    );
  };

  const policies = queryData?.myOrg?.policies;
  const navigate = useNavigate();
  const permissions = queryData?.me?.permissions;
  if (!queryLoading && !userHasPermissions(permissions, requiredPermissions)) {
    navigate('/settings');
  }

  const onExecuteBulkAction = async () => {
    if (inputIds.length > MAX_ITEM_IDS) {
      setShowSubmissionModal(true);
      return;
    }

    bulkAction({
      variables: {
        input: {
          itemTypeId: selectedItemTypeId!,
          actionIds: selectedActionIds,
          itemIds: inputIds,
          policyIds: selectedPolicyIds ?? [],
          // See `ItemAction.tsx` for why this cast is necessary; the runtime
          // shape is JSON-serializable but TS can't infer it from the
          // discriminated parameter-type union without a heavy generic.
          parameters:
            Object.keys(parametersByActionId).length > 0
              ? (parametersByActionId as unknown as JsonObject)
              : undefined,
          note: moderatorNote.trim() === '' ? undefined : moderatorNote.trim(),
        },
      },
    });
  };

  if (queryLoading) {
    return <FullScreenLoading />;
  }

  const allItemTypes = queryData?.myOrg?.itemTypes;
  const allActions = queryData?.myOrg?.actions;

  const itemTypeSelector = (
    <div className="flex flex-col w-56 pb-4">
      <Select
        placeholder="Select Item Type"
        dropdownMatchSelectWidth={false}
        allowClear
        showSearch
        filterOption={selectFilterByLabelOption}
        onSelect={(itemTypeId: string) => setSelectedItemTypeId(itemTypeId)}
      >
        {orderBy(allItemTypes, ['name']).map((itemType) => (
          <Option key={itemType.id} value={itemType.id} label={itemType.name}>
            {itemType.name}
          </Option>
        ))}
      </Select>
    </div>
  );

  const idInput = (
    <div className="w-3/4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <label
          htmlFor="bulk-actioning-item-ids"
          className="font-semibold whitespace-nowrap"
        >
          Input IDs
        </label>
        <CoopButton
          title="Upload CSV"
          icon={Upload}
          type="secondary"
          size="small"
          iconStyle="stroke"
          onClick={() => idFileInputRef.current?.click()}
        />
        <input
          ref={idFileInputRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          className="hidden"
          aria-label="Upload a CSV file of Item IDs"
          onChange={onIdFileSelected}
        />
      </div>
      <TextArea
        id="bulk-actioning-item-ids"
        className="pt-1 pb-2 rounded-lg"
        rows={10}
        placeholder="Enter comma-separated or newline-separated Item IDs here, or upload a CSV file."
        autoSize={{ minRows: 5, maxRows: 20 }}
        value={inputIdsText}
        onChange={(event) => {
          setInputIdsText(event.target.value);
          setIdFileMessage(undefined);
        }}
      />
      {idFileMessage?.kind === 'error' ? (
        <div role="alert" className="mt-1 text-coop-alert-red">
          {idFileMessage.text}
        </div>
      ) : null}
      {idFileMessage?.kind === 'status' ? (
        <div role="status" className="mt-1 text-slate-500">
          {idFileMessage.text}
        </div>
      ) : null}
    </div>
  );

  const selectedItemType = allItemTypes?.find(
    (itemType) => itemType.id === selectedItemTypeId,
  );
  const actions =
    selectedItemTypeId && selectedItemType && allActions
      ? allActions.filter((action) =>
          action.itemTypes.some(
            (itemType) => itemType.id === selectedItemTypeId,
          ),
        )
      : [];

  // Plain non-memoized derivations: cheap to compute every render and
  // unconditional `useMemo` would have to live above the `if (queryLoading)`
  // early return, which would force restructuring this whole file.
  const selectedActionsWithParams = actions.filter(
    (action) =>
      selectedActionIds.includes(action.id) && action.parameters.length > 0,
  );
  const missingRequiredLabels: string[] = (() => {
    const out: string[] = [];
    for (const action of selectedActionsWithParams) {
      const missing = findMissingRequiredParameters(
        action.parameters,
        parametersByActionId[action.id] ?? {},
      );
      out.push(...missing.map((label) => `"${action.name}" → ${label}`));
    }
    return out;
  })();

  const actionSelector = (
    <Select<string[]>
      className="w-56"
      mode="multiple"
      placeholder="Select action"
      dropdownMatchSelectWidth={false}
      onChange={(actionIds) => setSelectedActionIds(actionIds)}
      filterOption={selectFilterByLabelOption}
      dropdownRender={(menu) => {
        if (!selectedItemTypeId) {
          return (
            <div className="p-2">
              <div className="text-coop-alert-red">
                Please select at least one Item Type first
              </div>
              {menu}
            </div>
          );
        }

        if (actions.length === 0) {
          return (
            <div className="p-2">
              <div className="text-coop-alert-red">
                No actions available for{' '}
                {selectedItemType?.name ?? 'this Item Type'}. Add one in the{' '}
                <Link to="/dashboard/actions">Actions Dashboard</Link>!
              </div>
              {menu}
            </div>
          );
        }
        return menu;
      }}
    >
      {orderBy(actions, ['name']).map((action) => (
        <Option key={action.id} value={action.id} label={action.name}>
          {action.name}
        </Option>
      ))}
    </Select>
  );

  const policySelector = (
    <PolicyDropdown
      className="w-56"
      policies={policies ? policies.map((p) => stripTypename(p)) : []}
      onChange={(policyIds) => {
        if (Array.isArray(policyIds)) {
          setSelectedPolicyIds(policyIds.map((id) => id.toString()));
        } else {
          // NB: This cast is required because of a longstanding typescript
          // issue. See https://github.com/microsoft/TypeScript/issues/17002 for
          // more details.
          const policyId = policyIds satisfies
            string | readonly string[] as string;
          setSelectedPolicyIds([policyId]);
        }
      }}
      selectedPolicyIds={selectedPolicyIds}
      multiple={queryData?.myOrg?.allowMultiplePoliciesPerAction ?? false}
    />
  );

  const getFailedResults = (results: readonly GQLExecuteActionResponse[]) => {
    const failedResults = results.filter((result) => result.success === false);
    if (failedResults.length === 0) {
      return undefined;
    }

    return {
      numResults: results.length,
      failedIds: failedResults.map((r) => r.itemId),
    };
  };

  const getSubmissionModalData = () => {
    if (inputIds.length > MAX_ITEM_IDS) {
      return {
        title: 'Too Many Item IDs',
        body: `Please enter ${MAX_ITEM_IDS} or fewer Item IDs`,
        success: false,
      };
    }

    if (bulkActionError != null) {
      return {
        title: 'Error',
        body: bulkActionError.message,
        success: false,
      };
    }

    const responseData = (
      failedResults:
        | {
            failedIds: string[];
            numResults: number;
          }
        | undefined,
    ) => {
      if (failedResults && failedResults?.failedIds.length > 0) {
        return {
          title: 'Error',
          body: (
            <div>
              {failedResults.failedIds.length} out of {failedResults.numResults}{' '}
              requests failed. Actions on the following IDs were not run:
              <div className="pt-3">
                {failedResults.failedIds.map((id, i) => (
                  <div key={i}>{id}</div>
                ))}
              </div>
            </div>
          ),
          success: false,
        };
      } else {
        return {
          title: 'Actions Complete',
          body: 'Your actions have finished running.',
          success: true,
        };
      }
    };
    if (bulkActionData != null) {
      return responseData(
        getFailedResults(bulkActionData.bulkExecuteActions.results),
      );
    }

    return { title: undefined, body: undefined, success: false };
  };

  const { title, body, success } = getSubmissionModalData();
  const onHideSubmissionModal = () => {
    if (success) {
      resetPage();
    }

    setShowSubmissionModal(false);
  };
  const submissionModal = (
    <CoopModal
      title={title}
      visible={showSubmissionModal}
      onClose={onHideSubmissionModal}
      footer={[
        {
          title: 'OK',
          onClick: onHideSubmissionModal,
        },
      ]}
    >
      {body}
    </CoopModal>
  );

  return (
    <div className="flex flex-col justify-start text-start">
      <Helmet>
        <title>Bulk Actioning</title>
      </Helmet>
      <div className="w-5/6">
        <DashboardHeader
          title="Bulk Actioning"
          subtitle="Run actions on a list of Item IDs without checking against any rules. If you know you want to apply a certain actions on a set of items, you can do so here."
          rightComponent={
            <CoopButton
              title="Execute Bulk Action"
              loading={bulkActionLoading}
              onClick={onExecuteBulkAction}
              disabled={
                !inputIds.length ||
                !selectedItemTypeId ||
                !selectedActionIds.length ||
                missingRequiredLabels.length > 0
              }
              disabledTooltipTitle={
                missingRequiredLabels.length > 0
                  ? `Fill in required details: ${missingRequiredLabels.join(
                      ', ',
                    )}`
                  : undefined
              }
            />
          }
        />
      </div>
      <FormSectionHeader
        title="Items"
        subtitle="Select an Item Type and input a list of up to 1000 Item IDs separated by commas or new lines, or upload them as a CSV file."
      />
      {itemTypeSelector}
      {idInput}
      <div className="flex mt-6" />
      <FormSectionHeader
        title="Actions"
        subtitle={
          <span>
            Select the actions you would like to apply to all the Item IDs you
            listed above.
            <br />
            Note: the actions will take effect immediately on all submitted
            items, regardless of what the Item contains. In other words, your
            rules will be bypassed and we will not scan Item at all.
          </span>
        }
      />
      {actionSelector}
      {selectedActionsWithParams.length > 0 && (
        <div className="mt-6 flex flex-col gap-4">
          <FormSectionHeader
            title="Action Details"
            subtitle="Fill in the details below for each selected action that needs them."
          />
          {selectedActionsWithParams.map((action) => (
            <div
              key={action.id}
              className="rounded-xl border border-gray-200 p-3"
            >
              <div className="mb-2 text-sm font-semibold">
                "{action.name}" details
              </div>
              <ActionParameterInputs
                parameters={action.parameters}
                values={parametersByActionId[action.id] ?? {}}
                onChange={(next) =>
                  setParametersByActionId((prev) => ({
                    ...prev,
                    [action.id]: next,
                  }))
                }
                idPrefix={`bulk-action-${action.id}`}
              />
            </div>
          ))}
        </div>
      )}
      {selectedActionIds.length > 0 && (
        <div className="mt-6 flex flex-col">
          <label
            htmlFor="bulk-actioning-moderator-note"
            className="mb-1 text-sm font-medium text-gray-700"
          >
            Note (optional)
          </label>
          <Input.TextArea
            id="bulk-actioning-moderator-note"
            placeholder="Add a short note explaining this decision — it will be recorded in the audit log and included in any configured webhook payload."
            rows={2}
            maxLength={5000}
            value={moderatorNote}
            onChange={(e) => setModeratorNote(e.target.value)}
            className="w-3/4"
          />
        </div>
      )}
      <div className="flex h-px mt-12 bg-slate-200 mb-9" />
      <FormSectionHeader
        title="Policy"
        subtitle="Select the policies you would like to apply to this bulk actioning job."
      />
      {policySelector}
      {submissionModal}
    </div>
  );
}
