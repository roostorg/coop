import type { ItemTypeFieldFieldData } from '@/webpages/dashboard/item_types/itemTypeUtils';
import type { UrlString } from '@roostorg/coop-types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import FieldsComponent from './ManualReviewJobFieldsComponent';

vi.mock('@/graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/graphql/generated')>()),
  useGQLItemTypeHiddenFieldsQuery: () => ({ loading: false }),
  useGQLPersonalSafetySettingsQuery: () => ({}),
  useGQLGetRelatedItemsQuery: () => ({}),
}));

const fileUrl =
  'https://example.com/files?key=example%2Fimage.png&view=preview' as UrlString;

function renderField(field: ItemTypeFieldFieldData) {
  return render(<FieldsComponent fields={[field]} itemTypeId="content" />);
}

describe('manual review field links', () => {
  it.each(['STRING', 'URL'] as const)(
    'renders a %s URL with its exact destination in a new tab',
    (type) => {
      renderField({
        name: 'reference_urls',
        type,
        required: false,
        container: null,
        value: fileUrl,
      });
      const link = screen.getByRole('link', { name: fileUrl });
      expect(link).toHaveAttribute('href', fileUrl);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    },
  );

  it('keeps each URL in a string list individually clickable', () => {
    const pageUrl = 'https://example.com/page';
    renderField({
      name: 'reference_urls',
      type: 'ARRAY',
      required: false,
      container: {
        containerType: 'ARRAY',
        keyScalarType: null,
        valueScalarType: 'STRING',
      },
      value: [fileUrl, pageUrl, 'Unavailable'],
    });
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(screen.getByRole('link', { name: fileUrl })).toHaveAttribute(
      'href',
      fileUrl,
    );
    expect(screen.getByRole('link', { name: pageUrl })).toHaveAttribute(
      'href',
      pageUrl,
    );
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
  });

  it.each([
    'Plain text',
    ['javascript', 'alert(1)'].join(':'),
    'data:text/html,hello',
    'https://',
    'See https://example.com',
    'https://example.com https://other.example.com',
  ])('keeps %s as plain text', (value) => {
    renderField({
      name: 'reference_urls',
      type: 'STRING',
      required: false,
      container: null,
      value,
    });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(value)).toBeInTheDocument();
  });
});
