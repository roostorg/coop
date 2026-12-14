import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { type ReadonlyDeep } from 'type-fest';

import { inject } from '../../iocContainer/utils.js';
import { cached, type Cached } from '../../utils/caching.js';

const generateKeyPair = promisify(crypto.generateKeyPair);
const sign = promisify(crypto.sign);
export type Algorithm = 'RSA' | 'ML_DSA_44';
type PublicKey = crypto.webcrypto.CryptoKey | crypto.KeyObject;

/**
 * This service generates + stores key pairs for request signing, which it can
 * then retrieve. It operates under the assumption that the resulting key will
 * be stored somewhere, and then retrieved from storage for signing requests or
 * to show to the user in the UI.
 *
 * After rotating, storage (e.g. AWS Secrets Manager) may be eventually
 * consistent, so the next read can still return the old key. We cache the new
 * public key here briefly so the UI refetch/refresh sees the correct key.
 */
const ROTATED_KEY_TTL_MS = 10_000;
const recentlyRotatedPublicKeys = new Map<
  string,
  { key: PublicKey; expiresAt: number }
>();

class SigningKeyPairService {
  private fetchPrivateKey: Cached<SigningKeyPairStorage['fetchPrivateKey']>;

  constructor(private readonly store: SigningKeyPairStorage) {
    this.fetchPrivateKey = cached({
      producer: async (key) => store.fetchPrivateKey(key),
      directives: { freshUntilAge: 86_400 /* 1 day */ },
    });
  }

  private async createSigningKeys() {
    return crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
  }

  public async createAndStoreSigningKeys(orgId: string) {
    const keyPair = await this.createSigningKeys();
    const mlDsa = await generateKeyPair('ml-dsa-44');
    await this.store.storeKeyPair({ orgId }, keyPair, mlDsa.privateKey);
    return keyPair.publicKey;
  }

  /**
   * Generates a new key pair, overwrites the stored pair for the org, and
   * invalidates any cached private key so the new key is used for signing.
   * Use this to rotate the webhook signature verification key.
   *
   * @param orgId The org for which to rotate the key pair.
   * @returns The new public key for the selected algorithm.
   */
  public async rotateSigningKeys(orgId: string, algorithm: Algorithm) {
    let keyPair;
    if (algorithm === 'RSA') {
      keyPair = await this.createSigningKeys();
      await this.store.rotateKeyPair({ orgId }, keyPair);
    } else {
      keyPair = await generateKeyPair('ml-dsa-44');
      await this.store.rotateKeyPair({ orgId }, keyPair.privateKey);
    }
    if (this.fetchPrivateKey.invalidate) {
      await this.fetchPrivateKey.invalidate({ orgId });
    }
    recentlyRotatedPublicKeys.set(`${orgId}:${algorithm}`, {
      key: keyPair.publicKey,
      expiresAt: Date.now() + ROTATED_KEY_TTL_MS,
    });
    return keyPair.publicKey;
  }

  /**
   * Returns the public key for verification. If we just rotated for this org,
   * we return the new key from memory so the next read is correct even when
   * storage (e.g. AWS Secrets Manager) is eventually consistent.
   */
  public async getSignatureVerificationInfo(
    orgId: string,
    algorithm: Algorithm,
  ) {
    const cacheKey = `${orgId}:${algorithm}`;
    const entry = recentlyRotatedPublicKeys.get(cacheKey);
    if (entry) {
      if (Date.now() < entry.expiresAt) {
        return entry.key;
      }
      recentlyRotatedPublicKeys.delete(cacheKey);
    }
    return this.store.fetchPublicKey({ orgId }, algorithm);
  }

  public async sign(orgId: string, data: ArrayBuffer) {
    // This will throw a NotFoundError if no key is found for the org
    const { privateKey, mlDsaPrivateKey } = await this.fetchPrivateKey({
      orgId,
    });
    return {
      signatureV2: await sign(null, new Uint8Array(data), mlDsaPrivateKey),
      signature: await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        // We're relying on the `sign()` function to not mutate the key it's
        // given because these key objects get reused many times after they're
        // loaded from the cache. In reality, this assumption is safe -- it
        // doesn't actually mutate the input -- but the types for sign() are
        // slightly wrong, in that they don't promise that, so we just cast it
        // to the non-readonly-version and trust the function.
        privateKey satisfies ReadonlyDeep<crypto.webcrypto.CryptoKey> as crypto.webcrypto.CryptoKey,
        data,
      ),
    };
  }

  public async close() {
    return this.fetchPrivateKey.close();
  }
}

// Interface that storage implementations must satisfy
export type SigningKeyPairStorage = {
  storeKeyPair(
    keyId: SigningKeyId,
    keyPair: crypto.webcrypto.CryptoKeyPair,
    mlDsaPrivateKey: crypto.KeyObject,
  ): Promise<void>;
  rotateKeyPair(
    keyId: SigningKeyId,
    key: crypto.webcrypto.CryptoKeyPair | crypto.KeyObject,
  ): Promise<void>;
  fetchPublicKey(keyId: SigningKeyId, algorithm: Algorithm): Promise<PublicKey>;
  fetchPrivateKey(keyId: SigningKeyId): Promise<{
    privateKey: crypto.webcrypto.CryptoKey;
    mlDsaPrivateKey: crypto.KeyObject;
  }>;
};

// Intentionally an object to support future extensions where each
// org has more than one key.
export type SigningKeyId = { orgId: string };

export default inject(['SigningKeyPairStorageService'], SigningKeyPairService);
export { type SigningKeyPairService };
