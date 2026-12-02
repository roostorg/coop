import { MockedProvider } from '@apollo/client/testing';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  GQLConditionOutcome,
  GQLMatchingBankNamesDocument,
  GQLSignalType,
} from '../../../../../../graphql/generated';
import { LeafConditionWithResult } from '../../../types';
import RuleInsightsSampleDetailMatchingValues from './RuleInsightsSampleDetailMatchingValues';

const BANK_NAMES = {
  request: { query: GQLMatchingBankNamesDocument },
  result: {
    data: {
      myOrg: {
        __typename: 'Org',
        banks: {
          __typename: 'MatchingBanks',
          textBanks: [],
          locationBanks: [],
          hashBanks: [{ __typename: 'HashBank', id: '1', name: 'Video Bank' }],
        },
      },
    },
  },
};

const DETAILS = JSON.stringify({
  matchedBanks: ['Video Bank'],
  bestMatch: {
    bank: 'Video Bank',
    item: { type: 'video' },
    matchedFrames: 2,
    frames: [
      { at: 3.3, bankedAt: 72, distance: 0.031 },
      { at: 5, bankedAt: 74, distance: 0.03 },
    ],
  },
});

function condition(
  signalType: GQLSignalType,
  result: { outcome?: GQLConditionOutcome; matchedValue?: string } | null,
) {
  return {
    __typename: 'LeafConditionWithResult',
    matchingValues: { __typename: 'MatchingValues', imageBankIds: ['1'] },
    signal: { type: signalType, name: 'Video similarity (CLIP)' },
    result: result && { __typename: 'ConditionResult', ...result },
  } as unknown as LeafConditionWithResult;
}

function renderCondition(value: LeafConditionWithResult) {
  return render(
    <MockedProvider mocks={[BANK_NAMES]}>
      <RuleInsightsSampleDetailMatchingValues condition={value} />
    </MockedProvider>,
  );
}

describe('RuleInsightsSampleDetailMatchingValues for VIDEO_CLIP_MATCH', () => {
  it('shows where in both videos the best match was found', async () => {
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: DETAILS,
      }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(
      screen.getByText('2 frames matched a video in Video Bank'),
    ).toBeTruthy();
    expect(
      screen.getByText('0:03 matches 1:12 of the banked video'),
    ).toBeTruthy();
    expect(
      screen.getByText('0:05 matches 1:14 of the banked video'),
    ).toBeTruthy();
  });

  it('falls back to the plain value when the details cannot be read', async () => {
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: 'not json',
      }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.queryByText(/frames matched/)).toBeNull();
  });

  it('falls back when there is no outcome yet', async () => {
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, { matchedValue: DETAILS }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.queryByText(/frames matched/)).toBeNull();
  });

  it('leaves other image-bank signals as they were', async () => {
    renderCondition(
      condition(GQLSignalType.ImageClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: DETAILS,
      }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.queryByText(/frames matched/)).toBeNull();
  });
});
