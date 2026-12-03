import {readFileSync} from 'node:fs';
import {it,expect} from 'vitest';
import {decodeFrame,type FrameDirection} from './protocol';
const vectors=JSON.parse(readFileSync(new URL('./testdata/on-demand-vectors.json',import.meta.url),'utf8')) as {cases:{name:string;valid:boolean;direction:FrameDirection;wire:string}[]};
it.each(vectors.cases)('on-demand shared vector $name',v=>{
  const parse=()=>decodeFrame(v.wire,{direction:v.direction});
  if(v.valid)expect(parse).not.toThrow();else expect(parse).toThrow();
});
