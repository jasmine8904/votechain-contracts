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

import type { VoteRecord } from '../types';

function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function generateCsv(votes: VoteRecord[]) {
  const header = ['Address', 'Vote Type', 'Weight', 'Voted At'];
  const rows = votes.map(({ address, type, weight, votedAt }) => [address, type, weight.toString(), votedAt]);
  return [header, ...rows].map((row) => row.map(escapeCsvField).join(',')).join('\r\n');
}
