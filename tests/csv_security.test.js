// tests/csv_security.test.js
import assert from 'node:assert/strict';
import { escapeCSVField } from '../csv.js';

export function runCsvSecurityTests() {
  console.log('🧪 Running CSV Security & Formula Injection Tests...');

  // Test 1: Normal values
  assert.equal(escapeCSVField('Kashmir Family Tour'), '"Kashmir Family Tour"');
  assert.equal(escapeCSVField(null), '""');
  assert.equal(escapeCSVField(undefined), '""');
  assert.equal(escapeCSVField('Say "Yes" please'), '"Say ""Yes"" please"');

  // Test 2: Indian language text (Hindi, Gujarati, Marathi)
  assert.equal(escapeCSVField('नमस्ते'), '"नमस्ते"');
  assert.equal(escapeCSVField('જય જિનેન્દ્ર'), '"જય જિનેન્દ્ર"');
  assert.equal(escapeCSVField('नमस्कार'), '"नमस्कार"');

  // Test 3: Formula injection prevention
  // Excel / Calc execute formulas starting with =, +, -, @, \t, \r
  const maliciousFormulas = [
    '=cmd|\'/C calc\'!A0',
    '+12345678',
    '-5+5',
    '@SUM(1,1)',
    '\tmalicious_tab',
    '\rmalicious_return'
  ];

  for (const formula of maliciousFormulas) {
    const escaped = escapeCSVField(formula);
    assert.ok(
      escaped.startsWith("\"'"),
      `Malicious formula "${formula}" should be prefixed with apostrophe inside quotes: ${escaped}`
    );
  }

  console.log('  ✓ Formula injection patterns (=, +, -, @, \\t, \\r) neutralized');
  console.log('  ✓ Indian-language text and quotes escaped correctly');
  console.log('✅ All CSV security tests passed!\n');
}
