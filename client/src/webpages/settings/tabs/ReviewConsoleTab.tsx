import { Button } from '@/coop-ui/Button';
import { Input } from '@/coop-ui/Input';
import { Switch } from '@/coop-ui/Switch';
import { toast } from '@/coop-ui/Toast';
import { Heading, Text } from '@/coop-ui/Typography';
import {
  GQLJobPriorityProperty,
  useGQLDeploymentSettingsQuery,
  useGQLSetJobPriorityWeightsMutation,
  useGQLUpdateAllowMultiplePoliciesPerActionMutation,
  useGQLUpdateHideSkipButtonForNonAdminsMutation,
  useGQLUpdateIgnoreCallbackUrlMutation,
  useGQLUpdatePreviewJobsViewEnabledMutation,
  useGQLUpdateRequiresDecisionReasonMutation,
  useGQLUpdateRequiresDecisionReasonOnIgnoreMutation,
  useGQLUpdateRequiresPolicyForDecisionsMutation,
} from '@/graphql/generated';
import { isValidUrl } from '@/lib/utils';
import {
  jobPriorityRowsToMap,
  JobPriorityWeightMap,
  jobPriorityWeightsChanged,
  jobPriorityWeightsInput,
} from '@/webpages/settings/jobPriorityWeights';
import { useEffect, useState } from 'react';

import FullScreenLoading from '@/components/common/FullScreenLoading';

import JobPriorityWeightsSection from './JobPriorityWeightsSection';

export default function ReviewConsoleTab() {
  const { data, loading, error, refetch } = useGQLDeploymentSettingsQuery({
    fetchPolicy: 'network-only',
    nextFetchPolicy: 'cache-and-network',
  });

  const org = data?.myOrg;

  const [requirePolicy, setRequirePolicy] = useState(false);
  const [multiPolicy, setMultiPolicy] = useState(false);
  const [requireReason, setRequireReason] = useState(false);
  const [requireReasonOnIgnore, setRequireReasonOnIgnore] = useState(false);
  const [hideSkip, setHideSkip] = useState(false);
  const [previewJobs, setPreviewJobs] = useState(false);
  const [ignoreCallbackUrl, setIgnoreCallbackUrl] = useState('');
  const [weights, setWeights] = useState<JobPriorityWeightMap>(new Map());

  useEffect(() => {
    if (org) {
      setRequirePolicy(org.requiresPolicyForDecisionsInMrt);
      setMultiPolicy(org.allowMultiplePoliciesPerAction);
      setRequireReason(org.requiresDecisionReasonInMrt);
      setRequireReasonOnIgnore(org.requiresDecisionReasonOnIgnoreInMrt);
      setHideSkip(org.hideSkipButtonForNonAdmins);
      setPreviewJobs(org.previewJobsViewEnabled);
      setIgnoreCallbackUrl(org.ignoreCallbackUrl ?? '');
      setWeights(jobPriorityRowsToMap(org.jobPriorityWeights));
    }
  }, [org]);

  const updateWeight = (property: GQLJobPriorityProperty, value: number) => {
    setWeights((prev) => new Map(prev).set(property, value));
  };

  const mutationOpts = {
    onCompleted: () => {
      toast.success('Review console settings updated');
      refetch();
    },
    onError: (err: Error) => {
      toast.error(err.message ?? 'Failed to update review console settings');
    },
  };

  const [updateRequirePolicy, { loading: requirePolicyLoading }] =
    useGQLUpdateRequiresPolicyForDecisionsMutation(mutationOpts);
  const [updateMultiPolicyMutation, { loading: multiPolicyLoading }] =
    useGQLUpdateAllowMultiplePoliciesPerActionMutation(mutationOpts);
  const [updateRequireReason, { loading: requireReasonLoading }] =
    useGQLUpdateRequiresDecisionReasonMutation(mutationOpts);
  const [
    updateRequireReasonOnIgnore,
    { loading: requireReasonOnIgnoreLoading },
  ] = useGQLUpdateRequiresDecisionReasonOnIgnoreMutation(mutationOpts);
  const [updateHideSkipMutation, { loading: hideSkipLoading }] =
    useGQLUpdateHideSkipButtonForNonAdminsMutation(mutationOpts);
  const [updatePreviewJobsMutation, { loading: previewJobsLoading }] =
    useGQLUpdatePreviewJobsViewEnabledMutation(mutationOpts);
  const [updateIgnoreUrl, { loading: ignoreUrlLoading }] =
    useGQLUpdateIgnoreCallbackUrlMutation(mutationOpts);
  const [setWeightsMutation, { loading: weightsLoading }] =
    useGQLSetJobPriorityWeightsMutation(mutationOpts);
  if (loading) return <FullScreenLoading />;
  if (error || !org) return <div>Error loading review console settings</div>;

  const saveLoading =
    requirePolicyLoading ||
    multiPolicyLoading ||
    requireReasonLoading ||
    requireReasonOnIgnoreLoading ||
    hideSkipLoading ||
    previewJobsLoading ||
    ignoreUrlLoading ||
    weightsLoading;

  const weightsHaveChanged = jobPriorityWeightsChanged(
    org.jobPriorityWeights,
    weights,
  );

  const hasChanges =
    requirePolicy !== org.requiresPolicyForDecisionsInMrt ||
    multiPolicy !== org.allowMultiplePoliciesPerAction ||
    requireReason !== org.requiresDecisionReasonInMrt ||
    requireReasonOnIgnore !== org.requiresDecisionReasonOnIgnoreInMrt ||
    hideSkip !== org.hideSkipButtonForNonAdmins ||
    previewJobs !== org.previewJobsViewEnabled ||
    ignoreCallbackUrl !== (org.ignoreCallbackUrl ?? '') ||
    weightsHaveChanged;

  const handleSave = () => {
    if (requirePolicy !== org.requiresPolicyForDecisionsInMrt) {
      updateRequirePolicy({ variables: { enabled: requirePolicy } });
    }
    if (multiPolicy !== org.allowMultiplePoliciesPerAction) {
      updateMultiPolicyMutation({ variables: { enabled: multiPolicy } });
    }
    if (requireReason !== org.requiresDecisionReasonInMrt) {
      updateRequireReason({ variables: { enabled: requireReason } });
    }
    if (requireReasonOnIgnore !== org.requiresDecisionReasonOnIgnoreInMrt) {
      updateRequireReasonOnIgnore({
        variables: { enabled: requireReasonOnIgnore },
      });
    }
    if (hideSkip !== org.hideSkipButtonForNonAdmins) {
      updateHideSkipMutation({ variables: { enabled: hideSkip } });
    }
    if (previewJobs !== org.previewJobsViewEnabled) {
      updatePreviewJobsMutation({ variables: { enabled: previewJobs } });
    }
    if (ignoreCallbackUrl !== (org.ignoreCallbackUrl ?? '')) {
      updateIgnoreUrl({
        variables: { url: ignoreCallbackUrl || null },
      });
    }
    if (weightsHaveChanged) {
      setWeightsMutation({
        variables: { input: jobPriorityWeightsInput(weights) },
      });
    }
  };

  // The "Require Decision Reason" master toggle is derived from the two
  // underlying flags: it's on when a reason is required for either action or
  // ignore decisions. Turning it on defaults to requiring a reason for actions
  // only; turning it off clears both.
  const requireReasonAny = requireReason || requireReasonOnIgnore;
  const handleRequireReasonToggle = (checked: boolean) => {
    setRequireReason(checked);
    setRequireReasonOnIgnore(false);
  };

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <div className="border-b border-gray-200 py-2">
          <Heading size="2XL" weight="semibold">
            Moderator Requirements
          </Heading>
        </div>
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <Text size="SM" weight="medium">
                Require Policy for Decisions
              </Text>
              <Text className="text-gray-500 mt-[.31rem] text-[0.8125rem]">
                Moderators must choose a policy when performing a job action
              </Text>
            </div>
            <Switch
              checked={requirePolicy}
              onCheckedChange={setRequirePolicy}
            />
          </div>
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <Text size="SM" weight="medium">
                Multiple Policies Per Action
              </Text>
              <Text className="text-gray-500 mt-[.31rem] text-[0.8125rem]">
                Allows job decisions to reference multiple policies
              </Text>
            </div>
            <Switch checked={multiPolicy} onCheckedChange={setMultiPolicy} />
          </div>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex-1">
                <Text size="SM" weight="medium">
                  Require Decision Reason
                </Text>
                <Text className="text-gray-500 mt-[.31rem] text-[0.8125rem]">
                  Moderators must provide a written reason when completing a job
                </Text>
              </div>
              <Switch
                checked={requireReasonAny}
                onCheckedChange={handleRequireReasonToggle}
              />
            </div>
            {requireReasonAny ? (
              <div className="ml-1 flex flex-col gap-3 border-l border-gray-200 pl-4">
                <div className="flex items-center justify-between">
                  <Text size="SM" className="text-gray-700">
                    When applying an action
                  </Text>
                  <Switch
                    checked={requireReason}
                    onCheckedChange={setRequireReason}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <Text size="SM" className="text-gray-700">
                    When ignoring jobs
                  </Text>
                  <Switch
                    checked={requireReasonOnIgnore}
                    onCheckedChange={setRequireReasonOnIgnore}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <div className="border-b border-gray-200 py-2">
          <Heading size="2XL" weight="semibold">
            Queue Management
          </Heading>
        </div>
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <Text size="SM" weight="medium">
                Hide Skip Button for Non-Admins
              </Text>
              <Text className="text-gray-500 mt-[.31rem] text-[0.8125rem]">
                Non-admins must work jobs in order and may not skip or return a
                job
              </Text>
            </div>
            <Switch checked={hideSkip} onCheckedChange={setHideSkip} />
          </div>
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <Text size="SM" weight="medium">
                Enable Preview Jobs View
              </Text>
              <Text className="text-gray-500 mt-[.31rem] text-[0.8125rem]">
                Anyone who can edit queues may preview a queue without claiming
                a job
              </Text>
            </div>
            <Switch checked={previewJobs} onCheckedChange={setPreviewJobs} />
          </div>
        </div>
      </div>

      <JobPriorityWeightsSection weights={weights} onChange={updateWeight} />

      <div className="flex flex-col gap-4">
        <div className="border-b border-gray-200 py-2">
          <Heading size="2XL" weight="semibold">
            Webhooks
          </Heading>
        </div>
        <div className="flex flex-col gap-5">
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <Text size="SM" weight="medium">
                Ignore Callback URL
              </Text>
              <Text className="text-gray-500 mt-[.31rem] text-[0.8125rem]">
                Where to send a webhook with item data when a job is ignored
              </Text>
            </div>
            <div className="w-80 shrink-0">
              <Input
                placeholder="https://example.com/webhook/ignore"
                value={ignoreCallbackUrl}
                onChange={(e) => setIgnoreCallbackUrl(e.target.value)}
              />
              {ignoreCallbackUrl && !isValidUrl(ignoreCallbackUrl) && (
                <Text size="SM" className="text-red-500 mt-1">
                  Must be a valid URL
                </Text>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex justify-end border-t border-gray-200 pt-4">
        <Button
          disabled={
            !hasChanges || saveLoading || !isValidUrl(ignoreCallbackUrl)
          }
          loading={saveLoading}
          onClick={handleSave}
        >
          Save Changes
        </Button>
      </div>
    </div>
  );
}
