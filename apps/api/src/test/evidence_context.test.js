"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const evidence_context_1 = require("../services/evidence-context");
// Stabilization Phase 02 (F8): NLI source context is built only from stored provenance.
function runEvidenceContextTests() {
    console.log('=== Running Evidence Context (NLI subject resolution) Tests ===');
    node_assert_1.default.strictEqual((0, evidence_context_1.buildEvidenceContext)({ filename: 'dht11_datasheet.pdf' }), 'Source document: dht11 datasheet.');
    node_assert_1.default.strictEqual((0, evidence_context_1.buildEvidenceContext)(JSON.stringify({ filename: 'pump_p101a_specs.pdf', heading: 'Ratings' })), 'Source document: pump p101a specs. Section: Ratings.');
    node_assert_1.default.strictEqual((0, evidence_context_1.buildEvidenceContext)({ filename: 'stud.pdf', precedingText: 'Dr. Watson returned from Afghanistan.' }, 'Chapter I'), 'Source document: stud. Section: Chapter I. Preceding text: Dr. Watson returned from Afghanistan.');
    // No provenance -> no invented context
    node_assert_1.default.strictEqual((0, evidence_context_1.buildEvidenceContext)({}), undefined);
    node_assert_1.default.strictEqual((0, evidence_context_1.buildEvidenceContext)('not json'), undefined);
    node_assert_1.default.strictEqual((0, evidence_context_1.buildEvidenceContext)(null), undefined);
    console.log('[OK] buildEvidenceContext uses only stored title/heading/preceding text');
}
runEvidenceContextTests();
