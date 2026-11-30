import test from 'node:test';
import assert from 'node:assert/strict';
import {validateAudioTrim} from './audio-trim.mjs';

test('a 2.48-second source rejects a rounded-up 2.5-second audio trim',()=>{
  assert.throws(
    ()=>validateAudioTrim([0,2.5],2.48,'assets/soft-camera-whoosh-2050a2.mp3'),
    error=>/2\.48/.test(error.message)&&/2\.5/.test(error.message)&&/at or before 2\.48 s/.test(error.message)
  );
  assert.deepEqual(validateAudioTrim([0,2.48],2.48,'whoosh.mp3').time,[0,2.48]);
});
test('a source trim only counts file seconds; placing it late on timeline does not extend its source',()=>{
  const input=[0.25,2.4];
  assert.deepEqual(validateAudioTrim(input,2.48,'whoosh.mp3').time,input);
  assert.throws(()=>validateAudioTrim([1.5,2.5],2.48,'whoosh.mp3'),/exceeds actual audio duration/);
});
test('one-millisecond source rounding and malformed duration are handled conservatively',()=>{
  assert.doesNotThrow(()=>validateAudioTrim([0,2.4809],2.48,'whoosh.mp3'));
  assert.throws(()=>validateAudioTrim([0,2.482],2.48,'whoosh.mp3'),/exceeds/);
  assert.throws(()=>validateAudioTrim([0,2.5],Number.NaN,'whoosh.mp3'),/Cannot verify/);
  assert.throws(()=>validateAudioTrim([0,2.5],0,'whoosh.mp3'),/Cannot verify/);
  assert.throws(()=>validateAudioTrim([-1,2],2.48,'whoosh.mp3'),/Invalid audio source trim/);
  assert.throws(()=>validateAudioTrim([1,1],2.48,'whoosh.mp3'),/Invalid audio source trim/);
});
