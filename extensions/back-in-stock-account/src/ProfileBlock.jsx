/* global process */
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

export default async () => {
  render(<ProfileBlock />, document.body);
};

function appUrl() {
  return String(process.env.APP_URL || "").replace(/\/$/, "");
}

function shopperLanguage() {
  const locale = shopify.localization?.language?.value?.isoCode;
  return typeof locale === "string" && locale.trim() ? locale.trim() : "";
}

async function callApp(path, init) {
  const token = await shopify.sessionToken.get();
  const language = shopperLanguage();
  const url = `${appUrl()}${path}${language ? `?language=${encodeURIComponent(language)}` : ""}`;
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    throw new Error("unavailable");
  }
  return response.json();
}

function stateLabel(wording, state) {
  if (state === "on") return wording.on;
  if (state === "pending") return wording.pending;
  if (state === "no_consent") return wording.noConsent;
  if (state === "damaged") return wording.damaged;
  return wording.off;
}

function ProfileBlock() {
  const [payload, setPayload] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    callApp("/api/customer-account/back-in-stock")
      .then((data) => {
        if (!cancelled) setPayload(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (failed || !payload || payload.live !== true) {
    return null;
  }

  const wording = payload.wording;

  async function toggle(marketKey, alerts) {
    try {
      const next = await callApp("/api/customer-account/back-in-stock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marketKey, alerts }),
      });
      setPayload(next);
    } catch {
      setFailed(true);
    }
  }

  return (
    <s-section heading={wording.heading}>
      <s-stack direction="block" gap="base">
        <s-text>{wording.explanation}</s-text>
        {payload.markets.map((market) => (
          <s-stack key={market.marketKey} direction="block" gap="small">
            <s-text type="strong">{market.marketName}</s-text>
            <s-text>{stateLabel(wording, market.state)}</s-text>
            {market.state === "no_consent" ? (
              <s-text>{wording.noConsentHint}</s-text>
            ) : null}
            {market.state === "damaged" ? null : (
              <s-button
                onClick={() =>
                  toggle(market.marketKey, market.alerts !== true)
                }
              >
                {market.alerts === true ? wording.turnOff : wording.turnOn}
              </s-button>
            )}
          </s-stack>
        ))}
      </s-stack>
    </s-section>
  );
}
