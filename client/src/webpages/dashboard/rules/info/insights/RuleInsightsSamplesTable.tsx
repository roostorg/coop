import { gql } from '@apollo/client';
import type { ItemIdentifier } from '@roostorg/coop-types';
import { Select } from 'antd';
import capitalize from 'lodash/capitalize';
import uniq from 'lodash/uniq';
import { Database, Download, Link as LucideLink } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';

import ComponentLoading from '../../../../../components/common/ComponentLoading';
import CopyTextComponent from '../../../../../components/common/CopyTextComponent';
import RoundedTag from '../../../components/RoundedTag';
import {
  ColumnProps,
  DateRangeColumnFilter,
  NumberRangeColumnFilter,
  SelectColumnFilter,
} from '../../../components/table/filters';
import { ruleStatusSort, stringSort } from '../../../components/table/sort';
import Table, { TableRow } from '../../../components/table/Table';

import {
  GQLField,
  GQLFieldType,
  GQLRuleStatus,
  useGQLRuleInsightsCurrentVersionSamplesQuery,
  useGQLRuleInsightsPriorVersionSamplesLazyQuery,
  useGQLRuleInsightsTableAllSignalsQuery,
} from '../../../../../graphql/generated';
import { filterNullOrUndefined } from '../../../../../utils/collections';
import { unzip2 } from '../../../../../utils/misc';
import { createSubcategoryIdToLabelMapping } from '../../../../../utils/signalUtils';
import { parseDatetimeToReadableStringInCurrentTimeZone } from '../../../../../utils/time';
import RuleInsightsEmptyCard from './RuleInsightsEmptyCard';
import { RuleInsightsSamplesPlayVideoButton } from './RuleInsightsSamplesPlayVideoButton';
import RuleInsightsSamplesVideoModal from './RuleInsightsSamplesVideoModal';
import { downloadRuleSamplesCsv } from './ruleSamplesCsv';
import RuleInsightsSampleDetailView from './sample_details/RuleInsightsSampleDetailView';

const { Option } = Select;

export type DetailViewData = {
  visible: boolean;
  item: { identifier: ItemIdentifier; date: string } | undefined;
};

export enum RuleEnvironment {
  BACKGROUND = 'BACKGROUND',
  BACKTEST = 'BACKTEST',
  LIVE = 'LIVE',
  MANUAL = 'MANUAL',
  RETROACTION = 'RETROACTION',
}

export type SignalWithResult = {
  subcategory?: string | null;
  signalName: string;
  integration?: string | null | undefined;
  score?: string;
};

export enum LookbackVersion {
  LATEST = 'latestVersionSamples',
  PRIOR = 'priorVersionSamples',
}

export const LEAF_CONDITION_WITH_RESULT_FRAGMENT = gql`
  fragment LeafConditionWithResultFields on LeafConditionWithResult {
    input {
      type
      name
      contentTypeId
      spec {
        derivationType
      }
    }
    signal {
      id
      type
      name
      subcategory
      args {
        __typename
      }
    }
    matchingValues {
      strings
      textBankIds
      locationBankIds
      imageBankIds
      locations {
        id
        name
        geometry {
          center {
            lat
            lng
          }
          radius
        }
        bounds {
          northeastCorner {
            lat
            lng
          }
          southwestCorner {
            lat
            lng
          }
        }
        googlePlaceInfo {
          id
        }
      }
    }
    comparator
    threshold
    result {
      outcome
      score
      matchedValue
    }
  }
`;

/**
 * GraphQL fragments cannot reference themselves recursively. In other words,
 * this is what we'd like to do:
 *
 * fragment ConditionWithResultFields on ConditionWithResult {
 *   ... on ConditionSetWithResult {
 *     conjunction
 *     conditions {
 *       ...ConditionWithResultFields
 *     }
 *   }
 *   ... on LeafConditionWithResult {
 *     ...LeafConditionWithResultFragment
 *   }
 * }
 *
 * But since we can't reference ConditionWithResultFields recursively, we have
 * to enumerate all the levels down which we want to traverse. For now, the
 * condition tree can only have two levels max (i.e. a Condition could just be
 * one LeafCondition, or it could be a ConditionSet that contains LeafConditions
 * - but not subsequent ConditionSet children). So we only traverse two levels.
 */

export const SAMPLE_RULE_EXECUTION_RESULT_FIELDS = gql`
  fragment SampleRuleExecutionResultFields on RuleExecutionResult {
    ts
    contentId
    itemTypeName
    itemTypeId
    userId
    userTypeId
    content
    environment
    signalResults {
      signalName
      integration
      subcategory
      score
    }
  }
`;

export const SAMPLE_RULE_EXECUTION_RESULT_CONDITION_RESULT_FIELDS = gql`
  ${LEAF_CONDITION_WITH_RESULT_FRAGMENT}
  fragment SampleRuleExecutionResultConditionResultFields on ConditionSetWithResult {
    conjunction
    conditions {
      ... on ConditionSetWithResult {
        conjunction
        conditions {
          ... on LeafConditionWithResult {
            ...LeafConditionWithResultFields
          }
        }
        result {
          outcome
          score
          matchedValue
        }
      }
      ... on LeafConditionWithResult {
        ...LeafConditionWithResultFields
      }
    }
    result {
      outcome
      score
      matchedValue
    }
  }
`;

gql`
  ${SAMPLE_RULE_EXECUTION_RESULT_FIELDS}
  ${SAMPLE_RULE_EXECUTION_RESULT_CONDITION_RESULT_FIELDS}
  query RuleInsightsTableAllSignals {
    myOrg {
      signals(customOnly: false) {
        id
        integration
        eligibleSubcategories {
          id
          label
        }
      }
    }
  }

  query RuleInsightsCurrentVersionSamples($id: ID!) {
    rule(id: $id) {
      ... on ContentRule {
        __typename
        name
        insights {
          samples: latestVersionSamples {
            ...SampleRuleExecutionResultFields
          }
        }
        itemTypes {
          ... on ItemTypeBase {
            id
            name
            baseFields {
              name
              type
            }
            derivedFields {
              name
              type
            }
          }
        }
      }
      ... on UserRule {
        __typename
        name
        insights {
          samples: latestVersionSamples {
            ...SampleRuleExecutionResultFields
          }
        }
      }
    }
  }

  query RuleInsightsPriorVersionSamples($id: ID!) {
    rule(id: $id) {
      ... on ContentRule {
        name
        insights {
          samples: priorVersionSamples {
            ...SampleRuleExecutionResultFields
          }
        }
        itemTypes {
          ... on ItemTypeBase {
            name
            id
            baseFields {
              name
              type
              container {
                keyScalarType
                valueScalarType
              }
            }
            derivedFields {
              name
              type
              container {
                keyScalarType
                valueScalarType
              }
            }
          }
        }
      }
      ... on UserRule {
        name
        insights {
          samples: priorVersionSamples {
            ...SampleRuleExecutionResultFields
          }
        }
      }
    }
  }

  query GetFullResultForRule($input: GetFullResultForItemInput!) {
    getFullRuleResultForItem(input: $input) {
      ... on RuleExecutionResult {
        ...SampleRuleExecutionResultFields
        result {
          ...SampleRuleExecutionResultConditionResultFields
        }
      }
      ... on NotFoundError {
        title
      }
    }
  }
`;

export default function RuleInsightsSamplesTable(props: { ruleId: string }) {
  const { ruleId } = props;
  const {
    loading: signalsLoading,
    error: signalsError,
    data: signalsData,
  } = useGQLRuleInsightsTableAllSignalsQuery();
  const { loading, error, data } = useGQLRuleInsightsCurrentVersionSamplesQuery(
    { variables: { id: ruleId } },
  );
  const [
    fetchPriorVersionSamples,
    {
      loading: priorRuleVersionLoading,
      error: priorRuleVersionError,
      data: priorRuleVersionData,
    },
  ] = useGQLRuleInsightsPriorVersionSamplesLazyQuery({
    variables: { id: ruleId },
  });

  const [lookback, setLookback] = useState<LookbackVersion>(
    LookbackVersion.LATEST,
  );

  function updateLookback(value: LookbackVersion) {
    setLookback(value);
    if (
      value === LookbackVersion.PRIOR &&
      !priorRuleVersionLoading &&
      !priorRuleVersionError &&
      !priorRuleVersionData
    ) {
      fetchPriorVersionSamples();
    }
  }

  const [detailViewData, setDetailViewData] = useState<DetailViewData>({
    visible: false,
    item: undefined,
  });
  const [videoPlayerUrl, setVideoPlayerUrl] = useState<string | null>(null);

  const allSignals = useMemo(() => {
    const signals = signalsData?.myOrg?.signals;
    if (signals == null) {
      return {};
    }

    return createSubcategoryIdToLabelMapping(signals);
  }, [signalsData?.myOrg?.signals]);

  /**
   * Add a signalsWithResults prop to every sample, which is just
   * an array of SignalWithResult objects corresponding to each
   * (signal, score) pair that'll be displayed in a new column
   */
  const queryResult = (() => {
    switch (lookback) {
      case LookbackVersion.LATEST:
        return data;
      case LookbackVersion.PRIOR:
        return priorRuleVersionData;
    }
  })();

  const samples = queryResult?.rule?.insights?.samples;

  /**
   * Gather the extra columns we need to add. These just correspond to
   * the unique names of the signals for which we are displaying scores.
   */
  const extraColumns = useMemo(() => {
    // If the GQL query is still loading, or if there are no
    // extra columns to add, return an empty array
    if (!samples?.find((it) => it.signalResults)) {
      return [];
    }

    const distinctSignalNames = uniq(
      samples.flatMap(
        (sample) =>
          sample.signalResults?.map((it) => getSignalName(it, allSignals)) ??
          [],
      ),
    );

    return distinctSignalNames.map((signalName) => ({
      header: signalName,
      accessorKey: signalName,
      meta: {
        filter: (props: ColumnProps) =>
          NumberRangeColumnFilter({
            columnProps: props,
            accessor: signalName,
            placeholder: '',
          }),
      },
      filterFn: 'range' as const,
      sortDescFirst: true,
      sortFn: stringSort,
    }));
  }, [allSignals, samples]);

  const dataValues = useMemo(
    () =>
      samples?.map((sample) => ({
        id: sample.contentId,
        itemTypeName: sample.itemTypeName,
        itemTypeId: sample.itemTypeId,
        userId: sample.userId,
        userTypeId: sample.userTypeId,
        content: sample.content,
        time: parseDatetimeToReadableStringInCurrentTimeZone(sample.ts),
        status:
          sample.environment === RuleEnvironment.LIVE ||
          sample.environment === RuleEnvironment.RETROACTION
            ? GQLRuleStatus.Live
            : GQLRuleStatus.Background,
        // Insert all the extra column values into the row
        ...(sample.signalResults
          ? Object.fromEntries(
              sample.signalResults.map((it) => [
                getSignalName(it, allSignals),
                it.score,
              ]),
            )
          : {}),
      })),
    [allSignals, samples],
  );

  const itemTypeObjs =
    data?.rule?.__typename === 'ContentRule' ? data?.rule?.itemTypes : [];
  const itemTypeFields = itemTypeObjs
    ? Object.fromEntries(
        itemTypeObjs.map((itemType) => [
          itemType.name,
          [...itemType.baseFields, ...itemType.derivedFields],
        ]),
      )
    : null;
  const columns = useMemo(() => {
    return [
      {
        header: 'Timestamp',
        accessorKey: 'time',
        meta: {
          filter: (props: ColumnProps) =>
            DateRangeColumnFilter({
              columnProps: props,
              accessor: 'date',
              placeholder: '',
            }),
        },
        filterFn: 'dateRange' as const,
        sortDescFirst: true,
        sortFn: stringSort,
      },
      {
        header: 'Status',
        accessorKey: 'status',
        meta: {
          filter: (props: ColumnProps) =>
            SelectColumnFilter({
              columnProps: props,
              accessor: 'status',
              placeholder: 'Live',
            }),
        },
        filterFn: 'includes' as const,
        sortFn: ruleStatusSort,
      },
      {
        header: 'Content',
        accessorKey: 'content',
        enableSorting: false,
      },
      {
        header: 'Item Type',
        accessorKey: 'itemTypeName',
        meta: {
          filter: (props: ColumnProps) =>
            SelectColumnFilter({
              columnProps: props,
              accessor: 'itemTypeName',
            }),
        },
        filterFn: 'includes' as const,
        sortFn: stringSort,
      },
      {
        header: 'ID',
        accessorKey: 'id', // accessor is the "key" in the data
        enableSorting: false,
      },
      {
        header: 'User ID',
        accessorKey: 'userId',
        enableSorting: false,
      },
      ...extraColumns,
    ];
  }, [extraColumns]);
  const tableData = useMemo(
    () =>
      (dataValues ?? []).flatMap((values) => {
        const parsedContent = JSON.parse(values.content);
        if (itemTypeFields == null) {
          return [];
        }
        const fields = itemTypeFields[values.itemTypeName];
        if (!fields || fields.length === 0) {
          return [];
        }
        const videoUrls = filterNullOrUndefined(
          fields
            .filter((field) => field.type === GQLFieldType.Video)
            .map((field) =>
              getStringFromContent(parsedContent[field.name], field),
            ),
        );
        const [formattedContent, content] = unzip2(
          fields
            .filter((field) => field.type !== 'ID')
            .map((field) => {
              const titledKey =
                field.name.charAt(0).toUpperCase() + field.name.slice(1);
              const val = getStringFromContent(
                parsedContent[field.name],
                field,
              );
              if (val == null) {
                return ['', <span key={titledKey} />];
              }
              return [
                titledKey + ': ' + val,
                <div key={titledKey}>
                  <span style={{ fontWeight: 'bold' }}>{titledKey}</span>:{' '}
                  {field.type === 'IMAGE' ? (
                    <a
                      href={val}
                      onClick={(event) => event.stopPropagation()}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <span className="mr-1 text-blue-500 cursor-pointer">
                        See Image
                      </span>
                      <LucideLink className="w-4 h-4" />
                    </a>
                  ) : (
                    val
                  )}
                </div>,
              ];
            }),
        );

        return [
          {
            id: (
              <CopyTextComponent
                value={values.id}
                displayValue={<div className="flex min-w-24">{values.id}</div>}
              />
            ),
            itemTypeName: <RoundedTag title={values.itemTypeName} />,
            userId: (
              <Link
                to={`/dashboard/manual_review/investigation?id=${values.userId}&typeId=${values.userTypeId}`}
                onClick={(event) => event.stopPropagation()}
                target="_blank"
              >
                {values.userId}
              </Link>
            ),
            content: (
              <CopyTextComponent
                value={formattedContent
                  .filter((it) => it.length > 0)
                  .join('\n')}
                displayValue={
                  <div className="flex flex-col items-start">{content}</div>
                }
                footerItems={videoUrls.map((videoUrl) => (
                  <RuleInsightsSamplesPlayVideoButton
                    key={videoUrl}
                    onClick={() => {
                      setVideoPlayerUrl(videoUrl);
                    }}
                  />
                ))}
              />
            ),
            time: <div className="flex min-w-[180px]">{values.time}</div>,
            status: (
              <div className="flex items-center">
                <RoundedTag
                  title={capitalize(values.status)}
                  status={values.status}
                />
              </div>
            ),
            values,
            ...Object.fromEntries(
              extraColumns.map((it) => [
                it.accessorKey,
                Object.entries(values).find(
                  ([key]) => key === it.accessorKey,
                )?.[1],
              ]),
            ),
          },
        ];
      }),
    [dataValues, itemTypeFields, extraColumns],
  );

  if (error || priorRuleVersionError || signalsError) {
    throw error ?? priorRuleVersionError ?? signalsError!;
  }

  const onSelectRow = (row: TableRow<(typeof tableData)[number]>) => {
    setDetailViewData({
      visible: true,
      item: (() => {
        const rowData = row.original.values;
        return {
          identifier: { id: rowData.id, typeId: rowData.itemTypeId },
          date: rowData.time,
        };
      })(),
    });
  };

  const ruleVersionDropdown = (
    <div className="flex items-center justify-end">
      <div className="flex items-center pr-2 text-base font-medium text-slate-500">
        Show Samples Matching:
      </div>
      <Select value={lookback} onChange={(value) => updateLookback(value)}>
        <Option value={LookbackVersion.LATEST}>
          Rule's Current Conditions
        </Option>
        <Option value={LookbackVersion.PRIOR}>Prior Rule Version</Option>
      </Select>
    </div>
  );

  const noSamples = (
    <RuleInsightsEmptyCard
      icon={<Database className="w-4 h-4" />}
      title="No Samples"
      subtitle="Your rule has not matched any content yet. As soon as it does, you'll see a sample of that content here."
    />
  );

  return (
    <div className="w-full text-start">
      <div className="flex items-center justify-between pb-4">
        <div className="flex flex-col">
          <div className="flex text-xl font-semibold">Samples</div>
          <div className="flex text-base text-slate-500">
            Below are examples of content submissions that were caught by this
            Rule.
          </div>
        </div>
        <div className="flex items-center justify-center">
          {ruleVersionDropdown}
          {samples?.length ? (
            <button
              type="button"
              className="ml-4 flex items-center text-[#1890ff]"
              onClick={() =>
                downloadRuleSamplesCsv(data?.rule?.name, dataValues ?? [])
              }
            >
              <Download className="w-4 h-4 mr-2" />
              Download CSV
            </button>
          ) : null}
        </div>
      </div>
      {loading || priorRuleVersionLoading || signalsLoading ? (
        <ComponentLoading />
      ) : tableData?.length === 0 ? (
        noSamples
      ) : (
        <div className="flex w-full">
          <div className="w-full rounded-[5px] border-solid border-0 border-b border-[#f0f0f0] max-h-[1500px] overflow-scroll scrollbar-hide">
            <Table
              columns={columns}
              data={tableData}
              onSelectRow={onSelectRow}
              containerClassName="w-full"
            />
          </div>
          {detailViewData.visible && detailViewData.item && (
            <RuleInsightsSampleDetailView
              ruleId={ruleId}
              onClose={() =>
                setDetailViewData({
                  visible: false,
                  item: undefined,
                })
              }
              lookback={lookback}
              itemIdentifier={detailViewData.item.identifier}
              itemSubmissionDate={detailViewData.item.date}
            />
          )}
          {videoPlayerUrl ? (
            <RuleInsightsSamplesVideoModal
              videoURL={videoPlayerUrl}
              onClose={() => {
                setVideoPlayerUrl(null);
              }}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * This function attempts to parse the JSON of the sample execution data and infers
 * typing from the field type.
 *
 * TODO: When there are content types that utilize Arrays and Maps, grab the
 * type from the container field and display it in a more suitable way.
 */
export function getStringFromContent(
  content: any,
  field: GQLField,
): string | null {
  if (!content) {
    return null;
  }
  switch (field.type) {
    case GQLFieldType.Boolean:
    case GQLFieldType.Geohash:
    case GQLFieldType.Id:
    case GQLFieldType.Number:
    case GQLFieldType.UserId:
    case GQLFieldType.String:
    case GQLFieldType.Url:
    case GQLFieldType.Array:
    case GQLFieldType.Map:
    case GQLFieldType.PolicyId:
    case GQLFieldType.IpAddress:
    case GQLFieldType.EmailAddress:
      return content.toString();
    case GQLFieldType.Image:
    case GQLFieldType.Video:
    case GQLFieldType.Media:
      return typeof content === 'object' ? content.url : null;
    case GQLFieldType.Datetime:
      return parseDatetimeToReadableStringInCurrentTimeZone(content);
    case GQLFieldType.Audio:
    case GQLFieldType.RelatedItem:
      // TODO: Fill this in
      return null;
  }
}

export function getSignalName(
  signal: SignalWithResult,
  allSignals: {
    [key: string]: string;
  },
) {
  return signal.subcategory
    ? `${signal.signalName} - ${
        allSignals[`${signal.integration}:${signal.subcategory}`]
      }`
    : signal.signalName;
}
