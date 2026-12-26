export interface Cipher {
  readonly id: string;
  encrypt(p: Uint8Array, nonce?: Uint8Array): Uint8Array;
  decrypt(d: Uint8Array): Uint8Array | null;
}

export const PAD16: Uint8Array = (() => {
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = i;
  }
  return bytes;
})();

export const testPad16: Cipher = {
  id: "test.pad16",
  encrypt(p: Uint8Array): Uint8Array {
    const out = new Uint8Array(16 + p.length);
    out.set(PAD16, 0);
    out.set(p, 16);
    return out;
  },
  decrypt(d: Uint8Array): Uint8Array | null {
    if (d.length < 16) {
      return null;
    }
    for (let i = 0; i < 16; i += 1) {
      if (d[i] !== PAD16[i]) {
        return null;
      }
    }
    return d.slice(16);
  },
};

export const testNonce16: Cipher = {
  id: "test.nonce16",
  encrypt(p: Uint8Array, nonce?: Uint8Array): Uint8Array {
    if (nonce === undefined || nonce.length !== 16) {
      throw new TypeError("test.nonce16 requires a 16-byte nonce");
    }
    const out = new Uint8Array(16 + p.length);
    out.set(nonce, 0);
    out.set(p, 16);
    return out;
  },
  decrypt(d: Uint8Array): Uint8Array | null {
    if (d.length < 16) {
      return null;
    }
    return d.slice(16);
  },
};

export type CipherRegistry = ReadonlyMap<string, Cipher>;

export function makeRegistry(ciphers: readonly Cipher[]): CipherRegistry {
  const registry = new Map<string, Cipher>();
  for (const cipher of ciphers) {
    if (cipher.id === "none") {
      throw new Error('cipher id "none" is reserved');
    }
    if (registry.has(cipher.id)) {
      throw new Error(`duplicate cipher id: ${cipher.id}`);
    }
    registry.set(cipher.id, cipher);
  }
  return registry;
}

export const TEST_CIPHERS: CipherRegistry = makeRegistry([testPad16, testNonce16]);
