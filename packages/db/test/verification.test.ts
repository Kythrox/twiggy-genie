import { describe, expect, it } from 'vitest';
import { importDataset, prisma, runVerification, verifyJsonCsvCrossFile } from '../src/index.ts';

describe('dataset verification', () => {
  it('passes every database check against the imported dataset', async () => {
    await importDataset();
    const report = await runVerification({ client: prisma });

    const failed = report.checks.filter((check) => !check.pass);
    // Print the failure names in the assertion message so a regression is obvious.
    expect(failed.map((check) => `${check.name}: ${check.actual}`)).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.checks.length).toBeGreaterThanOrEqual(20);
  });

  it('verifies JSON against CSV separately from the database', () => {
    const report = verifyJsonCsvCrossFile();
    expect(report.checks.map((check) => check.name)).toEqual([
      'restaurants.csv row count',
      'dishes.csv row count',
      'JSON vs CSV restaurant value differences',
      'JSON vs CSV dish value differences',
    ]);
    expect(report.passed).toBe(true);
  });

  it('fails when the database disagrees with the dataset', async () => {
    // Temporarily rename a city; restore afterwards so other tests are unaffected.
    await prisma.restaurant.update({ where: { id: 'R001' }, data: { city: 'Atlantis' } });
    try {
      const report = await runVerification({ client: prisma });
      expect(report.passed).toBe(false);
      expect(report.checks.find((check) => check.name === 'city distribution')?.pass).toBe(false);
    } finally {
      await prisma.restaurant.update({ where: { id: 'R001' }, data: { city: 'Bengaluru' } });
    }
  });
});
