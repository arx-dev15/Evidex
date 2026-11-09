"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const generation_events_1 = require("../services/generation-events");
async function runStreamingEventsTests() {
    console.log('=== Running M3 Streaming Events Unit & Invariant Tests ===');
    const genId = 'gen_test_stream_123';
    // 1. Publish sequence of answer.delta events
    const deltas = [
        { delta: 'Campus ', sequence: 1 },
        { delta: 'Monitor ', sequence: 2 },
        { delta: 'is ', sequence: 3 },
        { delta: 'designed ', sequence: 4 },
        { delta: 'for campus safety.', sequence: 5 },
    ];
    generation_events_1.generationEvents.publish(genId, 'generation.started', { generationId: genId });
    generation_events_1.generationEvents.publish(genId, 'answer.started', { generationId: genId });
    for (const d of deltas) {
        generation_events_1.generationEvents.publish(genId, 'answer.delta', { ...d, generationId: genId });
    }
    generation_events_1.generationEvents.publish(genId, 'answer.completed', {
        generationId: genId,
        answer: 'Campus Monitor is designed for campus safety.',
    });
    // 2. Validate event history ordering and contents
    const history = generation_events_1.generationEvents.history(genId);
    node_assert_1.default.strictEqual(history.length, 8, 'History should contain started, answer.started, 5 deltas, and answer.completed');
    node_assert_1.default.strictEqual(history[0].event, 'generation.started');
    node_assert_1.default.strictEqual(history[1].event, 'answer.started');
    let accumulated = '';
    for (let i = 0; i < 5; i++) {
        const deltaEvt = history[2 + i];
        node_assert_1.default.strictEqual(deltaEvt.event, 'answer.delta');
        const data = deltaEvt.data;
        node_assert_1.default.strictEqual(data.sequence, i + 1, `Delta sequence should be ${i + 1}`);
        accumulated += data.delta;
    }
    node_assert_1.default.strictEqual(accumulated, 'Campus Monitor is designed for campus safety.');
    // 3. Test Subscription Forwarding
    const subGenId = 'gen_test_sub_456';
    const received = [];
    const unsubscribe = generation_events_1.generationEvents.subscribe(subGenId, (evt) => {
        received.push(evt);
    });
    generation_events_1.generationEvents.publish(subGenId, 'answer.started', { generationId: subGenId });
    generation_events_1.generationEvents.publish(subGenId, 'answer.delta', { delta: 'Hello ', sequence: 1 });
    generation_events_1.generationEvents.publish(subGenId, 'answer.delta', { delta: 'World', sequence: 2 });
    generation_events_1.generationEvents.publish(subGenId, 'generation.completed', { generationId: subGenId, answer: 'Hello World' });
    node_assert_1.default.strictEqual(received.length, 4, 'Subscriber should have received 4 events');
    node_assert_1.default.strictEqual(received[1].event, 'answer.delta');
    node_assert_1.default.strictEqual(received[1].data.delta, 'Hello ');
    node_assert_1.default.strictEqual(received[2].data.delta, 'World');
    unsubscribe();
    // 4. Test Cancellation Handling
    const cancelGenId = 'gen_test_cancel_789';
    generation_events_1.generationEvents.publish(cancelGenId, 'generation.started', { generationId: cancelGenId });
    generation_events_1.generationEvents.markCancelled(cancelGenId);
    const isCancelled = await generation_events_1.generationEvents.isCancelled(cancelGenId);
    node_assert_1.default.strictEqual(isCancelled, true, 'Generation should be marked as cancelled');
    console.log('=== All M3 Streaming Events Tests Passed Successfully! ===');
}
runStreamingEventsTests().catch((err) => {
    console.error('Test suite failed:', err);
    process.exit(1);
});
