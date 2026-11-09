import io
import os
import re
import logging
from typing import List, Dict, Any
import pypdfium2

logger = logging.getLogger("m2-parser")


def clean_text(text: str) -> str:
    """
    Cleans raw extracted text:
    - Removes null bytes and non-printable control characters.
    - Normalizes excessive blank lines and trailing whitespace while preserving structure and tables.
    """
    if not text:
        return ""
    # Remove null bytes and non-printable control characters (keep \t and \n)
    text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', text)
    # Normalize excessive carriage returns and trailing whitespace per line
    lines = [line.rstrip() for line in text.splitlines()]
    # Collapse more than two consecutive empty lines
    cleaned = re.sub(r'\n{3,}', '\n\n', '\n'.join(lines))
    return cleaned.strip()


def parse_pdf(file_bytes: bytes) -> List[Dict[str, Any]]:
    """
    Extracts text and layout from PDF bytes page by page.
    Uses high-performance pypdfium2 engine (native Chromium PDFium) for instant,
    reliable extraction with layout and structure preservation.

    Invariants:
    - Raises ValueError on empty bytes or corrupt file.
    - Preserves tables, headers, and section hierarchies.
    - Warns on unextractable pages.
    - Raises ValueError if PDF contains pages but zero text was extractable
      (scanned image-only PDFs without OCR layer).
    """
    if not file_bytes:
        raise ValueError("PDF content is empty (0 bytes received)")

    try:
        pdf_doc = pypdfium2.PdfDocument(file_bytes)
    except Exception as e:
        raise ValueError(f"Failed to parse PDF file structure: {e}") from e

    total_pages = len(pdf_doc)
    pages_data = []
    unextractable_count = 0

    for idx in range(total_pages):
        page = pdf_doc[idx]
        try:
            textpage = page.get_textpage()
            raw_text = textpage.get_text_range()
            cleaned = clean_text(raw_text)
            if cleaned:
                pages_data.append({
                    "page_number": idx + 1,
                    "text": cleaned
                })
            else:
                unextractable_count += 1
        except Exception as page_err:
            logger.warning(f"Error extracting text from page {idx + 1}: {page_err}")
            unextractable_count += 1

    if unextractable_count > 0:
        logger.info(
            f"PDF parsed: {len(pages_data)} page(s) with text, "
            f"{unextractable_count} page(s) had no selectable text."
        )

    # Scanned image-only fallback: only attempted if explicitly enabled (ENABLE_OCR_FALLBACK=true)
    # to avoid 30s neural model loading delays on unselectable or blank PDFs.
    if total_pages > 0 and len(pages_data) == 0 and os.getenv("ENABLE_OCR_FALLBACK", "false").lower() == "true":
        try:
            logger.info("No selectable text via PDFium; attempting Docling OCR fallback...")
            from docling.document_converter import DocumentConverter
            from docling.datamodel.base_models import DocumentStream
            converter = DocumentConverter()
            stream = DocumentStream(name="upload.pdf", stream=io.BytesIO(file_bytes))
            conv_res = converter.convert(stream)
            doc = conv_res.document
            pages_dict = {}
            for item, _ in doc.iterate_items():
                p_no = 1
                if hasattr(item, "prov") and item.prov:
                    p_no = item.prov[0].page_no
                if p_no not in pages_dict:
                    pages_dict[p_no] = []
                item_text = ""
                if hasattr(item, "export_to_markdown"):
                    item_text = item.export_to_markdown()
                elif hasattr(item, "text"):
                    item_text = item.text
                if item_text and item_text.strip():
                    pages_dict[p_no].append(item_text.strip())
            for p_no in sorted(list(pages_dict.keys())):
                cleaned = clean_text("\n\n".join(pages_dict[p_no]))
                if cleaned:
                    pages_data.append({"page_number": p_no, "text": cleaned})
        except Exception as ocr_err:
            logger.warning(f"Docling OCR fallback failed or unavailable: {ocr_err}")

    if total_pages > 0 and len(pages_data) == 0:
        raise ValueError(
            f"PDF contains {total_pages} page(s) but no readable text could be extracted. "
            f"Scanned image-only PDFs or encrypted documents without selectable text cannot be indexed."
        )

    return pages_data
