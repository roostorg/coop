import type { SignalContextNeeds } from '@roostorg/coop-types';

import { type Dependencies } from '../../iocContainer/index.js';
import { inject } from '../../iocContainer/utils.js';
import { getOwn } from '../../utils/misc.js';
import { getIntegrationRegistry } from '../integrationRegistry/index.js';
import {
  CATALOG_REFRESH_INTERVALS,
  readCatalogRefreshInterval,
  type CatalogRefreshInterval,
} from './catalogSettings.js';
import {
  readOrgContextSettings,
  resolveContextNeeds,
  type OrgContextSettings,
} from './settings.js';

// Rule evaluation reads these on every condition; a short TTL keeps that off
// Postgres. Saves on this instance invalidate immediately; other instances
// converge within the TTL.
const SETTINGS_TTL_MS = 30_000;

type OrgIntegrationState = Readonly<{
  configured: boolean;
  settings: OrgContextSettings;
  catalogRefreshInterval: CatalogRefreshInterval;
}>;

class IntegrationContextSettingsService {
  // Only derived state is cached, never the stored config (it holds API keys).
  readonly #cache = new Map<
    string,
    { state: Promise<OrgIntegrationState>; expiresAt: number }
  >();

  constructor(
    private readonly signalAuthService: Dependencies['SignalAuthService'],
  ) {}

  async getOrgSettings(
    orgId: string,
    integrationId: string,
  ): Promise<OrgContextSettings> {
    return (await this.#getState(orgId, integrationId)).settings;
  }

  async #getState(
    orgId: string,
    integrationId: string,
  ): Promise<OrgIntegrationState> {
    const key = `${orgId}:${integrationId}`;
    const cached = this.#cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.state;
    const state = this.signalAuthService
      .getByIntegrationId(integrationId, orgId)
      .then((config) => ({
        configured: config != null,
        settings: readOrgContextSettings(config),
        catalogRefreshInterval: readCatalogRefreshInterval(config),
      }));
    this.#cache.set(key, { state, expiresAt: Date.now() + SETTINGS_TTL_MS });
    state.catch(() => {
      if (this.#cache.get(key)?.state === state) this.#cache.delete(key);
    });
    return state;
  }

  /** Background refresh interval for the org's catalog; null means manual. */
  async getCatalogRefreshIntervalMs(
    orgId: string,
    integrationId: string,
  ): Promise<number | null> {
    const { catalogRefreshInterval } = await this.#getState(
      orgId,
      integrationId,
    );
    return getOwn(CATALOG_REFRESH_INTERVALS, catalogRefreshInterval) ?? null;
  }

  invalidate(orgId: string, integrationId: string) {
    this.#cache.delete(`${orgId}:${integrationId}`);
  }

  /**
   * The context to load for a signal: its own contextNeeds plus whatever the
   * org enabled for the signal's integration. Nothing is loaded for an
   * integration the org hasn't configured, since its signals can't run.
   */
  async getEffectiveContextNeeds(opts: {
    orgId: string;
    signal: Readonly<{
      integration: string | null;
      contextNeeds?: SignalContextNeeds;
    }>;
  }): Promise<SignalContextNeeds | undefined> {
    const { orgId, signal } = opts;
    if (signal.integration == null) return signal.contextNeeds;
    const manifest = getIntegrationRegistry().getManifest(signal.integration);
    const options = manifest?.contextOptions;
    if (options == null && signal.contextNeeds == null) return undefined;

    const { configured, settings } = await this.#getState(
      orgId,
      signal.integration,
    );
    if (!configured && manifest?.requiresConfig !== false) return undefined;
    return options == null
      ? signal.contextNeeds
      : resolveContextNeeds(signal.contextNeeds, options, settings);
  }
}

export default inject(['SignalAuthService'], IntegrationContextSettingsService);
export { IntegrationContextSettingsService };
