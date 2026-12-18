import {
  GQLHashBanksDocument,
  GQLHmaConfigurationDocument,
  GQLPermissionsDocument,
  GQLTextBanksDocument,
  GQLUserPermission,
} from '@/graphql/generated';
import { MockedProvider } from '@apollo/client/testing';
import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router';

import HashBankForm from './hash/HashBankForm';
import MatchingBanksDashboard from './MatchingBanksDashboard';

const banksPath = '/dashboard/rules/banks';

function renderBanks(path: string, isHmaConfigured: boolean) {
  const me = { permissions: [GQLUserPermission.MutateLiveRules] };
  render(
    <MockedProvider
      mocks={[
        {
          request: { query: GQLHmaConfigurationDocument },
          result: { data: { isHmaConfigured } },
        },
        {
          request: { query: GQLPermissionsDocument },
          result: { data: { me } },
        },
        {
          request: { query: GQLTextBanksDocument },
          result: { data: { myOrg: { banks: { textBanks: [] } }, me } },
        },
        {
          request: { query: GQLHashBanksDocument },
          result: { data: { hashBanks: [] } },
        },
      ]}
    >
      <HelmetProvider>
        <MemoryRouter initialEntries={[banksPath + path]}>
          <Routes>
            <Route path={banksPath} element={<MatchingBanksDashboard />} />
            <Route
              path={banksPath + '/form/hash/:id?'}
              element={<HashBankForm />}
            />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </MockedProvider>,
  );
}

it.each(['?kind=HASH', '/form/hash', '/form/hash/1'])(
  'shows text banks for %s when HMA is unconfigured',
  async (path) => {
    renderBanks(path, false);
    expect(
      await screen.findByRole('link', { name: 'Create Text Bank' }),
    ).toHaveAttribute('href', banksPath + '/form/text');
    expect(screen.getByRole('tab', { name: 'Location Banks' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'Hash Banks' })).toBeNull();
  },
);

it('opens the requested hash tab on a configured deployment with no banks yet', async () => {
  renderBanks('?kind=HASH', true);
  expect(await screen.findByRole('tab', { name: 'Hash Banks' })).toBeVisible();
  expect(
    await screen.findByRole('link', { name: 'Create Hash Bank' }),
  ).toHaveAttribute('href', banksPath + '/form/hash');
});
