// App 已經是 1.6.0、Google 上的小程式還是 1.5（不懂封存與世代）的時候，同步規則也都要成立：
// 把 tests/sync-engine.test.mjs 整份對 1.5 的小程式再跑一次。1.6.0 的 App 每次同步多送一項 epoch，舊的小程式要能直接略過。
process.env.POS_CLOUD = '1.5';
await import('./sync-engine.test.mjs');
