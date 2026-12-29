import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REQUIRED_MODEL_CARD_SECTION_IDS } from '@roostorg/coop-types';

import { jsonStringify } from '../../../utils/encoding.js';
import { loadPlugins } from '../../integrationRegistry/loadPlugins.js';
import type { SignalAuthService } from '../../signalAuthService/index.js';
import { loadPluginSignals } from './loadPluginSignals.js';

const pluginSource = `
const manifest = {
  id: 'TEST_PLUGIN',
  name: 'Test plugin',
  version: '1.0.0',
  requiresConfig: false,
  modelCard: {
    modelName: 'Test model',
    version: '1.0.0',
    sections: ${jsonStringify(
      REQUIRED_MODEL_CARD_SECTION_IDS.map((id) => ({ id, title: id })),
    )},
  },
};
module.exports = {
  manifest,
  createSignals: () => [
    { signalTypeId: 'TEST_PLUGIN_SIGNAL', signal: { id: 'TEST_PLUGIN_SIGNAL' } },
  ],
};
`;

describe('loadPluginSignals', () => {
  let configDir: string;

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coop-plugins-'));
    const pluginDir = path.join(configDir, 'test-plugin');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp dir created by this test
    fs.mkdirSync(pluginDir);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp dir created by this test
    fs.writeFileSync(
      path.join(pluginDir, 'package.json'),
      jsonStringify({ name: 'test-plugin', main: 'index.cjs' }),
    );
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp dir created by this test
    fs.writeFileSync(path.join(pluginDir, 'index.cjs'), pluginSource);
  });

  afterEach(() => {
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('loads signals from a package spec that is relative to the config file', () => {
    expect(process.cwd()).not.toBe(configDir);
    const { pluginEntries } = loadPlugins(
      { integrations: [{ package: './test-plugin' }] },
      path.join(configDir, 'integrations.config.json'),
    );

    const signals = loadPluginSignals(
      pluginEntries,
      {} as unknown as SignalAuthService,
    );

    expect(Object.keys(signals)).toEqual(['TEST_PLUGIN_SIGNAL']);
  });
});
