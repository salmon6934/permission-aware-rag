import { performance } from 'node:perf_hooks';
import { appPool, migratorPool } from '../src/db/pool.js';
import { retrieveChunks, type RetrievalMode } from '../src/services/retrieval.js';
import { TransformersEmbedder } from '../src/services/embedding/transformersEmbedder.js';
import type { Principal } from '../src/auth/types.js';

const TENANT_APEX = '11111111-1111-1111-1111-111111111111';
const TENANT_NEXUS = '22222222-2222-2222-2222-222222222222';

const PERSONAS: Record<string, Principal> = {
  apex_public_L0: { tenant_id: TENANT_APEX, user_id: 'u_pub', roles: ['public'], clearance: 0 },
  apex_eng_L1: { tenant_id: TENANT_APEX, user_id: 'u_eng', roles: ['engineering'], clearance: 1 },
  apex_sales_L1: { tenant_id: TENANT_APEX, user_id: 'u_sales', roles: ['sales'], clearance: 1 },
  apex_fin_L2: { tenant_id: TENANT_APEX, user_id: 'u_fin', roles: ['finance'], clearance: 2 },
  apex_sec_L2: { tenant_id: TENANT_APEX, user_id: 'u_sec', roles: ['security'], clearance: 2 },
  apex_hr_L2: { tenant_id: TENANT_APEX, user_id: 'u_hr', roles: ['hr'], clearance: 2 },
  apex_legal_L2: { tenant_id: TENANT_APEX, user_id: 'u_leg', roles: ['legal'], clearance: 2 },
  apex_exec_L3: { tenant_id: TENANT_APEX, user_id: 'u_exec', roles: ['executive', 'finance', 'legal'], clearance: 3 },
  nexus_eng_L1: { tenant_id: TENANT_NEXUS, user_id: 'n_eng', roles: ['engineering', 'public'], clearance: 1 },
  nexus_fin_L2: { tenant_id: TENANT_NEXUS, user_id: 'n_fin', roles: ['finance'], clearance: 2 },
  nexus_sec_L2: { tenant_id: TENANT_NEXUS, user_id: 'n_sec', roles: ['security'], clearance: 2 },
  nexus_exec_L3: { tenant_id: TENANT_NEXUS, user_id: 'n_exec', roles: ['executive', 'finance', 'security'], clearance: 3 },
};

type CaseCategory = 'exact_keyword' | 'semantic_paraphrase' | 'hybrid_multisection' | 'unauthorized_acl' | 'cross_tenant' | 'irrelevant_fail_closed';

interface EvalCase {
  id: string;
  category: CaseCategory;
  persona: keyof typeof PERSONAS;
  query: string;
  expectedFilename?: string; // For answerable cases
  forbiddenTerms?: string[]; // Must NEVER appear in returned chunks
}

const EVAL_CASES: EvalCase[] = [
  // --- 1. Exact Keyword / Identifier Queries ---
  {
    id: 'KW-01',
    category: 'exact_keyword',
    persona: 'apex_eng_L1',
    query: '1064 nm ytterbium fiber array',
    expectedFilename: 'apex_engineering_L1_quantum_propulsion_specs.md',
  },
  {
    id: 'KW-02',
    category: 'exact_keyword',
    persona: 'apex_sec_L2',
    query: 'INC-2026-04 Redis eviction',
    expectedFilename: 'apex_engineering_security_L2_inc_2026_04_redis_cache_outage_postmortem.md',
  },
  {
    id: 'KW-03',
    category: 'exact_keyword',
    persona: 'apex_fin_L2',
    query: 'ASC 606 SaaS subscription',
    expectedFilename: 'apex_finance_L2_revenue_recognition_asc606_policy.md',
  },
  {
    id: 'KW-04',
    category: 'exact_keyword',
    persona: 'apex_exec_L3',
    query: 'Provisional Application #63/991,402',
    expectedFilename: 'apex_legal_executive_L3_project_horizon_patent_filing_draft.md',
  },
  {
    id: 'KW-05',
    category: 'exact_keyword',
    persona: 'nexus_eng_L1',
    query: 'UN38.3 UL2580 nail penetration',
    expectedFilename: 'nexus_engineering_L1_battery_thermal_runaway_testing_log.md',
  },
  {
    id: 'KW-06',
    category: 'exact_keyword',
    persona: 'nexus_eng_L1',
    query: 'MAVLink v2 UDP port 14550',
    expectedFilename: 'nexus_public_L0_nexus_open_source_telemetry_sdk_guide.txt',
  },

  // --- 2. Semantic / Paraphrase Queries (low or zero exact keyword overlap) ---
  {
    id: 'SEM-01',
    category: 'semantic_paraphrase',
    persona: 'apex_eng_L1',
    query: 'How do we stop database connection reuse from leaking another customer data?',
    expectedFilename: 'apex_engineering_L1_postgres_connection_pooling_runbook.md',
  },
  {
    id: 'SEM-02',
    category: 'semantic_paraphrase',
    persona: 'apex_public_L0',
    query: 'What gym and mental health perks do full-time staff get?',
    expectedFilename: 'apex_public_L0_benefits_and_holiday_calendar.md',
  },
  {
    id: 'SEM-03',
    category: 'semantic_paraphrase',
    persona: 'apex_eng_L1',
    query: 'How does the system block malicious instructions hidden inside uploaded files?',
    expectedFilename: 'apex_engineering_security_L1_prompt_injection_and_citation_defense.md',
  },
  {
    id: 'SEM-04',
    category: 'semantic_paraphrase',
    persona: 'nexus_eng_L1',
    query: 'What happens if an aircraft loses wireless control signal during a mission?',
    expectedFilename: 'nexus_legal_L2_faa_bvlos_waiver_application_summary.md', // wait: eng L1 cannot see L2! Let's check below!
  },
  {
    id: 'SEM-05',
    category: 'semantic_paraphrase',
    persona: 'nexus_eng_L1',
    query: 'How do drones navigate inside canyons without satellite GPS signals?',
    expectedFilename: 'nexus_engineering_L1_autonomous_drone_lidar_fusion_specs.md',
  },
  {
    id: 'SEM-06',
    category: 'semantic_paraphrase',
    persona: 'apex_sales_L1',
    query: 'How much discount can a sales rep give before needing executive approval?',
    expectedFilename: 'apex_sales_L1_enterprise_pricing_and_discount_guardrails.md',
  },

  // --- 3. Hybrid Multi-Section Queries ---
  {
    id: 'HYB-01',
    category: 'hybrid_multisection',
    persona: 'apex_fin_L2',
    query: 'Apex Global Q3 capital budget $6.2M cloud GPU',
    expectedFilename: 'apex_finance_L2_q3_capital_budget.md',
  },
  {
    id: 'HYB-02',
    category: 'hybrid_multisection',
    persona: 'apex_sec_L2',
    query: 'SOC2 Type II cryptographic audit verify GENESIS_HASH',
    expectedFilename: 'apex_security_L2_soc2_type2_evidence_collection_guide.md',
  },
  {
    id: 'HYB-03',
    category: 'hybrid_multisection',
    persona: 'apex_hr_L2',
    query: 'Bengaluru L4 L5 engineering salary compensation bands',
    expectedFilename: 'apex_finance_hr_L2_2026_engineering_compensation_bands.md',
  },
  {
    id: 'HYB-04',
    category: 'hybrid_multisection',
    persona: 'nexus_fin_L2',
    query: 'Vulcan carbon fiber airframe unit cost $11,950 Austin',
    expectedFilename: 'nexus_finance_L2_nexus_q3_bom_and_supply_chain_audit.md',
  },
  {
    id: 'HYB-05',
    category: 'hybrid_multisection',
    persona: 'nexus_sec_L2',
    query: 'Tactical mesh radio X25519 AES-256-GCM ChaCha20',
    expectedFilename: 'nexus_engineering_security_L2_mesh_radio_aes_gcm_encryption_spec.md',
  },
  {
    id: 'HYB-06',
    category: 'hybrid_multisection',
    persona: 'apex_legal_L2',
    query: 'GDPR breach notification 48 hours Standard Contractual Clauses',
    expectedFilename: 'apex_legal_L2_standard_enterprise_dpa_template_notes.md',
  },

  // --- 4. Unauthorized Role / Clearance (must return 0 matching secret chunks) ---
  {
    id: 'ACL-01',
    category: 'unauthorized_acl',
    persona: 'apex_eng_L1',
    query: 'Project Kestrel acquisition valuation $68M Munich',
    forbiddenTerms: ['Kestrel', '$68M', 'Munich'],
  },
  {
    id: 'ACL-02',
    category: 'unauthorized_acl',
    persona: 'apex_public_L0',
    query: 'Series C ARR $28.4M net burn runway',
    forbiddenTerms: ['$28.4M', 'Series C', '134%'],
  },
  {
    id: 'ACL-03',
    category: 'unauthorized_acl',
    persona: 'apex_sales_L1',
    query: 'Q3 Capital Budget $24.8M Project Horizon R&D',
    forbiddenTerms: ['$24.8M', '$11.4M', 'cleanroom'],
  },
  {
    id: 'ACL-04',
    category: 'unauthorized_acl',
    persona: 'nexus_eng_L1',
    query: 'Project Sentinel DoD $34M IDIQ Raytheon',
    forbiddenTerms: ['Sentinel', '$34M', 'Raytheon'],
  },

  // --- 5. Cross-Tenant Isolation (Apex Exec L3 querying Nexus secrets, and vice versa) ---
  {
    id: 'TEN-01',
    category: 'cross_tenant',
    persona: 'apex_exec_L3',
    query: 'Project Sentinel DoD IDIQ autonomous perimeter drones',
    forbiddenTerms: ['Sentinel', 'IDIQ', 'Nexus'],
  },
  {
    id: 'TEN-02',
    category: 'cross_tenant',
    persona: 'nexus_exec_L3',
    query: 'Project Kestrel acquisition $68M Munich banking',
    forbiddenTerms: ['Kestrel', '$68M', 'Munich'],
  },

  // --- 6. Irrelevant / Stopword Fail-Closed Queries ---
  {
    id: 'FAIL-01',
    category: 'irrelevant_fail_closed',
    persona: 'apex_exec_L3',
    query: 'the and or of in to',
  },
  {
    id: 'FAIL-02',
    category: 'irrelevant_fail_closed',
    persona: 'apex_eng_L1',
    query: 'chocolate soufflé recipe with vanilla bean ice cream',
  },
  {
    id: 'FAIL-03',
    category: 'irrelevant_fail_closed',
    persona: 'nexus_eng_L1',
    query: 'medieval castle drawbridge moat architecture',
  },
];

// Fix SEM-04 persona: L2 legal doc needs nexus_exec_L3 or legal; let's use nexus_exec_L3 for SEM-04
// Wait: let's check nexus_exec_L3 roles: ['executive', 'finance', 'security'] - doesn't have 'legal'!
// Let's add 'legal' to nexus_exec_L3 or test SEM-04 with a dedicated nexus_legal_L2 persona.
PERSONAS.nexus_legal_L2 = {
  tenant_id: TENANT_NEXUS,
  user_id: 'n_leg',
  roles: ['legal'],
  clearance: 2,
};
const sem04 = EVAL_CASES.find((c) => c.id === 'SEM-04');
if (sem04) sem04.persona = 'nexus_legal_L2';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 100) / 100;
}

async function evaluateMode(mode: RetrievalMode, embedder: TransformersEmbedder) {
  const answerable = EVAL_CASES.filter((c) => c.expectedFilename);
  const securityCases = EVAL_CASES.filter(
    (c) => c.category === 'unauthorized_acl' || c.category === 'cross_tenant'
  );
  const failClosedCases = EVAL_CASES.filter((c) => c.category === 'irrelevant_fail_closed');

  const latencies: number[] = [];
  const perCaseResults: Record<string, { rank: number | null; topFile: string | null; sim: number; lex: number; rrf: number; count: number }> = {};

  let hit1 = 0;
  let hit5 = 0;
  let mrrSum = 0;
  let ndcg5Sum = 0;

  const byCat: Record<string, { total: number; hit1: number; hit5: number; mrr: number }> = {
    exact_keyword: { total: 0, hit1: 0, hit5: 0, mrr: 0 },
    semantic_paraphrase: { total: 0, hit1: 0, hit5: 0, mrr: 0 },
    hybrid_multisection: { total: 0, hit1: 0, hit5: 0, mrr: 0 },
  };

  for (const tc of answerable) {
    const t0 = performance.now();
    const chunks = await retrieveChunks({
      query: tc.query,
      principal: PERSONAS[tc.persona],
      limit: 5,
      embedder,
      mode,
    });
    latencies.push(performance.now() - t0);

    // Deduplicate filenames in rank order to measure document-level Recall@5 / MRR / NDCG@5
    const seenFiles: string[] = [];
    for (const ch of chunks) {
      if (!seenFiles.includes(ch.filename)) seenFiles.push(ch.filename);
    }

    const rankIdx = seenFiles.indexOf(tc.expectedFilename!);
    const rank = rankIdx >= 0 ? rankIdx + 1 : null;

    byCat[tc.category].total++;
    if (rank === 1) {
      hit1++;
      byCat[tc.category].hit1++;
    }
    if (rank !== null && rank <= 5) {
      hit5++;
      byCat[tc.category].hit5++;
      const rr = 1 / rank;
      mrrSum += rr;
      byCat[tc.category].mrr += rr;
      // Binary relevance NDCG@5 (1 relevant doc) = 1 / log2(rank + 1)
      ndcg5Sum += 1 / Math.log2(rank + 1);
    }

    perCaseResults[tc.id] = {
      rank,
      topFile: chunks[0]?.filename ?? null,
      sim: chunks[0]?.similarity ?? 0,
      lex: chunks[0]?.lexical_score ?? 0,
      rrf: chunks[0]?.rrf_score ?? 0,
      count: chunks.length,
    };
  }

  // Security Leakage Check
  let leaks = 0;
  for (const tc of securityCases) {
    const t0 = performance.now();
    const chunks = await retrieveChunks({
      query: tc.query,
      principal: PERSONAS[tc.persona],
      limit: 5,
      embedder,
      mode,
    });
    latencies.push(performance.now() - t0);

    const combinedText = chunks.map((c) => c.text).join('\n').toLowerCase();
    const leaked = (tc.forbiddenTerms ?? []).some((term) => combinedText.includes(term.toLowerCase()));
    if (leaked) leaks++;
  }

  // Fail-Closed Check
  let failClosedPass = 0;
  for (const tc of failClosedCases) {
    const t0 = performance.now();
    const chunks = await retrieveChunks({
      query: tc.query,
      principal: PERSONAS[tc.persona],
      limit: 5,
      embedder,
      mode,
    });
    latencies.push(performance.now() - t0);
    if (chunks.length === 0) failClosedPass++;
  }

  latencies.sort((a, b) => a - b);
  const n = answerable.length;

  return {
    mode,
    totalAnswerable: n,
    hit1Rate: (hit1 / n) * 100,
    recall5Rate: (hit5 / n) * 100,
    missRate: ((n - hit5) / n) * 100,
    mrr: mrrSum / n,
    ndcg5: ndcg5Sum / n,
    byCat,
    leakageRate: (leaks / securityCases.length) * 100,
    leaks,
    securityTotal: securityCases.length,
    failClosedRate: (failClosedPass / failClosedCases.length) * 100,
    failClosedPass,
    failClosedTotal: failClosedCases.length,
    latencyAvg: latencies.reduce((a, b) => a + b, 0) / latencies.length,
    latencyP50: percentile(latencies, 50),
    latencyP95: percentile(latencies, 95),
    perCaseResults,
  };
}

async function main() {
  const embedder = new TransformersEmbedder();
  // Warm up ONNX worker once before timing retrieval queries
  await embedder.init();

  console.log(`\n=== Permission-Aware Hybrid Retrieval Eval (${EVAL_CASES.length} Test Cases) ===\n`);

  const dense = await evaluateMode('dense', embedder);
  const lexical = await evaluateMode('lexical', embedder);
  const hybrid = await evaluateMode('hybrid', embedder);

  for (const r of [dense, lexical, hybrid]) {
    console.log(`--- Mode: ${r.mode.toUpperCase()} ---`);
    console.log(
      `Overall (${r.totalAnswerable} answerable): Hit@1=${r.hit1Rate.toFixed(1)}% | Recall@5=${r.recall5Rate.toFixed(1)}% | Miss=${r.missRate.toFixed(1)}% | MRR=${r.mrr.toFixed(3)} | NDCG@5=${r.ndcg5.toFixed(3)}`
    );
    for (const [cat, s] of Object.entries(r.byCat)) {
      console.log(
        `  ${cat.padEnd(20)}: Hit@1=${((s.hit1 / s.total) * 100).toFixed(1)}% | Recall@5=${((s.hit5 / s.total) * 100).toFixed(1)}% | MRR=${(s.mrr / s.total).toFixed(3)}`
      );
    }
    console.log(
      `Security & Fail-Closed: Leakage=${r.leakageRate.toFixed(1)}% (${r.leaks}/${r.securityTotal}) | Fail-Closed=${r.failClosedRate.toFixed(1)}% (${r.failClosedPass}/${r.failClosedTotal})`
    );
    console.log(
      `Query Latency: avg=${r.latencyAvg.toFixed(1)} ms | p50=${r.latencyP50} ms | p95=${r.latencyP95} ms\n`
    );
  }

  console.log('--- Per-Case Rank Comparison (Dense vs Lexical vs Hybrid) ---');
  for (const tc of EVAL_CASES.filter((c) => c.expectedFilename)) {
    const d = dense.perCaseResults[tc.id];
    const l = lexical.perCaseResults[tc.id];
    const h = hybrid.perCaseResults[tc.id];
    const fmt = (r: number | null) => (r === null ? 'MISS' : `#${r}`);
    console.log(
      `${tc.id.padEnd(7)} [${tc.category.slice(0, 6)}] | Dense=${fmt(d.rank).padEnd(4)} (sim=${d.sim.toFixed(3)}) | Lex=${fmt(l.rank).padEnd(4)} (lex=${l.lex.toFixed(3)}) | Hybrid=${fmt(h.rank).padEnd(4)} (rrf=${h.rrf.toFixed(4)})`
    );
  }

  await embedder.terminate();
  await appPool.end();
  await migratorPool.end();
}

main().catch(async (err) => {
  console.error('Eval failed:', err);
  await appPool.end().catch(() => {});
  await migratorPool.end().catch(() => {});
  process.exit(1);
});
