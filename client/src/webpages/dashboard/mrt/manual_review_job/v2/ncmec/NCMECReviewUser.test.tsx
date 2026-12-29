import { GQLNcmecIndustryClassification } from '@/graphql/generated';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { type ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';

import type NCMECInspectedMedia from './NCMECInspectedMedia';
import NCMECReviewUser from './NCMECReviewUser';

vi.mock('@/graphql/generated', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/graphql/generated')>();
  return {
    ...actual,
    useGQLGetMoreInfoForThreadItemsQuery: () => ({ loading: false }),
    useGQLPersonalSafetySettingsQuery: () => ({ loading: false }),
    useGQLNcmecMediaReviewPolicyQuery: () => ({
      data: {
        myOrg: {
          ncmecMediaReviewRequirement:
            actual.GQLNcmecMediaReviewRequirement.Minimum,
          ncmecMinMediaToReview: 1,
        },
      },
    }),
    useGQLAllManualReviewQueuesQuery: () => ({ loading: false }),
    useGQLPermissionsQuery: () => ({
      loading: false,
      data: { me: { permissions: [] } },
    }),
  };
});
vi.mock('./NCMECMediaGallery', () => ({ default: () => null }));
vi.mock('./NCMECInspectedMedia', () => ({
  default: (props: ComponentProps<typeof NCMECInspectedMedia>) => (
    <div>
      <div>Inspecting {props.index}</div>
      <div>Shortcuts {props.disableKeyboardShortcuts ? 'off' : 'on'}</div>
      <button
        onClick={() =>
          props.updateSelectedCategory(
            props.mediaId,
            GQLNcmecIndustryClassification.A1,
          )
        }
      >
        Classify
      </button>
    </div>
  ),
}));

afterEach(cleanup);

const mediaItem = (id: string) => ({
  contentItem: {
    __typename: 'UserItem',
    id,
    type: {
      id: 'user-type',
      baseFields: [
        { name: 'photo', type: 'IMAGE', required: false, container: null },
      ],
      schemaFieldRoles: {},
    },
    data: { photo: { url: `https://example.com/${id}.png` } },
  },
  isConfirmedCSAM: false,
  isReported: false,
});

const payload = {
  __typename: 'NcmecManualReviewJobPayload',
  item: mediaItem('user-1').contentItem,
  allMediaItems: [mediaItem('media-1'), mediaItem('media-2')],
  reportedMessages: [],
} as unknown as ComponentProps<typeof NCMECReviewUser>['payload'];

it('returns the job with keyboard shortcuts off while confirming', async () => {
  const returnJob = vi.fn(async () => {});
  render(
    <MemoryRouter>
      <NCMECReviewUser
        orgId="org-1"
        payload={payload}
        isActionable
        submitDecision={vi.fn()}
        skipToNextJob={vi.fn()}
        returnJob={returnJob}
        busy={false}
        ncmecDecisions={undefined}
      />
    </MemoryRouter>,
  );
  // Classifying makes the report sendable, which arms the Enter shortcut.
  fireEvent.click(screen.getByRole('button', { name: 'Classify' }));
  fireEvent.keyDown(screen.getByText('Inspecting 0'), { key: 'd' });
  expect(screen.getByText('Inspecting 1')).toBeInTheDocument();
  expect(screen.getByText('Shortcuts on')).toBeInTheDocument();

  fireEvent.click(screen.getByText('Return Job'));
  expect(screen.getByText('Shortcuts off')).toBeInTheDocument();
  fireEvent.keyDown(screen.getByText('Inspecting 1'), { key: 'a' });
  expect(screen.getByText('Inspecting 1')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'Enter' });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Return' }));
  });
  expect(returnJob).toHaveBeenCalledOnce();
});
