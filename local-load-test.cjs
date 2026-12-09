
const http = require('http');
const { createServer } = require('./preview.cjs');

async function runLocalLoadTest() {
  console.log('=== Starting Local Load Test ===');
  const server = createServer({ openAccess: true, enableTestRoutes: false });
  
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', (err) => {
      if (err) return reject(err);
      resolve();
    });
  });

  const port = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + port;
  console.log('Local test server running at ' + baseUrl);

  const concurrency = 20;
  const totalRequests = 100;
  console.log('Running ' + totalRequests + ' requests with concurrency ' + concurrency + ' (targets: catalog, stats)...');

  const start = Date.now();
  let completed = 0;
  let successful = 0;
  let errors = [];

  async function worker(index) {
    const action = index % 2 === 0 ? 'catalog' : 'stats';
    const payload = JSON.stringify({ action, input: { communityId: 'green-park' } });

    try {
      const res = await fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      });
      const data = await res.json();
      if (res.status === 200 && data.ok) {
        successful++;
      } else {
        errors.push({ status: res.status, data });
      }
    } catch (e) {
      errors.push({ error: e.message });
    } finally {
      completed++;
    }
  }

  // Run in batches of concurrency
  for (let i = 0; i < totalRequests; i += concurrency) {
    const batch = [];
    for (let j = 0; j < concurrency && (i + j) < totalRequests; j++) {
      batch.push(worker(i + j));
    }
    await Promise.all(batch);
  }

  const durationMs = Date.now() - start;
  const rps = (totalRequests / (durationMs / 1000)).toFixed(2);

  console.log('=== Local Load Test Results ===');
  console.log('Total Requests: ' + totalRequests);
  console.log('Successful: ' + successful);
  console.log('Failed: ' + (totalRequests - successful));
  console.log('Duration: ' + durationMs + ' ms');
  console.log('Throughput: ' + rps + ' req/sec');

  await new Promise((resolve) => server.close(resolve));
  console.log('Server stopped cleanly.');

  if (successful !== totalRequests) {
    console.error('Errors encountered:', errors);
    process.exit(1);
  }
}

if (require.main === module) {
  runLocalLoadTest().catch(err => {
    console.error('Fatal load test error:', err);
    process.exit(1);
  });
}

module.exports = { runLocalLoadTest };
