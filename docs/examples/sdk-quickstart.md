# SDK Quick-Start Guide

This guide walks through a runnable end-to-end example that creates a proposal and casts a vote against testnet using the VoteChain SDK.

The full example script lives at [`sdk/examples/quickstart.ts`](../../sdk/examples/quickstart.ts) and is exercised in the SDK CI on every pull request.

## Prerequisites

- Node.js 18 or newer
- A testnet account with a small balance for transaction fees
- The testnet RPC endpoint and contract ID for the VoteChain deployment you want to use

## Install

```bash
npm install @votechain/sdk
```

If you are working inside this repository, install dependencies from the SDK package instead:

```bash
cd sdk
npm install
```

## Configure environment variables

The example reads three environment variables:

| Variable | Description |
| --- | --- |
| `RPC_URL` | Testnet RPC endpoint used by the client |
| `CONTRACT_ID` | Deployed VoteChain contract ID on testnet |
| `SECRET_KEY` | Secret key for the testnet account that signs the transactions |

Create a `.env` file (or export the variables in your shell) with values for your testnet deployment:

```bash
export RPC_URL="https://rpc.testnet.example.org"
export CONTRACT_ID="C..."
export SECRET_KEY="S..."
```

Do not commit real keys. Use a dedicated testnet account and keep secrets out of version control.

## The example script

Save the following as `quickstart.ts` (or use the checked-in copy at [`sdk/examples/quickstart.ts`](../../sdk/examples/quickstart.ts)):

```ts
import { VoteChainClient } from '@votechain/sdk';

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const contractId = process.env.CONTRACT_ID;
  const secretKey = process.env.SECRET_KEY;

  if (!rpcUrl || !contractId || !secretKey) {
    throw new Error('RPC_URL, CONTRACT_ID and SECRET_KEY must be set');
  }

  const client = new VoteChainClient({ rpcUrl, contractId, secretKey });
  await client.connect();

  // 1. Create a proposal
  const proposal = await client.createProposal({
    title: 'Quickstart proposal',
    description: 'Created by the SDK quickstart example',
    options: ['yes', 'no'],
  });
  console.log('created proposal', proposal.id);

  // 2. Cast a vote on the new proposal
  const tx = await client.castVote({ proposalId: proposal.id, choice: 'yes' });
  console.log('vote tx', tx.hash);

  // 3. Read the proposal back to confirm the vote was recorded
  const updated = await client.getProposal(proposal.id);
  console.log('proposal after vote', updated);

  await client.disconnect();
}

main().catch((err) => {
  console.error('quickstart failed', err);
  process.exit(1);
});
```

## Run the example

From the `sdk` directory, with the environment variables above set:

```bash
npx tsx examples/quickstart.ts
```

Or, if you copied the script into your own project:

```bash
npx tsx quickstart.ts
```

## Expected output

A successful run prints something similar to:

```text
created proposal 42
vote tx 0x8f3c...a1d2
proposal after vote {
  id: 42,
  title: 'Quickstart proposal',
  description: 'Created by the SDK quickstart example',
  options: [ 'yes', 'no' ],
  votes: { yes: 1, no: 0 },
  status: 'open'
}
```

The proposal ID and transaction hash will differ on each run.

## CI

The example is run as part of the SDK CI workflow against testnet, so regressions in the client API or the example script are caught automatically. See the SDK CI configuration for the exact job definition.

## Next steps

- Read proposals with `client.listProposals()`.
- Listen for events with `client.on('voteCast', (e) => console.log('vote', e))`.
- Wrap calls in `try`/`catch` and inspect `err.code`; retry network errors with backoff.