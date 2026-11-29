import { Buffer } from "node:buffer";
import { scrypt, scryptSync } from "node:crypto";

export const DEFAULT_SCRYPT_LOG_N = 17;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_BYTES = 32;
// The supported N=2^18 boundary needs 256 MiB plus scrypt's overhead.
const SCRYPT_MAX_MEMORY = 288 * 1024 * 1024;

/** @param {Uint8Array | undefined} pepper @returns {pepper is Uint8Array} */
export function validPasswordPepper(pepper) {
  return pepper !== undefined && pepper.length >= 32;
}

/** @param {number} logN */
function scryptOptions(logN) {
  return { N: 2 ** logN, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAX_MEMORY };
}

/** @param {Uint8Array} salt @param {Uint8Array | undefined} pepper */
function passwordSalt(salt, pepper) {
  return Buffer.concat([salt, pepper ?? Buffer.alloc(32)]);
}

/**
 * @param {string} password @param {Uint8Array} salt @param {number} logN
 * @param {Uint8Array | undefined} pepper @returns {Promise<Buffer>}
 */
export function derivePassword(password, salt, logN, pepper) {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      passwordSalt(salt, pepper),
      SCRYPT_KEY_BYTES,
      scryptOptions(logN),
      (error, derived) => (error ? reject(error) : resolve(derived)),
    );
  });
}

/**
 * @param {string} password @param {Uint8Array} salt @param {number} logN
 * @param {Uint8Array | undefined} pepper
 */
export function derivePasswordSync(password, salt, logN, pepper) {
  return scryptSync(
    password,
    passwordSalt(salt, pepper),
    SCRYPT_KEY_BYTES,
    scryptOptions(logN),
  );
}

/** @param {number} logN @param {Uint8Array} salt @param {Uint8Array} derived */
export function encodePasswordHash(logN, salt, derived) {
  return `$scrypt$ln=${logN},r=${SCRYPT_R},p=${SCRYPT_P}$${Buffer.from(salt).toString("base64url")}$${Buffer.from(derived).toString("base64url")}`;
}

/** @param {string} value */
export function parsePasswordHash(value) {
  const match =
    /^\$scrypt\$ln=(1[2-8]),r=8,p=1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(
      value,
    );
  if (match === null) return undefined;
  return {
    logN: Number(match[1]),
    salt: Buffer.from(String(match[2]), "base64url"),
    hash: Buffer.from(String(match[3]), "base64url"),
  };
}

/** @param {string} password @param {string} [loginName] */
export function passwordMeetsPolicy(password, loginName) {
  return (
    password.length >= 12 &&
    password.length <= 1024 &&
    Buffer.byteLength(password, "utf8") <= 4096 &&
    !password.includes("\u0000") &&
    (loginName === undefined || !password.toLowerCase().includes(loginName))
  );
}
