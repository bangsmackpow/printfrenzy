/**
 * Native Web Crypto Hashing (PBKDF2)
 * This replaces bcryptjs to keep the bundle size under 3MB on Cloudflare.
 */

const ITERATIONS = 100000;
const SALT_LEN = 16;
const KEY_LEN = 32;

export async function hashPassword(password: string): Promise<string> {
  const encoder = new TextEncoder();
  const passwordData = encoder.encode(password);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  
  const baseKey = await crypto.subtle.importKey(
    "raw",
    passwordData,
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt,
      iterations: ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    KEY_LEN * 8
  );

  const hashArray = new Uint8Array(derivedBits);
  
  // Format: iterations.salt(hex).hash(hex)
  const saltHex = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');
  const hashHex = Array.from(hashArray).map(b => b.toString(16).padStart(2, '0')).join('');
  
  return `${ITERATIONS}.${saltHex}.${hashHex}`;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  // Fallback for old Bcrypt hashes if they don't contain our PBKDF2 separator '.'
  if (!storedHash.includes('.')) {
    console.warn("Detected legacy Bcrypt hash. Please reset password to upgrade to native hashing.");
    return false; // We are disabling bcrypt to save space. User must reset.
  }

  const parts = storedHash.split('.');
  if (parts.length !== 3) return false;

  const [iterationsStr, saltHex, hashHex] = parts;
  const iterations = Number.parseInt(iterationsStr, 10);
  if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 1000000 || String(iterations) !== iterationsStr) {
    return false;
  }

  const salt = hexToBytes(saltHex);
  const expectedHash = hexToBytes(hashHex);
  if (!salt || !expectedHash) return false;

  try {
    const encoder = new TextEncoder();
    const passwordData = encoder.encode(password);

    const baseKey = await crypto.subtle.importKey(
      "raw",
      passwordData,
      "PBKDF2",
      false,
      ["deriveBits"]
    );

    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: salt as BufferSource,
        iterations,
        hash: "SHA-256",
      },
      baseKey,
      expectedHash.length * 8
    );

    return constantTimeEqual(new Uint8Array(derivedBits), expectedHash);
  } catch {
    return false;
  }
}
