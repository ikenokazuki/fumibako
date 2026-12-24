import { ApiError } from "../../../shared/client/api.ts";
import { loadPins, savePins, type Pins } from "../../../shared/client/trust.ts";
import { derivePinKey } from "../../../shared/identity.ts";
import { api } from "./session.tsx";

/** Reads the trusted fingerprints, lets `change` edit them, and stores them again if they changed. Repeats if another tab was faster. */
export async function withPins<T>(prf: Uint8Array, tenantId: string, change: (pins: Pins) => Promise<T> | T): Promise<T> {
  const key = derivePinKey(prf, tenantId);
  for (let attempt = 0; ; attempt++) {
    const store = await loadPins(api, key);
    const before = JSON.stringify(store.pins);
    const out = await change(store.pins);
    if (JSON.stringify(store.pins) === before) return out;
    try {
      await savePins(api, key, store);
      return out;
    } catch (e) {
      if (attempt >= 3 || !(e instanceof ApiError && e.code === "PINS_CHANGED")) throw e;
    }
  }
}
