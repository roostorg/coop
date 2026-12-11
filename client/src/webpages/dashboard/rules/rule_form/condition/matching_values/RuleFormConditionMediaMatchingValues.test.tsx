import { GQLHashBanksDocument } from '@/graphql/generated';
import { MockedProvider } from '@apollo/client/testing';
import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';

import RuleFormConditionMediaMatchingValues from './RuleFormConditionMediaMatchingValues';

const bank = (id: string, name: string, isPrivate: boolean) => ({
  __typename: 'HashBank',
  id,
  name,
  description: null,
  hma_name: name.toUpperCase(),
  enabled_ratio: 1,
  org_id: 'org-1',
  is_private: isPrivate,
});

describe('RuleFormConditionMediaMatchingValues', () => {
  // antd's multiple-select measures the screen, which jsdom does not provide.
  beforeAll(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  it('marks private banks in the bank picker', async () => {
    render(
      <MockedProvider
        mocks={[
          {
            request: { query: GQLHashBanksDocument },
            result: {
              data: {
                hashBanks: [
                  bank('1', 'Plain Bank', false),
                  bank('2', 'Secret Bank', true),
                ],
              },
            },
          },
        ]}
      >
        <RuleFormConditionMediaMatchingValues
          condition={{}}
          location={{ conditionIndex: 0, conditionSetIndex: 0 }}
          onUpdateMatchingValues={() => {}}
        />
      </MockedProvider>,
    );

    fireEvent.mouseDown(await screen.findByRole('combobox'));

    const privateOption = await screen.findByText('Secret Bank');
    expect(privateOption.closest('.ant-select-item')).toHaveTextContent(
      'Secret Bank(private)',
    );
    expect(
      screen.getByText('Plain Bank').closest('.ant-select-item'),
    ).not.toHaveTextContent('(private)');
  });
});
