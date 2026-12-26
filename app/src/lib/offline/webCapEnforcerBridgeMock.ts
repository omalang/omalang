// Test only. Kept apart from the kit: the kit imports modules that import
// `../sentenceBridge`, so a `vi.mock` factory importing the kit would wait on itself.
import { vi } from 'vitest';

/** What `vi.mock('../sentenceBridge')` hands out in each test file. */
export const bridgeMock = {
  prune: vi.fn(async (_lang: string, _o: { keepRoots: string[]; dropActive: boolean }) => ({
    freedBytes: 0,
    objects: 0,
  })),
  roots: vi.fn(async (_lang: string): Promise<{ active?: string; complete: string[] }> => ({
    complete: [],
  })),
};
