'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { sql } = require('kysely');

const generateKeyPair = promisify(crypto.generateKeyPair);

async function createRsaKeys() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  return {
    publicKeyWithAlgorithm: {
      key: await crypto.subtle.exportKey('jwk', publicKey),
      algorithm: publicKey.algorithm,
    },
    privateKeyWithAlgorithm: {
      key: await crypto.subtle.exportKey('jwk', privateKey),
      algorithm: privateKey.algorithm,
    },
  };
}

exports.up = async function ({ context: { kysely } }) {
  const orgs = await kysely
    .selectFrom('public.orgs as org')
    .leftJoin('public.signing_keys as keys', 'keys.org_id', 'org.id')
    .select(['org.id', 'keys.org_id'])
    .where(sql`keys.key_data ->> 'mlDsaPrivateKey' IS NULL`)
    .execute();

  for (const org of orgs) {
    const { privateKey } = await generateKeyPair('ml-dsa-44');
    const keys = {
      ...(org.org_id === null ? await createRsaKeys() : {}),
      mlDsaPrivateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    };
    // A concurrent writer may have provisioned or rotated keys since the read.
    await kysely
      .insertInto('public.signing_keys')
      .values({ org_id: org.id, key_data: JSON.stringify(keys) })
      .onConflict((oc) =>
        oc
          .column('org_id')
          .doUpdateSet({
            key_data: sql`jsonb_set(signing_keys.key_data, '{mlDsaPrivateKey}', excluded.key_data -> 'mlDsaPrivateKey')`,
          })
          .where(sql`signing_keys.key_data ->> 'mlDsaPrivateKey' IS NULL`),
      )
      .execute();
  }
};
