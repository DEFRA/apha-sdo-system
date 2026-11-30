import { testsByKey } from '#/server/routes/diagnostic-tests/qualifying-tests.js'

/**
 * The lab diagnostic tests store mocked so that every lab's latest
 * diagnostic tests are accepted, for tests that open Animal Health
 * Regulations journeys, which are held back until they are. Use as the
 * factory of a vi.mock:
 *
 *   vi.mock(
 *     '#/server/routes/diagnostic-tests/lab-diagnostic-tests.js',
 *     async (importOriginal) =>
 *       (await import('#/test-helpers/lab-diagnostic-tests.js'))
 *         .mockLabDiagnosticTestsAccepted(importOriginal)
 *   )
 *
 * Every function of the store is a vi.fn. With the submission history API
 * turned off, as in tests, getLabDiagnosticTestsRecord.mockResolvedValue(null)
 * makes a lab one that has never submitted its tests; with it turned on, a
 * record not accepted makes the gate ask the history (see
 * diagnostic-tests-gate.js).
 */
export const DEFINED_LAB_DIAGNOSTIC_TESTS = [
  { test: testsByKey.get('bhv-fat'), accreditation: 'Yes' }
]

export const ACCEPTED_LAB_DIAGNOSTIC_TESTS_RECORD = {
  referenceNumber: 'DT0-ACC-000',
  submittedAt: '2026-11-01T09:00:00.000Z',
  accepted: true,
  tests: { 'bhv-fat': 'Yes' }
}

export async function mockLabDiagnosticTestsAccepted(importOriginal) {
  const original = await importOriginal()

  return {
    ...original,
    getLabDiagnosticTestsRecord: vi.fn(
      async () => ACCEPTED_LAB_DIAGNOSTIC_TESTS_RECORD
    ),
    getLabDiagnosticTests: vi.fn(async () => DEFINED_LAB_DIAGNOSTIC_TESTS),
    getLabDetails: vi.fn(async () => null),
    recordLabDiagnosticTests: vi.fn(async () => {}),
    markLabDiagnosticTestsAccepted: vi.fn(async () => {})
  }
}
