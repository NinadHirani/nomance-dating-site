import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatedRateWindow } from '../src/lib/shared-window.ts';
test('valid shared window and failure cases',()=>{
  assert.deepEqual(validatedRateWindow([{count:2,reset_at:2000}],1000),{count:2,resetAt:2000});
  for(const row of [null,[],{count:-1,reset_at:2000},{count:'no',reset_at:2000},{count:1,reset_at:999},{count:1,reset_at:'invalid'}])
    assert.throws(()=>validatedRateWindow(row,1000));
});
