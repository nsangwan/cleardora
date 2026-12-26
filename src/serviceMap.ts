export interface EbaServiceDefinition {
  code: string;
  shortCode: string;
  label: string;
  keywords: string[];
}

export const EBA_ICT_SERVICES: EbaServiceDefinition[] = [
  {
    code: "eba_TA:S01",
    shortCode: "S01",
    label: "ICT project management",
    keywords: ["project management", "pmo", "delivery management", "programme management", "agile coaching"],
  },
  {
    code: "eba_TA:S02",
    shortCode: "S02",
    label: "ICT development",
    keywords: ["software development", "app development", "custom dev", "engineering", "coding", "devops", "ci/cd", "github", "gitlab"],
  },
  {
    code: "eba_TA:S03",
    shortCode: "S03",
    label: "ICT help desk and first level support",
    keywords: ["help desk", "helpdesk", "service desk", "first level support", "l1 support", "it support", "zendesk", "servicenow"],
  },
  {
    code: "eba_TA:S04",
    shortCode: "S04",
    label: "ICT security management services",
    keywords: ["soc", "siem", "security", "cybersecurity", "penetration test", "pentest", "firewall", "waf", "edr", "crowdstrike", "cloudflare", "ddos", "threat"],
  },
  {
    code: "eba_TA:S05",
    shortCode: "S05",
    label: "Provision of data",
    keywords: ["market data", "data feed", "bloomberg", "refinitiv", "reuters", "credit bureau", "sanctions list", "kyc data", "data provider"],
  },
  {
    code: "eba_TA:S06",
    shortCode: "S06",
    label: "Data analysis",
    keywords: ["data analysis", "analytics", "bi", "business intelligence", "snowflake", "databricks", "tableau", "power bi", "reporting analytics"],
  },
  {
    code: "eba_TA:S07",
    shortCode: "S07",
    label: "ICT, facilities and hosting services (excluding Cloud services)",
    keywords: ["colocation", "colo", "data centre", "data center", "datacenter", "on-prem hosting", "dedicated server", "equinix", "interxion", "mainframe"],
  },
  {
    code: "eba_TA:S08",
    shortCode: "S08",
    label: "Computation",
    keywords: ["computation", "hpc", "grid computing", "batch processing", "quant compute", "risk engine compute"],
  },
  {
    code: "eba_TA:S09",
    shortCode: "S09",
    label: "Non-Cloud Data storage",
    keywords: ["backup tape", "offsite storage", "san storage", "nas", "archival storage", "non-cloud storage"],
  },
  {
    code: "eba_TA:S10",
    shortCode: "S10",
    label: "Telecom carrier",
    keywords: ["telecom", "telecommunications", "mpls", "wan", "leased line", "fibre", "fiber", "isp", "vodafone", "telekom", "orange business", "bt global"],
  },
  {
    code: "eba_TA:S11",
    shortCode: "S11",
    label: "Network infrastructure",
    keywords: ["network", "sd-wan", "vpn", "dns", "cdn", "routing", "switching", "cisco", "swift", "interbank network"],
  },
  {
    code: "eba_TA:S12",
    shortCode: "S12",
    label: "Hardware and physical devices",
    keywords: ["hardware", "atm", "pos terminal", "hsm", "workstation", "laptop", "server hardware", "physical device", "dell", "hpe"],
  },
  {
    code: "eba_TA:S13",
    shortCode: "S13",
    label: "Software licencing (excluding SaaS)",
    keywords: ["software license", "software licence", "on-premise license", "oracle database", "sap erp", "core banking license", "perpetual license"],
  },
  {
    code: "eba_TA:S14",
    shortCode: "S14",
    label: "ICT operation management (including maintenance)",
    keywords: ["managed service", "msp", "operations management", "infrastructure maintenance", "system administration", "patch management", "monitoring"],
  },
  {
    code: "eba_TA:S15",
    shortCode: "S15",
    label: "ICT Consulting",
    keywords: ["consulting", "advisory", "architecture review", "it audit support", "implementation partner"],
  },
  {
    code: "eba_TA:S16",
    shortCode: "S16",
    label: "ICT Risk management",
    keywords: ["risk management", "grc", "compliance platform", "continuity management", "bcm", "disaster recovery planning"],
  },
  {
    code: "eba_TA:S17",
    shortCode: "S17",
    label: "Cloud services: IaaS",
    keywords: ["iaas", "aws", "amazon web services", "ec2", "azure vm", "google cloud", "gcp", "cloud infrastructure", "compute cloud", "s3"],
  },
  {
    code: "eba_TA:S18",
    shortCode: "S18",
    label: "Cloud services: PaaS",
    keywords: ["paas", "platform as a service", "kubernetes", "managed database", "rds", "heroku", "cloudflare workers", "azure app service", "cloud platform"],
  },
  {
    code: "eba_TA:S19",
    shortCode: "S19",
    label: "Cloud services: SaaS",
    keywords: ["saas", "software as a service", "microsoft 365", "office 365", "salesforce", "okta", "iam", "sso", "stripe", "payment gateway", "payment switch", "core banking saas", "workday", "slack", "atlassian", "jira"],
  },
];

export const SERVICE_BY_CODE = new Map(EBA_ICT_SERVICES.map((s) => [s.code, s]));

export interface ServiceClassification {
  code: string;
  label: string;
  confidence: "high" | "medium" | "low";
  rationale: string;
  explicit: boolean;
}

export function getServiceLabel(code: string): string {
  const normalized = code.replace(/^eba_ZZ:S/, "eba_TA:S");
  return SERVICE_BY_CODE.get(normalized)?.label ?? normalized;
}

export function classifyServiceDescription(input: string): ServiceClassification | null {
  const raw = input.trim();
  if (!raw) return null;

  // 1. Direct EBA code match (e.g., eba_TA:S17, eba_ZZ:S06, S19)
  const direct = raw.match(/^(?:eba_(?:TA|ZZ):)?(S(?:0[1-9]|1[0-9]))\b/i);
  if (direct) {
    const code = "eba_TA:" + direct[1].toUpperCase();
    const def = SERVICE_BY_CODE.get(code)!;
    return {
      code,
      label: def.label,
      confidence: "high",
      rationale: `Explicit EBA service code ${direct[1].toUpperCase()}.`,
      explicit: true,
    };
  }

  const lower = raw.toLowerCase();
  let best: { def: EbaServiceDefinition; score: number; matched: string[] } | null = null;

  for (const def of EBA_ICT_SERVICES) {
    const matched: string[] = [];
    let score = 0;
    for (const kw of def.keywords) {
      if (lower.includes(kw)) {
        matched.push(kw);
        score += kw.includes(" ") ? 3 : 2;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { def, score, matched };
    }
  }

  if (!best) return null;

  const confidence: "high" | "medium" | "low" =
    best.score >= 4 ? "medium" : "low";

  return {
    code: best.def.code,
    label: best.def.label,
    confidence,
    rationale: `Matched description keywords (${best.matched.join(", ")}) to ${best.def.shortCode} (${best.def.label}). Confirm against contracted ICT service scope.`,
    explicit: false,
  };
}
