import { MockedProvider } from '@apollo/client/testing';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';

import {
  GQLDashboardOrgDocument,
  GQLUserPermission,
} from '../../graphql/generated';
import { DashboardRoot } from './Dashboard';

const P = GQLUserPermission;

function renderRoot(permissions: GQLUserPermission[]) {
  render(
    <MockedProvider
      mocks={[
        {
          request: { query: GQLDashboardOrgDocument },
          result: {
            data: {
              myOrg: {
                __typename: 'Org',
                id: 'org',
                name: 'Org',
                hasReportingRulesEnabled: false,
                hasNCMECReportingEnabled: false,
                hasAppealsEnabled: false,
              },
              me: {
                __typename: 'User',
                id: 'user',
                permissions,
                email: 'user@example.com',
              },
            },
          },
        },
      ]}
    >
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/dashboard" element={<DashboardRoot />} />
          <Route path="/dashboard/overview" element={<div>Overview</div>} />
          <Route
            path="/dashboard/manual_review/queues"
            element={<div>Queues</div>}
          />
          <Route
            path="/dashboard/rules/proactive"
            element={<div>Proactive Rules</div>}
          />
          <Route path="/dashboard/account" element={<div>Account</div>} />
        </Routes>
      </MemoryRouter>
    </MockedProvider>,
  );
}

describe('DashboardRoot', () => {
  it('opens Overview for roles that see review data', async () => {
    renderRoot([P.ViewMrt, P.ViewMrtData, P.ViewRulesDashboard]);
    expect(await screen.findByText('Overview')).toBeInTheDocument();
  });

  it('opens the Queues for reviewers without review data', async () => {
    renderRoot([P.ViewMrt]);
    expect(await screen.findByText('Queues')).toBeInTheDocument();
  });

  it('opens the Queues for a role that edits queues without Review Console access', async () => {
    renderRoot([P.EditMrtQueues, P.ViewRulesDashboard]);
    expect(await screen.findByText('Queues')).toBeInTheDocument();
  });

  it('opens Proactive Rules for rule roles without review access', async () => {
    renderRoot([
      P.MutateNonLiveRules,
      P.RunBacktest,
      P.ViewInsights,
      P.ViewInvestigation,
      P.ViewRulesDashboard,
    ]);
    expect(await screen.findByText('Proactive Rules')).toBeInTheDocument();
  });

  it('opens Account for a role with none of those pages', async () => {
    renderRoot([P.ManagePolicies]);
    expect(await screen.findByText('Account')).toBeInTheDocument();
  });
});
