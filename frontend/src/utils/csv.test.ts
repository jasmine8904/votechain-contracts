// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { describe, expect, it } from 'vitest';
import type { VoteRecord } from '../types';
import { generateCsv } from './csv';

function parseCsv(input: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      record.push(field);
      field = '';
    } else if (character === '\r' && input[index + 1] === '\n') {
      record.push(field);
      records.push(record);
      record = [];
      field = '';
      index += 1;
    } else {
      field += character;
    }
  }

  if (quoted) {
    throw new Error('Unterminated quoted CSV field');
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

function voteRecord(overrides: Partial<VoteRecord> = {}): VoteRecord {
  return {
    address: 'GABC',
    type: 'For',
    weight: 10,
    votedAt: '2026-01-01T12:00:00Z',
    ...overrides,
  };
}

function expectConsistentColumnCounts(csv: string): void {
  const records = parseCsv(csv);
  expect(records.length).toBeGreaterThan(1);
  expect(records.every((record) => record.length === records[0].length)).toBe(true);
}

describe('generateCsv', () => {
  it('quotes fields containing commas', () => {
    const csv = generateCsv([voteRecord({ address: 'GABC,DEF' })]);

    expect(csv).toBe(
      'Address,Vote Type,Weight,Voted At\r\n"GABC,DEF",For,10,2026-01-01T12:00:00Z',
    );
    expectConsistentColumnCounts(csv);
  });

  it('doubles embedded double quotes in quoted fields', () => {
    const csv = generateCsv([voteRecord({ address: 'G"ABC' })]);

    expect(csv).toBe(
      'Address,Vote Type,Weight,Voted At\r\n"G""ABC",For,10,2026-01-01T12:00:00Z',
    );
    expectConsistentColumnCounts(csv);
  });

  it('quotes fields containing newline characters and preserves them', () => {
    const csv = generateCsv([voteRecord({ votedAt: '2026-01-01\n12:00:00Z' })]);

    expect(csv).toBe(
      'Address,Vote Type,Weight,Voted At\r\nGABC,For,10,"2026-01-01\n12:00:00Z"',
    );
    expect(parseCsv(csv)[1][3]).toBe('2026-01-01\n12:00:00Z');
    expectConsistentColumnCounts(csv);
  });

  it('uses CRLF record endings and quotes fields containing CRLF', () => {
    const csv = generateCsv([
      voteRecord(),
      voteRecord({ address: 'GDEF', votedAt: '2026-01-01\r\n12:00:00Z' }),
    ]);

    expect(csv).toBe(
      'Address,Vote Type,Weight,Voted At\r\n' +
        'GABC,For,10,2026-01-01T12:00:00Z\r\n' +
        'GDEF,For,10,"2026-01-01\r\n12:00:00Z"',
    );
    expect(parseCsv(csv)[2][3]).toBe('2026-01-01\r\n12:00:00Z');
    expectConsistentColumnCounts(csv);
  });
});
