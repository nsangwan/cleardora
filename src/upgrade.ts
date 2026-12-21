import { ids } from "./templates";

export const CHECKOUT_URL = "https://cleardora.pistacks.com/checkout/pro";
export const PRICING_URL = "https://cleardora.pistacks.com/pricing";
export const WISE_INVOICE_URL =
  "https://cleardora.pistacks.com/pricing#wise-invoice-panel";
export const BILLING_CURRENCIES = ["EUR", "GBP", "USD", "CAD"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

export function validatePolarCheckoutUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "buy.polar.sh" ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname.length <= 1
    ) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

export function getPublicConfig(env: { POLAR_CHECKOUT_URL?: string }) {
  const proCheckoutUrl = validatePolarCheckoutUrl(env.POLAR_CHECKOUT_URL)
    ? CHECKOUT_URL
    : null;
  return {
    ok: true as const,
    polarCheckoutUrl: proCheckoutUrl,
    checkout: {
      pro: CHECKOUT_URL,
    },
    currencies: [...BILLING_CURRENCIES],
    billing: {
      monthlyUsd: 149,
      currencies: [...BILLING_CURRENCIES],
      wiseInvoiceAvailable: true,
    },
  };
}

export function proUpgrade(errorCount: number, templateCount = ids.length) {
  return {
    plan: "ClearDORA Pro ($149/mo)",
    url: CHECKOUT_URL,
    wiseInvoiceUrl: WISE_INVOICE_URL,
    errorCount,
    templateCount,
    benefits:
      "Pro includes unlimited 15-template xBRL-CSV ZIP builds, multi-entity consolidation and zero-login /supplier/:token ICT vendor portals.",
  };
}
