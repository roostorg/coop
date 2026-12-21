import { TooltipProvider } from '@/coop-ui/Tooltip';
import {
  GQLManualReviewQueueDocument,
  GQLQueueFormDataDocument,
  GQLUserPermission,
} from '@/graphql/generated';
import { MockedProvider } from '@apollo/client/testing';
import { fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router';

import ManualReviewQueueForm from './ManualReviewQueueForm';

it('prevents assigning roles with automatic queue access without disabling other roles', async () => {
  render(
    <HelmetProvider>
      <TooltipProvider>
        <MockedProvider
          mocks={[
            {
              request: { query: GQLQueueFormDataDocument },
              result: {
                data: {
                  rolesForOrg: [
                    {
                      id: 'manager-role',
                      displayName: 'Renamed queue manager',
                      permissions: [GQLUserPermission.EditMrtQueues],
                    },
                    {
                      id: 'reviewer-role',
                      displayName: 'Admin',
                      permissions: [GQLUserPermission.ViewMrt],
                    },
                  ],
                  myOrg: {
                    hasAppealsEnabled: false,
                    hasPartialItemsEndpoint: false,
                    users: [],
                    actions: [],
                    usersWhoCanReviewEveryQueue: [],
                  },
                },
              },
            },
          ]}
        >
          <MemoryRouter>
            <ManualReviewQueueForm />
          </MemoryRouter>
        </MockedProvider>
      </TooltipProvider>
    </HelmetProvider>,
  );

  await screen.findByText('Manage Access');
  fireEvent.mouseDown(screen.getAllByRole('combobox')[0]);

  fireEvent.click(await screen.findByText('Renamed queue manager'));
  expect(screen.getAllByText('Renamed queue manager')).toHaveLength(1);

  fireEvent.click(screen.getByText('Admin'));
  expect(screen.getAllByText('Admin')).toHaveLength(2);
});

it('requires confirmation to remove a selected role from an existing queue', async () => {
  render(
    <HelmetProvider>
      <TooltipProvider>
        <MockedProvider
          mocks={[
            {
              request: { query: GQLQueueFormDataDocument },
              result: {
                data: {
                  rolesForOrg: [
                    {
                      id: 'r',
                      displayName: 'Reviewers',
                      permissions: [GQLUserPermission.ViewMrt],
                    },
                  ],
                  myOrg: {
                    hasAppealsEnabled: false,
                    hasPartialItemsEndpoint: false,
                    users: [],
                    actions: [],
                    usersWhoCanReviewEveryQueue: [],
                  },
                },
              },
            },
            {
              request: {
                query: GQLManualReviewQueueDocument,
                variables: { id: 'q' },
              },
              result: {
                data: {
                  manualReviewQueue: {
                    __typename: 'ManualReviewQueue',
                    id: 'q',
                    name: 'Reports',
                    description: null,
                    explicitlyAssignedReviewers: [],
                    assignedRoleIds: ['r'],
                    hiddenActionIds: [],
                    isAppealsQueue: false,
                    autoCloseJobs: false,
                    jobSortType: 'FIFO',
                    clearReportsDisposition: null,
                    clearReportsScope: 'CURRENT_QUEUE',
                    clearReportsTriggerActionIds: [],
                  },
                },
              },
            },
          ]}
        >
          <MemoryRouter initialEntries={['/q']}>
            <Routes>
              <Route path="/:id" element={<ManualReviewQueueForm />} />
            </Routes>
          </MemoryRouter>
        </MockedProvider>
      </TooltipProvider>
    </HelmetProvider>,
  );
  await screen.findByText('Reviewers');
  const selector = screen.getAllByRole('combobox')[0];
  fireEvent.keyDown(selector, { key: 'Backspace', which: 8, keyCode: 8 });
  fireEvent.click(screen.getByText('Save Changes'));
  expect(await screen.findByText('Remove queue access?')).toBeInTheDocument();
  expect(screen.getByText('Remove and Save')).toBeInTheDocument();
});
