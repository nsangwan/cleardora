function remainder(s: string) {
  return BigInt(s.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55))) % 97n;
}
export function computeValidLei(prefix18: string) {
  if (!/^[A-Z0-9]{18}$/.test(prefix18))
    throw Error("Expected 18 uppercase letters or digits");
  return prefix18 + String(98n - remainder(prefix18 + "00")).padStart(2, "0");
}
export const LEI_FORMAT_HINT =
  "Supply a 20-character ISO 17442 LEI matching ^[A-Z0-9]{18}[0-9]{2}$. Use 18 uppercase letters or digits followed by 2 numeric check digits. Example: 990000DORATEST000133.";

// Registers and supplier records use the original string as an identity key.
export function validateCanonicalLei(lei: unknown) {
  if (typeof lei !== "string" || !/^[A-Z0-9]{18}[0-9]{2}$/.test(lei))
    return {
      valid: false,
      format: false,
      expectedLei: null,
      expectedCheckDigits: null,
      message: "Invalid LEI format. " + LEI_FORMAT_HINT,
      repairHint: LEI_FORMAT_HINT,
    };

  const expectedLei = computeValidLei(lei.slice(0, 18));
  const expectedCheckDigits = expectedLei.slice(-2);
  const valid = lei === expectedLei && remainder(lei) === 1n;
  return {
    valid,
    format: true,
    expectedLei,
    expectedCheckDigits,
    ...(!valid && {
      message: "LEI fails ISO 17442 MOD 97-10.",
      repairHint: `Verify the first 18 characters against the source. The expected check digits are ${expectedCheckDigits}.`,
    }),
  };
}

export function validateLei(input: unknown) {
  const trimmed = typeof input === "string" ? input.trim() : "";
  // Reject Unicode lookalikes that uppercase to ASCII.
  const lei = /^[a-zA-Z0-9]{20}$/.test(trimmed)
    ? trimmed.toUpperCase()
    : trimmed;
  const check = validateCanonicalLei(lei);
  return {
    ...check,
    normalizedLei: check.format ? lei : null,
    normalized: check.format && lei !== input,
  };
}
