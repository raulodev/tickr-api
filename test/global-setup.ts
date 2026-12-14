import { execSync } from 'node:child_process';
import { TEST_DATABASE_URL } from './test-env.js';

export default function setup() {
  // Safety: these tests delete data, so they must never point to the development database
  if (!TEST_DATABASE_URL.includes('test')) {
    throw new Error(
      'DATABASE_URL_TEST must point to a test database',
    );
  }
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  });
}
