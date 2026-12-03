import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';

// Official CLI and the live OAuth exchange use PascalCase STS response fields;
// credentials 2.4.7 expects camelCase. Normalize only this response boundary.
const require=createRequire(import.meta.url);
const root=dirname(require.resolve('@alicloud/credentials/package.json'));
const pkg=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
if(pkg.version!=='2.4.7') throw new Error('Revalidate the OAuth response compatibility patch before changing versions.');
const file=join(root,'dist/src/providers/oauth.js');
const original="data = JSON.parse(response.body.toString('utf8'));";
const patched=original+`
            // wuying-cli: accept the documented PascalCase OAuth STS response.
            if (data && typeof data === 'object' && !Array.isArray(data)) {
                for (const [lower, upper] of [['accessKeyId','AccessKeyId'], ['accessKeySecret','AccessKeySecret'], ['securityToken','SecurityToken'], ['expiration','Expiration']]) {
                    if (data[lower] !== undefined && data[upper] !== undefined && data[lower] !== data[upper]) {
                        throw new Error('Conflicting OAuth STS response fields');
                    }
                    if (data[lower] === undefined) data[lower] = data[upper];
                }
            }`;
const source=await readFile(file,'utf8');
if(!source.includes(patched)) {
    if(source.split(original).length!==2) throw new Error('Unexpected OAuth provider response parser; installation stopped.');
    await writeFile(file,source.replace(original,patched));
}
