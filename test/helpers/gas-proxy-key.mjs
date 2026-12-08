import { createHash } from 'node:crypto';

// Since 2026-12-09 GAS refuses data requests while Script Property PROXY_SECRET
// is unset (IMPROVEMENTS 4-1). GAS test sandboxes set this dummy value and send
// it as `key`. Not a real secret.
export const TEST_PROXY_KEY = 'dummy-proxy-key-for-gas-tests';

// Utilities members used by constantTimeEquals (Apps Script returns signed bytes)
export const digestUtilities = {
  DigestAlgorithm: { SHA_256: 'SHA_256' },
  Charset: { UTF_8: 'UTF_8' },
  computeDigest: (_algorithm, value) => [...createHash('sha256').update(String(value), 'utf8').digest()].map(b => (b > 127 ? b - 256 : b)),
};

// doPost body / doGet query with the key added (an explicit `key` wins)
export const withKey = (params) => ({ key: TEST_PROXY_KEY, ...params });
