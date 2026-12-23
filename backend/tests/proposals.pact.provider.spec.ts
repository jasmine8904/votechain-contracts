import path from 'path';
import fs from 'fs';
import { Verifier } from '@pact-foundation/pact';
import request from 'supertest';
import { app } from '../src/app';

const PACT_DIR = path.resolve(__dirname, '../../sdk/pacts');
const PACT_FILE = path.join(PACT_DIR, 'votechain-sdk-votechain-backend.json');

describe('Pact provider verification: votechain-backend', () => {
  let server: ReturnType<typeof app.listen>;
  let baseUrl: string;

  beforeAll(async () => {
    server = app.listen(0);
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to determine test server address');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('verifies the SDK consumer contract against the backend', async () => {
    if (!fs.existsSync(PACT_FILE)) {
      throw new Error(
        `Consumer pact file not found at ${PACT_FILE}. ` +
          'Run the SDK pact consumer tests (sdk/src/__contract__/proposals.pact.spec.ts) first to generate it.'
      );
    }

    const verifier = new Verifier({
      provider: 'votechain-backend',
      providerBaseUrl: baseUrl,
      pactUrls: [PACT_FILE],
      logLevel: 'warn',
      stateHandlers: {
        'proposals exist': async () => {
          // Ensure the backend has at least one proposal available for GET /proposals.
          // The provider state is satisfied by seeding via the test harness if needed.
          const res = await request(app).get('/proposals');
          if (res.status !== 200 || !Array.isArray(res.body) || res.body.length === 0) {
            throw new Error(
              'Provider state "proposals exist" not satisfied: expected at least one proposal'
            );
          }
        },
        'a proposal with the given id exists': async (params?: Record<string, unknown>) => {
          const id = params?.id;
          if (id === undefined) {
            throw new Error('Provider state "a proposal with the given id exists" requires an id');
          }
          const res = await request(app).get(`/proposals/${id}`);
          if (res.status !== 200) {
            throw new Error(
              `Provider state "a proposal with the given id exists" not satisfied: GET /proposals/${id} returned ${res.status}`
            );
          }
        },
      },
    });

    await verifier.verifyProvider();
  }, 60000);
});