import type { IntegrationConfigField } from '@roostorg/coop-types';

import { withoutContextSettings } from '../../services/integrationContextSettings/index.js';
import { getIntegrationRegistry } from '../../services/integrationRegistry/index.js';
import { Integration } from '../../services/signalsService/index.js';
import { UserPermission } from '../../services/userManagementService/index.js';
import { isCoopErrorOfType } from '../../utils/errors.js';
import {
  makeIntegrationConfigUnsupportedIntegrationError,
  type TIntegrationConfigWithMetadata,
} from '../datasources/IntegrationApi.js';
import {
  GQLZentropiModel,
  type GQLIntegrationConfig,
  type GQLIntegrationConfigFieldInputType,
  type GQLIntegrationConfigResolvers,
  type GQLMutationResolvers,
  type GQLQueryResolvers,
  type GQLZentropiLabelerVersionResolvers,
} from '../generated.js';
import { type ResolverMap } from '../resolvers.js';
import { forbiddenError, unauthenticatedError } from '../utils/errors.js';
import { gqlErrorResult, gqlSuccessResult } from '../utils/gqlResult.js';
import { contextSettingsFromGql } from './integrationContext.js';

const typeDefs = /* GraphQL */ `
  enum Integration {
    GOOGLE_CONTENT_SAFETY_API
    OPEN_AI
    ZENTROPI
  }

  type GoogleContentSafetyApiIntegrationApiCredential {
    apiKey: String!
  }

  type OpenAiIntegrationApiCredential {
    apiKey: String!
    csamClassifierApiKey: String
  }

  enum ZentropiModel {
    COPE_LATEST
    COPE_B_A4B
    COPE_B_S1
  }

  type ZentropiLabelerVersion {
    id: String!
    label: String!
    labelerId: String
    model: ZentropiModel
  }

  type ZentropiIntegrationApiCredential {
    apiKey: String!
    labelerVersions: [ZentropiLabelerVersion!]!
  }

  union IntegrationApiCredential =
    | GoogleContentSafetyApiIntegrationApiCredential
    | OpenAiIntegrationApiCredential
    | ZentropiIntegrationApiCredential
    | PluginIntegrationApiCredential

  type ModelCardField {
    label: String!
    value: String!
  }

  type ModelCardSubsection {
    title: String!
    fields: [ModelCardField!]!
  }

  type ModelCardSection {
    id: String!
    title: String!
    subsections: [ModelCardSubsection!]
    fields: [ModelCardField!]
  }

  type ModelCard {
    modelName: String!
    version: String!
    releaseDate: String
    sections: [ModelCardSection!]
  }

  type IntegrationMetadata {
    name: String!
    title: String!
    docsUrl: String!
    requiresConfig: Boolean!
    logoUrl: String
    logoWithBackgroundUrl: String
    modelCards: [ModelCard!]!
  }

  type PluginIntegrationApiCredential {
    credential: JSONObject!
  }

  type IntegrationConfig {
    name: String!
    "Whether a credential with a value has been saved, without exposing it."
    configured: Boolean!
    apiCredential: IntegrationApiCredential!
    modelCard: ModelCard!
    modelCards: [ModelCard!]!
    modelCardLearnMoreUrl: String
    title: String!
    docsUrl: String!
    requiresConfig: Boolean!
    logoUrl: String
    logoWithBackgroundUrl: String
    supportsCatalogRefresh: Boolean!
    catalogStatus: IntegrationCatalogStatus
    """
    Form fields declared by a plugin manifest. Empty for built-in integrations,
    which have custom forms.
    """
    configurationFields: [IntegrationConfigField!]!
  }

  enum IntegrationConfigFieldInputType {
    TEXT
    PASSWORD
    JSON
    ARRAY
    SELECT
  }

  type IntegrationConfigFieldOption {
    value: String!
    label: String!
  }

  type IntegrationConfigField {
    key: String!
    label: String!
    required: Boolean!
    inputType: IntegrationConfigFieldInputType!
    "Choices for SELECT fields; null otherwise."
    options: [IntegrationConfigFieldOption!]
    placeholder: String
    description: String
  }

  enum IntegrationCatalogRefreshStatus {
    NEVER_REFRESHED
    OK
    ERROR
  }

  input GoogleContentSafetyApiIntegrationApiCredentialInput {
    apiKey: String!
  }

  input OpenAiIntegrationApiCredentialInput {
    apiKey: String!
    csamClassifierApiKey: String
  }

  input ZentropiLabelerVersionInput {
    id: String!
    label: String!
    labelerId: String
    model: ZentropiModel
  }

  input ZentropiIntegrationApiCredentialInput {
    apiKey: String!
    labelerVersions: [ZentropiLabelerVersionInput!]
  }

  input IntegrationApiCredentialInput {
    googleContentSafetyApi: GoogleContentSafetyApiIntegrationApiCredentialInput
    openAi: OpenAiIntegrationApiCredentialInput
    zentropi: ZentropiIntegrationApiCredentialInput
  }

  input SetIntegrationConfigInput {
    apiCredential: IntegrationApiCredentialInput!
  }

  type SetIntegrationConfigSuccessResponse {
    config: IntegrationConfig!
  }

  type IntegrationNoInputCredentialsError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  type IntegrationConfigTooManyCredentialsError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  type IntegrationEmptyInputCredentialsError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union SetIntegrationConfigResponse =
    | SetIntegrationConfigSuccessResponse
    | IntegrationConfigTooManyCredentialsError
    | IntegrationNoInputCredentialsError
    | IntegrationEmptyInputCredentialsError

  type IntegrationConfigSuccessResult {
    config: IntegrationConfig
  }

  type IntegrationConfigUnsupportedIntegrationError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union IntegrationConfigQueryResponse =
    | IntegrationConfigSuccessResult
    | IntegrationConfigUnsupportedIntegrationError

  type Query {
    integrationConfig(name: String!): IntegrationConfigQueryResponse!
    availableIntegrations: [IntegrationMetadata!]!
  }

  input SetPluginIntegrationConfigInput {
    integrationId: String!
    credential: JSONObject!
  }

  type Mutation {
    setIntegrationConfig(
      input: SetIntegrationConfigInput!
    ): SetIntegrationConfigResponse!
    setPluginIntegrationConfig(
      input: SetPluginIntegrationConfigInput!
    ): SetIntegrationConfigResponse!
  }
`;

const IntegrationApiCredential: ResolverMap<
  TIntegrationConfigWithMetadata['apiCredential']
> = {
  __resolveType(it) {
    const integrationName = (it as { name?: string }).name ?? '';
    switch (integrationName) {
      case Integration.GOOGLE_CONTENT_SAFETY_API:
        return 'GoogleContentSafetyApiIntegrationApiCredential';
      case Integration.OPEN_AI:
        return 'OpenAiIntegrationApiCredential';
      case Integration.ZENTROPI:
        return 'ZentropiIntegrationApiCredential';
      default:
        return 'PluginIntegrationApiCredential';
    }
  },
};

const Query: GQLQueryResolvers = {
  async integrationConfig(_, { name }, context) {
    try {
      const user = context.getUser();
      if (user == null) {
        throw unauthenticatedError('Unauthenticated User');
      }
      if (!user.getPermissions().includes(UserPermission.MANAGE_ORG)) {
        throw forbiddenError(
          'User does not have permission to view integration configs',
        );
      }

      if (!getIntegrationRegistry().has(name)) {
        throw makeIntegrationConfigUnsupportedIntegrationError({
          shouldErrorSpan: true,
        });
      }

      const config =
        await context.dataSources.integrationAPI.getConfigWithMetadata(
          user.orgId,
          name,
        );

      return gqlSuccessResult(
        { config: config as GQLIntegrationConfig },
        'IntegrationConfigSuccessResult',
      );
    } catch (e: unknown) {
      if (
        isCoopErrorOfType(e, 'IntegrationConfigUnsupportedIntegrationError')
      ) {
        return gqlErrorResult(e);
      }

      throw e;
    }
  },
  async availableIntegrations(_, __, context) {
    const user = context.getUser();
    if (user == null) {
      throw unauthenticatedError('Unauthenticated User');
    }
    return context.dataSources.integrationAPI.getAvailableIntegrations();
  },
};

const fieldInputTypeToGql = {
  text: 'TEXT',
  password: 'PASSWORD',
  json: 'JSON',
  array: 'ARRAY',
  select: 'SELECT',
} as const satisfies Record<
  IntegrationConfigField['inputType'],
  GQLIntegrationConfigFieldInputType
>;

const PluginIntegrationApiCredential = {
  credential(it: TIntegrationConfigWithMetadata['apiCredential']) {
    return withoutContextSettings(it);
  },
};

const IntegrationConfig: GQLIntegrationConfigResolvers = {
  configurationFields(it) {
    const fields =
      getIntegrationRegistry().getManifest(it.name)?.configurationFields ?? [];
    return fields.map((field) => ({
      key: field.key,
      label: field.label,
      required: field.required,
      inputType: fieldInputTypeToGql[field.inputType],
      options:
        field.options?.map(({ value, label }) => ({ value, label })) ?? null,
      placeholder: field.placeholder ?? null,
      description: field.description ?? null,
    }));
  },
  supportsCatalogRefresh(it, _, context) {
    return context.services.SignalsService.supportsCatalogRefresh(it.name);
  },
  async catalogStatus(it, _, context) {
    const user = context.getUser();
    if (!user) return null;
    const status = await context.services.SignalsService.getPluginCatalogStatus(
      {
        orgId: user.orgId,
        integrationId: it.name,
      },
    );
    if (!status.supportsRefresh) return null;
    return {
      ...status,
      status: status.status ?? 'NEVER_REFRESHED',
    };
  },
};

const Mutation: GQLMutationResolvers = {
  async setIntegrationConfig(_, params, context) {
    try {
      const user = context.getUser();
      if (user == null) {
        throw unauthenticatedError('Unauthenticated User');
      }
      if (!user.getPermissions().includes(UserPermission.MANAGE_ORG)) {
        throw forbiddenError(
          'User does not have permission to update integration configs',
        );
      }
      const newConfig = await context.dataSources.integrationAPI.setConfig(
        params.input,
        user.orgId,
      );

      return gqlSuccessResult(
        { config: newConfig as GQLIntegrationConfig },
        'SetIntegrationConfigSuccessResponse',
      );
    } catch (e: unknown) {
      if (
        isCoopErrorOfType(e, [
          'IntegrationConfigTooManyCredentialsError',
          'IntegrationNoInputCredentialsError',
          'IntegrationEmptyInputCredentialsError',
        ])
      ) {
        return gqlErrorResult(e);
      }

      throw e;
    }
  },
  async setPluginIntegrationConfig(_, params, context) {
    try {
      const user = context.getUser();
      if (user == null) {
        throw unauthenticatedError('Unauthenticated User');
      }
      if (!user.getPermissions().includes(UserPermission.MANAGE_ORG)) {
        throw forbiddenError(
          'User does not have permission to update integration configs',
        );
      }
      const newConfig =
        await context.dataSources.integrationAPI.setConfigByIntegrationId(
          params.input.integrationId,
          params.input.credential,
          user.orgId,
          {
            contextSettings: contextSettingsFromGql(
              params.input.contextSettings,
            ),
            catalogRefreshInterval:
              params.input.catalogRefreshInterval ?? undefined,
          },
        );
      context.services.IntegrationContextSettingsService.invalidate(
        user.orgId,
        params.input.integrationId,
      );
      if (
        context.services.SignalsService.supportsCatalogRefresh(
          params.input.integrationId,
        )
      ) {
        await context.services.SignalsService.refreshPluginCatalog({
          orgId: user.orgId,
          integrationId: params.input.integrationId,
        }).catch(() => undefined);
      }

      return gqlSuccessResult(
        { config: newConfig as GQLIntegrationConfig },
        'SetIntegrationConfigSuccessResponse',
      );
    } catch (e: unknown) {
      if (
        isCoopErrorOfType(e, [
          'IntegrationConfigTooManyCredentialsError',
          'IntegrationNoInputCredentialsError',
          'IntegrationEmptyInputCredentialsError',
        ])
      ) {
        return gqlErrorResult(e);
      }

      throw e;
    }
  },
};

const zentropiModels: ReadonlySet<string> = new Set(
  Object.values(GQLZentropiModel),
);

const ZentropiLabelerVersion: GQLZentropiLabelerVersionResolvers = {
  // A stored model that this build does not offer (e.g. one saved by a newer
  // release) is reported as unset, so the integration settings stay loadable.
  model(it) {
    return it.model != null && zentropiModels.has(it.model) ? it.model : null;
  },
};

const resolvers = {
  IntegrationApiCredential,
  PluginIntegrationApiCredential,
  IntegrationConfig,
  ZentropiLabelerVersion,
  Query,
  Mutation,
};

export { typeDefs, resolvers };
