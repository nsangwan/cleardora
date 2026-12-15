import { ids } from "./templates";

export function proUpgrade(
  url: string,
  errorCount: number,
  templateCount = ids.length,
) {
  return {
    plan: "ClearDORA Pro ($149/mo)",
    url,
    errorCount,
    templateCount,
    benefits:
      "Pro includes unlimited 15-template xBRL-CSV ZIP builds, multi-entity consolidation and zero-login /supplier/:token ICT vendor portals.",
  };
}
