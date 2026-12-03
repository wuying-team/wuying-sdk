import {expect,it} from 'vitest';
import {ToolInputBoundary} from './tool-input-boundary';
it('matches APP completion detection for large bodies, escapes, arrays and scalar prefixes',()=>{
 const large=new ToolInputBoundary();expect(large.push('{"content":"')).toBe(false);for(let n=0;n<1024;n++)expect(large.push('a'.repeat(128))).toBe(false);expect(large.push('"}')).toBe(true);expect(large.push(' ')).toBe(false);
 const nested=new ToolInputBoundary();expect(nested.push('{"a":[{"text":"中文}\\')).toBe(false);expect(nested.push('"still quoted"}]')).toBe(false);expect(nested.push('}')).toBe(true);
 const array=new ToolInputBoundary();expect(array.push('[1,')).toBe(false);expect(array.push('2]')).toBe(true);
 const scalar=new ToolInputBoundary();expect(scalar.push('1')).toBe(true);expect(scalar.push('2')).toBe(true);
});
