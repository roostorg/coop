import { Button } from '@/coop-ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/coop-ui/Dialog';
import { Label } from '@/coop-ui/Label';
import { Link } from '@/coop-ui/Link';
import { Textarea } from '@/coop-ui/Textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/coop-ui/Tooltip';
import { Heading, Text } from '@/coop-ui/Typography';
import { Clipboard, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { useNavigate } from 'react-router';

import FullScreenLoading from '../../components/common/FullScreenLoading';

import {
  GQLUserPermission,
  GQLWebhookSigningAlgorithm,
  useGQLApiAuthQuery,
  useGQLRotateWebhookSigningKeyMutation,
  type GQLApiAuthQueryResult,
} from '../../graphql/generated';
import { userHasPermissions } from '../../routing/permissions';
import ApiKeyManagement from './ApiKeyManagement';

function WebhookKey({
  algorithm,
  pem,
  updateQuery,
}: {
  algorithm: GQLWebhookSigningAlgorithm;
  pem: string;
  updateQuery: GQLApiAuthQueryResult['updateQuery'];
}) {
  const legacy = algorithm === GQLWebhookSigningAlgorithm.Rsa;
  const name = legacy ? 'RSA-2048' : 'ML-DSA-44';
  const [rotate] = useGQLRotateWebhookSigningKeyMutation();
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [rotated, setRotated] = useState(false);

  async function confirmRotation() {
    setLoading(true);
    setError(undefined);
    try {
      const result = await rotate({ variables: { algorithm } });
      const response = result.data?.rotateWebhookSigningKey;
      if (response?.__typename !== 'RotateWebhookSigningKeySuccessResponse') {
        setError(response?.detail ?? `Could not rotate the ${name} key.`);
        return;
      }
      const field = legacy ? 'publicSigningKey' : 'mlDsaPublicSigningKey';
      updateQuery((data) => ({
        ...data,
        myOrg: data.myOrg && {
          ...data.myOrg,
          [field]: response.publicSigningKey,
        },
      }));
      setOpen(false);
      setRotated(true);
    } catch {
      setError(
        'Could not confirm rotation. Reload the page to check the current key.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-5 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label htmlFor={algorithm}>
            {name}
            {legacy && ' (deprecated)'}
          </Label>
          <div className="font-mono text-xs text-gray-500">
            {legacy ? 'Coop-Signature' : 'Coop-Signature-V2'}
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Rotate ${name} key`}
          onClick={() => {
            setError(undefined);
            setOpen(true);
          }}
        >
          <RotateCcw className="size-4 mr-2" />
          Rotate
        </Button>
      </div>
      <Textarea
        id={algorithm}
        readOnly
        className="h-32 font-mono text-xs"
        value={pem}
        endSlot={
          <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <Button
                variant="white"
                size="icon"
                className="rounded-none rounded-r-lg border-l-0"
                aria-label={`Copy ${name} key`}
                onClick={async () => navigator.clipboard.writeText(pem)}
              >
                <Clipboard />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">Copy to clipboard</TooltipContent>
          </Tooltip>
        }
      />
      {rotated && (
        <p role="status" className="text-sm text-green-800">
          Update your receivers with the new {name} public key.
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!loading) setOpen(value);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rotate the {name} key?</DialogTitle>
          </DialogHeader>
          <DialogDescription>
            Receivers that verify {name} signatures will reject new webhooks
            until you update their public key. The{' '}
            {legacy ? 'ML-DSA-44' : 'RSA-2048'} key will stay the same.
          </DialogDescription>
          {error && (
            <p role="alert" className="px-4 text-sm text-red-800">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={loading}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button color="red" disabled={loading} onClick={confirmRotation}>
              {loading ? 'Rotating…' : 'Rotate key'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const ApiAuthenticationSettings = () => {
  const { data, loading, error, refetch, updateQuery } = useGQLApiAuthQuery({
    fetchPolicy: 'network-only',
  });
  const navigate = useNavigate();

  if (loading) {
    return <FullScreenLoading />;
  }

  if (error) {
    const message =
      error.graphQLErrors?.[0]?.message ??
      error.message ??
      'Failed to load API key settings';
    return (
      <div className="flex flex-col gap-4 max-w-xl">
        <Heading size="2XL">API Keys</Heading>
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg">
          <Text size="SM" className="text-red-800">
            {message}
          </Text>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={async () => {
              await refetch();
            }}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const requiredPermissions = [GQLUserPermission.ManageOrg];
  const permissions = data?.me?.permissions;
  if (!userHasPermissions(permissions, requiredPermissions)) {
    navigate('/dashboard/settings');
    return null;
  }

  const org = data?.myOrg;
  if (!org) {
    return (
      <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
        <Text size="SM">Unable to load organization. Please try again.</Text>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={async () => {
            await refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full max-w-4xl text-start">
      <Helmet>
        <title>API Keys</title>
      </Helmet>
      <div className="mb-4">
        <Heading size="2XL" className="mb-2">
          API Keys
        </Heading>
        <Text size="SM">
          Use API keys to authenticate requests to Coop. Keep them private.
        </Text>
      </div>
      <ApiKeyManagement />
      <Heading className="mb-2">Webhook verification keys</Heading>
      <Text size="SM">
        Use the ML-DSA-44 public key to{' '}
        <Link
          href="https://roostorg.github.io/coop/latest/development/api-auth.html#verifying-incoming-requests-from-coop"
          target="_blank"
        >
          verify webhooks
        </Link>
        .
      </Text>
      <WebhookKey
        algorithm={GQLWebhookSigningAlgorithm.MlDsa_44}
        pem={org.mlDsaPublicSigningKey}
        updateQuery={updateQuery}
      />
      <WebhookKey
        algorithm={GQLWebhookSigningAlgorithm.Rsa}
        pem={org.publicSigningKey}
        updateQuery={updateQuery}
      />
    </div>
  );
};

export default ApiAuthenticationSettings;
