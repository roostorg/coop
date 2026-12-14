import { type JsonObject } from 'type-fest';

import { type Policy } from '../../services/moderationConfigService/index.js';
import { createApiKeyMiddleware } from '../../utils/apiKeyMiddleware.js';
import { route } from '../../utils/route-helpers.js';
import {
  createPolicySchema,
  patchPolicySchema,
  type PolicyPatch,
  type PolicyWrite,
} from '../configurationWrites.js';
import { type Controller, type ControllerRouteList } from '../index.js';
import getPolicies from './getPolicies.js';
import { createPolicy, patchPolicy } from './writePolicies.js';

export type GetPoliciesOutput = {
  policies: Omit<Policy, 'orgId' | 'createdAt' | 'updatedAt'>[];
};

export default {
  pathPrefix: '/policies',
  routes: [
    route.get<GetPoliciesOutput>('/', (deps) => [
      createApiKeyMiddleware<never, GetPoliciesOutput>(deps, ['config:read']),
      getPolicies(deps),
    ]),
    route.post<PolicyWrite, JsonObject>(
      '/',
      { bodySchema: createPolicySchema },
      (deps) => [
        createApiKeyMiddleware(deps, ['config:write']),
        createPolicy(deps),
      ],
    ),
    route.patch<PolicyPatch, JsonObject>(
      '/:id',
      { bodySchema: patchPolicySchema },
      (deps) => [
        createApiKeyMiddleware(deps, ['config:write']),
        patchPolicy(deps),
      ],
    ),
  ] as ControllerRouteList,
} satisfies Controller;
