import {
  shopifyErrorMessage,
  type AdminGraphqlClient,
} from "./admin";

export type ThrottleStatus = {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
};

export type AdminCostPayload<T> = {
  data: T;
  throttleStatus: ThrottleStatus | null;
};

const RESERVE_FRACTION = 0.25;

export async function adminJsonWithCost<T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<AdminCostPayload<T>> {
  const response = await admin.graphql(
    query,
    variables ? { variables } : undefined,
  );
  const payload = (await response.json()) as {
    data?: T;
    errors?: unknown;
    extensions?: {
      cost?: {
        throttleStatus?: {
          maximumAvailable?: number;
          currentlyAvailable?: number;
          restoreRate?: number;
        };
      };
    };
  };
  const throttle = payload.extensions?.cost?.throttleStatus;
  const throttleStatus =
    throttle &&
    typeof throttle.maximumAvailable === "number" &&
    typeof throttle.currentlyAvailable === "number" &&
    typeof throttle.restoreRate === "number"
      ? {
          maximumAvailable: throttle.maximumAvailable,
          currentlyAvailable: throttle.currentlyAvailable,
          restoreRate: throttle.restoreRate,
        }
      : null;

  const message = shopifyErrorMessage(payload.errors);
  if (message) {
    const error = new Error(message) as Error & {
      throttleStatus?: ThrottleStatus | null;
    };
    error.throttleStatus = throttleStatus;
    throw error;
  }
  if (!payload.data) {
    throw new Error("Admin API response had no data");
  }
  return { data: payload.data, throttleStatus };
}

export function reservePoints(status: ThrottleStatus): number {
  return status.maximumAvailable * RESERVE_FRACTION;
}

let sleepImpl: (ms: number) => Promise<void> = defaultSleep;

export function setThrottleSleepForTests(
  sleep: ((ms: number) => Promise<void>) | null,
): void {
  sleepImpl = sleep ?? defaultSleep;
}

export async function waitForReserve(
  status: ThrottleStatus | null,
  sleep: (ms: number) => Promise<void> = sleepImpl,
): Promise<void> {
  if (!status || status.restoreRate <= 0) return;
  const reserve = reservePoints(status);
  if (status.currentlyAvailable >= reserve) return;
  const needed = reserve - status.currentlyAvailable;
  const waitMs = Math.ceil((needed / status.restoreRate) * 1000);
  await sleep(Math.max(waitMs, 250));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
