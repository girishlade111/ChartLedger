import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:3000';

// Minimal valid 1x1 PNG (68 bytes) with genuine PNG magic bytes + IHDR dimensions
const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6360f8cf000000040001c7d85e7f0000000049454e44ae426082',
  'hex'
);

// Helper to create a valid 64x64 PNG header (magic bytes + valid IHDR 64x64)
function buildPngWithSize(width: number, height: number): Buffer {
  const buf = Buffer.from(VALID_1X1_PNG);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

async function reqJson(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test('Full-stack API, Security, Tenant Isolation, RAG, SSE & Billing Integration Suite', async (t) => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const emailA = `int_a_${suffix}@chartledger.test`;
  const emailB = `int_b_${suffix}@chartledger.test`;
  const password = 'TestPassword!2026';

  let tokenA = '';
  let tokenB = '';
  let uploadIdA = '';
  let analysisIdA = '';
  let shareTokenA = '';
  let shareIdA = '';
  let conversationIdA = '';
  let collectionIdA = '';

  t.after(async () => {
    // Clean up both temporary test accounts so PostgreSQL stays spotless
    if (tokenA) {
      await reqJson('/api/user/account', { method: 'DELETE', token: tokenA }).catch(() => {});
    }
    if (tokenB) {
      await reqJson('/api/user/account', { method: 'DELETE', token: tokenB }).catch(() => {});
    }
  });

  await t.test('1. Health endpoint and public demo fixture respond accurately', async () => {
    const health = await reqJson('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    const demo = await reqJson('/api/public/demo/btc_uptrend');
    assert.equal(demo.status, 200);
    assert.equal(demo.data.isDemoFixture, true);
    assert.equal(demo.data.analysis.schemaVersion, '1.0');
    assert.ok(Array.isArray(demo.data.marketData.candles) && demo.data.marketData.candles.length >= 60);
  });

  await t.test('2. Unauthenticated requests to protected routes return 401', async () => {
    const res1 = await reqJson('/api/analyses');
    assert.equal(res1.status, 401);
    const res2 = await reqJson('/api/knowledge/documents');
    assert.equal(res2.status, 401);
    const res3 = await reqJson('/api/admin/overview');
    assert.equal(res3.status, 401);
  });

  await t.test('3. Register User A & User B, verify anti-enumeration & RBAC 403', async () => {
    const regA = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: emailA, password, displayName: 'Analyst A', acceptedTerms: true },
    });
    assert.equal(regA.status, 201, `Expected 201 register A, got ${regA.status}: ${JSON.stringify(regA.data)}`);
    assert.ok(regA.data.token);
    tokenA = regA.data.token;

    const regB = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: emailB, password, displayName: 'Analyst B', acceptedTerms: true },
    });
    assert.equal(regB.status, 201);
    tokenB = regB.data.token;

    // Non-admin cannot access admin console
    const adminRes = await reqJson('/api/admin/overview', { token: tokenA });
    assert.equal(adminRes.status, 403);

    // Forgot password returns generic 200 for nonexistent email (no enumeration)
    const fpRes = await reqJson('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'nonexistent_user_9999@chartledger.test' },
    });
    assert.equal(fpRes.status, 200);
  });

  await t.test('4. Reject spoofed/invalid PNG upload and accept valid PNG upload', async () => {
    // Spoofed executable/SVG masquerading as PNG
    const badForm = new FormData();
    badForm.append(
      'file',
      new Blob(['<svg onload="alert(1)"></svg>'], { type: 'image/png' }),
      'evil.png'
    );
    const badRes = await reqJson('/api/uploads', { method: 'POST', token: tokenA, body: badForm });
    assert.equal(badRes.status, 400);

    // Valid PNG (120x120)
    const goodPng = buildPngWithSize(120, 120);
    const goodForm = new FormData();
    goodForm.append('file', new Blob([new Uint8Array(goodPng)], { type: 'image/png' }), 'btc-chart.png');
    const goodRes = await reqJson('/api/uploads', { method: 'POST', token: tokenA, body: goodForm });
    assert.equal(goodRes.status, 201, `Upload failed: ${JSON.stringify(goodRes.data)}`);
    assert.ok(goodRes.data.id);
    uploadIdA = goodRes.data.id;

    // Tenant isolation on upload image download: User B gets 404/403
    const leakImg = await fetch(`${BASE}/api/uploads/${uploadIdA}/image`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.ok(leakImg.status === 404 || leakImg.status === 403, `Expected 404/403, got ${leakImg.status}`);
  });

  await t.test('5. Create structured analysis (fixture mode), persist, share, and verify tenant isolation', async () => {
    const createRes = await reqJson('/api/analyses', {
      method: 'POST',
      token: tokenA,
      body: {
        uploadId: uploadIdA,
        symbol: 'BTC/USDT',
        market: 'Crypto',
        timeframe: '4H',
        useMockProvider: true,
        sampleScenario: 'btc_uptrend',
        notes: 'Integration test scenario',
      },
    });
    assert.equal(createRes.status, 201, `Analysis failed: ${JSON.stringify(createRes.data)}`);
    assert.equal(createRes.data.analysis.resultJson.schemaVersion, '1.0');
    assert.ok(createRes.data.analysis.resultJson.disclaimer.length > 20);
    analysisIdA = createRes.data.analysis.id;

    // User A can fetch it
    const getA = await reqJson(`/api/analyses/${analysisIdA}`, { token: tokenA });
    assert.equal(getA.status, 200);
    assert.equal(getA.data.analysis.id, analysisIdA);

    // User B CANNOT read or delete User A's analysis
    const getB = await reqJson(`/api/analyses/${analysisIdA}`, { token: tokenB });
    assert.equal(getB.status, 404);
    const delB = await reqJson(`/api/analyses/${analysisIdA}`, { method: 'DELETE', token: tokenB });
    assert.equal(delB.status, 404);

    // Shareable link excludes image by default and works publicly until revoked
    const shareRes = await reqJson(`/api/analyses/${analysisIdA}/share`, {
      method: 'POST',
      token: tokenA,
      body: { includeImage: false, expiresInDays: 7 },
    });
    assert.equal(shareRes.status, 201);
    shareTokenA = shareRes.data.share.shareToken;
    shareIdA = shareRes.data.share.id;

    const pubShare = await reqJson(`/api/public/shares/${shareTokenA}`);
    assert.equal(pubShare.status, 200);
    assert.equal(pubShare.data.imageUrl, null);
    assert.equal(pubShare.data.userId, undefined);

    // Revoke share
    const revRes = await reqJson(`/api/shares/${shareIdA}`, { method: 'DELETE', token: tokenA });
    assert.equal(revRes.status, 200);
    const afterRev = await reqJson(`/api/public/shares/${shareTokenA}`);
    assert.equal(afterRev.status, 404);
  });

  await t.test('6. Knowledge Base (RAG) ingestion & strict cross-tenant isolation', async () => {
    const colRes = await reqJson('/api/knowledge/collections', {
      method: 'POST',
      token: tokenA,
      body: { name: 'Secret Risk Playbook', description: 'Private test collection' },
    });
    assert.equal(colRes.status, 201);
    collectionIdA = colRes.data.collection.id;

    const uniquePhrase = `alpha_zeta_playbook_${suffix}`;
    const docRes = await reqJson('/api/knowledge/documents', {
      method: 'POST',
      token: tokenA,
      body: {
        collectionId: collectionIdA,
        title: 'Momentum Risk Rules.md',
        content: `When trading breakouts under ${uniquePhrase}, always define invalidation below the prior swing low and check ATR volatility expansion.`,
      },
    });
    assert.equal(docRes.status, 201, `Doc ingest failed: ${JSON.stringify(docRes.data)}`);
    assert.ok(docRes.data.document.chunkCount >= 1);

    // User A retrieves their document
    const searchA = await reqJson('/api/knowledge/search', {
      method: 'POST',
      token: tokenA,
      body: { query: uniquePhrase, topK: 5 },
    });
    assert.equal(searchA.status, 200);
    assert.ok(searchA.data.results.length >= 1, 'User A should find own chunk');
    assert.ok(searchA.data.results[0].content.includes(uniquePhrase));

    // User B MUST receive 0 results for User A's unique phrase
    const searchB = await reqJson('/api/knowledge/search', {
      method: 'POST',
      token: tokenB,
      body: { query: uniquePhrase, topK: 5 },
    });
    assert.equal(searchB.status, 200);
    assert.equal(searchB.data.results.length, 0, 'Cross-tenant RAG leak detected!');
  });

  await t.test('7. Streaming SSE Research Chat with attached analysis & RAG context', async () => {
    const convRes = await reqJson('/api/conversations', {
      method: 'POST',
      token: tokenA,
      body: { title: 'BTC Structure Follow-Up', analysisId: analysisIdA },
    });
    assert.equal(convRes.status, 201);
    conversationIdA = convRes.data.conversation.id;

    const streamRes = await fetch(`${BASE}/api/conversations/${conversationIdA}/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        content: 'Summarize the key risk factors and invalidation conditions.',
        useKnowledgeBase: true,
        useMockProvider: true,
      }),
    });
    assert.equal(streamRes.status, 200);
    assert.ok(streamRes.headers.get('content-type')?.includes('text/event-stream'));
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('event: delta'), 'Expected SSE delta events');
    assert.ok(sseText.includes('event: done'), 'Expected SSE done event');

    // Verify conversation persisted in PostgreSQL
    const convGet = await reqJson(`/api/conversations/${conversationIdA}`, { token: tokenA });
    assert.equal(convGet.status, 200);
    assert.ok(convGet.data.messages.length >= 2);
  });

  await t.test('8. Stripe forged webhook rejected & local test-mode entitlement upgrade/downgrade works', async () => {
    // Forged raw webhook to /api/webhooks/stripe must be rejected (400 or 503 when unconfigured)
    const forged = await fetch(`${BASE}/api/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 't=12345,v1=forgedsignature',
      },
      body: JSON.stringify({ id: 'evt_forged', type: 'checkout.session.completed' }),
    });
    assert.ok(forged.status === 400 || forged.status === 503, `Expected 400/503, got ${forged.status}`);

    // Upgrade via explicitly labeled local test-mode simulator
    const up = await reqJson('/api/billing/simulate-test-webhook', {
      method: 'POST',
      token: tokenA,
      body: { action: 'upgrade_pro' },
    });
    assert.equal(up.status, 200, `Sim upgrade failed: ${JSON.stringify(up.data)}`);

    const subPro = await reqJson('/api/billing/subscription', { token: tokenA });
    assert.equal(subPro.status, 200);
    assert.equal(subPro.data.plan.id, 'pro');

    // Downgrade back to free
    const down = await reqJson('/api/billing/simulate-test-webhook', {
      method: 'POST',
      token: tokenA,
      body: { action: 'downgrade_free' },
    });
    assert.equal(down.status, 200);

    const subFree = await reqJson('/api/billing/subscription', { token: tokenA });
    assert.equal(subFree.status, 200);
    assert.equal(subFree.data.plan.id, 'free');
  });

  await t.test('9. User data export returns tenant records only', async () => {
    const exp = await reqJson('/api/user/export', { token: tokenA });
    assert.equal(exp.status, 200);
    assert.equal(exp.data.account.email, emailA);
    assert.ok(Array.isArray(exp.data.analyses) && exp.data.analyses.length >= 1);
  });

  await t.test('10. Real-time price alerts create, evaluate against live spot price, and enforce tenant isolation', async () => {
    // Create an alert guaranteed to trigger immediately (BTCUSDT above $1)
    const triggeredCreate = await reqJson('/api/alerts', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', market: 'Crypto', condition: 'above', targetPrice: 1, note: 'Spot trigger test' },
    });
    assert.equal(triggeredCreate.status, 201, `Create alert failed: ${JSON.stringify(triggeredCreate.data)}`);
    assert.equal(triggeredCreate.data.alert.status, 'triggered');
    assert.ok(triggeredCreate.data.alert.triggeredPrice > 1);
    const alertIdA = triggeredCreate.data.alert.id;

    // Create an active non-triggered alert (BTCUSDT above $9,000,000)
    const activeCreate = await reqJson('/api/alerts', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', market: 'Crypto', condition: 'above', targetPrice: 9000000 },
    });
    assert.equal(activeCreate.status, 201);
    assert.equal(activeCreate.data.alert.status, 'active');

    // User B cannot update or delete User A's alert
    const patchB = await reqJson(`/api/alerts/${alertIdA}`, {
      method: 'PATCH',
      token: tokenB,
      body: { status: 'paused' },
    });
    assert.equal(patchB.status, 404);
    const delB = await reqJson(`/api/alerts/${alertIdA}`, { method: 'DELETE', token: tokenB });
    assert.equal(delB.status, 404);

    // User A can pause and evaluate live alerts
    const evalRes = await reqJson('/api/alerts/evaluate', { method: 'POST', token: tokenA });
    assert.equal(evalRes.status, 200);
    assert.ok(Array.isArray(evalRes.data.alerts) && evalRes.data.alerts.length === 2);

    const delA = await reqJson(`/api/alerts/${alertIdA}`, { method: 'DELETE', token: tokenA });
    assert.equal(delA.status, 200);
  });

  await t.test('11. Portfolio holdings CRUD, real-time summary, historical performance curve, and tenant isolation', async () => {
    const addBtc = await reqJson('/api/portfolio/holdings', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', market: 'Crypto', quantity: 0.5, avgCost: 50000, notes: 'Core position' },
    });
    assert.equal(addBtc.status, 201, `Create holding failed: ${JSON.stringify(addBtc.data)}`);
    const holdingIdA = addBtc.data.holding.id;

    const addEth = await reqJson('/api/portfolio/holdings', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'ETHUSDT', market: 'Crypto', quantity: 4, avgCost: 2200 },
    });
    assert.equal(addEth.status, 201);

    const summaryRes = await reqJson('/api/portfolio/summary?range=30', { token: tokenA });
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.data.summary.holdingCount, 2);
    assert.ok(summaryRes.data.summary.totalCurrentValue > 0);
    assert.ok(summaryRes.data.performance.points.length >= 10);

    // User B cannot see, update, or delete User A's holdings
    const summaryB = await reqJson('/api/portfolio/summary?range=30', { token: tokenB });
    assert.equal(summaryB.status, 200);
    assert.equal(summaryB.data.summary.holdingCount, 0);

    const patchB = await reqJson(`/api/portfolio/holdings/${holdingIdA}`, {
      method: 'PATCH',
      token: tokenB,
      body: { quantity: 99 },
    });
    assert.equal(patchB.status, 404);

    // User A updates quantity and deletes
    const patchA = await reqJson(`/api/portfolio/holdings/${holdingIdA}`, {
      method: 'PATCH',
      token: tokenA,
      body: { quantity: 0.75 },
    });
    assert.equal(patchA.status, 200);
    assert.equal(patchA.data.holding.quantity, 0.75);

    const delA = await reqJson(`/api/portfolio/holdings/${holdingIdA}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delA.status, 200);
  });

  await t.test('12. Alert History logs triggered alerts persistently, updates outcomes, and enforces tenant isolation', async () => {
    // Subtest 10 already triggered and deleted a BTCUSDT alert for User A — verify history persisted!
    const histRes = await reqJson('/api/alerts/history?fresh=1', { token: tokenA });
    assert.equal(histRes.status, 200, `Alert history fetch failed: ${JSON.stringify(histRes.data)}`);
    assert.ok(Array.isArray(histRes.data.history) && histRes.data.history.length >= 1);
    const entry = histRes.data.history[0];
    assert.equal(entry.symbol, 'BTCUSDT');
    assert.equal(entry.outcomeStatus, 'pending_review');
    assert.ok(entry.metrics && typeof entry.metrics.breachDeltaAmount === 'number');

    // User B cannot see, update, or delete User A's alert history
    const histB = await reqJson('/api/alerts/history', { token: tokenB });
    assert.equal(histB.status, 200);
    assert.equal(histB.data.history.length, 0);

    const patchB = await reqJson(`/api/alerts/history/${entry.id}`, {
      method: 'PATCH',
      token: tokenB,
      body: { outcomeStatus: 'actioned', outcomeNote: 'Cross-tenant attempt' },
    });
    assert.equal(patchB.status, 404);

    const delB = await reqJson(`/api/alerts/history/${entry.id}`, {
      method: 'DELETE',
      token: tokenB,
    });
    assert.equal(delB.status, 404);

    // User A updates outcome status & note
    const patchA = await reqJson(`/api/alerts/history/${entry.id}`, {
      method: 'PATCH',
      token: tokenA,
      body: { outcomeStatus: 'actioned', outcomeNote: 'Executed scale-in on retest' },
    });
    assert.equal(patchA.status, 200);
    assert.equal(patchA.data.entry.outcomeStatus, 'actioned');
    assert.equal(patchA.data.entry.outcomeNote, 'Executed scale-in on retest');

    // Delete history entry cleanly
    const delA = await reqJson(`/api/alerts/history/${entry.id}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delA.status, 200);
  });

  await t.test('13. Portfolio PDF report export requires auth and returns a valid binary PDF document', async () => {
    const unauthPdf = await fetch(`${BASE}/api/portfolio/export/pdf?range=30`);
    assert.equal(unauthPdf.status, 401);

    const pdfRes = await fetch(`${BASE}/api/portfolio/export/pdf?range=30`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.ok((pdfRes.headers.get('content-type') || '').includes('application/pdf'));
    assert.ok((pdfRes.headers.get('content-disposition') || '').includes('.pdf'));

    const buf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(buf.length > 1200, `Expected PDF > 1200 bytes, got ${buf.length}`);
    assert.equal(buf.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  await t.test('14. Notification Settings toggle persists and governs triggered alert email dispatches per tenant', async () => {
    const initial = await reqJson('/api/notifications/settings', { token: tokenA });
    assert.equal(initial.status, 200);
    assert.equal(initial.data.settings.emailAlertsEnabled, false);

    // Enable email notifications with custom recipient email
    const enableRes = await reqJson('/api/notifications/settings', {
      method: 'PATCH',
      token: tokenA,
      body: {
        emailAlertsEnabled: true,
        recipientEmail: 'alerts-desk@chartledger.test',
        includeResearchNotes: true,
        deliveryMode: 'instant',
      },
    });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.data.settings.emailAlertsEnabled, true);
    assert.equal(enableRes.data.settings.recipientEmail, 'alerts-desk@chartledger.test');

    // Trigger an alert immediately — should record an email notification dispatch for User A
    const trigAlert = await reqJson('/api/alerts', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', market: 'Crypto', condition: 'above', targetPrice: 1, note: 'Email notify test' },
    });
    assert.equal(trigAlert.status, 201);
    assert.equal(trigAlert.data.triggeredImmediately, true);

    const afterEnable = await reqJson('/api/notifications/settings', { token: tokenA });
    assert.equal(afterEnable.status, 200);
    assert.ok(afterEnable.data.recentDispatches.length >= 1);
    assert.equal(afterEnable.data.recentDispatches[0].recipientEmail, 'alerts-desk@chartledger.test');

    // User B does not see User A's settings or dispatches
    const settingsB = await reqJson('/api/notifications/settings', { token: tokenB });
    assert.equal(settingsB.status, 200);
    assert.equal(settingsB.data.settings.emailAlertsEnabled, false);
    assert.equal(settingsB.data.recentDispatches.length, 0);

    // Disable email notifications and verify count does not increase on next trigger
    const prevCount = afterEnable.data.recentDispatches.length;
    const disableRes = await reqJson('/api/notifications/settings', {
      method: 'PATCH',
      token: tokenA,
      body: { emailAlertsEnabled: false },
    });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.data.settings.emailAlertsEnabled, false);

    await reqJson('/api/alerts', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'ETHUSDT', market: 'Crypto', condition: 'above', targetPrice: 1 },
    });
    const afterDisable = await reqJson('/api/notifications/settings', { token: tokenA });
    assert.equal(afterDisable.data.recentDispatches.length, prevCount);
  });

  await t.test('15. Portfolio Market Sentiment computes live bullish/bearish indicator scores for active holdings', async () => {
    const sentA = await reqJson('/api/portfolio/sentiment?timeframe=4h', { token: tokenA });
    assert.equal(sentA.status, 200, `Sentiment failed: ${JSON.stringify(sentA.data)}`);
    assert.ok(sentA.data.sentiment.totalHoldingsCount >= 1);
    assert.ok(sentA.data.sentiment.scoredHoldingsCount >= 1);
    assert.ok(
      typeof sentA.data.sentiment.overallScore === 'number' &&
        sentA.data.sentiment.overallScore >= 0 &&
        sentA.data.sentiment.overallScore <= 100
    );
    assert.ok(sentA.data.sentiment.assets[0].signals.length >= 4);

    // User B has 0 holdings -> isolated empty sentiment
    const sentB = await reqJson('/api/portfolio/sentiment?timeframe=4h', { token: tokenB });
    assert.equal(sentB.status, 200);
    assert.equal(sentB.data.sentiment.totalHoldingsCount, 0);
    assert.equal(sentB.data.sentiment.overallScore, null);
  });

  await t.test('16. Custom dashboard widget order persists per user in PostgreSQL preferences', async () => {
    const customOrder = [
      'holdings-value-30d',
      'market-sentiment',
      'portfolio-summary',
      'kpi-overview',
      'quick-actions',
      'recent-analyses',
    ];
    const saveRes = await reqJson('/api/user/preferences', {
      method: 'PATCH',
      token: tokenA,
      body: { dashboardWidgetOrder: customOrder },
    });
    assert.equal(saveRes.status, 200);
    assert.deepEqual(saveRes.data.preferencesJson.dashboardWidgetOrder, customOrder);

    const meA = await reqJson('/api/user/profile', { token: tokenA });
    assert.equal(meA.status, 200);
    assert.deepEqual(meA.data.preferencesJson.dashboardWidgetOrder, customOrder);

    // User B does not inherit User A's layout
    const meB = await reqJson('/api/user/profile', { token: tokenB });
    assert.equal(meB.status, 200);
    assert.equal(meB.data.preferencesJson.dashboardWidgetOrder, undefined);
  });

  await t.test('17. Manual widget refresh (?fresh=1) re-fetches live portfolio summary and market sentiment', async () => {
    const freshSummary = await reqJson('/api/portfolio/summary?range=30&fresh=1', {
      token: tokenA,
    });
    assert.equal(freshSummary.status, 200);
    assert.ok(typeof freshSummary.data.fetchedAt === 'string');
    assert.ok(freshSummary.data.summary.holdingCount >= 1);

    const freshSentiment = await reqJson('/api/portfolio/sentiment?timeframe=4h&fresh=1', {
      token: tokenA,
    });
    assert.equal(freshSentiment.status, 200);
    assert.ok(typeof freshSentiment.data.fetchedAt === 'string');
    assert.equal(freshSentiment.data.timeframe, '4h');
  });

  await t.test('18. High-resolution chart snapshot gallery stores PNGs, serves owner-only images, and isolates tenants', async () => {
    const unauth = await reqJson('/api/snapshots');
    assert.equal(unauth.status, 401);

    // Reject forged non-PNG base64 payloads
    const badUpload = await reqJson('/api/snapshots', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Bad Payload',
        symbol: 'BTCUSDT',
        timeframe: '4H',
        imageBase64: `data:image/png;base64,${Buffer.from('<html>not a png</html>').toString('base64')}`,
      },
    });
    assert.equal(badUpload.status, 400);

    // Valid high-resolution 1600x960 PNG binary
    const validPng = `data:image/png;base64,${buildPngWithSize(1600, 960).toString('base64')}`;

    const created = await reqJson('/api/snapshots', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'BTCUSDT 4H Breakout Snapshot',
        symbol: 'BTCUSDT',
        timeframe: '4H',
        imageBase64: validPng,
        trendLinesCount: 2,
        notesCount: 1,
        rsiEnabled: true,
        annotations: { noteLabels: ['Retest entry'] },
      },
    });
    assert.equal(created.status, 201, `Create snapshot failed: ${JSON.stringify(created.data)}`);
    const snap = created.data.snapshot;
    assert.ok(snap.id);
    assert.equal(snap.symbol, 'BTCUSDT');
    assert.equal(snap.trendLinesCount, 2);
    assert.equal(snap.notesCount, 1);
    assert.equal(snap.rsiEnabled, true);
    assert.equal(snap.width, 1600);
    assert.equal(snap.height, 960);

    // List snapshots for User A
    const listA = await reqJson('/api/snapshots', { token: tokenA });
    assert.equal(listA.status, 200);
    assert.ok(listA.data.snapshots.some((s: any) => s.id === snap.id));

    // Fetch image binary as User A (Authorization header and query token)
    const imgHeaderRes = await fetch(`${BASE}/api/snapshots/${snap.id}/image`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(imgHeaderRes.status, 200);
    assert.equal(imgHeaderRes.headers.get('content-type'), 'image/png');
    const imgBuf = Buffer.from(await imgHeaderRes.arrayBuffer());
    assert.equal(imgBuf[0], 0x89);
    assert.equal(imgBuf[1], 0x50);

    const imgQueryRes = await fetch(
      `${BASE}/api/snapshots/${snap.id}/image?token=${encodeURIComponent(tokenA)}`
    );
    assert.equal(imgQueryRes.status, 200);

    // Cross-tenant isolation: User B cannot list, fetch image, or delete User A's snapshot
    const listB = await reqJson('/api/snapshots', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.equal(listB.data.snapshots.some((s: any) => s.id === snap.id), false);

    const imgB = await fetch(`${BASE}/api/snapshots/${snap.id}/image`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(imgB.status, 404);

    const delB = await reqJson(`/api/snapshots/${snap.id}`, {
      method: 'DELETE',
      token: tokenB,
    });
    assert.equal(delB.status, 404);

    // Owner deletes snapshot cleanly
    const delA = await reqJson(`/api/snapshots/${snap.id}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delA.status, 200);
    assert.equal(delA.data.deleted, true);
  });

  await t.test('19. Automated candlestick spike & volatility drop alerts persist, dedupe, acknowledge, and isolate tenants', async () => {
    // Update thresholds for User A
    const cfgRes = await reqJson('/api/candlestick-alerts/config', {
      method: 'PUT',
      token: tokenA,
      body: {
        enabled: true,
        priceSpikeThresholdPercent: 3.0,
        volatilityDropThresholdPercent: 35,
        timeframe: '4H',
        symbols: ['BTCUSDT', 'ETHUSDT'],
      },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.config.priceSpikeThresholdPercent, 3.0);
    assert.equal(cfgRes.data.config.volatilityDropThresholdPercent, 35);

    // Build synthetic candles with a volatility drop followed by a separate price spike scan
    const baseTs = 1762000000;
    const spikeCandles = Array.from({ length: 24 }, (_, i) => ({
      time: baseTs + i * 14400,
      open: 100,
      high: 101,
      low: 99,
      close: 100.2,
      volume: 1000,
    }));
    spikeCandles.push({
      time: baseTs + 24 * 14400,
      open: 100.2,
      high: 108.5,
      low: 100.0,
      close: 107.8,
      volume: 5500,
    });

    const scan1 = await reqJson('/api/candlestick-alerts/scan', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', timeframe: '4H', candles: spikeCandles },
    });
    assert.equal(scan1.status, 200, `Scan 1 failed: ${JSON.stringify(scan1.data)}`);
    assert.ok(scan1.data.newlyDetected.length >= 1);
    const spikeEvt = scan1.data.newlyDetected.find((e: any) => e.anomalyType === 'price_spike');
    assert.ok(spikeEvt, 'Expected price_spike event');
    assert.equal(spikeEvt.direction, 'up');

    // Repeat identical scan -> deduplicated (0 newlyDetected)
    const scan1Repeat = await reqJson('/api/candlestick-alerts/scan', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', timeframe: '4H', candles: spikeCandles },
    });
    assert.equal(scan1Repeat.status, 200);
    assert.equal(scan1Repeat.data.newlyDetected.length, 0);

    // Volatility compression scan
    const volCandles = [
      ...Array.from({ length: 20 }, (_, i) => ({
        time: baseTs + 1000000 + i * 14400,
        open: 200,
        high: 214,
        low: 186,
        close: 200,
        volume: 2000,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        time: baseTs + 1000000 + (20 + i) * 14400,
        open: 200,
        high: 201,
        low: 199,
        close: 200.1,
        volume: 500,
      })),
    ];
    const scan2 = await reqJson('/api/candlestick-alerts/scan', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'ETHUSDT', timeframe: '4H', candles: volCandles },
    });
    assert.equal(scan2.status, 200);
    const volEvt = scan2.data.newlyDetected.find((e: any) => e.anomalyType === 'volatility_drop');
    assert.ok(volEvt, 'Expected volatility_drop event');
    assert.equal(volEvt.direction, 'compression');

    // Cross-tenant isolation: User B cannot see, acknowledge, or delete User A's candlestick alerts
    const listB = await reqJson('/api/candlestick-alerts', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.equal(listB.data.events.length, 0);

    const ackB = await reqJson(`/api/candlestick-alerts/${spikeEvt.id}/acknowledge`, {
      method: 'PATCH',
      token: tokenB,
    });
    assert.equal(ackB.status, 404);

    // User A acknowledges spike alert & then acknowledges all
    const ackA = await reqJson(`/api/candlestick-alerts/${spikeEvt.id}/acknowledge`, {
      method: 'PATCH',
      token: tokenA,
    });
    assert.equal(ackA.status, 200);
    assert.equal(ackA.data.event.acknowledged, true);

    const ackAllA = await reqJson('/api/candlestick-alerts/acknowledge-all', {
      method: 'POST',
      token: tokenA,
    });
    assert.equal(ackAllA.status, 200);

    const afterAck = await reqJson('/api/candlestick-alerts', { token: tokenA });
    assert.equal(afterAck.status, 200);
    assert.equal(afterAck.data.unacknowledgedCount, 0);

    // Delete event cleanly
    const delA = await reqJson(`/api/candlestick-alerts/${spikeEvt.id}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delA.status, 200);
  });

  await t.test('20. Backtesting engine runs custom indicator strategies, persists runs, and enforces tenant isolation', async () => {
    const unauth = await reqJson('/api/backtests');
    assert.equal(unauth.status, 401);

    const runRes = await reqJson('/api/backtests/run', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Integration EMA 8/21 Test',
        symbol: 'BTCUSDT',
        timeframe: '4H',
        dataSourceMode: 'fixture_btc',
        candleCount: 180,
        strategyType: 'ma_crossover',
        maType: 'EMA',
        fastPeriod: 8,
        slowPeriod: 21,
        initialCapital: 10000,
        stopLossPercent: 5,
        takeProfitPercent: 12,
      },
    });
    assert.equal(runRes.status, 201, `Backtest run failed: ${JSON.stringify(runRes.data)}`);
    const savedRun = runRes.data.run;
    const btResult = runRes.data.result;
    assert.ok(savedRun?.id);
    assert.equal(savedRun.symbol, 'BTCUSDT');
    assert.equal(btResult.bars.length, 180);
    assert.ok(btResult.metrics.totalTrades >= 2);
    assert.ok(typeof btResult.metrics.sharpeRatio === 'number');

    // List runs for User A
    const listA = await reqJson('/api/backtests', { token: tokenA });
    assert.equal(listA.status, 200);
    assert.ok(listA.data.runs.some((r: any) => r.id === savedRun.id));

    // Fetch single run for User A
    const getA = await reqJson(`/api/backtests/${savedRun.id}`, { token: tokenA });
    assert.equal(getA.status, 200);
    assert.equal(getA.data.run.name, 'Integration EMA 8/21 Test');

    // Tenant isolation: User B cannot list, view, or delete User A's backtest run
    const listB = await reqJson('/api/backtests', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.equal(listB.data.runs.some((r: any) => r.id === savedRun.id), false);

    const getB = await reqJson(`/api/backtests/${savedRun.id}`, { token: tokenB });
    assert.equal(getB.status, 404);

    const delB = await reqJson(`/api/backtests/${savedRun.id}`, {
      method: 'DELETE',
      token: tokenB,
    });
    assert.equal(delB.status, 404);

    // Owner deletes run cleanly
    const delA = await reqJson(`/api/backtests/${savedRun.id}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delA.status, 200);
    assert.equal(delA.data.deleted, true);
  });

  await t.test('21. Raw candlestick and indicator export endpoint returns valid JSON and Excel (.xlsx) workbooks', async () => {
    const baseTs = 1762000000;
    const candles = Array.from({ length: 45 }, (_, i) => {
      const c = 100 + Math.sin(i * 0.3) * 5 + i * 0.2;
      return {
        time: baseTs + i * 14400,
        open: c - 0.4,
        high: c + 1.2,
        low: c - 1.2,
        close: c,
        volume: 1200 + i * 15,
      };
    });

    // JSON export
    const jsonRes = await reqJson('/api/export/ohlcv', {
      method: 'POST',
      token: tokenA,
      body: { format: 'json', symbol: 'BTCUSDT', timeframe: '4H', candles },
    });
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.data.candleCount, 45);
    assert.equal(jsonRes.data.candles.length, 45);
    assert.ok(jsonRes.data.candles[44].rsi14 !== null);
    assert.ok(jsonRes.data.summaryIndicators.length >= 5);

    // Excel (.xlsx) export
    const xlsxRes = await fetch(`${BASE}/api/export/ohlcv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ format: 'xlsx', symbol: 'BTCUSDT', timeframe: '4H', candles }),
    });
    assert.equal(xlsxRes.status, 200);
    assert.ok(
      (xlsxRes.headers.get('content-type') || '').includes(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      )
    );
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.ok(xlsxBuf.length > 3000);
    assert.equal(xlsxBuf[0], 0x50); // 'P'
    assert.equal(xlsxBuf[1], 0x4b); // 'K'
    assert.equal(xlsxBuf[2], 0x03);
    assert.equal(xlsxBuf[3], 0x04);
  });

  await t.test('22. Market Correlation endpoint requires auth and calculates symmetric Pearson & Spearman matrices from backtest data', async () => {
    const unauth = await reqJson('/api/correlations/matrix', {
      method: 'POST',
      body: { symbols: ['BTCUSDT', 'ETHUSDT'] },
    });
    assert.equal(unauth.status, 401);

    const catalogRes = await reqJson('/api/correlations/catalog', { token: tokenA });
    assert.equal(catalogRes.status, 200);
    assert.ok(Array.isArray(catalogRes.data.catalog) && catalogRes.data.catalog.length >= 6);

    const pearsonRes = await reqJson('/api/correlations/matrix', {
      method: 'POST',
      token: tokenA,
      body: {
        symbols: ['BTCUSDT', 'ETHUSDT', 'EURUSD', 'DXY', 'SPX500'],
        timeframe: '4H',
        candleCount: 180,
        method: 'pearson',
        dataSourceMode: 'backtest_fixtures',
        rollingWindow: 24,
      },
    });
    assert.equal(pearsonRes.status, 200, `Correlation matrix failed: ${JSON.stringify(pearsonRes.data)}`);
    assert.equal(pearsonRes.data.symbols.length, 5);
    assert.equal(pearsonRes.data.matrix.length, 5);
    assert.equal(pearsonRes.data.matrix[0][0].value, 1);
    assert.equal(pearsonRes.data.matrix[0][1].value, pearsonRes.data.matrix[1][0].value);
    assert.ok(pearsonRes.data.summary.diversificationScore >= 0 && pearsonRes.data.summary.diversificationScore <= 100);
    assert.ok(pearsonRes.data.assetStats.length === 5);

    const spearmanRes = await reqJson('/api/correlations/matrix', {
      method: 'POST',
      token: tokenA,
      body: {
        symbols: ['BTCUSDT', 'EURUSD', 'DXY'],
        timeframe: '1D',
        candleCount: 120,
        method: 'spearman',
        dataSourceMode: 'backtest_fixtures',
        rollingWindow: 20,
      },
    });
    assert.equal(spearmanRes.status, 200);
    assert.equal(spearmanRes.data.method, 'spearman');
    assert.equal(spearmanRes.data.matrix.length, 3);
  });

  await t.test('23. Chart Pattern Recognition endpoint validates auth/candles and detects Head & Shoulders and Double Bottom patterns', async () => {
    const unauth = await reqJson('/api/patterns/detect', {
      method: 'POST',
      body: { symbol: 'BTCUSDT', candles: [] },
    });
    assert.equal(unauth.status, 401);

    const baseTs = 1762000000;
    const hsPath = [
      94, 96, 99, 102, 105, 109, 113, 115.5, 113, 109, 105, 102.5, 101.8, 104,
      108, 113, 119, 124, 128.5, 125, 119, 113, 107, 103, 102.0, 105,
      109, 113, 115.2, 112, 108, 104, 101, 98.5, 97, 96,
    ];
    const hsCandles = hsPath.map((close, idx) => {
      const prev = idx > 0 ? hsPath[idx - 1] : close;
      return {
        time: baseTs + idx * 14400,
        open: prev,
        high: Math.max(prev, close) + 0.9,
        low: Math.min(prev, close) - 0.9,
        close,
        volume: 1500 + idx * 20,
      };
    });

    // Reject too-short candle payload
    const invalidRes = await reqJson('/api/patterns/detect', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', timeframe: '4H', candles: hsCandles.slice(0, 5), mode: 'structural' },
    });
    assert.equal(invalidRes.status, 400);

    // Structural geometric verification on Head & Shoulders
    const hsRes = await reqJson('/api/patterns/detect', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'BTCUSDT', timeframe: '4H', candles: hsCandles, mode: 'structural' },
    });
    assert.equal(hsRes.status, 200, `Pattern detect failed: ${JSON.stringify(hsRes.data)}`);
    assert.ok(
      hsRes.data.patterns.some((p: any) => p.type === 'head_and_shoulders'),
      `Expected head_and_shoulders in ${JSON.stringify(hsRes.data.patterns)}`
    );

    // Double bottom test
    const dbPath = [
      112, 109, 105, 101, 97, 93, 90, 88.2, 91, 95, 99, 102.5, 104.2,
      101, 97, 93, 90, 88.6, 91, 95, 99, 103, 106, 109, 111, 113,
    ];
    const dbCandles = dbPath.map((close, idx) => {
      const prev = idx > 0 ? dbPath[idx - 1] : close;
      return {
        time: baseTs + idx * 14400,
        open: prev,
        high: Math.max(prev, close) + 0.8,
        low: Math.min(prev, close) - 0.8,
        close,
        volume: 1400 + idx * 25,
      };
    });

    const dbRes = await reqJson('/api/patterns/detect', {
      method: 'POST',
      token: tokenA,
      body: { symbol: 'ETHUSDT', timeframe: '4H', candles: dbCandles, mode: 'structural' },
    });
    assert.equal(dbRes.status, 200);
    assert.ok(
      dbRes.data.patterns.some((p: any) => p.type === 'double_bottom'),
      `Expected double_bottom in ${JSON.stringify(dbRes.data.patterns)}`
    );
  });

  await t.test('24. Real-time AI News & Social Sentiment endpoint enforces auth, validates ticker symbols, and returns structured report or clean upstream error', async () => {
    const unauth = await reqJson('/api/sentiment/news-social?symbol=BTCUSDT');
    assert.equal(unauth.status, 401);

    const invalidSymAuthed = await reqJson('/api/sentiment/news-social?symbol=X', {
      token: tokenA,
    });
    assert.equal(invalidSymAuthed.status, 400);

    const liveRes = await reqJson('/api/sentiment/news-social?symbol=BTCUSDT', {
      token: tokenA,
    });

    if (liveRes.status === 200) {
      const report = liveRes.data.report;
      assert.equal(report.symbol, 'BTCUSDT');
      assert.ok(report.score >= 0 && report.score <= 100);
      assert.equal(
        report.bullishPercent + report.bearishPercent + report.neutralPercent,
        100
      );
      assert.ok(Array.isArray(report.headlines));
      assert.ok(Array.isArray(report.citations));
    } else {
      assert.ok(
        [429, 502, 503].includes(liveRes.status),
        `Expected 200 or clean upstream error (429/502/503), got ${liveRes.status}: ${JSON.stringify(liveRes.data)}`
      );
      assert.ok(typeof liveRes.data.error === 'string' && liveRes.data.error.length > 0);
    }
  });
});





