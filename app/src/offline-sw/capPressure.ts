export interface PressureClient {
  visibilityState?: string;
  postMessage(message: unknown): void;
}

export interface PressureClients {
  matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly PressureClient[]>;
}

export const CAP_PRESSURE_MESSAGE = 'polku-cap-pressure';

export async function postCapPressure(clients: PressureClients, layer: string): Promise<void> {
  try {
    const matched = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const target = matched.find((client) => client.visibilityState === 'visible');
    if (!target) {
      return;
    }
    try {
      target.postMessage({ type: CAP_PRESSURE_MESSAGE, layer });
    } catch {
      // Never reject.
    }
  } catch {
    // Never reject.
  }
}
