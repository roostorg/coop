import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fc from 'fast-check';
import { sql } from 'kysely';

import { UserPermission } from '../../services/userManagementService/index.js';
import createOrg from '../../test/fixtureHelpers/createOrg.js';
import createSession from '../../test/fixtureHelpers/createSession.js';
import createUser from '../../test/fixtureHelpers/createUser.js';
import { makeTransactionalTestWithFixture } from '../../test/harness/transactionalTest.js';
import { jsonStringify } from '../../utils/encoding.js';
import { kyselyUpdateRolePermissions } from '../datasources/rolePersistence.js';

describe('API key GraphQL authorization', () => {
  const unrelatedPermissions = Object.values(UserPermission).filter(
    (permission) => permission !== UserPermission.MANAGE_ORG,
  );
  const rotateApiKey = /* GraphQL */ `
    mutation Rotate($id: ID!) {
      rotateApiKey(input: { id: $id }) {
        __typename
        ... on RotateApiKeySuccessResponse {
          apiKey
          record {
            id
            name
            description
            isActive
            createdBy
          }
        }
      }
    }
  `;
  const rotateWebhookSigningKey = /* GraphQL */ `
    mutation {
      rotateWebhookSigningKey {
        __typename
        ... on RotateWebhookSigningKeySuccessResponse {
          publicSigningKey
        }
      }
    }
  `;
  const bothKeys = /* GraphQL */ `
    {
      myOrg {
        publicSigningKey
        v2: publicSigningKey(algorithm: ML_DSA_44)
      }
    }
  `;
  const rotateV2 = /* GraphQL */ `
    mutation {
      rotateWebhookSigningKey(algorithm: ML_DSA_44) {
        ... on RotateWebhookSigningKeySuccessResponse {
          publicSigningKey
        }
      }
    }
  `;
  const testWithKeys = makeTransactionalTestWithFixture(
    async ({ deps, server }) => {
      const local = await createOrg(deps);
      const foreign = await createOrg(deps);
      const { user } = await createUser(deps.KyselyPg, local.org.id, {
        approvedByAdmin: true,
        loginMethods: ['password'],
        password: 'Api-key-test-password',
      });
      for (const tenant of [local, foreign]) {
        await deps.SigningKeyPairService.createAndStoreSigningKeys(
          tenant.org.id,
        );
      }
      const snapshot = async () => ({
        apiKeys: await deps.KyselyPg.selectFrom('public.api_keys')
          .selectAll()
          .where('org_id', 'in', [local.org.id, foreign.org.id])
          .orderBy('id')
          .execute(),
        signingKeys: await deps.KyselyPg.selectFrom('public.signing_keys')
          .selectAll()
          .where('org_id', 'in', [local.org.id, foreign.org.id])
          .orderBy('org_id')
          .execute(),
      });
      const session = await createSession(
        server,
        user.email,
        'Api-key-test-password',
      );
      const key = await deps.ApiKeyService.getActiveApiKeyForOrg(local.org.id);
      return {
        local,
        foreign,
        user,
        session,
        snapshot,
        variables: { id: key!.id },
      };
    },
  );

  for (const [operation, query] of [
    ['Query.apiKey', '{ apiKey }'],
    ['Org.apiKey', '{ myOrg { apiKey } }'],
    ['Org.publicSigningKey', '{ myOrg { publicSigningKey } }'],
    ['Org ML-DSA key', bothKeys],
    ['Rotate ML-DSA key', rotateV2],
    ['Mutation.rotateApiKey', rotateApiKey],
    ['Mutation.rotateWebhookSigningKey', rotateWebhookSigningKey],
  ]) {
    describe(operation, () => {
      testWithKeys(
        'rejects unauthenticated requests without disclosing or changing keys',
        async ({ local, foreign, request, snapshot, variables }) => {
          const before = await snapshot();

          const response = await request
            .post('/api/v1/graphql')
            .send({ query, variables })
            .expect(200);

          expect(response.body.errors).toEqual([
            expect.objectContaining({
              extensions: expect.objectContaining({ code: 'UNAUTHENTICATED' }),
            }),
          ]);
          for (const secret of [
            local.apiKey,
            foreign.apiKey,
            ...before.apiKeys.map((key) => key.key_hash),
          ])
            expect(jsonStringify(response.body)).not.toContain(secret);
          expect(jsonStringify(response.body)).not.toContain(
            'BEGIN PUBLIC KEY',
          );
          expect(await snapshot()).toEqual(before);
        },
      );

      testWithKeys(
        'requires MANAGE_ORG regardless of other permissions',
        async ({
          deps,
          local,
          foreign,
          user,
          session,
          snapshot,
          variables,
        }) => {
          const before = await snapshot();

          await fc.assert(
            fc.asyncProperty(
              fc.subarray(unrelatedPermissions),
              async (permissions) => {
                await kyselyUpdateRolePermissions(deps.KyselyPg, {
                  orgId: user.orgId,
                  roleKey: user.role,
                  permissions,
                });

                const response = await session
                  .post('/api/v1/graphql')
                  .send({ query, variables })
                  .expect(200);

                expect(response.body.errors).toEqual([
                  expect.objectContaining({
                    extensions: expect.objectContaining({ code: 'FORBIDDEN' }),
                  }),
                ]);
                for (const secret of [
                  local.apiKey,
                  foreign.apiKey,
                  ...before.apiKeys.map((key) => key.key_hash),
                ])
                  expect(jsonStringify(response.body)).not.toContain(secret);
                expect(jsonStringify(response.body)).not.toContain(
                  'BEGIN PUBLIC KEY',
                );
                expect(await snapshot()).toEqual(before);
              },
            ),
            { numRuns: 10, examples: [[[]], [unrelatedPermissions]] },
          );
        },
      );
    });
  }

  testWithKeys(
    'MANAGE_ORG can check that an API key exists without revealing it',
    async ({ deps, user, session }) => {
      await kyselyUpdateRolePermissions(deps.KyselyPg, {
        orgId: user.orgId,
        roleKey: user.role,
        permissions: [UserPermission.MANAGE_ORG],
      });

      const response = await session
        .post('/api/v1/graphql')
        .send({ query: '{ apiKey }' })
        .expect(200);

      expect(response.body).toEqual({
        data: { apiKey: 'API key exists (hidden for security)' },
      });
    },
  );

  testWithKeys(
    'MANAGE_ORG rotates only the caller API key and returns the usable replacement',
    async ({ deps, local, foreign, user, session, snapshot, variables }) => {
      await kyselyUpdateRolePermissions(deps.KyselyPg, {
        orgId: user.orgId,
        roleKey: user.role,
        permissions: [UserPermission.MANAGE_ORG],
      });
      const before = await snapshot();
      const original = before.apiKeys.find((key) => key.id === variables.id)!;

      const response = await session
        .post('/api/v1/graphql')
        .send({ query: rotateApiKey, variables })
        .expect(200);

      expect(response.body.errors).toBeUndefined();
      const rotated = response.body.data.rotateApiKey;
      expect(rotated).toEqual({
        __typename: 'RotateApiKeySuccessResponse',
        apiKey: expect.any(String),
        record: {
          id: original.id,
          name: original.name,
          description: original.description,
          isActive: true,
          createdBy: original.created_by,
        },
      });
      const after = await snapshot();
      expect(
        after.apiKeys.filter((key) => key.org_id === foreign.org.id),
      ).toEqual(before.apiKeys.filter((key) => key.org_id === foreign.org.id));
      expect(after.signingKeys).toEqual(before.signingKeys);
      expect(await deps.ApiKeyService.validateApiKey(local.apiKey)).toBeNull();
      expect(
        await deps.ApiKeyService.validateApiKey(rotated.apiKey),
      ).toMatchObject({
        orgId: local.org.id,
      });
      expect(
        await deps.ApiKeyService.validateApiKey(foreign.apiKey),
      ).toMatchObject({
        orgId: foreign.org.id,
      });
    },
  );

  testWithKeys(
    'repairs a missing ML-DSA key only on explicit rotation of an existing row',
    async ({ deps, local, foreign, snapshot }) => {
      const service = deps.SigningKeyPairService;
      const rsa = await service.getSignatureVerificationInfo(
        local.org.id,
        'RSA',
      );
      await deps.KyselyPg.updateTable('public.signing_keys')
        .set({ key_data: sql<string>`key_data - 'mlDsaPrivateKey'` })
        .where('org_id', '=', local.org.id)
        .execute();
      await deps.KyselyPg.deleteFrom('public.signing_keys')
        .where('org_id', '=', foreign.org.id)
        .execute();
      const before = await snapshot();
      for (const { org } of [local, foreign]) {
        await expect(
          service.sign(org.id, new ArrayBuffer(1)),
        ).rejects.toThrow();
        await expect(
          service.getSignatureVerificationInfo(org.id, 'ML_DSA_44'),
        ).rejects.toThrow();
      }
      await expect(
        service.rotateSigningKeys(foreign.org.id, 'ML_DSA_44'),
      ).rejects.toThrow();
      expect(await snapshot()).toEqual(before);

      const mlDsa = await service.rotateSigningKeys(local.org.id, 'ML_DSA_44');
      assert(mlDsa instanceof crypto.KeyObject);
      assert(!(rsa instanceof crypto.KeyObject));
      const body = new Uint8Array([1]);
      const { signature, signatureV2 } = await service.sign(
        local.org.id,
        body.buffer,
      );
      expect(
        crypto.verify(
          'sha256',
          body,
          crypto.KeyObject.from(rsa),
          new Uint8Array(signature),
        ),
      ).toBe(true);
      expect(crypto.verify(null, body, mlDsa, signatureV2)).toBe(true);
    },
  );

  testWithKeys(
    'signs with both provisioned keys and rotates each algorithm independently',
    async ({ deps, local, user, session }) => {
      await kyselyUpdateRolePermissions(deps.KyselyPg, {
        orgId: user.orgId,
        roleKey: user.role,
        permissions: [UserPermission.MANAGE_ORG],
      });
      const orgId = local.org.id;
      const body = new TextEncoder().encode('☃');
      const sign = async () =>
        deps.SigningKeyPairService.sign(orgId, body.buffer);
      const readKeys = async () => {
        const { body: result } = await session
          .post('/api/v1/graphql')
          .send({ query: bothKeys });
        expect(result.errors).toBeUndefined();
        return result.data.myOrg;
      };
      const keys = await readKeys();
      const rsa = keys.publicSigningKey;
      expect(crypto.createPublicKey(keys.v2).asymmetricKeyType).toBe(
        'ml-dsa-44',
      );
      expect(keys.v2).toEqual(
        crypto.createPublicKey(keys.v2).export({ format: 'pem', type: 'spki' }),
      );
      const { signature, signatureV2 } = await sign();
      expect(
        crypto.verify('sha256', body, rsa, new Uint8Array(signature)),
      ).toBe(true);
      expect(crypto.verify(null, body, keys.v2, signatureV2)).toBe(true);
      expect(
        crypto.verify(null, Buffer.from('changed'), keys.v2, signatureV2),
      ).toBe(false);
      const rotation = await session
        .post('/api/v1/graphql')
        .send({ query: rotateV2 });
      const v2 = rotation.body.data.rotateWebhookSigningKey.publicSigningKey;
      expect(v2).not.toBe(keys.v2);
      expect(await readKeys()).toEqual({ publicSigningKey: rsa, v2 });
      const rotated = await sign();
      expect(crypto.verify(null, body, v2, rotated.signatureV2)).toBe(true);
      expect(
        crypto.verify('sha256', body, rsa, new Uint8Array(rotated.signature)),
      ).toBe(true);
      await session
        .post('/api/v1/graphql')
        .send({ query: rotateWebhookSigningKey });
      const final = await readKeys();
      expect(final.v2).toBe(v2);
      expect(final.publicSigningKey).not.toBe(rsa);
    },
  );

  testWithKeys(
    'MANAGE_ORG rotates only the caller persisted webhook signing key',
    async ({ deps, local, foreign, user, session, snapshot }) => {
      await kyselyUpdateRolePermissions(deps.KyselyPg, {
        orgId: user.orgId,
        roleKey: user.role,
        permissions: [UserPermission.MANAGE_ORG],
      });
      const before = await snapshot();
      const previous = await session
        .post('/api/v1/graphql')
        .send({ query: '{ myOrg { publicSigningKey } }' });
      expect(previous.body.errors).toBeUndefined();

      const response = await session
        .post('/api/v1/graphql')
        .send({ query: rotateWebhookSigningKey })
        .expect(200);

      expect(response.body).toEqual({
        data: {
          rotateWebhookSigningKey: {
            __typename: 'RotateWebhookSigningKeySuccessResponse',
            publicSigningKey: expect.stringContaining('BEGIN PUBLIC KEY'),
          },
        },
      });
      const current =
        response.body.data.rotateWebhookSigningKey.publicSigningKey;
      expect(current).not.toBe(previous.body.data.myOrg.publicSigningKey);
      const reread = await session
        .post('/api/v1/graphql')
        .send({ query: '{ myOrg { publicSigningKey } }' });
      expect(reread.body).toEqual({
        data: { myOrg: { publicSigningKey: current } },
      });
      const after = await snapshot();
      expect(after.apiKeys).toEqual(before.apiKeys);
      expect(
        after.signingKeys.filter((key) => key.org_id === foreign.org.id),
      ).toEqual(
        before.signingKeys.filter((key) => key.org_id === foreign.org.id),
      );
      expect(
        after.signingKeys.find((key) => key.org_id === local.org.id)?.key_data,
      ).not.toEqual(
        before.signingKeys.find((key) => key.org_id === local.org.id)?.key_data,
      );
    },
  );
});
