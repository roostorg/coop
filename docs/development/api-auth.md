# API Keys & Authentication

## Sending requests to Coop

To authenticate the requests you send to Coop, add an HTTP header to every API request with one of your organization's API keys. Administrators can create named keys and manage them in **Settings** → **API Keys** in the Coop UI. Use a separate key for each integration.

Format the header as follows:

```
X-API-KEY: <<apiKey>>
Content-Type: application/json
```

You can rotate individual API keys at any time from the same page.

## Verifying incoming requests from Coop

Coop signs the raw request body of each webhook twice. Both headers contain standard Base64 signatures. HTTP header names are case-insensitive.

| Header              | Algorithm                                      | Status      |
| ------------------- | ---------------------------------------------- | ----------- |
| `Coop-Signature-V2` | ML-DSA-44 (FIPS 204, pure mode, empty context) | Recommended |
| `Coop-Signature`    | RSA-2048, RSASSA-PKCS1-v1_5 with SHA-256       | Deprecated  |

### Migrating from RSA

Copy the ML-DSA-44 public key from **Settings** → **API Keys** → **Webhook verification keys**. Update your webhook receivers to verify `Coop-Signature-V2` with that key. Once you confirm verification works, reject requests with a missing or invalid V2 signature, even if the RSA signature is valid.

### Validating requests with the signature header

Verify the Base64-decoded V2 signature against the exact bytes you received. Do not hash the body first or parse and reserialize JSON. This Node.js example takes a `Buffer` and a trusted PEM public key from Settings.

```javascript
import { createPublicKey, verify } from 'node:crypto';

function verifyWebhook(headers, rawBody, pem) {
  const value = headers['coop-signature-v2'];
  if (typeof value !== 'string') return false;
  const key = createPublicKey(pem);
  const signature = Buffer.from(value, 'base64');
  return (
    key.asymmetricKeyType === 'ml-dsa-44' &&
    signature.toString('base64') === value &&
    verify(null, rawBody, key, signature)
  );
}
```
