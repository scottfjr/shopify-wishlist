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

type CostExtensions = {
  cost?: {
    throttleStatus?: {
      maximumAvailable?: number;
      currentlyAvailable?: number;
      restoreRate?: number;
    };
  };
};

function readThrottleStatus(
  extensions: CostExtensions | undefined,
): ThrottleStatus | null {
  const throttle = extensions?.cost?.throttleStatus;
  if (
    throttle &&
    typeof throttle.maximumAvailable === "number" &&
    typeof throttle.currentlyAvailable === "number" &&
    typeof throttle.restoreRate === "number"
  ) {
    return {
      maximumAvailable: throttle.maximumAvailable,
      currentlyAvailable: throttle.currentlyAvailable,
      restoreRate: throttle.restoreRate,
    };
  }
  return null;
}

export function throttleStatusFromError(error: unknown): ThrottleStatus | null {
  if (!error || typeof error !== "object") return null;
  const record = error as {
    throttleStatus?: ThrottleStatus | null;
    body?: { extensions?: CostExtensions };
    extensions?: CostExtensions;
  };
  if (record.throttleStatus) return record.throttleStatus;
  return (
    readThrottleStatus(record.body?.extensions) ??
    readThrottleStatus(record.extensions)
  );
}

export async function adminJsonWithCost<T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<AdminCostPayload<T>> {
  let payload: {
    data?: T;
    errors?: unknown;
    extensions?: CostExtensions;
  };
  try {
    const response = await admin.graphql(
      query,
      variables ? { variables } : undefined,
    );
    payload = (await response.json()) as typeof payload;
  } catch (error) {
    const throttleStatus = throttleStatusFromError(error);
    const wrapped = (
      error instanceof Error ? error : new Error(String(error))
    ) as Error & { throttleStatus?: ThrottleStatus | null };
    wrapped.throttleStatus = throttleStatus;
    throw wrapped;
  }
  const throttleStatus = readThrottleStatus(payload.extensions);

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
