import {UpdateVerificationError} from '../installer/client.mjs';

export function createReleaseUpdates({checker,download,publish,onInstallError,now=()=>performance.now()}){
 let offer=null,progress=null,nextAuto=0,revision=0;
 let running=false,lastPercent=-1;
 const view=()=>({offer,progress});
 const changed=()=>publish(view());

 async function check(manual){
  const current=++revision;
  const result=await checker.check({manual});
  if(current===revision){
   offer=result.status==='available'?result:null;
   changed();
  }
  return result;
 }

 return {
  view,
  autoCheck(enabled){
   if(!enabled){nextAuto=0;return;}
   if(now()<nextAuto)return;
   nextAuto=now()+60000;
   void check(false).catch(()=>{});
  },
  check(){
   nextAuto=now()+60000;
   return check(true);
  },
  async ignore(version){
   if(running||offer?.version!==version)return;
   revision++;
   offer=null;
   progress=null;
   changed();
   await checker.ignoreVersion(version);
  },
  async start(version){
   if(running)return;
   const candidate=offer?.version===version?checker.candidate(version):null;
   running=true;
   try{
    const result=await download.start(candidate,update=>{
     const previousPhase=progress?.phase;
     progress=update;
     if(update.phase==='downloading'){
      const percent=Math.floor(100*update.downloaded/update.total);
      if(previousPhase==='downloading'&&percent===lastPercent)return;
      lastPercent=percent;
     }
     changed();
    });
    if(!result.handedOff)progress=result.cancelled?{phase:'cancelled'}:{phase:'completed',version:result.version};
    return result;
   }catch(error){
    const message=error instanceof UpdateVerificationError?error.message:await onInstallError(error,version);
    progress={phase:'failed',message};
   }finally{
    running=false;
    changed();
   }
  },
  cancel:()=>download.cancel(),
  handoffFailed(message){progress={phase:'failed',message};changed();},
 };
}
