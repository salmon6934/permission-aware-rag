import fs from 'node:fs';
import path from 'node:path';

interface DocSpec {
  tenant: 'apex' | 'nexus';
  roles: string[];
  sensitivity: 0 | 1 | 2 | 3;
  slug: string;
  ext: 'md' | 'txt';
  domain: string;
  title: string;
  sections: Array<{ heading: string; subheading?: string; body: string }>;
}

const TENANT_NAMES = {
  apex: 'Apex Global Inc',
  nexus: 'Nexus Dynamics LLC',
};

const DOCS: DocSpec[] = [
  // --- APEX GLOBAL INC (23 new docs -> 29 total with existing 6) ---
  {
    tenant: 'apex',
    roles: ['public'],
    sensitivity: 0,
    slug: 'benefits_and_holiday_calendar',
    ext: 'md',
    domain: 'HR',
    title: '2026 Global Benefits & Holiday Calendar',
    sections: [
      {
        heading: 'Core Health & Wellness Coverage',
        body: 'All full-time employees at Apex Global Inc receive comprehensive medical, dental, and vision coverage effective on their start date. Annual wellness stipends of $1,200 can be applied toward gym memberships, ergonomic home-office equipment, or mental health coaching.',
      },
      {
        heading: 'Observed Holidays & PTO',
        body: 'Apex observes 12 regional public holidays per year plus a winter shutdown from December 24 through January 1. Employees accrue 20 days of flexible paid time off annually.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['public'],
    sensitivity: 0,
    slug: 'office_badge_and_visitor_policy',
    ext: 'txt',
    domain: 'Security',
    title: 'Physical Office Access & Visitor Policy',
    sections: [
      {
        heading: 'Badge Requirements',
        body: 'All employees and contractors must wear their RFID access badge visibly while inside Bengaluru and San Francisco facilities. Tailgating through secure turnstiles is strictly prohibited.',
      },
      {
        heading: 'Visitor Escort Rules',
        body: 'External visitors must register at reception with government-issued photo ID, sign a standard visitor NDA, and remain escorted by an Apex host at all times.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'postgres_connection_pooling_runbook',
    ext: 'md',
    domain: 'Engineering',
    title: 'PostgreSQL Connection Pooling & RLS Runbook',
    sections: [
      {
        heading: 'PgBouncer & Transaction Scoping',
        body: 'Production services use transaction-level pooling with max_client_conn=1000 and default_pool_size=40. Never issue session-level SET app.tenant_id; always use SELECT set_config(\'app.tenant_id\', $1, true) inside an explicit BEGIN/COMMIT block so pooled connections reset cleanly.',
      },
      {
        heading: 'HNSW Index Maintenance',
        subheading: 'Vacuum & Iterative Scan Tuning',
        body: 'Monitor pg_stat_user_indexes for idx_chunks_embedding_hnsw bloat after bulk deletions. Set hnsw.ef_search=100 and hnsw.iterative_scan=strict_order per transaction when selective role filters are active.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'kubernetes_ingress_tls_architecture',
    ext: 'md',
    domain: 'Engineering',
    title: 'Kubernetes Ingress & mTLS Mesh Architecture',
    sections: [
      {
        heading: 'Envoy Gateway & Cert-Manager',
        body: 'All external traffic terminates at Envoy Gateway with TLS 1.3 enforced and OCSP stapling enabled. Internal service-to-service calls use SPIFFE-backed mTLS certificates rotated every 24 hours via cert-manager.',
      },
      {
        heading: 'Rate Limiting & Circuit Breakers',
        body: 'API gateways enforce 120 requests/minute per IP and 600 requests/minute per tenant_id. Upstream LLM calls use a 30s timeout and trip the circuit breaker after 5 consecutive 503 responses.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'ci_cd_pipeline_and_sbom_standards',
    ext: 'md',
    domain: 'Engineering',
    title: 'CI/CD Pipeline & Software Bill of Materials Standards',
    sections: [
      {
        heading: 'Build & Provenance',
        body: 'GitHub Actions builds multi-stage Docker images on ubuntu-latest, generates CycloneDX SBOMs via syft, and signs artifacts with cosign keyless OIDC.',
      },
      {
        heading: 'Mandatory Test Gates',
        body: 'Pull requests must pass TypeScript strict compilation, ESLint, unit tests, and PostgreSQL RLS isolation tests before merge.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering', 'security'],
    sensitivity: 2,
    slug: 'inc_2026_04_redis_cache_outage_postmortem',
    ext: 'md',
    domain: 'Engineering',
    title: 'Incident Postmortem INC-2026-04: Redis Eviction Storm',
    sections: [
      {
        heading: 'Incident Summary & Timeline',
        body: 'On April 14, 2026 at 09:12 UTC, the primary rate-limit Redis cluster hit maxmemory (4 GB) due to unexpiring session keys from a misconfigured batch job, causing 14 minutes of elevated 503 errors on /query.',
      },
      {
        heading: 'Root Cause & Remediation',
        subheading: 'TTL Enforcement & Memory Guardrails',
        body: 'The batch worker omitted EXPIRE on temporary keys. Remediation: enforced volatile-lru eviction policy, added mandatory 300s TTLs, and configured Prometheus alerts at 75% memory utilization.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering', 'product'],
    sensitivity: 1,
    slug: 'q4_rag_platform_roadmap',
    ext: 'md',
    domain: 'Product',
    title: 'Q4 Enterprise RAG Platform Roadmap',
    sections: [
      {
        heading: 'Hybrid Search & Reranking',
        body: 'Q4 deliverables include PostgreSQL tsvector + HNSW Reciprocal Rank Fusion (RRF), structure-aware contextual chunking at 900 chars, and an automated evaluation harness measuring Recall@10, faithfulness, and zero-leakage.',
      },
      {
        heading: 'Connector Expansion',
        body: 'Planned ingestion connectors cover Confluence Cloud, Notion workspaces, and S3-backed SharePoint exports with incremental ACL sync.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['product', 'sales'],
    sensitivity: 1,
    slug: 'enterprise_sla_and_support_tiers',
    ext: 'md',
    domain: 'Sales',
    title: 'Enterprise SLA & Support Tier Matrix',
    sections: [
      {
        heading: 'Availability Commitments',
        body: 'Apex Enterprise tier guarantees 99.95% monthly API uptime with a 15-minute P1 incident response SLA and dedicated Slack channel support. Standard tier offers 99.9% uptime and 4-hour business-day response.',
      },
      {
        heading: 'Data Residency Options',
        body: 'Customers on Enterprise Plus can pin PostgreSQL clusters to us-east-1, eu-central-1 (Frankfurt), or ap-south-1 (Mumbai).',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['sales'],
    sensitivity: 1,
    slug: 'enterprise_pricing_and_discount_guardrails',
    ext: 'md',
    domain: 'Sales',
    title: 'Enterprise Pricing & Discount Approval Guardrails',
    sections: [
      {
        heading: 'Annual Seat & Ingestion Pricing',
        body: 'Base platform license is $48,000/year including 500k indexed vector chunks and 100 active seats. Additional 100k chunks are priced at $4,500/year.',
      },
      {
        heading: 'Discount Authority',
        body: 'Account Executives may approve up to 10% discount for multi-year commitments. Discounts between 11% and 25% require VP of Sales and Finance Deal Desk sign-off.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['sales', 'marketing'],
    sensitivity: 0,
    slug: 'customer_case_study_helios_aerospace',
    ext: 'txt',
    domain: 'Sales',
    title: 'Customer Case Study: Helios Aerospace',
    sections: [
      {
        heading: 'Challenge & Solution',
        body: 'Helios Aerospace consolidated 1.2 million engineering and compliance documents into Apex Permission-Aware RAG, eliminating cross-program data exposure between defense and commercial teams.',
      },
      {
        heading: 'Measured Impact',
        body: 'Search resolution time dropped from 18 minutes to 4.2 seconds with 100% auditability for AS9100 compliance reviews.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['finance'],
    sensitivity: 2,
    slug: 'aws_and_supabase_q2_invoice_reconciliation',
    ext: 'md',
    domain: 'Finance',
    title: 'Q2 Cloud Infrastructure Invoice Reconciliation',
    sections: [
      {
        heading: 'Compute & Database Spend',
        body: 'Q2 AWS EKS compute totaled $184,200, while managed PostgreSQL + pgvector clusters accounted for $62,400. Reserved Instance coverage reached 72%, saving $31,800 over on-demand rates.',
      },
      {
        heading: 'LLM Token & API Spend',
        body: 'Google Gemini API inference totaled $14,950 across 4.8 million grounded queries, averaging $0.0031 per query.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['finance'],
    sensitivity: 2,
    slug: 'revenue_recognition_asc606_policy',
    ext: 'md',
    domain: 'Finance',
    title: 'ASC 606 SaaS Revenue Recognition Policy',
    sections: [
      {
        heading: 'Subscription & Implementation Bundling',
        body: 'Annual SaaS subscription fees are recognized ratably over the 12-month contract term. Non-refundable onboarding fees under $15,000 are bundled with the subscription performance obligation.',
      },
      {
        heading: 'Usage Overages',
        body: 'Chunk storage and query overages are billed monthly in arrears and recognized in the period consumed.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['finance', 'hr'],
    sensitivity: 2,
    slug: '2026_engineering_compensation_bands',
    ext: 'md',
    domain: 'HR',
    title: '2026 Engineering & Security Compensation Bands',
    sections: [
      {
        heading: 'San Francisco & Bengaluru Bands',
        body: 'L4 Senior Engineer (SF): $175k–$205k base + 0.08% equity. L5 Staff Engineer (SF): $215k–$250k base + 0.15% equity. Bengaluru bands are calibrated at 0.48x US Tier-1 cash equivalents with identical equity grants.',
      },
      {
        heading: 'Annual Refreshers',
        body: 'Performance-based equity refreshers vest over 4 years with a 25% annual cliff for Exceeds Expectations ratings.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['hr'],
    sensitivity: 2,
    slug: 'performance_calibration_and_pip_guidelines',
    ext: 'txt',
    domain: 'HR',
    title: 'Performance Calibration & PIP Guidelines',
    sections: [
      {
        heading: 'Biannual Review Cycle',
        body: 'Engineering and G&A managers submit calibration packets in May and November. Ratings use a 4-point scale: Needs Improvement, Meets Expectations, Exceeds Expectations, and Redefining.',
      },
      {
        heading: 'Performance Improvement Plans',
        body: 'Any formal 60-day PIP requires HR Business Partner review and documented bi-weekly milestone check-ins.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['security'],
    sensitivity: 2,
    slug: 'jwt_and_kms_key_rotation_sop',
    ext: 'md',
    domain: 'Security',
    title: 'JWT Signing & KMS Key Rotation SOP',
    sections: [
      {
        heading: 'HMAC & Asymmetric Key Rotation',
        body: 'Production JWT signing keys are stored in AWS KMS and rotated every 90 days. During rotation, the gateway accepts both kid-v1 and kid-v2 for a 24-hour overlap window before revoking kid-v1.',
      },
      {
        heading: 'Emergency Revocation',
        body: 'If a signing secret is suspected compromised, Security On-Call triggers immediate secret rotation via Terraform and invalidates active /demo and service tokens.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['security', 'engineering'],
    sensitivity: 2,
    slug: 'q2_external_penetration_test_report',
    ext: 'md',
    domain: 'Security',
    title: 'Q2 2026 External Penetration Test Findings (CobaltSec)',
    sections: [
      {
        heading: 'Executive Summary',
        body: 'CobaltSec conducted a 10-day grey-box penetration test against the Fastify API and PostgreSQL RLS layer. Zero critical or high tenant-isolation bypasses were discovered.',
      },
      {
        heading: 'Medium & Low Findings',
        subheading: 'Remediation Tracking',
        body: 'Finding MED-01: Missing X-Content-Type-Options: nosniff header on /health and /metrics (remediated). Finding LOW-02: Verbose Zod validation path names on malformed multipart uploads (remediated).',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['security'],
    sensitivity: 2,
    slug: 'soc2_type2_evidence_collection_guide',
    ext: 'md',
    domain: 'Security',
    title: 'SOC2 Type II Continuous Evidence Collection Guide',
    sections: [
      {
        heading: 'Cryptographic Audit Ledger Verification',
        body: 'Auditors verify query-level access controls by running GET /audit/verify, which recomputes the SHA-256 hash chain from GENESIS_HASH across all tenant audit_events.',
      },
      {
        heading: 'Access Reviews',
        body: 'Quarterly RBAC and clearance-level reviews are exported from Okta and matched against PostgreSQL app_user role privileges.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['legal'],
    sensitivity: 2,
    slug: 'standard_enterprise_dpa_template_notes',
    ext: 'md',
    domain: 'Legal',
    title: 'GDPR & DPDP Data Processing Addendum (DPA) Playbook',
    sections: [
      {
        heading: 'Subprocessor List & SCCs',
        body: 'Apex Global Inc relies on AWS (hosting), Supabase/PostgreSQL (storage), and Google Cloud Vertex/Gemini (inference with zero data retention). Standard Contractual Clauses (Module 2) apply to EU-to-US transfers.',
      },
      {
        heading: 'Breach Notification Window',
        body: 'Legal commits to notifying affected controllers within 48 hours of confirming a personal data breach.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['legal', 'executive'],
    sensitivity: 3,
    slug: 'project_horizon_patent_filing_draft',
    ext: 'md',
    domain: 'Legal',
    title: 'Confidential Patent Filing: Closed-Loop Cryo-Photonic Thruster',
    sections: [
      {
        heading: 'Claims & Novelty',
        body: 'USPTO Provisional Application #63/991,402 covers the 1064nm ytterbium-doped optical cavity feedback loop operating at 4.2K with 99.4% propulsion efficiency.',
      },
      {
        heading: 'Prior Art Differentiation',
        body: 'Unlike Hall-effect thrusters, Project Horizon eliminates xenon propellant ionization erosion by using superconducting magnetic confinement.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['executive'],
    sensitivity: 3,
    slug: 'q3_mna_target_shortlist_kestrel_ai',
    ext: 'md',
    domain: 'Executive',
    title: 'Board Confidential: Project Kestrel Acquisition Valuation',
    sections: [
      {
        heading: 'Valuation & Deal Structure',
        body: 'Apex Executive Committee proposes an all-cash + earnout offer of $68M ($52M upfront, $16M ARR milestone earnout) for Kestrel AI, a Munich-based enterprise search startup.',
      },
      {
        heading: 'Synergy & Integration',
        body: 'Acquiring Kestrel adds 14 enterprise European banking logos and proprietary German/French legal tokenization models.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['executive', 'finance'],
    sensitivity: 3,
    slug: 'series_c_investor_deck_metrics',
    ext: 'md',
    domain: 'Executive',
    title: 'Series C Confidential Metrics & ARR Bridge',
    sections: [
      {
        heading: 'Net Dollar Retention & Gross Margin',
        body: 'Apex Global ended Q2 2026 at $28.4M ARR (+118% YoY), 134% Net Dollar Retention, and 81.5% SaaS gross margin after LLM inference costs.',
      },
      {
        heading: 'Runway & Burn',
        body: 'Current cash balance is $41.2M with net monthly burn at $1.9M, providing 21+ months of runway ahead of the Q1 2027 Series C.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'worker_threads_onnx_tuning_notes',
    ext: 'txt',
    domain: 'Engineering',
    title: 'Worker Threads ONNX Inference Tuning Notes',
    sections: [
      {
        heading: 'Event Loop Isolation',
        body: 'Offloading Xenova/all-MiniLM-L6-v2 to Node.js worker_threads reduced /health P95 tail latency during 122-chunk ingestion from 3,415.5 ms to 127.5 ms (26.8x improvement).',
      },
      {
        heading: 'Queue & Timeout Settings',
        body: 'TransformersEmbedder bounds pending jobs to maxQueueSize=64 and jobTimeoutMs=30000, returning HTTP 503 if worker capacity is saturated.',
      },
    ],
  },
  {
    tenant: 'apex',
    roles: ['engineering', 'security'],
    sensitivity: 1,
    slug: 'prompt_injection_and_citation_defense',
    ext: 'md',
    domain: 'Security',
    title: 'Prompt Injection & Citation Validation Architecture',
    sections: [
      {
        heading: 'Per-Request Boundary Nonces',
        body: 'buildStructuredPrompt wraps retrieved chunks inside === BEGIN AUTHORIZED CONTEXT CTX_<12-hex> === delimiters and escapes any matching delimiter patterns inside untrusted document text.',
      },
      {
        heading: 'Citation Stripping',
        body: 'validateCitations parses every [Doc: <id>, Chunk: <id>] tag emitted by Gemini and replaces any fabricated or unauthorized ID with [UNVERIFIED_CITATION_REMOVED].',
      },
    ],
  },

  // --- NEXUS DYNAMICS LLC (22 new docs -> 25 total with existing 3) ---
  {
    tenant: 'nexus',
    roles: ['public'],
    sensitivity: 0,
    slug: 'nexus_sustainability_and_esg_report',
    ext: 'md',
    domain: 'Public',
    title: 'Nexus Dynamics 2026 Sustainability & ESG Summary',
    sections: [
      {
        heading: 'Carbon-Neutral Test Ranges',
        body: 'Nexus Dynamics LLC offsets 100% of flight-range electricity via wind PPAs in West Texas and recycles 94% of lithium-sulfur battery test cells.',
      },
      {
        heading: 'Community STEM Grants',
        body: 'Nexus donated $250,000 in robotics kits to 40 public high schools in Austin and Seattle during 2026.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['public'],
    sensitivity: 0,
    slug: 'nexus_open_source_telemetry_sdk_guide',
    ext: 'txt',
    domain: 'Engineering',
    title: 'Nexus Open-Source Drone Telemetry SDK Quickstart',
    sections: [
      {
        heading: 'Installation & MAVLink Bridge',
        body: 'Install @nexus/telemetry-sdk via npm. The SDK decodes MAVLink v2 heartbeat, GPS, and IMU frames over UDP port 14550 at 50 Hz.',
      },
      {
        heading: 'License',
        body: 'The client telemetry parser is licensed under Apache-2.0; onboard flight-control firmware remains proprietary.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'autonomous_drone_lidar_fusion_specs',
    ext: 'md',
    domain: 'Engineering',
    title: 'Project Vulcan: LiDAR-Visual Inertial Odometry Specs',
    sections: [
      {
        heading: 'Sensor Suite & Latency Budget',
        body: 'Vulcan drones fuse a 64-beam solid-state LiDAR (20 Hz) with dual global-shutter stereo cameras (60 Hz) on an NVIDIA Jetson Orin NX, maintaining pose estimation latency under 11 ms in GPS-denied canyons.',
      },
      {
        heading: 'Obstacle Avoidance Envelope',
        body: 'Minimum braking clearance is 2.4 meters at 18 m/s cruise velocity with dynamic wind-gust compensation up to 35 knots.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'vulcan_flight_firmware_ota_protocol',
    ext: 'md',
    domain: 'Engineering',
    title: 'Vulcan Flight Controller OTA Update Protocol',
    sections: [
      {
        heading: 'A/B Partition Rollback',
        body: 'Flight firmware images are signed with Ed25519 keys and flashed to inactive slot B. If pre-arm health checks fail within 15 seconds of boot, the bootloader automatically reverts to slot A.',
      },
      {
        heading: 'Bandwidth Throttling',
        body: 'OTA delta patches average 4.2 MB and are restricted to ground-station Wi-Fi 6 links; in-flight firmware updates are hardware-interlocked.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'battery_thermal_runaway_testing_log',
    ext: 'md',
    domain: 'Engineering',
    title: 'Solid-State Battery Thermal Runaway Test Report',
    sections: [
      {
        heading: 'Nail Penetration & Overcharge Tests',
        body: 'Nexus Gen-3 48V packs passed UN38.3 and UL2580 nail-penetration tests with peak cell skin temperature capped at 74°C and zero flame propagation across adjacent modules.',
      },
      {
        heading: 'Cycle Life',
        body: 'Capacity retention measured 88.6% after 900 fast-charge cycles at 2C.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering', 'security'],
    sensitivity: 2,
    slug: 'mesh_radio_aes_gcm_encryption_spec',
    ext: 'md',
    domain: 'Security',
    title: 'Tactical Mesh Radio AES-256-GCM Link Encryption',
    sections: [
      {
        heading: 'Session Key Exchange',
        body: 'Swarm nodes establish pairwise X25519 ephemeral keys on mission launch and rotate AES-256-GCM traffic keys every 10 minutes or 100k frames.',
      },
      {
        heading: 'Anti-Jamming Hopping',
        body: 'FHSS hops across 50 channels in the 2.4 GHz / 900 MHz ISM bands at 400 hops/second using a mission-seeded ChaCha20 PRNG.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering', 'product'],
    sensitivity: 1,
    slug: 'swarm_fleet_dashboard_v3_prd',
    ext: 'md',
    domain: 'Product',
    title: 'Nexus Fleet Command v3.0 Product Requirements',
    sections: [
      {
        heading: 'Multi-Drone Mission Replay',
        body: 'Operators can scrub synchronized 3D flight paths, battery telemetry, and geofence alerts for up to 32 simultaneous drones in WebGL.',
      },
      {
        heading: 'Automated FAA Part 107 Logs',
        body: 'Every sortie exports signed JSON + PDF flight logs with pilot-in-command ID, airspace authorization token, and maintenance anomalies.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['product', 'sales'],
    sensitivity: 1,
    slug: 'nexus_vs_aerovironment_battlecard',
    ext: 'md',
    domain: 'Sales',
    title: 'Competitive Battlecard: Nexus Vulcan vs Rival UAVs',
    sections: [
      {
        heading: 'Key Differentiators',
        body: 'Vulcan delivers 58-minute endurance with 4.5 kg payload capacity—32% longer loiter time than competing quadrotors—plus native GPS-denied LiDAR navigation.',
      },
      {
        heading: 'Objection Handling',
        body: 'When prospects ask about NDAA Section 889 compliance, point to our 100% US/allied-sourced flight controller and Sony/Samsung cell BOM.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['sales'],
    sensitivity: 1,
    slug: 'maritime_offshore_inspection_pricing',
    ext: 'txt',
    domain: 'Sales',
    title: 'Offshore Wind & Maritime Inspection Package Pricing',
    sections: [
      {
        heading: 'Turnkey Fleet Bundle',
        body: 'The Maritime Starter Bundle includes 2x Vulcan-M weatherproof drones, 1x ruggedized ground station, and 1-year Fleet Command SaaS for $115,000.',
      },
      {
        heading: 'Per-Flight Analytics Add-on',
        body: 'Automated turbine blade crack-detection AI is licensed at $1,200/month per wind farm.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['finance'],
    sensitivity: 2,
    slug: 'nexus_q3_bom_and_supply_chain_audit',
    ext: 'md',
    domain: 'Finance',
    title: 'Nexus Q3 Bill of Materials & Carbon-Fiber Cost Audit',
    sections: [
      {
        heading: 'Unit Economics',
        body: 'Vulcan airframe COGS dropped from $14,800 to $11,950 per unit after switching carbon-fiber layup to automated autoclave tooling in Austin.',
      },
      {
        heading: 'Tariff & Buffer Inventory',
        body: 'Finance approved $2.8M in working capital to hold 6 months of buffer stock for brushless ESCs and IMUs.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['finance'],
    sensitivity: 2,
    slug: 'nexus_2026_rd_tax_credit_memo',
    ext: 'md',
    domain: 'Finance',
    title: 'Section 174 R&D Tax Credit & Capitalization Memo',
    sections: [
      {
        heading: 'Qualified Research Expenses',
        body: 'Nexus documented $9.4M in qualified domestic R&D wages and prototype materials for FY2025, yielding an estimated $780k federal R&D tax credit.',
      },
      {
        heading: 'Amortization Schedule',
        body: 'Domestic R&D expenses are amortized over 5 years under IRC Section 174.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['hr'],
    sensitivity: 2,
    slug: 'nexus_flight_test_hazard_pay_policy',
    ext: 'md',
    domain: 'HR',
    title: 'Field Flight-Test Per Diem & Hazard Pay Policy',
    sections: [
      {
        heading: 'Remote Range Compensation',
        body: 'Field engineers deployed to West Texas or offshore vessels receive a $175/day hazard & remote-site stipend plus $85/day meals per diem.',
      },
      {
        heading: 'Safety Stand-Down Authority',
        body: 'Any crew member may call an immediate safety stop without management approval if wind gusts exceed 30 knots or battery temperatures exceed 55°C.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['hr', 'legal'],
    sensitivity: 2,
    slug: 'nexus_export_control_ear_itar_onboarding',
    ext: 'md',
    domain: 'Legal',
    title: 'EAR/ITAR Export Control Compliance for Engineering Hires',
    sections: [
      {
        heading: 'Technology Control Plan (TCP)',
        body: 'Specific dual-use gimbal stabilization algorithms fall under ECCN 7A103. Only US Persons (citizens or permanent residents) may access the restricted export-controlled Git repository.',
      },
      {
        heading: 'Annual Attestation',
        body: 'All engineering staff complete mandatory EAR/ITAR training every January.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['security'],
    sensitivity: 2,
    slug: 'nexus_zero_trust_ground_station_hardening',
    ext: 'md',
    domain: 'Security',
    title: 'Ruggedized Ground Station Zero-Trust Hardening Guide',
    sections: [
      {
        heading: 'TPM 2.0 & Full-Disk Encryption',
        body: 'All Linux ground-control tablets boot with Secure Boot enabled, LUKS2 full-disk encryption sealed to TPM 2.0 PCRs, and USB mass-storage ports disabled via udev rules.',
      },
      {
        heading: 'Telemetry Audit Trail',
        body: 'Command-and-control actions are logged locally to an append-only journal and synced to Nexus cloud audit storage.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['security', 'executive'],
    sensitivity: 3,
    slug: 'nexus_red_team_rf_spoofing_report',
    ext: 'md',
    domain: 'Security',
    title: 'Confidential Red-Team Exercise: GNSS Spoofing Resilience',
    sections: [
      {
        heading: 'Test Scenario & Outcome',
        body: 'Red-team operators injected synthetic L1/L2 GPS spoofing signals during a 400m autonomous transit. Vulcan detected the 3.2m/s velocity-residual anomaly against its IMU/LiDAR filter within 420 ms and switched to dead-reckoning.',
      },
      {
        heading: 'Open Action Item',
        body: 'Upgrade dual-antenna heading integrity threshold from 4.5° to 2.0° in firmware v4.8.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['legal'],
    sensitivity: 2,
    slug: 'faa_bvlos_waiver_application_summary',
    ext: 'md',
    domain: 'Legal',
    title: 'FAA Part 107.31 BVLOS Waiver Safety Case Summary',
    sections: [
      {
        heading: 'Detect-and-Avoid (DAA) Mitigations',
        body: 'Nexus submitted its 140-page BVLOS safety case covering pipeline corridors in New Mexico, utilizing ground-based ADS-B receivers and automated 500ft-AGL ceiling limits.',
      },
      {
        heading: 'Lost-Link Behavior',
        body: 'Upon 8 seconds of C2 link loss, aircraft climb 30 meters above obstacle height and return to home rally point.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['executive'],
    sensitivity: 3,
    slug: 'nexus_board_q4_defense_contract_bid',
    ext: 'md',
    domain: 'Executive',
    title: 'Board Confidential: Project Sentinel DoD Bid Strategy',
    sections: [
      {
        heading: 'Contract Scope & Ceiling',
        body: 'Nexus is bidding as prime contractor on a $34M 3-year IDIQ contract for autonomous perimeter reconnaissance drones, partnering with Raytheon for tactical radio integration.',
      },
      {
        heading: 'Margin & Capex',
        body: 'Projected program gross margin is 44%, requiring $4.5M in Austin cleanroom assembly expansion upon award.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['executive', 'finance'],
    sensitivity: 3,
    slug: 'nexus_apex_partnership_term_sheet_draft',
    ext: 'md',
    domain: 'Executive',
    title: 'Confidential Term Sheet: Apex Global Optical Payload JV',
    sections: [
      {
        heading: 'Joint Venture Structure',
        body: 'Nexus Dynamics LLC and Apex Global Inc are negotiating a 50/50 licensing agreement to mount Apex 1064nm optical rangefinders onto Vulcan-H heavy-lift airframes.',
      },
      {
        heading: 'Minimum Royalty',
        body: 'Draft terms specify a $1.5M annual minimum royalty commitment starting Q2 2027.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'wind_tunnel_propeller_acoustics_study',
    ext: 'txt',
    domain: 'Engineering',
    title: 'Low-Noise Toroidal Propeller Wind Tunnel Study',
    sections: [
      {
        heading: 'Acoustic Reduction',
        body: 'Toroidal carbon-composite 18-inch rotors reduced perceived dBA at 50 meters by 7.4 dB compared to conventional 2-blade props while maintaining 96% hover thrust efficiency.',
      },
      {
        heading: 'Vibration Harmonics',
        body: 'Peak blade-pass harmonic shifted from 180 Hz to 310 Hz, lowering IMU notch-filter phase lag.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['engineering'],
    sensitivity: 1,
    slug: 'edge_onnx_obstacle_classifier_benchmarks',
    ext: 'md',
    domain: 'Engineering',
    title: 'Edge ONNX Power-Line & Bird Obstacle Classifier Benchmarks',
    sections: [
      {
        heading: 'Quantized INT8 Performance',
        body: 'TensorRT INT8 quantization of our YOLOv8-nano obstacle detector achieved 4.8 ms inference per 1280x720 frame on Jetson Orin NX with 97.2% recall on 12mm overhead power lines at 35 meters.',
      },
      {
        heading: 'Power Budget',
        body: 'Continuous inference draws 14.2W, keeping total avionics thermal load under 28W.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['sales', 'marketing'],
    sensitivity: 0,
    slug: 'nexus_agriculture_multispectral_brochure',
    ext: 'md',
    domain: 'Sales',
    title: 'Nexus AgriScan Multispectral Crop Health Overview',
    sections: [
      {
        heading: 'NDVI & Thermal Mapping',
        body: 'AgriScan maps 400 acres per flight using a 5-band multispectral sensor, identifying nitrogen stress and irrigation leaks 10 days before visible yellowing.',
      },
      {
        heading: 'Export Formats',
        body: 'Outputs GeoTIFF orthomosaics compatible with John Deere Operations Center and Climate FieldView.',
      },
    ],
  },
  {
    tenant: 'nexus',
    roles: ['finance', 'legal'],
    sensitivity: 2,
    slug: 'nexus_product_liability_insurance_policy',
    ext: 'txt',
    domain: 'Legal',
    title: 'Aviation & Product Liability Insurance Coverage Summary',
    sections: [
      {
        heading: 'Coverage Limits',
        body: 'Nexus maintains $25M per-occurrence aviation hull and third-party liability coverage underwritten by Global Aerospace, with a $50,000 deductible per hull loss.',
      },
      {
        heading: 'Exclusions',
        body: 'Unapproved experimental flight-test sorties outside designated FAA COA ranges require a separate 72-hour underwriter rider.',
      },
    ],
  },
];

const sampleDocsDir = path.join(process.cwd(), 'sample_docs');
fs.mkdirSync(sampleDocsDir, { recursive: true });

let createdCount = 0;
for (const doc of DOCS) {
  const filename = `${doc.tenant}_${doc.roles.join('_')}_L${doc.sensitivity}_${doc.slug}.${doc.ext}`;
  const fullPath = path.join(sampleDocsDir, filename);

  const lines: string[] = [];
  if (doc.ext === 'md') {
    lines.push(`# ${doc.title}`);
    lines.push(`Organization: ${TENANT_NAMES[doc.tenant]}`);
    lines.push(`Domain: ${doc.domain}`);
    lines.push(`Recommended Roles: ${doc.roles.join(', ')}`);
    lines.push(`Recommended Clearance: Level ${doc.sensitivity}`);
    lines.push('');

    for (const sec of doc.sections) {
      lines.push(`## ${sec.heading}`);
      if (sec.subheading) {
        lines.push(`### ${sec.subheading}`);
      }
      lines.push(sec.body);
      lines.push('');
    }
  } else {
    lines.push(`${doc.title}`);
    lines.push(`Organization: ${TENANT_NAMES[doc.tenant]} | Domain: ${doc.domain}`);
    lines.push(`Roles: ${doc.roles.join(', ')} | Clearance: L${doc.sensitivity}`);
    lines.push('');
    for (const sec of doc.sections) {
      lines.push(`${sec.heading.toUpperCase()}:`);
      lines.push(sec.body);
      lines.push('');
    }
  }

  fs.writeFileSync(fullPath, lines.join('\n'), 'utf8');
  createdCount++;
}

const totalFiles = fs.readdirSync(sampleDocsDir).length;
console.log(`Generated ${createdCount} documents. Total files in sample_docs/: ${totalFiles}`);
