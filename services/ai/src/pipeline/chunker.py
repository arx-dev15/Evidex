import os
import re
import uuid
from typing import List, Dict, Any, Optional, Tuple
from src.pipeline.extractor import extract_identifiers, get_identifier_keys

CHUNK_SIZE = int(os.getenv("CHUNK_SIZE", "800"))
CHUNK_OVERLAP = int(os.getenv("CHUNK_OVERLAP", "100"))

# Validate chunk configuration at module import time
if CHUNK_SIZE <= 0:
    raise ValueError(
        f"FATAL: CHUNK_SIZE must be a positive integer, got {CHUNK_SIZE}. "
        f"Check the CHUNK_SIZE environment variable."
    )
if CHUNK_OVERLAP < 0:
    raise ValueError(
        f"FATAL: CHUNK_OVERLAP must be >= 0, got {CHUNK_OVERLAP}. "
        f"Check the CHUNK_OVERLAP environment variable."
    )
if CHUNK_OVERLAP >= CHUNK_SIZE:
    raise ValueError(
        f"FATAL: CHUNK_OVERLAP ({CHUNK_OVERLAP}) must be strictly less than "
        f"CHUNK_SIZE ({CHUNK_SIZE}). "
        f"Fix CHUNK_OVERLAP or CHUNK_SIZE environment variables."
    )

# Sentinel for protected dots in sentence boundary splitting
DOT_SENTINEL = "\uE000"

ABBREVIATIONS = ["e.g", "i.e", "vs", "fig", "dr", "mr", "mrs", "prof", "sec", "ch", "no", "ref", "min", "max", "approx", "dept", "rev", "spec", "tag"]
ABBR_PATTERN = re.compile(rf'\b({"|".join(ABBREVIATIONS)})\.', re.IGNORECASE)

# Distractor & Glossary Detection Patterns
DISTRACTOR_PATTERNS = [
    re.compile(r'(?:\.\s*){4,}|\.{3,}'),   # Dotted leaders: . . . . . or ......
    re.compile(r'(?i)\btable\s+of\s+contents\b'),
    re.compile(r'(?i)\bindex\s+of\s+(?:terms|equipment|symbols)\b'),
    re.compile(r'(?i)\bglossary\s+of\s+terms\b'),
]


def is_distractor_content(text: str) -> bool:
    """
    Detects if text represents a Table of Contents, Index, or Glossary page.
    Prevents TOC entries from hijacking exact matches on high-level equipment tags.
    """
    if not text:
        return False
    for pat in DISTRACTOR_PATTERNS:
        if pat.search(text):
            return True
    return False


def split_into_protected_sentences(text: str) -> List[str]:
    """
    Splits text into discrete sentences while protecting currency, numbers, and tags.
    Masks non-terminating periods, splits on true boundaries, and restores periods.
    """
    if not text or not text.strip():
        return []

    # Replace single linebreaks inside paragraphs with spaces
    normalized = re.sub(r'(?<!\n)\n(?!\n)', ' ', text).strip()

    # 1. Mask currency decimals: $5,000.00 -> $5,000<DOT>00
    masked = re.sub(r'([$€£¥]\s*\d+(?:,\d{3})*)\.(\d{1,4})', rf'\1{DOT_SENTINEL}\2', normalized)

    # 2. Mask general decimals: 15.2 bar -> 15<DOT>2 bar
    masked = re.sub(r'(\d)\.(\d)', rf'\1{DOT_SENTINEL}\2', masked)

    # 3. Mask technical tags and section identifiers: API 610.1 -> API 610<DOT>1
    masked = re.sub(r'([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)', rf'\1{DOT_SENTINEL}\2', masked)

    # 4. Mask common abbreviations: e.g. -> e.g<DOT>
    masked = ABBR_PATTERN.sub(rf'\1{DOT_SENTINEL}', masked)

    # 5. Split on true sentence terminators followed by whitespace and next sentence start
    raw_sentences = re.split(r'(?<=[.!?])\s+(?=[A-Z0-9"\'$])', masked)

    clean_sentences = []
    for s in raw_sentences:
        restored = s.replace(DOT_SENTINEL, '.').strip()
        if restored:
            clean_sentences.append(restored)

    return clean_sentences


HEADING_REGEX = re.compile(
    r'^(?:(#{1,6}\s*[^\n\r]+)|((?:Section|Chapter|Article|Appendix|\d+(?:\.\d+)*)\s+[^\n\r]+)|([A-Z0-9\s-]{4,50}))(?:\n|$)',
    re.MULTILINE
)


def extract_heading_and_section(text: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Extracts heading and section from text only if genuinely present.
    Supports standard prose headings as well as Markdown headings (#, ##, ###).
    Does not fabricate metadata or overmatch standard sentences.
    """
    match = HEADING_REGEX.search(text)
    if match:
        raw_heading = (match.group(1) or match.group(2) or match.group(3) or "").strip()
        heading_text = re.sub(r'^#{1,6}\s*', '', raw_heading).strip()
        if not heading_text:
            return None, None
        section_match = re.match(r'^(?:Section\s+)?(\d+(?:\.\d+)*)', heading_text, re.IGNORECASE)
        section = section_match.group(1) if section_match else None
        return section, heading_text[:100]
    return None, None


def is_heading_block(content: str) -> bool:
    """
    Checks if a short block is a structural heading rather than prose.
    """
    stripped = content.strip()
    if not stripped:
        return False
    if stripped.startswith("#"):
        return True
    lines = stripped.splitlines()
    if len(lines) <= 2 and len(stripped) <= 120:
        sec, hd = extract_heading_and_section(stripped)
        if hd is not None:
            return True
    return False


def _is_table_line(line: str) -> bool:
    stripped = line.strip()
    return (stripped.startswith("|") and stripped.endswith("|")) or (stripped.startswith("+--") and stripped.endswith("+"))


def _segment_into_structural_units(
    text: str,
    max_chunk_size: int,
    chunk_overlap: int
) -> List[Tuple[str, str]]:
    """
    Segments text into structural child units without splitting tables or sentences:
    - Tables are kept completely intact as atomic units.
    - Headings are coalesced with the subsequent content block.
    - Consecutive prose blocks are grouped up to max_chunk_size.
    - Oversized paragraphs are cleanly split across protected sentence boundaries with chunk_overlap.
    Returns: List of (unit_type, text) tuples.
    """
    if not text or not text.strip():
        return []

    lines = text.splitlines()
    raw_blocks: List[Tuple[str, str]] = []
    current_table: List[str] = []
    current_prose: List[str] = []

    def flush_prose():
        if current_prose:
            content = "\n".join(current_prose).strip()
            if content:
                raw_blocks.append(("prose", content))
            current_prose.clear()

    def flush_table():
        if current_table:
            content = "\n".join(current_table).strip()
            if content:
                raw_blocks.append(("table", content))
            current_table.clear()

    for line in lines:
        stripped = line.strip()
        if _is_table_line(stripped):
            flush_prose()
            current_table.append(line)
        else:
            flush_table()
            if not stripped:
                flush_prose()
            else:
                current_prose.append(line)

    flush_prose()
    flush_table()

    child_units: List[Tuple[str, str]] = []
    pending_header: str = ""
    accumulated_prose: List[str] = []
    accumulated_len = 0

    def flush_accumulated():
        nonlocal accumulated_len
        if accumulated_prose:
            full_text = "\n\n".join(accumulated_prose).strip()
            if full_text:
                child_units.append(("prose", full_text))
            accumulated_prose.clear()
            accumulated_len = 0

    for b_type, content in raw_blocks:
        if b_type == "table":
            flush_accumulated()
            full_unit = f"{pending_header}\n\n{content}".strip() if pending_header else content
            child_units.append(("table", full_unit))
            pending_header = ""
        elif is_heading_block(content):
            flush_accumulated()
            pending_header = f"{pending_header}\n{content}".strip() if pending_header else content
        else:
            full_unit = f"{pending_header}\n\n{content}".strip() if pending_header else content
            pending_header = ""

            if len(full_unit) > max_chunk_size:
                flush_accumulated()
                sentences = split_into_protected_sentences(full_unit)
                if not sentences:
                    child_units.append(("prose", full_unit))
                    continue

                grp: List[str] = []
                grp_len = 0
                for s in sentences:
                    s_clean = s.strip()
                    if not s_clean:
                        continue
                    if grp_len + len(s_clean) > max_chunk_size and grp:
                        child_units.append(("prose", " ".join(grp)))
                        # apply sentence overlap
                        overlap_grp: List[str] = []
                        overlap_len = 0
                        for prev_s in reversed(grp):
                            if overlap_len + len(prev_s) <= chunk_overlap:
                                overlap_grp.insert(0, prev_s)
                                overlap_len += len(prev_s)
                            else:
                                break
                        grp = overlap_grp + [s_clean]
                        grp_len = sum(len(x) for x in grp)
                    else:
                        grp.append(s_clean)
                        grp_len += len(s_clean)
                if grp:
                    child_units.append(("prose", " ".join(grp)))
            else:
                # Accumulate with current prose block if it fits within max_chunk_size
                if accumulated_len + len(full_unit) + 2 <= max_chunk_size:
                    accumulated_prose.append(full_unit)
                    accumulated_len += len(full_unit) + 2
                else:
                    flush_accumulated()
                    accumulated_prose.append(full_unit)
                    accumulated_len = len(full_unit)

    flush_accumulated()
    if pending_header:
        child_units.append(("heading", pending_header))

    return child_units


def chunk_pages(
    pages_data: List[Dict[str, Any]],
    chunk_size: int = CHUNK_SIZE,
    chunk_overlap: int = CHUNK_OVERLAP
) -> List[Dict[str, Any]]:
    """
    Parent-Child Contextual Chunking:
    - Child units: Precise, structural units (individual paragraphs, intact markdown tables, or sentence groups)
      optimized for dense and sparse indexing.
    - Parent units: Linked full structural section/page context, providing complete tables and surrounding
      context to LLM generation.
    - Preserves all lineage, page numbers, extracted identifiers, and metadata.
    """
    if chunk_size <= 0:
        raise ValueError(f"chunk_size must be positive, got {chunk_size}")
    if chunk_overlap < 0:
        raise ValueError(f"chunk_overlap must be >= 0, got {chunk_overlap}")
    if chunk_overlap >= chunk_size:
        raise ValueError(
            f"chunk_overlap ({chunk_overlap}) must be strictly less than "
            f"chunk_size ({chunk_size})"
        )

    chunks = []
    chunk_index = 0

    for page in pages_data:
        page_number = page.get("page_number", 1)
        page_text = (page.get("text") or "").strip()

        if not page_text:
            continue

        # Parent Object: The full page text acts as the canonical context boundary
        parent_id = f"parent_p{page_number}_{uuid.uuid4().hex[:8]}"
        page_section, page_heading = extract_heading_and_section(page_text)

        # Segment into structural child units (tables, paragraphs, headings)
        structural_units = _segment_into_structural_units(
            page_text,
            max_chunk_size=chunk_size,
            chunk_overlap=chunk_overlap
        )

        # Fallback if no structural units were produced
        if not structural_units and page_text:
            structural_units = [("prose", page_text)]

        for unit_type, child_text in structural_units:
            child_text = child_text.strip()
            if not child_text:
                continue

            chunk_id = f"chk_{uuid.uuid4().hex[:12]}"
            unit_section, unit_heading = extract_heading_and_section(child_text)
            section = unit_section or page_section
            heading = unit_heading or page_heading

            identifiers = extract_identifiers(child_text)
            identifier_keys = get_identifier_keys(identifiers)

            chunks.append({
                "id": chunk_id,
                "chunk_index": chunk_index,
                "page_number": page_number,
                "text": child_text,                # Child unit for precise vector & keyword indexing
                "parent_text": page_text,          # Parent context for full table & surrounding context
                "parent_id": parent_id,
                "section": section,
                "heading": heading,
                "unit_type": unit_type,
                "identifiers": [i.model_dump() for i in identifiers],
                "identifierKeys": identifier_keys,
                "metadata": {
                    "parent_id": parent_id,
                    "unit_type": unit_type,
                    "page_number": page_number,
                }
            })
            chunk_index += 1

    return chunks
