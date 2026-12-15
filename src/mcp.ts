import { ids, schemas } from "./templates";
import { validateLei } from "./lei";
export const versions = ["2025-03-26", "2025-06-18", "2025-11-25"];
export const serverInfo = { name: "cleardora", version: "1.0.0" };
const register = {
  type: "object",
  properties: {
    parameters: { type: "object" },
    tables: {
      type: "object",
      properties: Object.fromEntries(
        ids.map((id) => [id, { type: "array", items: { type: "object" } }]),
      ),
    },
  },
  required: ["parameters", "tables"],
};
export const tools = [
  [
    "validate_dora_roi",
    "Check a DORA register against 30 preparation rules.",
    "register",
    register,
  ],
  [
    "compile_dora_xbrl_csv",
    "Check and compile an EBA 4.0 ZIP using an export credit.",
    "register",
    register,
  ],
  [
    "validate_lei_checksum",
    "Check an ISO 17442 identifier and return expected digits.",
    "lei",
    { type: "string" },
  ],
  [
    "lookup_dora_template_schema",
    "Get RoI columns, domain prefixes and foreign keys.",
    "template",
    { type: "string", enum: ids },
  ],
].map(([name, description, key, schema], i) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties: { [String(key)]: schema },
    required: [key],
  },
  annotations: {
    readOnlyHint: i !== 1,
    idempotentHint: i !== 1,
    openWorldHint: false,
  },
}));
export async function mcp(
  body: any,
  pro: boolean,
  quota: () => Promise<boolean>,
  run: (input: any, compile: boolean) => Promise<any>,
) {
  const { id, method, params } = body ?? {};
  const reply = (result: any) => Response.json({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) =>
    Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (body?.jsonrpc !== "2.0" || typeof method !== "string")
    return err(-32600, "Invalid request");
  if (id === undefined) return new Response(null, { status: 202 });
  if (method === "initialize")
    return reply({
      serverInfo,
      capabilities: { tools: {} },
      protocolVersion: versions.includes(params?.protocolVersion)
        ? params.protocolVersion
        : versions[2],
    });
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools });
  if (method !== "tools/call") return err(-32601, "Unknown method");
  const i = tools.findIndex((x) => x.name === params?.name),
    args = params?.arguments;
  if (
    i < 0 ||
    !args ||
    (i < 2 && !args.register) ||
    (i === 2 && typeof args.lei !== "string") ||
    (i === 3 && !ids.includes(args.template))
  )
    return err(-32602, "Invalid tool or arguments");
  let data;
  try {
    data = !(await quota())
      ? { error: "Monthly MCP quota reached." }
      : i === 3
        ? schemas[args.template]
        : i === 2
          ? validateLei(args.lei)
          : await run(args.register, i === 1);
  } catch {
    data = {
      error: "Invalid register. Supply parameters and template arrays.",
    };
  }
  const structuredContent = {
    ...data,
    ...(pro
      ? {}
      : {
          proUpgrade: {
            plan: "ClearDORA Pro ($149/mo)",
            url: "https://dora.preps.in/pricing",
            benefits:
              "Unlimited consolidation and exports, 100 AI extractions and 10,000 hosted tool calls per month.",
          },
        }),
  };
  return reply({
    structuredContent,
    isError: !!data.error,
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
  });
}
