import { vi } from 'vitest';

import {
  UserPermission,
  UserRole,
} from '../../services/userManagementService/index.js';
import { authorizedRootResolvers } from '../../test/authorizedRootResolvers.js';
import { resolvers } from './retroaction.js';

describe('retroaction resolvers', () => {
  describe('Mutation.runRetroaction', () => {
    it('does not call getRuleByIdAndOrg when the user lacks RUN_RETROACTION', async () => {
      const getRuleByIdAndOrg = vi.fn();
      const runRetroaction = vi.fn();

      const ctx = {
        getUser: () => ({
          id: 'user-1',
          orgId: 'org-1',
          role: UserRole.MODERATOR,
          getPermissions: () => [
            UserPermission.VIEW_MRT,
            UserPermission.VIEW_MRT_DATA,
          ],
        }),
        services: {
          ModerationConfigService: { getRuleByIdAndOrg },
        },
        dataSources: {
          ruleAPI: { runRetroaction },
        },
      };

      await expect(
        (
          authorizedRootResolvers(resolvers).Mutation as {
            runRetroaction: (...a: unknown[]) => Promise<unknown>;
          }
        ).runRetroaction(
          {},
          {
            input: {
              ruleId: 'rule-1',
              startAt: new Date(),
              endAt: new Date(),
            },
          },
          ctx as never,
        ),
      ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });

      expect(getRuleByIdAndOrg).not.toHaveBeenCalled();
      expect(runRetroaction).not.toHaveBeenCalled();
    });
  });
});
