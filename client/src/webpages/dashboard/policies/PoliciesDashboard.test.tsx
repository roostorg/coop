import { GQLPoliciesWithModelsDocument } from '@/graphql/generated';
import { MockedProvider } from '@apollo/client/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';

import PoliciesDashboard from './PoliciesDashboard';

function renderPolicies() {
  const policies = [
    {
      name: 'Advertising',
      policyText: '<p>Check discount <strong>codes</strong> &amp; offers.</p>',
    },
    {
      name: 'Promotions',
      enforcementGuidelines: '<p>Check discount codes &amp; offers.</p>',
    },
    { name: 'Discount codes & offers', parentId: 'id-Commerce' },
    { name: 'Commerce' },
    {
      name: 'Unrelated',
      policyText: `
        <div hidden><span>archived wording</span></div>
        <p inert>archived wording</p>
        <p style="display: none !important">archived wording</p>
        <div style="visibility: hidden">
          archived wording
          <span style="visibility: visible">restored wording</span>
        </div>
      `,
      enforcementGuidelines: '<span aria-hidden="true">visible wording</span>',
    },
  ].map((policy) => ({
    __typename: 'Policy',
    id: `id-${policy.name}`,
    parentId: null,
    policyText: null,
    enforcementGuidelines: null,
    policyType: null,
    userStrikeCount: null,
    applyUserStrikeCountConfigToChildren: null,
    ...policy,
  }));

  render(
    <MockedProvider
      mocks={[
        {
          request: { query: GQLPoliciesWithModelsDocument },
          result: {
            data: {
              myOrg: { __typename: 'Org', policies },
              me: { __typename: 'User', permissions: [] },
            },
          },
        },
      ]}
    >
      <HelmetProvider>
        <MemoryRouter>
          <PoliciesDashboard />
        </MemoryRouter>
      </HelmetProvider>
    </MockedProvider>,
  );
}

it('finds visible text in policy definitions and enforcement guidelines', async () => {
  renderPolicies();
  const search = await screen.findByRole('textbox');
  await userEvent.type(search, 'DISCOUNT codes & offers');

  expect(screen.getByText('Advertising')).toBeVisible();
  expect(screen.getByText('Promotions')).toBeVisible();
  expect(screen.queryByText('Unrelated')).toBeNull();
});

it('skips hidden policy text and keeps visually exposed text searchable', async () => {
  renderPolicies();
  const search = await screen.findByRole('textbox');
  await userEvent.type(search, 'archived wording');
  expect(screen.queryByText('Unrelated')).toBeNull();

  for (const text of ['restored wording', 'visible wording']) {
    userEvent.clear(search);
    await userEvent.type(search, text);
    expect(screen.getByText('Unrelated')).toBeVisible();
  }
});

it('puts a branch with a matching title before text-only matches and restores the tree when cleared', async () => {
  renderPolicies();
  const search = await screen.findByRole('textbox');
  const names = () =>
    screen
      .getAllByText(
        /^(Commerce|Discount codes & offers|Advertising|Promotions|Unrelated)$/,
      )
      .map((element) => element.textContent);

  await userEvent.type(search, 'discount');
  expect(names()).toEqual([
    'Commerce',
    'Discount codes & offers',
    'Advertising',
    'Promotions',
  ]);

  userEvent.clear(search);
  expect(names()).toEqual([
    'Advertising',
    'Promotions',
    'Commerce',
    'Unrelated',
  ]);
});
