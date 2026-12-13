import crypto from "node:crypto";
import { readFileSync } from "node:fs";

const SIGNING_DOMAIN = "agy-registry-sig-v1";

function loadUserAgent() {
  const manifestUrl = new URL("../../plugin.json", import.meta.url);
  let raw;
  try {
    raw = readFileSync(manifestUrl, "utf8");
  } catch (err) {
    throw new Error(`Failed to read plugin manifest at ${manifestUrl.href}: ${err.message}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse plugin manifest at ${manifestUrl.href}: ${err.message}`);
  }
  if (!manifest || typeof manifest.name !== "string" || !manifest.name.trim()) {
    throw new Error(`Missing or invalid "name" in plugin manifest at ${manifestUrl.href}`);
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new Error(`Missing or invalid "version" in plugin manifest at ${manifestUrl.href}`);
  }
  return `${manifest.name.trim()}/${manifest.version.trim()}`;
}

export const USER_AGENT = loadUserAgent();

/**
 * Pin one or more Ed25519 SPKI public keys keyed by 16-char hex SPKI SHA-256 fingerprint.
 * Keeping an old + new key in this map allows zero-downtime key rotation.
 */
export const DEFAULT_TRUSTED_PUBLIC_KEYS = {
  "39619f51b6d74dfa": `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAmuOzO8i/I8liWn2Vk1wY3PAWXciq/yQOaeiU4OfonTg=
-----END PUBLIC KEY-----`,
};

export class SignatureVerificationError extends Error {
  constructor(message) {
    super(message);
    this.name = "SignatureVerificationError";
  }
}

export function computeKeyId(publicKey) {
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  return crypto.createHash("sha256").update(spkiDer).digest("hex").slice(0, 16);
}

export function buildSigningTranscript({ file, signedAt, rawBytes }) {
  return Buffer.concat([
    Buffer.from(`${SIGNING_DOMAIN}\0${file}\0${signedAt}\0`, "utf8"),
    rawBytes,
  ]);
}

/**
 * Pure verification helper (also directly unit-testable offline).
 * Throws SignatureVerificationError on any mismatch, unknown key, or rollback.
 */
export function verifySignedArtifact({
  fileName,
  rawBytes,
  sigEnvelope,
  trustedKeysMap,
  minSignedAtMs = 0,
  minDocTimestampMs = 0,
  docTimestampField = null,
}) {
  if (!sigEnvelope || typeof sigEnvelope !== "object") {
    throw new SignatureVerificationError(`Missing or malformed signature envelope for ${fileName}.`);
  }
  if (sigEnvelope.schemaVersion !== 1 || sigEnvelope.alg !== "Ed25519") {
    throw new SignatureVerificationError(
      `Unsupported signature envelope format for ${fileName} (alg=${sigEnvelope.alg}).`
    );
  }
  if (sigEnvelope.file !== fileName) {
    throw new SignatureVerificationError(
      `Cross-file replay detected: signature was issued for "${sigEnvelope.file}", not "${fileName}".`
    );
  }

  const keyObj = trustedKeysMap.get(sigEnvelope.keyId);
  if (!keyObj) {
    throw new SignatureVerificationError(
      `Untrusted signing keyId "${sigEnvelope.keyId}" for ${fileName}. Update the marketplace plugin if the registry rotated keys.`
    );
  }

  const signedAtMs = Date.parse(sigEnvelope.signedAt);
  if (Number.isNaN(signedAtMs)) {
    throw new SignatureVerificationError(`Invalid signedAt timestamp in ${fileName}.sig.`);
  }
  if (minSignedAtMs > 0 && signedAtMs < minSignedAtMs) {
    throw new SignatureVerificationError(
      `Rollback attack detected for ${fileName}: signature timestamp (${sigEnvelope.signedAt}) is older than last verified copy.`
    );
  }

  const actualSha256 = crypto.createHash("sha256").update(rawBytes).digest("hex");
  if (sigEnvelope.sha256 !== actualSha256) {
    throw new SignatureVerificationError(
      `Digest mismatch for ${fileName}: expected ${sigEnvelope.sha256}, got ${actualSha256}.`
    );
  }

  const sigBytes = Buffer.from(String(sigEnvelope.signature || ""), "base64");
  const transcript = buildSigningTranscript({
    file: fileName,
    signedAt: sigEnvelope.signedAt,
    rawBytes,
  });
  const ok = crypto.verify(null, transcript, keyObj, sigBytes);
  if (!ok) {
    throw new SignatureVerificationError(`Invalid Ed25519 signature for ${fileName}.`);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBytes.toString("utf8"));
  } catch (err) {
    throw new SignatureVerificationError(`Signed ${fileName} is not valid JSON: ${err.message}`);
  }

  let docTimestampMs = 0;
  if (docTimestampField && parsed?.[docTimestampField]) {
    docTimestampMs = Date.parse(parsed[docTimestampField]);
    if (Number.isNaN(docTimestampMs)) {
      throw new SignatureVerificationError(`Invalid ${docTimestampField} in ${fileName}.`);
    }
    if (minDocTimestampMs > 0 && docTimestampMs < minDocTimestampMs) {
      throw new SignatureVerificationError(
        `Rollback attack detected for ${fileName}: ${docTimestampField} (${parsed[docTimestampField]}) is older than last verified copy.`
      );
    }
  }

  return { parsed, signedAtMs, docTimestampMs };
}
