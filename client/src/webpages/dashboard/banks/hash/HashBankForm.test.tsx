import {
  GQLCreateHashBankDocument,
  GQLExchangeApisDocument,
  GQLHashBankPrivacyEnabledDocument,
  GQLPermissionsDocument,
  GQLUserPermission,
} from '@/graphql/generated';
import { MockedProvider, MockedResponse } from '@apollo/client/testing';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';

import HashBankForm from './HashBankForm';

const createdBank = {
  __typename: 'HashBank',
  id: '1',
  name: 'Private Bank',
  description: '',
  hma_name: 'COOP_ORG_PRIVATE_BANK',
  enabled_ratio: 1,
  org_id: 'org-1',
  is_private: true,
};

function renderForm(
  privacyEnabled: boolean,
  extraMocks: MockedResponse[] = [],
  privacyResult = vi.fn(() => ({
    data: { hashBankPrivacyEnabled: privacyEnabled },
  })),
) {
  const mocks: MockedResponse[] = [
    {
      request: { query: GQLPermissionsDocument },
      result: {
        data: {
          me: {
            __typename: 'User',
            permissions: [GQLUserPermission.MutateLiveRules],
          },
        },
      },
    },
    {
      request: { query: GQLExchangeApisDocument },
      result: { data: { exchangeApis: [] } },
    },
    {
      request: { query: GQLHashBankPrivacyEnabledDocument },
      result: privacyResult,
    },
    ...extraMocks,
  ];
  return render(
    <MockedProvider mocks={mocks}>
      <HelmetProvider>
        <MemoryRouter>
          <HashBankForm />
        </MemoryRouter>
      </HelmetProvider>
    </MockedProvider>,
  );
}

describe('HashBankForm', () => {
  it('creates a private bank when the switch is on', async () => {
    renderForm(true, [
      {
        // Only matches a create call that asks for a private bank.
        request: {
          query: GQLCreateHashBankDocument,
          variables: {
            input: {
              name: 'Private Bank',
              description: '',
              enabled_ratio: 1,
              is_private: true,
            },
          },
        },
        result: {
          data: {
            createHashBank: {
              __typename: 'MutateHashBankSuccessResponse',
              data: createdBank,
              warning: null,
            },
          },
        },
      },
    ]);

    fireEvent.click(
      await screen.findByRole('switch', { name: 'Private bank' }),
    );
    fireEvent.change(screen.getAllByRole('textbox')[0], {
      target: { value: 'Private Bank' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Hash Bank' }));

    expect(await screen.findByText('Hash Bank Created')).toBeInTheDocument();
  });

  it('offers no private option where the deployment has privacy off', async () => {
    const privacyResult = vi.fn(() => ({
      data: { hashBankPrivacyEnabled: false },
    }));
    renderForm(false, [], privacyResult);

    // Let the answer to the privacy query reach the form before checking.
    await waitFor(() => expect(privacyResult).toHaveBeenCalled());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(screen.getByText('Exchange Connection')).toBeInTheDocument();
    expect(screen.queryByText('Private Bank')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});
