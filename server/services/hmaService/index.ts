/* eslint-disable max-lines */
import { type JsonValue } from 'type-fest';
import { FormData } from 'undici';

import type { Dependencies } from '../../iocContainer/index.js';
import { inject } from '../../iocContainer/utils.js';
import { jsonStringify } from '../../utils/encoding.js';
import { isUniqueViolationError } from '../../utils/kysely.js';
import { getOwn } from '../../utils/misc.js';
import { makeMatchingBankNameExistsError } from '../moderationConfigService/modules/MatchingBankOperations.js';
import type { HashBank } from './dbTypes.js';
import { HashBankUserError, HmaRequestError } from './errors.js';
import { HashBankService } from './hashBankService.js';

// Export types for external use
export type { HashBank } from './dbTypes.js';
export { HashBankUserError, HmaRequestError } from './errors.js';
export { HashBankService } from './hashBankService.js';

export type ContentType = 'photo' | 'video';

export interface BankContentResponse {
  id: number;
  signals: Record<string, string>;
}

/** The metadata HMA stores with an item added to a bank. */
export interface BankContentMetadata {
  content_id?: string;
  content_uri?: string;
  json?: Record<string, unknown>;
}

export interface BankMatch {
  bank_content_id: number;
  distance: string;
}

export interface BankMatches {
  [bankName: string]: BankMatch[];
}

export interface LookupResponse {
  [bankName: string]: BankMatch[] | undefined;
}

// A clip_float embedding is always 4096 hex characters.
const CLIP_EMBEDDING_LENGTH = 4096;

/** HMA names of the given banks that any of the hashes matches. */
export async function matchHashes(
  hmaService: Pick<HmaService, 'checkImageMatchWithDetails'>,
  hmaNames: string[],
  hashes: Readonly<Record<string, string>>,
): Promise<Set<string>> {
  const results = await Promise.all(
    Object.entries(hashes).map(async ([signalType, hash]) =>
      hmaService.checkImageMatchWithDetails(hmaNames, signalType, hash),
    ),
  );
  return new Set(results.flatMap((result) => result.matchedBanks));
}

/** Whether a value has the shape of a CLIP embedding: a hex string of the fixed length. */
export function isClipEmbedding(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === CLIP_EMBEDDING_LENGTH &&
    /^[0-9a-f]+$/i.test(value)
  );
}

// Cosine distance at which HMA stops reporting a CLIP match. It is also
// enforced locally so that scores below 0.90 never depend on how HMA is
// configured.
const CLIP_MAX_DISTANCE = 0.1;

// HMA reports distances as strings. Blank or non-numeric ones are not
// distances at all, which a bare Number() would hide ('' and null both become 0).
function parseDistance(distance: unknown): number | undefined {
  if (typeof distance !== 'string' || distance.trim() === '') {
    return undefined;
  }
  const value = Number(distance);
  return Number.isFinite(value) ? value : undefined;
}

export interface ExchangeFieldDescriptor {
  name: string;
  type: string;
  required: boolean;
  default: JsonValue | null;
  help: string;
  choices: string[] | null;
}

export interface ExchangeSchemaSection {
  fields: ExchangeFieldDescriptor[];
}

export interface ExchangeApiSchema {
  config_schema: ExchangeSchemaSection;
  credentials_schema: ExchangeSchemaSection | null;
}

export interface ExchangeApiInfo {
  name: string;
  supports_auth: boolean;
}

export interface ExchangeCredentialStatus {
  has_credentials: boolean;
  // False when the exchange falls back to credentials configured on the HMA
  // server itself, which every org on the instance shares.
  has_own_credentials: boolean;
}

export type ExchangeCredentialJson = Record<
  string,
  string | number | boolean | null
>;

export interface ExchangeInfo {
  api: string;
  enabled: boolean;
  has_auth: boolean;
  has_own_credentials: boolean;
  error?: string | null;
  last_fetch_succeeded?: boolean | null;
  last_fetch_time?: string | null;
  up_to_date?: boolean | null;
  fetched_items?: number | null;
  is_fetching?: boolean | null;
}

const KNOWN_EXCHANGE_SCHEMAS: Partial<Record<string, ExchangeApiSchema>> = {
  fb_threatexchange: {
    config_schema: {
      fields: [
        {
          name: 'privacy_group',
          type: 'number',
          required: true,
          default: null,
          help: 'ThreatPrivacyGroup ID for this collaboration',
          choices: null,
        },
      ],
    },
    credentials_schema: {
      fields: [
        {
          name: 'api_token',
          type: 'string',
          required: true,
          default: null,
          help: 'Meta app access token. Create one at https://developers.facebook.com/tools/accesstoken/ for your ThreatExchange app.',
          choices: null,
        },
      ],
    },
  },
  ncmec: {
    config_schema: {
      fields: [
        {
          name: 'environment',
          type: 'enum',
          required: true,
          default: null,
          help: 'which database to connect to',
          choices: [
            'https://report.cybertip.org/hashsharing',
            'https://hashsharing.ncmec.org/npo',
            'https://hashsharing.ncmec.org/exploitative',
            'https://exttest.cybertip.org/hashsharing',
            'https://hashsharing-test.ncmec.org/npo',
            'https://hashsharing-test.ncmec.org/exploitative',
          ],
        },
        {
          name: 'only_esp_ids',
          type: 'set_of_number',
          required: false,
          default: null,
          help: 'Only take entries from these electronic service provider (ESP) ids',
          choices: null,
        },
      ],
    },
    credentials_schema: {
      fields: [
        {
          name: 'user',
          type: 'string',
          required: true,
          default: null,
          help: 'NCMEC hash sharing API username.',
          choices: null,
        },
        {
          name: 'password',
          type: 'string',
          required: true,
          default: null,
          help: 'NCMEC hash sharing API password.',
          choices: null,
        },
      ],
    },
  },
  stop_ncii: {
    config_schema: { fields: [] },
    credentials_schema: {
      fields: [
        {
          name: 'fetch_function_key',
          type: 'string',
          required: true,
          default: null,
          help: 'API key for the Fetch Hashes endpoint. Used when downloading hashes from StopNCII.',
          choices: null,
        },
        {
          name: 'subscription_key',
          type: 'string',
          required: true,
          default: null,
          help: 'Azure API Management subscription key. Sent as Ocp-Apim-Subscription-Key on all requests.',
          choices: null,
        },
        {
          name: 'base_url_override',
          type: 'string',
          required: false,
          default: null,
          help: 'Optional. Override the API base URL (e.g. for testing). Leave blank to use https://api.stopncii.org/v1',
          choices: null,
        },
      ],
    },
  },
};

function parseCredentialStatus(raw: unknown): ExchangeCredentialStatus {
  const status = (raw ?? {}) as Record<string, unknown>;
  const hasCredentials = status.has_credentials === true;
  return {
    has_credentials: hasCredentials,
    // HMA's other sources (api, environment, file) are all server-wide.
    has_own_credentials: hasCredentials && status.source === 'exchange',
  };
}

/**
 * Checks credentials against the API's credentials_schema before they are
 * sent to HMA, so errors can name the offending fields without echoing values.
 * Returns the credentials with empty fields dropped, or undefined if none.
 */
function validateExchangeCredentials(
  apiName: string,
  schema: ExchangeApiSchema,
  credentialJson: ExchangeCredentialJson | undefined,
): ExchangeCredentialJson | undefined {
  const fields = schema.credentials_schema?.fields ?? [];
  const provided = Object.entries(credentialJson ?? {}).filter(
    ([, value]) => value != null && value !== '',
  );

  if (fields.length === 0) {
    if (provided.length > 0) {
      throw new HashBankUserError(
        `Exchange API '${apiName}' does not accept credentials.`,
      );
    }
    return undefined;
  }

  const allowed = new Set(fields.map((f) => f.name));
  const unknown = provided
    .map(([name]) => name)
    .filter((name) => !allowed.has(name));
  if (unknown.length > 0) {
    throw new HashBankUserError(
      `Unexpected credential fields for '${apiName}': ${unknown.join(', ')}.`,
    );
  }

  const providedNames = new Set(provided.map(([name]) => name));
  const missing = fields
    .filter((f) => f.required && !providedNames.has(f.name))
    .map((f) => f.name);
  if (missing.length > 0) {
    throw new HashBankUserError(
      `Credentials are required for '${apiName}'. Missing: ${missing.join(', ')}.`,
    );
  }

  return provided.length > 0 ? Object.fromEntries(provided) : undefined;
}

export class HmaService {
  private readonly hmaServiceUrl: string;
  private readonly hashBankService: HashBankService;

  constructor(
    private readonly fetchHTTP: Dependencies['fetchHTTP'],
    kyselyPg: Dependencies['KyselyPg'],
    private readonly tracer: Dependencies['Tracer'],
  ) {
    this.hmaServiceUrl =
      process.env.HMA_SERVICE_URL ?? 'http://localhost:9876/';
    this.hashBankService = new HashBankService(kyselyPg);
    // Private hashing is served by the HMA image with CLIP, so a deployment
    // that claims one without the other is misconfigured.
    if (this.isPrivacyEnabled() && !this.isClipEnabled()) {
      throw new Error(
        'HMA_PRIVACY_ENABLED requires HMA_CLIP_ENABLED; see docs/integrations/hma-privacy.md',
      );
    }
  }

  private getHmaName(orgId: string, name: string): string {
    // Convert to uppercase and replace spaces and special characters with underscores
    const normalizedName = name
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_') // Replace any non-alphanumeric chars with underscore
      .replace(/_+/g, '_') // Replace multiple underscores with single underscore
      .replace(/^_|_$/g, ''); // Remove leading/trailing underscores

    return `COOP_${orgId.toUpperCase()}_${normalizedName}`;
  }

  /**
   * The HMA name for a bank called `name`: the normalized name, or with a
   * numeric suffix (`_2`, `_3`, ...) when that's taken. Different display
   * names can normalize to the same HMA name ("My Bank" and "my-bank"), and a
   * renamed exchange-backed bank keeps its original one. `currentHmaName` is
   * the renaming bank's own name, which counts as free.
   */
  private async pickHmaName(
    orgId: string,
    name: string,
    currentHmaName?: string,
  ): Promise<string> {
    const base = this.getHmaName(orgId, name);
    for (let attempt = 1; attempt <= 50; attempt++) {
      const candidate = attempt === 1 ? base : `${base}_${attempt}`;
      if (candidate === currentHmaName) {
        return candidate;
      }
      if (
        !(await this.hashBankService.isHmaNameTaken(candidate)) &&
        !(await this.hmaBankExists(candidate))
      ) {
        return candidate;
      }
    }
    throw new Error(`No free HMA bank name for ${base}`);
  }

  private async hmaBankExists(hmaName: string): Promise<boolean> {
    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/bank/${encodeURIComponent(hmaName)}`,
      isUntrustedUrl: false,
      method: 'get',
      handleResponseBody: 'discard',
    });
    if (response.status === 404) {
      return false;
    }
    if (!response.ok) {
      throw new HmaRequestError('Failed to look up HMA bank', response.status);
    }
    return true;
  }

  async createBank(
    orgId: string,
    name: string,
    description: string,
    enabled_ratio: number,
    exchange?: {
      apiName: string;
      apiJson: Record<string, unknown>;
      credentialJson?: ExchangeCredentialJson;
    },
    isPrivate = false,
  ): Promise<HashBank> {
    if (isPrivate && !this.isPrivacyEnabled()) {
      throw new HashBankUserError(
        'Private banks are not available: this deployment has not turned on private hashing.',
      );
    }
    if (isPrivate && exchange) {
      throw new HashBankUserError(
        'A bank filled from an exchange cannot be private: exchanges send hashes, not images, so there is nothing to redact.',
      );
    }
    if (await this.hashBankService.findByName(name, orgId)) {
      throw makeMatchingBankNameExistsError({ shouldErrorSpan: false });
    }
    const hmaName = await this.pickHmaName(orgId, name);

    if (exchange) {
      const credentialJson = validateExchangeCredentials(
        exchange.apiName,
        await this.getExchangeApiSchema(exchange.apiName),
        exchange.credentialJson,
      );

      try {
        await this.createExchange(
          hmaName,
          exchange.apiName,
          exchange.apiJson,
          credentialJson,
        );
      } catch (error) {
        // A 4xx means HMA created nothing. Deleting by name then could remove
        // an exchange that an earlier request created under the same name.
        const rejected =
          error instanceof HashBankUserError ||
          (error instanceof HmaRequestError && error.status < 500);
        if (!rejected) {
          await this.deleteHmaBank(hmaName, true);
        }
        throw error;
      }
    } else {
      const requestBody = {
        name: hmaName,
        enabled_ratio: enabled_ratio.toString(),
      };

      const response = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/banks`,
        isUntrustedUrl: false,
        method: 'post',
        body: jsonStringify(requestBody),
        headers: { 'Content-Type': 'application/json' },
        handleResponseBody: 'as-json',
      });

      if (!response.ok) {
        const errorDetails = {
          status: response.status,
          responseBody: response.body,
          requestBody,
          url: `${this.hmaServiceUrl}/c/banks`,
          headers: response.headers,
        };
        throw new Error(
          `Failed to create HMA bank: ${jsonStringify(errorDetails)}`,
        );
      }
    }

    try {
      // POST /c/exchanges has no ratio field, so it is set on the import bank.
      if (exchange && enabled_ratio !== 1.0) {
        const ratioResponse = await this.fetchHTTP({
          url: `${this.hmaServiceUrl}/c/bank/${hmaName}`,
          isUntrustedUrl: false,
          method: 'put',
          body: jsonStringify({ enabled_ratio }),
          headers: { 'Content-Type': 'application/json' },
          handleResponseBody: 'discard',
        });
        if (!ratioResponse.ok) {
          throw new Error(
            `Failed to set HMA bank enabled_ratio: status=${ratioResponse.status}`,
          );
        }
      }

      const bank = await this.hashBankService.create({
        name,
        hma_name: hmaName,
        description,
        enabled_ratio,
        org_id: orgId,
        is_private: isPrivate,
      });

      return bank;
    } catch (error) {
      await this.deleteHmaBank(hmaName, exchange != null);
      throw isUniqueViolationError(error)
        ? makeMatchingBankNameExistsError({ shouldErrorSpan: false })
        : error;
    }
  }

  /**
   * Best-effort removal of a bank created during a failed createBank. Failures
   * are recorded on the active span rather than thrown, so the caller's
   * original error is the one surfaced.
   */
  private async deleteHmaBank(
    hmaName: string,
    isExchange: boolean,
  ): Promise<void> {
    try {
      // Deleting only the bank would leave an exchange and its credentials.
      const response = await this.fetchHTTP({
        url: isExchange
          ? `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(hmaName)}`
          : `${this.hmaServiceUrl}/c/bank/${encodeURIComponent(hmaName)}`,
        isUntrustedUrl: false,
        method: 'delete',
        handleResponseBody: 'discard',
      });
      if (!response.ok && response.status !== 404) {
        throw new HmaRequestError(
          `Failed to clean up HMA bank ${hmaName}`,
          response.status,
        );
      }
    } catch (cleanupError) {
      this.tracer.logActiveSpanFailedIfAny(cleanupError);
    }
  }

  async updateBank(
    orgId: string,
    id: string,
    updates: { name?: string; description?: string; enabled_ratio?: number },
  ): Promise<HashBank> {
    // Get the existing bank
    const bank = await this.hashBankService.findById(parseInt(id), orgId);

    if (!bank) {
      throw new Error('Bank not found');
    }

    const newName =
      updates.name != null && updates.name !== bank.name
        ? updates.name
        : undefined;
    const newHmaName =
      newName != null ? await this.renamedHmaName(bank, newName) : undefined;
    const newRatio =
      updates.enabled_ratio !== undefined &&
      updates.enabled_ratio !== bank.enabled_ratio
        ? updates.enabled_ratio
        : undefined;

    // PUT /c/bank renames in place, so the bank keeps its hashed content.
    if (newHmaName != null || newRatio != null) {
      await this.updateHmaBank(bank.hma_name, {
        ...(newHmaName != null ? { name: newHmaName } : {}),
        ...(newRatio != null ? { enabled_ratio: newRatio } : {}),
      });
    }

    const fieldsToUpdate: {
      name?: string;
      hma_name?: string;
      description?: string | null;
      enabled_ratio?: number;
    } = {};
    if (newName != null) {
      fieldsToUpdate.name = newName;
    }
    if (newHmaName != null) {
      fieldsToUpdate.hma_name = newHmaName;
    }
    if (updates.description !== undefined) {
      fieldsToUpdate.description = updates.description;
    }
    if (updates.enabled_ratio !== undefined) {
      fieldsToUpdate.enabled_ratio = updates.enabled_ratio;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      return bank;
    }

    try {
      return await this.hashBankService.update(
        Number(bank.id),
        orgId,
        fieldsToUpdate,
      );
    } catch (error) {
      if (newHmaName != null) {
        // Without this, Coop's row would point at a name HMA no longer has.
        await this.updateHmaBank(newHmaName, { name: bank.hma_name }).catch(
          (revertError: unknown) => {
            this.tracer.logActiveSpanFailedIfAny(revertError);
          },
        );
      }
      throw isUniqueViolationError(error)
        ? makeMatchingBankNameExistsError({ shouldErrorSpan: false })
        : error;
    }
  }

  /**
   * The HMA name a bank should have after being renamed to newName, or
   * undefined if it keeps its current one. Throws if the org already has a
   * bank called newName.
   */
  private async renamedHmaName(
    bank: HashBank,
    newName: string,
  ): Promise<string | undefined> {
    if (await this.hashBankService.findByName(newName, bank.org_id)) {
      throw makeMatchingBankNameExistsError({ shouldErrorSpan: false });
    }
    // HMA can't rename an exchange, and Coop finds a bank's exchange by its
    // HMA name, so exchange-backed banks keep their original one.
    if (await this.hasExchange(bank.hma_name)) {
      return undefined;
    }
    const newHmaName = await this.pickHmaName(
      bank.org_id,
      newName,
      bank.hma_name,
    );
    return newHmaName === bank.hma_name ? undefined : newHmaName;
  }

  private async updateHmaBank(
    hmaName: string,
    changes: { name?: string; enabled_ratio?: number },
  ): Promise<void> {
    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/bank/${encodeURIComponent(hmaName)}`,
      isUntrustedUrl: false,
      method: 'put',
      body: jsonStringify(changes),
      headers: { 'Content-Type': 'application/json' },
      handleResponseBody: 'discard',
    });
    if (!response.ok) {
      // HMA answers 403 when the new name belongs to another bank.
      if (response.status === 403 && changes.name != null) {
        throw makeMatchingBankNameExistsError({ shouldErrorSpan: false });
      }
      throw new HmaRequestError('Failed to update HMA bank', response.status);
    }
  }

  async deleteBank(orgId: string, id: string): Promise<void> {
    // Get the bank
    const bank = await this.hashBankService.findById(parseInt(id), orgId);

    if (!bank) {
      throw new Error('Bank not found');
    }

    // DELETE /c/bank on an exchange-backed bank leaves the exchange and its
    // credentials in HMA, so those must go through DELETE /c/exchange.
    const url = (await this.hasExchange(bank.hma_name))
      ? `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(bank.hma_name)}`
      : `${this.hmaServiceUrl}/c/bank/${encodeURIComponent(bank.hma_name)}`;

    const response = await this.fetchHTTP({
      url,
      isUntrustedUrl: false,
      method: 'delete',
      handleResponseBody: 'discard',
    });

    // Keep the local row on failure: it holds the only reference to the HMA
    // name, which is needed to retry the delete.
    if (!response.ok && response.status !== 404) {
      throw new Error(`Failed to delete HMA bank: status=${response.status}`);
    }

    await this.hashBankService.delete(Number(bank.id), orgId);
  }

  private async hasExchange(hmaName: string): Promise<boolean> {
    return (await this.getExchangeApiName(hmaName)) != null;
  }

  /** The exchange API type of an exchange-backed bank, or null for plain banks. */
  private async getExchangeApiName(hmaName: string): Promise<string | null> {
    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(hmaName)}`,
      isUntrustedUrl: false,
      method: 'get',
      handleResponseBody: 'as-json',
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new HmaRequestError(
        'Failed to look up HMA exchange',
        response.status,
      );
    }
    const body = response.body as unknown as { api?: unknown };
    return typeof body.api === 'string' ? body.api : '';
  }

  async getBank(orgId: string, name: string): Promise<HashBank | null> {
    // Get local bank
    const bank = await this.hashBankService.findByName(name, orgId);

    if (!bank) {
      return null;
    }

    // Verify bank exists in HMA service
    try {
      const response = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/bank/${bank.hma_name}`,
        isUntrustedUrl: false,
        method: 'get',
        handleResponseBody: 'discard',
      });

      if (response.status === 404 && (await this.forgetMissingBank(bank))) {
        return null;
      }

      if (!response.ok) {
        this.tracer.logActiveSpanFailedIfAny(
          new HmaRequestError(
            `Failed to verify bank ${bank.hma_name} in HMA`,
            response.status,
          ),
        );
      }
    } catch (error) {
      this.tracer.logActiveSpanFailedIfAny(error);
    }

    return bank;
  }

  /**
   * Drops the local row for a bank HMA no longer has. A bank deleted directly
   * in HMA can leave its exchange (and credentials) behind, and the local row
   * holds the only reference to it, so the exchange is deleted first and the
   * row is kept if that fails. Returns whether the row was dropped.
   */
  private async forgetMissingBank(bank: HashBank): Promise<boolean> {
    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(bank.hma_name)}`,
      isUntrustedUrl: false,
      method: 'delete',
      handleResponseBody: 'discard',
    });
    if (!response.ok && response.status !== 404) {
      this.tracer.logActiveSpanFailedIfAny(
        new HmaRequestError(
          `Failed to delete leftover HMA exchange ${bank.hma_name}`,
          response.status,
        ),
      );
      return false;
    }
    await this.hashBankService.delete(Number(bank.id), bank.org_id);
    return true;
  }

  async getBankById(orgId: string, id: number): Promise<HashBank | null> {
    // Get local bank by ID
    const bank = await this.hashBankService.findById(id, orgId);

    if (!bank) {
      return null;
    }

    // Verify bank exists in HMA service
    try {
      const response = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/bank/${bank.hma_name}`,
        isUntrustedUrl: false,
        method: 'get',
        handleResponseBody: 'discard',
      });

      if (response.status === 404 && (await this.forgetMissingBank(bank))) {
        return null;
      }

      if (!response.ok) {
        this.tracer.logActiveSpanFailedIfAny(
          new HmaRequestError(
            `Failed to verify bank ${bank.hma_name} in HMA`,
            response.status,
          ),
        );
      }
    } catch (error) {
      this.tracer.logActiveSpanFailedIfAny(error);
    }

    return bank;
  }

  async listBanks(orgId: string): Promise<HashBank[]> {
    try {
      // Get all local banks for org
      const banks = await this.hashBankService.findAllByOrgId(orgId);

      // Filter out banks that don't exist in HMA service
      const validBanks = await Promise.all(
        banks.map(async (bank) => {
          try {
            const response = await this.fetchHTTP({
              url: `${this.hmaServiceUrl}/c/bank/${bank.hma_name}`,
              isUntrustedUrl: false,
              method: 'get',
              headers: {
                'Content-Type': 'application/json',
              },
              handleResponseBody: 'as-json',
            });

            if (
              response.status === 404 &&
              (await this.forgetMissingBank(bank))
            ) {
              return null;
            }

            if (!response.ok) {
              this.tracer.logActiveSpanFailedIfAny(
                new HmaRequestError(
                  `Failed to verify bank ${bank.hma_name} in HMA`,
                  response.status,
                ),
              );
            }

            return bank;
          } catch (error) {
            this.tracer.logActiveSpanFailedIfAny(error);
            return bank;
          }
        }),
      );

      return validBanks.filter((bank): bank is HashBank => bank !== null);
    } catch (error) {
      return [];
    }
  }

  async getExchangeApis(): Promise<ExchangeApiInfo[]> {
    const apisResponse = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/exchanges/apis`,
      isUntrustedUrl: false,
      method: 'get',
      handleResponseBody: 'as-json',
    });

    if (!apisResponse.ok) {
      throw new Error(`Failed to fetch exchange APIs: ${apisResponse.status}`);
    }

    const apiNames = apisResponse.body as unknown as string[];

    const infos = await Promise.all(
      apiNames.map(async (name) => {
        try {
          const configResponse = await this.fetchHTTP({
            url: `${this.hmaServiceUrl}/c/exchanges/api/${encodeURIComponent(name)}`,
            isUntrustedUrl: false,
            method: 'get',
            handleResponseBody: 'as-json',
          });

          // has_set_authentification is deliberately not read: it only says
          // whether a shared API-level default exists, which isn't org state.
          if (configResponse.ok) {
            const body = configResponse.body as unknown as {
              supports_authentification: boolean;
            };
            return { name, supports_auth: body.supports_authentification };
          }
        } catch {
          // fall through to default
        }
        return { name, supports_auth: false };
      }),
    );
    return infos;
  }

  async getExchangeApiSchema(apiName: string): Promise<ExchangeApiSchema> {
    try {
      const response = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/exchanges/api/${encodeURIComponent(apiName)}/schema`,
        isUntrustedUrl: false,
        method: 'get',
        handleResponseBody: 'as-json',
      });

      if (response.ok) {
        return response.body as unknown as ExchangeApiSchema;
      }
    } catch {
      // Fall through to built-in schemas
    }

    const fallback = getOwn(KNOWN_EXCHANGE_SCHEMAS, apiName);
    if (fallback) {
      return fallback;
    }

    return { config_schema: { fields: [] }, credentials_schema: null };
  }

  /**
   * Creates the exchange and its import bank in HMA. Credentials, when given,
   * are stored on this exchange only. Errors never include the request or
   * response body, since either may carry credential values.
   */
  async createExchange(
    bankName: string,
    apiType: string,
    apiJson: Record<string, unknown>,
    credentialJson?: ExchangeCredentialJson,
  ): Promise<void> {
    const hasCredentials =
      credentialJson != null && Object.keys(credentialJson).length > 0;
    const requestBody = {
      bank: bankName,
      api: apiType,
      api_json: apiJson,
      ...(hasCredentials ? { credential_json: credentialJson } : {}),
    };

    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/exchanges`,
      isUntrustedUrl: false,
      method: 'post',
      body: jsonStringify(requestBody),
      headers: { 'Content-Type': 'application/json' },
      handleResponseBody: 'discard',
    });

    if (!response.ok) {
      // HMA's 400 can come from api_json or credential_json, and its message
      // isn't passed through in case it ever quotes a value.
      if (response.status === 400) {
        throw new HashBankUserError(
          `The exchange rejected the configuration${hasCredentials ? ' or credentials' : ''} for '${apiType}'. Check the submitted fields.`,
        );
      }
      throw new HmaRequestError(
        `Failed to create exchange in HMA for '${apiType}'`,
        response.status,
      );
    }
  }

  /**
   * Sets or replaces the credentials of a single exchange. Only call this
   * after checking that hmaName belongs to the requesting org.
   */
  private async setExchangeCredentials(
    hmaName: string,
    credentialJson: ExchangeCredentialJson,
  ): Promise<ExchangeCredentialStatus> {
    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(hmaName)}/credentials`,
      isUntrustedUrl: false,
      method: 'post',
      body: jsonStringify({ credential_json: credentialJson }),
      headers: { 'Content-Type': 'application/json' },
      handleResponseBody: 'as-json',
    });

    if (!response.ok) {
      if (response.status === 400) {
        throw new HashBankUserError(
          `The exchange rejected the credentials. Check the values for: ${Object.keys(credentialJson).join(', ')}.`,
        );
      }
      if (response.status === 404) {
        throw new HashBankUserError(
          'This bank is not connected to an exchange.',
        );
      }
      throw new HmaRequestError(
        'Failed to set exchange credentials',
        response.status,
      );
    }

    return parseCredentialStatus(response.body);
  }

  async setBankExchangeCredentials(
    orgId: string,
    bankId: number,
    credentialJson: ExchangeCredentialJson,
  ): Promise<ExchangeCredentialStatus> {
    const bank = await this.hashBankService.findById(bankId, orgId);
    if (!bank) {
      throw new HashBankUserError('Hash bank not found.');
    }

    const apiName = await this.getExchangeApiName(bank.hma_name);
    if (apiName == null) {
      throw new HashBankUserError('This bank is not connected to an exchange.');
    }

    const validated = validateExchangeCredentials(
      apiName,
      await this.getExchangeApiSchema(apiName),
      credentialJson,
    );
    // HMA treats {} as "clear", so an empty submission must not reach it.
    if (validated == null) {
      throw new HashBankUserError('Enter at least one credential value.');
    }
    return this.setExchangeCredentials(bank.hma_name, validated);
  }

  async getExchangeForBank(hmaName: string): Promise<ExchangeInfo | null> {
    let response;
    try {
      response = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(hmaName)}`,
        isUntrustedUrl: false,
        method: 'get',
        handleResponseBody: 'as-json',
      });
    } catch (err) {
      return {
        api: '',
        enabled: false,
        has_auth: false,
        has_own_credentials: false,
        error: `Unable to reach HMA service: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      return {
        api: '',
        enabled: false,
        has_auth: false,
        has_own_credentials: false,
        error: `Failed to fetch exchange info from HMA (status ${response.status})`,
      };
    }

    const body = response.body as unknown as Record<string, unknown>;
    const credentialStatus = parseCredentialStatus(body.credential_status);

    const info: ExchangeInfo = {
      api: String(body.api ?? ''),
      enabled: Boolean(body.enabled),
      has_auth: credentialStatus.has_credentials,
      has_own_credentials: credentialStatus.has_own_credentials,
    };

    try {
      const statusResponse = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/exchange/${encodeURIComponent(hmaName)}/status`,
        isUntrustedUrl: false,
        method: 'get',
        handleResponseBody: 'as-json',
      });
      if (statusResponse.ok) {
        const status = statusResponse.body as unknown as {
          last_fetch_succeeded: boolean;
          last_fetch_complete_ts: number | null;
          up_to_date: boolean;
          fetched_items: number;
          running_fetch_start_ts: number | null;
        };
        info.last_fetch_succeeded = status.last_fetch_succeeded;
        info.up_to_date = status.up_to_date;
        info.fetched_items = status.fetched_items;
        info.is_fetching = status.running_fetch_start_ts != null;
        if (status.last_fetch_complete_ts != null) {
          info.last_fetch_time = new Date(
            status.last_fetch_complete_ts * 1000,
          ).toISOString();
        }
      }
    } catch {
      // Non-critical: can't determine fetch status
    }

    return info;
  }

  /**
   * Whether this deployment's HMA computes CLIP embeddings, as declared by the
   * operator with HMA_CLIP_ENABLED. See docs/integrations/hma-clip.md.
   */
  isClipEnabled(): boolean {
    return process.env.HMA_CLIP_ENABLED === 'true';
  }

  /**
   * Whether this deployment's HMA serves private hashing (/p/hash, /p/bank),
   * as declared by the operator with HMA_PRIVACY_ENABLED. Requires CLIP; see
   * docs/integrations/hma-privacy.md.
   */
  isPrivacyEnabled(): boolean {
    return process.env.HMA_PRIVACY_ENABLED === 'true';
  }

  /**
   * Finds how close a CLIP embedding is to the images in the given banks.
   * Returns the closest cosine distance (0 is identical) and the banks that
   * had a match. Only matches within cosine distance 0.10 count, whatever
   * cutoff HMA is configured with, so a distance is only ever reported for
   * images that are close enough. Matches without a usable distance are
   * ignored, since they cannot be scored.
   * @param hmaBankIds HMA names of the banks to look in
   * @param embedding The hex clip_float embedding of the image
   */
  async findClosestClipMatch(
    hmaBankIds: string[],
    embedding: string,
  ): Promise<{
    matchedBanks: string[];
    closestDistance: number | undefined;
  }> {
    if (hmaBankIds.length === 0) {
      return { matchedBanks: [], closestDistance: undefined };
    }
    const matches = await this.lookupContent({
      signal: embedding,
      signalType: 'clip_float',
      hmaBankIds,
    });

    const matchedBanks: string[] = [];
    let closestDistance: number | undefined;
    for (const bankId of hmaBankIds) {
      const bankMatches = getOwn(matches, bankId);
      const distances = Array.isArray(bankMatches)
        ? bankMatches
            .map((match) => parseDistance(match.distance))
            .filter(
              (distance): distance is number =>
                distance !== undefined && distance <= CLIP_MAX_DISTANCE,
            )
        : [];
      if (distances.length > 0) {
        matchedBanks.push(bankId);
        closestDistance = Math.min(closestDistance ?? Infinity, ...distances);
      }
    }

    return { matchedBanks, closestDistance };
  }

  async hashContentFromUrl(url: string): Promise<Record<string, string>> {
    const response = await this.getHashes('/h/hash', url);

    if (!response.ok) {
      throw new Error(`Failed to hash content from URL: ${response.status}`);
    }

    return response.body as unknown as Record<string, string>;
  }

  /**
   * Hashes the image at url after HMA blacks out its faces, tattoos and text,
   * for checking against private banks. HMA hashes nothing if redaction fails.
   */
  async hashContentPrivatelyFromUrl(
    url: string,
  ): Promise<Record<string, string>> {
    const response = await this.getHashes('/p/hash', url);

    if (!response.ok) {
      throw new HmaRequestError(
        'Failed to hash content privately from URL',
        response.status,
      );
    }

    return response.body as unknown as Record<string, string>;
  }

  /**
   * Adds content to a bank. A private bank gets only hashes of the redacted
   * image (see docs/integrations/hma-privacy.md), so it takes only an
   * uploaded photo.
   */
  async addContentToBank(
    bank: Pick<HashBank, 'hma_name' | 'is_private'>,
    options: {
      file?: File | Blob;
      contentType?: ContentType;
      url?: string;
      metadata?: BankContentMetadata;
    },
  ): Promise<BankContentResponse> {
    const { file, contentType, url, metadata } = options;
    const bankName = bank.hma_name;

    if (bank.is_private) {
      if (url || !file || contentType !== 'photo') {
        throw new Error('A private bank accepts only an uploaded photo');
      }
      return this.addPhotoPrivately(bankName, file, metadata);
    }

    if (!url && (!file || !contentType)) {
      throw new Error(
        'Either url or (file + contentType) must be provided to addContentToBank',
      );
    }

    let response;
    if (url) {
      // URL-based content
      const params = new URLSearchParams();
      params.append('url', url);
      if (metadata) {
        if (metadata.content_id)
          params.append('content_id', metadata.content_id);
        if (metadata.content_uri)
          params.append('content_uri', metadata.content_uri);
        if (metadata.json)
          params.append('metadata', jsonStringify(metadata.json));
      }

      response = await this.fetchHTTP({
        url: `${this.hmaServiceUrl}/c/bank/${bankName}/content?${params.toString()}`,
        isUntrustedUrl: false,
        method: 'post',
        handleResponseBody: 'as-json',
      });
    } else {
      if (!file || !contentType) {
        throw new Error(
          'addContentToBank reached file-upload branch without file/contentType',
        );
      }
      response = await this.postFile(
        `${this.hmaServiceUrl}/c/bank/${bankName}/content`,
        { file, contentType, metadata },
      );
    }

    if (!response.ok) {
      throw new Error(`Failed to add content to bank: ${response.status}`);
    }

    return response.body as unknown as BankContentResponse;
  }

  /** Adds a photo through HMA's /p/bank, which redacts it before hashing. */
  private async addPhotoPrivately(
    bankName: string,
    file: File | Blob,
    metadata: BankContentMetadata | undefined,
  ): Promise<BankContentResponse> {
    const response = await this.postFile(
      `${this.hmaServiceUrl}/p/bank/${bankName}`,
      { file, contentType: 'photo', metadata },
    );
    if (!response.ok) {
      throw new HmaRequestError(
        'Failed to add content to bank privately',
        response.status,
      );
    }
    return response.body as unknown as BankContentResponse;
  }

  /** Asks an HMA hashing route to fetch and hash the image at url. */
  private async getHashes(route: string, url: string) {
    return this.fetchHTTP({
      url: `${this.hmaServiceUrl}${route}?url=${encodeURIComponent(url)}`,
      isUntrustedUrl: false,
      method: 'get',
      handleResponseBody: 'as-json',
    });
  }

  /** Posts a file, with optional bank metadata, as the form HMA reads. */
  private async postFile(
    url: string,
    options: {
      file: File | Blob;
      contentType: ContentType;
      metadata?: BankContentMetadata;
    },
  ) {
    const formData = new FormData();
    formData.append(options.contentType, options.file);

    // HMA reads one `metadata` form field holding a JSON object with exactly
    // these keys, and rejects any other key with a 400.
    if (options.metadata) {
      formData.append('metadata', jsonStringify(options.metadata));
    }

    return this.fetchHTTP({
      url,
      isUntrustedUrl: false,
      method: 'post',
      // Don't set Content-Type explicitly: undici needs to add the multipart
      // boundary parameter itself when serializing the FormData.
      body: formData,
      handleResponseBody: 'as-json',
    });
  }

  async lookupContent(options: {
    url?: string;
    contentType?: ContentType;
    signalType?: string;
    signal?: string;
    hmaBankIds?: string[];
  }): Promise<LookupResponse> {
    const { url, contentType, signalType, signal, hmaBankIds } = options;

    const params = new URLSearchParams();
    if (url) params.append('url', url);
    if (contentType) params.append('content_type', contentType);
    if (signalType) params.append('signal_type', signalType);
    if (signal) params.append('signal', signal);
    // Restricts the search to these banks, so HMA does not search other orgs'.
    if (hmaBankIds?.length) params.append('banks', hmaBankIds.join(','));

    const response = await this.fetchHTTP({
      url: `${this.hmaServiceUrl}/m/lookup?${params.toString()}`,
      isUntrustedUrl: false,
      method: 'get',
      handleResponseBody: 'as-json',
    });

    if (!response.ok) {
      throw new Error(`Failed to lookup content: ${response.status}`);
    }

    return response.body as unknown as LookupResponse;
  }

  /**
   * Checks if an image matches any images in any of the provided hash banks
   * and returns detailed match information
   * @param hmaBankIds Array of hash bank IDs to check against
   * @param signalType The type of signal (e.g. 'pdq', 'md5', etc.)
   * @param signal The hash value to check
   * @returns A promise that resolves to an object with matched status and list of matched banks
   */
  async checkImageMatchWithDetails(
    hmaBankIds: string[],
    signalType: string,
    signal: string,
  ): Promise<{ matched: boolean; matchedBanks: string[] }> {
    if (hmaBankIds.length === 0) {
      return { matched: false, matchedBanks: [] };
    }
    const matches: LookupResponse = await this.lookupContent({
      signal,
      signalType,
      hmaBankIds,
    });

    const matchedBanks: string[] = [];

    // Check which banks have matches
    hmaBankIds.forEach((bankId) => {
      const bankMatches = getOwn(matches, bankId);
      if (bankMatches && bankMatches.length > 0) {
        // TODO: Implement some configuration for the distance threshold
        matchedBanks.push(bankId);
      }
    });

    return {
      matched: matchedBanks.length > 0,
      matchedBanks,
    };
  }

  /**
   * Checks if an image matches any images in any of the provided hash banks
   * @param hmaBankIds Array of hash bank IDs to check against
   * @param signalType The type of signal (e.g. 'pdq', 'md5', etc.)
   * @param signal The hash value to check
   * @returns A promise that resolves to true if the image matches any images in any of the banks
   * @deprecated Use checkImageMatchWithDetails for more detailed information
   */
  async checkImageMatch(
    hmaBankIds: string[],
    signalType: string,
    signal: string,
  ): Promise<boolean> {
    const result = await this.checkImageMatchWithDetails(
      hmaBankIds,
      signalType,
      signal,
    );
    return result.matched;
  }
}

export default inject(['fetchHTTP', 'KyselyPg', 'Tracer'], HmaService);
