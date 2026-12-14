# Evidex

**Evidence-grounded retrieval-augmented generation with claim-level
verification.**

Evidex is an AI reliability system designed to make answers from
retrieval-augmented generation (RAG) pipelines more inspectable and
evidence-driven. It retrieves information from a knowledge base,
generates an answer, decomposes the answer into factual claims, and
evaluates whether those claims are supported by the retrieved evidence.

Rather than treating a fluent answer as a trustworthy answer, Evidex
makes the relationship between claims and evidence part of the output.

> **Core principle:** retrieval provides evidence; verification
> evaluates support; the system must preserve the distinction between
> what a source says and what a model generates.

------------------------------------------------------------------------

## Table of contents

-   [Overview](#overview)
-   [Core capabilities](#core-capabilities)
-   [System architecture](#system-architecture)
-   [Retrieval architecture](#retrieval-architecture)
-   [Claim verification](#claim-verification)
-   [Evidence and result
    dispositions](#evidence-and-result-dispositions)
-   [Request lifecycle](#request-lifecycle)
-   [Technology stack](#technology-stack)
-   [Services](#services)
-   [Evaluation and benchmarking](#evaluation-and-benchmarking)
-   [Repository layout](#repository-layout)
-   [Running the project](#running-the-project)
-   [Configuration](#configuration)
-   [API and service boundaries](#api-and-service-boundaries)
-   [Engineering principles](#engineering-principles)
-   [Current limitations and roadmap](#current-limitations-and-roadmap)

------------------------------------------------------------------------

## Overview

Traditional RAG systems retrieve relevant passages and provide them to a
language model as context. However, retrieval relevance does not
establish that every statement in the generated answer is supported by
that context.

Evidex addresses this gap with a verification-oriented pipeline:

1.  Retrieve potentially relevant evidence from the project's knowledge
    base.
2.  Rank and assemble evidence for answer generation.
3.  Generate a response grounded in the retrieved context.
4.  Decompose the response into independently assessable claims.
5.  Compare claims against their supporting evidence using a learned
    verifier and supporting checks.
6.  Assign an explicit support disposition to each claim.
7.  Return the answer with evidence references, verification results,
    and execution metadata.

The system is designed for inspectability and measurable
reliability---not merely fluent text generation.

## Core capabilities

### Retrieval

-   Dense semantic retrieval.
-   Sparse lexical retrieval using BM25.
-   Hybrid result fusion.
-   Reranking of retrieved candidates.
-   Evidence-aware context construction.
-   Metadata and document-level source references.

### Claim-level verification

-   Sentence and claim decomposition.
-   Evidence-to-claim comparison.
-   NLI-style entailment, contradiction, and neutral assessment.
-   Claim-level support dispositions.
-   Model scores and model-version attribution.
-   Handling for claims that are only partially supported or lack
    sufficient evidence.

### Evidence traceability

-   Source-linked evidence chunks.
-   Document and page metadata where available.
-   Claim-to-evidence relationships.
-   Structured results rather than a single opaque answer payload.

### Evaluation

-   Retrieval-quality measurement.
-   Verification-quality measurement.
-   Latency and error tracking.
-   Baseline comparisons.
-   Reproducible benchmark artifacts.

------------------------------------------------------------------------

## System architecture

Evidex is organized as a set of cooperating application and AI services.

``` text
                         User / Client
                              |
                              v
                    Next.js Application
                              |
                              v
                    Fastify Backend API
                              |
                    Request orchestration
                              |
                              v
                     Python AI Service
                              |
             +----------------+----------------+
             |                |                |
             v                v                v
         Retrieval         Generation       Claim processing
             |                |                |
             v                v                v
       Hybrid search        LLM output       Atomic claims
             |                                 |
             +---------------------------------+
                              |
                              v
                     ML Verification Service
                              |
                              v
                  Claim-level dispositions
                              |
                              v
                    Structured result builder
                              |
                              v
                    Fastify Backend API
                              |
                              v
                     Next.js Application
```

### Application layer

The Next.js application provides the user-facing workspace and presents
answers, claims, evidence, and evaluation information.

### Backend layer

The Node.js/TypeScript API handles application-facing requests,
persistence, orchestration, and communication with the Python services.

### AI and retrieval layer

The Python AI service manages retrieval, context construction,
generation, claim processing, and the relevant AI workflow.

### Verification layer

The ML service performs claim-evidence verification using the configured
inference model and returns structured predictions.

### Persistence and infrastructure

PostgreSQL stores canonical application and relational data. Qdrant and
Tantivy support retrieval workloads. Redis supports infrastructure
workloads where configured. NetworkX supports graph-oriented
relationships in the retrieval pipeline.

------------------------------------------------------------------------

## Retrieval architecture

Evidex uses a hybrid retrieval design rather than depending on a single
retrieval signal.

### Dense retrieval

Dense retrieval represents queries and document chunks as embeddings and
searches for semantic similarity. The vector store used by the main
retrieval architecture is **Qdrant**.

Dense retrieval is useful when the query and source passage express the
same concept using different wording.

### Sparse retrieval

Sparse retrieval uses lexical matching and BM25 through **Tantivy**. It
is useful for exact terms, identifiers, names, technical phrases, and
other cases where token overlap matters.

### Graph-oriented retrieval

**NetworkX** and PostgreSQL-backed relationships support graph-oriented
context and relationship handling in the retrieval architecture.

Graph information is an additional retrieval signal; it should not be
interpreted as proof that a generated claim is true.

### Fusion and reranking

The retrieval pipeline combines candidate sets using Reciprocal Rank
Fusion (RRF), with the configured fusion constant `k = 60`, and applies
FlashRank with a TinyBERT reranking model to improve candidate ordering.

``` text
                    User Query
                        |
             +----------+----------+
             |                     |
             v                     v
        Dense Search          Sparse Search
          Qdrant                 Tantivy
             |                     |
             +----------+----------+
                        |
                        v
                 Rank Fusion (RRF)
                        |
                        v
                   Reranking
                 FlashRank /
                   TinyBERT
                        |
                        v
               Evidence Selection
                        |
                        v
                Context Construction
```

Retrieval relevance and claim support are separate evaluations. A highly
ranked passage is a candidate source, not an automatic verification
result.

------------------------------------------------------------------------

## Claim verification

Evidex uses an ML verification service to assess the relationship
between a generated claim and its evidence.

The verification model follows an NLI-style formulation:

``` text
Evidence + Claim
       |
       v
   Tokenization
       |
       v
 Cross-Encoder Model
       |
       v
 Classification Head
       |
       v
 Entailment / Contradiction / Neutral
```

A cross-encoder jointly processes the evidence and claim. This allows
the model to evaluate their relationship more directly than a
similarity-only comparison.

### Why claim-level verification?

A single answer may contain several factual statements with different
support levels. Evaluating only the complete answer can hide a mixture
of supported and unsupported statements.

Evidex therefore treats claims as individually assessable units and
associates each claim with its evidence and verification result.

### Scores are not guarantees

Model probabilities are predictive outputs, not automatically calibrated
probabilities of factual truth. Thresholds and dispositions must be
selected and evaluated against representative validation data. A high
entailment score should not be presented as a universal guarantee.

------------------------------------------------------------------------

## Evidence and result dispositions

The verification workflow uses explicit dispositions to distinguish
different evidence conditions.

  -----------------------------------------------------------------------
  Disposition                         Meaning
  ----------------------------------- -----------------------------------
  `SUPPORTED`                         The available evidence supports the
                                      claim.

  `PARTIAL`                           The evidence supports only part of
                                      the claim or does not establish
                                      every component.

  `INSUFFICIENT`                      The available evidence is not
                                      sufficient to establish the claim.

  `UNVERIFIED`                        The claim could not be assigned a
                                      reliable verification result.
  -----------------------------------------------------------------------

These dispositions are intended to preserve uncertainty. In particular,
lack of supporting evidence is not automatically the same as
contradiction.

A contradiction prediction means the evidence conflicts with the claim.
An insufficient-evidence result means the available material does not
establish the claim. The distinction matters.

------------------------------------------------------------------------

## Request lifecycle

A typical question-answering request follows this lifecycle:

``` text
1. Request received
       |
2. Project and request context resolved
       |
3. Query processed
       |
4. Dense + sparse retrieval
       |
5. Candidate fusion and reranking
       |
6. Evidence context assembled
       |
7. LLM generates an answer
       |
8. Answer decomposed into claims
       |
9. Claims associated with evidence
       |
10. ML verification performed
       |
11. Dispositions and evidence references built
       |
12. Structured result persisted and returned
```

The Python AI and ML services communicate through defined service
boundaries. The backend coordinates the application workflow, while the
frontend consumes the backend API rather than calling internal ML
services directly.

Where streaming is enabled, the service workflow can expose intermediate
lifecycle events through the backend's streaming interface.

------------------------------------------------------------------------

## Technology stack

  Area                               Technologies
  ---------------------------------- ----------------------------------
  Web application                    Next.js, TypeScript
  UI                                 Tailwind CSS, component-based UI
  Backend API                        Node.js, TypeScript, Fastify
  AI service                         Python, FastAPI
  ML inference                       Python, PyTorch, Hugging Face
  Verification model                 DeBERTa-based cross-encoder
  Dense retrieval                    Qdrant
  Sparse retrieval                   Tantivy / BM25
  Graph processing                   NetworkX
  Rank fusion                        Reciprocal Rank Fusion
  Reranking                          FlashRank, TinyBERT
  Relational persistence             PostgreSQL
  Cache / infrastructure workloads   Redis
  Local infrastructure               Docker, Docker Compose
  CI                                 GitHub Actions

The exact versions and runtime configuration should be taken from the
repository's dependency manifests and deployment files.

------------------------------------------------------------------------

## Services

The system is divided into four principal runtime components.

  -----------------------------------------------------------------------
  Component                           Responsibility
  ----------------------------------- -----------------------------------
  `apps/web`                          User interface and evidence
                                      visualization

  `apps/api`                          Application API, orchestration, and
                                      persistence

  `services/ai`                       Retrieval, generation, claim
                                      processing, and AI workflow

  `services/ml`                       Model inference and claim-evidence
                                      verification
  -----------------------------------------------------------------------

### Service communication

``` text
Web Application
      |
      v
Backend API
      |
      +------> PostgreSQL
      |
      +------> Redis (where configured)
      |
      +------> AI Service
                    |
                    +------> Qdrant
                    |
                    +------> Tantivy
                    |
                    +------> Graph components
                    |
                    +------> ML Service
```

The backend is the application-facing boundary. Internal service
addresses and credentials should be configured through environment
variables and should not be exposed to the browser.

------------------------------------------------------------------------

## Evaluation and benchmarking

Evidex evaluates retrieval and verification as separate system
capabilities. End-to-end latency alone is not enough to determine
whether a RAG system is reliable.

### Retrieval metrics

  -----------------------------------------------------------------------
  Metric                              What it measures
  ----------------------------------- -----------------------------------
  Hit@K                               Whether a relevant result appears
                                      within the top K retrieved results.

  Recall@K                            The fraction of relevant items
                                      retrieved within the top K.

  nDCG@K                              Ranking quality with
                                      position-sensitive relevance
                                      weighting.

  Mean latency                        Average retrieval execution time.

  P95 latency                         Retrieval latency below which 95%
                                      of measured requests complete.

  Error rate                          Fraction of requests that fail.
  -----------------------------------------------------------------------

### Verification metrics

  -----------------------------------------------------------------------
  Metric                              What it measures
  ----------------------------------- -----------------------------------
  Accuracy                            Overall classification correctness.

  Precision                           Fraction of predicted positives
                                      that are correct.

  Recall                              Fraction of actual positives
                                      identified.

  F1                                  Harmonic mean of precision and
                                      recall.

  Contradiction recall                Ability to identify evidence that
                                      conflicts with a claim.

  False-positive rate                 Frequency of incorrect positive
                                      support predictions.

  Calibration                         Agreement between predicted
                                      confidence and observed
                                      correctness.

  p50 / p95 latency                   Median and tail inference latency.
  -----------------------------------------------------------------------

### Recorded benchmark snapshot

The following values are from a recorded ResearchLab benchmark run. They
describe that run's test configuration and should not be interpreted as
universal performance guarantees.

**Retrieval run**

  Metric                       Recorded result
  -------------------------- -----------------
  Positive retrieval cases             53 / 58
  Hit@1                               0.924528
  Recall@3                            0.981132
  nDCG@1                              0.924528
  Mean latency                      585.019 ms
  P95 latency                       733.299 ms
  Errors                                     0

**ML verification run**

  Metric                  Recorded result
  --------------------- -----------------
  Correct predictions             26 / 27
  Accuracy                       0.962963

These are separate evaluation results with different sample sizes. They
must not be combined into a single end-to-end accuracy figure. Always
report the dataset, split, sample count, model version, thresholds, and
evaluation procedure alongside benchmark numbers.

### Benchmarking principles

-   Keep evaluation datasets and result artifacts versioned.
-   Separate retrieval quality from verification quality.
-   Compare against explicit baselines.
-   Report sample counts and test conditions.
-   Include confidence intervals when making statistical comparisons.
-   Do not describe synthetic evaluation results as real-world
    measurements.
-   Preserve failed cases for error analysis rather than reporting only
    aggregate scores.

------------------------------------------------------------------------

## Repository layout

The following is the logical service layout. Refer to the actual
repository tree for the authoritative list of files and packages.

``` text
evidex/
├── apps/
│   ├── web/                 # Next.js application
│   └── api/                 # Fastify backend
│
├── services/
│   ├── ai/                  # Retrieval and AI workflows
│   └── ml/                  # Verification inference service
│
├── packages/                # Shared contracts and types, if present
│
├── infra/                   # Container and infrastructure configuration
├── datasets/                # Evaluation and research datasets
├── docs/                    # Architecture and technical documentation
│
├── docker-compose.yml
└── README.md
```

------------------------------------------------------------------------

## Running the project

Evidex is composed of multiple services. Start each service using the
scripts and dependency manifests defined in its directory.

### Prerequisites

-   Node.js version supported by the repository's package manifests.
-   Python version supported by the service dependency files.
-   Docker and Docker Compose for containerized infrastructure.
-   Access to the configured LLM provider, if generation uses a hosted
    model.
-   Sufficient local resources for the configured ML model and retrieval
    services.

### 1. Clone the repository

``` bash
git clone <YOUR_EVIDEX_REPOSITORY_URL>
cd evidex
```

### 2. Configure environment variables

Create the environment files required by the application and services.
Use the repository's example environment files as the source of truth.

Do not commit secrets, provider API keys, database passwords, or
production credentials.

### 3. Start infrastructure

If the repository includes a Docker Compose configuration for the
required infrastructure:

``` bash
docker compose up -d
```

### 4. Install application dependencies

Install Node.js and Python dependencies using the package manifests and
requirements files in the relevant service directories.

### 5. Start the services

Start the web application, backend API, AI service, and ML service using
their repository-defined development commands.

The exact commands and ports are intentionally not hard-coded here: use
the current `package.json`, Python entrypoints, and Compose
configuration so this README does not advertise commands that the
checked-in code does not support.

### 6. Verify service health

Use the health and readiness endpoints implemented by each service. A
service being reachable does not, by itself, prove that its dependencies
or complete request workflow are operational.

------------------------------------------------------------------------

## Configuration

Configuration is environment-driven. The actual variable names and
required values are defined by the repository's environment templates
and service configuration.

Typical configuration categories include:

  -----------------------------------------------------------------------
  Category                            Purpose
  ----------------------------------- -----------------------------------
  Application environment             Development or production behavior

  Backend port                        HTTP API binding

  Database URL                        PostgreSQL connection

  Redis URL                           Redis connection

  AI service URL                      Backend-to-AI communication

  ML service URL                      Backend or AI-to-ML communication

  LLM provider credentials            Model generation access

  Model configuration                 Model identifier, revision, and
                                      inference settings

  Retrieval configuration             Top-K, fusion, reranking, and
                                      search settings

  Storage configuration               Document and artifact locations
  -----------------------------------------------------------------------

Never place real credentials in this README or in committed `.env`
files.

------------------------------------------------------------------------

## API and service boundaries

Evidex separates the public application API from internal AI and ML
service interfaces.

-   The web application communicates with the backend API.
-   The backend owns application-level authentication, authorization,
    and persistence.
-   The AI service owns retrieval and generation workflows.
-   The ML service owns model inference and verification predictions.
-   Internal service contracts should use explicit request and response
    schemas.
-   Responses should carry stable request, claim, document, and chunk
    identifiers where applicable.
-   Model version and relevant execution metadata should be retained
    with verification results.

The precise endpoint paths, payload schemas, authentication
requirements, and streaming event names are defined by the current
implementation. Do not treat illustrative architecture diagrams as a
substitute for the actual API specification.

------------------------------------------------------------------------

## Engineering principles

### Evidence over fluency

A coherent answer is not necessarily a supported answer. Claims must be
evaluated against traceable evidence.

### Retrieval is not verification

Similarity and ranking identify candidate evidence. They do not
independently establish entailment.

### Preserve uncertainty

The system must distinguish supported, partially supported,
insufficiently evidenced, contradictory, and unverified outcomes.

### Reproducible evaluation

Benchmark claims must be traceable to datasets, configurations, model
versions, and recorded outputs.

### Explicit service boundaries

The web application, backend, AI pipeline, and ML inference service
should have clear ownership and versioned contracts.

### Observable execution

Record the relevant request identifiers, model versions, timings,
retrieval metadata, verification results, and failure states needed to
investigate system behavior.

### Fail safely

If verification is unavailable or inconclusive, the system should not
silently present an unverified claim as verified.

------------------------------------------------------------------------

## Current limitations and roadmap

Evidex is an evolving engineering and research system. Capabilities
should be considered implemented only when supported by the current
code, tests, and evaluation artifacts.

Potential areas of continued development include:

-   Improving claim segmentation and atomicity.
-   Better handling of multi-hop and compositional claims.
-   Improving evidence selection for each individual claim.
-   Calibrating model confidence and disposition thresholds.
-   Expanding evaluation coverage beyond synthetic examples.
-   Measuring retrieval and verification under larger workloads.
-   Improving streaming behavior and end-to-end latency.
-   Strengthening service authentication, authorization, and deployment
    security.
-   Expanding observability and reproducible benchmark reporting.
-   Evaluating recovery workflows without allowing regenerated text to
    bypass verification.

------------------------------------------------------------------------

## Research and project scope

Evidex sits at the intersection of:

-   Retrieval-Augmented Generation (RAG).
-   Information retrieval.
-   Natural Language Inference (NLI).
-   Cross-encoder model evaluation.
-   Evidence attribution.
-   AI system reliability.
-   Agentic retrieval and recovery workflows.
-   Production AI observability.

Its central engineering question is:

**How can an AI system make the factual claims in a generated answer
inspectable, measurable, and explicitly connected to the evidence
available to it?**

------------------------------------------------------------------------

## License

Add the project's chosen license before publishing or distributing the
repository. Until a license is included, do not assume that others have
permission to reuse, modify, or redistribute the code.
