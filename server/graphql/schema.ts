/* eslint-disable max-lines */
import { mergeTypeDefs } from '@graphql-tools/merge';
import { Kind, parse } from 'graphql';

import { setOwn } from '../utils/misc.js';
import { typeDefs as actionTypeDefs } from './modules/action.js';
import { typeDefs as actionStatisticsTypeDefs } from './modules/actionStatistics.js';
import { typeDefs as apiKeyTypeDefs } from './modules/apiKey.js';
import { typeDefs as authenticationTypeDefs } from './modules/authentication.js';
import { typeDefs as backtestTypeDefs } from './modules/backtest.js';
import { typeDefs as contentTypeTypeDefs } from './modules/contentType.js';
import { typeDefs as genericTypeDefs } from './modules/generic.js';
import { typeDefs as hashBanksTypeDefs } from './modules/hashBanks/schema.js';
import { typeDefs as insightsTypeDefs } from './modules/insights.js';
import { typeDefs as integrationTypeDefs } from './modules/integration.js';
import { typeDefs as investigationTypeDefs } from './modules/investigation.js';
import { typeDefs as itemTypeTypeDefs } from './modules/itemType.js';
import { typeDefs as locationBankTypeDefs } from './modules/locationBank.js';
import { typeDefs as manualReviewToolTypeDefs } from './modules/manualReviewTool.js';
import { typeDefs as moderationActivityTypeDefs } from './modules/moderationActivity.js';
import { typeDefs as ncmecTypeDefs } from './modules/ncmec.js';
import { typeDefs as orgTypeDefs } from './modules/org.js';
import { typeDefs as policyTypeDefs } from './modules/policy.js';
import { typeDefs as reportingTypeDefs } from './modules/reporting.js';
import { typeDefs as reportingRulesTypeDefs } from './modules/reportingRule.js';
import { typeDefs as retroactionTypeDefs } from './modules/retroaction.js';
import { typeDefs as rolesTypeDefs } from './modules/roles.js';
import { typeDefs as routingRulesTypeDefs } from './modules/routingRule.js';
import { typeDefs as ruleTypeDefs } from './modules/rule.js';
import { typeDefs as signalTypeDefs } from './modules/signal.js';
import { typeDefs as spotTestTypeDefs } from './modules/spotTest.js';
import { typeDefs as textBankTypeDefs } from './modules/textBank.js';
import { typeDefs as userTypeDefs } from './modules/user.js';

/**
 * GraphQL Schema
 */
const typeDefs = /* GraphQL */ `
  enum RuleEnvironment {
    BACKGROUND
    BACKTEST
    LIVE
    MANUAL
    RETROACTION
  }

  enum ForgotPasswordError {
    USER_NOT_FOUND
    OTHER
  }

  enum MutateActionError {
    ACTION_NAME_EXISTS
  }

  # !! IMPORTANT: when you add a value here, also add it to FieldType and SignalInputType !!
  enum ScalarType {
    USER_ID
    ID
    STRING
    BOOLEAN
    NUMBER
    AUDIO
    IMAGE
    VIDEO
    MEDIA
    DATETIME
    GEOHASH
    RELATED_ITEM
    URL
    POLICY_ID
    IP_ADDRESS
    EMAIL_ADDRESS
  }

  # This is equivalent to ScalarType, but with 'FULL_ITEM' added
  enum SignalInputType {
    USER_ID
    ID
    STRING
    BOOLEAN
    NUMBER
    AUDIO
    IMAGE
    VIDEO
    MEDIA
    DATETIME
    GEOHASH
    RELATED_ITEM
    URL
    FULL_ITEM
    POLICY_ID
    IP_ADDRESS
    EMAIL_ADDRESS
  }

  # !! IMPORTANT: when you add a value here, also add it to FieldType !!
  enum ContainerType {
    ARRAY
    MAP
  }

  enum FieldType {
    USER_ID
    ID
    STRING
    BOOLEAN
    NUMBER
    AUDIO
    IMAGE
    VIDEO
    MEDIA
    DATETIME
    GEOHASH
    ARRAY
    MAP
    RELATED_ITEM
    URL
    POLICY_ID
    IP_ADDRESS
    EMAIL_ADDRESS
  }

  enum Language {
    ABKHAZIAN
    AFAR
    AFRIKAANS
    AKAN
    ALBANIAN
    AMHARIC
    ARABIC
    ARAGONESE
    ARMENIAN
    ASSAMESE
    AVARIC
    AVESTAN
    AYMARA
    AZERBAIJANI
    AZERI
    BAMBARA
    BASHKIR
    BASQUE
    BELARUSIAN
    BENGALI
    BIHARI
    BISLAMA
    BOKMAL
    BOSNIAN
    BRETON
    BULGARIAN
    BURMESE
    CATALAN
    CEBUANO
    CENTRAL_KHMER
    CHAMORRO
    CHECHEN
    CHINESE
    CHURCH_SLAVIC
    CHUVASH
    CORNISH
    CORSICAN
    CREE
    CROATIAN
    CZECH
    DANISH
    DHIVEHI
    DUTCH
    DZONGKHA
    ENGLISH
    ESPERANTO
    ESTONIAN
    EWE
    FAROESE
    FARSI
    FIJIAN
    FINNISH
    FLEMISH
    FRENCH
    FULAH
    GAELIC
    GALICIAN
    GANDA
    GEORGIAN
    GERMAN
    GREEK
    GUARANI
    GUJARATI
    HAITIAN
    HAUSA
    HAWAIIAN
    HEBREW
    HERERO
    HINDI
    HIRI_MOTU
    HUNGARIAN
    ICELANDIC
    IDO
    IGBO
    INDONESIAN
    INTERLINGUA
    INUKTITUT
    INUPIAQ
    IRISH
    ITALIAN
    JAPANESE
    JAVANESE
    KALAALLISUT
    KANNADA
    KANURI
    KASHMIRI
    KAZAKH
    KIKUYU
    KINYARWANDA
    KOMI
    KONGO
    KOREAN
    KUANYAMA
    KURDISH
    KYRGYZ
    LAO
    LATIN
    LATVIAN
    LIMBURGAN
    LINGALA
    LITHUANIAN
    LUBA_KATANGA
    LUXEMBOURGISH
    MACEDONIAN
    MALAGASY
    MALAY
    MALAYALAM
    MALTESE
    MANX
    MAORI
    MARATHI
    MARSHALLESE
    MOLDOVIAN
    MONGOLIAN
    NAURU
    NAVAJO
    NDONGA
    NEPALI
    NORTH_NDEBELE
    NORTHERN_SAMI
    NORWEGIAN
    NYANJA
    OCCITAN
    OJIBWA
    ORIYA
    OROMO
    OSSETIAN
    PALI
    PASHTO
    PERSIAN
    PIDGIN
    POLISH
    PORTUGUESE
    PUNJABI
    QUECHUA
    ROMANIAN
    ROMANSH
    RUNDI
    RUSSIAN
    SAMOAN
    SANGO
    SANSKRIT
    SARDINIAN
    SERBIAN
    SHONA
    SICHUAN_YI
    SINDHI
    SINHALESE
    SLOVAK
    SLOVENE
    SOMALI
    SOUTH_NDEBELE
    SOUTHERN_SOTHO
    SPANISH
    SUNDANESE
    SWAHILI
    SWATI
    SWEDISH
    TAGALOG
    TAHITIAN
    TAJIK
    TAMIL
    TATAR
    TELUGU
    THAI
    TIBETAN
    TIGRINYA
    TONGA
    TSONGA
    TSWANA
    TURKISH
    TURKMEN
    TWI
    UKRAINIAN
    URDU
    UYGHUR
    UZBEK
    VENDA
    VIETNAMESE
    VOLAPUK
    WALLOON
    WELSH
    WESTERN_FRISIAN
    WOLOF
    XHOSA
    YIDDISH
    YORUBA
    ZHUANG
    ZULU
  }

  type InviteUserToken {
    token: String!
    email: String!
    role: UserRole!
    orgId: String!
    samlEnabled: Boolean!
  }

  type InviteUserTokenSuccessResponse {
    tokenData: InviteUserToken!
  }

  type InviteUserTokenExpiredError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  type InviteUserTokenMissingError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union InviteUserTokenResponse =
    | InviteUserTokenSuccessResponse
    | InviteUserTokenExpiredError
    | InviteUserTokenMissingError

  type MatchingBanks {
    textBanks: [TextBank!]!
    locationBanks: [LocationBank!]!
    hashBanks: [HashBank!]!
  }

  enum LoginMethod {
    PASSWORD
    SAML
  }

  input SignUpInput {
    email: String!
    password: String
    loginMethod: LoginMethod!
    firstName: String!
    lastName: String!
    orgId: String!
    role: UserRole
    inviteUserToken: String
  }

  type SignUpSuccessResponse {
    data: User
  }

  type SignUpUserExistsError implements Error {
    title: String!
    status: Int!
    type: [String!]!
    pointer: String
    detail: String
    requestId: String
  }

  union SignUpResponse = SignUpSuccessResponse | SignUpUserExistsError

  type CountByDay {
    date: Date!
    count: Int!
  }

  type CountByPolicyByDay {
    date: Date!
    count: Int!
    policy: CountByPolicyByDayPolicy!
  }

  type CountByPolicyByDayPolicy {
    id: ID!
    name: String!
  }

  type CountByTagByDay {
    date: Date!
    count: Int!
    tag: String!
  }

  type CountByActionByDay {
    date: Date!
    count: Int!
    action: CountByActionByDayAction!
  }

  type CountByActionByDayAction {
    name: String!
    id: ID!
  }

  type CountByDecisionTypeByDay {
    date: Date!
    count: Int!
    decisionType: String!
  }

  type AllRuleInsights {
    totalSubmissionsByDay: [CountByDay!]!
    actionedSubmissionsByDay: [CountByDay!]!
    actionedSubmissionsByPolicyByDay: [CountByPolicyByDay!]!
    actionedSubmissionsByTagByDay: [CountByTagByDay!]!
    actionedSubmissionsByActionByDay: [CountByActionByDay!]!
  }

  input SendPasswordResetInput {
    email: String!
  }

  input ResetPasswordInput {
    token: String!
    newPassword: String!
  }

  input UpdateRoleInput {
    id: ID!
    role: UserRole!
  }

  input InviteUserInput {
    email: String!
    role: UserRole!
  }

  type PendingInvite {
    id: ID!
    email: String!
    role: UserRole!
    createdAt: DateTime!
  }

  directive @publicResolver on FIELD_DEFINITION

  # Root operations require authentication. A non-empty list requires at least
  # one listed permission.
  # Keep resource-specific checks in the resolver or service.
  directive @requiresPermissions(
    anyOf: [UserPermission!]!
    message: String
  ) on FIELD_DEFINITION

  type PasswordRequirements {
    minLength: Int!
  }

  type Query {
    myOrg: Org @requiresPermissions(anyOf: [])
    userFromToken(token: String!): ID @requiresPermissions(anyOf: [])
    inviteUserToken(token: String!): InviteUserTokenResponse! @publicResolver
    allRuleInsights: AllRuleInsights @requiresPermissions(anyOf: [])
    isWarehouseAvailable: Boolean! @requiresPermissions(anyOf: [])
    passwordRequirements: PasswordRequirements! @publicResolver
  }

  type Mutation {
    # TODO: secure these; figure out where they should go
    # (auth module? user module? org module?)
    signUp(input: SignUpInput!): SignUpResponse! @publicResolver
    sendPasswordReset(input: SendPasswordResetInput!): Boolean! @publicResolver
    resetPassword(input: ResetPasswordInput!): Boolean! @publicResolver
    generatePasswordResetToken(userId: ID!): String
      @requiresPermissions(
        anyOf: [MANAGE_USERS]
        message: "User does not have permission to generate password reset tokens"
      )
    updateRole(input: UpdateRoleInput!): Boolean @requiresPermissions(anyOf: [])
    inviteUser(input: InviteUserInput!): String
      @requiresPermissions(
        anyOf: [MANAGE_USERS]
        message: "User does not have permission to invite users"
      )
    deleteInvite(id: ID!): Boolean
      @requiresPermissions(
        anyOf: [MANAGE_USERS]
        message: "User does not have permission to delete invites"
      )
    approveUser(id: ID!): Boolean
      @requiresPermissions(
        anyOf: [MANAGE_USERS]
        message: "User does not have permission to approve users"
      )
    rejectUser(id: ID!): Boolean
      @requiresPermissions(
        anyOf: [MANAGE_USERS]
        message: "User does not have permission to reject users"
      )
  }
`;

export function mergeSchemaModules(modules: readonly string[]) {
  const documents = modules.map((source) => parse(source));
  const definitions = documents.flatMap((document) => document.definitions);
  // GraphQL Tools fills in the default name for each unmapped operation.
  const operationTypes = {
    query: 'Query',
    mutation: 'Mutation',
    subscription: 'Subscription',
  };
  for (const definition of definitions) {
    if (
      definition.kind === Kind.SCHEMA_DEFINITION ||
      definition.kind === Kind.SCHEMA_EXTENSION
    ) {
      for (const { operation, type } of definition.operationTypes ?? []) {
        setOwn(operationTypes, operation, type.name.value);
      }
    }
  }
  const rootTypes = new Set(Object.values(operationTypes));
  const rootFields = new Set<string>();

  // Check before merging, which can silently collapse identical declarations.
  for (const definition of definitions) {
    if (
      (definition.kind !== Kind.OBJECT_TYPE_DEFINITION &&
        definition.kind !== Kind.OBJECT_TYPE_EXTENSION) ||
      !rootTypes.has(definition.name.value)
    ) {
      continue;
    }

    for (const field of definition.fields ?? []) {
      const name = `${definition.name.value}.${field.name.value}`;
      if (rootFields.has(name)) {
        throw new Error(`Duplicate root field ${name}`);
      }
      rootFields.add(name);
    }
  }

  return mergeTypeDefs(documents);
}

export default mergeSchemaModules([
  typeDefs,
  genericTypeDefs,
  // Modules
  actionStatisticsTypeDefs,
  actionTypeDefs,
  apiKeyTypeDefs,
  authenticationTypeDefs,
  backtestTypeDefs,
  contentTypeTypeDefs,
  hashBanksTypeDefs,
  insightsTypeDefs,
  integrationTypeDefs,
  investigationTypeDefs,
  itemTypeTypeDefs,
  locationBankTypeDefs,
  manualReviewToolTypeDefs,
  moderationActivityTypeDefs,
  ncmecTypeDefs,
  orgTypeDefs,
  policyTypeDefs,
  reportingRulesTypeDefs,
  reportingTypeDefs,
  retroactionTypeDefs,
  rolesTypeDefs,
  routingRulesTypeDefs,
  ruleTypeDefs,
  signalTypeDefs,
  spotTestTypeDefs,
  textBankTypeDefs,
  userTypeDefs,
]);
