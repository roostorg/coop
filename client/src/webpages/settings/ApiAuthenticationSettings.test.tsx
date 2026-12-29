import { TooltipProvider } from '@/coop-ui/Tooltip';
import {
  GQLApiAuthDocument,
  GQLApiKeysDocument,
  GQLRotateWebhookSigningKeyDocument,
  GQLUserPermission,
  GQLWebhookSigningAlgorithm,
} from '@/graphql/generated';
import { MockedProvider } from '@apollo/client/testing';
import { fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';

import ApiAuthenticationSettings from './ApiAuthenticationSettings';

it('shows the rotated key even when a subsequent settings request would fail', async () => {
  const mocks = [
    {
      request: { query: GQLApiAuthDocument },
      result: {
        data: {
          me: { id: 'admin', permissions: [GQLUserPermission.ManageOrg] },
          myOrg: {
            __typename: 'Org',
            id: 'org',
            publicSigningKey: 'rsa',
            mlDsaPublicSigningKey: 'old-ml-dsa',
          },
        },
      },
    },
    {
      request: { query: GQLApiKeysDocument },
      result: { data: { apiKeys: [], apiKeyPermissions: [] } },
    },
    {
      request: {
        query: GQLRotateWebhookSigningKeyDocument,
        variables: { algorithm: GQLWebhookSigningAlgorithm.MlDsa_44 },
      },
      result: {
        data: {
          rotateWebhookSigningKey: {
            __typename: 'RotateWebhookSigningKeySuccessResponse',
            publicSigningKey: 'new-ml-dsa',
          },
        },
      },
    },
    { request: { query: GQLApiAuthDocument }, error: new Error('Offline') },
  ];
  render(
    <HelmetProvider>
      <MemoryRouter>
        <MockedProvider mocks={mocks}>
          <TooltipProvider>
            <ApiAuthenticationSettings />
          </TooltipProvider>
        </MockedProvider>
      </MemoryRouter>
    </HelmetProvider>,
  );

  fireEvent.click(
    await screen.findByRole('button', { name: 'Rotate ML-DSA-44 key' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Rotate key' }));
  expect(await screen.findByDisplayValue('new-ml-dsa')).toBeInTheDocument();
  expect(screen.getByDisplayValue('rsa')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
