import { downloadCsv } from '@/utils/csv';
import omit from 'lodash/omit';

export function downloadRuleSamplesCsv(
  ruleName: string | undefined,
  samples: { content: string }[],
) {
  const date = new Date().toISOString();
  const rows = samples.map((sample) => ({
    ...flattenRuleExecutionSampleForCSV(null, JSON.parse(sample.content)),
    ...omit(sample, ['content', 'itemTypeId']),
  }));
  downloadCsv(`${ruleName}_${date.slice(0, 10)}_${date.slice(11, 19)}`, rows);
}

/** Flatten nested fields into columns such as video:url and keep arrays in a single cell. */
export function flattenRuleExecutionSampleForCSV(
  topLevelKey: string | null,
  json: object | null | undefined,
) {
  let result: { [key: string]: string } = {};
  if (json == null || Array.isArray(json)) {
    if (topLevelKey != null) {
      result[topLevelKey] = json == null ? '' : JSON.stringify(json);
    }
    return result;
  }
  Object.entries(json).forEach(([key, value]) => {
    const fullKey = topLevelKey ? `${topLevelKey}:${key}` : key;
    if (value != null && typeof value === 'object' && !Array.isArray(value)) {
      result = {
        ...omit(result, key),
        ...flattenRuleExecutionSampleForCSV(fullKey, value),
      };
    } else if (Array.isArray(value)) {
      result[fullKey] = JSON.stringify(value);
    } else if (value == null) {
      result[fullKey] = '';
    } else {
      result[fullKey] = value;
    }
  });
  return result;
}
