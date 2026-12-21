export const typeDefs = /* GraphQL */ `
  type ExchangeInfo {
    api: String!
    enabled: Boolean!
    has_auth: Boolean!
    has_own_credentials: Boolean!
    error: String
    last_fetch_succeeded: Boolean
    last_fetch_time: String
    up_to_date: Boolean
    fetched_items: Int
    is_fetching: Boolean
  }

  type HashBank {
    id: ID!
    name: String!
    description: String
    hma_name: String!
    enabled_ratio: Float!
    org_id: String!
    exchange: ExchangeInfo
  }

  type ExchangeFieldDescriptor {
    name: String!
    type: String!
    required: Boolean!
    default: JSON
    help: String
    choices: [String!]
  }

  type ExchangeSchemaSection {
    fields: [ExchangeFieldDescriptor!]!
  }

  type ExchangeApiSchema {
    config_schema: ExchangeSchemaSection!
    credentials_schema: ExchangeSchemaSection
  }

  type ExchangeApiInfo {
    name: String!
    supports_auth: Boolean!
    has_auth: Boolean! @deprecated
  }

  type ExchangeCredentialStatus {
    has_credentials: Boolean!
    has_own_credentials: Boolean!
  }

  input ExchangeConfigInput {
    api_name: String!
    config_json: String!
    credentials_json: String
  }

  input CreateHashBankInput {
    name: String!
    description: String
    enabled_ratio: Float!
    exchange: ExchangeConfigInput
  }

  input UpdateHashBankInput {
    id: ID!
    name: String
    description: String
    enabled_ratio: Float
  }

  type MutateHashBankSuccessResponse {
    data: HashBank!
    warning: String
  }

  type MatchingBankNameExistsError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union MutateHashBankResponse =
    | MutateHashBankSuccessResponse
    | MatchingBankNameExistsError

  type Query {
    hashBanks: [HashBank!]!
      @requiresPermissions(
        anyOf: [
          VIEW_RULES_DASHBOARD
          MUTATE_NON_LIVE_RULES
          MUTATE_LIVE_RULES
          EDIT_MRT_QUEUES
          MANAGE_ROUTING_RULES
        ]
      )
    hashBank(name: String!): HashBank
      @requiresPermissions(
        anyOf: [
          VIEW_RULES_DASHBOARD
          MUTATE_NON_LIVE_RULES
          MUTATE_LIVE_RULES
          EDIT_MRT_QUEUES
          MANAGE_ROUTING_RULES
        ]
      )
    hashBankById(id: ID!): HashBank
      @requiresPermissions(
        anyOf: [
          VIEW_RULES_DASHBOARD
          MUTATE_NON_LIVE_RULES
          MUTATE_LIVE_RULES
          EDIT_MRT_QUEUES
          MANAGE_ROUTING_RULES
        ]
      )
    exchangeApis: [ExchangeApiInfo!]!
      @requiresPermissions(anyOf: [MUTATE_NON_LIVE_RULES, MUTATE_LIVE_RULES])
    exchangeApiSchema(apiName: String!): ExchangeApiSchema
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
    createHashBank(input: CreateHashBankInput!): MutateHashBankResponse!
      @requiresPermissions(anyOf: [MUTATE_LIVE_RULES])
    updateHashBank(input: UpdateHashBankInput!): MutateHashBankResponse!
      @requiresPermissions(anyOf: [MUTATE_LIVE_RULES])
    deleteHashBank(id: ID!): Boolean!
      @requiresPermissions(anyOf: [MUTATE_LIVE_RULES])
    updateExchangeCredentials(
      apiName: String!
      credentialsJson: String!
    ): Boolean! @deprecated @requiresPermissions(anyOf: [])
    updateHashBankExchangeCredentials(
      bankId: ID!
      credentialsJson: String!
    ): ExchangeCredentialStatus! @requiresPermissions(anyOf: [MANAGE_ORG])
  }
`;
