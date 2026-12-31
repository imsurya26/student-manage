const test = require('node:test');
const assert = require('node:assert/strict');
const {
  escapeCsvCell,
  rowsToCsv,
  calculateAttendanceSummary,
  computeGrade,
  calculateGpa,
  roundMoney,
  parsePositiveId,
} = require('../utils/sisHelpers');

test('escapeCsvCell neutralizes spreadsheet formulas', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('+123'), "'+123");
  assert.equal(escapeCsvCell('-cmd'), "'-cmd");
  assert.equal(escapeCsvCell('@evil'), "'@evil");
  assert.equal(escapeCsvCell('Hello, "World"'), '"Hello, ""World"""');
  assert.equal(escapeCsvCell('Normal'), 'Normal');
});

test('rowsToCsv produces valid CRLF output', () => {
  const csv = rowsToCsv(
    [{ key: 'name', label: 'Name' }, { key: 'note', label: 'Note' }],
    [{ name: 'Alice', note: '=1+1' }]
  );
  assert.equal(csv, "Name,Note\r\nAlice,'=1+1");
});

test('calculateAttendanceSummary respects late and excused rules', () => {
  const records = [
    { status: 'present' },
    { status: 'present' },
    { status: 'late' },
    { status: 'absent' },
    { status: 'excused' },
  ];
  const defaultRes = calculateAttendanceSummary(records, {
    percent: 75,
    lateCountsAsPresent: true,
    excusedExcluded: true,
  });
  assert.equal(defaultRes.countedTotal, 4);
  assert.equal(defaultRes.percentage, 75);
  assert.equal(defaultRes.belowThreshold, false);

  const strictRes = calculateAttendanceSummary(records, {
    percent: 75,
    lateCountsAsPresent: false,
    excusedExcluded: false,
  });
  assert.equal(strictRes.countedTotal, 5);
  assert.equal(strictRes.percentage, 40);
  assert.equal(strictRes.belowThreshold, true);

  const emptyRes = calculateAttendanceSummary([]);
  assert.equal(emptyRes.percentage, null);
  assert.equal(emptyRes.belowThreshold, false);
});

test('computeGrade and calculateGpa handle valid and missing subjects', () => {
  assert.deepEqual(computeGrade(92), { grade: 'O', points: 10, passed: true });
  assert.deepEqual(computeGrade(74), { grade: 'A', points: 8, passed: true });
  assert.deepEqual(computeGrade(35), { grade: 'F', points: 0, passed: false });
  assert.deepEqual(computeGrade(null), { grade: null, points: null, passed: null });

  const gpa = calculateGpa([
    { percentage: 92, credits: 4 }, // 10 * 4 = 40
    { percentage: 74, credits: 4 }, // 8 * 4 = 32
    { percentage: 85, credits: 2 }, // 9 * 2 = 18
  ]);
  assert.equal(gpa, 9);
  assert.equal(calculateGpa([]), null);
});

test('roundMoney avoids floating-point drift', () => {
  assert.equal(roundMoney(0.1 + 0.2), 0.3);
  assert.equal(roundMoney(45000 - 25000.15), 19999.85);
});

test('parsePositiveId strictly validates integer strings', () => {
  assert.equal(parsePositiveId('42'), 42);
  assert.equal(parsePositiveId('0'), null);
  assert.equal(parsePositiveId('-5'), null);
  assert.equal(parsePositiveId('12abc'), null);
  assert.equal(parsePositiveId(null), null);
});
