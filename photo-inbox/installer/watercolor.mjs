import path from 'node:path';
import {writeFile} from 'node:fs/promises';

export async function watercolorResources(repo,workspace,installerResources){
 const {createCanvas,loadImage}=await import('@napi-rs/canvas');
 for(const [asset,name,width,height] of [['花朵.webp','flower.png',323,214],['角色.webp','avatar.png',220,220]]){
  const sourceImage=await loadImage(path.join(repo,'photo-inbox','assets',asset));
  const canvas=createCanvas(width,height),ctx=canvas.getContext('2d');
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(sourceImage,0,0,width,height);
  if(name==='flower.png'){
   // 原稿的紙白轉透明，四邊羽化到全透明，以免 WinForms 淺藍底露出矩形。
   const image=ctx.getImageData(0,0,width,height),pixels=image.data;
   for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=4*(y*width+x);
    const distance=Math.min(x,width-1-x,y,height-1-y);
    const t=Math.min(1,distance/28);
    const ink=Math.min(1,(255-Math.min(pixels[i],pixels[i+1],pixels[i+2]))/22);
    pixels[i+3]*=t*t*(3-2*t)*ink;
   }
   ctx.putImageData(image,0,0);
  }
  const file=path.join(workspace,name);
  await writeFile(file,canvas.toBuffer('image/png'));
  installerResources.push(`/resource:${file},${name}`);
 }
}
