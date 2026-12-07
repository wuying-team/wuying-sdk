import {test} from 'node:test';
import assert from 'node:assert/strict';
import {safeDownloadUrl} from './cloud-files.mjs';
test('download accepts HTTPS only and rejects executable or credential URLs',()=>{
 assert.equal(safeDownloadUrl('https://example.test/file'),'https://example.test/file');
 for(const url of ['javascript:alert(1)','data:text/html,test','http://example.test/file','https://user:pass@example.test/file'])assert.throws(()=>safeDownloadUrl(url));
});
