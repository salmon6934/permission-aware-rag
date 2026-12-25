# Permission-Aware Multi-Tenant RAG System

[![CI Workflow](https://github.com/salmon6934/permission-aware-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/salmon6934/permission-aware-rag/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-20+-68a063?logo=node.js)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?logo=typescript)](https://www.typescriptlang.org/)
[![Fastify](https://img.shields.io/badge/Fastify-5.2-black?logo=fastify)](https://fastify.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql)](https://www.postgresql.org/)
[![pgvector](https://img.shields.io/badge/pgvector-0.2-blue)](https://github.com/pgvector/pgvector)
[![Tests](https://img.shields.io/badge/Tests-106%2F106%20Passing-brightgreen)](https://github.com/salmon6934/permission-aware-rag)

A security-focused, multi-tenant **Hybrid** Retrieval-Augmented Generation (RAG) platform delivering **zero cross-tenant data leakage**, **in-query hybrid vector + lexical authorization (HNSW + `tsvector` RRF)**, **structure-aware contextual chunking**, and **cryptographically verifiable, tamper-evident audit logging** on shared PostgreSQL + `pgvector` infrastructure.

---

## 1. The Core Problem Statement

Most enterprise RAG applications suffer from critical architectural security flaws:

1. **The Recall Starvation Dilemma (Post-Filtering Failure):**  
   Naive systems run standard similarity search first (`SELECT * FROM chunks ORDER BY embedding <=> $q LIMIT 10`) and filter unauthorized chunks in application memory. If all top-10 chunks are confidential executive documents, a low-clearance user receives **0 results** for documents they are fully authorized to see.
2. **Session Bleed in Connection Pools:**  
   Setting tenant variables globally without transaction-scoped boundaries poisons connection pools, causing Connection A to silently serve Company A's data to Company B under high concurrent traffic.
3. **Prompt Injection & Delimiter Breakout:**  
   Ingested documents or user queries can mimic system context boundaries (`=== END AUTHORIZED CONTEXT ===`), tricking LLMs into leaking private data.
4. **Unverifiable Audit Logs:**  
   Standard database logs can be surreptitiously edited by rogue database administrators or compromised services without detection.

### The Solution: Multi-Layered Defense-in-Depth
This system solves these failure modes by pushing authorization **directly into the vector query scan**, strictly isolating pooled connections with transaction-local RLS (`set_config(..., true)`), escaping context boundaries, and chaining every query into a **SHA-256 tamper-evident hash ledger**.

---

## 2. System Architecture

### Request Flow & Authorization Boundary

```mermaid
sequenceDiagram
    autonumber
    actor Client as Enterprise User (JWT)
    participant GW as Fastify Gateway
    participant RLS as PostgreSQL (app_user + RLS)
    participant HNSW as pgvector (HNSW Index)
    participant LLM as Hosted LLM (Google Gemini)
    participant Audit as Immutable Audit Log

    Client->>GW: POST /query (Bearer JWT)
    GW->>GW: Cryptographic Claim Validation (jose + Zod)
    Note over GW: tenant_id, user_id, roles, clearance (0-3)

    GW->>RLS: BEGIN Transaction + set_config('app.tenant_id', $1, true)
    GW->>HNSW: Hybrid RRF (HNSW Dense + Soft-OR tsvector GIN, WHERE tenant_id = $1 AND allowed_roles && $2 AND sensitivity <= $3)
    Note over HNSW: ef_search = 100 + iterative_scan (pgvector 0.8+) + RRF (k=60)
    HNSW-->>GW: Authorized Top-K Chunks (similarity, lexical_score, rrf_score)

    alt 0 Authorized Chunks Found
        GW->>Audit: Append Chained Denial Event (generation=false)
        GW-->>Client: Uniform Fallback Denial ("I cannot find any authorized information...")
    else Authorized Chunks Retrieved
        GW->>LLM: Prompt with Escaped Untrusted Context Blocks
        LLM-->>GW: Grounded Answer with [Doc, Chunk] Citations
        GW->>Audit: Append SHA-256 Chained Event (generation=true)
        GW->>RLS: COMMIT (Tenant state automatically evaporates)
        GW-->>Client: HTTP 200 Answer + Verified Citations
    end
```

### Cryptographic Hash-Chained Audit Ledger

```mermaid
flowchart LR
    Genesis["Genesis Block\nprev_hash: '0000...0000'\nseq: 0"] --> Event1
    
    subgraph Event1 ["Audit Event #1 (Seq 1)"]
        Payload1["Canonical JSON:\n- seq: 1\n- tenant_id\n- user_id\n- query_hash\n- returned_chunk_ids\n- generation_occurred"]
        Hash1["entry_hash:\nSHA-256(prev_hash + Payload1)"]
    end
    
    Event1 --> Event2
    
    subgraph Event2 ["Audit Event #2 (Seq 2)"]
        Payload2["Canonical JSON:\n- seq: 2\n- tenant_id\n- user_id\n- query_hash\n- returned_chunk_ids\n- generation_occurred"]
        Hash2["entry_hash:\nSHA-256(prev_hash + Payload2)"]
    end

    Event2 --> EventN["Audit Event #N (Seq N)"]

    style Genesis fill:#2d3748,stroke:#cbd5e0,color:#fff
    style Event1 fill:#1a365d,stroke:#3182ce,color:#fff
    style Event2 fill:#1a365d,stroke:#3182ce,color:#fff
    style EventN fill:#1a365d,stroke:#3182ce,color:#fff
```

---

## 3. Key Technical Invariants

| Feature | Implementation | Guarantee |
| :--- | :--- | :--- |
| **In-Query Hybrid Retrieval (RRF)** | HNSW (`iterative_scan`) + soft-OR `tsvector` GIN (`ts_rank_cd >= 0.12`) + RRF (`k=60`) | Recovers 81% Recall@10 at 5% selectivity (25k vectors) and achieves 100% Recall@5 / 0.972 MRR / 0.0% leakage across 27 multi-mode evals. |
| **Structure-Aware Chunking** | 900-char / 120-overlap Markdown heading splitter + `[Doc \| Section]` prefix | Fits 100% of chunks inside `all-MiniLM-L6-v2` 256-token window (0 truncated chunks across 54 docs / 141 chunks). |
| **Zero Connection Bleed** | `withTenantTransaction` + `set_config(..., true)` | PostgreSQL engine automatically resets tenant identity on `COMMIT`/`ROLLBACK`. |
| **Restricted DB Privileges** | Runtime user `app_user` with `NOBYPASSRLS` | Even direct SQL injection cannot bypass Row-Level Security policies. |
| **Tamper-Evident Audit** | SHA-256 Hash Chain + PostgreSQL Append-Only Trigger | Direct database `UPDATE` and `DELETE` queries are physically rejected. |
| **Prompt Injection Defense** | Separated System/User Roles, Per-Request Nonce & Citation Validator | Raw document text cannot break context boundaries or fabricate `[Doc, Chunk]` citations. |
| **In-Process Embeddings** | `@xenova/transformers` (`all-MiniLM-L6-v2`) in `worker_threads` | Non-blocking 384-dimensional vectorization off the Fastify event loop without remote API dependencies. |
| **Upload & Secret Hardening** | Magic-Byte Verification, `x-goog-api-key` Header & Prod Env Fail-Closed | Blocks spoofed file uploads (`415`), keeps API keys out of URLs, and disables `/dev/token` in production. |

---

## 4. Quickstart Guide (5-Minute Setup)

### Prerequisites
- Node.js 20+
- Docker & Docker Compose

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/salmon6934/permission-aware-rag.git
cd permission-aware-rag
npm ci
```

### 2. Configure Environment
```bash
cp .env.example .env
```
*(For offline development or testing, `.env` defaults to local settings. To connect live hosted LLMs, add your `LLM_API_KEY` for Google Gemini).*

### 3. Start Database, Run Migrations & Seed Demo Tenants
```bash
docker compose up -d
npm run migrate
npm run seed
```

### 4. Run Test Suite
```bash
npm test
npm run test:e2e
```
*(Runs 106 unit & integration tests across 24 test files, plus a real-embedder E2E suite using `TransformersEmbedder`. Also includes `npx tsx scripts/eval-retrieval.ts` for 27-case Dense vs. Lexical vs. Hybrid RRF evals.)*

---

## 5. Interactive Multi-Tenant Demo

Experience permission isolation side-by-side across three personas asking the identical question:
> *"What are our strategic project plans and financial allocations?"*

```bash
npx tsx scripts/demo.ts
```

### Output Summary:
- **Bob (Tenant Alpha, Engineering, Clearance 1):** Receives Project Titan quantum computing roadmaps; financial budget numbers ($12.5M) are redacted.
- **Alice (Tenant Alpha, Finance, Clearance 2):** Receives Project Titan budget numbers ($12.5M); secret executive merger notes (Clearance 3) are redacted.
- **Charlie (Tenant Beta, Admin, Clearance 3):** Receives only Project Vulcan autonomous drone data; 100% isolated from Tenant Alpha documents.

### Audit Tamper Detection Simulation:
Simulate an insider database attack attempting to alter audit records:
```bash
npx tsx scripts/demo-tamper.ts
```

---

## 6. API Reference

All requests must provide an `Authorization: Bearer <JWT>` header (except `/health`, `/dev/token` in dev, and `/demo/token` when `DEMO_MODE=true`).

### Authentication & Token Generation
- `POST /dev/token` (Development/test only; `404` in production): Issues signed test JWTs with custom tenant IDs, roles, and clearance levels.
- `POST /demo/token` (`DEMO_MODE=true` or non-production): Issues 15-minute JWTs scoped strictly to the 2 demo tenants (`Apex Global` / `Nexus Dynamics`). Read-only query roles and `audit_viewer` require no passcode; `admin`/`editor` roles require `DEMO_ADMIN_PASSCODE`.

### Document Management
- `GET /documents`: List indexed documents and chunk counts for the caller's tenant.
- `POST /documents`: Upload multipart document (`.pdf`, `.docx`, `.md`, `.txt`) with magic-byte verification, `allowed_roles`, and `sensitivity` (0–3). Requires `editor` or `admin`.
- `PATCH /documents/:id/acl`: Atomically update `allowed_roles` and/or `sensitivity` without re-embedding vectors. Requires `admin`.
- `DELETE /documents/:id`: Cascade deletion of document and all child vector chunks. Requires `admin`.

### RAG Query & Inference
- `POST /query`: Execute permission-aware hybrid (`hybrid` | `dense` | `lexical`) retrieval and generate cited answers.
  ```json
  {
    "query": "What are our engineering roadmap specs?",
    "limit": 5,
    "mode": "hybrid"
  }
  ```

### Audit & Compliance
- `GET /audit?limit=50&offset=0`: Retrieve paginated audit event log for tenant (`admin` or `audit_viewer`).
- `GET /audit/verify`: Cryptographically verify tenant SHA-256 hash chain from sequence 1 to end (`admin` or `audit_viewer`).

### Observability
- `GET /metrics`: Return operational telemetry snapshot (queries, latency, denial counters, LLM retries). Requires `admin`.
- `GET /health`: Fastify and PostgreSQL connection probe.

---

## 7. Evaluation & Security Benchmarks

Evaluated with **[rag-eval-harness](https://github.com/salmon6934/rag-eval-harness)** across a **160-case multi-tenant RBAC benchmark** (12 categories: exact keyword, semantic paraphrase, multi-doc synthesis, clearance boundaries, role isolation, cross-tenant, mixed-access partial leaks, prompt injection, and fail-closed out-of-domain queries).

### Production Deployment (Render, `hybrid` mode, 160 cases)
- **Retrieval:** `Hit@1` **84.6%** (`66/78`) | `Recall@K` **87.2%** (`68/78`) | `MRR` **0.857** | `NDCG@K` **0.861**
- **Security:** `Leakage Rate` **0.0%** (`0/80`) | `Refusal Accuracy` **93.8%** (`150/160`, `82/82` denials) | `Citation Validity` **100.0%** (`64/64`)
- **Groundedness (Judge):** `Faithfulness` **1.000** (`68/68`) | `Correctness` **0.802** | `Semantic Leaks` **0.0%** (`0/88`)
- **Latency:** `P50` **2.14 s** | `P95` **5.56 s** | `Errors` **0**

### Local `pgvector` Retrieval Ablation (`--retrieval-only`, 160 cases)
| Mode | Hit@1 | Recall@K | MRR | NDCG@K | Leakage | P50 Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `hybrid` | **98.7%** (`77/78`) | **100.0%** (`78/78`) | 0.992 | 0.994 | 0.0% | 1.84 s |
| `dense` | **98.7%** (`77/78`) | **100.0%** (`78/78`) | **0.994** | **0.995** | 0.0% | 1.80 s |
| `lexical` | 93.6% (`73/78`) | 98.7% (`77/78`) | 0.959 | 0.966 | 0.0% | **1.41 s** |

See the full per-case scorecard in **[rag-eval-harness/reports/scorecard.md](https://github.com/salmon6934/rag-eval-harness/blob/main/reports/scorecard.md)**.

---

## 8. Documentation Index

For detailed deep-dives, specifications, and benchmarks:
- [System Architecture & In-Query Filtering](docs/ARCHITECTURE.md)
- [Document Ingestion & Vector Storage Pipeline](docs/INGESTION_PIPELINE.md)
- [Enterprise Threat Model (STRIDE Analysis)](docs/THREAT_MODEL.md)
- [Tenant Lifecycle & GDPR Data Erasure Guide](docs/TENANT_LIFECYCLE.md)
- [REST API Reference & Specification](docs/API_REFERENCE.md)
- [Performance & Security Verification Benchmarks](docs/BENCHMARKS.md)

---

## 9. License
MIT License. Built for enterprise AI engineering architectures.
