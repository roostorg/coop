import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import FieldsComponent from './ManualReviewJobFieldsComponent';

vi.mock('@/graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/graphql/generated')>()),
  useGQLItemTypeHiddenFieldsQuery: () => ({ loading: false }),
  useGQLPersonalSafetySettingsQuery: () => ({}),
  useGQLGetRelatedItemsQuery: () => ({}),
}));

const field = { name: 'source', required: false };
const url = 'https://example.org/path?ref=one%2Ftwo&lang=en#text';

describe('manual review text fields', () => {
  it('opens a full HTTP URL in a separate tab without sending a referrer', () => {
    render(
      <FieldsComponent
        fields={[{ ...field, type: 'STRING', container: null, value: url }]}
        itemTypeId="content"
      />,
    );
    const link = screen.getByRole('link', { name: url });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('renders the link the same as a field declared as a URL', () => {
    render(
      <FieldsComponent
        fields={[
          { ...field, type: 'STRING', container: null, value: url },
          {
            ...field,
            name: 'declared',
            type: 'URL',
            container: null,
            value: url,
          },
        ]}
        itemTypeId="content"
      />,
    );
    const [detected, declared] = screen.getAllByRole('link', { name: url });
    expect(detected.outerHTML).toBe(declared.outerHTML);
  });

  it('keeps separate destinations in a mixed list', () => {
    const second = 'http://example.com/other';
    render(
      <FieldsComponent
        fields={[
          {
            ...field,
            type: 'ARRAY',
            container: {
              containerType: 'ARRAY',
              keyScalarType: null,
              valueScalarType: 'STRING',
            },
            value: [url, second, 'Not available'],
          },
        ]}
        itemTypeId="content"
      />,
    );
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
    ).toEqual([url, second]);
    expect(screen.getByText('Not available')).toBeInTheDocument();
  });

  it.each([
    'See https://example.org',
    'https://',
    'https:///example.com',
    'https://example.org:invalid/',
    'https://example.org/a\\b',
    'data:text/plain,hello',
    'https://one.example https://two.example',
    'https://example.org@other.example',
  ])('leaves %s as text', (value) => {
    render(
      <FieldsComponent
        fields={[{ ...field, type: 'STRING', container: null, value }]}
        itemTypeId="content"
      />,
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(value)).toBeInTheDocument();
  });
});
