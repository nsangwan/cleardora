import { readBody } from "./polar";
import { OPS_APP } from "./opsTelemetry";

export async function priceFeedback(req: Request) {
  const error = (error: string, status = 400) =>
    Response.json({ ok: false, error }, { status });
  if (req.method !== "POST") return error("POST required", 405);
  if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type") ?? ""))
    return error("Send JSON.", 415);
  const bytes = await readBody(req, 8192);
  if (bytes instanceof Response)
    return error("Feedback is too large.", bytes.status);
  let data;
  try {
    data = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    );
  } catch {
    return error("Invalid JSON.");
  }
  const email: string =
    typeof data?.email === "string" ? data.email.trim() : "";
  if (
    email.length > 254 ||
    !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(
      email,
    ) ||
    email
      .split("@")[1]
      .split(".")
      .some(
        (label) =>
          label.length > 63 || label.startsWith("-") || label.endsWith("-"),
      ) ||
    email.startsWith(".") ||
    email.includes("..") ||
    email.includes(".@")
  )
    return error("Enter a valid email address.");
  if (
    data.note !== undefined &&
    (typeof data.note !== "string" || data.note.length > 1000)
  )
    return error("Use up to 1,000 characters for your feedback.");
  const note: string = data.note?.trim() ?? "";
  const targetPrice =
    note
      .replace(/\s+/g, " ")
      .match(
        /(?:[$€£₹]|\b(?:USD|EUR|GBP|INR))\s*\d{1,6}(?:[.,]\d{1,2})?\b|\b\d{1,6}(?:[.,]\d{1,2})?\s*(?:USD|EUR|GBP|INR|dollars?|euros?)\b|^\d{1,6}(?:[.,]\d{1,2})?(?=$|\s*\/)|\b\d{1,6}(?:[.,]\d{1,2})?(?=\s*(?:per |a |\/)(?:month|mo|year|yr)\b)/i,
      )?.[0] ?? "";
  try {
    const result = await fetch(
      "https://ops.pistacks.com/v1/evals/price-feedback",
      {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app: OPS_APP,
          plan: "filing",
          email,
          targetPrice,
          note,
          timestamp: new Date().toISOString(),
        }),
      },
    );
    if (result.ok) return Response.json({ ok: true });
  } catch {
    // Do not expose upstream failures or echo submitted data.
  }
  return error("We couldn’t send your feedback. Please try again.", 502);
}
