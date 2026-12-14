import {
  GQLApiAuthDocument,
  GQLApiKeysDocument,
  GQLUserPermission,
} from '@/graphql/generated';
import { MockedProvider } from '@apollo/client/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';

import ApiAuthenticationSettings from './ApiAuthenticationSettings';

afterEach(() => vi.unstubAllGlobals());

it('announces which webhook key was copied', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(
    <HelmetProvider>
      <MemoryRouter>
        <MockedProvider
          mocks={[
            {
              request: { query: GQLApiAuthDocument },
              result: {
                data: {
                  me: {
                    id: 'admin',
                    permissions: [GQLUserPermission.ManageOrg],
                  },
                  myOrg: {
                    id: 'org',
                    publicSigningKey: 'rsa',
                    mlDsaPublicSigningKey: 'ml-dsa',
                  },
                },
              },
            },
            {
              request: { query: GQLApiKeysDocument },
              result: { data: { apiKeys: [], apiKeyPermissions: [] } },
            },
          ]}
        >
          <ApiAuthenticationSettings />
        </MockedProvider>
      </MemoryRouter>
    </HelmetProvider>,
  );

  userEvent.click(
    await screen.findByRole('button', { name: 'Copy ML-DSA-44 key' }),
  );
  expect(writeText).toHaveBeenCalledWith('ml-dsa');
  expect(
    await screen.findByRole('button', { name: 'Copied ML-DSA-44 key' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Copy RSA-2048 key' }),
  ).toBeInTheDocument();
});
