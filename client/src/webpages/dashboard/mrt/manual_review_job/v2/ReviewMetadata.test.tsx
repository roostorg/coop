import { render, screen } from '@testing-library/react';
import { vi } from 'vitest';

import FieldsComponent from './ManualReviewJobFieldsComponent';
import {
  ReviewMetadataContext,
  type ReviewMetadataProps,
} from './ReviewMetadata';

vi.mock('@/graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/graphql/generated')>()),
  useGQLItemTypeHiddenFieldsQuery: () => ({
    data: { myOrg: { itemTypes: [{ id: 'post', hiddenFields: ['private'] }] } },
  }),
  useGQLPersonalSafetySettingsQuery: () => ({}),
  useGQLGetRelatedItemsQuery: () => ({}),
}));

const fields = [
  {
    name: 'visits',
    type: 'NUMBER' as const,
    required: false,
    container: null,
    value: 0,
  },
  {
    name: 'verified',
    type: 'BOOLEAN' as const,
    required: false,
    container: null,
    value: false,
  },
  {
    name: 'private',
    type: 'NUMBER' as const,
    required: false,
    container: null,
    value: 15,
  },
  {
    name: 'author',
    type: 'ID' as const,
    required: false,
    container: null,
    value: 'member',
  },
];

function Panel({ values }: ReviewMetadataProps) {
  return <output>{JSON.stringify([...values])}</output>;
}

it('keeps the default field view without a provider', () => {
  render(
    <FieldsComponent fields={fields} primaryItemId="a" itemTypeId="post" />,
  );
  expect(screen.getByText('member')).toBeInTheDocument();
  expect(screen.queryByRole('status')).toBeNull();
});

it('only provides visible numbers and booleans, including zero and false', () => {
  render(
    <ReviewMetadataContext.Provider value={Panel}>
      <FieldsComponent fields={fields} primaryItemId="a" itemTypeId="post" />
    </ReviewMetadataContext.Provider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent(
    '[["visits",0],["verified",false]]',
  );
  expect(screen.queryByText('15')).toBeNull();
});

it('does not mount a panel for a related item or missing visibility settings', () => {
  render(
    <ReviewMetadataContext.Provider value={Panel}>
      <FieldsComponent fields={fields} itemTypeId="post" />
      <FieldsComponent fields={fields} primaryItemId="b" itemTypeId="other" />
    </ReviewMetadataContext.Provider>,
  );
  expect(screen.queryByRole('status')).toBeNull();
});

it('does not require a numeric field to mount and never forwards text or IDs as values', () => {
  render(
    <ReviewMetadataContext.Provider value={Panel}>
      <FieldsComponent
        fields={fields.filter((field) => field.type === 'ID')}
        primaryItemId="a"
        itemTypeId="post"
      />
    </ReviewMetadataContext.Provider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('[]');
});

it('skips panels when every field is hidden', () => {
  render(
    <ReviewMetadataContext.Provider value={Panel}>
      <FieldsComponent
        fields={fields.filter((field) => field.name === 'private')}
        primaryItemId="a"
        itemTypeId="post"
      />
    </ReviewMetadataContext.Provider>,
  );
  expect(screen.queryByRole('status')).toBeNull();
});
