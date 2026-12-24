import { gql } from '@apollo/client';
import { useEffect, useId, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { useNavigate, useParams } from 'react-router';

import FullScreenLoading from '../../../components/common/FullScreenLoading';
import CoopButton from '../components/CoopButton';
import CoopModal from '../components/CoopModal';

import {
  GQLIntegrationApiCredential,
  GQLIntegrationConfigDocument,
  GQLIntegrationConfigFieldInputType,
  GQLUserPermission,
  namedOperations,
  useGQLIntegrationConfigQuery,
  useGQLPermissionGatedRouteLoggedInUserQuery,
  useGQLSetIntegrationConfigMutation,
  useGQLSetPluginIntegrationConfigMutation,
  type GQLGoogleContentSafetyApiIntegrationApiCredential,
  type GQLIntegrationCatalogRefreshInterval,
  type GQLModelCard,
  type GQLOpenAiIntegrationApiCredential,
  type GQLZentropiIntegrationApiCredential,
} from '../../../graphql/generated';
import {
  stripTypename,
  taggedUnionToOneOfInput,
} from '../../../graphql/inputHelpers';
import { userHasPermissions } from '../../../routing/permissions';
import { evictOrgSignals } from './integrationCatalogCache';
import IntegrationCatalogSection from './IntegrationCatalogSection';
import IntegrationConfigApiCredentialsSection from './IntegrationConfigApiCredentialsSection';
import IntegrationContextSettingsSection, {
  type IntegrationContextSetting,
} from './IntegrationContextSettingsSection';
import { INTEGRATION_LOGO_FALLBACKS } from './integrationLogos';
import ModelCardView from './ModelCardView';

gql`
  mutation SetIntegrationConfig($input: SetIntegrationConfigInput!) {
    setIntegrationConfig(input: $input) {
      ... on SetIntegrationConfigSuccessResponse {
        config {
          name
        }
      }
      ... on IntegrationConfigTooManyCredentialsError {
        title
      }
      ... on IntegrationNoInputCredentialsError {
        title
      }
      ... on IntegrationEmptyInputCredentialsError {
        title
      }
    }
  }

  mutation SetPluginIntegrationConfig(
    $input: SetPluginIntegrationConfigInput!
  ) {
    setPluginIntegrationConfig(input: $input) {
      ... on SetIntegrationConfigSuccessResponse {
        config {
          name
        }
      }
      ... on IntegrationConfigTooManyCredentialsError {
        title
      }
      ... on IntegrationNoInputCredentialsError {
        title
      }
      ... on IntegrationEmptyInputCredentialsError {
        title
      }
    }
  }

  query IntegrationConfig($name: String!) {
    integrationConfig(name: $name) {
      ... on IntegrationConfigSuccessResult {
        config {
          name
          title
          docsUrl
          requiresConfig
          configurationFields {
            key
            label
            required
            inputType
            options {
              value
              label
            }
            placeholder
            description
          }
          supportsCatalogRefresh
          catalogRefreshInterval
          contextOptions {
            kind
            defaultMode
            mode
            included
            maxCount
            defaultMaxCount
            maxCountLimit
          }
          catalogStatus {
            status
            version
            signalCount
            fetchedAt
            errorMessage
            signals {
              signalTypeId
              displayName
              subcategories {
                id
                label
              }
            }
          }
          logoUrl
          logoWithBackgroundUrl
          modelCards {
            modelName
            version
            releaseDate
            sections {
              id
              title
              subsections {
                title
                fields {
                  label
                  value
                }
              }
              fields {
                label
                value
              }
            }
          }
          modelCardLearnMoreUrl
          apiCredential {
            ... on GoogleContentSafetyApiIntegrationApiCredential {
              apiKey
            }
            ... on OpenAiIntegrationApiCredential {
              apiKey
              csamClassifierApiKey
            }
            ... on ZentropiIntegrationApiCredential {
              apiKey
              labelerVersions {
                id
                label
                labelerId
                model
              }
            }
            ... on PluginIntegrationApiCredential {
              credential
            }
          }
        }
      }
      ... on IntegrationConfigUnsupportedIntegrationError {
        title
      }
      ... on IntegrationConfigUnsupportedIntegrationError {
        title
      }
    }
  }
`;

/**
 * Each 3rd party integration has different API credential requirements.
 * Hive requires one API key per model (aka 'project'). Others require
 * an API Key and a separate API User string. Etc...
 * This function returns an empty API credential config (type is
 * IntegrationConfigApiCredential), so the UI can display the proper empty inputs.
 */
export function getNewEmptyApiKey(name: string): GQLIntegrationApiCredential {
  switch (name) {
    case 'GOOGLE_CONTENT_SAFETY_API': {
      return {
        __typename: 'GoogleContentSafetyApiIntegrationApiCredential',
        apiKey: '',
      };
    }
    case 'OPEN_AI': {
      return {
        __typename: 'OpenAiIntegrationApiCredential',
        apiKey: '',
        csamClassifierApiKey: '',
      };
    }
    case 'ZENTROPI': {
      return {
        __typename: 'ZentropiIntegrationApiCredential',
        apiKey: '',
        labelerVersions: [],
      };
    }
    default: {
      return {
        __typename: 'PluginIntegrationApiCredential',
        credential: {},
      };
    }
  }
}

const INVALID_JSON = Symbol('invalid JSON');

/** JSON fields hold JSON text while editing, so `[]` here is never blank. */
function isBlankFieldValue(value: unknown): boolean {
  return (
    value == null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** JSON fields are edited as text; saved config holds the parsed value. */
function parseJsonField<T>(value: T): T | typeof INVALID_JSON {
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return INVALID_JSON;
  }
}

/**
 * The model cards for an integration. A single-model integration shows its one
 * card directly; a multi-model integration shows one tab per model, each
 * opening that model's card. Tab labels are the model names, so the integration
 * name is never repeated.
 */
function IntegrationModelCards({ cards }: { cards: readonly GQLModelCard[] }) {
  const [activeIndex, setActiveIndex] = useState(0);
  const baseId = useId();
  const card = cards[activeIndex] ?? cards[0];
  const subheader = [card.version, card.releaseDate]
    .filter(Boolean)
    .join(' · ');
  const multiModel = cards.length > 1;
  const tabId = (index: number) => `${baseId}-tab-${index}`;
  const panelId = (index: number) => `${baseId}-panel-${index}`;

  // Roving-tabindex arrow-key navigation per the WAI-ARIA tabs pattern.
  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const last = cards.length - 1;
    let next: number | undefined;
    if (event.key === 'ArrowRight') {
      next = activeIndex === last ? 0 : activeIndex + 1;
    } else if (event.key === 'ArrowLeft') {
      next = activeIndex === 0 ? last : activeIndex - 1;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = last;
    }
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    setActiveIndex(next);
    document.getElementById(tabId(next))?.focus();
  };

  const panelProps = multiModel
    ? {
        role: 'tabpanel' as const,
        id: panelId(activeIndex),
        'aria-labelledby': tabId(activeIndex),
        tabIndex: 0,
      }
    : {};

  return (
    <div className="overflow-hidden bg-white border border-solid rounded-2xl border-slate-200">
      {multiModel && (
        <div
          role="tablist"
          aria-label="Model cards"
          className="flex border-0 border-b border-solid border-slate-200"
        >
          {cards.map((c, index) => (
            <button
              key={`${c.modelName}-${c.version}`}
              id={tabId(index)}
              type="button"
              role="tab"
              aria-selected={index === activeIndex}
              // Only the active tab's panel is rendered, so only it has a
              // valid aria-controls target.
              aria-controls={index === activeIndex ? panelId(index) : undefined}
              tabIndex={index === activeIndex ? 0 : -1}
              onClick={() => setActiveIndex(index)}
              onKeyDown={onTabKeyDown}
              className={`px-5 py-3 text-sm font-semibold bg-transparent border-0 cursor-pointer ${
                index === activeIndex
                  ? 'text-zinc-900 border-b-2 border-solid border-indigo-500'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              {c.modelName}
            </button>
          ))}
        </div>
      )}
      <div className="px-5 pt-3 pb-2" {...panelProps}>
        {multiModel ? (
          <>
            {subheader !== '' && (
              <div className="mb-1 text-sm text-zinc-500">{subheader}</div>
            )}
            <ModelCardView card={card} hideHeader />
          </>
        ) : (
          <ModelCardView card={card} />
        )}
      </div>
    </div>
  );
}

export default function IntegrationConfigForm() {
  const { name } = useParams<{ name: string | undefined }>();
  if (name == null) {
    throw Error('Integration name not provided');
  }
  // Cast back to upper case (see lowercase cast in IntegrationCard.tsx)
  const integrationName = name.toUpperCase();
  const navigate = useNavigate();

  const [modalVisible, setModalVisible] = useState(false);
  const [apiCredential, setApiCredential] = useState(
    getNewEmptyApiKey(integrationName),
  );
  const [contextSettings, setContextSettings] = useState<
    IntegrationContextSetting[]
  >([]);
  const [catalogRefreshInterval, setCatalogRefreshInterval] = useState<
    GQLIntegrationCatalogRefreshInterval | undefined
  >(undefined);

  const showModal = () => setModalVisible(true);
  const hideModal = () => setModalVisible(false);

  const [setConfig, setConfigMutationParams] =
    useGQLSetIntegrationConfigMutation({
      onError: () => {
        showModal();
      },
      onCompleted: () => showModal(),
    });
  const [setPluginConfig, setPluginConfigMutationParams] =
    useGQLSetPluginIntegrationConfigMutation({
      onError: () => {
        showModal();
      },
      onCompleted: () => showModal(),
      update: (cache, { data: mutationData }) => {
        if (
          mutationData?.setPluginIntegrationConfig.__typename ===
          'SetIntegrationConfigSuccessResponse'
        ) {
          evictOrgSignals(cache);
        }
      },
    });
  const mutationError =
    setConfigMutationParams.error ?? setPluginConfigMutationParams.error;
  const mutationLoading =
    setConfigMutationParams.loading || setPluginConfigMutationParams.loading;

  const {
    loading,
    error: configQueryError,
    data,
  } = useGQLIntegrationConfigQuery({
    variables: { name: integrationName },
  });
  const response = data?.integrationConfig;

  switch (response?.__typename) {
    case 'IntegrationConfigSuccessResult': {
      break;
    }
    case 'IntegrationConfigUnsupportedIntegrationError': {
      throw new Error('This config is not supported yet');
    }
    case undefined: {
      // Case where nothing has been returned from the query
      // yet (as in it's loading, etc), so just continue
      break;
    }
  }

  const userQueryParams = useGQLPermissionGatedRouteLoggedInUserQuery();
  const userQueryLoading = userQueryParams.loading;
  const userQueryError = userQueryParams.error;
  const permissions = userQueryParams.data?.me?.permissions;

  /**
   * If editing an existing config and the INTEGRATION_CONFIG_QUERY
   * has finished, reset the state values to whatever the query returned
   */
  useEffect(() => {
    if (response?.config != null) {
      const cred = response.config.apiCredential;
      if (cred.__typename === 'PluginIntegrationApiCredential') {
        const jsonKeys = new Set(
          response.config.configurationFields
            .filter(
              (field) =>
                field.inputType === GQLIntegrationConfigFieldInputType.Json,
            )
            .map((field) => field.key),
        );
        // JSON fields are edited as JSON text, so a saved string like "trust"
        // must come back quoted to round-trip.
        setApiCredential({
          __typename: 'PluginIntegrationApiCredential',
          credential: Object.fromEntries(
            Object.entries(cred.credential ?? {}).map(([key, value]) => [
              key,
              jsonKeys.has(key) ? JSON.stringify(value) : value,
            ]),
          ),
        });
      } else {
        setApiCredential(cred);
      }
      setContextSettings(
        response.config.contextOptions.map((option) => ({
          kind: option.kind,
          mode: option.mode,
          maxCount: option.maxCount ?? null,
        })),
      );
      setCatalogRefreshInterval(
        response.config.catalogRefreshInterval ?? undefined,
      );
    }
  }, [response]);

  if (configQueryError || userQueryError) {
    return <div />;
  }
  if (loading || userQueryLoading) {
    return <FullScreenLoading />;
  }

  const apiConfig =
    response?.__typename === 'IntegrationConfigSuccessResult'
      ? response.config
      : undefined;
  const formattedName = apiConfig?.title ?? integrationName.replace(/_/g, ' ');
  const logo = apiConfig
    ? (apiConfig.logoUrl ??
      INTEGRATION_LOGO_FALLBACKS[apiConfig.name]?.logo ??
      '')
    : '';

  const canEditConfig = userHasPermissions(permissions, [
    GQLUserPermission.ManageOrg,
  ]);

  const mappedApiCredential = taggedUnionToOneOfInput(apiCredential, {
    GoogleContentSafetyApiIntegrationApiCredential: 'googleContentSafetyApi',
    OpenAiIntegrationApiCredential: 'openAi',
    ZentropiIntegrationApiCredential: 'zentropi',
    PluginIntegrationApiCredential: 'pluginCredential',
  });

  const isPluginIntegration = ![
    'GOOGLE_CONTENT_SAFETY_API',
    'OPEN_AI',
    'ZENTROPI',
  ].includes(integrationName);
  const configurationFields = apiConfig?.configurationFields ?? [];
  const jsonFieldKeys = new Set(
    configurationFields
      .filter(
        (field) => field.inputType === GQLIntegrationConfigFieldInputType.Json,
      )
      .map((field) => field.key),
  );
  const contextOptions = apiConfig?.contextOptions ?? [];
  const pluginCredential =
    apiCredential.__typename === 'PluginIntegrationApiCredential'
      ? (apiCredential.credential ?? {})
      : {};
  const validationMessage = (() => {
    if (isPluginIntegration) {
      const missing = configurationFields.find(
        (field) =>
          field.required && isBlankFieldValue(pluginCredential[field.key]),
      );
      if (missing) {
        return `Please enter ${missing.label}`;
      }
      const invalidJson = configurationFields.find(
        (field) =>
          jsonFieldKeys.has(field.key) &&
          !isBlankFieldValue(pluginCredential[field.key]) &&
          parseJsonField(pluginCredential[field.key]) === INVALID_JSON,
      );
      if (invalidJson) {
        return `${invalidJson.label} must be valid JSON`;
      }
      const invalidCount = contextOptions.find((option) => {
        if (option.maxCountLimit == null) {
          return false;
        }
        const setting = contextSettings.find(
          (candidate) => candidate.kind === option.kind,
        );
        return (
          setting?.maxCount != null &&
          (!Number.isInteger(setting.maxCount) ||
            setting.maxCount < 1 ||
            (option.maxCountLimit != null &&
              setting.maxCount > option.maxCountLimit))
        );
      });
      if (invalidCount) {
        return invalidCount.maxCountLimit != null
          ? `Max messages must be between 1 and ${invalidCount.maxCountLimit}`
          : 'Max messages must be a whole number of at least 1';
      }
      return undefined;
    }
    if (
      'googleContentSafetyApi' in mappedApiCredential &&
      !(
        mappedApiCredential[
          'googleContentSafetyApi'
        ] as GQLGoogleContentSafetyApiIntegrationApiCredential
      ).apiKey
    ) {
      return 'Please input the Google Content Safety API key';
    }

    if ('openAi' in mappedApiCredential) {
      const openAi = mappedApiCredential[
        'openAi'
      ] as GQLOpenAiIntegrationApiCredential;
      // The Moderation API key and the CSAM Classifier key are independent
      // (they may belong to different OpenAI orgs), so either one alone is a
      // valid configuration.
      if (!openAi.apiKey && !openAi.csamClassifierApiKey) {
        return 'Please input the OpenAI API key or CSAM Classifier API key';
      }
    }

    if (
      'zentropi' in mappedApiCredential &&
      !(mappedApiCredential['zentropi'] as GQLZentropiIntegrationApiCredential)
        .apiKey
    ) {
      return 'Please input the Zentropi API key';
    }

    if (
      'zentropi' in mappedApiCredential &&
      (
        mappedApiCredential['zentropi'] as GQLZentropiIntegrationApiCredential
      ).labelerVersions.some((it) => !it.id || !it.label)
    ) {
      return 'Please input the version ID and name for each Zentropi labeler version';
    }

    return undefined;
  })();

  const saveButton = (
    <CoopButton
      title="Save"
      loading={mutationLoading}
      onClick={async () => {
        const refetchQueries = [
          namedOperations.Query.MyIntegrations,
          {
            query: GQLIntegrationConfigDocument,
            variables: { name: integrationName },
          },
        ];
        if (isPluginIntegration) {
          // Blank optional fields are omitted so plugins see them as unset.
          const optionalKeys = new Set(
            configurationFields
              .filter((field) => !field.required)
              .map((field) => field.key),
          );
          const cred = Object.fromEntries(
            Object.entries(pluginCredential)
              .filter(
                ([key, value]) =>
                  key !== 'name' &&
                  !(optionalKeys.has(key) && isBlankFieldValue(value)),
              )
              .map(([key, value]) => {
                const parsed = jsonFieldKeys.has(key)
                  ? parseJsonField(value)
                  : value;
                return [key, parsed === INVALID_JSON ? value : parsed];
              }),
          );
          await setPluginConfig({
            variables: {
              input: {
                integrationId: integrationName,
                credential: cred,
                ...(contextOptions.length > 0
                  ? {
                      contextSettings: contextSettings.map(
                        ({ kind, mode, maxCount }) => ({
                          kind,
                          mode,
                          maxCount,
                        }),
                      ),
                    }
                  : {}),
                ...(apiConfig?.supportsCatalogRefresh &&
                catalogRefreshInterval != null
                  ? { catalogRefreshInterval }
                  : {}),
              },
            },
            refetchQueries,
          });
        } else {
          await setConfig({
            variables: {
              input: {
                apiCredential: stripTypename(mappedApiCredential),
              },
            },
            refetchQueries,
          });
        }
      }}
      disabled={!canEditConfig || validationMessage != null}
      disabledTooltipTitle={validationMessage}
    />
  );

  const [modalTitle, modalBody, modalButtonText] =
    mutationError == null
      ? [
          `${formattedName} Config Saved`,
          `Your ${formattedName} Config was successfully saved!`,
          'Done',
        ]
      : [
          `Error Saving ${formattedName} Config`,
          `We encountered an error trying to save your ${formattedName} Config. Please try again.`,
          'OK',
        ];

  const onHideModal = () => {
    hideModal();
    if (mutationError == null) {
      navigate(-1);
    }
  };

  const modal = (
    <CoopModal
      title={modalTitle}
      visible={modalVisible}
      onClose={onHideModal}
      footer={[
        {
          title: modalButtonText,
          onClick: onHideModal,
          type: 'primary',
        },
      ]}
    >
      {modalBody}
    </CoopModal>
  );

  const headerSubtitle = (
    integrationName: string,
    formattedName: string,
  ): React.ReactNode | string | undefined => {
    switch (integrationName) {
      case 'GOOGLE_CONTENT_SAFETY_API':
        return (
          <>
            The Content Safety API is an AI classifier which issues a Child
            Safety prioritization recommendation on content sent to it. Content
            Safety API users must conduct their own manual review in order to
            determine whether to take action on the content, and comply with
            applicable local reporting laws. Apply for API keys{' '}
            <a
              href="https://protectingchildren.google/tools-for-partners/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 hover:underline"
            >
              here
            </a>{' '}
            and mention in your application that you are using the Coop
            moderation tool. Upon reviewing your application, Google will be
            back in touch shortly to take the application forward if you
            qualify.
          </>
        );
      case 'OPEN_AI':
        return `The ${formattedName} integration requires one API Key.`;
      default:
        return undefined;
    }
  };

  const modelCards = response?.config?.modelCards ?? [];
  const primaryModelCard = modelCards[0];
  const apiModelCardLearnMoreUrl = response?.config?.modelCardLearnMoreUrl;
  const hasModelCard = primaryModelCard != null;

  return (
    <div className="flex flex-col text-start">
      <Helmet>
        <title>{formattedName} Integration</title>
      </Helmet>
      <div className="flex flex-col justify-between w-4/5 mb-4">
        <div className="flex items-center gap-3 mb-1">
          <div className="w-12 h-12 rounded-full bg-slate-200 flex items-center justify-center shrink-0 overflow-hidden">
            <img src={logo} alt="" className="w-full h-full object-contain" />
          </div>
          <div className="text-2xl font-bold">{`${formattedName} Integration`}</div>
        </div>
        {!hasModelCard && (
          <div className="mb-4 text-base text-zinc-900">
            {headerSubtitle(integrationName, formattedName)}
          </div>
        )}
      </div>

      {primaryModelCard != null ? (
        <div className="flex flex-col lg:flex-row gap-8 w-full max-w-7xl">
          <div className="flex flex-col flex-1 min-w-0">
            {/* Keyed by integration so the active tab resets when the form is
                reused for a different integration. */}
            <IntegrationModelCards key={integrationName} cards={modelCards} />
          </div>
          <div className="flex flex-col lg:w-96 shrink-0">
            {apiModelCardLearnMoreUrl != null && (
              <a
                href={apiModelCardLearnMoreUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-blue-600 hover:underline mb-4 inline-flex items-center gap-1"
              >
                <span className="align-middle">ⓘ</span>
                <span>Learn more about how to read model cards</span>
              </a>
            )}
            <div className="font-semibold text-zinc-800 mb-2">
              Configuration
            </div>
            <div className="text-sm text-zinc-600 mb-3">
              Configure your integration settings below.
            </div>
            <IntegrationConfigApiCredentialsSection
              name={integrationName}
              apiCredential={apiCredential}
              savedApiCredential={apiConfig?.apiCredential}
              setApiCredential={(cred: GQLIntegrationApiCredential) =>
                setApiCredential(cred)
              }
              configurationFields={configurationFields}
              compact
            />
            {isPluginIntegration && (
              <IntegrationContextSettingsSection
                options={contextOptions}
                value={contextSettings}
                onChange={setContextSettings}
                disabled={!canEditConfig}
              />
            )}
            {apiConfig?.supportsCatalogRefresh && (
              <IntegrationCatalogSection
                integrationId={integrationName}
                catalogStatus={apiConfig.catalogStatus}
                refreshInterval={catalogRefreshInterval}
                onRefreshIntervalChange={setCatalogRefreshInterval}
                canEditConfig={canEditConfig}
                disabledReason={validationMessage}
              />
            )}
            <div className="mt-6 border-t border-slate-200 pt-5">
              {saveButton}
            </div>
          </div>
        </div>
      ) : (
        <>
          <IntegrationConfigApiCredentialsSection
            name={integrationName}
            apiCredential={apiCredential}
            savedApiCredential={apiConfig?.apiCredential}
            setApiCredential={(cred: GQLIntegrationApiCredential) =>
              setApiCredential(cred)
            }
            configurationFields={configurationFields}
          />
          {isPluginIntegration && (
            <IntegrationContextSettingsSection
              options={contextOptions}
              value={contextSettings}
              onChange={setContextSettings}
              disabled={!canEditConfig}
            />
          )}
          {apiConfig?.supportsCatalogRefresh && (
            <IntegrationCatalogSection
              integrationId={integrationName}
              catalogStatus={apiConfig.catalogStatus}
              refreshInterval={catalogRefreshInterval}
              onRefreshIntervalChange={setCatalogRefreshInterval}
              canEditConfig={canEditConfig}
              disabledReason={validationMessage}
            />
          )}
          <div className="mt-6 border-t border-slate-200 pt-5">
            {saveButton}
          </div>
        </>
      )}
      {modal}
    </div>
  );
}
