import {readFile,writeFile} from 'node:fs/promises';

export function validateProductVersion(version){
 if(!/^\d+\.\d+\.\d+(?:[-.][A-Za-z0-9]+)*$/.test(version))throw Error('PRODUCT_VERSION_INVALID');
 return version;
}

export async function writePayloadPackage({source,destination,version,layout}){
 const packageJson=JSON.parse(await readFile(source,'utf8'));
 packageJson.version=validateProductVersion(version);
 delete packageJson.photoInboxLayout;
 if(layout!==undefined){
  if(layout!=='independent-d-v1')throw Error('PACKAGE_LAYOUT_INVALID');
  packageJson.photoInboxLayout=layout;
 }
 await writeFile(destination,JSON.stringify(packageJson,null,2)+'\n','utf8');
 return packageJson;
}
