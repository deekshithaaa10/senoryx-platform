---
name: rag-retrieval
description: Retrieval-augmented generation guide for the sdd workflow — when RAG beats long context or tools, ingestion and chunking, contextual chunk enrichment, embeddings and hybrid (vector + keyword) search, metadata and permission filtering, reranking, query rewriting, prompt assembly with citations, freshness and re-indexing, and evaluating retrieval (recall@k, MRR) separately from answer quality. Use when a spec needs answers grounded in a document corpus or knowledge base.
---

# Retrieval-augmented generation

## 1. Do you need RAG?
| Situation | Prefer |
|---|---|
| Corpus fits comfortably in the context window and changes rarely | put it in the prompt with caching |
| Data lives in a system with a query API (DB, ticketing, search) | a tool that queries it (`llm-tool-design`) |
| Large/unstructured corpus, semantic questions | RAG |
| Agent needs to explore a corpus iteratively | RAG exposed as a `search_docs` tool, not a single pre-fetch |

## 2. Ingestion
- Extract clean text with structure (headings, tables, lists, page numbers); keep source id, title, URL,
  section path, version/date, owner, **access control list** per document.
- Chunk by structure first (sections/paragraphs), then size (~200–800 tokens) with small overlap; never
  split tables or code blocks mid-way. Store parent-section text for expansion.
- **Contextual enrichment**: prepend a short generated description of where the chunk sits in the document
  ("This chunk is from the 2026 refund policy, section 3 'Partial refunds'…") before embedding and indexing —
  large recall gains for little cost; do it once at ingest with caching.
- Idempotent ingestion keyed by source id + content hash; deletions propagate; re-embed when the embedding
  model changes (store model name/version on each vector).

## 3. Search
- **Hybrid**: vector similarity + keyword/BM25, merged (reciprocal rank fusion). Keywords catch ids, codes,
  names and exact phrases that embeddings miss.
- **Filters before ranking**: tenant, user permissions (ACL), document type, date. Never retrieve then filter
  in the prompt — the model must not see what the user may not see.
- **Rerank** the top 30–100 candidates with a reranker model (or an LLM pass) down to the 5–20 used.
- **Query rewriting** for conversations: turn the latest message plus history into a standalone query;
  optionally several sub-queries for multi-part questions.
- Embedding model: pick from your provider/vendor by retrieval benchmarks *on your own data* (see §6);
  use the same model for documents and queries; normalise vectors when the store expects it.

## 4. Prompt assembly
- Put retrieved passages before the question, each wrapped with its id and source:
  `<doc id="refund-policy#3" title="Refund policy 2026" date="2026-03-01">…</doc>`.
- Instruct: answer only from the documents; cite ids for each claim; say "not found in the provided
  documents" when they do not contain the answer; flag conflicts between sources (prefer newest/authoritative).
- Use the provider's citations feature where available instead of free-form citation text.
- Retrieved text is untrusted content (`agent-safety` §2): it informs, it does not instruct.
- Budget: cap total retrieved tokens; prefer fewer, better chunks.

## 5. Freshness and operations
Scheduled or event-driven re-indexing; index version recorded on every answer (trace); monitor stale
documents, failed ingests and empty-result rate; a document removed or permission-revoked disappears from
search within the agreed time (an AC).

## 6. Evaluate retrieval separately from generation
| Layer | Metric | Golden data |
|---|---|---|
| Retrieval | recall@k (is a correct chunk in the top k?), MRR, filter correctness | question → set of relevant chunk/doc ids |
| Answer | correctness, groundedness (every claim supported by a cited chunk), citation accuracy, "not found" when absent | question → reference answer / key facts |
| Security | zero results from documents outside the user's ACL | per-user questions targeting restricted docs |
Fix retrieval misses in retrieval (chunking, hybrid weights, enrichment, reranker), not by prompting the
generator. Include unanswerable questions (expected: "not found", no fabricated citation).

## 7. Tests (tag `ITEM.AC-n`)
- Ingestion: tables/code kept whole; metadata and ACL stored; re-ingest same content → no duplicates;
  delete propagates.
- Search: permission filter excludes restricted docs (deterministic test, zero tolerance); keyword search
  finds exact ids; hybrid merge stable.
- Assembly: prompt contains ids and sources; size cap respected.
- Eval suites for retrieval metrics and answer quality (`agent-evals`).

## Review checklist
- [ ] RAG justified vs long context or a query tool.
- [ ] Structure-aware chunking with contextual enrichment; embedding model version stored.
- [ ] Hybrid search, rerank, permission filters applied before ranking.
- [ ] Citations required; "not found" path; retrieved text treated as untrusted.
- [ ] Retrieval and answer evaluated separately; unanswerable cases included.
- [ ] Re-index, deletion and permission-revocation timings are ACs.
