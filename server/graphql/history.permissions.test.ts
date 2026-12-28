import { makeExecutableSchema } from '@graphql-tools/schema';
import { graphql } from 'graphql/index.js';

import { UserPermission } from '../services/userManagementService/index.js';
import { resolvers } from './modules/manualReviewTool.js';
import typeDefs from './schema.js';
import { authorizeSchema } from './utils/authorization.js';

const schema = authorizeSchema(
  makeExecutableSchema({
    typeDefs,
    resolvers: {
      Query: {
        getRecentDecisions: resolvers.Query.getRecentDecisions,
        getDecidedJob: resolvers.Query.getDecidedJob,
      },
    },
  }),
);

async function execute(field: string, permissions: string[]) {
  return graphql({
    schema,
    source: `{ ${field} }`,
    rootValue: {
      itemsWithId: [],
      itemWithHistory: { __typename: 'NotFoundError' },
      userHistory: { __typename: 'NotFoundError' },
      threadHistory: [],
      itemActionHistory: [],
      latestItemsByIpAddress: [],
      itemSubmissions: [],
      latestItemSubmissions: [],
      latestItemsCreatedBy: [],
      latestItemsCreatedByWithThread: [],
      partialItems: { __typename: 'PartialItemsSuccessResponse', items: [] },
      getDecidedJobFromJobId: {
        job: { id: 'job' },
        decision: { id: 'decision' },
      },
    },
    contextValue: {
      getUser: () => ({ getPermissions: () => permissions }),
      services: {
        ManualReviewToolService: {
          getRecentDecisions: async () => [],
          getDecidedJob: async ({ id }: { id: string }) => ({
            id,
            payload: { kind: id },
          }),
        },
      },
    },
  });
}

it('hides child safety jobs from ordinary decision previews', async () => {
  const field = `ordinary: getDecidedJob(id: "DEFAULT") { id }
    restricted: getDecidedJob(id: "NCMEC") { id }`;
  expect(await execute(field, ['VIEW_MRT_DATA'])).toEqual({
    data: { ordinary: { id: 'DEFAULT' }, restricted: null },
  });
  expect(
    await execute(field, ['VIEW_MRT_DATA', 'VIEW_CHILD_SAFETY_DATA']),
  ).toEqual({
    data: { ordinary: { id: 'DEFAULT' }, restricted: { id: 'NCMEC' } },
  });
});

const item = 'itemIdentifier: { id: "i", typeId: "t" }';
const readers = [
  'VIEW_INVESTIGATION',
  'VIEW_RULES_DASHBOARD',
  'VIEW_MRT',
  'EDIT_MRT_QUEUES',
  'VIEW_MRT_DATA',
];

it.each([
  'itemsWithId(itemId: "i") { latest { __typename } }',
  `itemWithHistory(${item}) { __typename }`,
  'threadHistory(threadIdentifier: { id: "i", typeId: "t" }) { __typename }',
  `itemActionHistory(${item}) { jobId }`,
  'latestItemsByIpAddress(ipAddress: "192.0.2.1") { __typename }',
  'latestItemSubmissions(itemIdentifiers: []) { __typename }',
  `latestItemsCreatedBy(${item}) { __typename }`,
  'partialItems(input: []) { ... on PartialItemsSuccessResponse { items { __typename } } }',
  'getRecentDecisions(input: { filter: { userSearchString: "i", decisions: [{ ignoreDecision: { _: true } }] } }) { jobId }',
  'getDecidedJobFromJobId(id: "job") { job { id } decision { id } }',
])(
  'shares %s with Investigation, rule samples and job views only',
  async (field) => {
    for (const permission of readers) {
      expect((await execute(field, [permission])).errors).toBeUndefined();
    }
    const others = Object.values(UserPermission).filter(
      (p) => !readers.includes(p),
    );
    expect((await execute(field, others)).errors?.[0].extensions.code).toBe(
      'FORBIDDEN',
    );
  },
);

it.each([
  `userHistory(${item}) { __typename }`,
  'itemSubmissions(itemIdentifiers: []) { __typename }',
  `latestItemsCreatedByWithThread(${item}) { __typename }`,
])('requires Investigation for %s', async (field) => {
  expect((await execute(field, ['VIEW_INVESTIGATION'])).errors).toBeUndefined();
  const others = readers.filter((p) => p !== 'VIEW_INVESTIGATION');
  expect((await execute(field, others)).errors?.[0].extensions.code).toBe(
    'FORBIDDEN',
  );
});

it.each([
  '',
  'userSearchString: "i"',
  'decisions: [{ ignoreDecision: { _: true } }]',
  'userSearchString: "i", decisions: [{ ignoreDecision: {}, userOrRelatedActionDecision: { actionIds: ["a"] } }]',
])(
  'requires review data access outside the item ignore lookup: %s',
  async (filter) => {
    const field = `getRecentDecisions(input: { filter: { ${filter} } }) { jobId }`;
    expect((await execute(field, ['VIEW_MRT_DATA'])).errors).toBeUndefined();
    const others = readers.filter((p) => p !== 'VIEW_MRT_DATA');
    expect((await execute(field, others)).errors?.[0].extensions.code).toBe(
      'FORBIDDEN',
    );
  },
);
