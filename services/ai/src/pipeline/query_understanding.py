"""
GroundGuard Phase 1 MVP: Semantic Query Understanding & Retrieval Planning
Bounded, deterministic query interpretation inside M2.
"""

import os
import re
import json
import time
import logging
import asyncio
from enum import Enum
from typing import Optional, List, Dict, Any, Literal, Tuple
from pydantic import BaseModel, Field
from dotenv import load_dotenv

load_dotenv()
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), ".env"), override=True)

logger = logging.getLogger("m2-query-understanding")

AllowedTask = Literal["targeted", "overview", "thematic", "comparison", "follow_up", "multi_part", "multi_hop", "transform", "social", "product_help"]
AllowedRetrievalMode = Literal["focused", "broad", "comparative"]
AllowedSourceScope = Literal["project", "single_document", "multiple_documents", "document_section", "previous_grounded_scope"]
AllowedOperation = Literal["lookup", "explain", "summarize", "outline", "extract", "compare", "locate", "transform", "procedure"]
AllowedRetrievalStrategy = Literal["focused", "coverage", "section", "procedural", "comparative", "cross_document"]


class InformationNeed(str, Enum):
    IDENTITY = "IDENTITY"; DEFINITION = "DEFINITION"; FUNCTION = "FUNCTION"; PURPOSE = "PURPOSE"
    CAUSE = "CAUSE"; LOCATION = "LOCATION"; TIME = "TIME"; PERSON = "PERSON"
    RELATIONSHIP = "RELATIONSHIP"; NUMERIC = "NUMERIC"; STATE = "STATE"; PROCEDURE = "PROCEDURE"
    SEQUENCE = "SEQUENCE"; SUMMARY = "SUMMARY"; COMPARISON = "COMPARISON"; EXPLANATION = "EXPLANATION"


class FacetStatus(str, Enum):
    SUPPORTED = "SUPPORTED"; PARTIAL = "PARTIAL"; UNRESOLVED = "UNRESOLVED"
    CONTRADICTED = "CONTRADICTED"; CONFLICTING = "CONFLICTING"


class AnswerFacet(BaseModel):
    facetId: str
    facetType: str = "general"
    description: str
    informationNeed: InformationNeed = InformationNeed.DEFINITION
    targetEntity: str = ""
    requiredKeywords: List[str] = Field(default_factory=list)
    searchQuery: str = ""
    retrievalCoverage: str = "NOT_FOUND"
    status: FacetStatus = FacetStatus.UNRESOLVED
    evidenceChunkIds: List[str] = Field(default_factory=list)


class AnswerFacetSet(BaseModel):
    facets: List[AnswerFacet] = Field(default_factory=list)
    overallStatus: FacetStatus = FacetStatus.UNRESOLVED
    coverageScore: float = 0.0
    isComparison: bool = False
    isCompound: bool = False
    isMultiHop: bool = False
    bridgeEntities: List[str] = Field(default_factory=list)
    extractedBridgeEntity: Optional[str] = None
    multiHopResolved: Optional[bool] = None

    @property
    def facet_statuses(self) -> Dict[str, str]:
        res = {}
        for i, f in enumerate(self.facets):
            val = f.status.value if hasattr(f.status, "value") else str(f.status)
            res[f.facetId] = val
            res[f"facet_{i}"] = val
        return res

    @property
    def all_facets_supported(self) -> bool:
        return len(self.facets) > 0 and all(f.status == FacetStatus.SUPPORTED for f in self.facets)


class QueryPlan(BaseModel):
    task: AllowedTask = "targeted"
    standalone_query: str = ""
    retrieval_mode: AllowedRetrievalMode = "focused"
    search_queries: List[str] = Field(default_factory=list)
    comparison_targets: List[str] = Field(default_factory=list)
    needs_clarification: bool = False
    clarification_question: Optional[str] = None
    facets: Optional[AnswerFacetSet] = None
    source_scope: AllowedSourceScope = "project"
    target: str = ""
    operation: AllowedOperation = "lookup"
    retrieval_strategy: AllowedRetrievalStrategy = "focused"
    resolved_document_name: Optional[str] = None
    resolved_document_id: Optional[str] = None
    document_scope_explicit: bool = False
    planner_source: str = "llm"
    question_slot: str = "general"
    lexical_anchors: List[str] = Field(default_factory=list)
    is_proposition: bool = False
    proposition_subject: Optional[str] = None
    proposition_property: Optional[str] = None
    proposition_value: Optional[str] = None

    def model_post_init(self, __context) -> None:
        if len(self.search_queries) > 4:
            self.search_queries = self.search_queries[:4]
        if len(self.comparison_targets) > 4:
            self.comparison_targets = self.comparison_targets[:4]
        if self.retrieval_strategy in ("coverage", "cross_document") and self.retrieval_mode == "focused":
            self.retrieval_mode = "broad"
        elif self.retrieval_strategy == "comparative" and self.retrieval_mode == "focused":
            self.retrieval_mode = "comparative"
        elif (self.operation == "compound" or (len(self.search_queries) > 1 and " and " in (self.standalone_query or "").lower())) and self.retrieval_mode == "focused":
            self.retrieval_mode = "broad"


_ABBREV_PAIRS = [
    (re.compile(r'\bu\b', re.I), 'you'),
    (re.compile(r'\bur\b', re.I), 'your'),
    (re.compile(r'\bthis thing\b', re.I), 'this'),
    (re.compile(r'\brn\b', re.I), 'right now'),
    (re.compile(r'\bbtw\b', re.I), 'by the way'),
    (re.compile(r'\bidk\b', re.I), "I don't know"),
    (re.compile(r'\bwdym\b', re.I), 'what do you mean'),
]

_SOCIAL_PATTERNS = [
    re.compile(r'^\s*(?:hi|hey+|hello|hiya|howdy|greetings|good\s+(?:morning|afternoon|evening))\s*(?:there|bro|mate|dude)?\s*[!.,?]*\s*$', re.I),
    re.compile(r'^\s*(?:yo|sup|what\s*\'?s\s+up)\s*(?:bro|mate|dude)?\s*[!.,?]*\s*$', re.I),
    re.compile(r'^\s*(?:thanks|thx|ty|thank\s+you)\s*(?:bro|mate|dude)?\s*[!.,?]*\s*$', re.I),
    re.compile(r'^\s*(?:ok|okay|cool|great|nice|alright|got\s+it|sure|fine)\s*(?:bro|mate|dude)?\s*[!.,?]*\s*$', re.I),
    re.compile(r'^\s*(?:bye|goodbye|see\s+ya|cya|farewell)\s*(?:bro|mate|dude)?\s*[!.,?]*\s*$', re.I),
]

_HELP_PATTERNS = [
    re.compile(r'^\s*help\s*(?:me)?\s*[!.,?]*\s*$', re.I),
    re.compile(
        r'\b(?:what\s+(?:all\s+)?can\s+(?:you|u|i|this|evidex|evidex\s+ai|groundguard)\s+(?:do|ask|ask\s+(?:you|u)|help(?:\s+me)?(?:\s+with)?|assist(?:\s+with)?)'
        r'|what\s+(?:all\s+)?can\s+i\s+(?:do|ask)'
        r'|how\s+(?:do\s+i\s+use|does\s+(?:this|evidex|evidex\s+ai|groundguard)\s+work|can\s+(?:you|u)\s+help(?:\s+me)?)'
        r'|what\s+(?:is|are)\s+(?:your|its|this\s+app\'?s?|evidex\s*\'?s?|groundguard\s*\'?s?)\s+capabilities'
        r'|what\s+are\s+you\s+capable\s+of'
        r'|explain\s+(?:evidex|evidex\s+ai|groundguard))\b',
        re.I
    ),
]


def _normalize_for_plan(query: str) -> str:
    q = (query or "").strip()
    for pat, repl in _ABBREV_PAIRS:
        q = pat.sub(repl, q)
    return q.strip()


def _is_social(query: str) -> bool:
    clean = _normalize_for_plan(query)
    return any(p.match(clean) for p in _SOCIAL_PATTERNS)


def _is_product_help(query: str) -> bool:
    clean = _normalize_for_plan(query)
    return any(p.search(clean) for p in _HELP_PATTERNS)


PLANNER_TIMEOUT_SEC = float(os.getenv("PLANNER_TIMEOUT_SEC", "8"))

_PLANNER_SYSTEM = (
    "You are EvideX AI's internal query understanding engine.\n\n"
    "YOU ARE NOT ANSWERING THE USER.\n"
    "YOU ARE INTERPRETING WHAT INFORMATION THEY NEED FROM PROJECT DOCUMENTS.\n"
    "DO NOT PRODUCE FACTUAL PROJECT CLAIMS.\n"
    "RETURN RETRIEVAL PLANNING METADATA ONLY.\n\n"
    "Given a user query, optional conversation context, and available ready documents, output a JSON QueryPlan:\n"
    "- task: targeted | overview | thematic | comparison | follow_up | multi_part | transform | social | product_help\n"
    "- retrieval_mode: focused | broad | comparative\n"
    "- source_scope: project | single_document | multiple_documents | document_section | previous_grounded_scope\n"
    "- operation: lookup | explain | summarize | outline | extract | compare | locate | transform | procedure\n"
    "- retrieval_strategy: focused | coverage | section | procedural | comparative | cross_document\n"
    "- standalone_query: resolved self-contained query\n"
    "- search_queries: 1-4 high-relevance search queries\n"
    "- comparison_targets: list of entities if comparing\n"
    "- resolved_document_name: filename if resolved\n"
    "Return strict JSON only."
)


def _build_planner_prompt(
    query: str,
    conversation_context: Optional[List[Dict[str, Any]]],
    project_name: Optional[str],
    ready_doc_titles: Optional[List[str]],
) -> str:
    parts = []
    if project_name:
        parts.append("PROJECT NAME: " + project_name)
    if ready_doc_titles:
        parts.append(f"READY DOCUMENTS ({len(ready_doc_titles)} ready): " + ", ".join(ready_doc_titles[:8]))
    if conversation_context:
        valid_turns = []
        for turn in conversation_context[-6:]:
            cnt = (turn.get("content", "") or "").strip().lower()
            if len(cnt) < 30 and re.search(r'^(?:(?:please\s+)?(?:answer|respond|reply|tell\s+me)|hello\??|hey\??|hi\??|come\s+on\??|bro+|dude|waiting\.*)\b', cnt):
                continue
            if re.search(r'^(?:answer\s+bro+|hello\?+|respond|come\s+on|pls\s+answer|plz\s+answer|just\s+answer)$', cnt):
                continue
            valid_turns.append(turn)
        if valid_turns:
            parts.append("RECENT CONVERSATION:\n" + "\n".join(f"{t.get('role', 'user').upper()}: {(t.get('content', '') or '')[:400]}" for t in valid_turns))
    parts.append("USER QUERY: " + query)
    parts.append("Return a QueryPlan JSON object:")
    return "\n\n".join(parts)


_STOPWORDS_SET = {
    "what", "which", "where", "when", "who", "whom", "whose", "why", "how",
    "is", "are", "was", "were", "be", "been", "being", "have", "has", "had",
    "do", "does", "did", "can", "could", "shall", "should", "will", "would",
    "the", "a", "an", "and", "or", "but", "if", "then", "else", "for", "with",
    "about", "against", "between", "into", "through", "during", "before", "after",
    "above", "below", "to", "from", "up", "down", "in", "out", "on", "off",
    "it", "at", "by", "of", "no", "so", "my", "he", "we", "us", "as", "am",
    "tell", "me", "give", "show", "explain", "detail", "details", "difference",
    "please", "kindly", "exactly", "find", "information", "according", "document",
    "file", "paper", "manual", "section", "mention", "state", "say"
}


def extract_lexical_anchors(query: str) -> List[str]:
    """Extracts high-information lexical anchors (tags, codes, numbers, entities)."""
    if not query:
        return []
    anchors: List[str] = []
    for m in re.finditer(r'[`"\']([^`"\']{2,50})[`"\']', query):
        if m.group(1).strip().lower() not in _STOPWORDS_SET:
            anchors.append(m.group(1).strip())
    for m in re.finditer(r'\b[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)+\b', query):
        if m.group(0).strip().lower() not in _STOPWORDS_SET:
            anchors.append(m.group(0).strip())
    for m in re.finditer(r'\b[A-Za-z]{2,5}\d*\b', query):
        tok = m.group(0).strip()
        if tok.lower() not in _STOPWORDS_SET and (tok.isupper() or len(tok) <= 4 or bool(re.search(r'\d', tok))):
            if tok.lower() not in {w.lower() for w in anchors}:
                anchors.append(tok)
    tokens = query.split()
    if len(tokens) > 1:
        for m in re.finditer(r'\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b', " ".join(tokens[1:])):
            ent = m.group(0).strip()
            if ent.lower() not in _STOPWORDS_SET and len(ent) >= 3:
                anchors.append(ent)
    for m in re.finditer(r'\b\d+(?:\.\d+)?\s*(?:kg|bar|kpa|mpa|v|volts?|hz|mhz|ghz|m3/h|°c|c|f|sec|ms|s|gb|mb|kb|ports?)\b', query, re.I):
        anchors.append(m.group(0).strip())
    for m in re.finditer(r'\b\d{3,5}\b|\b\d+[A-Za-z]\b', query):
        anchors.append(m.group(0).strip())
    seen, deduped = set(), []
    for a in anchors:
        ca = a.strip()
        if ca.lower() not in seen and len(ca) >= 2:
            seen.add(ca.lower())
            deduped.append(ca)
    return deduped


_SLOT_RULES = [
    ("location", re.compile(r'\b(?:where|where\'s|address|located|reside|residence|live|room|street|building|headquarters|location|site)\b', re.I),
     ["street", "address", "road", "lane", "place", "building", "located", "room", "reside", "live", "site"]),
    ("temporal", re.compile(r'\b(?:when|what\s+year|what\s+date|what\s+time|how\s+long|timeline|duration)\b', re.I),
     ["year", "date", "month", "time", "during", "century", "day"]),
    ("entity", re.compile(r'\b(?:who|whom|whose|author|creator|inventor|lead|founder|lead\s+investigator)\b', re.I),
     ["name", "person", "by", "author", "creator", "dr", "mr", "mrs"]),
    ("causal", re.compile(r'\b(?:why|what\s+causes?|what\s+caused|root\s+cause|reason\s+for|how\s+come)\b', re.I),
     ["because", "due to", "caused by", "root cause", "as a result", "trigger", "reason"]),
    ("procedural", re.compile(r'\b(?:how\s+do\s+i|how\s+to|what\s+are\s+the\s+steps|procedure|what\s+happens\s+after|sequence)\b', re.I),
     ["step", "first", "then", "after", "next", "procedure", "verify", "ensure"]),
    ("numeric", re.compile(r'\b(?:what\s+value|how\s+many|how\s+much|what\s+is\s+the\s+amount|what\s+voltage|pressure|temperature|port|rate|interval|threshold|range|capacity|pre-charge)\b', re.I),
     ["bar", "kg", "volts", "v", "hz", "ms", "port", "range", "rate", "value", "pre-charge"]),
    ("relational", re.compile(r'\b(?:how\s+did|how\s+is\s+.*related|relationship|how\s+do\s+.*interact|connection\s+between|how\s+did\s+.*meet|how\s+were\s+.*introduced)\b', re.I),
     ["relation", "meet", "met", "introduced", "connection", "interact", "together"]),
]


def detect_question_slot(query: str) -> Tuple[str, List[str]]:
    q_lower = (query or "").lower()
    for slot, pat, markers in _SLOT_RULES:
        if pat.search(q_lower):
            return slot, markers
    return "general", []


_PROP_PATTERNS = [
    re.compile(r'^(?:did|was|were|is|are|does|do|didn\'t|wasn\'t|isn\'t)\s+([a-zA-Z0-9_\s-]+?)\s+(meet|live|located|use|require|have|set\s+to|introduced\s+by|born\s+in)\s+(?:at\s+|in\s+|to\s+|with\s+|by\s+)?([a-zA-Z0-9_\s.-]+)$', re.I),
    re.compile(r'\b(?:does|is|did)\s+([a-zA-Z0-9_\s-]+?)\s+(use|have|run\s+on|feature|specify|require)\s+([a-zA-Z0-9_\s.-]+)', re.I),
]


def detect_proposition(query: str) -> Tuple[bool, Optional[str], Optional[str], Optional[str]]:
    q_clean = (query or "").strip().rstrip("?.!")
    for pat in _PROP_PATTERNS:
        m = pat.search(q_clean)
        if m:
            return True, m.group(1).strip(), m.group(2).strip(), m.group(3).strip()
    return False, None, None, None


_CHALLENGE_PATTERNS = [
    r'\b(?:no\s+there\s+is|look\s+carefully|look\s+again|check\s+again|check\s+carefully|check\s+the\s+source|check\s+the\s+document)\b',
    r'\b(?:you\s+missed\s+it|it\s+is\s+in\s+the\s+document|that\s+is\s+in\s+the\s+source|it\s+does\s+say|it\s+does\s+state|are\s+you\s+sure)\b',
    r'\b(?:read\s+again|re-?examine|re-?read|it\s+is\s+there|no\s+it\s+is\s+there|i\s+think\s+the\s+document\s+contains)\b',
    r'\b(?:contains?\s+more\s+detail|more\s+information\s+in\s+the\s+document|search\s+again)\b',
]


def detect_user_challenge(query: str, conversation_context: Optional[List[Dict[str, Any]]] = None) -> Tuple[bool, Optional[str]]:
    if not query:
        return False, None
    q_clean = query.strip().lower().rstrip(".!?")
    if not any(re.search(pat, q_clean, re.I) for pat in _CHALLENGE_PATTERNS):
        return False, None
    if not conversation_context:
        return True, None
    for turn in reversed(conversation_context):
        if turn.get("role", "").lower() == "user":
            content = turn.get("content", "").strip()
            if content and len(content) >= 4 and not any(re.search(pat, content.lower(), re.I) for pat in _CHALLENGE_PATTERNS):
                return True, content
    return True, None


def _extract_keywords(text: str) -> List[str]:
    return [w.lower() for w in re.findall(r'\b[A-Za-z0-9_-]+\b', text)
            if (w.lower() not in _STOPWORDS_SET or (w.isupper() and len(w) == 1)) and (len(w) >= 2 or w.isalnum())]


_COMP_PATTERNS = [
    re.compile(r'\b(?:how\s+(?:did|does|do)\s+([a-zA-Z0-9_\s.\'-]+?)\s+(?:differ\s+from|compare\s+(?:to|with)?)\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
    re.compile(r'\b(?:compare\s+([a-zA-Z0-9_\s.\'-]+?)\s+(?:and|with|to)\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
    re.compile(r'\b(?:difference\s+between\s+([a-zA-Z0-9_\s.\'-]+?)\s+and\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
    re.compile(r'\b(?:what\s+separates\s+([a-zA-Z0-9_\s.\'-]+?)\s+from\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
    re.compile(r'\b(?:where\s+do\s+([a-zA-Z0-9_\s.\'-]+?)\s+and\s+([a-zA-Z0-9_\s.\'-]+?)\s+disagree)\b', re.I),
    re.compile(r'\b([a-zA-Z0-9_\s.\'-]+?)\s+(?:vs\.?|versus)\s+([a-zA-Z0-9_\s.\'-]+)\b', re.I),
]

_COMPOUND_PATTERNS = [
    re.compile(r'^(?:what|where|when|who|how|which|why)\b.*?\s+and\s+(?:what|where|when|who|how|which|why)\b.*$', re.I),
    re.compile(r'\b(?:what\s+(?:are|is|did)\s+(.+?)\s+and\s+(?:what|where|when|who|how|which|why|rated|operating|maximum|minimum|test|testing|evidence|verification)?\s*(.+))\b', re.I),
]

_CONNECT_PATTERNS = [
    re.compile(r'\b(?:how\s+(?:are|is)\s+(?:the\s+events\s+involving\s+)?([a-zA-Z0-9_\s.\'-]+?)\s+(?:connected\s+to|related\s+to|linked\s+to)\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
    re.compile(r'\b(?:what\s+(?:is\s+the\s+connection\s+between|connects)\s+([a-zA-Z0-9_\s.\'-]+?)\s+and\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
    re.compile(r'\b(?:how\s+are\s+([a-zA-Z0-9_\s.\'-]+?)\s+and\s+([a-zA-Z0-9_\s.\'-]+?)\s+(?:connected|related|linked))\b', re.I),
    re.compile(r'\b(?:what\s+is\s+the\s+relationship\s+between\s+([a-zA-Z0-9_\s.\'-]+?)\s+and\s+([a-zA-Z0-9_\s.\'-]+))\b', re.I),
]


def extract_answer_facets(query: str, plan: Optional[QueryPlan] = None) -> AnswerFacetSet:
    clean_q = (query or "").strip().rstrip("?.!")
    for pat in _COMP_PATTERNS:
        m = pat.search(clean_q)
        if m:
            ta, tb = m.group(1).strip(), m.group(2).strip()
            facets = [
                AnswerFacet(facetId="facet_0", facetType="option_a", description=f"Evidence establishing {ta}",
                            informationNeed=InformationNeed.DEFINITION, targetEntity=ta, requiredKeywords=_extract_keywords(ta), searchQuery=ta),
                AnswerFacet(facetId="facet_1", facetType="option_b", description=f"Evidence establishing {tb}",
                            informationNeed=InformationNeed.DEFINITION, targetEntity=tb, requiredKeywords=_extract_keywords(tb), searchQuery=tb),
            ]
            return AnswerFacetSet(facets=facets, isComparison=True, bridgeEntities=[ta, tb])

    for pat in _COMPOUND_PATTERNS:
        m = pat.search(clean_q)
        if m:
            parts = re.split(r'\s+and\s+', clean_q, maxsplit=1, flags=re.I)
            if len(parts) == 2:
                p1, p2 = parts[0].strip(), parts[1].strip()
                kw1, kw2 = _extract_keywords(p1), _extract_keywords(p2)
                if kw1 and kw2:
                    anchors = extract_lexical_anchors(clean_q)
                    anchor_str = " ".join(anchors) if anchors else ""
                    sq1 = f"{p1} {anchor_str}".strip() if anchor_str and not any(a.lower() in p1.lower() for a in anchors) else p1
                    sq2 = f"{p2} {anchor_str}".strip() if anchor_str and not any(a.lower() in p2.lower() for a in anchors) else p2
                    facets = [
                        AnswerFacet(facetId="facet_0", facetType="facet_a", description=f"Evidence establishing {p1}",
                                    informationNeed=InformationNeed.DEFINITION, targetEntity=p1, requiredKeywords=kw1, searchQuery=sq1),
                        AnswerFacet(facetId="facet_1", facetType="facet_b", description=f"Evidence establishing {p2}",
                                    informationNeed=InformationNeed.DEFINITION, targetEntity=p2, requiredKeywords=kw2, searchQuery=sq2),
                    ]
                    return AnswerFacetSet(facets=facets, isCompound=True, bridgeEntities=[p1, p2])

    for pat in _CONNECT_PATTERNS:
        m = pat.search(clean_q)
        if m:
            ep1, ep2 = m.group(1).strip(), m.group(2).strip()
            facets = [
                AnswerFacet(facetId="facet_0", facetType="endpoint_a", description=f"Evidence establishing {ep1}",
                            informationNeed=InformationNeed.DEFINITION, targetEntity=ep1, requiredKeywords=_extract_keywords(ep1), searchQuery=ep1),
                AnswerFacet(facetId="facet_1", facetType="endpoint_b", description=f"Evidence establishing {ep2}",
                            informationNeed=InformationNeed.DEFINITION, targetEntity=ep2, requiredKeywords=_extract_keywords(ep2), searchQuery=ep2),
            ]
            return AnswerFacetSet(facets=facets, isMultiHop=True, bridgeEntities=[ep1, ep2])

    facet = AnswerFacet(
        facetId="facet_direct", description=f"Requested information: {clean_q}",
        informationNeed=InformationNeed.DEFINITION, targetEntity=clean_q,
        requiredKeywords=_extract_keywords(clean_q), searchQuery=clean_q,
    )
    return AnswerFacetSet(facets=[facet], isCompound=False, isComparison=False, bridgeEntities=[])


def _make_fallback_plan(query: str) -> QueryPlan:
    clean = (query or "").strip()
    anchors = extract_lexical_anchors(clean)
    slot, _ = detect_question_slot(clean)
    is_prop, p_subj, p_prop, p_val = detect_proposition(clean)
    facets = extract_answer_facets(clean)

    search_qs = [clean] if clean else []
    if is_prop:
        clean_prop_q = clean
        if p_val:
            clean_prop_q = re.sub(re.escape(p_val), '', clean_prop_q, flags=re.I).strip()
        clean_prop_q = re.sub(r'^(?:does|is|did|was|were|are|can|should|could|would)\s+', '', clean_prop_q, flags=re.I).strip().rstrip("?.!")
        if clean_prop_q and clean_prop_q not in search_qs:
            search_qs.insert(0, clean_prop_q)
    elif anchors and " ".join(anchors) not in search_qs:
        search_qs.append(" ".join(anchors))

    ret_mode, ret_strat, task = "focused", "focused", "targeted"
    if facets.isComparison:
        task, ret_mode, ret_strat = "comparison", "comparative", "comparative"
        for f in facets.facets:
            if f.searchQuery and f.searchQuery not in search_qs:
                search_qs.append(f.searchQuery)
    elif facets.isCompound:
        task, ret_mode = "multi_part", "broad"
        for f in facets.facets:
            if f.searchQuery and f.searchQuery not in search_qs:
                search_qs.append(f.searchQuery)
    elif facets.isMultiHop:
        task, ret_mode, ret_strat = "multi_hop", "focused", "focused"
        if facets.facets and facets.facets[0].searchQuery and facets.facets[0].searchQuery not in search_qs:
            search_qs.append(facets.facets[0].searchQuery)

    return QueryPlan(
        task=task,
        standalone_query=clean,
        retrieval_mode=ret_mode,
        search_queries=search_qs,
        comparison_targets=facets.bridgeEntities if facets.isComparison else [],
        needs_clarification=False,
        clarification_question=None,
        facets=facets,
        source_scope="project",
        target=clean,
        operation="compare" if facets.isComparison else "lookup",
        retrieval_strategy=ret_strat,
        question_slot=slot,
        lexical_anchors=anchors,
        is_proposition=is_prop,
        proposition_subject=p_subj,
        proposition_property=p_prop,
        proposition_value=p_val,
    )


_ANAPHORA = re.compile(r"\b(?:he|she|it|its|they|them|their|theirs|him|his|her|hers|this|that|these|those|"
                       r"the\s+(?:same|former|latter|above|previous|other\s+one)|there|then|why\s+not)\b", re.I)
_LOOKUP_START = re.compile(r"^\s*(?:what|which|who|whom|where|when|how\s+(?:many|much|long|hot|cold|fast|big|high|often))\b", re.I)
_TAG = re.compile(r"\b[A-Z]{1,4}-?\d{1,4}[A-Z]?\b")
_PROPER = re.compile(r"(?<!^)(?<![.?!]\s)\b[A-Z][a-z]{2,}\b")


def is_simple_factual_lookup(query: str, conversation_context: Optional[List[Dict[str, Any]]], ready_doc_titles: List[str]) -> bool:
    q = (query or "").strip()
    if not q or conversation_context or len(q.split()) > 18 or q.count("?") > 1 or ";" in q:
        return False
    if not _LOOKUP_START.search(q) or _ANAPHORA.search(q):
        return False
    if re.search(r"\b(?:and|or|versus|vs\.?|compare|compared|difference|between|both|each|respectively)\b", q, re.I):
        return False
    facets = extract_answer_facets(q)
    if facets.isComparison or facets.isCompound or facets.isMultiHop or detect_proposition(q)[0]:
        return False
    if any(p.search(q) for p in _DOC_REFERENT_PATTERNS):
        return False
    from src.pipeline.answerability import assess_requested_attribute
    attribute_lookup = assess_requested_attribute(q, []).applicable
    if not attribute_lookup and re.match(r"^\s*(?:what|who)\s+(?:is|are|was|were)\s+(?:an?\s+|the\s+)?[\w\s.\-']{1,60}\??\s*$", q, re.I):
        return False
    return bool(_TAG.search(q) or _PROPER.search(q) or any(is_explicit_document_mention(q, t) for t in ready_doc_titles) or attribute_lookup)


def _try_deterministic_plan(query: str) -> Optional[QueryPlan]:
    if _is_social(query):
        return QueryPlan(task="social", standalone_query=_normalize_for_plan(query), retrieval_mode="focused", search_queries=[], source_scope="project", operation="lookup", retrieval_strategy="focused")
    if _is_product_help(query):
        return QueryPlan(task="product_help", standalone_query=_normalize_for_plan(query), retrieval_mode="focused", search_queries=[], source_scope="project", operation="explain", retrieval_strategy="focused")
    return None


async def _call_planner_gemini(api_key: str, model: str, system_prompt: str, user_prompt: str, timeout: float = 8.0) -> Optional[str]:
    from src.pipeline.llm import llm_runtime
    deadline = PLANNER_TIMEOUT_SEC if PLANNER_TIMEOUT_SEC > 0 else timeout
    try:
        return await asyncio.wait_for(llm_runtime.generate_structured(user_prompt, system_prompt), timeout=deadline)
    except asyncio.TimeoutError:
        logger.warning("[planner] %s planner exceeded %.1fs deadline; using fallback plan", llm_runtime.provider, deadline)
        return None
    except Exception as exc:
        logger.warning("[planner] %s planner call failed: %s", llm_runtime.provider, exc)
        return None


_DOC_REFERENT_PATTERNS = [
    re.compile(r'\b(?:this|the|that|uploaded)\s+(?:document|pdf|file|notes|doc|guide|manual|paper|specification|spec)\b', re.I),
    re.compile(r'\b(?:its|the)\s+contents\b', re.I),
    re.compile(r'\bwhat(?:\'?s|\s+is)\s+in\s+it\b', re.I),
    re.compile(r'\bwhat\s+does\s+(?:it|this|the|that)\s+(?:document|file|pdf|doc)?\s*contain\b', re.I),
    re.compile(r'\bsummarize\s+(?:it|this|the\s+document|the\s+file|this\s+file|this\s+document)\b', re.I),
]

_DOCUMENT_OVERVIEW_PATTERNS = [
    re.compile(r'\bwhat\s+(?:main\s+|key\s+)?(?:topics|subjects|themes|areas|chapters|sections|parts)\b.{0,60}\b(?:cover|covers|covered|discuss|discussed|include|included|contain|contained|address|addressed|in)\b', re.I),
    re.compile(r'\b(?:main|key|major)\s+(?:topics|themes|points|ideas|sections|chapters)\b', re.I),
    re.compile(r'\b(?:give\s+(?:me\s+)?|provide\s+)?an?\s+overview\s+of\b|\boverview\s+of\s+(?:the\s+)?[\w.\-]+', re.I),
    re.compile(r'\bwhat\s+(?:is|\'s)\s+[\w.\-\s]{1,60}?\b(?:document|file|pdf|book|paper|\.pdf)\s+about\b|\bwhat\s+is\s+[\w.\-]+\.pdf\s+about\b', re.I),
    re.compile(r'\bwhat\s+does\s+[\w.\-\s]{1,60}?\s+(?:cover|discuss)\b', re.I),
    re.compile(r'\boutline\s+(?:of\s+)?(?:the\s+)?[\w.\-]+', re.I),
]

_PROCEDURE_PATTERNS = [
    re.compile(r'\b(?:what\s+(?:do\s+i|should\s+i|to)\s+do\s+after|what\s+happens\s+(?:after|next)|what\s+comes\s+(?:after|before)|what\s+are\s+the\s+steps|how\s+do\s+i\s+set\s+(?:it\s+)?up|how\s+to\s+install|setup\s+steps|procedure)\b', re.I),
]

_SECTION_PATTERNS = [
    re.compile(r'\b(?:what\s+does|what\s+is\s+in)\s+([a-zA-Z0-9_\s-]{3,30}?)\s+(?:section|explain\s+there|say\s+there|discuss\s+there|explain|say)\b', re.I),
    re.compile(r'\b(?:summarize|explain)\s+(?:the\s+)?([a-zA-Z0-9_\s-]{3,30}?)\s+section\b', re.I),
]

_EXTRACT_PATTERNS = [
    re.compile(r'\bwhat\s+(?:libraries|lib|components|sensors|pins|parameters|tools)\s+(?:does\s+it\s+need|are\s+needed|are\s+required|are\s+used|do\s+i\s+need)\b', re.I),
    re.compile(r'\bwhich\s+(?:lib|library|libraries|sensor|pin)\b', re.I),
]

_LOCATE_PATTERNS = [
    re.compile(r'\b(?:where\s+does\s+(?:it|the\s+document)\s+(?:mention|explain|discuss|show)|which\s+page\s+discusses|where\s+is\s+this\s+explained)\b', re.I),
]


def _find_prior_document(conversation_context: Optional[List[Dict[str, Any]]], ready_docs: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not conversation_context:
        return None
    for turn in reversed(conversation_context):
        content = (turn.get("content") or "").lower()
        for doc in ready_docs:
            fn = doc.get("filename", "").lower()
            base = os.path.splitext(fn)[0].lower()
            if (fn and fn in content) or (len(base) >= 5 and base in content):
                return doc
    return None


def is_explicit_document_mention(query: str, filename: str) -> bool:
    if not query or not filename:
        return False
    ql, fn = query.lower(), filename.lower().strip()
    if re.search(rf'(?<![\w.-]){re.escape(fn)}(?![\w-])', ql):
        return True
    base = os.path.splitext(fn)[0]
    if len(base) < 3:
        return False
    variants = {base, re.sub(r'[_-]+', ' ', base).strip()}
    return any(re.search(rf'(?<![\w.-]){re.escape(v)}(?![\w-])', ql) for v in variants if len(v) >= 3)


def strip_document_filename_references(text: str, doc_filenames: Optional[List[str]] = None) -> str:
    if not text:
        return ""
    clean = text
    if doc_filenames:
        for fn in doc_filenames:
            if fn and fn.lower() in clean.lower():
                clean = re.sub(rf'\b(?:in|from|frm|within|of|for|about)\s+(?:the\s+)?{re.escape(fn)}\b', '', clean, flags=re.I)
                clean = re.sub(rf'\b{re.escape(fn)}\b', '', clean, flags=re.I)
    clean = re.sub(r'\\b(?:in|from|frm|within|of|for|about)\s+(?:the\s+)?[A-Za-z0-9_\-.][A-Za-z0-9_\-.\s]{0,50}?\.(?:pdf|txt|md)\b', '', clean, flags=re.I)
    clean = re.sub(r'\b[A-Za-z0-9_\-.]+\.(?:pdf|txt|md)\b', '', clean, flags=re.I)
    clean = re.sub(r'\s+', ' ', clean).strip()
    return clean if len(clean) >= 2 else text


def _resolve_document(
    raw_query: str,
    ready_docs: List[Dict[str, Any]],
    conversation_context: Optional[List[Dict[str, Any]]],
    plan: QueryPlan,
) -> None:
    resolved_doc = None
    for doc in ready_docs:
        fn = doc.get("filename", "")
        base = os.path.splitext(fn)[0].lower()
        if (fn and fn.lower() in raw_query.lower()) or any(w in raw_query.lower() for w in re.findall(r'[a-zA-Z0-9]{4,}', base)):
            resolved_doc = doc
            break

    if not resolved_doc and plan.resolved_document_name:
        for doc in ready_docs:
            if doc.get("filename", "").lower() == plan.resolved_document_name.lower():
                resolved_doc = doc
                break

    if not resolved_doc and any(p.search(raw_query) for p in _DOC_REFERENT_PATTERNS):
        if len(ready_docs) == 1:
            resolved_doc = ready_docs[0]
            plan.source_scope = "single_document"
        elif len(ready_docs) > 1:
            prior_doc = _find_prior_document(conversation_context, ready_docs)
            if prior_doc:
                resolved_doc = prior_doc
                plan.source_scope = "previous_grounded_scope"
            else:
                plan.needs_clarification = True
                plan.clarification_question = f"Which document are you referring to? (Available: {', '.join(d.get('filename', '') for d in ready_docs[:4])})"

    if not resolved_doc and conversation_context:
        prior_doc = _find_prior_document(conversation_context, ready_docs)
        if prior_doc:
            resolved_doc = prior_doc
        elif len(ready_docs) == 1 and plan.source_scope in ("single_document", "document_section", "previous_grounded_scope"):
            resolved_doc = ready_docs[0]

    if resolved_doc:
        plan.resolved_document_name = resolved_doc.get("filename")
        plan.resolved_document_id = resolved_doc.get("id")
        plan.document_scope_explicit = bool(resolved_doc.get("id")) and is_explicit_document_mention(raw_query, resolved_doc.get("filename", ""))


def _refine_plan_intent(plan: QueryPlan, raw_query: str, ready_docs: List[Dict[str, Any]]) -> None:
    """Declarative intent mapping rules."""
    clean_q = raw_query.lower()
    overview_keys = (
        "what does it contain", "what does the uploaded doc explain", "what does the uploaded document contain",
        "what does this document contain", "what does the document contain", "what's in it", "what is in it",
        "what r its contents", "what are its contents", "its contents", "contents of"
    )
    summary_keys = ("summarize", "summary of the document", "summarize this file", "summarize it", "summarize this")
    comp_keys = ("compare", "comparison", "how are the two", "how do the two", "difference between")

    if any(k in clean_q for k in overview_keys) or (plan.resolved_document_name and any(p.search(raw_query) for p in _DOCUMENT_OVERVIEW_PATTERNS)):
        plan.operation, plan.retrieval_strategy, plan.retrieval_mode, plan.task = "outline", "coverage", "broad", "overview"
        if not plan.resolved_document_name and len(ready_docs) == 1:
            plan.resolved_document_name = ready_docs[0].get("filename")
            plan.resolved_document_id = ready_docs[0].get("id")
            plan.source_scope = "single_document"
        if plan.resolved_document_name:
            plan.search_queries = [plan.resolved_document_name]
    elif any(k in clean_q for k in summary_keys):
        plan.operation, plan.retrieval_strategy, plan.retrieval_mode, plan.task = "summarize", "coverage", "broad", "overview"
        if not plan.resolved_document_name and len(ready_docs) == 1:
            plan.resolved_document_name = ready_docs[0].get("filename")
            plan.resolved_document_id = ready_docs[0].get("id")
            plan.source_scope = "single_document"
        if plan.resolved_document_name:
            plan.search_queries = [plan.resolved_document_name]
    elif any(k in clean_q for k in comp_keys):
        plan.operation, plan.retrieval_strategy, plan.retrieval_mode, plan.task = "compare", "comparative", "comparative", "comparison"
    elif any(p.search(raw_query) for p in _PROCEDURE_PATTERNS):
        plan.operation, plan.retrieval_strategy = "procedure", "procedural"
        if "after" in clean_q:
            plan.search_queries = [plan.standalone_query or raw_query, "procedure steps following installation deployment"]
    elif any(p.search(raw_query) for p in _EXTRACT_PATTERNS):
        plan.operation = "extract"
    elif any(p.search(raw_query) for p in _LOCATE_PATTERNS):
        plan.operation = "locate"

    for sec_pat in _SECTION_PATTERNS:
        sec_m = sec_pat.search(raw_query)
        if sec_m:
            sec_name = re.sub(r'^(?:the|this|that)\s+', '', sec_m.group(1).strip(), flags=re.I).strip()
            if len(sec_name) >= 3:
                plan.source_scope, plan.retrieval_strategy, plan.target = "document_section", "section", sec_name
                plan.search_queries = [sec_name]
                if plan.resolved_document_name:
                    plan.search_queries.append(f"{plan.resolved_document_name} {sec_name}")
                break


def _structure_plan_evidence(plan: QueryPlan, raw_query: str) -> None:
    anchors = extract_lexical_anchors(raw_query)
    slot, _ = detect_question_slot(raw_query)
    is_prop, p_subj, p_prop, p_val = detect_proposition(raw_query)

    plan.lexical_anchors = anchors
    if plan.question_slot == "general":
        plan.question_slot = slot
    plan.is_proposition = is_prop
    plan.proposition_subject = p_subj
    plan.proposition_property = p_prop
    plan.proposition_value = p_val

    if plan.task not in ("social", "product_help"):
        ordered_searches: List[str] = []
        if is_prop and p_subj:
            if slot == "location":
                prop_q = f"{p_subj} address residence live located street"
            elif slot == "numeric" or any(k in raw_query.lower() for k in ["volt", "pressure", "port", "temp", "rate", "charge"]):
                prop_q = f"{p_subj} specification parameter rating value"
            elif slot == "temporal" or any(k in raw_query.lower() for k in ["when", "year", "date"]):
                prop_q = f"{p_subj} date year time timeline"
            else:
                prop_q = f"{p_subj} {p_prop or ''}".strip()
            ordered_searches.append(prop_q)
            if raw_query not in ordered_searches:
                ordered_searches.append(raw_query)
        else:
            primary_q = plan.search_queries[0] if plan.search_queries else (plan.standalone_query or raw_query)
            ordered_searches.append(primary_q)
            if raw_query not in ordered_searches:
                ordered_searches.append(raw_query)
            for sq in (plan.search_queries or []):
                if sq and sq not in ordered_searches:
                    ordered_searches.append(sq)

        if anchors:
            anchor_q = " ".join(anchors)
            if anchor_q not in ordered_searches and len(ordered_searches) < 4:
                ordered_searches.append(anchor_q)
        plan.search_queries = ordered_searches[:4]
    elif not plan.search_queries and plan.task not in ("social", "product_help"):
        plan.search_queries = [plan.standalone_query]

    if plan.task not in ("social", "product_help"):
        plan.facets = extract_answer_facets(plan.standalone_query or raw_query, plan)
        if plan.facets.isComparison:
            plan.task, plan.retrieval_mode, plan.retrieval_strategy = "comparison", "comparative", "comparative"
            plan.comparison_targets = plan.facets.bridgeEntities
            for f in plan.facets.facets:
                if f.searchQuery and f.searchQuery not in plan.search_queries:
                    plan.search_queries.append(f.searchQuery)
        elif plan.facets.isCompound:
            plan.task, plan.retrieval_mode = "multi_part", "broad"
            for f in plan.facets.facets:
                if f.searchQuery and f.searchQuery not in plan.search_queries:
                    plan.search_queries.append(f.searchQuery)
        elif plan.facets.isMultiHop:
            plan.task, plan.retrieval_mode, plan.retrieval_strategy = "multi_hop", "focused", "focused"
            if plan.facets.facets and plan.facets.facets[0].searchQuery and plan.facets.facets[0].searchQuery not in plan.search_queries:
                plan.search_queries.append(plan.facets.facets[0].searchQuery)


async def understand_query(
    query: str,
    conversation_context: Optional[List[Dict[str, Any]]] = None,
    project_context: Optional[Dict[str, Any]] = None,
    deterministic_intent: Optional[str] = None,
) -> QueryPlan:
    raw_query = (query or "").strip()
    if not raw_query:
        return _make_fallback_plan(raw_query)

    fast = _try_deterministic_plan(raw_query)
    if fast is not None:
        logger.info("[planner] Fast path: task=%s query='%s'", fast.task, raw_query[:60])
        return fast

    if deterministic_intent == "unsupported_query":
        logger.info("[planner] Deterministic unsupported-query route; using fallback plan")
        return _make_fallback_plan(raw_query)

    ready_docs: List[Dict[str, Any]] = []
    ready_doc_titles: List[str] = []
    project_name = None
    if project_context and isinstance(project_context, dict):
        project_name = project_context.get("projectName")
        ready_docs = project_context.get("readyDocs") or []
        if not ready_docs:
            raw_titles = project_context.get("readyDocTitles") or project_context.get("filenames") or []
            ready_docs = [{"id": None, "filename": str(t)} for t in raw_titles[:8]]
        ready_doc_titles = [d.get("filename", "") for d in ready_docs if d.get("filename")]

    from src.pipeline.llm import llm_runtime
    in_cooldown = llm_runtime._cooldown_until > time.monotonic()
    simple_lookup = is_simple_factual_lookup(raw_query, conversation_context, ready_doc_titles)

    raw_json = None
    if llm_runtime.is_configured() and not in_cooldown and not simple_lookup:
        user_prompt = _build_planner_prompt(raw_query, conversation_context, project_name, ready_doc_titles)
        try:
            raw_json = await _call_planner_gemini(llm_runtime.api_key, llm_runtime.model, _PLANNER_SYSTEM, user_prompt)
        except Exception as planner_exc:
            logger.warning("[planner] Unexpected planner exception: %s, using fallback", planner_exc)
            raw_json = None

    plan = None
    if raw_json:
        try:
            plan = QueryPlan(**json.loads(raw_json))
        except Exception as exc:
            logger.warning("[planner] Plan parse/validation failed (%s), fallback", exc)
            plan = None

    if plan is None:
        plan = _make_fallback_plan(raw_query)
    plan.planner_source = "deterministic_fast_path" if simple_lookup else ("llm" if raw_json else "fallback")

    if plan.standalone_query:
        plan.standalone_query = strip_document_filename_references(plan.standalone_query, ready_doc_titles)
        clean_sa = re.sub(r'\s+(?:in|from|within)\s+(?:the\s+)?[A-Za-z0-9_\s-]+\.(?:pdf|txt|md)\s*$', '', plan.standalone_query, flags=re.I).strip()
        if clean_sa and len(clean_sa) >= 3:
            plan.standalone_query = clean_sa
    if not plan.standalone_query:
        plan.standalone_query = raw_query

    if plan.search_queries:
        cleaned_sqs = []
        for sq in plan.search_queries:
            csq = strip_document_filename_references(sq, ready_doc_titles)
            if csq and csq not in cleaned_sqs:
                cleaned_sqs.append(csq)
        if cleaned_sqs:
            plan.search_queries = cleaned_sqs

    _resolve_document(raw_query, ready_docs, conversation_context, plan)
    _refine_plan_intent(plan, raw_query, ready_docs)
    _structure_plan_evidence(plan, raw_query)

    logger.info("[planner] task=%s mode=%s strat=%s op=%s slot=%s queries=%d doc=%s clarify=%s facets=%d",
                plan.task, plan.retrieval_mode, plan.retrieval_strategy, plan.operation,
                plan.question_slot, len(plan.search_queries), plan.resolved_document_name, plan.needs_clarification,
                len(plan.facets.facets) if plan.facets else 0)
    return plan


def build_telemetry(
    plan: QueryPlan,
    original_query: str,
    first_pass_candidate_count: int = 0,
    first_pass_sufficient: bool = False,
    fallback_used: bool = False,
    final_candidate_count: int = 0,
    final_sufficient: bool = False,
) -> Dict[str, Any]:
    return {
        "originalQuery": original_query,
        "task": plan.task,
        "standaloneQuery": plan.standalone_query,
        "retrievalMode": plan.retrieval_mode,
        "searchQueryCount": len(plan.search_queries),
        "fallbackUsed": fallback_used,
        "firstPassCandidateCount": first_pass_candidate_count,
        "firstPassSufficiency": first_pass_sufficient,
        "finalCandidateCount": final_candidate_count,
        "finalSufficiency": final_sufficient,
    }
