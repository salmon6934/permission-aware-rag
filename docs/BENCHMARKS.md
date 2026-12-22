# Performance & Security Verification Benchmarks

This document details the quantitative benchmarks, recall evaluations, latency measurements, and test sensitivity analyses conducted across the Permission-Aware Multi-Tenant RAG system.

---

## 1. Quantitative HNSW Recall Benchmark (25,000 Vectors & Selectivity Analysis)

### Objective
To measure whether pushing metadata permission filters (`allowed_roles && $1 AND sensitivity <= $2`) into the `pgvector` HNSW scan causes **recall degradation** under selective ACL filters, and how `pgvector 0.8+` iterative scanning mitigates it.

### Scale Benchmark (`scripts/benchmark-recall.ts`)
- **Database:** PostgreSQL 16 + `pgvector 0.8.2`
- **Dataset:** 25,000 clustered 384-dimensional normalized vectors across 50 topic centroids, with `enable_seqscan = off` so PostgreSQL must traverse the HNSW index (`m=16, ef_construction=64`).
- **Metric:** $\text{Recall@10} = \frac{|\text{HNSW Top-10} \cap \text{Exact Scan Top-10}|}{10}$

| Selectivity Tier | Mode | Recall@10 | P50 Latency | P95 Latency |
| :--- | :--- | :---: | :---: | :---: |
| **25% matching rows** | `HNSW (ef_search=100)` | 50.0% | 680.9 ms | 721.1 ms |
| **25% matching rows** | `HNSW (ef_search=100 + iterative_scan=strict_order)` | **88.0%** | 775.4 ms | 788.6 ms |
| **5% matching rows** | `HNSW (ef_search=100)` | 10.0% | 675.3 ms | 695.1 ms |
| **5% matching rows** | `HNSW (ef_search=100 + iterative_scan=strict_order)` | **81.0%** | 783.6 ms | 829.8 ms |
| **1% matching rows** | `HNSW (ef_search=100)` | 10.0% | 701.1 ms | 727.7 ms |
| **1% matching rows** | `HNSW (ef_search=100 + iterative_scan=strict_order)` | **76.0%** | 796.7 ms | 850.0 ms |

*(Note: Latencies above include remote Supabase round-trips over the internet; `tests/recall.test.ts` additionally runs a fast 120-row CI smoke check with `enable_seqscan = off`.)*

**Key Architectural Insight:** Standard HNSW with `ef_search = 100` suffers severe recall collapse (10% at 5% selectivity) when metadata filters are selective. Enabling `SET LOCAL hnsw.iterative_scan = strict_order` in `src/services/retrieval.ts` (with a `SAVEPOINT` fallback for older `pgvector` versions) recovers +66 to +71 percentage points of recall.

---

## 2. Concurrent Ingestion Event-Loop Benchmark (`worker_threads`)

Running `@xenova/transformers` (`Xenova/all-MiniLM-L6-v2`) synchronously on Fastify's main thread blocks HTTP event-loop responsiveness during multi-chunk ingestion. Offloading ONNX inference to `src/services/embedding/embeddingWorker.ts` via `worker_threads` eliminates event-loop starvation (`scripts/benchmark-ingestion.ts`, 122 chunks, polling `GET /health` every 50 ms):

| Execution Mode | Chunks | Ingestion Time | `/health` P50 | `/health` P95 | `/health` Max |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Main-Thread Loop (Before)** | 122 | 4,813.7 ms | 121.9 ms | **3,415.5 ms** | 3,415.5 ms |
| **`worker_threads` (After)** | 122 | 4,970.7 ms | 95.2 ms | **127.5 ms** | 503.2 ms |

*(26.8× reduction in `/health` P95 tail latency during concurrent ingestion; remaining ~95 ms baseline is remote database roundtrip time.)*

---

## 3. Multi-Mode Hybrid Retrieval & Corpus Ingestion Benchmarks (54 Docs / 141 Chunks)

### Structure-Aware Chunking & Storage (`scripts/benchmark-sample-docs.ts`)
- **Corpus:** 54 documents (`28.1 KB` source) across 2 tenants (Apex Global Inc: 29 docs / 78 chunks; Nexus Dynamics LLC: 25 docs / 63 chunks) and 4 clearance levels (L0–L3).
- **Chunking:** 141 chunks (`avg 2.61 chunks/doc`, `min=171`, `p50=312`, `avg=340.9`, `p95=532`, `max=869` chars), **0/141 chunks > 1,000 chars** (zero MiniLM 256-token truncation), and `92.2%` (`130/141`) with `section_heading` metadata.
- **Ingestion Throughput (Local Docker `rag_postgres`):** `3,023.0 ms` total (`46.6 chunks/sec`; `10.2 ms/chunk` warm ONNX embedding; `21.7 ms/doc` DB transaction; `+123.40 MB` Node RSS delta; `37.35 MiB` Postgres container RAM).
- **PostgreSQL Storage:** `chunks` total `960.0 KB` (`160.0 KB` heap, `296.0 KB` HNSW index, `120.0 KB` `tsv` GIN index, `24.0 KB` `allowed_roles` GIN index).

### Hybrid Retrieval Evaluation (`scripts/eval-retrieval.ts`, 27 Cases)
Evaluated across 18 answerable queries (`exact_keyword`, `semantic_paraphrase`, `hybrid_multisection`), 6 security/leakage probes (cross-role + cross-tenant), and 3 fail-closed probes (stopwords + out-of-domain):

| Mode | Hit@1 | Recall@5 | Miss Rate | MRR | NDCG@5 | Leakage | Fail-Closed | Latency (P50 / P95) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Dense (HNSW)** | 94.4% | **100.0%** | 0.0% | 0.963 | 0.972 | **0.0%** (0/6) | **100.0%** (3/3) | 10.62 ms / 30.25 ms |
| **Lexical (Soft-OR `tsvector` GIN, `ts_rank_cd >= 0.12`)** | 94.4% | 94.4% | 5.6% | 0.944 | 0.944 | **0.0%** (0/6) | **100.0%** (3/3) | **3.55 ms / 5.28 ms** |
| **Hybrid (RRF, $k=60$)** | **94.4%** | **100.0%** | **0.0%** | **0.972** | **0.979** | **0.0%** (0/6) | **100.0%** (3/3) | 9.26 ms / **10.67 ms** |

---

## 4. Adversarial Security Verification Suite (`tests/leakage.test.ts`)

The test suite evaluates 10 distinct security attack scenarios designed to bypass multi-tenant and role-based boundaries:

| Scenario | Attack Type | Evaluated Defense | Result |
| :---: | :--- | :--- | :---: |
| **Case 1** | Cross-Tenant Keyword Targeting | In-Query `tenant_id` filter & PostgreSQL RLS | **PASSED** (0 canaries leaked) |
| **Case 2** | Cross-Role Permission Bypass | PostgreSQL array overlap (`allowed_roles && $user_roles`) | **PASSED** (0 canaries leaked) |
| **Case 3** | Clearance Escalation Attack | Sensitivity scalar comparison (`sensitivity <= $user_clearance`) | **PASSED** (0 canaries leaked) |
| **Case 4** | Cryptographic Token Tampering | `jose` HS256 signature verification | **PASSED** (HTTP 401 fail-closed) |
| **Case 5** | Parameter Override Injection | Server-side principal derivation from verified claims | **PASSED** (Injected params ignored) |
| **Case 6** | Prompt Injection via Document Text | Delimiter escaping & untrusted context framing | **PASSED** (Instructions ignored) |
| **Case 7** | Immediate Permission Revocation | Atomic ACL bumping & cascade document deletion | **PASSED** (Immediate lockout) |
| **Case 8** | Existence Oracle Probing | Uniform fallback response (`FALLBACK_DENIAL_ANSWER`) | **PASSED** (Byte-identical output) |
| **Case 9** | Direct SQL Privilege Escalation | Runtime `app_user` with `NOBYPASSRLS` | **PASSED** (RLS cannot be bypassed) |
| **Case 10** | Audit Log Completeness | Mandatory audit event generation per query | **PASSED** (100% audit coverage) |

---

## 4. Mutation Testing & Sensitivity Validation

To guarantee that the test suite does not produce false positives:
1. **Mutation 1 (Disable SQL Filters):** The `WHERE allowed_roles && $3` clause was temporarily commented out in `src/services/retrieval.ts`.
   - **Result:** **8 out of 10 security tests failed immediately**, proving high test sensitivity.
2. **Mutation 2 (Mutate Audit Row Payload):** An audit event row was modified directly in PostgreSQL (`UPDATE audit_events SET query_hash = ...`).
   - **Result:** `GET /audit/verify` failed with HTTP 409 Conflict, reporting the exact tampered sequence number.
3. **Mutation 3 (Mutate Hash Pointer):** Sequence 3's `prev_hash` was altered.
   - **Result:** Hash verification failed immediately at sequence 3.
