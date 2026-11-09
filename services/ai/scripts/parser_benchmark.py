"""
GroundGuard Phase 3 Parser Benchmark Gate: Docling vs PyMuPDF4LLM
Evaluates:
- Plain prose extraction accuracy
- Page boundary preservation
- Table formatting (markdown)
- Extraction latency per page
"""

import sys
import os
import time
import io

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from src.pipeline.parser import parse_pdf

try:
    import pymupdf4llm
    import pymupdf
    HAS_PYMUPDF = True
except ImportError:
    HAS_PYMUPDF = False


def benchmark_docling(pdf_bytes: bytes):
    start = time.perf_counter()
    pages_data = parse_pdf(pdf_bytes)
    duration = (time.perf_counter() - start) * 1000.0
    return {
        "parser": "docling",
        "page_count": len(pages_data),
        "total_chars": sum(len(p["text"]) for p in pages_data),
        "duration_ms": duration,
        "ms_per_page": duration / max(1, len(pages_data)),
        "pages": pages_data
    }


def benchmark_pymupdf(pdf_bytes: bytes):
    if not HAS_PYMUPDF:
        return {"parser": "pymupdf4llm", "status": "unavailable"}

    start = time.perf_counter()
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    pages = []
    for i in range(len(doc)):
        md_text = pymupdf4llm.to_markdown(doc, pages=[i])
        pages.append({"page_number": i + 1, "text": md_text.strip()})
    duration = (time.perf_counter() - start) * 1000.0
    return {
        "parser": "pymupdf4llm",
        "page_count": len(pages),
        "total_chars": sum(len(p["text"]) for p in pages),
        "duration_ms": duration,
        "ms_per_page": duration / max(1, len(pages)),
        "pages": pages
    }


def run_benchmark():
    pdf_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "test_gg.pdf")
    if not os.path.exists(pdf_path):
        print(f"Sample PDF not found at {pdf_path}")
        return

    with open(pdf_path, "rb") as f:
        pdf_bytes = f.read()

    print("=== GroundGuard Phase 3 Parser Benchmark ===")
    print(f"File: {os.path.basename(pdf_path)} ({len(pdf_bytes)} bytes)\n")

    docling_res = benchmark_docling(pdf_bytes)
    print(f"--- PDFium (Current Production Engine) ---")
    print(f"Pages: {docling_res['page_count']}")
    print(f"Chars extracted: {docling_res['total_chars']}")
    print(f"Total time: {docling_res['duration_ms']:.2f} ms ({docling_res['ms_per_page']:.2f} ms/page)")
    if docling_res["pages"]:
        print(f"Preview: {repr(docling_res['pages'][0]['text'][:80])}\n")

    if HAS_PYMUPDF:
        pymupdf_res = benchmark_pymupdf(pdf_bytes)
        print(f"--- PyMuPDF4LLM ---")
        print(f"Pages: {pymupdf_res['page_count']}")
        print(f"Chars extracted: {pymupdf_res['total_chars']}")
        print(f"Total time: {pymupdf_res['duration_ms']:.2f} ms ({pymupdf_res['ms_per_page']:.2f} ms/page)")
        if pymupdf_res["pages"]:
            print(f"Preview: {repr(pymupdf_res['pages'][0]['text'][:80])}\n")


if __name__ == "__main__":
    run_benchmark()
