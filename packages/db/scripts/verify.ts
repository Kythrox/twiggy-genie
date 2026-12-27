/**
 * Dataset verification CLI.
 *
 * Runs the database checks and the separate JSON/CSV cross-file check, prints every result,
 * and exits non-zero when anything fails.
 */
import '../src/env.ts';
import { prisma } from '../src/client.ts';
import { runVerification, verifyJsonCsvCrossFile, type CheckResult } from '../src/verification.ts';

function printSection(title: string, checks: CheckResult[]): boolean {
  console.log(`\n${title}`);
  console.log('-'.repeat(title.length));
  for (const result of checks) {
    const status = result.pass ? 'PASS' : 'FAIL';
    console.log(`[${status}] ${result.name}: expected ${result.expected}, actual ${result.actual}`);
    if (result.note) console.log(`        note: ${result.note}`);
  }
  const failed = checks.filter((result) => !result.pass).length;
  console.log(`${checks.length - failed}/${checks.length} passed`);
  return failed === 0;
}

try {
  const database = await runVerification({ client: prisma });
  const crossFile = verifyJsonCsvCrossFile();

  const dbOk = printSection('Database verification', database.checks);
  const fileOk = printSection('JSON vs CSV cross-file verification', crossFile.checks);

  console.log('');
  if (dbOk && fileOk) {
    console.log('VERIFICATION PASSED');
  } else {
    console.log('VERIFICATION FAILED');
    process.exitCode = 1;
  }
} catch (error) {
  console.error('Verification error:', (error as Error).message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
