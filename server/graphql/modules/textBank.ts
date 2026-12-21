import { isCoopErrorOfType } from '../../utils/errors.js';
import {
  type GQLMutationResolvers,
  type GQLQueryResolvers,
} from '../generated.js';
import { requireAuthenticatedUser } from '../utils/authorization.js';

const typeDefs = /* GraphQL */ `
  enum TextBankType {
    STRING
    REGEX
  }

  type TextBank {
    id: ID!
    name: String!
    description: String
    type: TextBankType!
    strings: [String!]!
  }

  input CreateTextBankInput {
    name: String!
    description: String
    type: TextBankType!
    strings: [String!]!
  }

  input UpdateTextBankInput {
    id: ID!
    name: String
    description: String
    type: TextBankType
    strings: [String!]
  }

  type MutateBankResponse {
    success: Boolean
    error: String
  }

  type Query {
    textBank(id: ID!): TextBank
      @requiresPermissions(
        anyOf: [
          VIEW_RULES_DASHBOARD
          MUTATE_NON_LIVE_RULES
          MUTATE_LIVE_RULES
          EDIT_MRT_QUEUES
          MANAGE_ROUTING_RULES
        ]
      )
  }

  type Mutation {
    createTextBank(input: CreateTextBankInput!): MutateBankResponse!
      @requiresPermissions(anyOf: [MUTATE_LIVE_RULES])
    updateTextBank(input: UpdateTextBankInput!): MutateBankResponse!
      @requiresPermissions(anyOf: [MUTATE_LIVE_RULES])
    deleteTextBank(id: ID!): Boolean!
      @requiresPermissions(anyOf: [MUTATE_LIVE_RULES])
  }
`;

const Query: GQLQueryResolvers = {
  async textBank(_, { id }, context) {
    const user = requireAuthenticatedUser(context);
    try {
      const textBank =
        await context.services.ModerationConfigService.getTextBank({
          id,
          orgId: user.orgId,
        });

      return textBank;
    } catch (e) {
      if (isCoopErrorOfType(e, 'NotFoundError')) {
        return null;
      }
      throw e;
    }
  },
};

const Mutation: GQLMutationResolvers = {
  async createTextBank(_, params, context) {
    const user = requireAuthenticatedUser(context);
    const { name, description, type, strings } = params.input;

    try {
      await context.services.ModerationConfigService.createTextBank(
        user.orgId,
        {
          name,
          description: description ?? null,
          type,
          ownerId: null,
          strings: [...strings],
        },
      );
      return { success: true };
    } catch (e) {
      if (isCoopErrorOfType(e, 'MatchingBankNameExistsError')) {
        return { success: false, error: e.message };
      }

      throw e;
    }
  },
  async updateTextBank(_, params, context) {
    const user = requireAuthenticatedUser(context);
    const { id, name, description, type, strings } = params.input;

    try {
      await context.services.ModerationConfigService.updateTextBank(
        user.orgId,
        {
          id,
          name: name ?? undefined,
          description: description ?? null,
          type: type ?? undefined,
          strings: strings ? [...strings] : undefined,
        },
      );
      return { success: true };
    } catch (e) {
      if (isCoopErrorOfType(e, 'MatchingBankNameExistsError')) {
        return { success: false, error: e.message };
      }

      throw e;
    }
  },
  async deleteTextBank(_, params, context) {
    const user = requireAuthenticatedUser(context);
    try {
      const result =
        await context.services.ModerationConfigService.deleteTextBank(
          user.orgId,
          params.id,
        );
      return result;
    } catch (error) {
      return false;
    }
  },
};

const resolvers = {
  Query,
  Mutation,
};

export { typeDefs, resolvers };
