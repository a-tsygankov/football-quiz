import test from 'node:test';import assert from 'node:assert/strict';import {scene,FRAMES} from './composition.mjs';
test('all frames deterministic and bounded',()=>{for(const kind of ['intro','tactic','reveal'])for(let f=0;f<FRAMES;f++){const a=scene(kind,f);assert.deepEqual(a,scene(kind,f));for(const k of ['entrance','exit','progress','path'])assert.ok(a[k]>=0&&a[k]<=1);assert.ok(a.score>=0&&a.score<=800)}});
test('invalid input rejected',()=>{assert.throws(()=>scene('unknown',0));assert.throws(()=>scene('intro',180));assert.throws(()=>scene('intro',1.5))});
