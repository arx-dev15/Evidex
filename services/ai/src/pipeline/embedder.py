import os
import logging
import threading
from typing import List

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

logger = logging.getLogger("m2-embedder")

MODEL_NAME = os.getenv("EMBEDDING_MODEL_NAME", "all-MiniLM-L6-v2")
EMBEDDING_DIM = int(os.getenv("EMBEDDING_DIM", "384"))

# Explicit test-only flag — must be set to exactly "true" to activate mock embeddings.
# Never activated silently. Fails in production regardless of this flag.
_ALLOW_MOCK = os.getenv("ALLOW_MOCK_EMBEDDER", "false").lower() == "true"
_model = None
_model_lock = threading.Lock()  # prevents duplicate concurrent loads (startup warm-up vs first request)
# One-time model initialization cost (ms), exposed for retrieval stage timings.
MODEL_INIT_MS: float = 0.0


def get_model():
    """
    Returns the singleton SentenceTransformer model instance.

    Invariants:
    - Model is loaded once per process.
    - Embedding dimension is validated at load time against EMBEDDING_DIM.
    - If model load fails: raise RuntimeError (always — regardless of environment).
    - Mock mode: ONLY when ALLOW_MOCK_EMBEDDER=true AND ENVIRONMENT != production.
    """
    global _model, MODEL_INIT_MS
    if _model is not None:
        return _model
    with _model_lock:
        if _model is not None:
            return _model
        return _load_model()


def _load_model():
    global _model, MODEL_INIT_MS
    _init_started = __import__("time").perf_counter()

    env = os.getenv("ENVIRONMENT", os.getenv("NODE_ENV", "development")).lower()

    if _ALLOW_MOCK and env == "production":
        raise RuntimeError(
            "FATAL: ALLOW_MOCK_EMBEDDER=true is not permitted in production. "
            "Mock embeddings must never be written to a production Qdrant instance."
        )

    try:
        from sentence_transformers import SentenceTransformer
        logger.info(f"Loading SentenceTransformer model '{MODEL_NAME}'...")
        try:
            # Fast-path: load from local cache without blocking for HuggingFace Hub network checks
            loaded = SentenceTransformer(MODEL_NAME, local_files_only=True)
        except Exception:
            # Fallback to online fetch if model is not yet cached locally
            loaded = SentenceTransformer(MODEL_NAME)

        # Validate embedding dimension at load time — fail fast before any request.
        test_embedding = loaded.encode(["dimension validation probe"], convert_to_numpy=True)
        actual_dim = len(test_embedding[0])
        if actual_dim != EMBEDDING_DIM:
            raise RuntimeError(
                f"FATAL: Embedding dimension mismatch. "
                f"Model '{MODEL_NAME}' produces {actual_dim}-dim vectors, "
                f"but EMBEDDING_DIM={EMBEDDING_DIM}. "
                f"Correct EMBEDDING_DIM or use the right model."
            )

        logger.info(f"Model '{MODEL_NAME}' loaded and validated (dim={actual_dim}).")
        try:
            import torch
            num_cores = os.cpu_count() or 8
            optimal_threads = min(8, num_cores)
            torch.set_num_threads(optimal_threads)
            logger.info(f"PyTorch CPU inference threads configured to {optimal_threads}.")
        except Exception:
            pass

        _model = loaded
        MODEL_INIT_MS = round((__import__("time").perf_counter() - _init_started) * 1000.0, 1)
        return _model

    except RuntimeError:
        raise
    except Exception as e:
        if _ALLOW_MOCK:
            logger.warning(
                f"SentenceTransformer load failed ({e}). "
                f"Using deterministic mock embedder (ALLOW_MOCK_EMBEDDER=true). "
                f"This is only valid for unit tests or offline development."
            )
            _model = "MOCK"
            return _model
        raise RuntimeError(
            f"FATAL: Embedding model '{MODEL_NAME}' failed to load: {e}. "
            f"Ensure the model is available, or set ALLOW_MOCK_EMBEDDER=true for offline dev/testing."
        ) from e


def generate_embeddings(texts: List[str]) -> List[List[float]]:
    """
    Generates embeddings for a list of texts.
    Raises RuntimeError if model is unavailable and ALLOW_MOCK_EMBEDDER is not set.
    """
    if not texts:
        return []

    model = get_model()
    if model != "MOCK" and hasattr(model, "encode"):
        bs = 64 if len(texts) > 64 else 32
        try:
            import torch
            with torch.inference_mode():
                embeddings = model.encode(texts, batch_size=bs, convert_to_numpy=True, show_progress_bar=False)
        except Exception:
            embeddings = model.encode(texts, batch_size=bs, convert_to_numpy=True, show_progress_bar=False)
        result = [emb.tolist() for emb in embeddings]
        if result and len(result[0]) != EMBEDDING_DIM:
            raise RuntimeError(
                f"FATAL: Embedding dimension mismatch at inference time: model '{MODEL_NAME}' "
                f"produced {len(result[0])} dimensions, expected {EMBEDDING_DIM}"
            )
        return result

    # Deterministic mock fallback strictly for tests / offline dev environments
    logger.debug(f"[mock-embedder] Generating {len(texts)} mock {EMBEDDING_DIM}-dim vectors.")
    mock_vectors = []
    for text in texts:
        vector = [0.0] * EMBEDDING_DIM
        val = (sum(ord(c) for c in text) % 1000) / 1000.0
        for i in range(EMBEDDING_DIM):
            vector[i] = (val + i * 0.001) % 1.0
        mock_vectors.append(vector)
    return mock_vectors
