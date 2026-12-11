// tests/prompts.test.js
import assert from 'node:assert/strict';
import { getSystemPrompt, isCustomerOptOut, INDUSTRY_MODES } from '../prompts.js';

export function runPromptsTests() {
  console.log('🧪 Running Industry Prompts & Opt-Out Tests...');

  // Test 1: Travel Mode is generic and free of hardcoded company details
  const travelPrompt = INDUSTRY_MODES.travel;
  assert.ok(travelPrompt.includes('AI Travel Sales & Customer Relationship Consultant'), 'Must include generic travel consultant role');
  assert.ok(travelPrompt.includes('Business Knowledge Base'), 'Must defer company details to configured Business Knowledge Base');
  assert.ok(!/Mumbai|\+91|www\.|@/i.test(travelPrompt), 'Must NOT hardcode company contact details');

  // Test 2: System Prompt Assembly with Time Anchor & Knowledge Base
  const assembled = getSystemPrompt('travel', false, null, 'Test Business Knowledge');
  assert.ok(assembled.includes('[SYSTEM TIME ANCHOR: Today is exactly'), 'Must inject IST system clock anchor');
  assert.ok(assembled.includes('Asia/Kolkata') || assembled.includes('IST') || assembled.includes('2026'), 'Must reflect IST time anchor');
  assert.ok(assembled.includes('OFFICIAL BUSINESS KNOWLEDGE BASE'), 'Must embed knowledge base');
  assert.ok(assembled.includes('Test Business Knowledge'));

  // Test 3: Customer Opt-Out Detection
  const optOutInputs = [
    'stop',
    'STOP please',
    'Please unsubscribe me',
    'dont message me again',
    'don\'t message',
    'nahi chahiye',
    'band karo',
    'not interested'
  ];

  for (const input of optOutInputs) {
    assert.ok(isCustomerOptOut(input), `Should detect opt-out for: "${input}"`);
  }

  const normalInputs = [
    'I want to visit Kashmir in November',
    'What is the price of Kerala tour?',
    'Is breakfast included?',
    'How many days is Grand Europe tour?'
  ];

  for (const input of normalInputs) {
    assert.equal(isCustomerOptOut(input), false, `Should NOT detect opt-out for genuine inquiry: "${input}"`);
  }

  console.log('  ✓ Company-agnostic prompt templates verified');
  console.log('  ✓ IST system time anchor injection verified');
  console.log('  ✓ Customer opt-out keyword detection verified');
  console.log('✅ All prompt & opt-out tests passed!\n');
}
