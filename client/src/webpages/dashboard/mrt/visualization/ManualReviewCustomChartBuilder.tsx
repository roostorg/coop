import { Label } from '@/coop-ui/Label';
import { RadioGroup, RadioGroupItem } from '@/coop-ui/RadioGroup';
import { Input } from 'antd';
import { Trash2 } from 'lucide-react';
import { useId } from 'react';

import { GQLManualReviewChartMetric } from '../../../../graphql/generated';
import {
  ChartType,
  TimeWindow,
} from '../../rules/dashboard/visualization/RulesDashboardInsights';
import { ManualReviewCustomChartConfig } from './ManualReviewCustomCharts';
import ManualReviewDashboardInsightsChart from './ManualReviewDashboardInsightsChart';

interface ManualReviewCustomChartBuilderProps {
  timeWindow: TimeWindow;
  chart: ManualReviewCustomChartConfig;
  updateChart: (chart: ManualReviewCustomChartConfig) => void;
  deleteChart: (chart: ManualReviewCustomChartConfig) => void;
}

const metricOptions = [
  { value: GQLManualReviewChartMetric.Decisions, label: 'Decisions' },
  { value: GQLManualReviewChartMetric.Jobs, label: 'Jobs' },
] as const;

function MetricRadioGroup({
  metric,
  onChange,
}: {
  metric: ManualReviewCustomChartConfig['metric'];
  onChange: (metric: ManualReviewCustomChartConfig['metric']) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center">
      <div id={`${id}-label`} className="pr-3 font-medium text-slate-500">
        Select a metric:
      </div>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        className="flex items-center gap-4"
        value={metric ?? ''}
        onValueChange={(value) =>
          onChange(value as ManualReviewCustomChartConfig['metric'])
        }
      >
        {metricOptions.map(({ value, label }) => (
          <div key={value} className="flex items-center gap-2">
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <Label htmlFor={`${id}-${value}`}>{label}</Label>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}

const ManualReviewCustomChartBuilder = ({
  timeWindow,
  chart,
  updateChart,
  deleteChart,
}: ManualReviewCustomChartBuilderProps) => (
  <div className="flex flex-col rounded border border-solid border-slate-200 bg-white w-full h-full min-h-[400px]">
    <div className="flex flex-col p-6 gap-4">
      <div className="flex items-center">
        <Input
          className="px-4 py-2 text-base rounded"
          placeholder="Choose a title"
          onChange={(e) => {
            updateChart({
              ...chart,
              title: e.target.value,
            });
          }}
          value={chart.title}
        />
        <div
          className="flex items-center justify-center p-1 text-white rounded cursor-pointer gap-2 bg-coop-alert-red hover:bg-coop-alert-red-hover h-fit whitespace-nowrap"
          onClick={() => deleteChart(chart)}
        >
          <Trash2 className="w-4 h-4 flex items-center justify-center rounded-full" />{' '}
          Delete Chart
        </div>
      </div>
      <MetricRadioGroup
        metric={chart.metric}
        onChange={(metric) => updateChart({ ...chart, metric })}
      />
    </div>
    <div className="flex h-px mx-6 bg-slate-200" />
    {chart.metric != null ? (
      <ManualReviewDashboardInsightsChart
        timeWindow={timeWindow}
        initialChartType={ChartType.LINE}
        initialGroupBy={undefined}
        metric={chart.metric}
        hideTotal
        hideChartSelection
        hideBorder
        hideOptions
        onSelectGroupBy={(groupBy) => updateChart({ ...chart, groupBy })}
        onUpdateFilterBy={(filterBy) => updateChart({ ...chart, filterBy })}
        onSelectTimeDivision={(timeDivision) =>
          updateChart({ ...chart, timeDivision })
        }
      />
    ) : null}
  </div>
);
export default ManualReviewCustomChartBuilder;
