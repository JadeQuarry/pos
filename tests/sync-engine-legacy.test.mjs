// 小程式還是 1.3.2（舊版）的時候，連結之後的同步規則也都要成立：
// 把 tests/sync-engine.test.mjs 整份對舊小程式再跑一次。
process.env.POS_CLOUD = 'legacy';
await import('./sync-engine.test.mjs');
