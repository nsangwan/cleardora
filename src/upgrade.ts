import { ids } from "./templates";

export const PRO_MONTHLY_USD = 149;
export const PRO_CHECKOUT_URL = "https://cleardora.pistacks.com/checkout/pro";
export const FILING_URL = "https://cleardora.pistacks.com/checkout/filing-pass";
export const ADVISOR_URL =
  "https://cleardora.pistacks.com/checkout/advisor-pass";
export const passes = {
  receiptUrl: "https://cleardora.pistacks.com/pricing#receipt",
  plan: "2027 Filing Pass ($199 once)",
  filingPassUrl: FILING_URL,
  advisorPassUrl: ADVISOR_URL,
  oneTimeUsd: 199,
  leiLimit: 1,
  advisor: {
    plan: "Advisor / Group",
    oneTimeUsd: 499,
    leiLimit: 10,
    url: ADVISOR_URL,
  },
  months: 12,
  autoRenew: false,
  pro: { monthlyUsd: PRO_MONTHLY_USD, url: PRO_CHECKOUT_URL },
};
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

export function getPublicConfig(env: {
  POLAR_CHECKOUT_URL?: string;
  POLAR_PASS_199_URL?: string;
}) {
  return {
    ok: true as const,
    polarCheckoutUrl: validatePolarCheckoutUrl(env.POLAR_PASS_199_URL)
      ? FILING_URL
      : null,
    checkout: {
      filingPass: FILING_URL,
      advisorPass: ADVISOR_URL,
      pro: PRO_CHECKOUT_URL,
    },
    currencies: [...BILLING_CURRENCIES],
    billing: {
      passes,
      monthlyUsd: PRO_MONTHLY_USD,
      currencies: [...BILLING_CURRENCIES],
      wiseInvoiceAvailable: true,
    },
  };
}

export function proUpgrade(errorCount: number, templateCount = ids.length) {
  return {
    ...passes,
    checkoutUrl: FILING_URL,
    url: FILING_URL,
    wiseInvoiceUrl: WISE_INVOICE_URL,
    errorCount,
    templateCount,
    benefits:
      "Unlimited EBA 4.0 validation and xBRL-CSV ZIP exports for 12 months. No auto-renewal.",
  };
}
