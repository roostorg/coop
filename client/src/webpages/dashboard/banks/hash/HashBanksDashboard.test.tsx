import { MockedProvider } from '@apollo/client/testing';
import { fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';

import {
  GQLHashBanksDocument,
  GQLPermissionsDocument,
  GQLUserPermission,
} from '../../../../graphql/generated';
import HashBanksDashboard from './HashBanksDashboard';

function renderEmptyDashboard(permissions: GQLUserPermission[]) {
  render(
    <MockedProvider
      mocks={[
        {
          request: { query: GQLHashBanksDocument },
          result: { data: { hashBanks: [] } },
        },
        {
          request: { query: GQLPermissionsDocument },
          result: { data: { me: { __typename: 'User', permissions } } },
        },
      ]}
    >
      <HelmetProvider>
        <MemoryRouter>
          <HashBanksDashboard />
        </MemoryRouter>
      </HelmetProvider>
    </MockedProvider>,
  );
}

describe('HashBanksDashboard empty state', () => {
  it('disables Create Hash Banks without permission to create live rules', async () => {
    renderEmptyDashboard([GQLUserPermission.MutateNonLiveRules]);

    const button = await screen.findByRole('button', {
      name: 'Create Hash Banks',
    });
    expect(button).toBeDisabled();
    expect(button.closest('a')).toBeNull();

    fireEvent.mouseEnter(button.parentElement!);
    expect(
      await screen.findByText(/^To create Hash Banks, ask/),
    ).toBeInTheDocument();
  });

  it('links Create Hash Banks to the form with permission to create live rules', async () => {
    renderEmptyDashboard([GQLUserPermission.MutateLiveRules]);

    await screen.findByRole('link');
    const button = screen.getByRole('button', { name: 'Create Hash Banks' });
    expect(button).toBeEnabled();
    expect(button.closest('a')).toHaveAttribute('href', '/form/hash');
  });
});
