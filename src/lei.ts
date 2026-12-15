function remainder(s: string) {
  return BigInt(s.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55))) % 97n;
}
export function computeValidLei(prefix18: string) {
  if (!/^[A-Z0-9]{18}$/.test(prefix18))
    throw Error("Expected 18 uppercase letters or digits");
  return prefix18 + String(98n - remainder(prefix18 + "00")).padStart(2, "0");
}
export function validateLei(lei: string) {
  const format = /^[A-Z0-9]{18}[0-9]{2}$/.test(lei);
  const expectedLei = /^[A-Z0-9]{18}/.test(lei)
    ? computeValidLei(lei.slice(0, 18))
    : null;
  return {
    valid: format && lei === expectedLei && remainder(lei) === 1n,
    format,
    expectedLei,
    expectedCheckDigits: expectedLei?.slice(-2) ?? null,
  };
}
