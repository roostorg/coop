import { type JsonObject } from 'type-fest';

import { createApiKeyMiddleware } from '../../utils/apiKeyMiddleware.js';
import { route } from '../../utils/route-helpers.js';
import {
  createItemTypeSchema,
  patchItemTypeSchema,
  type CreateItemTypeWrite,
  type ItemTypeWrite,
} from '../configurationWrites.js';
import { type Controller, type ControllerRouteList } from '../index.js';
import getItemTypes, { type GetItemTypesOutput } from './getItemTypes.js';
import { createItemType, patchItemType } from './writeItemTypes.js';

export default {
  pathPrefix: '/item_types',
  routes: [
    route.get<GetItemTypesOutput>('/', (deps) => [
      createApiKeyMiddleware<never, GetItemTypesOutput>(deps, ['config:read']),
      getItemTypes(deps),
    ]),
    route.post<CreateItemTypeWrite, JsonObject>(
      '/',
      { bodySchema: createItemTypeSchema },
      (deps) => [
        createApiKeyMiddleware(deps, ['config:write']),
        createItemType(deps),
      ],
    ),
    route.patch<ItemTypeWrite, JsonObject>(
      '/:id',
      { bodySchema: patchItemTypeSchema },
      (deps) => [
        createApiKeyMiddleware(deps, ['config:write']),
        patchItemType(deps),
      ],
    ),
  ] as ControllerRouteList,
} satisfies Controller;
