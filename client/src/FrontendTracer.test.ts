import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { afterEach, expect, it, vi } from 'vitest';

import FrontendTracer from './FrontendTracer';

vi.mock('@opentelemetry/exporter-trace-otlp-http', () => ({
  OTLPTraceExporter: vi.fn(),
}));

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, ''])(
  'does not create an exporter for an empty endpoint (%s)',
  async (endpoint) => {
    vi.stubEnv('VITE_OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', endpoint);

    await FrontendTracer();

    expect(OTLPTraceExporter).not.toHaveBeenCalled();
  },
);
