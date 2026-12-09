import { MockedProvider } from '@apollo/client/testing';
import { fireEvent, render, screen } from '@testing-library/react';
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
    item: { type: 'video', fileName: 'known.mp4', bankItemId: 42 },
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
  it('shows the best-matching banked video and where it matched', async () => {
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: DETAILS,
      }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.getByText('Best match')).toBeTruthy();
    expect(screen.getByText('known.mp4')).toBeTruthy();
    expect(screen.getByText('Video Bank · 2 matching frames')).toBeTruthy();
    const rows = screen.getAllByRole('row').map((row) => row.textContent);
    expect(rows).toEqual(['SubmittedBanked', '0:031:12', '0:051:14']);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows three matched times, and the rest on request', async () => {
    const frames = [1, 2, 3, 4, 5].map((at) => ({
      at,
      bankedAt: at + 60,
      distance: 0.03,
    }));
    const details = JSON.parse(DETAILS) as { bestMatch: object };
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: JSON.stringify({
          ...details,
          bestMatch: { ...details.bestMatch, matchedFrames: 5, frames },
        }),
      }),
    );
    const button = await screen.findByRole('button', { name: 'Show 2 more' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('row')).toHaveLength(1 + 3);
    fireEvent.click(button);
    expect(screen.getAllByRole('row')).toHaveLength(1 + 5);
    expect(button.textContent).toBe('Show fewer');
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('falls back to the plain value when the details cannot be read', async () => {
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: 'not json',
      }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.queryByText('Best match')).toBeNull();
  });

  it('falls back when there is no outcome yet', async () => {
    renderCondition(
      condition(GQLSignalType.VideoClipMatch, { matchedValue: DETAILS }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.queryByText('Best match')).toBeNull();
  });

  it('leaves other image-bank signals as they were', async () => {
    renderCondition(
      condition(GQLSignalType.ImageClipMatch, {
        outcome: GQLConditionOutcome.Passed,
        matchedValue: DETAILS,
      }),
    );
    expect(await screen.findByText('Video Bank')).toBeTruthy();
    expect(screen.queryByText('Best match')).toBeNull();
  });
});
