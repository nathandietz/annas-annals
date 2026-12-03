const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, formatCsv, titleAuthorIdentity } = require('../assets/js/csv.js');
test('CSV round trips quotes, commas, Unicode, and multiline fields', () => {
  const rows = [['title', 'notes'], ['A, B', 'He said "hello"\nnext line'], ['മലയാളം', '']];
  assert.deepEqual(parseCsv(formatCsv(rows)), rows);
});
test('CSV rejects malformed quoting', () => { assert.throws(() => parseCsv('title\n"unterminated')); assert.throws(() => parseCsv('"x"oops')); });
test('CSV export neutralizes formula-leading cells but keeps negative numbers', () => {
  const line = formatCsv([['=1+1', '+cmd', '-2+3', '@SUM(A1)', '-12.5', 'safe']]).trim();
  assert.equal(line, "'=1+1,'+cmd,'-2+3,'@SUM(A1),-12.5,safe");
});
test('CSV export neutralizes leading tab and carriage return', () => {
  const line = formatCsv([['\t=1', '\r=2']]).trimEnd();
  assert.equal(line, "'\t=1,\"'\r=2\"");
});
test('title and author identities collapse whitespace and case', () => {
  const left = titleAuthorIdentity({ title: '  The   Hobbit ', author: 'J.  R. R.  Tolkien' });
  assert.equal(left, titleAuthorIdentity({ title: 'the hobbit', author: 'j. r. r. tolkien' }));
  assert.notEqual(titleAuthorIdentity({ title: 'The Hobbit', author: '' }), left);
});
