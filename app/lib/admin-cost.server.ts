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

type GraphqlPayload = {
  data?: unknown;
  errors?: unknown;
  extensions?: CostExtensions;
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

function errorCodes(errors: unknown): string[] {
  if (errors == null) return [];
  if (Array.isArray(errors)) {
    return errors.flatMap((entry) => errorCodes(entry));
  }
  if (typeof errors === "object") {
    const record = errors as {
      extensions?: { code?: unknown };
      errors?: unknown;
      graphQLErrors?: unknown;
    };
    const codes: string[] = [];
    if (typeof record.extensions?.code === "string") {
      codes.push(record.extensions.code);
    }
    if ("errors" in record) codes.push(...errorCodes(record.errors));
    if ("graphQLErrors" in record) codes.push(...errorCodes(record.graphQLErrors));
    return codes;
  }
  return [];
}

function hasThrottleCode(errors: unknown): boolean {
  return errorCodes(errors).some((code) => code === "THROTTLED" || code === "429");
}

function statusOf(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
  };
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  if (typeof record.code === "number") return record.code;
  return null;
}

export function isThrottledPayload(
  payload: GraphqlPayload | null | undefined,
  httpStatus?: number,
): boolean {
  if (httpStatus === 429) return true;
  return hasThrottleCode(payload?.errors);
}

export function isThrottledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as {
    throttled?: unknown;
    status?: unknown;
    statusCode?: unknown;
    extensions?: { code?: unknown };
    errors?: unknown;
    body?: GraphqlPayload & { status?: unknown };
    response?: { status?: unknown; errors?: unknown };
  };
  if (record.throttled === true) return true;
  if (statusOf(record) === 429) return true;
  if (statusOf(record.response) === 429) return true;
  if (record.extensions?.code === "THROTTLED" || record.extensions?.code === "429") {
    return true;
  }
  if (hasThrottleCode(record.errors)) return true;
  if (record.body && isThrottledPayload(record.body, statusOf(record.body) ?? undefined)) {
    return true;
  }
  if (record.response && hasThrottleCode(record.response.errors)) return true;
  return false;
}

export function throttleStatusFromError(error: unknown): ThrottleStatus | null {
  if (!isThrottledError(error)) return null;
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

function attachThrottle(
  error: Error,
  throttled: boolean,
  throttleStatus: ThrottleStatus | null,
): Error & { throttleStatus?: ThrottleStatus | null; throttled?: boolean } {
  const wrapped = error as Error & {
    throttleStatus?: ThrottleStatus | null;
    throttled?: boolean;
  };
  wrapped.throttled = throttled;
  wrapped.throttleStatus = throttled ? throttleStatus : null;
  return wrapped;
}

export async function adminJsonWithCost<T>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<AdminCostPayload<T>> {
  let payload: GraphqlPayload & { data?: T };
  let httpStatus = 200;
  try {
    const response = await admin.graphql(
      query,
      variables ? { variables } : undefined,
    );
    httpStatus = response.status;
    payload = (await response.json()) as typeof payload;
  } catch (error) {
    const throttled = isThrottledError(error);
    const wrapped = attachThrottle(
      error instanceof Error ? error : new Error(String(error)),
      throttled,
      throttled ? throttleStatusFromError(error) : null,
    );
    throw wrapped;
  }
  const throttleStatus = readThrottleStatus(payload.extensions);
  const throttled = isThrottledPayload(payload, httpStatus);

  const message = shopifyErrorMessage(payload.errors);
  if (message || throttled) {
    const error = attachThrottle(
      new Error(message || "Throttled"),
      throttled,
      throttled ? throttleStatus : null,
    );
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

export async function waitAfterThrottle(
  status: ThrottleStatus | null,
): Promise<void> {
  if (status) {
    await waitForReserve({
      ...status,
      currentlyAvailable: 0,
    });
    return;
  }
  // Shopify recommends a one-second backoff when the throttle payload is absent.
  await sleepImpl(1000);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
