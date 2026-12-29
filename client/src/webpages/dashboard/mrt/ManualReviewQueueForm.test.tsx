import { TooltipProvider } from '@/coop-ui/Tooltip';
import {
  GQLManualReviewQueueDocument,
  GQLQueueFormDataDocument,
  GQLUpdateManualReviewQueueDocument,
  GQLUserPermission,
  type GQLUpdateManualReviewQueueInput,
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

const NO_ACCESS_CHANGES = {
  addAccess: { userIds: [], roleIds: [] },
  removeAccess: { userIds: [], roleIds: [] },
};

function renderExistingQueue(reviewerIds = ['u']) {
  const onUpdate = vi.fn<(input: GQLUpdateManualReviewQueueInput) => object>(
    () => ({
      data: {
        updateManualReviewQueue: {
          __typename: 'MutateManualReviewQueueSuccessResponse' as const,
          data: {
            __typename: 'ManualReviewQueue' as const,
            id: 'q',
            name: 'Reports',
            description: null,
          },
        },
      },
    }),
  );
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
                    {
                      id: 'r2',
                      displayName: 'Escalations',
                      permissions: [GQLUserPermission.ViewMrt],
                    },
                  ],
                  myOrg: {
                    hasAppealsEnabled: false,
                    hasPartialItemsEndpoint: false,
                    users: [
                      {
                        id: 'admin',
                        firstName: 'Global',
                        lastName: 'Admin',
                        role: 'ADMIN',
                      },
                      {
                        id: 'u',
                        firstName: 'Direct',
                        lastName: 'Reviewer',
                        role: 'MODERATOR',
                      },
                      {
                        id: 'u2',
                        firstName: 'Another',
                        lastName: 'Moderator',
                        role: 'MODERATOR',
                      },
                      {
                        id: 'z',
                        firstName: 'Zoe',
                        lastName: 'Reviewer',
                        role: 'MODERATOR',
                      },
                    ],
                    actions: [],
                    usersWhoCanReviewEveryQueue: [{ id: 'admin' }],
                  },
                },
              },
            },
            {
              request: {
                query: GQLManualReviewQueueDocument,
                variables: { id: 'q' },
              },
              maxUsageCount: Number.POSITIVE_INFINITY,
              result: {
                data: {
                  manualReviewQueue: {
                    __typename: 'ManualReviewQueue',
                    id: 'q',
                    name: 'Reports',
                    description: null,
                    explicitlyAssignedReviewers: reviewerIds.map((id) => ({
                      id,
                    })),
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
            {
              request: { query: GQLUpdateManualReviewQueueDocument },
              // Apollo Client 3 has no other way to match any variables.
              // eslint-disable-next-line @typescript-eslint/no-deprecated
              variableMatcher: () => true,
              result: ({ input }) => onUpdate(input),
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
  return onUpdate;
}

it('sends no access changes when only the description is edited', async () => {
  const onUpdate = renderExistingQueue();
  await screen.findByText('Direct Reviewer');

  // The name and description inputs have no accessible labels.
  fireEvent.change(screen.getAllByRole('textbox')[1], {
    target: { value: 'Updated' },
  });
  fireEvent.click(screen.getByText('Save Changes'));

  expect(await screen.findByText('Changes Saved')).toBeInTheDocument();
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ ...NO_ACCESS_CHANGES, description: 'Updated' }),
  );
});

it('sends only the added role and reviewer when they are added', async () => {
  const onUpdate = renderExistingQueue();
  await screen.findByText('Direct Reviewer');

  fireEvent.mouseDown(screen.getAllByRole('combobox')[0]);
  fireEvent.click(await screen.findByText('Escalations'));
  fireEvent.click(await screen.findByText('Another Moderator'));
  fireEvent.click(screen.getByText('Save Changes'));

  expect(await screen.findByText('Changes Saved')).toBeInTheDocument();
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      ...NO_ACCESS_CHANGES,
      addAccess: { userIds: ['u2'], roleIds: ['r2'] },
    }),
  );
});

it('lists assigned reviewers by name, and Backspace undoes the latest addition', async () => {
  const selectedReviewers = () =>
    [...document.querySelectorAll('.ant-select-selection-item')]
      .map((it) => it.textContent)
      .filter((it) =>
        ['Another Moderator', 'Direct Reviewer', 'Zoe Reviewer'].includes(
          it ?? '',
        ),
      );
  renderExistingQueue(['z', 'u']);
  await screen.findByText('Direct Reviewer');
  expect(selectedReviewers()).toEqual(['Direct Reviewer', 'Zoe Reviewer']);

  const selector = screen.getAllByRole('combobox')[0];
  fireEvent.mouseDown(selector);
  fireEvent.click(await screen.findByText('Another Moderator'));
  expect(selectedReviewers()).toHaveLength(3);
  fireEvent.keyDown(selector, { key: 'Backspace', which: 8, keyCode: 8 });
  expect(selectedReviewers()).toEqual(['Direct Reviewer', 'Zoe Reviewer']);
});

it('sends only the removed grants, after confirmation', async () => {
  const onUpdate = renderExistingQueue();
  await screen.findByText('Direct Reviewer');

  // Selected tags are ordered roles first, so this removes the reviewer, then
  // the role.
  const selector = screen.getAllByRole('combobox')[0];
  for (let i = 0; i < 2; i++) {
    fireEvent.keyDown(selector, { key: 'Backspace', which: 8, keyCode: 8 });
    fireEvent.keyUp(selector, { key: 'Backspace', which: 8, keyCode: 8 });
  }
  fireEvent.click(screen.getByText('Save Changes'));

  expect(
    await screen.findByText(/Remove 1 direct reviewer and 1 role/),
  ).toBeInTheDocument();
  // Dismissing the confirmation saves nothing.
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', keyCode: 27 });
  expect(onUpdate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('Save Changes'));
  fireEvent.click(screen.getByText('Remove and Save'));

  expect(await screen.findByText('Changes Saved')).toBeInTheDocument();
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      ...NO_ACCESS_CHANGES,
      removeAccess: { userIds: ['u'], roleIds: ['r'] },
    }),
  );
});
