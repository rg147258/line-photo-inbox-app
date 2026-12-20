import {readFileSync} from 'node:fs';

export function readProductVersion(packageUrl=new URL('../package.json',import.meta.url)){
 const value=JSON.parse(readFileSync(packageUrl,'utf8')).version;
 if(!/^\d+\.\d+\.\d+(?:[-.][A-Za-z0-9]+)*$/.test(value))throw Error('PRODUCT_VERSION_INVALID');
 return value;
}

export const PRODUCT_VERSION=readProductVersion();
