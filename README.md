# ClearDORA

[ClearDORA](https://cleardora.pistacks.com) checks EU DORA registers and prepares xBRL-CSV packages. The 30 checks are a technical preparation profile. They do not constitute regulatory assurance, official EBA rule execution or a submission to an NCA.

## Development

Use Node 22.15.0. From the repository root run

```sh
export PATH="/usr/local/bin:$PATH"
npm ci
npx wrangler types
npm run typecheck
npm test
npm run dev
```

Wrangler serves the local app on port 5101. AI requests may consume remote resources. Vitest disables remote bindings and outbound telemetry. The test suite exercises the Worker, SQLite Durable Objects and ZIP contents.

## Data and reporting profile

- [ITS (EU) 2024/2956](https://eur-lex.europa.eu/eli/reg_impl/2024/2956/oj/eng) and [EBA technical resources](https://www.eba.europa.eu/activities/direct-supervision-and-oversight/digital-operational-resilience-act/preparation-dora-application) are the references. The code lists in src/codes.json are derived from the EBA 4.0 dropdown workbook updated 3 March 2025. Confirm current taxonomy, deactivations, identifiers and deadlines with the receiving authority.
- Sample names, service assignments, LEIs and contracts are illustrative. A valid checksum does not prove registration or ownership. The supervisor mapping covers common authorities and may require changes for sector-specific filings.
- The requested export profile uses a flat ZIP with 19 files, DORA010000, decimalsMonetary 0 and headers for empty templates. The EBA sample uses a wrapper directory, DORA010100 and different monetary precision. ZIP validation accepts a wrapper directory. The error references are ClearDORA labels. DORA-30 reports the baseline and requires manual review of deactivations.
- The register uses minutes for recovery objectives. ZIP exports round positive durations up to whole hours and keep zero for undefined objectives. ZIP imports convert hours to minutes. Concentration checks use nominal contract amounts without FX conversion. A contract shared by providers counts once for each provider. Review the underlying spend.
- Structured inputs use parameters and tables keyed by lowercase template ID. Rows support field names or cNNNN keys. See GET /api/sample and the schema lookup tool. The CSV importer assumes standalone contracts, signatories, legal persons and direct suppliers. Review every inferred field. Add missing assessments in the JSON editor.

## Endpoints and operations

POST register JSON to /api/validate or /api/compile. The compiler returns a filename, manifest, digest, base64 ZIP and temporary download URL. Send ZIP bytes to /api/validate-zip?filename=... or use a multipart file field. POST text and an optional ai boolean to /api/extract as JSON. AI uses Workers AI only on explicit request when local parsing cannot produce a register.

Use Streamable HTTP at https://cleardora.pistacks.com/mcp and discover the tools at /.well-known/mcp.json. Free usage is metered by hashed IP, shared across HTTP and MCP. Pro uses a hashed Bearer license. Monthly MCP limits are 100 free and 10,000 Pro. AI budgets are 2 and 100. Validation is free. ZIP export requires a 2027 Filing Pass ($199 once for one LEI), Advisor / Group Pass ($499 once for up to ten LEIs) or Pro. Passes include unlimited checks and exports for 12 months without automatic renewal. Unlimited Pro exports remain subject to Worker resource limits. Keep requests and expanded archives within 8 MiB and supplier snapshots within SQLite row limits.

POST /api/v1/entitlement with Authorization Bearer and the Polar license key. Active passes return the compatibility pro flag, leiLimit and expiresAt. GET /checkout/filing-pass, /checkout/advisor-pass, /checkout/pro and their /api/checkout/ aliases redirect to Polar with a fresh random reference_id per request. Fulfillment ignores this optional reference. Only activated browser document navigations with a usable Cloudflare client IP and Sec-Fetch-Site of same-origin count as upgrade_click. A same-origin Referer can supply the origin check only when Sec-Fetch-Site is absent. Ops receives an app-scoped 16-hex IP hash for sweep detection. Direct opens, external referrals and missing metadata still redirect. A 30-second first-party cookie suppresses immediate repeats. Legacy intent POSTs remain accepted without recording clicks. Set POLAR_ORGANIZATION_ID and POLAR_BENEFIT_ID for Polar validation, or configure PRO_KEY as a Worker secret for a manually issued license. Never commit keys.

A successful non-sample register verification emits own_data_success alongside real_run. Built-in DORATEST register replays count as samples. Paid orders use checkout_paid.

The Filing Pass pricing disclosure submits an email and optional note to `POST /api/price-feedback`. This endpoint forwards up to 1,000 characters of feedback to PiStacks ops independently of checkout tracking.

The optional Worker secret `OPS_EVAL_INGEST_TOKEN` enables background quality review for register checks, compilation, extraction, ZIP validation and LEI checks, including corresponding MCP calls. Without it, the Worker skips eval ingestion. Payloads include template row counts or LEI presence, validation rule codes, issue counts and result summaries under 64 KiB, retained for up to 30 days. Register cells, LEIs, diagnostic text, raw uploads, compiled ZIPs and download links are excluded. Use `X-PiStack-Internal: 1` or `?internal=1` for QA and replays. Sample and preview runs are excluded.

Downloads expire after 24 hours and require the same Bearer license as the original compilation. Older packages without a license binding must be recompiled. Treat package URLs, owner keys and supplier links as secrets. Supplier invitations store a snapshot in SQLite. Load submitted answers before creating invitations for a changed snapshot. Replacing a workspace snapshot invalidates earlier invitations. Keep the browser session open or retain the owner key securely. Badges are opt-in self-submitted preflight results. They do not verify entity ownership.

Run npx wrangler deploy to deploy. A v-prefixed Git tag starts the OIDC publication workflow. Match server.json to the release version before tagging.

### Polar fulfillment

Bind the Worker secrets POLAR_PASS_199_PRODUCT_ID, POLAR_PASS_199_URL, POLAR_ADVISOR_499_PRODUCT_ID and POLAR_ADVISOR_499_URL. Each pass product must grant a Polar license key. An active signed grant links the validated key to the paid order through order_id. Each filing export reserves distinct reporting LEIs from b_01.02 as hashes scoped to that order. Registers containing only fictional DORATEST entities produce demo exports without reserving slots. Passes have unlimited register validation and export calls, with free-tier quotas for AI and other MCP tools. The pass expires one calendar year after order creation. A full refund permanently blocks that order.

1. In the live Polar organization, confirm the ClearDORA Pro product grants the license key benefit identified by `POLAR_BENEFIT_ID`. Confirm `POLAR_ORGANIZATION_ID` matches that organization.
2. In [Settings → Webhooks](https://polar.sh/docs/integrate/webhooks/endpoints), add an endpoint at `https://cleardora.pistacks.com/api/webhooks/polar`. Select **Raw** and subscribe to `benefit_grant.created`, `benefit_grant.updated`, `benefit_grant.cycled`, `benefit_grant.revoked`, `order.created`, `order.paid` and `order.refunded`. Save the endpoint.
3. Arrange to replay existing active grants immediately when enabling enforcement. Run `npx wrangler secret put POLAR_WEBHOOK_SECRET` in this repository. Paste the endpoint signing secret unchanged into the hidden prompt. Until configured, POSTs within the size limit return 401.
4. Redeliver the latest matching benefit event for each existing license and the latest applicable paid or refunded order from Polar and confirm HTTP 200 in the delivery log. Check the issued license with the existing license validation flow. A 200 for an unrelated benefit only acknowledges delivery.

Polar validates the Bearer key, organization, benefit, status and expiry on each licensed request. Before webhook setup, unlinked licenses use online validation. Once the webhook secret is set, a matching active signed grant is also required. The optional manual PRO_KEY remains independent. Only hashed identifiers and event state are stored. The grant ID and license key ID differ, so webhook deliveries must include properties.license_key_id to establish the link.

POLAR_PRODUCT_ID scopes payment telemetry and refunds to ClearDORA Pro. A full refund of the latest order blocks that subscription until a newer paid order and an active grant are present. Partial refunds do not revoke access. Order processing deduplicates payment events by order ID. The billing Durable Object queues checkout_paid and retries through an alarm until Ops returns 2xx. Delivery is at least once if an acknowledgement is lost. Existing counted orders are not replayed. Mark live smoke tests with X-PiStack-Internal set to 1.
