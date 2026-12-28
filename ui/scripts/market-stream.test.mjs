import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { test } from 'node:test';

const out = await build({ stdin: { contents: 'export * from "./src/lib/marketStream";export * from "./src/store/useTerminalStore";export * from "./src/lib/marketVenues";', resolveDir: process.cwd() },
  bundle: true, write: false, format:'esm', define:{'process.env.NODE_ENV':'"production"'} });
globalThis.document = { querySelector: () => ({getAttribute: () => '1'}) };
const {decodeBar, useTerminalStore, forecastInterval} = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));
const t = Date.UTC(2026,11,26,15);
const now = t+64000;
const values = { open:10, high:13, low:9, close:12, volume:5 };
const candle = {t:t/1000, o:10,h:13,l:9,c:12,volume:5,event:now};
const kraken = {channel:'ohlc',type:'update',data:[{symbol:'BTC/USD',interval:60,interval_begin:new Date(t).toISOString(),...values}]};
const bybit = {topic:'kline.60.BTCUSDT',ts:now,data:[{interval:'60',start:t,...values}]};
const binance = {e:'kline',E:now,k:{s:'BTCUSDT',i:'1h',t,o:'10',h:'13',l:'9',c:'12',v:'5'}};
for (const [venue, symbol, msg] of [['kraken','XBTUSD',kraken],['bybit','BTCUSDT',bybit],['binance','BTCUSDT',binance]]) {
  test(venue + ': validated current interval only', () => {
    const raw = JSON.stringify(msg);
    assert.deepEqual(decodeBar(raw,venue,symbol,'1h',now),candle);
    assert.equal(decodeBar(raw,venue,symbol,'4h',now),null);
    assert.equal(decodeBar(raw,venue,'ETHUSD','1h',now),null);
    assert.equal(decodeBar(raw,venue,symbol,'1h',now+3600000),null);
    assert.equal(decodeBar('not JSON',venue,symbol,'1h',now),null);
    assert.equal(decodeBar(raw.replace('13','8'),venue,symbol,'1h',now),null);
  });
}
test('MOEX 10m has no false 1h forecast; all spot periods match the exchange', () => {
  assert.deepEqual(['1d','1w','1m','3m','1y'].map(r=>forecastInterval('binance',r)),['15m','1h','4h','1d','1d']);
  assert.equal(forecastInterval('moex','1d'),'');
  assert.equal(forecastInterval('moex','1m'),'1h');
});
test('late snapshots, candle rollover and symbol change', () => {
  const get = useTerminalStore.getState;
  const asset = {symbol:'XBTUSD',source:'kraken_spot',candles:[[new Date(t).toISOString(),10,11,9,11]],high:11,low:9,last:11,volume:4,last_volume:4};
  get().setAsset(asset,null);
  assert.equal(get().mergeLive(candle,3600),true);
  get().setAsset(asset,null);
  assert.equal(get().candles.at(-1).c,12);
  assert.equal(get().asset.volume,5);
  assert.equal(get().mergeLive({...candle,t:t/1000+7200},3600),false);
  assert.equal(get().mergeLive({...candle,t:t/1000+3600},3600),true);
  assert.equal(get().candles.length,2);
  get().setAsset(asset,null);
  assert.equal(get().candles.length,2);
  get().setSymbol('ETHUSD','kraken');
  assert.equal(get().candles.length,0);
  assert.equal(get().received,0);
});
