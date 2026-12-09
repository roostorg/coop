import { gql } from '@apollo/client';
import { useState } from 'react';

import ComponentLoading from '../../../../../../components/common/ComponentLoading';

import {
  GQLConditionOutcome,
  GQLSignalType,
  useGQLMatchingBankNamesQuery,
} from '../../../../../../graphql/generated';
import { getLocationDisplayName } from '../../../../../../models/locationBank';
import { receivesRegexInput } from '../../../../../../models/signal';
import {
  getMatchingValuesType,
  LeafConditionWithResult,
  MatchingValueType,
} from '../../../types';
import RuleInsightsSampleDisabledTextTokenInput from '../RuleInsightsSampleDisabledTextTokenInput';
import { coloredText, staticValue } from './RuleInsightsSampleDetailView';
import {
  bankedName,
  matchedFrameRows,
  parseVideoMatchDetails,
  type VideoMatchDetails,
} from './videoMatchDetails';

// Matched times shown before "Show more".
const VISIBLE_ROWS = 3;

/** The selected banks, then the best-matching banked video and where it matched. */
function VideoMatchValue(props: {
  bankNames: string;
  outcome: GQLConditionOutcome;
  details: VideoMatchDetails;
}) {
  const { bankNames, outcome, details } = props;
  const [expanded, setExpanded] = useState(false);
  const { bank, item, matchedFrames } = details.bestMatch;
  const rows = matchedFrameRows(details);
  const shown = expanded ? rows : rows.slice(0, VISIBLE_ROWS);
  const hasBankedTimes = rows.some((row) => row.banked !== undefined);

  return (
    <div className="flex flex-col items-center px-2 text-center">
      <div className="p-2 mx-2 mb-1 bg-white rounded-lg whitespace-nowrap">
        {bankNames}
      </div>
      <div className="text-xs text-zinc-500">Best match</div>
      <div>{coloredText(outcome, bankedName(item))}</div>
      <div className="text-xs text-zinc-500">
        {bank} · {matchedFrames} matching frame{matchedFrames === 1 ? '' : 's'}
      </div>
      <table className="mt-1 text-sm text-zinc-700">
        <thead>
          <tr className="text-xs text-zinc-500">
            <th className="px-2 font-normal">Submitted</th>
            {hasBankedTimes && <th className="px-2 font-normal">Banked</th>}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, index) => (
            <tr key={index}>
              <td className="px-2">{row.submitted}</td>
              {hasBankedTimes && <td className="px-2">{row.banked ?? ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > VISIBLE_ROWS && (
        <button
          type="button"
          className="mt-1 text-xs bg-transparent border-none cursor-pointer text-primary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show fewer' : `Show ${rows.length - VISIBLE_ROWS} more`}
        </button>
      )}
    </div>
  );
}

export default function RuleInsightsSampleDetailMatchingValues(props: {
  condition: LeafConditionWithResult;
}) {
  const { condition } = props;
  const { matchingValues, result } = condition;
  const type = matchingValues
    ? getMatchingValuesType(matchingValues)
    : undefined;

  gql`
    query MatchingBankNames {
      myOrg {
        banks {
          textBanks {
            id
            name
          }
          locationBanks {
            id
            name
          }
          hashBanks {
            id
            name
          }
        }
      }
    }
  `;

  const { loading, error, data } = useGQLMatchingBankNamesQuery({
    skip:
      !type ||
      ![
        MatchingValueType.TEXT_BANK,
        MatchingValueType.LOCATION_BANK,
        MatchingValueType.IMAGE_BANK,
      ].includes(type),
  });
  const { textBanks, locationBanks, hashBanks } = data?.myOrg?.banks ?? {};

  if (!matchingValues || !type || error) {
    return null;
  }
  if (loading) {
    return <ComponentLoading />;
  }

  const renderMatchingValuesStringsInput = (
    strings: readonly string[],
    outcome: GQLConditionOutcome | undefined,
    matchedString: string | undefined,
    isRegexCondition: boolean,
  ) => {
    if (!outcome || !matchedString) {
      return (
        <RuleInsightsSampleDisabledTextTokenInput
          uniqueKey={strings.join('_')}
          tokens={strings}
        />
      );
    }
    const matchedStringText = coloredText(outcome, matchedString);
    return (
      <div className="flex flex-col justify-start">
        {/* This is a hidden component used to ensure the component is vertically centered */}
        <div className="hidden">
          Matched {isRegexCondition ? 'regex' : 'string'}: {matchedStringText}
        </div>
        <RuleInsightsSampleDisabledTextTokenInput
          uniqueKey={strings.join('_')}
          tokens={strings}
        />
        <div className="mx-2 font-bold text-center">
          Matched {isRegexCondition ? 'regex' : 'string'}: {matchedStringText}
        </div>
      </div>
    );
  };

  switch (type) {
    case MatchingValueType.STRING:
      return renderMatchingValuesStringsInput(
        matchingValues.strings!,
        result?.outcome,
        result?.matchedValue ?? undefined,
        Boolean(
          condition.signal?.type && receivesRegexInput(condition.signal.type),
        ),
      );
    case MatchingValueType.LOCATION:
      return renderMatchingValuesStringsInput(
        matchingValues.locations!.map(getLocationDisplayName),
        result?.outcome,
        result?.matchedValue ?? undefined,
        false,
      );
    case MatchingValueType.TEXT_BANK:
      return staticValue({
        text: matchingValues
          .textBankIds!.map((id) => textBanks?.find((it) => it.id === id)?.name)
          .join(', '),
        outcome: condition.result?.outcome,
        matchedValue: condition.result?.matchedValue,
      });
    case MatchingValueType.LOCATION_BANK:
      return staticValue({
        text: matchingValues
          .locationBankIds!.map(
            (id) => locationBanks?.find((it) => it.id === id)?.name,
          )
          .join(', '),
        outcome: condition.result?.outcome,
        matchedValue: condition.result?.matchedValue,
      });
    case MatchingValueType.IMAGE_BANK: {
      const bankNames = matchingValues
        .imageBankIds!.map((id) => hashBanks?.find((it) => it.id === id)?.name)
        .join(', ');
      const videoDetails =
        condition.signal?.type === GQLSignalType.VideoClipMatch
          ? parseVideoMatchDetails(condition.result?.matchedValue)
          : undefined;
      if (videoDetails && condition.result?.outcome) {
        return (
          <VideoMatchValue
            bankNames={bankNames}
            outcome={condition.result.outcome}
            details={videoDetails}
          />
        );
      }
      return staticValue({
        text: bankNames,
        outcome: condition.result?.outcome,
        matchedValue: condition.result?.matchedValue,
      });
    }
  }
}
