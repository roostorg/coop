import crypto from 'node:crypto';
import { sql, type Kysely } from 'kysely';

import { jsonParse, jsonStringify, type JsonOf } from '../../utils/encoding.js';
import { CoopError, ErrorType } from '../../utils/errors.js';
import { type CombinedPg } from '../combinedDbTypes.js';
import {
  type Algorithm,
  type SigningKeyId,
  type SigningKeyPairStorage,
} from './signingKeyPairService.js';

type JWTWithAlgorithm = {
  key: JsonWebKey;
  algorithm: KeyAlgorithm;
};

type JWTCryptoKeyPairWithAlgorithm = {
  publicKeyWithAlgorithm: JWTWithAlgorithm;
  privateKeyWithAlgorithm: JWTWithAlgorithm;
  mlDsaPrivateKey: string;
};

function exportMlDsaKey(key: crypto.KeyObject) {
  return {
    mlDsaPrivateKey: key.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/**
 * PostgreSQL storage for signing key pairs
 */
export class PostgresSigningKeyPairStorage implements SigningKeyPairStorage {
  constructor(private readonly db: Kysely<CombinedPg>) {}

  private async exportRsaKeys(keyPair: crypto.webcrypto.CryptoKeyPair) {
    const [privateKey, publicKey] = await Promise.all([
      crypto.subtle.exportKey('jwk', keyPair.privateKey),
      crypto.subtle.exportKey('jwk', keyPair.publicKey),
    ]);

    return {
      publicKeyWithAlgorithm: {
        key: publicKey,
        algorithm: keyPair.publicKey.algorithm,
      },
      privateKeyWithAlgorithm: {
        key: privateKey,
        algorithm: keyPair.privateKey.algorithm,
      },
    };
  }

  async storeKeyPair(
    keyId: SigningKeyId,
    keyPair: crypto.webcrypto.CryptoKeyPair,
    mlDsaPrivateKey: crypto.KeyObject,
  ): Promise<void> {
    const keyData: JWTCryptoKeyPairWithAlgorithm = {
      ...(await this.exportRsaKeys(keyPair)),
      ...exportMlDsaKey(mlDsaPrivateKey),
    };
    await this.db
      .insertInto('public.signing_keys')
      .values({
        org_id: keyId.orgId,
        key_data: jsonStringify(keyData),
      })
      .execute();
  }

  async rotateKeyPair(
    keyId: SigningKeyId,
    key: crypto.webcrypto.CryptoKeyPair | crypto.KeyObject,
  ) {
    const replacement =
      key instanceof crypto.KeyObject
        ? exportMlDsaKey(key)
        : await this.exportRsaKeys(key);
    await this.db
      .updateTable('public.signing_keys')
      .set({
        key_data: sql<string>`key_data || ${jsonStringify(replacement)}::jsonb`,
      })
      .where('org_id', '=', keyId.orgId)
      .where(sql<boolean>`key_data ->> 'mlDsaPrivateKey' IS NOT NULL`)
      .returning('org_id')
      .executeTakeFirstOrThrow();
  }

  private async fetchKeyPair(keyId: SigningKeyId) {
    const result = await this.db
      .selectFrom('public.signing_keys')
      .select(['key_data'])
      .where('org_id', '=', keyId.orgId)
      .executeTakeFirst();

    if (!result) {
      throw new CoopError({
        status: 404,
        name: 'SigningKeyPairNotFound',
        type: [ErrorType.SigningKeyPairNotFound],
        title: `Could not find signing key pair`,
        detail: `Key ID: ${jsonStringify(keyId)}.`,
        shouldErrorSpan: true,
      });
    }

    const keyData: JWTCryptoKeyPairWithAlgorithm =
      typeof result.key_data === 'string'
        ? jsonParse(result.key_data as JsonOf<JWTCryptoKeyPairWithAlgorithm>)
        : result.key_data;
    const { privateKeyWithAlgorithm, publicKeyWithAlgorithm } = keyData;
    if (!keyData.mlDsaPrivateKey) {
      throw new Error('Missing ML-DSA key. Run the PostgreSQL migrations.');
    }

    return {
      mlDsaPrivateKey: crypto.createPrivateKey(keyData.mlDsaPrivateKey),
      privateKey: await crypto.subtle.importKey(
        'jwk',
        privateKeyWithAlgorithm.key,
        this.exportedAlgorithmToImportableAlgorithm(
          privateKeyWithAlgorithm.algorithm,
        ),
        true,
        ['sign'],
      ),
      publicKey: await crypto.subtle.importKey(
        'jwk',
        publicKeyWithAlgorithm.key,
        this.exportedAlgorithmToImportableAlgorithm(
          publicKeyWithAlgorithm.algorithm,
        ),
        true,
        ['verify'],
      ),
    };
  }

  async fetchPublicKey(keyId: SigningKeyId, algorithm: Algorithm) {
    const pair = await this.fetchKeyPair(keyId);
    return algorithm === 'RSA'
      ? pair.publicKey
      : crypto.createPublicKey(pair.mlDsaPrivateKey);
  }

  async fetchPrivateKey(keyId: SigningKeyId) {
    const { privateKey, mlDsaPrivateKey } = await this.fetchKeyPair(keyId);
    return { privateKey, mlDsaPrivateKey };
  }

  private exportedAlgorithmToImportableAlgorithm(
    algorithm: KeyAlgorithm,
  ): RsaHashedKeyGenParams | EcKeyGenParams {
    if (algorithm.name === 'RSASSA-PKCS1-v1_5') {
      return {
        name: 'RSASSA-PKCS1-v1_5',
        hash: (algorithm as RsaHashedKeyAlgorithm).hash,
        modulusLength: 2048, // Default RSA key size
        publicExponent: new Uint8Array([1, 0, 1]), // Default public exponent
      };
    }
    if (algorithm.name === 'ECDSA') {
      return {
        name: 'ECDSA',
        namedCurve: (algorithm as EcKeyAlgorithm).namedCurve,
      };
    }
    throw new Error(`Unsupported algorithm: ${algorithm.name}`);
  }
}
