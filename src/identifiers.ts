import { validateCanonicalLei } from "./lei";

export const ID_TYPES = {
  LEI: "eba_qCO:qx2000",
  NATIONAL: "eba_qCO:qx2001",
  EUID: "eba_qCO:qx2002",
  CRN: "eba_qCO:qx2003",
  VAT: "eba_qCO:qx2004",
  PASSPORT: "eba_qCO:qx2005",
} as const;

export type EbaIdType = (typeof ID_TYPES)[keyof typeof ID_TYPES];

export const ID_TYPE_LABELS: Record<EbaIdType, string> = {
  [ID_TYPES.LEI]: "LEI (ISO 17442)",
  [ID_TYPES.NATIONAL]: "National Code",
  [ID_TYPES.EUID]: "EUID (European Unique Identifier)",
  [ID_TYPES.CRN]: "Corporate Registration Number (CRN)",
  [ID_TYPES.VAT]: "VAT Identification Number",
  [ID_TYPES.PASSPORT]: "Passport Number",
};

export const EEA_COUNTRY_CODES = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI",
  "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT",
  "NL", "PL", "PT", "RO", "SE", "SI", "SK", "IS", "LI", "NO",
]);

export function isEeaCountry(ebaCountry: string): boolean {
  const code = ebaCountry.startsWith("eba_GA:")
    ? ebaCountry.slice(7).toUpperCase()
    : ebaCountry.toUpperCase();
  return EEA_COUNTRY_CODES.has(code);
}

export function isKnownIdType(type: string): type is EbaIdType {
  return Object.values(ID_TYPES).includes(type as EbaIdType);
}

/**
 * Validates raw syntax of an identifier for a given eba_qCO type.
 */
export function validateIdSyntax(value: string, type: string): boolean {
  if (!value || !type || !isKnownIdType(type)) return false;
  if (type === ID_TYPES.LEI) {
    return validateCanonicalLei(value).valid;
  }
  if (type === ID_TYPES.EUID) {
    // EUID format: <2-letter country><register code>.<registration number> (e.g., DEK1101R.HRB123456)
    return /^[A-Z]{2}[A-Z0-9]{1,20}\.[A-Z0-9._-]{1,60}$/i.test(value);
  }
  // National code, CRN, VAT, Passport: bounded non-empty alphanumeric/punctuation token
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{1,79}$/.test(value);
}

/**
 * Validates regulatory eligibility under ITS (EU) 2024/2956 Art. 3 & Annex I:
 * - Legal person (eba_CT:x212) in EEA: LEI (qx2000) or EUID (qx2002)
 * - Legal person (eba_CT:x212) outside EEA: LEI (qx2000) only
 * - Natural person (eba_CT:x213): LEI, EUID, National Code, VAT, or Passport
 */
export function isEligibleProviderIdType(
  type: string,
  providerType: string,
  countryCode: string,
): { eligible: boolean; reason?: string } {
  if (!isKnownIdType(type)) {
    return { eligible: false, reason: `Unknown identifier type "${type}".` };
  }
  if (providerType === "eba_CT:x213") {
    // Natural person acting in a business capacity
    return { eligible: true };
  }
  // Legal person (eba_CT:x212) or unspecified legal person
  if (type === ID_TYPES.LEI) return { eligible: true };
  if (type === ID_TYPES.EUID) {
    if (!countryCode || isEeaCountry(countryCode)) return { eligible: true };
    return {
      eligible: false,
      reason: "Non-EEA legal-person ICT providers require an ISO 17442 LEI (eba_qCO:qx2000).",
    };
  }
  return {
    eligible: false,
    reason: `${ID_TYPE_LABELS[type]} cannot be used as the regulatory identifier for a legal-person ICT provider; supply an LEI (or EUID for EEA entities).`,
  };
}

export type ClassifiedId = {
  raw: string;
  normalized: string;
  detectedType: EbaIdType | null;
  eligibleForLegalPerson: boolean;
  leiValid?: boolean;
  expectedCheckDigits?: string | null;
  note?: string;
};

/**
 * Classifies a raw identifier string from messy vendor spreadsheets.
 * Never auto-rewrites LEI check digits.
 */
export function classifyRawIdentifier(
  rawInput: string,
  countryCode = "",
  providerType = "eba_CT:x212",
): ClassifiedId {
  const raw = rawInput.trim();
  if (!raw) {
    return {
      raw: "",
      normalized: "",
      detectedType: null,
      eligibleForLegalPerson: false,
      note: "Missing provider identifier.",
    };
  }
  const compact = raw.replace(/\s+/g, "").toUpperCase();

  // 1. Check 20-char LEI candidate
  if (/^[A-Z0-9]{18}[0-9]{2}$/.test(compact)) {
    const check = validateCanonicalLei(compact);
    return {
      raw,
      normalized: compact,
      detectedType: ID_TYPES.LEI,
      eligibleForLegalPerson: check.valid,
      leiValid: check.valid,
      expectedCheckDigits: check.expectedCheckDigits,
      note: check.valid
        ? undefined
        : `LEI fails ISO 17442 MOD 97-10 (expected check digits ${check.expectedCheckDigits}). Verify with source.`,
    };
  }

  // 2. Check EUID candidate (e.g., DEK1101R.HRB123456, FR7501.123456789)
  if (/^[A-Z]{2}[A-Z0-9]{1,20}\.[A-Z0-9._-]{2,60}$/.test(compact)) {
    const elig = isEligibleProviderIdType(ID_TYPES.EUID, providerType, countryCode);
    return {
      raw,
      normalized: compact,
      detectedType: ID_TYPES.EUID,
      eligibleForLegalPerson: elig.eligible,
      note: elig.eligible
        ? "Classified as candidate EUID (eba_qCO:qx2002); confirm against EU Business Registers."
        : elig.reason,
    };
  }

  // 3. Check EU VAT candidate (e.g., DE123456789, IE1234567FA, NL123456789B01)
  if (/^(?:VAT[:\s-]*)?([A-Z]{2}[A-Z0-9]{7,13})$/.test(compact)) {
    const vat = compact.replace(/^VAT[:\s-]*/, "");
    return {
      raw,
      normalized: vat,
      detectedType: ID_TYPES.VAT,
      eligibleForLegalPerson: providerType === "eba_CT:x213",
      note: "VAT number detected (eba_qCO:qx2004). Retained in source evidence only; legal-person ICT providers require LEI or EEA EUID.",
    };
  }

  // 4. Corporate Registration Number / National Code fallback
  return {
    raw,
    normalized: raw,
    detectedType: ID_TYPES.CRN,
    eligibleForLegalPerson: providerType === "eba_CT:x213",
    note: "Non-LEI registration code detected (eba_qCO:qx2003). Retained in source evidence only; legal-person ICT providers require LEI or EEA EUID.",
  };
}
